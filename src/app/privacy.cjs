'use strict';

// Stands between Avenue and every assistant. It keeps the class lists the rules match against, gives each hidden value
// a lasting label, decides which file an assistant may open, and records what was hidden for the student's own eyes.
// The lists and the record are encrypted by the system keychain and leave only through the app window, never the API.
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { redact, buildPeople, keyOf, isPlain, isCode, loadNames, redactFiles, defaultOutput, OWN_NUMBER } = require('fippa-redact');
const { version: RULES } = require('fippa-redact/package.json');
const extractor = require('./extract.cjs');
const { courseOf } = require('../sync/avenue/reach.cjs');

const LISTS_FILE = 'class-lists.bin';
const RECORD_FILE = 'hidden-from-ai.bin';
const LIST_TTL_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const SAVE_DELAY_MS = 1000;
const LISTS_AT_ONCE = 3;
const FILES_AT_ONCE = 3;
const MAX_PAGES = 200;
const STUDENT_WORK = new Set(['assignment-submission', 'assignment-feedback', 'discussion']);
const isStudentPage = (url) => /dropbox|submission|feedback|discuss|group/i.test(url);
const ANSWERS = 'answers';

const emptyRecord = () => ({ version: 1, labels: {}, documents: {}, unchecked: {}, notPersonal: [], allowedFiles: [], ownNumber: '' });
const folderName = (id) => id.replace(/[^\w-]+/g, '-');
// A page as it was saved holds more than it shows, such as addresses and comments.
const isMarkup = (file) => /\.(?:html?|xhtml|rtf)$/i.test(file);
// Word numbers its headings and shapes with nine digits of its own, in parts of a file that nobody reads. McMaster's
// student numbers start with 400.
// shortcut: an older student number that is only in such a part does not lock the file, until the reader can tell them apart
const withoutOwnNumbering = (hidden) => hidden.replace(/_[A-Za-z]+\d+|(?<!\d)(?!400)\d{9}(?!\d)/g, ' ');
const LEFT_OUT = '[encoded data left out]'; // what the tool puts in place of a picture inside a text file
const UNCHECKED = 'It could not be checked for personal details, so it is not shared. The student can look at it and share it in Avenue Sync, under Hidden from AI.';

async function inParallel(items, width, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(width, queue.length) }, async () => { while (queue.length) await work(queue.shift()); }));
}

