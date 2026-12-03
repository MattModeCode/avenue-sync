#!/usr/bin/env node
'use strict';

// avenue: a thin client for the running Avenue Sync app, for people and for agents (Claude, ChatGPT/Codex, any
// shell). `avenue mcp` serves the same operations over the Model Context Protocol on stdin/stdout.
// Self-contained on purpose: the app copies this one file next to its data, so it needs nothing else to run.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOST = '127.0.0.1';
const SHORT_MS = 15 * 1000;
const LONG_MS = 10 * 60 * 1000;
const POLL_MS = 3 * 1000;
const WAIT_LIMIT_MS = 6 * 60 * 60 * 1000;
const ID_PATTERN = /^\d+\/[a-z-]+\/[^/\s]+$/;
const EXIT = Object.freeze({ error: 1, notRunning: 2 });

const USAGE = `avenue: find and download McMaster Avenue course files through the Avenue Sync app.

  avenue status                              sign-in state, automatic sync setting and last sync
  avenue courses                             your active courses, with file counts and folders
  avenue find COURSE [WORDS...]              list what Avenue holds (all words must match title, kind or module)
  avenue get ID...                           download exactly those items (ids come from find)
  avenue get COURSE WORDS... --all-matches   find, then download every match
  avenue sync [COURSE...] [--wait]           download everything new (every enabled course, or the ones named)
  avenue files [COURSE] [--limit N]          what has been downloaded, newest first
  avenue auto on|off                         switch automatic background sync
  avenue log                                 recent activity
  avenue open                                open the app window
  avenue mcp                                 serve these as MCP tools on stdin/stdout

Add --json to any command for machine-readable output. COURSE is a course code, an Avenue id, or a unique
part of its code or name, in any case. Exit codes: 0 done, 1 error, 2 the app is not running.`;

class CliError extends Error {
  constructor(message, code = EXIT.error) { super(message); this.exitCode = code; }
}

function dataDirectory() {
  if (process.env.AVENUE_SYNC_DATA) return process.env.AVENUE_SYNC_DATA;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Avenue Sync');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Avenue Sync');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Avenue Sync');
}

function connection() {
  const dir = dataDirectory();
  try {
    return { port: Number(fs.readFileSync(path.join(dir, 'api-port'), 'utf8')), token: fs.readFileSync(path.join(dir, 'api-token'), 'utf8').trim() };
  } catch { throw new CliError('Avenue Sync is not running. Open it from your Applications folder or Start menu, then try again.', EXIT.notRunning); }
}

