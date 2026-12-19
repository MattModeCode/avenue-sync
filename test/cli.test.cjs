'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { createApi, ApiError } = require('../src/app/api.cjs');
const { toolList, ID_PATTERN, OPERATIONS, setLauncher, splitCourse, TEXT, unreachable } = require('../src/app/cli.cjs');

const CLI = path.join(__dirname, '..', 'src', 'app', 'cli.cjs');
const TOKEN = 'a'.repeat(64);

// The real API with canned handlers, and a data folder pointing the CLI at it.
async function withApp(overrides, run) {
  const calls = [];
  const handlers = {
    status: () => ({ root: '/r', autoSync: false, avenue: { running: false, lastOkAt: null, error: '', session: 'signed-in' } }),
    courses: () => [{ id: '1', code: 'DEMO 1A03', name: 'Calculus', enabled: true, files: 2, bytes: 1048576, lastSyncedAt: null }],
    files: ({ course, limit }) => { calls.push(['files', course, limit]); return []; },
    log: () => [],
    openSettings: () => ({ opened: true }),
    setAuto: (on) => { calls.push(['auto', on]); return { autoSync: on }; },
    find: ({ course, words, limit, fresh }) => {
      calls.push(['find', course, words, limit, fresh]);
      return { scope: course ? 'course' : 'all', course: course || 'all courses', total: 3, matched: 1, more: 0, topics: [{ id: '1/file/10', course: 'DEMO 1A03', kind: 'file', title: 'Syllabus', module: 'Week 1', downloaded: false }] };
    },
    read: ({ id, offset, maxChars }) => { calls.push(['read', id, offset, maxChars]); return { id, title: 'Syllabus', path: '/r/a.pdf', text: 'Midterm on Oct 22', chars: 40, offset, next: 17 }; },
    grep: ({ course, words, limit }) => { calls.push(['grep', course, words, limit]); return { searched: 2, skipped: 0, hits: [{ id: '1/file/10', course: 'DEMO 1A03', title: 'Syllabus', at: 5, snippet: 'Midterm on Oct 22' }] }; },
    due: ({ course, days, fresh }) => { calls.push(['due', course, days, fresh]); return { days, items: [{ course: 'DEMO 1A03', title: 'Lab 2', dueAt: '2026-12-10T15:00:00.000Z', url: '' }] }; },
    news: ({ course, since, limit, fresh }) => { calls.push(['news', course, since, limit, fresh]); return { matched: 1, more: 0, items: [{ id: '1/announcement/5', course: 'DEMO 1A03', title: 'Room change', date: '2026-12-02T12:00:00.000Z' }] }; },
    get: ({ ids }) => { calls.push(['get', ids]); return { downloaded: ids.length, adopted: 0, failed: 0, saved: ['/r/a.pdf'] }; },
    page: ({ url, offset }) => { calls.push(['page', url, offset]); return { kind: 'page', title: 'Quizzes', url, text: 'Quiz 1', chars: 6, offset, next: null, complete: true, links: [{ text: 'Quiz 1', url: 'https://avenue.cllmcmaster.ca/d2l/q' }] }; },
    save: ({ url }) => { calls.push(['save', url]); return { path: '/r/page.txt', alreadyHad: false }; },
    signIn: () => ({ state: 'signed-in', detail: '', mfaNumber: null }),
    grades: ({ course }) => { calls.push(['grades', course]); return { courses: [{ course: 'DEMO 1A03', final: '', closed: false, items: [{ id: '5', name: 'Quiz 1', category: 'Quizzes', isTotal: false, grade: '80 %', points: '8 / 10', weight: null, comment: 'Good' }] }] }; },
    calendar: ({ course, days, since }) => { calls.push(['calendar', course, days, since]); return { items: [{ course: 'DEMO 1A03', title: 'Lecture', startsAt: '2026-12-10T15:00:00.000Z', isAllDay: false, location: 'Room 1', description: '' }] }; },
    sync: ({ courses }) => { calls.push(['sync', courses]); return { started: ['avenue'], courses }; },
    ...overrides,
  };
  const api = createApi({ token: TOKEN, handlers });
  const port = await api.listen();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-cli-'));
  fs.writeFileSync(path.join(dir, 'api-port'), String(port));
  fs.writeFileSync(path.join(dir, 'api-token'), TOKEN);
  try { await run({ dir, calls, env: { ...process.env, AVENUE_SYNC_DATA: dir, AVENUE_SYNC_NO_LAUNCH: '1' } }); } finally { await api.close(); }
}

