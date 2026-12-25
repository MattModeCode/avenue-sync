'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const a = require('../src/sync/avenue/sync.cjs');
const { createCatalog } = require('../src/sync/avenue/catalog.cjs');
const { createPages } = require('../src/app/pages.cjs');
const { htmlToText, htmlLinks } = require('../src/app/extract.cjs');
const { validate } = require('../src/app/settings.cjs');

// One invented course with every tool switched on. `routes` replaces or adds answers; a number is a status.
const ORIGIN = 'https://avenue.cllmcmaster.ca';
const rich = (html) => ({ Text: '', Html: html });
const HISTORY = (id, name) => `<table><tr><th>Submission ID</th></tr><tr><td>9</td><td><a href="/d2l/common/viewFile.d2lfile/Database/${Buffer.from(id).toString('base64')}/${name}?ou=100">${name}</a></td><td>Oct 5, 2026 4:37 PM</td></tr></table>`;
const ROUTES = {
  'lp/1.63/enrollments/myenrollments/': { Items: [{ OrgUnit: { Id: 100, Name: 'DEMO 1A03: Widgets' }, Access: { IsActive: true } }], PagingInfo: { HasMoreItems: false } },
  'le/1.99/100/content/root/': [{ Id: 1, Title: 'Week 1', Type: 0 }],
  'le/1.99/100/content/modules/1/structure/': [
    { Id: 12, Title: 'Demo film', Type: 1, TopicType: 11, Url: 'd2l:brightspace:content:x:y:video:z/latest', LastModifiedDate: '2026-09-01T00:00:00Z' },
    { Id: 13, Title: 'Go to the quiz', Type: 1, TopicType: 3, Url: '/d2l/common/dialogs/quickLink/quickLink.d2l?ou=100&type=quiz', LastModifiedDate: null },
  ],
  'le/1.99/100/content/toc': { Modules: [{ ModuleId: 1, Title: 'Week 1', Description: rich('<p>Read <a href="/d2l/home/100">this</a> first.</p>'), Modules: [], Topics: [{ TopicId: 12, Title: 'Demo film', Description: rich('') }] }] },
  'le/1.99/100/overview': { Description: rich('<p>Welcome to widgets.</p>'), HasAttachment: false },
  'le/1.99/100/grades/': [
    { Id: 5, Name: 'Quiz <1>', MaxPoints: 10, Weight: 50, CategoryId: 4, GradeType: 'Numeric', IsHidden: false },
    { Id: 6, Name: 'Not marked', MaxPoints: 10, Weight: 50, CategoryId: 4, IsHidden: false },
    { Id: 7, Name: 'Secret', MaxPoints: 10, Weight: 0, CategoryId: null, IsHidden: true },
  ],
  'le/1.99/100/grades/categories/': [{ Id: 4, Name: 'Quizzes', Weight: 20, MaxPoints: 20 }],
  'le/1.99/100/grades/values/myGradeValues/': [
    { GradeObjectIdentifier: '4', GradeObjectName: 'Quizzes', GradeObjectType: 9, DisplayedGrade: '80 %', PointsNumerator: 8.005, PointsDenominator: 10, WeightedNumerator: 8, WeightedDenominator: 10 },
    { GradeObjectIdentifier: '5', GradeObjectName: 'Quiz <1>', GradeObjectType: 1, DisplayedGrade: '80 %', PointsNumerator: 8, PointsDenominator: 10, WeightedNumerator: 8, WeightedDenominator: 10, Comments: rich('<p>Good work</p>') },
  ],
  'le/1.99/100/dropbox/folders/': [
    { Id: 20, Name: 'Lab 1', GroupTypeId: null, DueDate: '2026-10-05T21:00:00Z', CustomInstructions: rich('<p>Build it.</p>'), Attachments: [], LinkAttachments: [{ LinkName: 'Guide', Href: 'https://example.com/guide' }],
      Assessment: { ScoreDenominator: 4, Rubrics: [{ RubricId: 1, Name: 'Lab rubric', CriteriaGroups: [{ Name: '', Levels: [{ Id: 1, Name: 'Great', Points: 4 }, { Id: 2, Name: 'Poor', Points: 1 }], Criteria: [{ Id: 8, Name: 'Finish', Cells: [{ LevelId: 1, Description: rich('Smooth') }, { LevelId: 2, Description: rich('Rough') }] }] }] }] } },
    { Id: 21, Name: 'Closed lab', GroupTypeId: null, DueDate: null, Attachments: [] },
    { Id: 22, Name: 'Team lab', GroupTypeId: 70, DueDate: null, Attachments: [] },
  ],
  'le/1.99/100/dropbox/folders/20/submissions/': [{ Entity: { EntityId: 3, EntityType: 'User' }, Submissions: [], Feedback: { Score: 4, Feedback: rich('<p>Tidy</p>'), Files: [], Links: [], RubricAssessments: [{ RubricId: 1, CriteriaOutcome: [{ CriterionId: 8, LevelId: 1, Score: 4, Feedback: rich('Neat') }] }] } }],
  'le/1.99/100/dropbox/folders/21/submissions/': 403,
  'le/1.99/100/dropbox/folders/22/submissions/': 403,
  '/d2l/lms/dropbox/user/folders_list.d2l': '<a href="/d2l/lms/dropbox/user/folders_history.d2l?db=22&amp;grpid=77&amp;ou=100">1 Submission</a>',
  'le/1.99/100/quizzes/': { Objects: [{ QuizId: 30, Name: 'Safety quiz', DueDate: null, AttemptsAllowed: { IsUnlimited: true }, Description: { IsDisplayed: true, Text: rich('<p>Know the exits.</p>') }, Instructions: { IsDisplayed: false, Text: rich('hidden from students') } }], Next: '/d2l/api/le/1.99/100/quizzes/?bookmark=2' },
  'le/1.99/100/quizzes/?bookmark=2': { Objects: [{ QuizId: 31, Name: 'Second page quiz' }], Next: null },
  'le/1.99/100/surveys/': { Objects: [{ SurveyId: 40, Name: 'Day one', Description: { IsDisplayed: true, Text: rich('<p>Hello</p>') } }], Next: null },
  'le/1.99/100/checklists/': { Objects: [{ ChecklistId: 50, Name: 'Before the lab', Description: rich('') }], Next: null },
  'le/1.99/100/checklists/50/items/': { Objects: [{ ChecklistItemId: 1, Name: 'Boots', DueDate: null }], Next: null },
  'le/1.99/100/calendar/events/': [
    { CalendarEventId: 61, OrgUnitId: 100, Title: 'Lecture', StartDateTime: '2026-10-02T13:30:00Z', EndDateTime: '2026-10-02T14:20:00Z', LocationName: 'Room 1', Description: '' },
    { CalendarEventId: 60, OrgUnitId: 100, Title: 'Workshop', StartDateTime: '2026-10-01T13:30:00Z', EndDateTime: null, LocationName: '' },
    { CalendarEventId: 62, OrgUnitId: 999, Title: 'Another course', StartDateTime: '2026-10-01T13:30:00Z' },
  ],
};

