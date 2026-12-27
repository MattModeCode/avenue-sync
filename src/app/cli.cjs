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
const COURSE_LIKE = /^(\d{5,}|[A-Za-z&]{2,}\s\d\w*)$/; // an Avenue id has 5+ digits, so a year is not one
const START_WAIT_MS = 30 * 1000;
const START_POLL_MS = 400;
const ALL_MATCHES_LIMIT = 5000;
const EXIT = Object.freeze({ error: 1, notRunning: 2 });

const USAGE = `avenue: find, read and download McMaster Avenue course files through the Avenue Sync app.

  avenue find [COURSE] WORDS...      search titles on Avenue (all your courses unless COURSE is given); prints ids
  avenue read ID [--offset N]        the text of one item (downloads it first if needed), in pieces; --max N sets the size
  avenue page ADDRESS                read any Avenue page, API route or link, with the links on it
  avenue save ADDRESS                save what is at one Avenue address
  avenue grep [COURSE] WORDS...      search inside the text of downloaded files
  avenue due [COURSE] [--days N]     deadlines in the next N days (default 14)
  avenue grades [COURSE]             every grade, with points, weight and comments, straight from Avenue
  avenue calendar [COURSE] [--days N] [--since D]   everything on the calendar, lectures included
  avenue news [COURSE] [--since D]   recent announcements; read one with its id
  avenue get ID...                   download exactly those items (ids come from find); prints the saved paths
  avenue get COURSE WORDS... --all-matches   find, then download every match
  avenue courses                     your active courses, with file counts and folders
  avenue files [COURSE] [--limit N]  what has been downloaded, newest first
  avenue sync [COURSE...] [--wait]   download everything new (every enabled course, or the ones named)
  avenue auto on|off                 switch automatic background sync
  avenue lock                        lock the downloaded files that hold personal details (the app window unlocks them)
  avenue signin                      sign in again now (may ask for approval on your phone)
  avenue status | log | open         sign-in state, recent activity, the app window
  avenue mcp                         serve these as MCP tools on stdin/stdout

COURSE is a course code like "MATH 1ZA3", an Avenue id, or --course X with a unique part of its code or name.
Add --json for machine-readable output, --fresh to skip the 15-minute cache. Exit codes: 0 done, 1 error, 2 the app
is not running (the command starts it in the background first).`;

class CliError extends Error {
  constructor(message, code = EXIT.error) { super(message); this.exitCode = code; }
}