async function call(method, route, body, timeoutMs = SHORT_MS) {
  const { port, token } = connection();
  let response;
  try {
    response = await fetch(`http://${HOST}:${port}${route}`, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { throw new CliError('Avenue Sync did not answer. Is it running?', EXIT.notRunning); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new CliError(data.error || `Request failed (${response.status}).`);
  return data;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until nothing is syncing, then throws if the source stopped with an error: "not running" is not "worked".
async function waitForSync() {
  const started = Date.now();
  let status;
  do {
    await sleep(POLL_MS);
    status = await call('GET', '/status');
    if (Date.now() - started > WAIT_LIMIT_MS) throw new CliError('Gave up waiting for the sync to finish.');
  } while (status.avenue.running);
  if (status.avenue.error) throw new CliError(`avenue: ${status.avenue.error}`);
  return status;
}

// One table of operations: the command line and the MCP server both run these.
const OPERATIONS = {
  status: { about: 'Sign-in state, auto-sync setting and last sync time.', params: {}, run: () => call('GET', '/status') },
  courses: { about: 'The active Avenue courses, with downloaded file counts, sizes and folders.', params: {}, run: async () => (await call('GET', '/courses')).courses },
  find: {
    about: 'Search one course on Avenue without downloading. Every word must appear in an item title, kind or module path. Returns item ids for get.',
    params: { course: { type: 'string', required: true, about: 'Course code, Avenue id, or a unique part of its code or name.' }, query: { type: 'string', about: 'Space-separated words; empty lists everything.' } },
    run: ({ course, query = '' }) => call('GET', `/find?${new URLSearchParams({ course, q: query })}`, undefined, LONG_MS),
  },
  get: {
    about: 'Download exactly the items with these ids (from find). Returns the file path of every item, including ones already downloaded, and lists any ids not found.',
    params: { ids: { type: 'array', required: true, about: 'Item ids as returned by find, like 12345/file/678.' } },
    run: ({ ids }) => call('POST', '/get', { ids }, LONG_MS),
  },
  sync: {
    about: 'Download everything new for the enabled courses, or only the named ones. With wait, returns when finished.',
    params: { courses: { type: 'array', about: 'Course names to limit the sync to.' }, wait: { type: 'boolean', about: 'Wait for the sync to finish.' } },
    run: async ({ courses = [], wait = false }) => {
      const started = await call('POST', '/sync', { courses });
      if (!wait) return started;
      return { ...started, status: await waitForSync() };
    },
  },
  files: {
    about: 'Files already downloaded, newest first.',
    params: { course: { type: 'string', about: 'Limit to one course.' }, limit: { type: 'number', about: 'How many (default 20).' } },
    run: async ({ course = '', limit = 20 }) => (await call('GET', `/files?${new URLSearchParams({ course, limit: String(limit) })}`)).files,
  },
  auto: { about: 'Turn automatic background sync of every enabled course on or off.', params: { on: { type: 'boolean', required: true, about: 'true to download everything automatically.' } }, run: ({ on }) => call('POST', '/auto', { on }) },
  log: { about: 'Recent activity from the app.', params: {}, run: async () => (await call('GET', '/log')).events },
  open: { about: 'Open the Avenue Sync window (sign-in, settings).', params: {}, run: () => call('POST', '/open') },
};

// ---- Command line ----

const when = (iso) => (iso ? new Date(iso).toLocaleString() : 'never');
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
const pad = (rows) => {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
  return rows.map((row) => row.map((cell, column) => String(cell).padEnd(widths[column])).join('  ').trimEnd()).join('\n');
};

function parse(argv) {
  const flags = { json: false, wait: false, all: false, limit: 20 };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') flags.json = true;
    else if (arg === '--wait') flags.wait = true;
    else if (arg === '--all-matches') flags.all = true;
    else if (arg === '--limit') flags.limit = Number(argv[++i]);
    else if (arg.startsWith('--')) throw new CliError(`Unknown option ${arg}.\n${USAGE}`);
    else positional.push(arg);
  }
  if (!Number.isInteger(flags.limit) || flags.limit < 1) throw new CliError('--limit must be a positive whole number.');
  return { flags, positional };
}

const TEXT = {
  status: (d) => [`Download folder: ${d.root}`, `Automatic sync: ${d.autoSync ? 'on' : 'off'}`,
    `Avenue: ${d.avenue.running ? 'syncing' : d.avenue.error ? `error: ${d.avenue.error}` : `last ok ${when(d.avenue.lastOkAt)}`} (sign-in ${d.avenue.session})`].join('\n'),
  courses: (rows) => (rows.length ? pad([['COURSE', 'ON', 'FILES', 'SIZE', 'LAST SYNC', 'NAME'], ...rows.map((c) => [c.code, c.enabled ? 'yes' : 'no', c.files, mb(c.bytes), when(c.lastSyncedAt), c.name])]) : 'No courses yet. Sign in first.'),
  find: (d) => (d.topics.length ? `${d.topics.length} of ${d.total} items in ${d.course}:\n${pad(d.topics.map((t) => [t.id, t.downloaded ? 'have' : 'new', t.kind, t.module ? `${t.module} / ${t.title}` : t.title]))}` : `Nothing matched in ${d.course} (${d.total} items).`),
  get: (d) => `Downloaded ${d.downloaded}, already on disk ${(d.adopted || 0) + (d.alreadyHad || 0)}${d.failed ? `, failed ${d.failed}` : ''}${d.missing?.length ? `, not found ${d.missing.length} (${d.missing.join(', ')})` : ''}.${d.saved.length ? `\n${d.saved.join('\n')}` : ''}`,
  files: (rows) => (rows.length ? pad(rows.map((f) => [f.course, f.kind, f.title, f.path])) : 'No files yet.'),
  log: (events) => events.slice(-30).map((e) => `${new Date(e.time).toLocaleTimeString()}  ${e.message}`).join('\n'),
};

async function command(name, positional, flags) {
  if (name === 'find') return OPERATIONS.find.run({ course: positional[0] || '', query: positional.slice(1).join(' ') });
  if (name === 'files') return OPERATIONS.files.run({ course: positional[0] || '', limit: flags.limit });
  if (name === 'sync') return OPERATIONS.sync.run({ courses: positional, wait: flags.wait });
  if (name === 'auto') {
    if (!['on', 'off'].includes(positional[0])) throw new CliError('Use: avenue auto on|off');
    return OPERATIONS.auto.run({ on: positional[0] === 'on' });
  }
  if (name === 'get') return getByIdsOrSearch(positional, flags);
  return OPERATIONS[name].run({});
}

async function getByIdsOrSearch(positional, flags) {
  if (positional.length && positional.every((arg) => ID_PATTERN.test(arg))) return OPERATIONS.get.run({ ids: positional });
  if (!flags.all) throw new CliError('Give item ids from `avenue find`, or COURSE WORDS... with --all-matches.');
  const [course, ...words] = positional;
  const found = await OPERATIONS.find.run({ course, query: words.join(' ') });
  const ids = found.topics.filter((topic) => !topic.downloaded).map((topic) => topic.id);
  if (!ids.length) return { downloaded: 0, adopted: found.topics.length, failed: 0, saved: [] };
  return OPERATIONS.get.run({ ids });
}

async function cli(argv) {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help') { process.stdout.write(`${USAGE}\n`); return; }
  if (name === 'mcp') { await serveMcp(); return; }
  if (!OPERATIONS[name]) throw new CliError(`Unknown command ${name}.\n${USAGE}`);
  const { flags, positional } = parse(rest);
  const data = await command(name, positional, flags);
  const text = flags.json ? JSON.stringify(data, null, 2) : (TEXT[name] ? TEXT[name](data) : name === 'sync' ? `Sync ${flags.wait ? 'finished' : 'started'}.` : JSON.stringify(data, null, 2));
  process.stdout.write(`${text}\n`);
}

// ---- MCP server (JSON-RPC 2.0, one message per line) ----

const PROTOCOL = '2025-06-18';

function toolList() {
  return Object.entries(OPERATIONS).filter(([name]) => name !== 'open').map(([name, op]) => ({
    name: `avenue_${name}`,
    description: op.about,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(op.params).map(([key, p]) => [key, { type: p.type, description: p.about, ...(p.type === 'array' ? { items: { type: 'string' } } : {}) }])),
      required: Object.entries(op.params).filter(([, p]) => p.required).map(([key]) => key),
    },
  }));
}

async function handleRpc(message) {
  const { id, method, params = {} } = message;
  if (method === 'initialize') {
    return { protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'avenue-sync', version: '1.0' } };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: toolList() };
  if (method === 'tools/call') {
    const name = String(params.name || '').replace(/^avenue_/, '');
    const op = OPERATIONS[name];
    if (!op || name === 'open') return { isError: true, content: [{ type: 'text', text: `Unknown tool ${params.name}.` }] };
    try {
      return { content: [{ type: 'text', text: JSON.stringify(await op.run(params.arguments || {}), null, 2) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  }
  if (id === undefined) return undefined; // a notification
  const error = new Error(`Method not found: ${method}`);
  error.rpcCode = -32601;
  throw error;
}

async function serveMcp() {
  const write = (value) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { write({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      handleRpc(message).then(
        (result) => { if (result !== undefined && message.id !== undefined) write({ id: message.id, result }); },
        (error) => { if (message.id !== undefined) write({ id: message.id, error: { code: error.rpcCode || -32603, message: error.message } }); },
      );
    }
  });
  await new Promise((resolve) => process.stdin.on('end', resolve));
}

if (require.main === module) {
  cli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(error.exitCode || EXIT.error);
  });
}

module.exports = { OPERATIONS, parse, handleRpc, toolList, dataDirectory, ID_PATTERN };