function fake(changes = {}) {
  const routes = { ...ROUTES, ...changes };
  const requests = [];
  const fetchFn = async (url) => {
    const { pathname, search } = new URL(url);
    requests.push(pathname + search);
    const key = pathname.replace('/d2l/api/', '');
    if (pathname.endsWith('folders_history.d2l')) {
      const query = new URLSearchParams(search);
      if (query.get('db') === '21') return new Response(HISTORY('555', 'lab.pdf'));
      return query.get('grpid') === '77' ? new Response(HISTORY('556', 'team.pdf')) : new Response('', { status: 500 });
    }
    if (pathname.startsWith('/d2l/common/viewFile')) return new Response(`bytes of ${pathname.split('/').pop()}`, { headers: { 'content-type': 'application/pdf' } });
    const answer = routes[key + search] ?? routes[key] ?? 404;
    if (typeof answer === 'number') return new Response('', { status: answer });
    return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer));
  };
  return { fetchFn, requests, sleep: async () => {} };
}

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-records-'));
const openMedia = async () => new Response('film bytes', { headers: { 'content-type': 'video/mp4' } });
const pass = (dir, changes, extra = {}) => a.runAvenueSync({ ...fake(changes), root: path.join(dir, 'files'), manifestFile: path.join(dir, 'm.json'), openMedia, ...extra });
const entries = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'm.json'), 'utf8')).entries;
const textOf = (dir, id) => htmlToText(fs.readFileSync(entries(dir)[id].savedAs, 'utf8'));