function dataDirectory() {
  if (process.env.AVENUE_SYNC_DATA) return process.env.AVENUE_SYNC_DATA;
  // The app's own copy lives in <data folder>/cli, so an assistant always reaches the app that connected it.
  if (path.basename(__filename) === 'avenue.cjs') return path.dirname(__dirname);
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

// Only a refused connection means the app is down. A timeout means it is busy (a long sync, a big file), and
// starting it again would pop its window and replay the request.
function unreachable(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return new CliError('Avenue Sync is busy and did not answer in time. Try again in a minute.');
  return new CliError('Avenue Sync did not answer. Is it running?', EXIT.notRunning);
}

async function request(method, route, body, timeoutMs) {
  const { port, token } = connection();
  let response;
  try {
    response = await fetch(`http://${HOST}:${port}${route}`, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) { throw unreachable(error); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new CliError(data.error || `Request failed (${response.status}).`);
  return data;
}

// Starts the app in the background, with no window and without taking focus. False when it cannot be started here.
function launchApp() {
  // Tests and scripts that must never start the real app set this.
  if (process.env.AVENUE_SYNC_NO_LAUNCH) return false;
  const { spawn } = require('node:child_process');
  // Packaged MCP runs under Electron in Node mode. Start the desktop app in normal mode.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let command;
  if (process.platform === 'darwin') {
    // Start the app this command came with. By name, macOS may pick another copy, such as an old one in a backup.
    const own = /^(.*\.app)\/Contents\/MacOS\//.exec(process.execPath)?.[1];
    const app = own && path.basename(own) === 'Avenue Sync.app' ? own : 'Avenue Sync';
    // `open` reports a missing app only after it has returned, so check first rather than wait for a launch that never happens.
    if (require('node:child_process').spawnSync('open', ['-Ra', app], { stdio: 'ignore' }).status !== 0) return false;
    command = ['open', ['-g', '-a', app, '--args', '--hidden']];
  }
  else if (process.platform === 'win32') {
    const exe = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Avenue Sync', 'Avenue Sync.exe');
    if (!fs.existsSync(exe)) return false;
    command = [exe, ['--hidden']];
  } else return false;
  try { spawn(command[0], command[1], { env, detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); return true; } catch { return false; }
}

let launcher = launchApp;
// For tests: replaces how the app is started.
const setLauncher = (fn) => { launcher = fn || launchApp; };

async function startApp() {
  if (!launcher()) return false;
  const until = Date.now() + START_WAIT_MS;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, START_POLL_MS));
    try { await request('GET', '/status', undefined, SHORT_MS); return true; } catch (error) { if (error.exitCode !== EXIT.notRunning) return true; }
  }
  return false;
}

// An assistant should never have to ask the student to open the app: if it is not running, it is started once.
async function call(method, route, body, timeoutMs = SHORT_MS) {
  try { return await request(method, route, body, timeoutMs); } catch (error) {
    if (error.exitCode !== EXIT.notRunning || !(await startApp())) throw error;
    return request(method, route, body, timeoutMs);
  }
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
const courseParam = { type: 'string', pattern: '\\S', about: 'Limit to one course: code, Avenue id, or a unique part of its name.' };
const freshParam = { type: 'boolean', about: 'Skip the 15-minute cache.' };
const limitParam = { type: 'integer', minimum: 1, maximum: ALL_MATCHES_LIMIT, about: 'Most items to return (default 20).' };
const itemId = { type: 'string', pattern: ID_PATTERN.source };

const OPERATIONS = {
  status: { about: 'Sign-in state, auto-sync setting and last sync time.', params: {}, run: () => call('GET', '/status') },
  signin: { about: 'Sign in to Avenue again when status says signed-out. It may send an approval request to the student\'s phone, so use it only while they are there. Returns the number to enter, if there is one. After a failed try, and at night, it waits; the student can press Sign in in the app instead.', params: {}, run: () => call('POST', '/signin', undefined, LONG_MS) },
  courses: { about: 'The active Avenue courses, with downloaded file counts, sizes and folders.', params: {}, run: async () => (await call('GET', '/courses')).courses },
  find: {
    about: 'Search item titles, kinds and module paths on Avenue without downloading (all enabled courses unless course is given). Every word must match. Returns ids for read and get.',
    params: {
      query: { type: 'string', about: 'Space-separated words; empty lists everything.' },
      course: courseParam, limit: limitParam, fresh: freshParam,
    },
    run: ({ course = '', query = '', limit = 20, fresh = false }) => call('GET', `/find?${new URLSearchParams({ course, q: query, limit: String(limit), ...(fresh ? { fresh: '1' } : {}) })}`, undefined, LONG_MS),
  },
  read: {
    about: 'The text of one item (PDF, Word, PowerPoint, Excel, page, announcement, assignment details with rubric and feedback, quiz details), and the links in it, downloading it first if needed. Long items come in pieces: pass the returned next as offset.',
    params: { id: { ...itemId, required: true, about: 'Item id from find, like 12345/file/678.' }, offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, about: 'Character to start at (default 0).' }, max: { type: 'integer', minimum: 200, maximum: 50000, about: 'Characters to return (default 8000, most 50000).' } },
    run: ({ id, offset = 0, max = 8000 }) => call('GET', `/read?${new URLSearchParams({ id, offset: String(offset), max: String(max) })}`, undefined, LONG_MS),
  },
  page: {
    about: 'Read any Avenue page, API route or linked file by its address: home, grades, quizzes, rubrics, class progress, groups, a link found in another page. Returns the text as a person sees it, then every link on it to follow next. Read-only. Addresses look like /d2l/lms/grades/my_grades/main.d2l?ou=COURSE_ID or /d2l/api/le/1.99/COURSE_ID/grades/. Pages that could start a quiz attempt, submit or sign out are refused.',
    params: {
      url: { type: 'string', pattern: '\\S', required: true, about: 'An Avenue address or path.' },
      offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, about: 'Character to start at (default 0).' },
      max: { type: 'integer', minimum: 200, maximum: 50000, about: 'Characters to return (default 8000, most 50000).' },
      fresh: { type: 'boolean', about: 'Load it again instead of using the copy from the last 5 minutes.' },
    },
    run: ({ url, offset = 0, max = 8000, fresh = false }) => call('GET', `/page?${new URLSearchParams({ url, offset: String(offset), max: String(max), ...(fresh ? { fresh: '1' } : {}) })}`, undefined, LONG_MS),
  },
  save: {
    about: 'Save whatever is at one Avenue address into the download folder: a linked file as it is, a page as text. For normal course items use get.',
    params: { url: { type: 'string', pattern: '\\S', required: true, about: 'An Avenue address or path.' } },
    run: ({ url }) => call('POST', '/save', { url }, LONG_MS),
  },
  grep: {
    about: 'Search inside the text of files already downloaded. Every word must be on one line. Returns ids and snippets.',
    params: { query: { type: 'string', pattern: '\\S', required: true, about: 'Space-separated words.' }, course: courseParam, limit: { type: 'integer', minimum: 1, maximum: 200, about: 'Most hits (default 15).' } },
    run: ({ course = '', query, limit = 15 }) => call('GET', `/grep?${new URLSearchParams({ course, q: query, limit: String(limit) })}`, undefined, LONG_MS),
  },
  due: {
    about: 'Assignment, quiz and calendar deadlines in the next days, soonest first.',
    params: { days: { type: 'integer', minimum: 1, maximum: 400, about: 'How far ahead (default 14).' }, course: courseParam, fresh: freshParam },
    run: ({ course = '', days = 14, fresh = false }) => call('GET', `/due?${new URLSearchParams({ course, days: String(days), ...(fresh ? { fresh: '1' } : {}) })}`, undefined, LONG_MS),
  },
  grades: {
    about: 'Every grade item with its mark, points, weight and comments, read from Avenue now. Items without a mark yet are listed too.',
    params: { course: courseParam },
    run: ({ course = '' }) => call('GET', `/grades?${new URLSearchParams({ course })}`, undefined, LONG_MS),
  },
  calendar: {
    about: 'Everything on the course calendars (lectures, labs, exams, due dates), soonest first. For deadlines alone use due.',
    params: { course: courseParam, days: { type: 'integer', minimum: 1, maximum: 400, about: 'How far ahead (default 14).' }, since: { type: 'string', format: 'date', about: 'Also past events from this date on, like 2026-09-01.' } },
    run: ({ course = '', days = 14, since = '' }) => call('GET', `/calendar?${new URLSearchParams({ course, days: String(days), since })}`, undefined, LONG_MS),
  },
  news: {
    about: 'Recent announcements, newest first. Read one with read and its id.',
    params: { course: courseParam, since: { type: 'string', format: 'date', about: 'Only on or after this date, like 2026-12-01.' }, limit: limitParam, fresh: freshParam },
    run: ({ course = '', since = '', limit = 20, fresh = false }) => call('GET', `/news?${new URLSearchParams({ course, since, limit: String(limit), ...(fresh ? { fresh: '1' } : {}) })}`, undefined, LONG_MS),
  },
  get: {
    about: 'Download exactly the items with these ids (from find). Returns the path of a copy of every item, including ones already downloaded, and lists any ids not found. For a file with personal details in it, that is a text copy with labels. A file that could not be checked, such as a picture, a scan or a video, gets no path until the student shares it.',
    params: { ids: { type: 'array', items: itemId, minItems: 1, maxItems: 500, required: true, about: 'Item ids as returned by find, like 12345/file/678.' } },
    run: ({ ids }) => call('POST', '/get', { ids }, LONG_MS),
  },
  sync: {
    about: 'Download everything new for the enabled courses, or only the named ones. With wait, returns when finished.',
    params: { courses: { type: 'array', items: { type: 'string', pattern: '\\S' }, minItems: 1, about: 'Course names to limit the sync to. Omit only for a full sync.' }, wait: { type: 'boolean', about: 'Wait for the sync to finish.' } },
    run: async ({ courses = [], wait = false }) => {
      const started = await call('POST', '/sync', { courses });
      if (!wait) return started;
      return { ...started, status: await waitForSync() };
    },
  },
  files: {
    about: 'Files already downloaded, newest first. A file with personal details in it is listed by its redacted text copy.',
    params: { course: { type: 'string', about: 'Course code or part of it.' }, limit: limitParam },
    run: async ({ course = '', limit = 20 }) => (await call('GET', `/files?${new URLSearchParams({ course, limit: String(limit) })}`, undefined, LONG_MS)).files,
  },
  auto: { about: 'Turn automatic background sync of every enabled course on or off.', params: { on: { type: 'boolean', required: true, about: 'true to download everything automatically.' } }, run: ({ on }) => call('POST', '/auto', { on }) },
  lock: { about: 'Lock the downloaded files that hold personal details or could not be checked.', params: {}, run: () => call('POST', '/lock', {}) },
  log: { about: 'Recent activity from the app.', params: {}, run: async () => (await call('GET', '/log')).events },
  open: { about: 'Open the Avenue Sync window (sign-in, settings).', params: {}, run: () => call('POST', '/open') },
};

