'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { createApi, ApiError } = require('../src/app/api.cjs');
const { toolList, ID_PATTERN } = require('../src/app/cli.cjs');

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
    find: ({ course, words }) => { calls.push(['find', course, words]); return { course, total: 1, topics: [{ id: '1/file/10', course, kind: 'file', title: 'Syllabus', module: 'Week 1', downloaded: false }] }; },
    get: ({ ids }) => { calls.push(['get', ids]); return { downloaded: ids.length, adopted: 0, failed: 0, saved: ['/r/a.pdf'] }; },
    sync: ({ courses }) => { calls.push(['sync', courses]); return { started: ['avenue'], courses }; },
    ...overrides,
  };
  const api = createApi({ token: TOKEN, handlers });
  const port = await api.listen();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-cli-'));
  fs.writeFileSync(path.join(dir, 'api-port'), String(port));
  fs.writeFileSync(path.join(dir, 'api-token'), TOKEN);
  try { await run({ dir, calls, env: { ...process.env, AVENUE_SYNC_DATA: dir } }); } finally { await api.close(); }
}

const cli = (env, ...args) => new Promise((resolve) => {
  execFile(process.execPath, [CLI, ...args], { env }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
});

test('find passes the course and every word, and prints ids an agent can hand to get', async () => {
  await withApp({}, async ({ env, calls }) => {
    const out = await cli(env, 'find', 'demo 1a03', 'syllabus', 'week');
    assert.equal(out.code, 0);
    assert.match(out.stdout, /1\/file\/10/);
    assert.deepEqual(calls[0], ['find', 'demo 1a03', ['syllabus', 'week']]);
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
    assert.equal((await cli(env, 'get', 'math', 'syllabus', '--all-matches')).code, 0);
    assert.deepEqual(calls.map((c) => c[0]), ['find', 'get']);
  });
});

test('auto, sync and files reach their handlers with the right arguments', async () => {
  await withApp({}, async ({ env, calls }) => {
    await cli(env, 'auto', 'on');
    await cli(env, 'sync', 'math', 'phys');
    await cli(env, 'files', 'math', '--limit', '5');
    assert.deepEqual(calls, [['auto', true], ['sync', ['math', 'phys']], ['files', 'math', 5]]);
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
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, 'mcp'], { env });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('close', () => resolve(out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))));
    for (const message of messages) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    child.stdin.end();
  });
}

test('MCP: initialize, list tools, and call find and get through the same API', async () => {
  await withApp({}, async ({ env, calls }) => {
    const replies = await mcp(env, [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: 'avenue_find', arguments: { course: 'math', query: 'syllabus' } } },
      { id: 4, method: 'tools/call', params: { name: 'avenue_get', arguments: { ids: ['1/file/10'] } } },
      { id: 5, method: 'tools/call', params: { name: 'avenue_nope', arguments: {} } },
      { id: 6, method: 'bogus' },
    ]);
    const byId = Object.fromEntries(replies.map((r) => [r.id, r]));
    assert.equal(replies.length, 6, 'a notification gets no reply');
    assert.ok(byId[1].result.capabilities.tools);
    assert.ok(byId[2].result.tools.some((t) => t.name === 'avenue_find' && t.inputSchema.required.includes('course')));
    assert.equal(JSON.parse(byId[3].result.content[0].text).topics[0].id, '1/file/10');
    assert.deepEqual(calls.map((c) => c[0]), ['find', 'get']);
    assert.equal(byId[5].result.isError, true);
    assert.equal(byId[6].error.code, -32601);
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
