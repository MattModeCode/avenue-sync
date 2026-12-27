'use strict';

// Avenue Sync: a tray app that keeps you signed in to McMaster's Avenue to Learn, downloads course files on
// request or automatically, and serves a local API for the `avenue` command (and its MCP server).

const { app, BrowserWindow, ipcMain, Menu, Notification, Tray, shell, nativeImage, net, session, safeStorage, powerMonitor, dialog } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { PARTITION } = require('../sites.cjs');
const settingsPage = path.join(__dirname, 'renderer', 'settings.html');
const { SettingsStore } = require('../storage.cjs');
const { createNetFetch } = require('../net-fetch.cjs');
const { createSessionManager, retryOnExpiry, signInProblem } = require('../session/session-manager.cjs');
const { createHiddenBrowser } = require('../hidden-browser.cjs');
const { createScheduler } = require('../sync/scheduler.cjs');
const { createLock } = require('../sync/lock.cjs');
const avenue = require('../sync/avenue/sync.cjs');
const core = require('../sync/avenue/core.cjs');
const { createToken } = require('../token.cjs');
const settingsModel = require('./settings.cjs');
const { createApi, ApiError } = require('./api.cjs');
const { buildFiles, buildCourses } = require('./report.cjs');
const { buildIndex } = require('./dedupe.cjs');
const { createCatalog, wordMatcher, uniqueDeadlines } = require('../sync/avenue/catalog.cjs');
const extractor = require('./extract.cjs');
const { whatWasHidden } = require('fippa-redact');
const { createPages, SAVED_FOLDER } = require('./pages.cjs');
const { createPrivacy } = require('./privacy.cjs');
const { createLocker, plainPath, SUFFIX } = require('./locker.cjs');
const { courseOf } = require('../sync/avenue/reach.cjs');
const { createPageReader } = require('../page-reader.cjs');
const { installCommandLine, commandLineStatus, syncCliCopy, isTemporaryLocation } = require('./command-line.cjs');
const connectAi = require('./connect-ai.cjs');

const SETTINGS_FILE = 'settings.json';
const COURSES_FILE = 'courses.json';
const MANIFEST_FILE = 'avenue-manifest.json';
const CATALOG_FILE = 'catalog.json';
const TEXT_CACHE_DIR = 'read-files';
const CACHE_KEY = 'read-files-key.bin';
const SCRATCH_DIR = 'scratch';
// Left by version 1.2 and older: text in the clear, and copies beside the app's own files.
const OLD_DIRS = ['text-cache', 'redacted-copies'];
// Answers that hold nothing from Avenue but course names, so they need no class lists first.
const OPEN_ANSWERS = new Set(['status', 'courses', 'openSettings', 'setAuto', 'signIn', 'sync', 'lock']);
const FILES_AT_ONCE = 4;
const COURSE_LIST_TTL_MS = 6 * 60 * 60 * 1000;
const GREP_BUDGET_MS = 40 * 1000;
const GREP_SNIPPETS_PER_FILE = 2;
const CONNECTIONS_TTL_MS = 15 * 1000;
const FETCH_TIMEOUT_MS = 2 * 60 * 1000;
const SYNC_TIMEOUT_MINUTES = 6 * 60;
const LOG_LIMIT = 100;
const STATUS_TEXT_LIMIT = 80;
const ARCHIVE = /\.(?:zip|rar|7z|tar|t?gz)$/i; // opened by taking it apart, which needs the file itself

const smokeTest = process.argv.includes('--smoke-test');
// Started by the `avenue` command for an assistant: stay in the tray, show no window.
// A login launch is silent too. macOS only says which launch this is while it is finishing, so that is read at ready.
let startedHidden = process.argv.includes('--hidden');
const HIDDEN_LAUNCH_SETTLE_SECONDS = 10;
app.setName('Avenue Sync');
if (smokeTest) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-sync-smoke-')));
// The folder the `avenue` command already looks in when this is set. Before the lock, which is kept there.
else if (process.env.AVENUE_SYNC_DATA) app.setPath('userData', path.resolve(process.env.AVENUE_SYNC_DATA));
if (!smokeTest && !app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', (_event, argv) => {
  const file = argv.find((arg) => arg.endsWith(SUFFIX));
  if (file) void openLocked(file); else if (!argv.includes('--hidden')) showSettings();
});
// A locked file opened in Finder. When that is what starts the app, its window stays closed.
app.on('open-file', (event, file) => {
  event.preventDefault();
  if (!app.isReady()) startedHidden = true;
  void openLocked(file);
});
let markStarted;
const started = new Promise((resolve) => { markStarted = resolve; });
// A click in Finder, Spotlight or the Dock on the running app. Right after a hidden launch it can only be a second
// assistant starting the app at the same moment, which must not raise the window.
app.on('activate', () => {
  if (!smokeTest && tray && !(startedHidden && process.uptime() < HIDDEN_LAUNCH_SETTLE_SECONDS)) showSettings();
});

let tray;
let win;
let store;
let settings;
let sessions;
let scheduler;
let activity = [];
let health = { at: null, text: 'Not synced yet', error: '' };
let catalog;
let texts;
let pages;
let privacy;
let locker;
let library = []; // the downloaded files, as of the last check
let lockProgress = null;
let asking = Promise.resolve(); // one question about a locked file at a time
const asked = new Set();
let hasCheckedFiles = false;
let lastRedacted = ''; // the folder made by Hide details in other files
let running = 0;
let progress = null;
let resetting = false;
let requests = 0;
let fullPasses = 0; // passes over every enabled course, which can hold the lock for hours
const avenueLock = createLock();
const hidden = createHiddenBrowser({ BrowserWindow, session, log });
const netFetch = createNetFetch(net);
const userFile = (name) => path.join(app.getPath('userData'), name);
const rootFolder = () => settingsModel.expandHome(settings.root);
// The only folder assistants are given paths in. It is not inside the app's own folder, where the course index is.
const assistantsFolder = () => `${app.getPath('userData')} for assistants`;