// For a person at a terminal or in the app window, not for an assistant.
const NOT_TOOLS = new Set(['open', 'lock']);

// ---- Command line ----

const when = (iso) => (iso ? new Date(iso).toLocaleString() : 'never');
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
const pad = (rows) => {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
  return rows.map((row) => row.map((cell, column) => String(cell).padEnd(widths[column])).join('  ').trimEnd()).join('\n');
};

const VALUE_FLAGS = { '--limit': 'limit', '--offset': 'offset', '--max': 'max', '--days': 'days', '--since': 'since', '--course': 'course', '-c': 'course' };
const NUMBER_FLAGS = new Set(['limit', 'offset', 'max', 'days']);

function parse(argv) {
  const flags = { json: false, wait: false, all: false, fresh: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') flags.json = true;
    else if (arg === '--wait') flags.wait = true;
    else if (arg === '--fresh') flags.fresh = true;
    else if (arg === '--all-matches') flags.all = true;
    else if (VALUE_FLAGS[arg]) {
      const name = VALUE_FLAGS[arg];
      const value = argv[++i];
      if (value === undefined) throw new CliError(`${arg} needs a value.`);
      flags[name] = NUMBER_FLAGS.has(name) ? Number(value) : value;
      if (NUMBER_FLAGS.has(name) && (!Number.isInteger(flags[name]) || flags[name] < (name === 'offset' ? 0 : 1))) throw new CliError(`${arg} must be a whole number${name === 'offset' ? '' : ' above zero'}.`);
    } else if (arg.startsWith('--')) throw new CliError(`Unknown option ${arg}.\n${USAGE}`);
    else positional.push(arg);
  }
  return { flags, positional };
}