test('one pass brings every part of a course, and the next pass finds nothing new', async () => {
  const dir = temp();
  const first = await pass(dir);
  assert.equal(first.failed, 0);
  assert.deepEqual(Object.keys(entries(dir)).sort(), [
    '100/assignment-submission/dropbox-21-submission-555', '100/assignment-submission/dropbox-22-submission-556',
    '100/assignment/dropbox-20', '100/assignment/dropbox-21', '100/assignment/dropbox-22', '100/calendar/calendar', '100/checklist/checklist-50',
    '100/grades/grades', '100/link/13', '100/overview/overview', '100/quiz/quiz-30', '100/quiz/quiz-31', '100/survey/survey-40', '100/video/12',
  ]);
  const again = await pass(dir);
  assert.deepEqual([again.downloaded, again.adopted, again.failed], [0, 0, 0]);
});

test('grades show marks, points, comments and unmarked items, and leave out hidden ones', async () => {
  const dir = temp();
  await pass(dir);
  const text = textOf(dir, '100/grades/grades');
  assert.match(text, /Quiz <1> \| 80 % \| 8 \/ 10 \| 8 \/ 10 \| 10 \| 50 \| Good work/);
  assert.match(text, /Not marked \| No grade yet/);
  assert.match(text, /Quizzes \(category\) \| 80 % \| 8\.01 \/ 10/);
  assert.doesNotMatch(text, /Secret/);
});

test('an assignment page holds its instructions, rubric, score and feedback', async () => {
  const dir = temp();
  await pass(dir);
  const text = textOf(dir, '100/assignment/dropbox-20');
  for (const part of [/Build it\./, /Out of: 4/, /Score: 4 \/ 4/, /Tidy/, /Lab rubric/, /Finish Score: 4 Neat/, /Given: Great \(4\) Smooth/, /Poor \(1\) Rough/, /Oct 5, 2026.* 17:00/]) assert.match(text, part);
  assert.deepEqual(htmlLinks(fs.readFileSync(entries(dir)['100/assignment/dropbox-20'].savedAs, 'utf8')).map((link) => link.text).includes('Guide'), true);
});

test('submissions the API refuses come from the history page, with the team named for a team folder', async () => {
  const dir = temp();
  await pass(dir);
  const all = entries(dir);
  assert.equal(fs.readFileSync(all['100/assignment-submission/dropbox-21-submission-555'].savedAs, 'utf8'), 'bytes of lab.pdf');
  assert.equal(fs.readFileSync(all['100/assignment-submission/dropbox-22-submission-556'].savedAs, 'utf8'), 'bytes of team.pdf');
});

test('quizzes follow every page of the list and respect what is hidden from students', async () => {
  const dir = temp();
  await pass(dir);
  assert.match(textOf(dir, '100/quiz/quiz-30'), /Attempts allowed: Unlimited[\s\S]*Know the exits/);
  assert.doesNotMatch(textOf(dir, '100/quiz/quiz-30'), /hidden from students/);
  assert.ok(entries(dir)['100/quiz/quiz-31']);
});

test('the calendar lists events in order, without another course\'s', async () => {
  const dir = temp();
  await pass(dir);
  assert.match(textOf(dir, '100/calendar/calendar'), /Workshop[\s\S]*Lecture \| Room 1/);
  assert.doesNotMatch(textOf(dir, '100/calendar/calendar'), /Another course/);
});

test('a changed mark updates the same file, but never one the student has edited', async () => {
  const dir = temp();
  const marks = (grade) => ({ 'le/1.99/100/grades/values/myGradeValues/': [{ GradeObjectIdentifier: '6', GradeObjectType: 1, DisplayedGrade: grade }] });
  await pass(dir);
  const before = entries(dir)['100/grades/grades'].savedAs;
  await pass(dir, marks('90 %'));
  assert.equal(entries(dir)['100/grades/grades'].savedAs, before);
  assert.match(textOf(dir, '100/grades/grades'), /Not marked \| 90 %/);
  fs.writeFileSync(before, 'my own notes');
  await pass(dir, marks('95 %'));
  assert.equal(fs.readFileSync(before, 'utf8'), 'my own notes');
  assert.notEqual(entries(dir)['100/grades/grades'].savedAs, before);
  assert.match(textOf(dir, '100/grades/grades'), /Not marked \| 95 %/);
});