function log(message, kind = 'info') {
  activity = [...activity.slice(-(LOG_LIMIT - 1)), { time: Date.now(), message, kind }];
  win?.webContents?.send('avenue:log', activity);
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

function loadSettings() {
  const options = { documents: app.getPath('documents') };
  try { return settingsModel.validate(JSON.parse(fs.readFileSync(userFile(SETTINGS_FILE), 'utf8')), options); } catch (error) {
    if (error.code === 'ENOENT') return settingsModel.validate({}, options);
    // A damaged file must not silently reset the person's folders.
    throw new Error(`Saved settings could not be read. Check ${SETTINGS_FILE} in the app data folder.`);
  }
}

function saveSettings(next) {
  const valid = settingsModel.validate(next, { documents: app.getPath('documents') });
  if (settings.macId && settings.macId !== valid.macId) throw new Error('Sign out before switching accounts.');
  const wasAuto = settings.autoSync;
  writeJson(userFile(SETTINGS_FILE), valid);
  settings = valid;
  refreshTray();
  if (valid.autoSync && !wasAuto) void scheduler?.runNow('avenue');
  return valid;
}

// ---- Courses (from the Avenue enrolments, cached so the window works offline) ----

const cachedCourses = () => readJson(userFile(COURSES_FILE))?.courses || [];
const rememberCourses = (courses) => writeJson(userFile(COURSES_FILE), { fetchedAt: new Date().toISOString(), courses });
const readManifest = () => readJson(userFile(MANIFEST_FILE));

async function liveCourses() {
  await requireSession();
  const courses = await avenue.listCourses((url) => sessions.fetch('avenue', url));
  rememberCourses(courses);
  return courses;
}

const courseView = () => buildCourses(settings, cachedCourses(), readManifest());

// The course list, from disk while it is recent, so most questions need no trip to Avenue. A stale list is still used offline.
async function knownCourses() {
  const saved = readJson(userFile(COURSES_FILE));
  const fresh = saved?.courses?.length && Date.now() - Date.parse(saved.fetchedAt) < COURSE_LIST_TTL_MS;
  if (fresh) return saved.courses;
  try { return await liveCourses(); } catch (error) { if (saved?.courses?.length) return saved.courses; throw error; }
}
const enabled = (courses) => courses.filter((course) => settingsModel.courseSetting(settings, course.orgUnitId).enabled);

// ---- Sign-in ----

// An idle timeout, not a total one: a big download may take long, but a request that goes quiet for two minutes
// (headers or body) is cut, so it can never hold the sync lock forever.
async function fetchWithinTimeout(partitionName, url, init = {}) {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const stop = () => clearTimeout(timer);
  const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
  let response;
  try { response = await netFetch(hidden.partitionSession(partitionName), url, { ...init, signal }); } catch (error) { stop(); throw error; }
  if (!response.body) { stop(); return response; }
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, out) { stop(); timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS); out.enqueue(chunk); },
    flush: stop,
    cancel: stop,
  }));
  const wrapped = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  // net-fetch reports where the request ended up; a new Response does not carry that over.
  for (const key of ['url', 'redirected']) Object.defineProperty(wrapped, key, { value: response[key] });
  return wrapped;
}

async function createSessions() {
  sessions = createSessionManager({
    createHiddenWindow: (options) => hidden.createSignInWindow({ ...options, title: 'Sign in to Avenue' }),
    fetchFn: fetchWithinTimeout,
    getCredentials: async () => ({ email: settings.macId ? `${settings.macId}@mcmaster.ca` : '', password: await store.loadPassword('mcmaster').catch(() => '') }),
    notify: (title, body) => { if (Notification.isSupported()) new Notification({ title, body }).show(); },
    // Signing in is needed whenever a download or search is asked for, not only while automatic sync is on.
    isEnabled: () => !resetting && Boolean(settings.macId),
    isBusy: () => running > 0,
    rejected: await store.loadSignInBlocks(),
    saveRejected: (blocked) => store.saveSignInBlocks(blocked),
    backoff: await store.loadSignInBackoff(),
    saveBackoff: (entries) => store.saveSignInBackoff(entries),
    pending: await store.loadSignInPending(),
    savePending: (markers) => store.saveSignInPending(markers),
    log,
  });
  sessions.onChange(refreshTray);
  sessions.onChange((_site, status) => { if (status.state === 'signed-in' && !hasCheckedFiles) checkFiles(); });
}

async function requireSession() {
  if (!settings.macId) throw new Error('Open Avenue Sync to sign in first.');
  if (await sessions.ensure('avenue', { automatic: true })) return;
  throw signInProblem('avenue', sessions.status('avenue'));
}

// ---- Hidden from AI ----

const createVault = () => ({ load: (name) => store.loadSecret(name), save: (name, value) => store.saveSecret(name, value), drop: (name) => store.forgetSecret(name) });
const createGuard = () => createPrivacy({
  vault: createVault(),
  fetchClassList: async (courseId) => {
    await requireSession();
    return retryOnExpiry(() => avenue.classList({ fetchFn: (url) => sessions.fetch('avenue', url), courseId }), requireSession);
  },
  courses: cachedCourses,
  loadCourses: knownCourses,
  ownUser: () => settings.macId,
  root: rootFolder,
  copies: assistantsFolder(),
  textOf: (file) => texts.textOf(file),
  withPlain: (file, work) => locker.withPlain(file, work),
  log,
});

// The text of files that were read, encrypted with a key that the system keychain guards.
let cacheKey = null;
const createTexts = () => extractor.createTextStore(userFile(TEXT_CACHE_DIR), () => {
  cacheKey ||= (async () => {
    const saved = await store.loadSecret(CACHE_KEY).catch(() => null);
    if (saved) return Buffer.from(saved, 'base64');
    const key = crypto.randomBytes(32);
    await store.saveSecret(CACHE_KEY, key.toString('base64'));
    return key;
  })();
  cacheKey.catch(() => { cacheKey = null; });
  return cacheKey;
}, undefined, locker);

// Every downloaded file once, for the window and for the lock: at the first sign-in after a launch, and after new downloads.
// mayUnlock is only for a choice the person just made: a class list that is missing for a moment must not open anything.
async function checkFiles({ mayUnlock = false } = {}) {
  if (smokeTest || resetting) return;
  hasCheckedFiles = true;
  const seen = new Set();
  const entries = Object.entries(readManifest()?.entries || {})
    .filter(([, entry]) => entry.status === 'ok' && entry.savedAs && !seen.has(entry.savedAs) && seen.add(entry.savedAs))
    .map(([id, entry]) => ({ id, title: entry.title, course: entry.courseId, kind: entry.kind, savedAs: entry.savedAs, sha256: entry.sha256 }));
  try {
    library = [...entries, ...await looseFiles()];
    await privacy.checkLibrary(library);
    await lockLibrary(library, mayUnlock);
  } catch (error) { hasCheckedFiles = false; log(`Files could not be checked for personal details: ${error.message}`, 'error'); }
}