const cli = (env, ...args) => new Promise((resolve) => {
  execFile(process.execPath, [CLI, ...args], { env }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
});

test('find passes the course and every word, and prints ids an agent can hand to get', async () => {
  await withApp({}, async ({ env, calls }) => {
    const out = await cli(env, 'find', 'demo 1a03', 'syllabus', 'week');
    assert.equal(out.code, 0);
    assert.match(out.stdout, /1\/file\/10/);
    assert.deepEqual(calls[0], ['find', 'demo 1a03', ['syllabus', 'week'], 20, false]);
  });
});

test('find with no course searches everything; --course and a course-like first word both name one', async () => {
  await withApp({}, async ({ env, calls }) => {
    await cli(env, 'find', 'syllabus', 'week');
    await cli(env, 'find', '--course', 'calc', 'syllabus', '--limit', '5', '--fresh');
    await cli(env, 'find', 'MATH 1ZA3');
    assert.deepEqual(calls[0], ['find', '', ['syllabus', 'week'], 20, false]);
    assert.deepEqual(calls[1], ['find', 'calc', ['syllabus'], 5, true]);
    assert.deepEqual(calls[2], ['find', 'MATH 1ZA3', [], 20, false]);
  });
});

test('the new commands reach their handlers and print compact text', async () => {
  await withApp({}, async ({ env, calls }) => {
    const read = await cli(env, 'read', '1/file/10', '--offset', '5', '--max', '300');
    assert.deepEqual(calls.at(-1), ['read', '1/file/10', 5, 300]);
    assert.match(read.stdout, /Midterm on Oct 22/);
    assert.match(read.stdout, /continue with --offset 17/);
    const grep = await cli(env, 'grep', 'DEMO 1A03', 'midterm');
    assert.deepEqual(calls.at(-1), ['grep', 'DEMO 1A03', ['midterm'], 15]);
    assert.match(grep.stdout, /1\/file\/10 \[DEMO 1A03\] Syllabus: Midterm on Oct 22/);
    assert.match((await cli(env, 'due', '--days', '3')).stdout, /DEMO 1A03 {2}Lab 2/);
    assert.deepEqual(calls.at(-1), ['due', '', 3, false]);
    assert.match((await cli(env, 'news', '--since', '2026-12-01', '--fresh')).stdout, /1\/announcement\/5 \[DEMO 1A03\] Room change/);
    assert.deepEqual(calls.at(-1), ['news', '', '2026-12-01', 20, true]);
  });
});

test('read and grep refuse bad input before calling the app', async () => {
  await withApp({}, async ({ env, calls }) => {
    assert.equal((await cli(env, 'read', 'syllabus')).code, 1);
    assert.equal((await cli(env, 'read', '1/file/10', '--offset', '-1')).code, 1);
    assert.equal((await cli(env, 'grep')).code, 1);
    assert.equal((await cli(env, 'find', '--limit', '0')).code, 1);
    assert.equal(calls.length, 0);
  });
});

test('the API rejects out-of-range numbers, bad ids and dates', async () => {
  await withApp({}, async ({ dir }) => {
    const port = Number(fs.readFileSync(path.join(dir, 'api-port'), 'utf8'));
    const get = (route) => fetch(`http://127.0.0.1:${port}${route}`, { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal((await get('/find?limit=0')).status, 400);
    assert.equal((await get('/find?limit=20')).status, 200);
    assert.equal((await get('/read?id=../x')).status, 400);
    assert.equal((await get('/read?id=1/file/10&max=5')).status, 400);
    assert.equal((await get('/grep')).status, 400);
    assert.equal((await get('/due?days=0')).status, 400);
    assert.equal((await get('/news?since=tomorrowish')).status, 400);
    assert.equal((await get('/news?since=2026-12-01')).status, 200);
  });
});

test('--json prints parseable JSON for every read command', async () => {
  await withApp({}, async ({ env }) => {
    for (const args of [['status'], ['courses'], ['files'], ['log'], ['find', 'math', 'x']]) {
      const out = await cli(env, ...args, '--json');
      assert.equal(out.code, 0, args.join(' '));
      assert.doesNotThrow(() => JSON.parse(out.stdout), args.join(' '));
    }
  });
});

test('get takes ids, and refuses plain words unless --all-matches is given', async () => {
  await withApp({}, async ({ env, calls }) => {
    assert.equal((await cli(env, 'get', '1/file/10', '1/file/11')).code, 0);
    assert.deepEqual(calls.at(-1), ['get', ['1/file/10', '1/file/11']]);
    const refused = await cli(env, 'get', 'syllabus');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /ids/);
  });
});

test('get --all-matches finds, then downloads only what is not already on disk', async () => {
  await withApp({}, async ({ env, calls }) => {
    assert.equal((await cli(env, 'get', 'MATH 1ZA3', 'syllabus', '--all-matches')).code, 0);
    assert.deepEqual(calls.map((c) => c[0]), ['find', 'get']);
  });
});

test('auto, sync and files reach their handlers with the right arguments', async () => {
  await withApp({}, async ({ env, calls }) => {
    await cli(env, 'auto', 'on');
    await cli(env, 'sync', 'math', 'phys');
    await cli(env, 'sync', '--course', 'math');
    assert.equal((await cli(env, 'sync', '--course', ' ')).code, 1);
    assert.equal((await cli(env, 'sync', 'phys', '--course', 'math')).code, 1);
    await cli(env, 'files', '--course', 'math', '--limit', '5');
    assert.deepEqual(calls, [['auto', true], ['sync', ['math', 'phys']], ['sync', ['math']], ['files', 'math', 5]]);
    assert.equal((await cli(env, 'auto', 'maybe')).code, 1);
  });
});

test('an error from the app exits 1 with its message; no app running exits 2', async () => {
  await withApp({ find: () => { throw new ApiError('No course matches "x".'); } }, async ({ env, dir }) => {
    const out = await cli(env, 'find', 'x');
    assert.equal(out.code, 1);
    assert.match(out.stderr, /No course matches/);
    fs.rmSync(path.join(dir, 'api-port'));
    assert.equal((await cli(env, 'status')).code, 2);
  });
});

test('the API refuses a missing token and malformed ids', async () => {
  await withApp({}, async ({ dir }) => {
    const port = Number(fs.readFileSync(path.join(dir, 'api-port'), 'utf8'));
    assert.equal((await fetch(`http://127.0.0.1:${port}/status`)).status, 401);
    const bad = await fetch(`http://127.0.0.1:${port}/get`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ ids: ['../../etc/passwd'] }) });
    assert.equal(bad.status, 400);
  });
});