// A leading argument that looks like a course ("MATH 1ZA3", an id) names the course; --course always does.
function splitCourse(positional, flags) {
  if (flags.course) return [flags.course, positional];
  if (positional.length && COURSE_LIKE.test(positional[0])) return [positional[0], positional.slice(1)];
  return ['', positional];
}

const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA') : '');
const when2 = (iso) => (iso ? new Date(iso).toLocaleString('en-CA', { dateStyle: 'short', timeStyle: 'short', hour12: false }) : '');

const linkList = (links = []) => (links.length ? `\n\nLinks:\n${links.map((link) => `${link.text || '(no text)'}: ${link.url.replace('https://avenue.cllmcmaster.ca', '')}`).join('\n')}` : '');
// An answer with a hole in it must not read as "there is nothing".
const gapLine = (d) => (d.gaps?.length ? `\nIncomplete: Avenue had an error for ${d.gaps.join('; ')}. Try again in a few minutes.` : '');
const gradeLine = (g) => `${g.isTotal ? `${g.name} (category)` : `${g.category ? `${g.category} / ` : ''}${g.name}`}: ${[g.grade || 'no grade yet', g.points && `${g.points} points`, g.weight && `${g.weight} weight`].filter(Boolean).join(', ')}${g.comment ? ` | ${g.comment.replace(/\s*\n\s*/g, ' ')}` : ''}`;