// What an assistant saved from an address on Avenue. It is in no ledger, and who wrote it is not known.
const looseId = (sha256) => `saved-${sha256}`;
async function looseFiles() {
  const codes = new Map(cachedCourses().map((course) => [course.code, course.orgUnitId]));
  const folder = path.join(rootFolder(), SAVED_FOLDER);
  const found = [];
  for (const one of await fs.promises.readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!one.isFile() || /^\.|\.part$|\(redacted(?: \d+)?\)\.txt$/.test(one.name)) continue;
    const savedAs = plainPath(path.join(one.parentPath, one.name));
    const sha256 = await locker.withPlain(savedAs, avenue.hashFile);
    found.push({ id: looseId(sha256), title: path.basename(savedAs), course: codes.get(path.basename(one.parentPath)) || '', kind: 'discussion', savedAs, sha256 });
  }
  return found;
}

// ---- Locked files ----

const isLeftUnlocked = (file) => locker.unlockedByHand().includes(file);
const lockedCount = () => library.filter(({ savedAs }) => fs.existsSync(savedAs + SUFFIX)).length;
// What a sync asks before a download may enter the folder.
const lockGuard = () => (locker.isOn() ? {
  incoming: locker.incoming, seal: locker.seal, keepCopy: locker.keepCopy,
  check: async (entry, at) => {
    const { mustLock, text } = await privacy.inspect(entry, at);
    return { mustLock: mustLock && locker.isOn() && !isLeftUnlocked(entry.savedAs), text };
  },
} : null);

// Locks what has to be, and keeps the redacted copies up to date. After a sync, never beside one.
async function lockLibrary(entries, mayUnlock) {
  if (!locker.isOn()) return;
  await avenueLock.run(async () => {
    const wanted = [];
    for (const entry of entries) if (privacy.mustLock(entry.id) || await locker.isLocked(entry.savedAs)) wanted.push(entry);
    let count = 0;
    lockProgress = { done: 0, total: wanted.length };
    try {
      for (const entry of wanted) {
        if (!locker.isOn() || resetting) return;
        try {
          const { mustLock, text } = await privacy.inspect(entry);
          const isLocked = await locker.isLocked(entry.savedAs);
          if (mustLock && !isLeftUnlocked(entry.savedAs)) {
            // One the student has changed or moved is theirs now.
            if (!isLocked && !(await avenue.safeFile(rootFolder(), entry.savedAs, entry.sha256))) continue;
            if (await locker.lock(entry.savedAs, text)) count += 1;
          } else if (mayUnlock && isLocked) await locker.unlock(entry.savedAs);
        } catch (error) { log(`${entry.title} could not be locked: ${error.message}`, 'error'); }
        lockProgress.done += 1;
      }
    } finally {
      lockProgress = null;
      if (count) log(`Locked ${count} ${count === 1 ? 'file' : 'files'} with personal details, or that could not be checked.`, 'success');
      if (count && !locker.isCodeSeen() && Notification.isSupported()) {
        const notice = new Notification({ title: 'Your files are locked', body: 'Save the recovery code. It is in Avenue Sync, under Hidden from AI.' });
        notice.on('click', showSettings);
        notice.show();
      }
    }
  });
}

async function openOriginal(file) {
  const isLocked = await locker.isLocked(file);
  if (isLocked && ARCHIVE.test(file)) throw new Error('A zip file has to be unlocked before it can be opened.');
  const error = await shell.openPath(isLocked ? await locker.show(file) : file);
  if (error) throw new Error(error);
}

async function unlockByHand(file) {
  await locker.leaveUnlocked(file, true);
  try { await locker.unlock(file); } catch (error) { await locker.leaveUnlocked(file, false); throw error; }
}

// Any program can ask for a file to be opened, an assistant too, so a person has to press a button first.
function openLocked(locked) {
  const file = plainPath(path.resolve(locked));
  if (!locked.endsWith(SUFFIX) || asked.has(file)) return asking;
  asked.add(file);
  asking = asking.then(() => askToOpen(file)).finally(() => asked.delete(file));
  return asking;
}
// macOS stops the whole app for a message that has no window behind it: no sync, no answers, no quitting.
async function ask(options) {
  const isOwn = !win;
  showSettings();
  const parent = win;
  const stop = new AbortController();
  const quit = () => stop.abort();
  app.once('before-quit', quit);
  try { return (await dialog.showMessageBox(parent, { ...options, signal: stop.signal })).response; } finally {
    app.off('before-quit', quit);
    if (isOwn && !parent.isDestroyed()) parent.close();
  }
}
async function askToOpen(file) {
  try {
    await started;
    const canShow = !ARCHIVE.test(file);
    const buttons = [...(canShow ? ['Open'] : []), 'Unlock', 'Cancel'];
    app.focus({ steal: true });
    const response = await ask({
      type: 'question', buttons, defaultId: 0, cancelId: buttons.length - 1, message: `${canShow ? 'Open' : 'Unlock'} “${path.basename(file)}”?`,
      detail: `${canShow ? 'Open shows it for reading, and it stays locked. ' : ''}Unlock puts the ordinary file back in its folder, where AI assistants can read it.`,
    });
    if (buttons[response] === 'Open') await openOriginal(file);
    if (buttons[response] === 'Unlock') { await unlockByHand(file); shell.showItemInFolder(file); }
  } catch (error) { await ask({ type: 'error', message: 'The file could not be opened.', detail: error.message }); }
}

// ---- Work ----

function notifyNew(count) {
  if (count > 0 && Notification.isSupported()) new Notification({ title: 'Avenue Sync', body: `${count} new ${count === 1 ? 'file' : 'files'} from Avenue.` }).show();
}

// One pass over Avenue. `only` limits it to chosen items; `pick` decides which courses and where their files go.
async function runPass({ only = null, verifyLegacy = true, pick = (course) => settingsModel.courseSetting(settings, course.orgUnitId) } = {}) {
  if (!only) fullPasses += 1;
  try { return await passOver({ only, pick, verifyLegacy }); } finally { if (!only) fullPasses -= 1; }
}

