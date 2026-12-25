'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const a = require('../src/sync/avenue/sync.cjs');
const { createFakeAvenue } = require('./helpers/fake-avenue.cjs');

const sleep = async () => {};
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-sync-test-'));
const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

test('lists only active enrolments, each with its own folder name', async () => {
  const courses = await a.listCourses(createFakeAvenue().fetchFn);
  assert.deepEqual(courses.map((c) => c.code), ['DEMO 1A03', 'SAMP 1B03']);
});

test('two enrolments with the same code get distinct folders', async () => {
  const { fetchFn } = createFakeAvenue();
  const doubled = async (url) => {
    const res = await fetchFn(url);
    if (!url.includes('myenrollments')) return res;
    const body = await res.json();
    body.Items[1].OrgUnit.Name = 'DEMO 1A03: Tutorial';
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const codes = (await a.listCourses(doubled)).map((c) => c.code);
  assert.equal(new Set(codes.map((c) => c.toLowerCase())).size, 2);
});

test('resolveCourse takes a code, an id or a unique fragment, and refuses ambiguity', async () => {
  const courses = await a.listCourses(createFakeAvenue().fetchFn);
  assert.equal(a.resolveCourse(courses, 'demo 1a03').orgUnitId, '100');
  assert.equal(a.resolveCourse(courses, '200').code, 'SAMP 1B03');
  assert.equal(a.resolveCourse(courses, 'physics').orgUnitId, '200');
  assert.throws(() => a.resolveCourse(courses, '1'), /matches/);
  assert.throws(() => a.resolveCourse(courses, 'chemistry'), /No course matches/);
  assert.throws(() => a.resolveCourse(courses, ''), /Name a course/);
});

test('matchTopics needs every word, in title, kind or module', () => {
  const topics = [
    { title: 'Syllabus', kind: 'file', modulePath: ['Week 1'], suggestedFileName: 'Syllabus.pdf' },
    { title: 'Lecture 1 slides', kind: 'file', modulePath: ['Week 1'], suggestedFileName: 'lec1.pdf' },
  ];
  assert.equal(a.matchTopics(topics, []).length, 2);
  assert.equal(a.matchTopics(topics, ['SYLLABUS']).length, 1);
  assert.equal(a.matchTopics(topics, ['week', 'slides']).length, 1);
  assert.equal(a.matchTopics(topics, ['syllabus', 'slides']).length, 0);
});

test('findTopics lists matches with ids and does not write anything', async () => {
  const dir = temp();
  const { fetchFn } = createFakeAvenue();
  const [course] = await a.listCourses(fetchFn);
  const found = await a.findTopics({ fetchFn, course, words: ['syllabus'], manifestFile: path.join(dir, 'm.json') });
  assert.deepEqual(found.topics.map((t) => [t.id, t.downloaded]), [['100/file/10', false]]);
  assert.equal(found.total, 2);
  assert.deepEqual(files(dir), []);
});

test('get downloads only the chosen item, and a second get finds it already done', async () => {
  const dir = temp();
  const root = path.join(dir, 'out');
  const manifestFile = path.join(dir, 'm.json');
  const { fetchFn } = createFakeAvenue();
  const deps = { fetchFn, sleep, root, manifestFile, only: new Set(['100/file/10']), pick: () => ({ enabled: true, destination: '' }) };
  const first = await a.runAvenueSync(deps);
  assert.equal(first.downloaded, 1);
  assert.equal(first.saved.length, 1);
  assert.match(first.saved[0], /Syllabus\.pdf$/);
  assert.equal(fs.readFileSync(first.saved[0], 'utf8'), 'syllabus bytes');
  assert.equal(files(root).length, 1);
  const second = await a.runAvenueSync(deps);
  assert.equal(second.downloaded, 0);
  assert.deepEqual(second.saved, first.saved, 'an id already downloaded still answers with its path');
  assert.equal(second.have, 1);
  fs.rmSync(first.saved[0]);
  const third = await a.runAvenueSync(deps);
  assert.equal(third.downloaded, 1, 'a deleted file is fetched again');
  assert.equal(fs.readFileSync(third.saved[0], 'utf8'), 'syllabus bytes');
  const found = await a.findTopics({ fetchFn, course: (await a.listCourses(fetchFn))[0], words: [], manifestFile });
  assert.deepEqual(found.topics.map((t) => t.downloaded), [true, false]);
});

test('a full sync downloads every enabled course and skips switched-off ones', async () => {
  const dir = temp();
  const root = path.join(dir, 'out');
  const { fetchFn } = createFakeAvenue();
  const pick = (course) => ({ enabled: course.orgUnitId === '100', destination: '' });
  const result = await a.runAvenueSync({ fetchFn, sleep, root, manifestFile: path.join(dir, 'm.json'), pick });
  assert.equal(result.courses, 1);
  assert.equal(result.downloaded, 2);
  const again = await a.runAvenueSync({ fetchFn, sleep, root, manifestFile: path.join(dir, 'm.json'), pick });
  assert.equal(again.downloaded, 0);
});

test('a chosen folder replaces the course folder, and cannot escape the root', async () => {
  const dir = temp();
  const root = path.join(dir, 'out');
  const { fetchFn } = createFakeAvenue();
  await a.runAvenueSync({ fetchFn, sleep, root, manifestFile: path.join(dir, 'm.json'), pick: () => ({ enabled: true, destination: 'Calc' }), only: new Set(['100/file/10']) });
  assert.ok(files(root).every((f) => path.relative(root, f).startsWith('Calc')));
  await assert.rejects(() => a.resolveTarget(root, '../evil.txt', false), /outside/);
});

test('the course list is reported to the caller for caching', async () => {
  const dir = temp();
  let seen = null;
  await a.runAvenueSync({ fetchFn: createFakeAvenue().fetchFn, root: path.join(dir, 'o'), manifestFile: path.join(dir, 'm.json'), pick: () => null, onCourses: (list) => { seen = list; } });
  assert.equal(seen.length, 2);
});

test('ids that match nothing come back as missing', async () => {
  const dir = temp();
  const result = await a.runAvenueSync({ fetchFn: createFakeAvenue().fetchFn, sleep, root: path.join(dir, 'o'), manifestFile: path.join(dir, 'm.json'), only: new Set(['100/file/10', '100/file/999', '777/file/1']) });
  assert.deepEqual(result.missing.sort(), ['100/file/999', '777/file/1']);
  assert.equal(result.downloaded, 1);
});

test('a download is dropped as a duplicate only when its bytes match, not just its name and size', async () => {
  const dir = temp();
  const root = path.join(dir, 'out');
  const other = path.join(root, 'elsewhere');
  fs.mkdirSync(other, { recursive: true });
  // Same name and size as the real syllabus, different content.
  fs.writeFileSync(path.join(other, 'Syllabus.pdf'), 'SYLLABUS BYTES');
  const index = await require('../src/app/dedupe.cjs').buildIndex(root);
  const result = await a.runAvenueSync({ fetchFn: createFakeAvenue().fetchFn, sleep, root, manifestFile: path.join(dir, 'm.json'), only: new Set(['100/file/10']), index });
  assert.equal(result.downloaded, 1);
  assert.equal(fs.readFileSync(path.join(other, 'Syllabus.pdf'), 'utf8'), 'SYLLABUS BYTES');
  assert.equal(fs.readFileSync(result.saved[0], 'utf8'), 'syllabus bytes');
  // The same bytes elsewhere are a true duplicate.
  fs.writeFileSync(path.join(other, 'lec1.pdf'), 'lecture one bytes');
  const again = await a.runAvenueSync({ fetchFn: createFakeAvenue().fetchFn, sleep, root, manifestFile: path.join(dir, 'm2.json'), only: new Set(['100/file/11']), index: await require('../src/app/dedupe.cjs').buildIndex(root) });
  assert.equal(again.downloaded, 0);
  assert.equal(again.adopted, 1);
});

// ---- Catalog: search without walking Avenue every time ----

const { createCatalog } = require('../src/sync/avenue/catalog.cjs');

const contentRequests = (requests) => requests.filter((url) => url.includes('/content/')).length;

test('find answers from the catalog while it is fresh, and crawls again when stale or asked to', async () => {
  const dir = temp();
  const { fetchFn, requests } = createFakeAvenue();
  const catalog = createCatalog(path.join(dir, 'catalog.json'));
  const [course] = await a.listCourses(fetchFn);
  let clock = new Date('2026-12-04T12:00:00Z');
  const now = () => clock;
  const find = (extra = {}) => a.findTopics({ fetchFn, course, words: ['slides'], manifestFile: path.join(dir, 'm.json'), catalog, now, ...extra });
  const first = await find();
  assert.deepEqual(first.topics.map((t) => t.id), ['100/file/11']);
  const walked = contentRequests(requests);
  assert.ok(walked > 0);
  await find();
  assert.equal(contentRequests(requests), walked, 'a second search used the catalog');
  await find({ fresh: true });
  assert.ok(contentRequests(requests) > walked, 'fresh: true crawls again');
  const afterFresh = contentRequests(requests);
  clock = new Date('2026-12-04T12:16:00Z');
  await find();
  assert.ok(contentRequests(requests) > afterFresh, 'a catalog older than 15 minutes is stale');
});

test('a fresh catalog needs no sign-in: ensure runs only when Avenue is actually asked', async () => {
  const dir = temp();
  const { fetchFn } = createFakeAvenue();
  const catalog = createCatalog(path.join(dir, 'catalog.json'));
  const [course] = await a.listCourses(fetchFn);
  let ensured = 0;
  const ensure = async () => { ensured += 1; };
  const args = { fetchFn, course, words: [], manifestFile: path.join(dir, 'm.json'), catalog, ensure };
  await a.findTopics(args);
  await a.findTopics(args);
  assert.equal(ensured, 1);
});

test('the catalog survives a restart and is rewritten by a sync pass', async () => {
  const dir = temp();
  const file = path.join(dir, 'catalog.json');
  const { fetchFn, requests } = createFakeAvenue();
  await a.runAvenueSync({ fetchFn, sleep, root: path.join(dir, 'o'), manifestFile: path.join(dir, 'm.json'), only: new Set(['100/file/10']), catalog: createCatalog(file) });
  const reopened = createCatalog(file);
  const [course] = await a.listCourses(fetchFn);
  const before = contentRequests(requests);
  const found = await a.findTopics({ fetchFn, course, words: ['syllabus'], manifestFile: path.join(dir, 'm.json'), catalog: reopened });
  assert.equal(contentRequests(requests), before, 'the sync pass already filled it');
  assert.deepEqual(found.topics.map((t) => [t.id, t.downloaded]), [['100/file/10', true]]);
});

test('switching a kind off makes the cached copy stale', async () => {
  const dir = temp();
  const { fetchFn, requests } = createFakeAvenue();
  const catalog = createCatalog(path.join(dir, 'catalog.json'));
  const [course] = await a.listCourses(fetchFn);
  const args = { fetchFn, course, words: [], manifestFile: path.join(dir, 'm.json'), catalog };
  await a.findTopics({ ...args, kinds: { file: true, link: true, html: true } });
  const walked = contentRequests(requests);
  await a.findTopics({ ...args, kinds: { file: true, link: true, html: false } });
  assert.ok(contentRequests(requests) > walked);
});

test('a damaged catalog file is ignored, and concurrent updates all land', async () => {
  const dir = temp();
  const file = path.join(dir, 'catalog.json');
  fs.writeFileSync(file, '{not json');
  const catalog = createCatalog(file);
  assert.equal(await catalog.get('1'), null);
  await Promise.all([catalog.put('1', { code: 'A' }), catalog.put('2', { code: 'B' }), catalog.put('1', { fetchedAt: 'x' })]);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')).courses;
  assert.deepEqual(stored, { 1: { code: 'A', fetchedAt: 'x' }, 2: { code: 'B' } });
});

test('announcements are catalogued with their dates, and read back as text once downloaded', async () => {
  const dir = temp();
  const { fetchFn } = createFakeAvenue({ extras: true });
  const catalog = createCatalog(path.join(dir, 'catalog.json'));
  const [course] = await a.listCourses(fetchFn);
  const found = await a.findTopics({ fetchFn, course, words: ['room'], manifestFile: path.join(dir, 'm.json'), catalog });
  assert.deepEqual(found.topics.map((t) => [t.id, t.kind, t.revision]), [['100/announcement/55', 'announcement', '2026-12-02T12:00:00Z']]);
  const root = path.join(dir, 'o');
  const pass = await a.runAvenueSync({ fetchFn, sleep, root, manifestFile: path.join(dir, 'm.json'), only: new Set(['100/announcement/55']) });
  const { extract } = require('../src/app/extract.cjs');
  assert.match((await extract(pass.saved[0])).text, /The midterm moves to room 1\./);
});

test('a file that Avenue keeps closed does not make every pass fail, and is asked for again', async () => {
  const dir = temp();
  const { fetchFn } = createFakeAvenue();
  let isOpen = false;
  const guarded = async (url) => (!isOpen && /download\/11\//.test(url) ? new Response('', { status: 403 }) : fetchFn(url));
  const manifestFile = path.join(dir, 'm.json');
  const pass = (options = {}) => a.runAvenueSync({ fetchFn: guarded, sleep, root: path.join(dir, 'o'), manifestFile, ...options });
  const first = await pass();
  assert.deepEqual([first.downloaded, first.failed], [1, 0]);
  assert.ok(JSON.parse(fs.readFileSync(manifestFile)).lastSyncedAt, 'the pass counts as finished');
  assert.equal((await pass({ only: new Set(['100/file/11']) })).failed, 1, 'asked for by name, it is reported');
  isOpen = true;
  const later = await pass();
  assert.deepEqual([later.downloaded, later.failed, later.skipped], [1, 0, first.skipped - 1]);
});

test('deadlines are crawled once, cached, and carry their Avenue page', async () => {
  const dir = temp();
  const { fetchFn, requests } = createFakeAvenue({ extras: true });
  const catalog = createCatalog(path.join(dir, 'catalog.json'));
  const [course] = await a.listCourses(fetchFn);
  const { deadlines: first } = await a.courseDeadlines({ fetchFn, course, catalog });
  const quiz = first.find((d) => d.id === 'quiz-7');
  assert.equal(quiz.title, 'Quiz 3');
  assert.match(quiz.url, /quiz_summary\.d2l\?ou=100&qi=7/);
  const asked = requests.length;
  await a.courseDeadlines({ fetchFn, course, catalog });
  assert.equal(requests.length, asked, 'the second call used the cache');
});

test('a catalog that cannot be written never breaks a search, a deadline lookup or a sync pass', async () => {
  const dir = temp();
  const broken = { get: async () => null, put: async () => { throw new Error('EPERM: antivirus has the file open'); } };
  const { fetchFn } = createFakeAvenue({ extras: true });
  const [course] = await a.listCourses(fetchFn);
  const found = await a.findTopics({ fetchFn, course, words: ['syllabus'], manifestFile: path.join(dir, 'm.json'), catalog: broken });
  assert.equal(found.topics.length, 1);
  assert.ok((await a.courseDeadlines({ fetchFn, course, catalog: broken })).deadlines.length > 0);
  const pass = await a.runAvenueSync({ fetchFn, sleep, root: path.join(dir, 'o'), manifestFile: path.join(dir, 'm.json'), only: new Set(['100/file/10']), catalog: broken });
  assert.equal(pass.downloaded, 1);
});

test('a read racing the first update cannot bring back older data', async () => {
  const dir = temp();
  const file = path.join(dir, 'catalog.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, courses: { 1: { code: 'OLD' } } }));
  const catalog = createCatalog(file);
  await Promise.all([catalog.get('1'), catalog.put('2', { code: 'NEW' }), catalog.get('2')]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).courses).sort(), ['1', '2']);
});

test('the same deadline reported twice (folder and calendar) is listed once', () => {
  const { uniqueDeadlines } = require('../src/sync/avenue/catalog.cjs');
  const items = [
    { course: 'A', title: 'Assignment 4', dueAt: '2026-12-10T23:59:00.000Z' },
    { course: 'A', title: ' assignment 4 ', dueAt: '2026-12-10T23:59:00Z' },
    { course: 'B', title: 'Assignment 4', dueAt: '2026-12-10T23:59:00.000Z' },
    { course: 'A', title: 'Assignment 4', dueAt: '2026-12-11T23:59:00.000Z' },
  ];
  assert.equal(uniqueDeadlines(items).length, 3);
});

test('an existing target is reused only after a hash match, including on later passes', async () => {
  const dir = temp();
  const root = path.join(dir, 'out');
  const deps = { fetchFn: createFakeAvenue().fetchFn, sleep, root, manifestFile: path.join(dir, 'm.json'), only: new Set(['100/file/10']) };
  const [file] = (await a.runAvenueSync(deps)).saved;
  const second = await a.runAvenueSync({ ...deps, manifestFile: path.join(dir, 'other.json') });
  assert.equal(second.adopted, 1);
  assert.deepEqual(second.saved, [file]);
  fs.writeFileSync(file, 'SYLLABUS BYTES');
  const third = await a.runAvenueSync(deps);
  assert.equal(third.downloaded, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'SYLLABUS BYTES');
  assert.equal(fs.readFileSync(third.saved[0], 'utf8'), 'syllabus bytes');
  assert.match(third.saved[0], /Syllabus \(2\)\.pdf$/);
});

test('full sync restores missing files and replaces stale paths after a root change', async () => {
  const dir = temp();
  const deps = { fetchFn: createFakeAvenue().fetchFn, sleep, root: path.join(dir, 'out'), manifestFile: path.join(dir, 'm.json') };
  const first = await a.runAvenueSync(deps);
  fs.rmSync(first.saved[0]);
  const second = await a.runAvenueSync(deps);
  assert.deepEqual(second.saved, [first.saved[0]]);
  assert.equal(second.unchanged, 1);
  const root = path.join(dir, 'out2');
  const third = await a.runAvenueSync({ ...deps, root });
  assert.equal(third.downloaded, 2);
  assert.equal(third.unchanged, 0);
  assert.deepEqual(third.saved.sort(), files(root).sort());
});

test('concurrent downloads to one target preserve both distinct files', async () => {
  const dir = temp();
  const root = path.join(dir, 'out');
  const results = await Promise.all(['one', 'two'].map((body) => {
    const fake = createFakeAvenue();
    const fetchFn = (url) => url.endsWith('/DirectFileTopicDownload') ? new Response(body) : fake.fetchFn(url);
    return a.runAvenueSync({ fetchFn, sleep, root, manifestFile: path.join(dir, body), only: new Set(['100/file/10']) });
  }));
  assert.deepEqual(results.map((r) => fs.readFileSync(r.saved[0], 'utf8')), ['one', 'two']);
  assert.equal(files(root).length, 2);
});

test('background passes defer legacy verification until an explicit request', async () => {
  const dir = temp();
  const manifestFile = path.join(dir, 'm.json');
  const deps = { fetchFn: createFakeAvenue().fetchFn, sleep, root: path.join(dir, 'out'), manifestFile };
  await a.runAvenueSync(deps);
  const manifest = await a.loadManifest(manifestFile);
  for (const entry of Object.values(manifest.entries)) delete entry.sha256;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const automatic = await a.runAvenueSync({ ...deps, verifyLegacy: false });
  assert.equal(automatic.downloaded + automatic.adopted, 0);
  const explicit = await a.runAvenueSync(deps);
  assert.equal(explicit.adopted, 2);
  assert.ok(Object.values((await a.loadManifest(manifestFile)).entries).every((e) => e.sha256));
});