test('item ids look like orgUnit/kind/topic', () => {
  assert.ok(ID_PATTERN.test('100/file/10'));
  assert.ok(ID_PATTERN.test('100/assignment-attachment/abc'));
  assert.ok(!ID_PATTERN.test('syllabus'));
});

// ---- MCP ----

function mcp(env, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'mcp'], { env });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code || err) return reject(new Error('MCP exit ' + code + ': ' + err));
      resolve(out);
    });
    for (const message of messages) {
      const line = typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message });
      child.stdin.write(line + '\n');
    }
    child.stdin.end();
  }).then((out) => out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)));
}

// Linux CI has no display for Electron.
test('the app started with the MCP arguments but without ELECTRON_RUN_AS_NODE serves MCP and exits', { skip: process.platform === 'linux', timeout: 30000 }, async () => {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const child = spawn(require('electron'), [path.join(__dirname, '..'), path.join('cli', 'avenue.cjs'), 'mcp'], { env: { ...env, AVENUE_SYNC_NO_LAUNCH: '1' } });
  let out = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk; });
  const closed = new Promise((resolve) => { child.on('close', resolve); });
  child.stdin.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  assert.equal(await closed, 0);
  assert.deepEqual(JSON.parse(out), { jsonrpc: '2.0', id: 1, result: {} });
});