async function passOver({ only, pick, verifyLegacy }) {
  await requireSession();
  // Without its key a locked file would pass for a missing one, and be downloaded again.
  await locker.ready();
  const root = rootFolder();
  const guard = lockGuard();
  const result = await avenue.runAvenueSync({
    root, locker, guard,
    manifestFile: userFile(MANIFEST_FILE),
    fetchFn: (url) => sessions.fetch('avenue', url),
    openMedia: (url) => pages.openMedia(url),
    overrides: settingsModel.avenueOverrides(settings),
    pick: (course) => pick(course),
    only, verifyLegacy,
    index: await buildIndex(root),
    onCourses: rememberCourses,
    setProgress: (value) => {
      progress = value;
      win?.webContents.send('avenue:progress', value);
    },
    catalog,
    log,
  });
  if (guard && !locker.isOn()) await locker.unlockAll(); // it was turned off during the pass
  log(avenue.summarize(result), result.failed ? 'error' : 'success');
  notifyNew(result.downloaded);
  if (result.downloaded || result.adopted) void checkFiles();
  return result;
}

// Records each attempt; a session that ends part-way gets one sign-in and one rerun.
async function tracked(task) {
  running += 1;
  refreshTray();
  try {
    const result = await avenueLock.run(() => retryOnExpiry(task, async () => {
      log('Avenue: the session ended during the sync, so it is signing in again.');
      await requireSession();
    }));
    const text = avenue.summarize(result);
    health = result.failed ? { ...health, error: text } : { at: Date.now(), text, error: '' };
    return result;
  } catch (error) {
    health = { ...health, error: error.message };
    throw error;
  } finally {
    running = Math.max(0, running - 1);
    if (!running) {
      progress = null;
      win?.webContents.send('avenue:progress', null);
    }
    refreshTray();
  }
}

function createScheduling() {
  scheduler = createScheduler({
    jobs: [{ id: 'avenue', run: () => tracked(() => runPass({ verifyLegacy: false })), timeoutMinutes: SYNC_TIMEOUT_MINUTES, enabled: () => settings.autoSync && !resetting, intervalMinutes: () => settings.interval }],
    onError: (_id, error) => log(`Avenue sync stopped: ${error.message}`, 'error'),
  });
  powerMonitor.on('resume', () => { if (!smokeTest) void sessions.keepAlive(); void scheduler.wake(); });
}

// ---- Local API (for the avenue command and its MCP server) ----

const createAvenuePages = () => createPages({
  // A session that ended gets one sign-in and one more try.
  fetchAvenue: (url, init) => retryOnExpiry(() => sessions.fetch('avenue', url, init), requireSession),
  fetchMedia: (url, init) => fetchWithinTimeout('avenue-media', url, init),
  reader: createPageReader({ openWindow: (allows) => hidden.createPageWindow(PARTITION, allows) }),
  store: ({ course, name, body }) => avenue.saveLoose({
    root: rootFolder(), name, body, locker, guard: lockGuard(),
    entryOf: (sha256, savedAs) => ({ id: looseId(sha256), title: path.basename(savedAs), course, kind: 'discussion', savedAs }), folders: [SAVED_FOLDER, ...cachedCourses().filter((c) => c.orgUnitId === course).map((c) => c.code)],
  }),
  scratch: userFile(SCRATCH_DIR),
  clean: (page) => privacy.page(page),
});

// Avenue sends some pages packed with their pictures in one zip file, which has no links to look for.
const linksIn = (bytes) => (bytes.subarray(0, 2).toString() === 'PK' ? [] : extractor.htmlLinks(bytes.toString('utf8')));
const usable = async (entry) => entry?.status === 'ok' && entry.sha256 && await avenue.safeFile(rootFolder(), entry.savedAs, entry.sha256, locker);
const shared = (id, entry) => privacy.file({ id, title: entry.title, course: entry.courseId, kind: entry.kind, savedAs: entry.savedAs });
const downloadPick = (course) => ({ enabled: true, destination: settingsModel.courseSetting(settings, course.orgUnitId).destination });

