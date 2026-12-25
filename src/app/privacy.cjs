'use strict';

// Stands between Avenue and every assistant. It keeps the class lists the rules match against, gives each hidden value
// a lasting label, decides which file an assistant may open, and records what was hidden for the student's own eyes.
// The lists and the record are encrypted by the system keychain and leave only through the app window, never the API.
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { redact, buildPeople, keyOf, OWN_NUMBER, RULES } = require('./redact.cjs');
const extractor = require('./extract.cjs');
const { courseOf } = require('../sync/avenue/reach.cjs');

const LISTS_FILE = 'class-lists.bin';
const RECORD_FILE = 'hidden-from-ai.bin';
const LIST_TTL_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const SAVE_DELAY_MS = 1000;
const LISTS_AT_ONCE = 3;
const FILES_AT_ONCE = 3;
const MIN_TEXT = 40; // a PDF with less is almost surely a scan
const MAX_PAGES = 200;
const STUDENT_WORK = new Set(['assignment-submission', 'assignment-feedback', 'discussion']);
const isStudentPage = (url) => /dropbox|submission|feedback|discuss|group/i.test(url);
const ANSWERS = 'answers';
const OFFICE = /\.(?:pdf|docx|pptx|xlsx|odt|odp|ods|rtf)$/i;

const emptyRecord = () => ({ version: 1, labels: {}, documents: {}, unchecked: {}, notPersonal: [], allowedFiles: [], ownNumber: '' });
const copyName = (id) => `${id.replace(/[^\w-]+/g, '-')}.txt`;

async function inParallel(items, width, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(width, queue.length) }, async () => { while (queue.length) await work(queue.shift()); }));
}

