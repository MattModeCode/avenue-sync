'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const core = require('./core.cjs');
const { fitRelative } = require('../path-fit.cjs');
const catalogs = require('./catalog.cjs');

const DOWNLOAD_ATTEMPTS = 3;
const RETRY_BASE_MS = 800;
const HTML_OK = /\.html?$/i;
// Windows only: a long course path shortens the file's name, then its folders. Other systems keep the planned path.
const fitPlanned = (root, relative, platform) => fitRelative(root, relative.split('/'), { platform }).join('/');

// A failed write only costs a later crawl, so it must never stop a search or a sync.
const remember = (catalog, courseId, entry) => catalog?.put(courseId, entry).catch(() => {});

const exists = (file) => fsp.access(file).then(() => true, () => false);

async function freeName(root, relative) {
  const { dir, name, ext } = path.parse(relative);
  for (let n = 2; n < 10000; n += 1) {
    const candidate = path.join(dir, `${name} (${n})${ext}`);
    if (!(await exists(path.join(root, candidate)))) return candidate;
  }
  throw new Error(`No free file name for ${relative}`);
}

// Never overwrites: a file already on disk is adopted on first sight, and a changed
// revision lands beside the old copy under a numbered name.
async function resolveTarget(root, relative, hasEntry) {
  if (!core.isConfined(relative)) throw new Error(`Refusing path outside the course folder: ${relative}`);
  if (!(await exists(path.join(root, relative)))) return { relative, adopt: false };
  if (!hasEntry) return { relative, adopt: true };
  return { relative: await freeName(root, relative), adopt: false };
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

async function atomicWrite(file, writer) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.part`;
  try {
    const result = await writer(temporary);
    await fsp.rename(temporary, file);
    return result;
  } catch (error) {
    await fsp.rm(temporary, { force: true });
    throw error;
  }
}

async function downloadTo(fetchFn, url, file, sleep) {
  let lastError;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchFn(url);
      if (!response.ok) throw new Error(`Download failed with ${response.status}`);
      if ((response.headers.get('content-type') || '').includes('text/html') && !HTML_OK.test(file)) {
        throw new Error('Avenue sent a web page instead of the file; the session may have expired');
      }
      return await atomicWrite(file, async (temporary) => {
        const hash = crypto.createHash('sha256');
        let bytes = 0;
        const body = Readable.fromWeb(response.body);
        body.on('data', (chunk) => { hash.update(chunk); bytes += chunk.length; });
        await pipeline(body, fs.createWriteStream(temporary, { mode: 0o644 }));
        return { bytes, sha256: hash.digest('hex') };
      });
    } catch (error) {
      // A lapsed session will not come back by asking again; the job signs in and reruns instead.
      if (error.expired) throw error;
      lastError = error;
      if (attempt < DOWNLOAD_ATTEMPTS) await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

async function writeText(file, text) {
  return atomicWrite(file, async (temporary) => {
    await fsp.writeFile(temporary, text, { mode: 0o644 });
    return { bytes: Buffer.byteLength(text), sha256: crypto.createHash('sha256').update(text).digest('hex') };
  });
}

async function loadManifest(file) {
  try { return core.parseManifest(JSON.parse(await fsp.readFile(file, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') return core.emptyManifest();
    throw new Error('The Avenue ledger could not be read, so nothing was synced. Check avenue-manifest.json in the app data folder.');
  }
}

async function saveManifest(file, manifest) {
  await atomicWrite(file, (temporary) => fsp.writeFile(temporary, JSON.stringify(manifest, null, 2), { mode: 0o600 }));
}

const AVENUE_ORIGIN = 'https://avenue.cllmcmaster.ca';
const CONCURRENCY = 3;

function newCrawler(fetchFn, settings) {
  const http = {
    get: async (url) => {
      const response = await fetchFn(url);
      return { status: response.status, body: await response.text() };
    },
  };
  return new core.D2LCrawler(new core.D2LClient(http), { kinds: settings.kinds });
}

// The enrolled courses that are still active, each tagged with a folder name that is unique among them.
async function listCourses(fetchFn) {
  const crawler = newCrawler(fetchFn, core.DEFAULT_SETTINGS);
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
  throw new Error(`No course matches "${wanted}". Known: ${courses.map((c) => c.code).join(', ') || 'none yet'}.`);
}

// Topics whose title, kind or module path contain every word, case-insensitive.
function matchTopics(topics, words = []) {
  const matches = catalogs.wordMatcher(words);
  return topics.filter((topic) => matches(`${topic.title} ${topic.kind} ${topic.modulePath.join(' ')} ${topic.suggestedFileName || ''}`));
}

// What a course holds, from the catalog while it is fresh, otherwise crawled from Avenue (and remembered).
// `ensure` runs only when Avenue is actually needed, so a cached answer works with no sign-in at all.
async function courseCatalog({ fetchFn, course, catalog = null, ensure = async () => {}, kinds, fresh = false, now = () => new Date() }) {
  const wanted = kinds || core.DEFAULT_SETTINGS.kinds;
  const cached = await catalog?.get(course.orgUnitId);
  if (cached && !fresh && cached.kinds === catalogs.kindsKey(wanted) && catalogs.isFresh(cached.fetchedAt, now().getTime())) return cached;
  await ensure();
  const outcome = await newCrawler(fetchFn, { ...core.DEFAULT_SETTINGS, kinds: wanted }).crawlCourse(course);
  const entry = {
    code: course.code, kinds: catalogs.kindsKey(wanted), fetchedAt: now().toISOString(),
    records: catalogs.toRecords(outcome.topics, core.keyOf), skipped: core.countSkips({ [course.orgUnitId]: outcome.skips }),
    deadlines: outcome.deadlines, deadlinesAt: now().toISOString(),
  };
  await remember(catalog, course.orgUnitId, entry);
  return entry;
}

// What a course holds on Avenue, so a person or an agent can choose before anything is downloaded.
async function findTopics({ course, words = [], manifestFile, ...rest }) {
  const manifest = await loadManifest(manifestFile);
  const entry = await courseCatalog({ course, ...rest });
  return {
    course: course.code,
    total: entry.records.length,
    skipped: entry.skipped,
    topics: catalogs.matchRecords(entry.records, words).map((record) => ({
      id: record.id, course: course.code, kind: record.kind, title: record.title, module: record.module, revision: record.revision,
      downloaded: manifest.entries[record.id]?.status === 'ok',
    })),
  };
}

// Deadlines only: a lighter crawl than a whole course, remembered for as long as the catalog is fresh.
async function courseDeadlines({ fetchFn, course, catalog = null, ensure = async () => {}, kinds, fresh = false, now = () => new Date() }) {
  const cached = await catalog?.get(course.orgUnitId);
  if (cached?.deadlines && !fresh && catalogs.isFresh(cached.deadlinesAt, now().getTime())) return cached.deadlines;
  await ensure();
  const { deadlines } = await newCrawler(fetchFn, { ...core.DEFAULT_SETTINGS, kinds: kinds || core.DEFAULT_SETTINGS.kinds }).crawlDeadlines(course);
  await remember(catalog, course.orgUnitId, { code: course.code, deadlines, deadlinesAt: now().toISOString() });
  return deadlines;
}

// One pass: crawl the wanted courses, plan against the ledger, download what is new.
// `pick(course)` -> { enabled, destination } or null; `only` is a set of topic ids (from findTopics) that limits
// the pass to those items, and then only the courses they belong to are crawled.
async function runAvenueSync(deps) {
  const {
    fetchFn, root, manifestFile, log = () => {}, setProgress = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => new Date(), platform = process.platform, overrides = {}, pick = () => ({ enabled: true, destination: '' }),
    only = null, index = null, onCourses = () => {}, catalog = null,
  } = deps;
  const settings = { ...core.DEFAULT_SETTINGS, ...overrides, concurrency: CONCURRENCY };
  const crawler = newCrawler(fetchFn, settings);
  let manifest = await loadManifest(manifestFile);

  setProgress({ phase: 'crawling', done: 0, total: 0 });
  const all = await listCourses(fetchFn);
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
  for (const course of courses) {
    const outcome = await crawler.crawlCourse(course);
    if (outcome.skips.length) skips[course.orgUnitId] = outcome.skips;
    // The pass already walked the course, so the catalog is refreshed for free.
    await remember(catalog, course.orgUnitId, {
      code: course.code, kinds: catalogs.kindsKey(settings.kinds), fetchedAt: now().toISOString(), records: catalogs.toRecords(outcome.topics, core.keyOf),
      skipped: core.countSkips({ [course.orgUnitId]: outcome.skips }), deadlines: outcome.deadlines, deadlinesAt: now().toISOString(),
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
    // An id that is already downloaded still answers with its path; one whose file was deleted is fetched again.
    if (only) {
      for (const topic of outcome.topics) {
        const key = core.keyOf(topic);
        if (!only.has(key)) continue;
        found.add(key);
        const entry = manifest.entries[key];
        if (planned.has(key) || entry?.status !== 'ok' || !entry.savedAs) continue;
        if (await exists(entry.savedAs)) have.push(entry.savedAs);
        else work.push({ topic, path: entry.path, target: place(entry.path), course });
      }
    }
    log(`Avenue: ${course.code} has ${outcome.topics.length} items.`);
  }

  let done = 0;
  let downloaded = 0;
  let adopted = 0;
  let failed = 0;
  const saved = [];
  setProgress({ phase: 'downloading', done, total: work.length });
  const pool = new core.ConcurrencyPool(CONCURRENCY);
  // The pool keeps running its other tasks after one throws, so a lapsed session is noted and the rest skipped.
  let expired = null;
  await pool.map(work, async ({ topic, path: planned, target: wanted, course }) => {
    if (expired) return;
    try {
      const hasEntry = Boolean(manifest.entries[core.keyOf(topic)]);
      const target = await resolveTarget(root, fitPlanned(root, wanted, platform), hasEntry);
      const file = path.join(root, target.relative);
      let savedAs = file;
      let outcome;
      if (target.adopt) {
        outcome = { bytes: (await fsp.stat(file)).size };
        adopted += 1;
      } else {
        outcome = topic.inlineBody !== null ? await writeText(file, topic.inlineBody) : await downloadTo(fetchFn, topic.downloadUrl, file, sleep);
        downloaded += 1;
        // The same name and size already on disk means this download is a double, so it goes.
        // Same name and size is only a hint; the bytes must match too, or two different files would collapse into one.
        const twin = index?.lookup(path.basename(file), outcome.bytes);
        if (twin && twin !== file && (await hashFile(twin).catch(() => null)) === outcome.sha256) { await fsp.rm(file, { force: true }); savedAs = twin; downloaded -= 1; adopted += 1; } else index?.add(file, outcome.bytes);
      }
      saved.push(savedAs);
      manifest = core.recordResult(manifest, topic, planned, 'ok', { bytes: outcome.bytes, savedAs, at: now().toISOString() });
    } catch (error) {
      if (error.expired) { expired = error; return; }
      failed += 1;
      manifest = core.recordResult(manifest, topic, planned, 'failed', { error: error.message });
      log(`Avenue: ${topic.title} failed: ${error.message}`, 'error');
    }
    done += 1;
    setProgress({ phase: 'downloading', done, total: work.length });
  });

  // What did download is kept, so the rerun after signing in starts where this one stopped.
  if (expired) { await saveManifest(manifestFile, manifest); throw expired; }
  const finishedAt = now().toISOString();
  // A targeted pass must not claim the whole course is synced, or a later full sync would trust it.
  if (!only) for (const course of courses) manifest = core.markCourseSynced(manifest, course.orgUnitId, finishedAt);
  await saveManifest(manifestFile, only ? manifest : { ...manifest, lastSyncedAt: finishedAt });
  const missing = only ? [...only].filter((id) => !found.has(id)) : [];
  return { courses: courses.length, downloaded, adopted, unchanged, failed, skipped: core.countSkips(skips), saved: [...saved, ...have], have: have.length, missing, finishedAt };
}

function summarize(result) {
  const parts = [`${result.downloaded} new`];
  if (result.adopted) parts.push(`${result.adopted} already on disk`);
  if (result.failed) parts.push(`${result.failed} failed`);
  const tail = result.skipped ? ` ${result.skipped} item${result.skipped === 1 ? '' : 's'} unreachable.` : '';
  return `Avenue sync: ${parts.join(', ')} across ${result.courses} course${result.courses === 1 ? '' : 's'}.${tail}`;
}

module.exports = { AVENUE_ORIGIN, listCourses, resolveCourse, matchTopics, findTopics, courseCatalog, courseDeadlines, runAvenueSync, summarize, resolveTarget, loadManifest };