// Compact on purpose: these lines are what an assistant reads, so there is no padding and no repeated field names.
const hiddenLine = (d) => (d.hidden ? `\n${d.hidden} personal details are hidden here.` : '');
const TEXT = {
  status: (d) => [`Automatic sync: ${d.autoSync ? 'on' : 'off'}`,
    `Avenue: ${d.avenue.running ? 'syncing' : d.avenue.error ? `error: ${d.avenue.error}` : `last ok ${when(d.avenue.lastOkAt)}`} (sign-in ${d.avenue.session})`,
    ...(d.locking ? [d.locking.on ? `Locked files: ${d.locking.files}` : `Files with personal details, not locked: ${d.locking.files}`] : [])].join('\n'),
  lock: () => 'Locking has started. The files, the recovery code and the way to unlock are in Avenue Sync, under Hidden from AI.',
  signin: (d) => (d.state === 'signed-in' ? 'Signed in.' : d.state === 'waiting-mfa' ? `${d.detail} Then check status.` : `Not signed in (${d.state}): ${d.detail}`),
  courses: (rows) => (rows.length ? pad([['COURSE', 'ON', 'FILES', 'SIZE', 'LAST SYNC', 'NAME'], ...rows.map((c) => [c.code, c.enabled ? 'yes' : 'no', c.files, mb(c.bytes), when(c.lastSyncedAt), c.name])]) : 'No courses yet. Sign in first.'),
  find: (d) => {
    if (!d.topics.length) return `Nothing matched in ${d.course} (${d.total} items).${gapLine(d)}`;
    const rows = d.topics.map((t) => `${t.id} ${t.downloaded ? 'have' : 'new'} ${t.kind} ${d.scope === 'all' ? `[${t.course}] ` : ''}${t.module ? `${t.module} / ${t.title}` : t.title}`);
    return `${d.matched} of ${d.total} items in ${d.course}:\n${rows.join('\n')}${d.more ? `\n+${d.more} more (raise --limit)` : ''}${gapLine(d)}`;
  },
  read: (d) => `${d.title} (${d.id})${d.path ? `\n${d.path}` : ''}${d.note ? `\n${d.note}` : ''}${hiddenLine(d)}\n${d.offset}-${d.offset + d.text.length} of ${d.chars} chars${d.next === null ? ' (end)' : `, continue with --offset ${d.next}`}\n\n${d.text}${linkList(d.links)}`,
  page: (d) => `${d.title}\n${d.url}${hiddenLine(d)}\n${d.offset}-${d.offset + d.text.length} of ${d.chars} chars${d.next === null ? ' (end)' : `, continue with --offset ${d.next}`}${d.complete ? '' : ' (the page was still loading something, so parts may be missing)'}\n\n${d.text}${linkList(d.links)}`,
  save: (d) => `${d.alreadyHad ? 'Already on disk' : 'Saved'}${d.path ? `: ${d.path}` : '.'}${d.note ? `\n${d.note}` : ''}${d.complete === false ? '\nThe page was still loading, so this copy may be missing parts.' : ''}`,
  grep: (d) => `${d.hits.length ? d.hits.map((h) => `${h.id} [${h.course}] ${h.title}: ${h.snippet}`).join('\n') : 'No matches.'}\nSearched ${d.searched} files${d.skipped ? `, ${d.skipped} not searched (changed, unreadable or out of time)` : ''}.${d.unverified ? ' ' + d.unverified + ' older items need verification. Use read on an item or ask before syncing.' : ''}`,
  due: (d) => (d.items.length ? d.items.map((i) => `${when2(i.dueAt)}  ${i.course}  ${i.title}`).join('\n') : `Nothing due in the next ${d.days} days.`) + gapLine(d),
  news: (d) => (d.items.length ? `${d.items.map((i) => `${day(i.date)} ${i.id} [${i.course}] ${i.title}`).join('\n')}${d.more ? `\n+${d.more} more` : ''}` : 'No announcements.') + gapLine(d),
  grades: (d) => d.courses.map((c) => `${c.course}${c.final ? `, final grade ${c.final}` : ''}\n${c.items.length ? c.items.map(gradeLine).join('\n') : c.closed ? 'This course does not show grades.' : 'No grade items.'}`).join('\n\n') + gapLine(d),
  calendar: (d) => (d.items.length ? d.items.map((e) => `${e.isAllDay ? day(e.startsAt) : when2(e.startsAt)}  ${e.course}  ${e.title}${e.location ? ` (${e.location})` : ''}${e.description ? `: ${e.description.replace(/\s*\n\s*/g, ' ')}` : ''}`).join('\n') : 'Nothing on the calendar.') + (d.closed?.length ? `\nCalendar not open to your account: ${d.closed.join(', ')}.` : '') + gapLine(d),
  get: (d) => `Downloaded ${d.downloaded}, already on disk ${(d.adopted || 0) + (d.alreadyHad || 0)}${d.failed ? `, failed ${d.failed}` : ''}${d.missing?.length ? `, not found ${d.missing.length} (${d.missing.join(', ')})` : ''}${d.unknown?.length ? `, not checked because Avenue had an error ${d.unknown.length} (${d.unknown.join(', ')})` : ''}.${d.saved.length ? `\n${d.saved.join('\n')}` : ''}${d.notes?.length ? `\n${d.notes.map((n) => `${n.id}: ${n.note}`).join('\n')}` : ''}`,
  files: (rows) => (rows.length ? pad(rows.map((f) => [f.course, f.kind, f.title, f.path || '(not shared)'])) : 'No files yet.'),
  log: (events) => events.slice(-30).map((e) => `${new Date(e.time).toLocaleTimeString()}  ${e.message}`).join('\n'),
};