// vault: { load(name), save(name, value), drop(name) } keeps JSON encrypted. fetchClassList(courseId) answers
// { people } or { closed: true }. courses() lists the active courses on disk, and loadCourses() asks for them when there
// are none. textOf(file) is the shared text store.
// withPlain(file, work) runs work on a readable form of a file that may be locked.
// copies is the one folder that assistants are given paths in, so nothing else may be kept beside it.
function createPrivacy({ vault, fetchClassList, courses, loadCourses, ownUser, root, copies, textOf, withPlain = (file, work) => work(file), log = () => {}, now = Date.now }) {
  const lexicon = loadNames();
  let lists = { courses: {} };
  let record = emptyRecord();
  let people = null;
  let refreshing = null;
  let saving = null;
  let checking = null;
  let checkNext = null;
  let lockable = new Set(); // ids of the files that have to be locked, as of the last check
  let progress = { done: 0, total: 0 };
  let generation = 0; // raised when the account is forgotten, so work under way keeps nothing
  const failedAt = new Map();
  const asIs = new WeakSet();
  const released = new Set(); // paths in the folder for assistants
  const isActive = (course) => courses().some((one) => one.orgUnitId === course);

  const loaded = (async () => {
    // An unreadable list is fetched again. An unreadable record starts over, which only renumbers labels.
    lists = (await vault.load(LISTS_FILE).catch(() => null)) || lists;
    record = { ...emptyRecord(), ...(await vault.load(RECORD_FILE).catch(() => null)) };
    // Copies made with older rules can show what today's rules hide.
    if (record.rules !== RULES) await fsp.rm(copies, { recursive: true, force: true }).then(() => { record.rules = RULES; save(); }, (error) => log(`Older copies could not be removed: ${error.message}`, 'error'));
  })();

  const listed = () => Object.entries(lists.courses).flatMap(([course, { people: rows = [] }]) => rows.map(([id, first, last, display, user, role]) => ({ id, first, last, display, user, role, course })));
  const index = () => { people = buildPeople(listed(), ownUser()); };
  const save = () => {
    saving ||= setTimeout(() => { saving = null; vault.save(RECORD_FILE, record).catch((error) => log(`The record of hidden details could not be saved: ${error.message}`, 'error')); }, SAVE_DELAY_MS);
    saving.unref?.();
  };

  async function refresh(wanted) {
    const run = generation;
    let changed = false;
    await inParallel(wanted, LISTS_AT_ONCE, async (course) => {
      try {
        const answer = await fetchClassList(course);
        if (run !== generation) return;
        lists.courses[course] = { at: now(), closed: Boolean(answer.closed), people: answer.closed ? [] : answer.people };
        failedAt.delete(course);
        changed = true;
      } catch (error) {
        failedAt.set(course, now());
        log(`A class list could not be loaded: ${error.message}`, 'error');
      }
    });
    if (!changed || run !== generation) return;
    index();
    await vault.save(LISTS_FILE, lists).catch((error) => log(`The class lists could not be saved: ${error.message}`, 'error'));
  }
  const refreshOnce = (wanted) => { refreshing ||= refresh(wanted).finally(() => { refreshing = null; }); return refreshing; };

  // Nothing from Avenue is answered before the class lists are there. A day-old list is renewed behind the answer.
  async function ready() {
    await loaded;
    const saved = courses();
    const active = (saved.length ? saved : await loadCourses()).map((course) => course.orgUnitId);
    const missing = () => active.filter((course) => !lists.courses[course] && now() - (failedAt.get(course) ?? -Infinity) > RETRY_MS);
    if (missing().length && refreshing) await refreshing;
    if (missing().length) await refreshOnce(missing());
    if (!people && (Object.keys(lists.courses).length || !active.length)) index();
    if (!people) throw new Error('The class lists could not be loaded, so nothing was shared. Try again in a few minutes, or open Avenue Sync and check that you are signed in.');
    const old = active.filter((course) => lists.courses[course] && now() - Math.max(lists.courses[course].at, failedAt.get(course) ?? 0) > LIST_TTL_MS);
    if (old.length) void refreshOnce(old);
  }

  function labelFor(type, value) {
    const key = `${type}:${keyOf(value)}`;
    if (record.notPersonal.includes(key)) return null;
    if (!record.labels[key]) {
      const count = Object.keys(record.labels).filter((other) => other.startsWith(`${type}:`)).length + 1;
      if (type === 'You') {
        const { called, own } = people || nobody;
        const real = { name: own?.name, MacID: own?.user, email: own && `${own.user}@mcmaster.ca`, [OWN_NUMBER]: record.ownNumber }[value];
        record.labels[key] = { label: `[${called || 'Account owner'}${value === 'name' ? '' : `'s ${value}`}]`, value: real || value };
      } else record.labels[key] = { label: `[${type} ${count}]`, value };
      save();
    }
    return record.labels[key].label;
  }
  const nobody = buildPeople([]);
  const hasList = (course) => Boolean(lists.courses[course]) && !lists.courses[course].closed;
  // Names that are on no class list are looked for in what students wrote, and everywhere in a course without a list.
  const clean = (text, { course = '', isStudentWork = false, savedAs = '', firstNames = true } = {}) => redact(text, {
    firstNames,
    people: people || nobody, labelFor, ownNumber: record.ownNumber, course, isStudentWork, lexicon, isCode: isCode(savedAs), guess: isStudentWork || (course && !hasList(course)) ? 'all' : 'tables',
  });
  const total = (found) => [...found.values()].reduce((sum, count) => sum + count, 0);

  // What the window lists: one entry per document, with each label and how often it was used.
  function note(id, { title, course, savedAs = '' }, found) {
    if (!found.size) { if (record.documents[id]) { delete record.documents[id]; save(); } return; }
    record.documents[id] = { title, course, savedAs, at: now(), found: Object.fromEntries(found) };
    const seen = Object.keys(record.documents).filter((key) => key.startsWith('page:'));
    for (const key of seen.sort((a, b) => record.documents[a].at - record.documents[b].at).slice(0, Math.max(0, seen.length - MAX_PAGES))) delete record.documents[key];
    save();
  }

  // A course whose list could not be fetched is not answered for: its names would go through unseen.
  function requireList(course) {
    if (course && !lists.courses[course] && isActive(course)) throw new Error('The class list of this course could not be loaded, so nothing from it was shared. Try again in a few minutes.');
  }

  function document(id, { title, course, savedAs, kind = '' }, text) {
    requireList(course);
    const result = clean(text, { course, savedAs, isStudentWork: STUDENT_WORK.has(kind) });
    note(id, { title, course, savedAs }, result.found);
    return { text: result.text, hidden: total(result.found) };
  }

  // What is in a file, or null when it cannot be checked: a scan, a picture, or a type that is not read.
  async function contentsOf(file) {
    if (!extractor.canRead(file)) return null;
    try { return await textOf(file); } catch { return null; }
  }

  const page = ({ url, title, text }) => {
    const course = courseOf(url);
    requireList(course);
    const result = clean(text, { course, isStudentWork: isStudentPage(url) });
    note(`page:${new URL(url).pathname}${course}`, { title, course }, result.found);
    return { text: result.text, hidden: total(result.found) };
  };

  // What an assistant gets for a downloaded file: its redacted text, and a path it may open. That path is always in the
  // folder for assistants, so it never leads to the originals, which are never changed. A file is there as it is only
  // when all of it was checked and nothing in it is personal; otherwise there is a text copy with labels in it.
  async function file({ id, title, course, kind, savedAs }) {
    const isStudentWork = STUDENT_WORK.has(kind);
    const contents = await contentsOf(savedAs);
    if (record.allowedFiles.includes(id)) return { text: contents?.text ?? null, path: await withPlain(savedAs, (at) => handOut(id, path.basename(savedAs), at)), hidden: 0, note: '', isAllowed: true };
    requireList(course);
    if (!contents) {
      if (!record.unchecked[id]) { record.unchecked[id] = { title, course, savedAs }; save(); }
      await fsp.rm(path.join(copies, folderName(id)), { recursive: true, force: true });
      return { text: null, path: '', hidden: 0, note: UNCHECKED };
    }
    if (record.unchecked[id]) { delete record.unchecked[id]; save(); }
    const result = document(id, { title, course, kind, savedAs }, contents.text);
    const name = clean(path.basename(savedAs), { course, isStudentWork: true }).text;
    const left = contents.unread + result.text.split(LEFT_OUT).length - 1;
    const isWhole = !isStudentWork && !result.hidden && !left && !isMarkup(savedAs) && !clean(contents.about, { course }).found.size;
    if (isWhole) return { ...result, path: await withPlain(savedAs, (at) => handOut(id, name, at)), note: '' };
    const parts = left ? ` ${left} ${left === 1 ? 'part of it, such as a picture or a note, could not be checked and is' : 'parts of it, such as pictures or notes, could not be checked and are'} left out.` : '';
    return { ...result, path: await handOut(id, isPlain(savedAs) && !isMarkup(savedAs) ? name : `${name}.txt`, null, result.text), note: `A text copy${result.hidden ? ' with personal details hidden' : ''}. The original is unchanged.${parts}` };
  }

  // Whether a file has to be locked. A first name alone in what a teacher wrote is hidden from an assistant, but it is
  // more often someone in an exercise than a classmate, so it does not lock the file.
  const isPersonal = (text, entry) => clean(text, { course: entry.course, savedAs: entry.savedAs, isStudentWork: STUDENT_WORK.has(entry.kind), firstNames: STUDENT_WORK.has(entry.kind) }).found.size > 0;

  // The verdict on a file, and the redacted text to keep beside it, or null when nothing could be checked.
  async function verdict(entry, contents, at = entry.savedAs) {
    const isAllowed = record.allowedFiles.includes(entry.id);
    if (!contents) return { mustLock: !isAllowed, text: null };
    const { text, hidden } = document(entry.id, entry, contents.text);
    if (isAllowed || (hidden && isPersonal(contents.text, entry))) return { mustLock: !isAllowed, text };
    const rest = contents.about + (isMarkup(at) ? `\n${await withPlain(at, (file) => fsp.readFile(file, 'utf8'))}` : '');
    return { mustLock: isPersonal(withoutOwnNumbering(rest), { course: entry.course }), text };
  }

  // The same for one file, which may still be waiting at another place than where it will be saved.
  async function inspect(entry, at = entry.savedAs) {
    await ready();
    requireList(entry.course);
    const contents = await contentsOf(at);
    if (!contents && !record.unchecked[entry.id]) { record.unchecked[entry.id] = { title: entry.title, course: entry.course, savedAs: entry.savedAs }; save(); }
    return verdict(entry, contents, at);
  }

  // Puts a copy of `source`, or `text`, in the folder for assistants, and takes away what was there for this item before.
  async function handOut(id, wanted, source, text) {
    const name = wanted.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '-').slice(-180);
    const folder = path.join(copies, folderName(id));
    const copy = path.join(folder, name);
    released.add(copy);
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
    for (const other of await fsp.readdir(folder)) if (other !== name) await fsp.rm(path.join(folder, other), { recursive: true, force: true });
    const from = source && await fsp.stat(source);
    if (from) {
      const there = await fsp.stat(copy).catch(() => null);
      if (there?.size === from.size && Math.abs(there.mtimeMs - from.mtimeMs) < 2) return copy;
    }
    const temporary = path.join(copies, `${crypto.randomUUID()}.tmp`);
    // On a Mac this shares the disk space of the original until one of the two is changed.
    if (from) { await fsp.copyFile(source, temporary, fs.constants.COPYFILE_FICLONE); await fsp.chmod(temporary, 0o600); await fsp.utimes(temporary, from.atime, from.mtime); } else await fsp.writeFile(temporary, text, { mode: 0o600 });
    await fsp.rename(temporary, copy);
    return copy;
  }

  // One title, name, comment or message. The same ones are listed again and again, so the window says what was hidden in
  // them, not how many times.
  function line(text, { course = '', kind = '' } = {}) {
    const result = clean(text, { course, isStudentWork: STUDENT_WORK.has(kind) });
    const before = record.documents[ANSWERS]?.found || {};
    const labels = [...result.found.keys()];
    if (labels.some((label) => !before[label])) note(ANSWERS, { title: 'Titles, lists and messages', course: '' }, new Map([...Object.entries(before), ...labels.map((label) => [label, 1])]));
    return result;
  }

  // An error can quote the path of an original.
  const withoutPlaces = (text) => [[root(), 'the download folder'], [os.homedir(), '~']].reduce((out, [place, called]) => (place.length > 3 ? out.replaceAll(place, called) : out), text);

  // The last check on everything that leaves: titles, names of files, comments, links and errors.
  function answer(value) {
    const codes = new Map(courses().map((course) => [course.code, course.orgUnitId]));
    const link = (text, at) => {
      let readable = text;
      try { readable = decodeURIComponent(text.replace(/\+/g, ' ')); } catch { /* checked as written */ }
      const secret = /([?&](?:pwd|password|passcode|passwd)=)[^&#]*/gi;
      if (line(readable.replace(secret, ''), at).found.size) return '[link hidden]';
      return text.replace(secret, '$1hidden');
    };
    const walk = (item, at, key) => {
      if (typeof item === 'string') {
        if (key === 'id') return item;
        if (key === 'path' || key === 'saved') return !item || released.has(item) ? item : '[path hidden]';
        return /^https?:\/\/\S+$/.test(item) ? link(item, at) : line(withoutPlaces(item), at).text;
      }
      if (!item || typeof item !== 'object' || asIs.has(item)) return item;
      if (Array.isArray(item)) return item.map((one) => walk(one, at, key));
      const course = codes.get(item.course) || /^(\d+)\//.exec(item.id || '')?.[1] || at.course || courseOf(item.url || '');
      requireList(course);
      return Object.fromEntries(Object.entries(item).map(([name, one]) => [name, walk(one, { course, kind: item.kind || at.kind }, name)]));
    };
    return walk(value, { course: '', kind: '' }, '');
  }

  // Looks through what is already on disk, so the window shows old files too. The number in most of the student's own
  // submissions is theirs.
  async function checkLibrary(entries) {
    if (checking) {
      checkNext ||= checking.catch(() => {}).then(() => { checkNext = null; return checkLibrary(entries); });
      return checkNext;
    }
    checking = (async () => {
      await ready();
      progress = { done: 0, total: entries.length };
      const run = generation;
      const numbers = new Map();
      const unchecked = {};
      let skipped = 0;
      const toLock = new Set();
      const readable = [];
      await inParallel(entries, FILES_AT_ONCE, async (entry) => {
        if (run !== generation) return;
        const contents = await contentsOf(entry.savedAs);
        progress.done += 1;
        if (!contents) {
          skipped += 1;
          unchecked[entry.id] = { title: entry.title, course: entry.course, savedAs: entry.savedAs };
          if ((await verdict(entry, null)).mustLock) toLock.add(entry.id);
          return;
        }
        readable.push(entry);
        if (entry.kind === 'assignment-submission') for (const number of new Set(contents.text.match(/(?<!\d)\d{9}(?!\d)/g))) numbers.set(number, (numbers.get(number) || 0) + 1);
      });
      if (run !== generation) return null;
      const [first, second] = [...numbers].sort((a, b) => b[1] - a[1]);
      if (first?.[1] > 1 && first[1] > (second?.[1] || 0) && record.ownNumber !== first[0]) {
        record.ownNumber = first[0];
        delete record.labels[`You:${keyOf(OWN_NUMBER)}`];
      }
      for (const entry of readable) {
        if (run !== generation) return null;
        try { if ((await verdict(entry, await textOf(entry.savedAs))).mustLock) toLock.add(entry.id); } catch { skipped += 1; }
        await new Promise(setImmediate); // the app also answers assistants and draws its window
      }
      record.unchecked = unchecked;
      lockable = toLock;
      record.checked = { at: now(), files: readable.length, skipped, toLock: toLock.size };
      save();
      return record.checked;
    })().finally(() => { checking = null; });
    return checking;
  }

  const toggle = (name, value, on) => {
    record[name] = record[name].filter((one) => one !== value);
    if (on) record[name].push(value);
    return vault.save(RECORD_FILE, record);
  };
  const keyOfLabel = (label) => Object.keys(record.labels).find((key) => record.labels[key].label === label);

  return {
    ready, line, document, page, file, answer, checkLibrary, inspect,
    checked: () => record.checked || null,
    mustLock: (id) => lockable.has(id),
    kindOfPage: (url) => (isStudentPage(url) ? 'discussion' : ''),
    // Marks an answer the student allowed to go out unchanged.
    allowed: (value) => { asIs.add(value); return value; },
    // For the window only.
    summary: async () => {
      await loaded;
      const isChecked = (id) => !record.unchecked[id];
      return {
        documents: Object.entries(record.documents).filter(([id]) => isChecked(id)).map(([id, { title, course, savedAs, found }]) => ({ id, title, course, savedAs, items: Object.entries(found).map(([label, count]) => ({ label, count })) })),
        unchecked: Object.entries(record.unchecked).map(([id, { title, course, savedAs }]) => ({ id, title, course, savedAs })),
        notPersonal: record.notPersonal.map((key) => ({ key, value: record.labels[key]?.value || key })),
        allowedFiles: record.allowedFiles, checked: record.checked || null, checking: checking ? progress : null,
        people: people?.size || 0, unavailable: courses().filter((course) => !lists.courses[course.orgUnitId] || lists.courses[course.orgUnitId].closed).map((course) => course.code),
      };
    },
    reveal: async (labels) => {
      await loaded;
      const values = new Map(Object.values(record.labels).map(({ label, value }) => [label, value]));
      return labels.map((label) => values.get(label) ?? '');
    },
    originalOf: async (id) => { await loaded; return (record.documents[id] || record.unchecked[id])?.savedAs || ''; },
    setPersonal: async (keyOrLabel, isPersonal) => { await loaded; await toggle('notPersonal', keyOfLabel(keyOrLabel) || keyOrLabel, !isPersonal); await fsp.rm(copies, { recursive: true, force: true }); },
    setAllowed: async (id, on) => { await loaded; released.clear(); await toggle('allowedFiles', id, on); await fsp.rm(path.join(copies, folderName(id)), { recursive: true, force: true }); },
    // Any other files on this computer, with everyone on the class lists as names to look for. The copies go beside them.
    redactOthers: async (inputs) => { await ready().catch(() => {}); return redactFiles({ inputs, output: defaultOutput(inputs), rows: listed() }); },
    forget: async () => {
      await loaded;
      generation += 1;
      await checking?.catch(() => {});
      clearTimeout(saving);
      saving = null;
      await Promise.all([vault.drop(LISTS_FILE), vault.drop(RECORD_FILE), fsp.rm(copies, { recursive: true, force: true })]);
      lists = { courses: {} };
      record = emptyRecord();
      people = null;
      lockable = new Set();
      failedAt.clear();
      released.clear();
    },
  };
}

module.exports = { createPrivacy };