test('when marks are refused, nothing claims there is no grade yet', async () => {
  const dir = temp();
  const closed = { 'le/1.99/100/grades/values/myGradeValues/': 403 };
  await pass(dir, closed);
  assert.equal(entries(dir)['100/grades/grades'], undefined);
  const [course] = await a.listCourses(fake().fetchFn, async () => {});
  assert.deepEqual(await a.courseGrades({ ...fake(closed), course }), { rows: [], final: '', closed: true });
});

const lines = [];
const asLog = { log: (text, kind) => lines.push([kind, text]) };
for (const [tool, gone, kept] of [['surveys/', 'survey/survey-40', 'grades/grades'], ['quizzes/', 'quiz/quiz-30', 'calendar/calendar'], ['news/', null, 'grades/grades'],
  ['dropbox/folders/', 'assignment/dropbox-20', 'quiz/quiz-30'], ['discussions/forums/', null, 'grades/grades'], ['content/modules/1/structure/', 'video/12', 'grades/grades'], ['grades/', 'grades/grades', 'video/12']]) {
  test(`a server error on ${tool} costs the course only that part, and is named in the log`, async () => {
    const dir = temp();
    lines.length = 0;
    const result = await pass(dir, { [`le/1.99/100/${tool}`]: 500 }, asLog);
    assert.equal(result.failed, 0);
    if (gone) assert.equal(entries(dir)[`100/${gone}`], undefined);
    assert.ok(entries(dir)[`100/${kept}`]);
    assert.ok(lines.some(([kind, text]) => kind === 'error' && /Avenue's side/.test(text)));
  });
}

test('an id that a server error hid is not reported as missing', async () => {
  const dir = temp();
  const only = new Set(['100/survey/survey-40']);
  assert.deepEqual((await pass(dir, { 'le/1.99/100/surveys/': 500 }, { only })).missing, []);
  assert.deepEqual((await pass(dir, { 'le/1.99/100/surveys/': { Objects: [] } }, { only })).missing, [...only]);
});

test('a page that has the submissions is not replaced by one without them', async () => {
  const dir = temp();
  const route = 'le/1.99/100/dropbox/folders/20/submissions/';
  await pass(dir);
  const before = textOf(dir, '100/assignment/dropbox-20');
  await pass(dir, { [route]: 503 });
  assert.equal(textOf(dir, '100/assignment/dropbox-20'), before);
});

test('a copy the student filed elsewhere is never updated', async () => {
  const dir = temp();
  const root = path.join(dir, 'files');
  const { buildIndex } = require('../src/app/dedupe.cjs');
  await pass(dir);
  const kept = path.join(root, 'My backup', 'Grades.html');
  fs.mkdirSync(path.dirname(kept));
  fs.renameSync(entries(dir)['100/grades/grades'].savedAs, kept);
  const original = fs.readFileSync(kept, 'utf8');
  await pass(dir, {}, { index: await buildIndex(root) });
  assert.notEqual(entries(dir)['100/grades/grades'].savedAs, kept);
  await pass(dir, { 'le/1.99/100/grades/values/myGradeValues/': [{ GradeObjectIdentifier: '6', GradeObjectType: 1, DisplayedGrade: '1 %' }] }, { index: await buildIndex(root) });
  assert.equal(fs.readFileSync(kept, 'utf8'), original);
});

test('an instructor\'s HTML cannot hide the rest of a page or run on it', async () => {
  const dir = temp();
  const folder = { Id: 20, Name: 'Lab <b>1</b>', CustomInstructions: rich('<p>Build it.</p><script>alert(1)</script><!-- not closed'), LinkAttachments: [{ LinkName: 'Bad', Href: 'javascript:alert(1)' }], Assessment: {} };
  await pass(dir, { 'le/1.99/100/dropbox/folders/': [folder] });
  const page = fs.readFileSync(entries(dir)['100/assignment/dropbox-20'].savedAs, 'utf8');
  assert.match(page, /default-src 'none'/);
  assert.match(page, /Lab &lt;b&gt;1&lt;\/b&gt;/);
  assert.doesNotMatch(page, /<script|<!--|href="javascript/);
  assert.match(htmlToText(page), /Build it[\s\S]*Tidy/);
});

test('a closed calendar is told apart from an empty one', async () => {
  const [course] = await a.listCourses(fake().fetchFn, async () => {});
  assert.equal(await a.courseEvents({ ...fake({ 'le/1.99/100/calendar/events/': 403 }), course }), null);
  assert.deepEqual(await a.courseEvents({ ...fake({ 'le/1.99/100/calendar/events/': [] }), course }), []);
});

test('a course that cannot be read is a failure, and the others still sync', async () => {
  const dir = temp();
  const list = { Items: [{ OrgUnit: { Id: 200, Name: 'SAMP 1B03: Broken' }, Access: {} }, ...ROUTES['lp/1.63/enrollments/myenrollments/'].Items], PagingInfo: {} };
  const result = await pass(dir, { 'lp/1.63/enrollments/myenrollments/': list, 'le/1.99/200/content/root/': 500 });
  assert.equal(result.failed, 1);
  assert.ok(entries(dir)['100/grades/grades']);
});

test('an item that keeps failing is tried again on every pass', async () => {
  const dir = temp();
  const broken = async () => { throw new Error('no player'); };
  for (let i = 0; i < 4; i += 1) assert.equal((await pass(dir, {}, { openMedia: broken })).failed, 1);
  assert.equal((await pass(dir)).downloaded, 1);
  assert.equal(fs.readFileSync(entries(dir)['100/video/12'].savedAs, 'utf8'), 'film bytes');
});

test('a list that continues on another site is not followed', async () => {
  const dir = temp();
  const result = await pass(dir, { 'le/1.99/100/quizzes/': { Objects: [], Next: 'https://example.com/next' } });
  assert.equal(result.failed, 1);
});

test('a video is fetched only from the media host its player names', async () => {
  const media = 'https://content.ca-central-1.content-service.brightspace.com/a/video/b/source.mp4?Expires=1';
  const asked = [];
  const pagesWith = (links) => createPages({
    fetchAvenue: async (url) => { const page = new Response(''); Object.defineProperty(page, 'url', { value: url }); return page; }, store: async () => {}, scratch: temp(), fetchMedia: async (url) => { asked.push(url); return new Response('film'); },
    reader: { read: async () => ({ title: '', url: '', text: '', links, complete: true }) },
  });
  const topic = `${ORIGIN}/d2l/le/lessons/100/topics/12`;
  assert.equal(await (await pagesWith([{ url: 'https://example.com/source.mp4' }, { url: media }]).openMedia(topic)).text(), 'film');
  assert.deepEqual(asked, [media]);
  await assert.rejects(pagesWith([{ url: 'https://content.x.content-service.brightspace.com.example.com/v.mp4' }]).openMedia(topic), /no player/);
});

test('links in a saved page are listed whole, and scripts are not links', () => {
  assert.deepEqual(htmlLinks('<a href="/d2l/home/1?a=1&amp;b=2"><b>Home</b></a><a href="javascript:x()">no</a><iframe src="https://example.com/v"></iframe><a href="notes.pdf">Notes</a>'), [
    { text: 'Home', url: `${ORIGIN}/d2l/home/1?a=1&b=2` }, { text: '', url: 'https://example.com/v' }, { text: 'Notes', url: 'notes.pdf' },
  ]);
});

test('settings saved before an update get its new kinds switched on, and keep what was off', () => {
  const { kinds } = validate({ kinds: { file: true, link: false } });
  assert.deepEqual([kinds.file, kinds.link, kinds.grades, kinds.video], [true, false, true, true]);
  assert.equal(validate({ kinds: { grades: false } }).kinds.grades, false);
});

test('broken and nested tags cannot put active content back together', async () => {
  const dir = temp();
  const bad = [
    '<p>one</p><meta http-equiv="refresh" content="0;url=https://evil.example/"',
    '<me<base>ta http-equiv="refresh" content="0;url=https://evil.example/">', '<scr<script>x</script>ipt>alert(1)</script>',
    '<img src=x onerror=alert(1)><svg onload=alert(1)><a href="java&#115;cript:alert(1)" onclick="alert(1)">two</a>',
    '<p title="<script>alert(1)</script>">three</p><form action="https://evil.example/"><input type="submit"></form>',
    '<iframe src="https://video.example/film" title="The film"></iframe><object data="/d2l/le/lti/1"></object>',
  ].join('');
  const post = { Id: 9, Title: 'Hi', Body: rich(bad), CreatedDate: '2026-09-01T00:00:00Z' };
  const folder = { Id: 20, Name: 'Lab 1', CustomInstructions: rich(bad), Assessment: {} };
  await pass(dir, { 'le/1.99/100/news/': [post], 'le/1.99/100/dropbox/folders/': [folder] });
  for (const id of ['100/announcement/9', '100/assignment/dropbox-20']) {
    const page = fs.readFileSync(entries(dir)[id].savedAs, 'utf8').split('<body>').pop();
    const tags = [...page.matchAll(/<\/?([a-z0-9!-]+)/gi)].map((match) => match[1].toLowerCase());
    assert.deepEqual(tags.filter((tag) => !['h1', 'h2', 'p', 'b', 'a', 'img', 'div', 'body', 'html'].includes(tag)), [], id);
    assert.doesNotMatch(page, /<[^>]*\s(on\w+|http-equiv)\s*=/i);
    assert.doesNotMatch(page, /href="(?!https?:|\/)/);
    assert.match(page, /<a href="https:\/\/video\.example\/film">The film<\/a>/);
    assert.match(htmlToText(page), /one[\s\S]*two[\s\S]*three/);
  }
});

test('ordinary course HTML keeps its tables, links, pictures and entities', async () => {
  const dir = temp();
  const html = '<h3>Plan</h3><table><tr><td colspan="2">A &amp; B &lt; C</td></tr></table><p>x<sup>2</sup> <a href=\'/d2l/home?a=1&amp;b=2\' target="_blank">here</a><br/><img alt="Map" src="/content/map.png"></p>';
  await pass(dir, { 'le/1.99/100/news/': [{ Id: 9, Title: 'Hi', Body: rich(html), CreatedDate: '2026-09-01T00:00:00Z' }] });
  assert.equal(fs.readFileSync(entries(dir)['100/announcement/9'].savedAs, 'utf8'), '<h3>Plan</h3><table><tr><td colspan="2">A &amp; B &lt; C</td></tr></table><p>x<sup>2</sup> <a href="/d2l/home?a=1&amp;b=2">here</a><br><img alt="Map" src="/content/map.png"></p>');
});

const NEWS = { 'le/1.99/100/news/': [{ Id: 9, Title: 'Room change', Body: rich('<p>Room 2</p>'), CreatedDate: '2026-09-01T00:00:00Z' }] };
test('a search during a server error says what is missing and is not remembered', async () => {
  const dir = temp();
  const catalog = createCatalog(path.join(dir, 'catalog.json'));
  const [course] = await a.listCourses(fake().fetchFn, async () => {});
  const find = (changes, extra = {}) => a.findTopics({ ...fake(changes), course, words: ['room'], manifestFile: path.join(dir, 'm.json'), catalog, ...extra });
  assert.deepEqual([(await find(NEWS)).topics.length, (await find(NEWS)).gaps], [1, []]);
  const broken = await find({ 'le/1.99/100/news/': 500 }, { fresh: true });
  assert.deepEqual([broken.topics.length, broken.gaps], [0, ['announcements']]);
  await pass(dir, { 'le/1.99/100/news/': 500 }, { catalog });
  assert.equal((await find({ 'le/1.99/100/news/': 500 })).topics.length, 1, 'the whole list from before is still the one kept');
});

test('one folder in trouble leaves the other deadlines, names itself, and is asked about again', async () => {
  const dir = temp();
  const catalog = createCatalog(path.join(dir, 'catalog.json'));
  const [course] = await a.listCourses(fake().fetchFn, async () => {});
  const folders = [{ Id: 20, Name: 'Lab 1', DueDate: '2026-10-05T21:00:00Z' }, { Id: 23, Name: 'Lab 2', DueDate: '2026-10-06T21:00:00Z' }];
  const due = (status) => a.courseDeadlines({ ...fake({ 'le/1.99/100/dropbox/folders/': folders, 'le/1.99/100/dropbox/folders/23/submissions/': status }), course, catalog });
  const first = await due(500);
  assert.deepEqual([first.deadlines.map((item) => item.title), first.gaps], [['Lab 1'], ['assignment Lab 2']]);
  const second = await due([]);
  assert.deepEqual([second.deadlines.length, second.gaps], [2, []]);
});

test('a course that cannot be read is named and the others are still answered', async () => {
  const asked = [];
  const gaps = await a.askEach([{ code: 'A' }, { code: 'B' }, { code: 'C' }], async ({ code }) => {
    asked.push(code);
    if (code === 'A') throw new Error('GET x failed with 503');
    return code === 'B' ? ['quiz', 'survey'] : undefined;
  });
  assert.deepEqual([asked, gaps], [['A', 'B', 'C'], ['A', 'B (quiz, survey)']]);
  await assert.rejects(a.askEach([{ code: 'A' }], async () => { throw Object.assign(new Error('Signed out'), { expired: true }); }), /Signed out/);
});

test('an id that a server error hid is named as unknown', async () => {
  const id = '100/survey/survey-40';
  assert.deepEqual((await pass(temp(), { 'le/1.99/100/surveys/': 500 }, { only: new Set([id]) })).unknown, [id]);
});

test('a numbered copy the student made is not taken over', async () => {
  const dir = temp();
  await pass(dir);
  const own = entries(dir)['100/grades/grades'].savedAs;
  const copy = own.replace('.html', ' (2).html');
  fs.copyFileSync(own, copy);
  fs.appendFileSync(own, 'my notes');
  const original = fs.readFileSync(copy, 'utf8');
  await pass(dir);
  assert.match(entries(dir)['100/grades/grades'].savedAs, /Grades \(3\)\.html$/);
  await pass(dir, { 'le/1.99/100/grades/values/myGradeValues/': [] });
  assert.equal(fs.readFileSync(copy, 'utf8'), original);
  assert.match(fs.readFileSync(own, 'utf8'), /my notes$/);
});

test('every page the app writes is updated in place, a discussion topic included', async () => {
  const dir = temp();
  const forum = (words) => ({
    'le/1.99/100/discussions/forums/': [{ ForumId: 70, Name: 'Questions', Description: rich('') }],
    'le/1.99/100/discussions/forums/70/topics/': [{ TopicId: 71, Name: 'Week 1', Description: rich(words) }],
    'le/1.99/100/discussions/forums/70/topics/71/posts/': [],
    'le/1.99/100/overview': { Description: rich(words) },
  });
  await pass(dir, forum('<p>Old</p>'));
  const places = () => Object.fromEntries(Object.entries(entries(dir)).map(([id, entry]) => [id, entry.savedAs]));
  const before = places();
  await pass(dir, forum('<p>New</p>'));
  assert.deepEqual(places(), before);
  for (const id of ['100/discussion/topic-71', '100/overview/overview']) assert.match(textOf(dir, id), /New/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'files'), { recursive: true }).filter((name) => /\(2\)/.test(name)), []);
});

test('a hostile post cannot hold up the app, and stray quotes or blocks lose no words', async () => {
  const size = 200000;
  const hostile = [`<${'a'.repeat(size)}`, `<p ${'a'.repeat(size)}>`, '<!'.repeat(size), `<p ${'="<p " '.repeat(size / 8)}`, `<p ${"='<p ' ".repeat(size / 8)}`, '<a ="'.repeat(size / 4), `<a ="'`.repeat(size / 4), `<p${' '.repeat(size)}`, `<p a${' '.repeat(size)}b>`, '<script></script '.repeat(size / 8)];
  const posts = hostile.map((html, index) => ({ Id: index + 1, Title: `Post ${index}`, Body: rich(html), CreatedDate: '2026-09-01T00:00:00Z' }));
  const words = '<img alt="24" monitor"> Exam moved to <a title="x" y">Friday</a><section>One</section><section>Two</section>';
  const dir = temp();
  const started = Date.now();
  await pass(dir, { 'le/1.99/100/news/': [...posts, { Id: 99, Title: 'Words', Body: rich(words), CreatedDate: '2026-09-01T00:00:00Z' }] });
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  assert.match(textOf(dir, '100/announcement/99'), /Exam moved to Friday\s+One\s+Two/);
});

test('a class list is read as rows, a closed one is said to be closed, and an error is an error', async () => {
  const list = (answer) => a.classList({ ...fake({ 'le/1.99/100/classlist/': answer }), courseId: '100' });
  assert.deepEqual(await list([{ Identifier: 5, FirstName: 'Orla', LastName: 'Finnegan', DisplayName: 'Orla Finnegan', Username: 'finnego', ClasslistRoleDisplayName: 'Student', Email: null }]),
    { people: [['5', 'Orla', 'Finnegan', 'Orla Finnegan', 'finnego', 'Student']] });
  assert.deepEqual(await list(403), { closed: true });
  await assert.rejects(list(500), /500/);
  await assert.rejects(list({ Objects: [] }), /unknown form/);
});