const toolCall = (id, name, args) => ({ id, method: 'tools/call', params: { name: 'avenue_' + name, arguments: args } });

test('MCP: negotiate, list and call every tool through stdio', async () => {
  await withApp({ log: () => [{ time: 0, message: 'Log entry' }] }, async ({ env, calls }) => {
    const cases = {
      status: [{}, /sign-in signed-in/],
      courses: [{}, /Calculus/],
      files: [{ course: 'math', limit: 5 }, /No files yet/],
      find: [{ course: 'math', query: 'syllabus' }, /^1 of 3 items in math:\n1\/file\/10 new file Week 1 \/ Syllabus$/],
      read: [{ id: '1/file/10', offset: 2, max: 300 }, /continue with --offset 17/],
      grep: [{ query: 'midterm' }, /Midterm on Oct 22/],
      due: [{ days: 7, fresh: true }, /Lab 2/],
      news: [{ since: '2026-12-01', fresh: true }, /Room change/],
      get: [{ ids: ['1/file/10'] }, /Downloaded 1/],
      sync: [{ courses: ['math'], wait: false }, /started/],
      auto: [{ on: false }, /"autoSync":false/],
      log: [{}, /Log entry/],
      page: [{ url: '/d2l/q' }, /Quiz 1\n\nLinks:\nQuiz 1: \/d2l\/q$/],
      save: [{ url: '/d2l/q' }, /Saved: \/r\/page\.txt/],
      signin: [{}, /Signed in/],
      grades: [{ course: 'demo' }, /Quizzes \/ Quiz 1: 80 %, 8 \/ 10 points \| Good/],
      calendar: [{ days: 7, since: '2026-12-01' }, /Lecture \(Room 1\)/],
    };
    const replies = await mcp(env, [
      { id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
      { method: 'notifications/initialized' },
      { id: 1, method: 'tools/list' },
      ...Object.entries(cases).map(([name, [args]]) => toolCall(name, name, args)),
    ]);
    const byId = Object.fromEntries(replies.map((r) => [r.id, r]));
    assert.equal(replies.length, Object.keys(cases).length + 2);
    assert.ok(replies.every((r) => r.jsonrpc === '2.0'));
    assert.ok(byId[0].result.capabilities.tools);
    assert.equal(byId[0].result.protocolVersion, '2025-11-25');
    const schemas = Object.fromEntries(byId[1].result.tools.map((tool) => [tool.name, tool.inputSchema]));
    assert.deepEqual(Object.keys(schemas).sort(), Object.keys(cases).map((name) => 'avenue_' + name).sort());
    assert.deepEqual(schemas.avenue_read.required, ['id']);
    assert.deepEqual(schemas.avenue_find.required, []);
    assert.equal(schemas.avenue_get.properties.ids.items.pattern, ID_PATTERN.source);
    assert.equal(schemas.avenue_news.properties.fresh.type, 'boolean');
    assert.equal(schemas.avenue_due.properties.days.type, 'integer');
    for (const [name, [, expected]] of Object.entries(cases)) {
      assert.equal(schemas['avenue_' + name].additionalProperties, false);
      assert.ok(!byId[name].result.isError, name);
      assert.match(byId[name].result.content[0].text, expected, name);
    }
    assert.deepEqual(calls.find(([name]) => name === 'news'), ['news', '', '2026-12-01', 20, true]);
    assert.deepEqual(calls.find(([name]) => name === 'sync'), ['sync', ['math']]);
  });
});

test('MCP: honour supported versions and propose the latest for unknown versions', async () => {
  for (const version of ['2024-11-05', '2025-03-26', '2025-06-18', 'future']) {
    const [reply] = await mcp({ ...process.env, AVENUE_SYNC_NO_LAUNCH: '1' }, [
      { id: 1, method: 'initialize', params: { protocolVersion: version } },
    ]);
    assert.equal(reply.result.protocolVersion, version === 'future' ? '2025-11-25' : version);
  }
});

test('MCP: invalid messages and notifications cannot run tools, and ping still works', async () => {
  await withApp({}, async ({ env, calls }) => {
    const replies = await mcp(env, [
      '{', 'null', '[]', '{}', { ...toolCall(10, 'sync'), jsonrpc: '1.0' }, toolCall(null, 'sync'),
      toolCall(undefined, 'sync'), { method: 'ping' }, { method: 'notifications/cancelled' },
      { id: 1, method: 'bogus' },
      { id: 2, method: 'tools/call', params: { name: 'sync' } },
      toolCall(3, 'toString'), toolCall(4, 'open'), toolCall(5, 'nope'), toolCall(6, 'sync', null), toolCall(7, 'sync', []),
      { id: 8, method: 'tools/call', params: { name: 'avenue_sync', courses: ['math'] } },
      { id: 9, method: 'ping' },
    ]);
    assert.equal(replies.length, 15);
    assert.deepEqual(replies.filter((r) => r.id === null).map((r) => r.error.code), [-32700, -32600, -32600, -32600, -32600, -32600]);
    assert.equal(replies.find((r) => r.id === 1).error.code, -32601);
    for (let id = 2; id <= 8; id++) assert.equal(replies.find((r) => r.id === id).error.code, -32602);
    assert.deepEqual(replies.find((r) => r.id === 9).result, {});
    assert.deepEqual(calls, []);
  });
});

test('MCP: reject invalid arguments before calling the API, especially ambiguous sync scope', async () => {
  await withApp({}, async ({ env, calls }) => {
    const invalid = [
      ['sync', { course: 'math' }], ['sync', { courses: [] }], ['sync', { courses: 'math' }],
      ['sync', { courses: [' '] }], ['sync', { courses: [1] }], ['sync', { wait: 'false' }],
      ['get', { ids: [] }], ['get', { ids: ['bad'] }], ['get', { ids: Array(501).fill('1/file/10') }],
      ['auto', {}], ['auto', { on: 'false' }], ['read', {}], ['read', { id: '1/file/10', max: 199 }],
      ['find', { limit: 1.5 }], ['due', { days: 401 }], ['grep', { query: '  ' }], ['news', { since: '2026-02-30' }],
    ];
    const replies = await mcp(env, invalid.map(([name, args], id) => toolCall(id, name, args)));
    assert.equal(replies.length, invalid.length);
    for (const reply of replies) assert.equal(reply.result.isError, true, JSON.stringify(invalid[reply.id]));
    assert.deepEqual(calls, []);
  });
});

test('MCP: a failure from the app comes back as a tool error, not a crash', async () => {
  await withApp({ find: () => { throw new ApiError('Not signed in.'); } }, async ({ env }) => {
    const [reply] = await mcp(env, [{ id: 1, method: 'tools/call', params: { name: 'avenue_find', arguments: { course: 'x' } } }]);
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /Not signed in/);
  });
});

