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