function apiHandlers() {
  const fetchAvenue = (url) => sessions.fetch('avenue', url);
  // One course when named, otherwise every course that is switched on. A name missing from the saved list may be a new enrolment.
  const targets = async (name) => {
    if (!name) return enabled(await knownCourses());
    try { return [avenue.resolveCourse(await knownCourses(), name)]; } catch (error) {
      if (!/^No course matches/.test(error.message)) throw error;
      return [avenue.resolveCourse(await liveCourses(), name)];
    }
  };
  const lookup = (target, fresh) => ({ fetchFn: fetchAvenue, course: target, catalog, ensure: requireSession, kinds: settings.kinds, fresh });
  const refused = (error) => { throw error instanceof ApiError ? error : new ApiError(error.message); };
  return {
    status: () => ({
      autoSync: settings.autoSync,
      locking: { on: locker.isOn(), files: locker.isOn() ? lockedCount() : privacy.checked()?.toLock || 0 },
      avenue: { running: running > 0, lastOkAt: health.at ? new Date(health.at).toISOString() : null, error: health.error, session: sessions.status('avenue').state },
    }),
    courses: async () => {
      if (!cachedCourses().length) await liveCourses().catch((error) => { throw new ApiError(error.message, 409); });
      return courseView();
    },
    files: async ({ course, limit }) => {
      const manifest = readManifest();
      const rows = buildFiles(cachedCourses(), manifest, course, limit);
      await new core.ConcurrencyPool(FILES_AT_ONCE).map(rows, async (row) => {
        const { path: file, note } = await shared(row.id, manifest.entries[row.id]).catch((error) => ({ path: '', note: error.message }));
        Object.assign(row, { path: file, note });
      });
      return rows;
    },
    log: () => activity,
    openSettings: () => { showSettings(); return { opened: true }; },
    // Only the window can turn it off again.
    lock: async () => { await locker.turnOn(); void checkFiles(); return { on: true }; },
    setAuto: (on) => { saveSettings({ ...settings, autoSync: on }); return { autoSync: settings.autoSync }; },
    find: async ({ course, words, limit, fresh }) => {
      try {
        const found = [];
        const wanted = await targets(course);
        const gaps = await avenue.askEach(wanted, async (target) => {
          const clean = (record) => {
            const hide = (text) => (text ? privacy.line(text, { course: target.orgUnitId, kind: record.kind }).text : text);
            return { ...record, title: hide(record.title), module: hide(record.module), file: hide(record.file) };
          };
          const result = await avenue.findTopics({ ...lookup(target, fresh), words, clean, manifestFile: userFile(MANIFEST_FILE) });
          found.push(result);
          return result.gaps;
        });
        const topics = found.flatMap((result) => result.topics);
        return {
          scope: course ? 'course' : 'all', course: course ? wanted[0].code : 'all courses', total: found.reduce((sum, result) => sum + result.total, 0),
          matched: topics.length, more: Math.max(0, topics.length - limit), skipped: found.reduce((sum, result) => sum + result.skipped, 0), topics: topics.slice(0, limit), gaps,
        };
      } catch (error) { return refused(error); }
    },
    get: async ({ ids }) => {
      if (fullPasses > 0) throw new ApiError('A full sync is running, so a download cannot start right now. Try again in a few minutes.', 409);
      const result = await tracked(() => runPass({ only: new Set(ids), pick: downloadPick })).catch((error) => { throw new ApiError(error.message); });
      const { entries = {} } = readManifest() || {};
      const onDisk = new Set(result.saved);
      const files = [];
      for (const id of ids) if (entries[id]?.status === 'ok' && onDisk.has(entries[id].savedAs)) files.push({ id, ...(await shared(id, entries[id]).catch((error) => { throw new ApiError(error.message); })) });
      return {
        downloaded: result.downloaded, adopted: result.adopted, alreadyHad: result.have, failed: result.failed, missing: result.missing, unknown: result.unknown,
        saved: files.map((file) => file.path).filter(Boolean), notes: files.filter((file) => file.note).map((file) => ({ id: file.id, path: file.path, note: file.note })),
      };
    },
    // The text of one item, downloading it first if it is not on disk yet, in pieces an assistant can page through.
    read: async ({ id, offset, maxChars }) => {
      try {
        let entry = readManifest()?.entries?.[id];
        if (!(await usable(entry))) {
          if (fullPasses > 0) throw new ApiError('A full sync is running, so this item cannot be fetched right now. Try again in a few minutes, or read something already downloaded.', 409);
          const result = await tracked(() => runPass({ only: new Set([id]), pick: downloadPick }));
          if (result.missing.includes(id)) throw new ApiError(`No item ${id}. Ids come from find.`, 404);
          entry = readManifest()?.entries?.[id];
          if (result.unknown.includes(id)) throw new ApiError(`Avenue had an error for this course, so ${id} could not be looked up. Try again in a few minutes.`, 502);
          if (!(await usable(entry))) throw new ApiError(`${id} could not be downloaded. See avenue log.`, 502);
        }
        const { text, path: file, hidden, note, isAllowed } = await shared(id, entry);
        if (text === null) throw new ApiError(`${entry.title} cannot be read as text. ${file ? 'Use get for a copy of the file.' : note}`, 415);
        const links = offset === 0 && extractor.isHtml(entry.savedAs) ? linksIn(await locker.withPlain(entry.savedAs, (at) => fs.promises.readFile(at))) : [];
        const result = { id, kind: entry.kind, title: entry.title, path: file, note, hidden, ...extractor.slice(text, offset, maxChars), links };
        return isAllowed ? privacy.allowed(result) : result;
      } catch (error) { return refused(error); }
    },
    // Searches the text of what is already downloaded, within a time budget so one call cannot run for minutes.
    grep: async ({ course, words, limit }) => {
      try {
        const only = course ? (await targets(course))[0] : null;
        const codeOf = new Map(cachedCourses().map((c) => [c.orgUnitId, c.code]));
        const seen = new Set();
        const matches = wordMatcher(words);
        const deadline = Date.now() + GREP_BUDGET_MS;
        const hits = [];
        let searched = 0;
        let skipped = 0;
        let unverified = 0;
        for (const [id, entry] of Object.entries(readManifest()?.entries || {})) {
          if (hits.length >= limit) break;
          if (entry.status !== 'ok' || !entry.savedAs || !extractor.canRead(entry.savedAs) || (only && entry.courseId !== only.orgUnitId)) continue;
          if (seen.has(entry.savedAs)) continue; // an adopted twin points at the same file
          if (!entry.sha256) { unverified++; continue; }
          seen.add(entry.savedAs);
          if (Date.now() > deadline) { skipped += 1; continue; }
          let text;
          try {
            if (!(await usable(entry))) { skipped += 1; continue; }
            ({ text } = await texts.textOf(entry.savedAs));
            // Hits come from the redacted text only. A file with no hit in the original cannot gain one, unless a label is searched for.
            if (extractor.findLines(text, matches, words, 1).length || words.some((word) => /[[\]]/.test(word))) text = privacy.document(id, { title: entry.title, course: entry.courseId, kind: entry.kind, savedAs: entry.savedAs }, text).text;
            else text = '';
          } catch { skipped += 1; continue; }
          searched += 1;
          for (const hit of extractor.findLines(text, matches, words, GREP_SNIPPETS_PER_FILE)) {
            if (hits.length < limit) hits.push({ id, course: codeOf.get(entry.courseId) || entry.courseId, kind: entry.kind, title: entry.title, at: hit.at, snippet: hit.snippet });
          }
        }
        return { searched, skipped, unverified, hits };
      } catch (error) { return refused(error); }
    },
    // Asked for by an assistant, not pressed by the person, so it keeps the limits of an automatic sign-in: a page that
    // tricks an assistant into calling this over and over cannot flood the phone or lock the account.
    signIn: async () => {
      try {
        const settled = sessions.signInForPeer('avenue');
        let stop = () => {};
        const waiting = new Promise((resolve) => { stop = sessions.onChange((_site, status) => { if (status.state === 'waiting-mfa') resolve(); }); });
        await Promise.race([settled, waiting]).finally(() => stop());
        const { state, detail, mfaNumber } = sessions.status('avenue');
        if (state === 'signed-in' && health.error) health = { ...health, error: '' };
        refreshTray();
        return { state, detail, mfaNumber };
      } catch (error) { return refused(error); }
    },
    page: async (request) => { try { return await pages.page(request); } catch (error) { return refused(error); } },
    save: async ({ url }) => {
      try {
        const result = await pages.save({ url });
        log(`Saved ${path.basename(result.path)}.`, 'success');
        const { path: file, note } = await privacy.file({ id: looseId(result.sha256), title: path.basename(result.path), course: courseOf(url), kind: locker.isOn() ? 'discussion' : privacy.kindOfPage(url), savedAs: result.path });
        return { path: file, alreadyHad: result.alreadyHad, complete: result.complete, note };
      } catch (error) { return refused(error); }
    },
    grades: async ({ course }) => {
      try {
        const courses = [];
        const gaps = await avenue.askEach(await targets(course), async (target) => {
          await requireSession();
          const { rows, final, closed } = await avenue.courseGrades({ fetchFn: fetchAvenue, course: target });
          courses.push({ course: target.code, final, closed, items: rows.map((row) => ({ ...row, comment: extractor.htmlToText(row.comment), description: extractor.htmlToText(row.description) })) });
        });
        return { courses, gaps };
      } catch (error) { return refused(error); }
    },
    calendar: async ({ course, days, since }) => {
      try {
        const from = since ? Date.parse(since) : Date.now();
        const to = Date.now() + days * 24 * 60 * 60 * 1000;
        const items = [];
        const closed = [];
        const gaps = await avenue.askEach(await targets(course), async (target) => {
          await requireSession();
          const events = await avenue.courseEvents({ fetchFn: fetchAvenue, course: target });
          if (!events) closed.push(target.code);
          for (const event of events || []) {
            if (Date.parse(event.endsAt || event.startsAt) < from || Date.parse(event.startsAt) > to) continue;
            items.push({ course: target.code, ...event, description: extractor.htmlToText(event.description) });
          }
        });
        return { items: items.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)), closed, gaps };
      } catch (error) { return refused(error); }
    },
    due: async ({ course, days, fresh }) => {
      try {
        const now = Date.now();
        const horizon = now + days * 24 * 60 * 60 * 1000;
        const items = [];
        const gaps = await avenue.askEach(await targets(course), async (target) => {
          const answer = await avenue.courseDeadlines(lookup(target, fresh));
          for (const deadline of answer.deadlines) {
            const at = Date.parse(deadline.dueAt);
            if (at >= now && at <= horizon) items.push({ course: target.code, title: deadline.title, dueAt: deadline.dueAt, url: deadline.url || '' });
          }
          return answer.gaps;
        });
        return { days, items: uniqueDeadlines(items).sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt)), gaps };
      } catch (error) { return refused(error); }
    },
    news: async ({ course, since, limit, fresh }) => {
      try {
        const from = since ? Date.parse(since) : 0;
        const items = [];
        const gaps = await avenue.askEach(await targets(course), async (target) => {
          const entry = await avenue.courseCatalog(lookup(target, fresh));
          for (const record of entry.records) if (record.kind === 'announcement' && (Date.parse(record.revision) || 0) >= from) items.push({ id: record.id, course: target.code, title: record.title, date: record.revision });
          return entry.gaps;
        });
        items.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
        return { matched: items.length, more: Math.max(0, items.length - limit), items: items.slice(0, limit), gaps };
      } catch (error) { return refused(error); }
    },
    sync: async ({ courses }) => {
      if (running > 0 || scheduler.isRunning('avenue')) throw new ApiError('A sync is already running.', 409);
      let wanted = null;
      if (courses.length) {
        const list = await liveCourses().catch((error) => { throw new ApiError(error.message, 409); });
        try { wanted = new Set(courses.map((name) => avenue.resolveCourse(list, name).orgUnitId)); } catch (error) { throw new ApiError(error.message); }
      }
      const pick = wanted ? (course) => (wanted.has(course.orgUnitId) ? downloadPick(course) : null) : undefined;
      void tracked(() => runPass({ pick })).catch((error) => log(`Avenue sync stopped: ${error.message}`, 'error'));
      return { started: ['avenue'], courses: wanted ? courses : [] };
    },
  };
}