test('every tool schema names only real parameters and never exposes open', () => {
  const tools = toolList();
  assert.ok(!tools.some((t) => t.name === 'avenue_open'));
  for (const tool of tools) for (const key of tool.inputSchema.required) assert.ok(key in tool.inputSchema.properties);
});

// ---- Starting the app on demand ----

test('the real launcher refuses to start anything when AVENUE_SYNC_NO_LAUNCH is set', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-nolaunch-env-'));
  const out = await cli({ ...process.env, AVENUE_SYNC_DATA: dir, AVENUE_SYNC_NO_LAUNCH: '1' }, 'status');
  assert.equal(out.code, 2);
  assert.match(out.stderr, /not running/);
});

test('with the app not running, a command starts it once in the background and then succeeds', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-launch-'));
  process.env.AVENUE_SYNC_DATA = dir;
  const api = createApi({ token: TOKEN, handlers: { status: () => ({ root: '/r', autoSync: false, avenue: { running: false, session: 'signed-in' } }) } });
  let launches = 0;
  try {
    setLauncher(() => {
      launches += 1;
      // The app takes a moment, then writes its port and token as the real one does.
      void api.listen().then((port) => setTimeout(() => { fs.writeFileSync(path.join(dir, 'api-port'), String(port)); fs.writeFileSync(path.join(dir, 'api-token'), TOKEN); }, 300));
      return true;
    });
    const status = await OPERATIONS.status.run({});
    assert.equal(status.root, '/r');
    assert.equal(launches, 1);
  } finally { setLauncher(null); delete process.env.AVENUE_SYNC_DATA; await api.close(); }
});