async function command(name, positional, flags) {
  if (name === 'find') { const [course, words] = splitCourse(positional, flags); return OPERATIONS.find.run({ course, query: words.join(' '), limit: flags.limit, fresh: flags.fresh }); }
  if (name === 'read') {
    if (positional.length !== 1 || !ID_PATTERN.test(positional[0])) throw new CliError('Use: avenue read ID (ids come from `avenue find`).');
    return OPERATIONS.read.run({ id: positional[0], offset: flags.offset, max: flags.max });
  }
  if (name === 'page' || name === 'save') {
    if (positional.length !== 1) throw new CliError(`Use: avenue ${name} ADDRESS (put it in quotes).`);
    return OPERATIONS[name].run({ url: positional[0], offset: flags.offset, max: flags.max, fresh: flags.fresh });
  }
  if (name === 'grep') {
    const [course, words] = splitCourse(positional, flags);
    if (!words.length) throw new CliError('Use: avenue grep [COURSE] WORDS...');
    return OPERATIONS.grep.run({ course, query: words.join(' '), limit: flags.limit });
  }
  if (name === 'due') return OPERATIONS.due.run({ course: positional[0] || flags.course || '', days: flags.days, fresh: flags.fresh });
  if (name === 'grades') return OPERATIONS.grades.run({ course: positional[0] || flags.course || '' });
  if (name === 'calendar') return OPERATIONS.calendar.run({ course: positional[0] || flags.course || '', days: flags.days, since: flags.since });
  if (name === 'news') return OPERATIONS.news.run({ course: positional[0] || flags.course || '', since: flags.since, limit: flags.limit, fresh: flags.fresh });
  if (name === 'files') return OPERATIONS.files.run({ course: positional[0] || flags.course || '', limit: flags.limit });
  if (name === 'sync') {
    if (flags.course !== undefined && positional.length) throw new CliError('Use --course or positional courses, not both.');
    const courses = flags.course === undefined ? positional : [flags.course];
    if (courses.some((course) => !course.trim())) throw new CliError('Course names cannot be blank.');
    return OPERATIONS.sync.run({ courses, wait: flags.wait });
  }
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
  const [course, words] = splitCourse(positional, flags);
  if (!course) throw new CliError('--all-matches downloads in bulk, so name one course: avenue get "MATH 1ZA3" WORDS... --all-matches');
  const found = await OPERATIONS.find.run({ course, query: words.join(' '), limit: ALL_MATCHES_LIMIT });
  const ids = found.topics.filter((topic) => !topic.downloaded).map((topic) => topic.id);
  if (!ids.length) return { downloaded: 0, adopted: found.topics.length, failed: 0, saved: [] };
  return OPERATIONS.get.run({ ids });
}

async function cli(argv) {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help') { process.stdout.write(`${USAGE}\n`); return; }
  if (name === 'mcp') { await serveMcp(); return; }
  if (!Object.hasOwn(OPERATIONS, name)) throw new CliError(`Unknown command ${name}.\n${USAGE}`);
  const { flags, positional } = parse(rest);
  const data = await command(name, positional, flags);
  const text = flags.json ? JSON.stringify(data, null, 2) : (TEXT[name] ? TEXT[name](data) : name === 'sync' ? `Sync ${flags.wait ? 'finished' : 'started'}.` : JSON.stringify(data, null, 2));
  process.stdout.write(`${text}\n`);
}

// ---- MCP server (JSON-RPC 2.0, one message per line) ----