async function startApi() {
  const token = createToken(app.getPath('userData'));
  const handlers = Object.fromEntries(Object.entries(apiHandlers()).map(([name, fn]) => [name, async (...args) => {
    if (resetting) throw new ApiError('Signing out. Try again later.', 409);
    requests++;
    try {
      if (!OPEN_ANSWERS.has(name)) await privacy.ready().catch((error) => { throw new ApiError(error.message, 503); });
      return privacy.answer(await fn(...args));
    } catch (error) {
      // A refusal can quote a title or a file name.
      throw error instanceof ApiError ? new ApiError(privacy.answer(error.message), error.code) : error;
    } finally { requests--; }
  }]));
  const api = createApi({ token, handlers });
  const port = await api.listen();
  fs.writeFileSync(userFile('api-port'), String(port), { mode: 0o600 });
  app.on('before-quit', () => { void api.close(); fs.rmSync(userFile('api-port'), { force: true }); });
}

// ---- Tray ----

function trayImage() {
  const name = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray-win.png';
  const image = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'tray', name));
  if (process.platform === 'darwin') image.setTemplateImage(true);
  return image;
}

function statusLine() {
  if (running > 0) return 'Avenue: syncing…';
  if (health.error) return `Avenue: ${health.error.slice(0, STATUS_TEXT_LIMIT)}`;
  const time = health.at ? ` (${new Date(health.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})` : '';
  return `Avenue: ${health.text.slice(0, STATUS_TEXT_LIMIT)}${time}`;
}

function manualSync() {
  if (resetting || running || scheduler.isRunning('avenue')) throw new Error('A sync is already in progress.');
  void tracked(() => runPass()).catch((error) => log('Avenue sync stopped: ' + error.message, 'error'));
  return true;
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: statusLine(), enabled: false },
    { type: 'separator' },
    { label: 'Sync now', enabled: !resetting && !running, click: () => { if (!resetting && !running) manualSync(); } },
    { label: 'Automatic sync', type: 'checkbox', checked: settings.autoSync, enabled: !resetting, click: (item) => { if (resetting) return; try { saveSettings({ ...settings, autoSync: item.checked }); } catch (error) { log(error.message, 'error'); } } },
    { label: 'Open folder', click: () => shell.openPath(rootFolder()) },
    { label: 'Settings…', click: showSettings },
    { type: 'separator' },
    { label: 'Quit Avenue Sync', click: () => app.quit() },
  ]));
}