// vault: { load(name), save(name, value), drop(name) } keeps JSON encrypted. fetchClassList(courseId) answers
// { people } or { closed: true }. courses() lists the active courses on disk, and loadCourses() asks for them when there
// are none. textOf(file) is the shared text store.
function createPrivacy({ vault, fetchClassList, courses, loadCourses, ownUser, root, copies, textOf, log = () => {}, now = Date.now }) {
  let lists = { courses: {} };
  let record = emptyRecord();
  let people = null;
  let refreshing = null;
  let saving = null;
  let checking = null;
  let checkNext = null;
  let progress = { done: 0, total: 0 };
  let generation = 0; // raised when the account is forgotten, so work under way keeps nothing
  const failedAt = new Map();
  const asIs = new WeakSet();
  const released = new Set(); // paths that file() has chosen for assistants
  const isActive = (course) => courses().some((one) => one.orgUnitId === course);

  const loaded = (async () => {
    // An unreadable list is fetched again. An unreadable record starts over, which only renumbers labels.
    lists = (await vault.load(LISTS_FILE).catch(() => null)) || lists;
    record = { ...emptyRecord(), ...(await vault.load(RECORD_FILE).catch(() => null)) };
  })();

  const index = () => {
    people = buildPeople(Object.entries(lists.courses).flatMap(([course, { people: rows = [] }]) => rows.map(([id, first, last, display, user, role]) => ({ id, first, last, display, user, role, course }))), ownUser());
  };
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
  const clean = (text, options = {}) => redact(text, { people: people || nobody, labelFor, ownNumber: record.ownNumber, ...options });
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
    const result = clean(text, { course, isStudentWork: STUDENT_WORK.has(kind) });
    note(id, { title, course, savedAs }, result.found);
    return { text: result.text, hidden: total(result.found) };
  }

  // The text of a file, or null when there is none to check: a scan, a picture, or a type that is not read.
  async function textIn(file) {
    if (!extractor.canRead(file)) return null;
    let text;
    try { ({ text } = await textOf(file)); } catch { return null; }
    return OFFICE.test(file) && text.replace(/\s/g, '').length < MIN_TEXT ? null : text;
  }

  const page = ({ url, title, text }) => {
    const course = courseOf(url);
    requireList(course);
    const result = clean(text, { course, isStudentWork: isStudentPage(url) });
    note(`page:${new URL(url).pathname}${course}`, { title, course }, result.found);
    return { text: result.text, hidden: total(result.found) };
  };

  // The part of a path the student or a classmate chose. Folders above it, such as the home folder, are not Avenue's.
  const chosenPart = (file) => { const relative = path.relative(root(), file); return relative.startsWith('..') ? path.basename(file) : relative; };

  // What an assistant gets for a downloaded file: its redacted text, and a path it may open. The original is never
  // changed; when something in it is hidden, the path is that of a redacted text copy.
  async function file(entry) {
    const answered = await choose(entry);
    if (answered.path) released.add(answered.path);
    return answered;
  }
  async function choose({ id, title, course, kind, savedAs }) {
    const text = await textIn(savedAs);
    if (record.allowedFiles.includes(id)) return { text, path: savedAs, hidden: 0, note: '', isAllowed: true };
    const isNamed = clean(chosenPart(savedAs), { course, isStudentWork: true }).found.size > 0;
    if (text === null) {
      if (isNamed || STUDENT_WORK.has(kind)) {
        if (!record.unchecked[id]) { record.unchecked[id] = { title, course, savedAs }; save(); }
        return { text, path: '', hidden: 0, note: 'It could not be checked for personal details, so its location is not shared. The student can allow it in Avenue Sync under Hidden from AI.' };
      }
      return { text, path: savedAs, hidden: 0, note: 'Not checked for personal details, because it has no text to read.' };
    }
    const result = document(id, { title, course, kind, savedAs }, text);
    if (!result.hidden && !isNamed) return { ...result, path: savedAs, note: '' };
    await fsp.mkdir(copies, { recursive: true, mode: 0o700 });
    const copy = path.join(copies, copyName(id));
    const temporary = `${copy}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(temporary, result.text, { mode: 0o600 });
    await fsp.rename(temporary, copy);
    return { ...result, path: copy, note: 'A text copy with personal details hidden. The original is unchanged.' };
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
        if (key === 'id' || key === 'root') return item;
        if (key === 'path' || key === 'saved') return released.has(item) || !line(chosenPart(item), at).found.size ? item : '[path hidden]';
        return /^https?:\/\/\S+$/.test(item) ? link(item, at) : line(item, at).text;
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
      const readable = [];
      await inParallel(entries, FILES_AT_ONCE, async (entry) => {
        if (run !== generation) return;
        const text = await textIn(entry.savedAs);
        progress.done += 1;
        if (text === null) {
          skipped += 1;
          if (STUDENT_WORK.has(entry.kind)) unchecked[entry.id] = { title: entry.title, course: entry.course, savedAs: entry.savedAs };
          return;
        }
        readable.push(entry);
        if (entry.kind === 'assignment-submission') for (const number of new Set(text.match(/(?<!\d)\d{9}(?!\d)/g))) numbers.set(number, (numbers.get(number) || 0) + 1);
      });
      if (run !== generation) return null;
      const [first, second] = [...numbers].sort((a, b) => b[1] - a[1]);
      if (first?.[1] > 1 && first[1] > (second?.[1] || 0) && record.ownNumber !== first[0]) {
        record.ownNumber = first[0];
        delete record.labels[`You:${keyOf(OWN_NUMBER)}`];
      }
      for (const entry of readable) {
        if (run !== generation) return null;
        try { document(entry.id, entry, (await textOf(entry.savedAs)).text); } catch { skipped += 1; }
        await new Promise(setImmediate); // the app also answers assistants and draws its window
      }
      record.unchecked = unchecked;
      record.checked = { at: now(), files: readable.length, skipped, rules: RULES };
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
    ready, line, document, page, file, answer, checkLibrary,
    kindOfPage: (url) => (isStudentPage(url) ? 'discussion' : ''),
    // Marks an answer the student allowed to go out unchanged.
    allowed: (value) => { asIs.add(value); return value; },
    // For the window only.
    summary: async () => {
      await loaded;
      const isChecked = (id) => !record.unchecked[id];
      return {
        documents: Object.entries(record.documents).filter(([id]) => isChecked(id)).map(([id, { title, course, savedAs, found }]) => ({ id, title, course, isFile: Boolean(savedAs), items: Object.entries(found).map(([label, count]) => ({ label, count })) })),
        unchecked: Object.entries(record.unchecked).map(([id, { title, course }]) => ({ id, title, course })),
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
    setPersonal: async (keyOrLabel, isPersonal) => { await loaded; await toggle('notPersonal', keyOfLabel(keyOrLabel) || keyOrLabel, !isPersonal); },
    setAllowed: async (id, on) => { await loaded; released.clear(); await toggle('allowedFiles', id, on); },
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
      failedAt.clear();
      released.clear();
    },
  };
}

module.exports = { createPrivacy };