const INSTRUCTIONS = 'Avenue Sync hides personal details before you see them. A label such as [Student 12], [Person 4], [Student number 3] or [Email 2] stands for a real value, and the same label always means the same value. The student\'s own details read like [Alex] and [Alex\'s student number]. Use the labels as they are. Do not guess who or what they stand for, do not look for the original files, and do not ask for the values: the student can see them in the Avenue Sync window under Hidden from AI. Class lists are not shared. Paths lead to copies made for you. In the download folder, a name ending in .locked is an encrypted original: do not open or unlock it, read the item here or the (redacted) text beside it. A file that could not be checked, such as a scan or a video, is not shared until the student allows it there.';

const PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];

function toolList() {
  return Object.entries(OPERATIONS).filter(([name]) => !NOT_TOOLS.has(name)).map(([name, op]) => ({
    name: `avenue_${name}`,
    description: op.about,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(Object.entries(op.params).map(([key, { about, required, ...schema }]) => [key, { ...schema, description: about }])),
      required: Object.entries(op.params).filter(([, p]) => p.required).map(([key]) => key),
    },
  }));
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateValue(key, value, schema) {
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < schema.minItems || value.length > schema.maxItems) {
      throw new CliError(key + ' must be a non-empty array' + (schema.maxItems ? ' of at most ' + schema.maxItems + ' items.' : '.'));
    }
    for (const item of value) validateValue(key, item, schema.items);
  } else if (schema.type === 'integer') {
    if (!Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum) {
      throw new CliError(key + ' must be an integer from ' + schema.minimum + ' to ' + schema.maximum + '.');
    }
  } else if (typeof value !== schema.type || (schema.pattern && !new RegExp(schema.pattern).test(value))) {
    throw new CliError('Invalid ' + key + '. Expected ' + schema.type + (schema.pattern ? ' matching ' + schema.pattern : '') + '.');
  } else if (schema.format === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) {
    throw new CliError('Use a valid date like 2026-12-01 for ' + key + '.');
  }
}

function validateArguments(op, args) {
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(op.params, key)) throw new CliError('Unknown argument: ' + key);
    validateValue(key, args[key], op.params[key]);
  }
  for (const [key, param] of Object.entries(op.params)) {
    if (param.required && !Object.hasOwn(args, key)) throw new CliError('Missing argument: ' + key);
  }
}

function rpcError(rpcCode, message) {
  return Object.assign(new Error(message), { rpcCode });
}

async function handleRpc(message) {
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      ('id' in message && typeof message.id !== 'string' && !Number.isSafeInteger(message.id)) ||
      'result' in message || 'error' in message) throw rpcError(-32600, 'Invalid request');
  const { id, method, params = {} } = message;
  // Never run a tool sent as a notification, even if its arguments are valid.
  if (id === undefined) return undefined;
  if (!isObject(params)) throw rpcError(-32602, 'Expected an object for params');
  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') throw rpcError(-32602, 'Expected protocolVersion');
    const protocolVersion = PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS.at(-1);
    return { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'avenue-sync', version: '1.4.1' }, instructions: INSTRUCTIONS };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: toolList() };
  if (method !== 'tools/call') throw rpcError(-32601, 'Method not found: ' + method);
  const { name: tool, arguments: args = {} } = params;
  if (typeof tool !== 'string' || !isObject(args) || Object.keys(params).some((key) => !['name', 'arguments', '_meta'].includes(key))) {
    throw rpcError(-32602, 'Expected a tool name and optional arguments object');
  }
  const name = tool.slice('avenue_'.length);
  if (!tool.startsWith('avenue_') || !Object.hasOwn(OPERATIONS, name) || NOT_TOOLS.has(name)) throw rpcError(-32602, 'Unknown tool: ' + tool);
  try {
    const op = OPERATIONS[name];
    validateArguments(op, args);
    const data = await op.run(args);
    return { content: [{ type: 'text', text: TEXT[name] ? TEXT[name](data) : JSON.stringify(data) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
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
        (error) => write({ id: error.rpcCode === -32600 ? null : message.id, error: { code: error.rpcCode || -32603, message: error.message } }),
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

module.exports = { OPERATIONS, TEXT, parse, splitCourse, unreachable, handleRpc, toolList, dataDirectory, setLauncher, ID_PATTERN };
