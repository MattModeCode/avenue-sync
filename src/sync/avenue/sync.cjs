'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const core = require('./core.cjs');
const { fitRelative } = require('../path-fit.cjs');
const { SUFFIX } = require('../../app/locker.cjs');
const catalogs = require('./catalog.cjs');

const DOWNLOAD_ATTEMPTS = 3;
const RETRY_BASE_MS = 800;
const HTML_OK = /\.html?$/i;
// Windows only: a long course path shortens the file's name, then its folders. Other systems keep the planned path.
const fitPlanned = (root, relative, platform) => fitRelative(root, relative.split('/'), { platform }).join('/');

// A failed write only costs a later crawl, so it must never stop a search or a sync.
const remember = (catalog, courseId, entry) => catalog?.put(courseId, entry).catch(() => {});

// Walk one directory at a time so a linked course folder cannot redirect a write.
async function checkParents(root, file, create = false) {
  const relative = path.relative(root, file);
  const portable = relative.split(path.sep).join('/');
  if (!core.isConfined(portable) || /[\\:]/.test(portable)) {
    throw new Error('Refusing path outside the course folder');
  }
  let dir = path.resolve(root);
  if (create) await fsp.mkdir(dir, { recursive: true });
  for (const segment of ['', ...relative.split(path.sep).slice(0, -1)]) {
    dir = path.join(dir, segment);
    if (create && segment) {
      try { await fsp.mkdir(dir); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    if (!(await fsp.lstat(dir)).isDirectory()) throw new Error('Refusing a linked or invalid course folder');
  }
}

// `locker` also finds the file in its locked form, under the same name.
async function safeFile(root, file, sha256, locker = null) {
  try {
    if (!root || !path.isAbsolute(file) || file !== path.resolve(file)) return false;
    await checkParents(root, file);
    if (await locker?.holds(file, sha256)) return true;
    if (!(await fsp.lstat(file)).isFile()) return false;
    return sha256 === undefined || (await hashFile(file)) === sha256;
  } catch { return false; }
}

async function resolveTarget(root, relative) {
  if (!core.isConfined(relative) || /[\\:]/.test(relative)) throw new Error(`Refusing path outside the course folder: ${relative}`);
  const file = path.join(root, relative);
  await checkParents(root, file, true);
  return file;
}

// Publish without replacing a file created during the download, including by another worker.
// A live page never takes over a numbered copy: that one may be the student's, and the next change would overwrite it.
// A name is taken by either form of a file, the readable one or the locked one.
async function publish(root, temporary, file, { bytes, sha256 }, index, { isLive = false, isLocked = false, locker = null } = {}) {
  await checkParents(root, file);
  const { dir, name, ext } = path.parse(file);
  const twin = isLive ? null : index?.lookup(path.basename(file), bytes);
  if (twin && twin !== file && await safeFile(root, twin, sha256, locker)) return { savedAs: twin, adopted: true };
  const forms = isLocked ? [SUFFIX, ''] : ['', SUFFIX];
  for (let n = 1; n < 10000; n += 1) {
    const candidate = n === 1 ? file : path.join(dir, `${name} (${n})${ext}`);
    try {
      if (locker && await fsp.lstat(candidate + forms[1]).then(() => true, () => false)) throw Object.assign(new Error('That name is taken.'), { code: 'EEXIST' });
      try { await fsp.link(temporary, candidate + forms[0]); }
      catch (error) {
        // Some removable volumes do not support hard links.
        if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
        await fsp.copyFile(temporary, candidate + forms[0], fs.constants.COPYFILE_EXCL);
      }
      if (!isLive) index?.add(candidate, bytes);
      return { savedAs: candidate, adopted: false };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if ((n === 1 || !isLive) && await safeFile(root, candidate, sha256, locker)) return { savedAs: candidate, adopted: true };
    }
  }
  throw new Error(`No free file name for ${file}`);
}

// A page the crawler wrote earlier is updated where it is, as long as nobody has changed it since.
async function replaceFile(root, temporary, file, isLocked = false) {
  await checkParents(root, file);
  await fsp.rename(temporary, isLocked ? file + SUFFIX : file);
  await fsp.rm(isLocked ? file : file + SUFFIX, { force: true });
  return { savedAs: file, adopted: false };
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

async function downloadTo({ fetchFn, url, file, temporary, sleep, root }) {
  let lastError;
  let isOurs = false; // whether this download made the temporary file
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchFn(url);
      if (!response.ok) throw new Error(`Download failed with ${response.status}`);
      if ((response.headers.get('content-type') || '').includes('text/html') && !HTML_OK.test(file)) {
        throw new Error('Avenue sent a web page instead of the file; the session may have expired');
      }
      await checkParents(root, file);
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      isOurs = true;
      const body = Readable.fromWeb(response.body);
      body.on('data', (chunk) => { hash.update(chunk); bytes += chunk.length; });
      await pipeline(body, fs.createWriteStream(temporary, { mode: 0o644, flags: 'wx' }));
      return { bytes, sha256: hash.digest('hex') };
    } catch (error) {
      // A lapsed session will not come back by asking again; the job signs in and reruns instead.
      if (error.expired || error.code === 'EEXIST') throw error;
      if (isOurs) await fsp.rm(temporary, { force: true });
      lastError = error;
      if (attempt < DOWNLOAD_ATTEMPTS) await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

// Where a download is written. With `guard` it waits in a private place, is checked there, and enters the download folder
// only as it may stay: readable, or locked. guard: { incoming(file), check(entry, at) -> { mustLock, text }, seal(from, to),
// keepCopy(file, text) }.
function stage(guard, file) {
  const temporary = path.join(path.dirname(file), `${crypto.randomBytes(8).toString('hex')}.part`);
  let waiting = temporary;
  let verdict = { mustLock: false, text: null };
  return {
    temporary,
    open: async () => { if (guard) waiting = await guard.incoming(file); return waiting; },
    admit: async (entry) => {
      if (!guard) return false;
      verdict = await guard.check(entry, waiting);
      if (verdict.mustLock) await guard.seal(waiting, temporary);
      else await fsp.copyFile(waiting, temporary, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE).then(() => fsp.chmod(temporary, 0o644));
      return verdict.mustLock;
    },
    // A file that was there already is looked at with the rest of the library.
    finish: async ({ savedAs, adopted }) => { if (guard && !adopted) await guard.keepCopy(savedAs, verdict.mustLock ? verdict.text : null); },
    clear: async () => { for (const one of new Set([waiting, temporary])) await fsp.rm(one, { force: true }); },
  };
}

// One file that is not a course item (a link someone asked to keep), under the same path and overwrite rules.
// entryOf(sha256, file) says what it is, for the check.
async function saveLoose({ root, folders, name, body, platform = process.platform, locker = null, guard = null, entryOf = () => ({}) }) {
  const file = await resolveTarget(root, fitPlanned(root, core.buildPath([...folders, name]), platform));
  const staged = stage(guard, file);
  try {
    const temporary = await staged.open();
    let outcome;
    if (typeof body === 'string') outcome = await writeText(temporary, body);
    else {
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      const stream = Readable.fromWeb(body.body);
      stream.on('data', (chunk) => { hash.update(chunk); bytes += chunk.length; });
      await pipeline(stream, fs.createWriteStream(temporary, { mode: 0o644, flags: 'wx' }));
      outcome = { bytes, sha256: hash.digest('hex') };
    }
    const isLocked = await staged.admit(entryOf(outcome.sha256, file));
    const result = await publish(root, staged.temporary, file, outcome, null, { isLocked, locker });
    await staged.finish(result);
    return { path: result.savedAs, alreadyHad: result.adopted, ...outcome };
  } finally { await staged.clear(); }
}

async function writeText(temporary, text) {
  await fsp.writeFile(temporary, text, { mode: 0o644, flag: 'wx' });
  return { bytes: Buffer.byteLength(text), sha256: crypto.createHash('sha256').update(text).digest('hex') };
}

async function loadManifest(file) {
  try { return core.parseManifest(JSON.parse(await fsp.readFile(file, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') return core.emptyManifest();
    throw new Error('The Avenue ledger could not be read, so nothing was synced. Check avenue-manifest.json in the app data folder.');
  }
}

async function saveManifest(file, manifest) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.part`;
  try {
    await fsp.writeFile(temporary, JSON.stringify(manifest, null, 2), { mode: 0o600, flag: 'wx' });
    await fsp.rename(temporary, file);
  } finally { await fsp.rm(temporary, { force: true }); }
}

const AVENUE_ORIGIN = 'https://avenue.cllmcmaster.ca';
const CONCURRENCY = 3;

function newCrawler(fetchFn, settings, sleep) {
  const http = {
    get: async (url) => {
      const response = await fetchFn(url);
      return { status: response.status, body: await response.text() };
    },
  };
  return new core.D2LCrawler(new core.D2LClient(http, { sleep }), { kinds: settings.kinds });
}

// The enrolled courses that are still active, each tagged with a folder name that is unique among them.
async function listCourses(fetchFn, sleep) {
  const crawler = newCrawler(fetchFn, core.DEFAULT_SETTINGS, sleep);
  const seen = new Set();
  return (await crawler.listCourses()).filter((course) => course.isActive).map((course) => {
    let folder = core.courseFolderName(course);
    if (seen.has(folder.toLowerCase())) folder = `${folder} (${course.orgUnitId})`;
    seen.add(folder.toLowerCase());
    return { ...course, code: folder, original: course };
  });
}

// The course a person means: its folder name, its Avenue id, or a unique fragment of its code or name.
function resolveCourse(courses, wanted) {
  const text = String(wanted ?? '').trim().toLowerCase();
  if (!text) throw new Error('Name a course.');
  const exact = courses.find((c) => c.orgUnitId === text || c.code.toLowerCase() === text);
  if (exact) return exact;
  const partial = courses.filter((c) => `${c.code} ${c.name}`.toLowerCase().includes(text));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) throw new Error(`"${wanted}" matches ${partial.map((c) => c.code).join(', ')}. Be more specific.`);
  // The name asked for is not repeated: a label in its place would confirm that a person is on a class list.
  throw new Error(`No course matches that name. Known: ${courses.map((c) => c.code).join(', ') || 'none yet'}.`);
}

// Topics whose title, kind or module path contain every word, case-insensitive.
function matchTopics(topics, words = []) {
  const matches = catalogs.wordMatcher(words);
  return topics.filter((topic) => matches(`${topic.title} ${topic.kind} ${topic.modulePath.join(' ')} ${topic.suggestedFileName || ''}`));
}

const isServerError = (skip) => skip.reason === 'server-error';

// What a course holds, from the catalog while it is fresh, otherwise crawled from Avenue (and remembered).
// `gaps` names the parts Avenue had an error for. Such a list is never remembered: it would pass for the whole course.
// `ensure` runs only when Avenue is actually needed, so a cached answer works with no sign-in at all.
async function courseCatalog({ fetchFn, course, catalog = null, ensure = async () => {}, kinds, fresh = false, now = () => new Date(), sleep }) {
  const wanted = kinds || core.DEFAULT_SETTINGS.kinds;
  const cached = await catalog?.get(course.orgUnitId);
  if (cached && !fresh && cached.kinds === catalogs.kindsKey(wanted) && catalogs.isFresh(cached.fetchedAt, now().getTime())) return { ...cached, gaps: [] };
  await ensure();
  const outcome = await newCrawler(fetchFn, { ...core.DEFAULT_SETTINGS, kinds: wanted }, sleep).crawlCourse(course);
  const entry = {
    code: course.code, kinds: catalogs.kindsKey(wanted), fetchedAt: now().toISOString(),
    records: catalogs.toRecords(outcome.topics, core.keyOf), skipped: core.countSkips({ [course.orgUnitId]: outcome.skips }),
    deadlines: outcome.deadlines, deadlinesAt: now().toISOString(),
  };
  const gaps = outcome.skips.filter(isServerError).map((skip) => skip.detail);
  if (!gaps.length) await remember(catalog, course.orgUnitId, entry);
  return { ...entry, gaps };
}

// What a course holds on Avenue, so a person or an agent can choose before anything is downloaded.
// `clean` hides personal details in a record first, so searching for a classmate cannot confirm that they are there.
async function findTopics({ course, words = [], manifestFile, clean = (record) => record, ...rest }) {
  const manifest = await loadManifest(manifestFile);
  const entry = await courseCatalog({ course, ...rest });
  return {
    course: course.code,
    total: entry.records.length,
    skipped: entry.skipped,
    gaps: entry.gaps,
    topics: catalogs.matchRecords(entry.records.map(clean), words).map((record) => ({
      id: record.id, course: course.code, kind: record.kind, title: record.title, module: record.module, revision: record.revision,
      downloaded: manifest.entries[record.id]?.status === 'ok',
    })),
  };
}

// Deadlines only: a lighter crawl than a whole course, remembered for as long as the catalog is fresh.
async function courseDeadlines({ fetchFn, course, catalog = null, ensure = async () => {}, kinds, fresh = false, now = () => new Date(), sleep }) {
  const cached = await catalog?.get(course.orgUnitId);
  if (cached?.deadlines && !fresh && catalogs.isFresh(cached.deadlinesAt, now().getTime())) return { deadlines: cached.deadlines, gaps: [] };
  await ensure();
  const { deadlines, skips } = await newCrawler(fetchFn, { ...core.DEFAULT_SETTINGS, kinds: kinds || core.DEFAULT_SETTINGS.kinds }, sleep).crawlDeadlines(course);
  const gaps = skips.filter(isServerError).map((skip) => skip.detail);
  if (!gaps.length) await remember(catalog, course.orgUnitId, { code: course.code, deadlines, deadlinesAt: now().toISOString() });
  return { deadlines, gaps };
}

// Asks each course in turn. What Avenue could not answer for is returned by name, and the other courses still count.
// `ask(course)` gives the names of the parts that failed, if any.
async function askEach(courses, ask) {
  const gaps = [];
  for (const course of courses) {
    try {
      const parts = (await ask(course)) || [];
      if (parts.length) gaps.push(`${course.code} (${parts.join(', ')})`);
    } catch (error) {
      if (!/failed with (429|5\d\d)/.test(error.message)) throw error;
      gaps.push(course.code);
    }
  }
  return gaps;
}

// Marks and calendar events straight from Avenue: they are asked about because they may have just changed.
async function courseGrades({ fetchFn, course }) {
  const book = await newCrawler(fetchFn, core.DEFAULT_SETTINGS).readGrades(course);
  return { rows: book?.rows || [], final: book?.final?.DisplayedGrade || '', closed: !book };
}
// Everyone in a course, for hiding their names from assistants. A course may keep its list closed.
async function classList({ fetchFn, courseId }) {
  const response = await fetchFn(`${AVENUE_ORIGIN}/d2l/api/le/1.99/${courseId}/classlist/`);
  if ([403, 404].includes(response.status)) return { closed: true };
  if (!response.ok) throw new Error(`Avenue answered ${response.status} for a class list.`);
  const rows = JSON.parse(await response.text());
  if (!Array.isArray(rows)) throw new Error('Avenue sent a class list in an unknown form.');
  return { people: rows.map((row) => [row.Identifier, row.FirstName, row.LastName, row.DisplayName, row.Username, row.ClasslistRoleDisplayName].map((value) => String(value ?? ''))) };
}
const courseEvents = ({ fetchFn, course }) => newCrawler(fetchFn, core.DEFAULT_SETTINGS).readEvents(course);

const named = (list) => list.map((skip) => `${skip.detail}${skip.count > 1 ? ` (${skip.count})` : ''}`).join(', ');

// One pass: crawl the wanted courses, plan against the ledger, download what is new.
// `pick(course)` -> { enabled, destination } or null; `only` is a set of topic ids (from findTopics) that limits
// the pass to those items, and then only the courses they belong to are crawled.
async function runAvenueSync(deps) {
  const {
    fetchFn, root, manifestFile, log = () => {}, setProgress = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => new Date(), platform = process.platform, overrides = {}, pick = () => ({ enabled: true, destination: '' }),
    openMedia = async () => { throw new Error('This video can only be downloaded by the app.'); }, verifyLegacy = true, only = null, index = null, onCourses = () => {}, catalog = null,
    locker = null, guard = null,
  } = deps;
  const settings = { ...core.DEFAULT_SETTINGS, ...overrides, concurrency: CONCURRENCY };
  const crawler = newCrawler(fetchFn, settings, sleep);
  let manifest = await loadManifest(manifestFile);

  setProgress({ phase: 'crawling', done: 0, total: 0 });
  const all = await listCourses(fetchFn, sleep);
  onCourses(all);
  const wantedIds = only ? new Set([...only].map((id) => id.split('/')[0])) : null;
  const courses = all.filter((course) => (wantedIds ? wantedIds.has(course.orgUnitId) : pick(course)?.enabled));
  if (!courses.length) log(all.length ? 'Avenue: no course is switched on.' : 'Avenue: no active courses found on your account.');
  manifest = core.rememberCourses(manifest, courses);

  const work = [];
  const skips = {};
  const have = []; // asked for by id, and already on disk
  const found = new Set();
  let unchanged = 0;
  let failed = 0;
  let refused = 0;
  const unread = new Set(); // courses with a part Avenue could not answer for, so an id not found there may still exist
  for (const course of courses) {
    let outcome;
    try { outcome = await crawler.crawlCourse(course); } catch (error) {
      // A course Avenue cannot answer for right now must not stop the others.
      if (error.expired) throw error;
      failed += 1;
      unread.add(course.orgUnitId);
      log(`Avenue: ${course.code} could not be read: ${error.message}`, 'error');
      continue;
    }
    if (outcome.skips.length) skips[course.orgUnitId] = outcome.skips;
    const troubled = outcome.skips.filter(isServerError);
    const closed = outcome.skips.filter((skip) => !isServerError(skip));
    if (troubled.length) unread.add(course.orgUnitId);
    // The pass already walked the course, so the catalog is refreshed for free, unless the walk has a hole in it.
    if (!troubled.length) await remember(catalog, course.orgUnitId, {
      code: course.code, kinds: catalogs.kindsKey(settings.kinds), fetchedAt: now().toISOString(), records: catalogs.toRecords(outcome.topics, core.keyOf),
      skipped: core.countSkips({ [course.orgUnitId]: outcome.skips }),
      deadlines: outcome.deadlines, deadlinesAt: now().toISOString(),
    });
    const plan = core.planCourse(course, outcome.topics, manifest, settings);
    unchanged += plan.unchanged;
    const destination = pick(course)?.destination || '';
    const place = (relative) => {
      const [first, ...rest] = relative.split('/');
      return destination && first !== '_media' ? [destination, ...rest].join('/') : relative;
    };
    const planned = new Set(plan.planned.map((item) => core.keyOf(item.topic)));
    for (const item of plan.planned) {
      if (only && !only.has(core.keyOf(item.topic))) continue;
      work.push({ ...item, target: place(item.path), course });
    }
    // Recheck the ledger on full passes too. A file may have moved or the root may have changed.
    for (const topic of outcome.topics) {
      const key = core.keyOf(topic);
      if ((only && !only.has(key)) || found.has(key)) continue;
      found.add(key);
      const entry = manifest.entries[key];
      if (planned.has(key) || entry?.status !== 'ok' || !settings.kinds[topic.kind]) continue;
      // Scheduled runs must not silently download a student's entire old library.
      // Explicit Sync now or an individual read/get can verify an older entry.
      if (!entry.sha256 && !verifyLegacy && await safeFile(root, entry.savedAs, undefined, locker)) continue;
      if (entry.sha256 && await safeFile(root, entry.savedAs, entry.sha256, locker)) {
        if (only) have.push(entry.savedAs);
      } else {
        unchanged -= 1;
        work.push({ topic, path: entry.path, target: place(entry.path), course });
      }
    }
    log(`Avenue: ${course.code} has ${outcome.topics.length} items.${closed.length ? ` Not open to your account: ${named(closed)}.` : ''}`);
    if (troubled.length) log(`Avenue: ${course.code} had an error on Avenue's side for ${named(troubled)}. The next pass asks again.`, 'error');
  }

  let done = 0;
  let downloaded = 0;
  let adopted = 0;
  const saved = [];
  setProgress({ phase: 'downloading', done, total: work.length });
  const pool = new core.ConcurrencyPool(CONCURRENCY);
  // The pool keeps running its other tasks after one throws, so a lapsed session is noted and the rest skipped.
  let expired = null;
  await pool.map(work, async ({ topic, path: planned, target: wanted, course }) => {
    if (expired) return;
    try {
      const file = await resolveTarget(root, fitPlanned(root, wanted, platform));
      const staged = stage(guard, file);
      try {
        const temporary = await staged.open();
        const outcome = topic.inlineBody !== null ? await writeText(temporary, topic.inlineBody)
          // A video's address is short-lived and belongs to its player, so each attempt asks for a new one.
          : await downloadTo({ fetchFn: topic.kind === 'video' ? openMedia : fetchFn, url: topic.downloadUrl, file, temporary, sleep, root });
        const previous = manifest.entries[core.keyOf(topic)];
        // A copy the student put elsewhere is never taken for the app's own page: the next change would overwrite it.
        const isOurs = core.isLive(topic) && previous?.sha256 && await safeFile(root, previous.savedAs, previous.sha256, locker);
        const isLocked = await staged.admit({ id: core.keyOf(topic), title: topic.title, course: course.orgUnitId, kind: topic.kind, savedAs: isOurs ? previous.savedAs : file });
        const result = isOurs ? await replaceFile(root, staged.temporary, previous.savedAs, isLocked) : await publish(root, staged.temporary, file, outcome, index, { isLive: core.isLive(topic), isLocked, locker });
        await staged.finish(result);
        if (result.adopted) adopted += 1;
        else downloaded += 1;
        saved.push(result.savedAs);
        manifest = core.recordResult(manifest, topic, planned, 'ok', { bytes: outcome.bytes, savedAs: result.savedAs, at: now().toISOString() });
        manifest.entries[core.keyOf(topic)].sha256 = outcome.sha256;
      } finally { await staged.clear(); }
    } catch (error) {
      if (error.expired) { expired = error; return; }
      manifest = core.recordResult(manifest, topic, planned, 'failed', { error: error.message });
      // An instructor can list a file and keep it closed. That is no fault of the pass, unless the file was asked for.
      if (!only && /failed with 403$/.test(error.message)) {
        refused += 1;
        log(`Avenue: ${topic.title} is not open to your account. The next pass asks again.`);
      } else {
        failed += 1;
        log(`Avenue: ${topic.title} failed: ${error.message}`, 'error');
      }
    }
    done += 1;
    setProgress({ phase: 'downloading', done, total: work.length });
  });

  // What did download is kept, so the rerun after signing in starts where this one stopped.
  if (expired) { await saveManifest(manifestFile, manifest); throw expired; }
  const finishedAt = now().toISOString();
  // A targeted pass must not claim the whole course is synced, or a later full sync would trust it.
  if (!only && !failed) for (const course of courses) manifest = core.markCourseSynced(manifest, course.orgUnitId, finishedAt);
  await saveManifest(manifestFile, only || failed ? manifest : { ...manifest, lastSyncedAt: finishedAt });
  const absent = only ? [...only].filter((id) => !found.has(id)) : [];
  const isUnread = (id) => unread.has(id.split('/')[0]);
  const missing = absent.filter((id) => !isUnread(id));
  const unknown = absent.filter(isUnread);
  return { courses: courses.length, downloaded, adopted, unchanged, failed, skipped: core.countSkips(skips) + refused, saved: [...saved, ...have], have: have.length, missing, unknown, finishedAt };
}

function summarize(result) {
  const parts = [`${result.downloaded} new`];
  if (result.adopted) parts.push(`${result.adopted} already on disk`);
  if (result.failed) parts.push(`${result.failed} failed`);
  const tail = result.skipped ? ` ${result.skipped} item${result.skipped === 1 ? '' : 's'} unreachable.` : '';
  return `Avenue sync: ${parts.join(', ')} across ${result.courses} course${result.courses === 1 ? '' : 's'}.${tail}`;
}

module.exports = { AVENUE_ORIGIN, listCourses, resolveCourse, matchTopics, findTopics, courseCatalog, courseDeadlines, courseGrades, courseEvents, classList, askEach, runAvenueSync, summarize, resolveTarget, safeFile, hashFile, loadManifest, saveLoose };