test('when the app cannot be started the original not-running error stands', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-nolaunch-'));
  process.env.AVENUE_SYNC_DATA = dir;
  try {
    setLauncher(() => false);
    await assert.rejects(() => OPERATIONS.status.run({}), (error) => error.exitCode === 2 && /not running/.test(error.message));
  } finally { setLauncher(null); delete process.env.AVENUE_SYNC_DATA; }
});

test('a timeout means busy, not down: only a refused connection triggers a launch', () => {
  const timeout = unreachable(Object.assign(new Error('x'), { name: 'TimeoutError' }));
  assert.equal(timeout.exitCode, 1);
  assert.match(timeout.message, /busy/);
  assert.equal(unreachable(new TypeError('fetch failed')).exitCode, 2);
});

test('a year is not a course id, and bulk download must name a course', async () => {
  assert.deepEqual(splitCourse(['2026', 'midterm'], {}), ['', ['2026', 'midterm']]);
  assert.deepEqual(splitCourse(['784008', 'midterm'], {}), ['784008', ['midterm']]);
  assert.deepEqual(splitCourse(['MATH 1ZA3', 'lab'], {}), ['MATH 1ZA3', ['lab']]);
  assert.deepEqual(splitCourse(['lab'], { course: 'math' }), ['math', ['lab']]);
  await withApp({}, async ({ env, calls }) => {
    const refused = await cli(env, 'get', 'syllabus', '--all-matches');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /name one course/);
    assert.equal(calls.length, 0);
  });
});

test('an answer with a hole in it says so', () => {
  const gaps = ['DEMO 1A03 (announcements)'];
  for (const text of [TEXT.news({ items: [], gaps }), TEXT.due({ items: [], days: 7, gaps }), TEXT.find({ topics: [], course: 'all courses', total: 3, gaps }), TEXT.grades({ courses: [], gaps }), TEXT.calendar({ items: [], gaps })]) assert.match(text, /Incomplete: .*DEMO 1A03 \(announcements\)/);
  assert.doesNotMatch(TEXT.news({ items: [], gaps: [] }), /Incomplete/);
  assert.match(TEXT.get({ downloaded: 0, saved: [], missing: [], unknown: ['100/survey/survey-40'] }), /not checked .*survey-40/);
});