function createTray() {
  const image = trayImage();
  tray = new Tray(image);
  if (image.isEmpty()) tray.setTitle('AS');
  tray.setToolTip('Avenue Sync');
  tray.on('click', () => { if (process.platform === 'win32') showSettings(); });
  refreshTray();
}

// ---- Window ----

function showSettings() {
  if (win && !win.isDestroyed()) { win.show(); win.focus(); return; }
  win = new BrowserWindow({
    width: 1080, height: 784, minWidth: 500, minHeight: 520, backgroundColor: '#f9f8f5', title: 'Avenue Sync', show: !smokeTest,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu?.();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.on('closed', () => { win = null; });
  void win.loadFile(settingsPage);
}

// Every handler answers { ok, value } or { ok: false, error }, so a refusal reaches the page as a message.
const handle = (channel, fn) => ipcMain.handle(channel, async (event, value) => {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== pathToFileURL(settingsPage).href) return { ok: false, error: 'Unknown window.' };
  if (resetting) return { ok: false, error: 'Signing out…' };
  requests++;
  try { return { ok: true, value: await fn(value) }; }
  catch (error) { return { ok: false, error: error.message }; }
  finally { requests--; }
});

// A new MacID must not inherit the previous account's session or searchable material.
// Wait for other readers and writers. Never remove the user's downloaded files.
async function signOut() {
  if (requests > 1 || running || scheduler.isRunning('avenue') ||
      ['signing-in', 'waiting-mfa'].includes(sessions.status('avenue').state)) {
    throw new Error('Wait for active requests to finish before signing out.');
  }
  resetting = true;
  refreshTray();
  try {
    await sessions.stop();
    const partition = hidden.partitionSession(PARTITION);
    await partition.clearStorageData();
    await partition.clearCache();
    await store.forgetPassword('mcmaster');
    await Promise.all([store.saveSignInBlocks({}), store.saveSignInPending({}), store.saveSignInBackoff({})]);
    await privacy.forget();
    hasCheckedFiles = false;
    library = [];
    for (const file of [COURSES_FILE, MANIFEST_FILE, CATALOG_FILE, TEXT_CACHE_DIR, CACHE_KEY]) {
      await fs.promises.rm(userFile(file), { recursive: true, force: true });
    }
    cacheKey = null;
    catalog = createCatalog(userFile(CATALOG_FILE));
    texts = createTexts();
    pages.forget();
    activity = [];
    health = { at: null, text: 'Not synced yet', error: '' };
    settings = settingsModel.defaults({ documents: app.getPath('documents') });
    saveSettings(settings);
  } finally {
    await createSessions();
    resetting = false;
    refreshTray();
    sessions.start();
  }
}

// The assistants' config files can be large, and the window asks every few seconds, so the answer is kept briefly.
let connectionsCache = { at: 0, value: null };
async function currentConnections({ force = false } = {}) {
  if (!force && connectionsCache.value && Date.now() - connectionsCache.at < CONNECTIONS_TTL_MS) return connectionsCache.value;
  connectionsCache = { at: Date.now(), value: await connectAi.connections(connectionPaths()) };
  return connectionsCache.value;
}

const connectionPaths = () => ({ appExecutable: process.execPath, cliFile: syncCliCopy(app.getPath('userData')) });

function registerIpc() {
  handle('avenue:initial', async () => ({
    settings, activity, courses: courseView(), hasPassword: await store.hasPassword('mcmaster'), kinds: settingsModel.KINDS,
    status: sessions.status('avenue'), running: running > 0, health, progress, version: app.getVersion(),
    commandLine: commandLineStatus({ userData: app.getPath('userData'), appExecutable: process.execPath }), platform: process.platform,
    connections: await currentConnections(),
  }));
  handle('avenue:sign-out', signOut);
  handle('avenue:save', (patch) => saveSettings({ ...settings, ...patch }));
  handle('avenue:password', async (password) => {
    await store.savePassword('mcmaster', password);
    await sessions.unblock('mcmaster');
    return true;
  });
  handle('avenue:sign-in', async () => sessions.signInNow('avenue'));
  // The sign-in page itself, for typing a one-time code or approving by hand.
  handle('avenue:show-window', () => { sessions.showSignInWindow('avenue'); return true; });
  handle('avenue:sync-now', manualSync);
  handle('avenue:refresh-courses', async () => { await liveCourses(); return courseView(); });
  handle('avenue:pick', async ({ start }) => {
    const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: start || rootFolder() });
    return picked.canceled ? null : picked.filePaths[0];
  });
  handle('avenue:relative', ({ root, folder }) => settingsModel.confineDestination(folder, root));
  handle('avenue:open-folder', async () => {
    await fs.promises.mkdir(rootFolder(), { recursive: true });
    const error = await shell.openPath(rootFolder());
    if (error) throw new Error(error);
  });
  handle('avenue:hidden', async () => {
    const codes = new Map(cachedCourses().map((course) => [course.orgUnitId, course.code]));
    const { documents, unchecked, ...rest } = await privacy.summary();
    const named = (rows) => rows.map(({ savedAs, ...row }) => ({ ...row, course: codes.get(row.course) || '', isFile: Boolean(savedAs), isLocked: Boolean(savedAs) && fs.existsSync(savedAs + SUFFIX) })).sort((a, b) => a.course.localeCompare(b.course) || a.title.localeCompare(b.title));
    const locking = { isOn: locker.isOn(), files: lockedCount(), progress: lockProgress, isCodeSeen: locker.isCodeSeen(), unlocked: locker.unlockedByHand().map((file) => ({ file, name: path.basename(file) })) };
    return { ...rest, documents: named(documents), unchecked: named(unchecked), locking };
  });
  handle('avenue:reveal', (labels) => { win.setContentProtection(true); return privacy.reveal([].concat(labels).map(String)); }); // kept out of screenshots
  handle('avenue:redact-files', async ({ folders }) => {
    const picked = await dialog.showOpenDialog(win, { properties: [folders === true ? 'openDirectory' : 'openFile', 'multiSelections'], buttonLabel: 'Hide personal details' });
    if (picked.canceled) return null;
    const { output, copied, refused, hidden } = await privacy.redactOthers(picked.filePaths);
    if (copied) { lastRedacted = output; shell.showItemInFolder(output); }
    return { copied, refused: refused.length, hidden: Object.values(hidden).reduce((sum, count) => sum + count, 0) };
  });
  handle('avenue:redacted-values', () => { win.setContentProtection(true); return lastRedacted ? whatWasHidden(lastRedacted) : []; });
  handle('avenue:set-personal', async ({ value, on }) => { await privacy.setPersonal(String(value), on === true); pages.forget(); void checkFiles({ mayUnlock: true }); });
  handle('avenue:set-allowed', async ({ id, on }) => {
    await privacy.setAllowed(String(id), on === true);
    const file = await privacy.originalOf(String(id));
    if (on === true && file && await locker.isLocked(file)) await locker.unlock(file);
    else if (locker.isOn()) void checkFiles();
  });
  handle('avenue:lock-files', async (on) => {
    if (on === true) { await locker.turnOn(); void checkFiles(); return null; }
    const result = await locker.unlockAll();
    for (const problem of result.failed) log(`A file could not be unlocked. ${problem}`, 'error');
    log(`Unlocked ${result.done} ${result.done === 1 ? 'file' : 'files'}.`, 'success');
    return { done: result.done, failed: result.failed.length };
  });
  handle('avenue:unlock-file', async (id) => {
    const file = await privacy.originalOf(String(id));
    if (!file || !await locker.isLocked(file)) throw new Error('That file is not locked.');
    await unlockByHand(file);
  });
  handle('avenue:lock-again', async (file) => { await locker.leaveUnlocked(String(file), false); void checkFiles(); });
  handle('avenue:recovery-codes', () => { win.setContentProtection(true); return locker.codes(); });
  handle('avenue:enter-code', (code) => locker.addCode(String(code)));
  handle('avenue:open-original', async (id) => {
    const file = await privacy.originalOf(String(id));
    if (!file || !await avenue.safeFile(rootFolder(), file, undefined, locker)) throw new Error('That file is no longer in the download folder.');
    await openOriginal(file);
  });
  handle('avenue:connect', async (assistant) => {
    if (isTemporaryLocation(process.execPath)) throw new Error('Move Avenue Sync to your Applications folder and open it from there first.');
    const paths = connectionPaths();
    const result = await connectAi.connect(assistant, paths);
    return { result, connections: await currentConnections({ force: true }) };
  });
  handle('avenue:install-cli', () => installCommandLine({ userData: app.getPath('userData'), appExecutable: process.execPath }));
}

app.whenReady().then(async () => {
  // Before the first await, while macOS still knows how the app was launched.
  if (process.platform === 'darwin') startedHidden ||= app.getLoginItemSettings().wasOpenedAtLogin;
  store = new SettingsStore(app.getPath('userData'), safeStorage);
  catalog = createCatalog(userFile(CATALOG_FILE));
  // Kept when an account is forgotten: without the key, nothing could open the files that are locked.
  locker = createLocker({ vault: createVault(), root: rootFolder, scratch: userFile(SCRATCH_DIR) });
  await locker.ready().catch((error) => log(`Locked files cannot be opened: ${error.message}`, 'error'));
  texts = createTexts();
  pages = createAvenuePages();
  // SCRATCH_DIR holds readable copies, and is left by a crash.
  for (const name of [SCRATCH_DIR, ...OLD_DIRS]) await fs.promises.rm(userFile(name), { recursive: true, force: true });
  try { settings = loadSettings(); } catch (error) {
    dialog.showErrorBox('Avenue Sync', error.message);
    app.exit(1);
    return;
  }
  privacy = createGuard();
  const previous = Date.parse(readManifest()?.lastSyncedAt);
  if (Number.isFinite(previous)) health = { at: previous, text: 'Last sync', error: '' };
  await createSessions();
  registerIpc();
  createScheduling();
  createTray();
  await startApi();
  const cliFile = syncCliCopy(app.getPath('userData'));
  if (app.isPackaged && !smokeTest) app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  if (smokeTest) {
    const timeout = setTimeout(() => app.exit(1), 30000);
    showSettings();
    win.webContents.once('did-finish-load', async () => {
      try {
        if (!await win.webContents.executeJavaScript('window.ready')) throw new Error('Settings failed to load.');
        // Documents from scripts/check-package.cjs, read by the threads of the app as it is packaged.
        for (const file of (process.env.AVENUE_SYNC_SMOKE_FILES || '').split(path.delimiter).filter(Boolean)) if (!/Midterm handout/.test((await extractor.extract(file)).text)) throw new Error(`Could not read ${path.basename(file)}.`);
        // Exercise the copied stdio server through the same executable registered with assistants.
        const check = require('node:child_process').execFile(process.execPath, [cliFile, 'mcp'], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', AVENUE_SYNC_DATA: app.getPath('userData'), AVENUE_SYNC_NO_LAUNCH: '1' },
          windowsHide: true, timeout: 15000,
        }, (error, stdout) => {
          clearTimeout(timeout);
          const lines = stdout.trim().split('\n');
          const ok = !error && lines.length === 3 && stdout.includes('protocolVersion') &&
            stdout.includes('avenue_read') && stdout.includes('Automatic sync: off') && !stdout.includes('"isError":true');
          if (!ok) console.error('MCP smoke test failed.', error?.message || 'Unexpected response.');
          app.exit(ok ? 0 : 1);
        });
        const rpc = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
        check.stdin.end(rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } })
          + rpc(undefined, 'notifications/initialized') + rpc(2, 'tools/list') + rpc(3, 'tools/call', { name: 'avenue_status' }));
      } catch (error) {
        console.error(error.message);
        app.exit(1);
      }
    });
    return;
  }
  sessions.start();
  void scheduler.start();
  markStarted();
  const file = process.argv.find((arg) => arg.endsWith(SUFFIX));
  if (file) void openLocked(file); else if (!startedHidden) showSettings();
});

// A tray app stays alive with no window.
app.on('window-all-closed', () => {});
app.on('before-quit', () => { scheduler?.stop(); sessions?.stop(); });
// A copy that another program holds on Windows goes at the next start.
app.on('will-quit', () => { try { fs.rmSync(userFile(SCRATCH_DIR), { recursive: true, force: true }); } catch { /* still open */ } });
