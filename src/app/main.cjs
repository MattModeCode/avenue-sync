'use strict';

// Avenue Sync: a tray app that keeps you signed in to McMaster's Avenue to Learn, downloads course files on
// request or automatically, and serves a local API for the `avenue` command (and its MCP server).

const { app, BrowserWindow, ipcMain, Menu, Notification, Tray, shell, nativeImage, net, session, safeStorage, powerMonitor, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { SettingsStore } = require('../storage.cjs');
const { createNetFetch } = require('../net-fetch.cjs');
const { createSessionManager, retryOnExpiry, signInProblem } = require('../session/session-manager.cjs');
const { createHiddenBrowser } = require('../hidden-browser.cjs');
const { createScheduler } = require('../sync/scheduler.cjs');
const { createLock } = require('../sync/lock.cjs');
const avenue = require('../sync/avenue/sync.cjs');
const { createToken } = require('../token.cjs');
const settingsModel = require('./settings.cjs');
const { createApi, ApiError } = require('./api.cjs');
const { buildFiles, buildCourses } = require('./report.cjs');
const { buildIndex } = require('./dedupe.cjs');
const { installCommandLine, commandLineStatus, syncCliCopy } = require('./command-line.cjs');

const SETTINGS_FILE = 'settings.json';
const COURSES_FILE = 'courses.json';
const MANIFEST_FILE = 'avenue-manifest.json';
const FETCH_TIMEOUT_MS = 2 * 60 * 1000;
const SYNC_TIMEOUT_MINUTES = 6 * 60;
const LOG_LIMIT = 100;
const STATUS_TEXT_LIMIT = 80;

const smokeTest = process.argv.includes('--smoke-test');
app.setName('Avenue Sync');
if (smokeTest) app.setPath('userData', path.join(os.tmpdir(), `avenue-sync-smoke-${process.pid}`));
if (!smokeTest && !app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => showSettings());
app.on('activate', () => showSettings());

let tray;
let win;
let store;
let settings;
let sessions;
let scheduler;
let activity = [];
let health = { at: null, text: 'Not synced yet', error: '' };
let running = 0;
const avenueLock = createLock();
const hidden = createHiddenBrowser({ BrowserWindow, session, log });
const netFetch = createNetFetch(net);
const userFile = (name) => path.join(app.getPath('userData'), name);
const rootFolder = () => settingsModel.expandHome(settings.root);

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
    isEnabled: () => true,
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
}

async function requireSession() {
  if (await sessions.ensure('avenue', { automatic: true })) return;
  throw signInProblem('avenue', sessions.status('avenue'));
}

// ---- Work ----

function notifyNew(count) {
  if (count > 0 && Notification.isSupported()) new Notification({ title: 'Avenue Sync', body: `${count} new ${count === 1 ? 'file' : 'files'} from Avenue.` }).show();
}

// One pass over Avenue. `only` limits it to chosen items; `pick` decides which courses and where their files go.
async function runPass({ only = null, pick = (course) => settingsModel.courseSetting(settings, course.orgUnitId) } = {}) {
  await requireSession();
  const root = rootFolder();
  const result = await avenue.runAvenueSync({
    root,
    manifestFile: userFile(MANIFEST_FILE),
    fetchFn: (url) => sessions.fetch('avenue', url),
    overrides: settingsModel.avenueOverrides(settings),
    pick: (course) => pick(course),
    only,
    index: await buildIndex(root),
    onCourses: rememberCourses,
    log,
  });
  log(avenue.summarize(result), result.failed ? 'error' : 'success');
  notifyNew(result.downloaded);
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
    health = { at: Date.now(), text: avenue.summarize(result), error: '' };
    return result;
  } catch (error) {
    health = { ...health, error: error.message };
    throw error;
  } finally {
    running = Math.max(0, running - 1);
    refreshTray();
  }
}

function createScheduling() {
  scheduler = createScheduler({
    jobs: [{ id: 'avenue', run: () => tracked(() => runPass()), timeoutMinutes: SYNC_TIMEOUT_MINUTES, enabled: () => settings.autoSync, intervalMinutes: () => settings.interval }],
    onError: (_id, error) => log(`Avenue sync stopped: ${error.message}`, 'error'),
  });
  powerMonitor.on('resume', () => { if (!smokeTest) void sessions.keepAlive(); void scheduler.wake(); });
}

// ---- Local API (for the avenue command and its MCP server) ----

function apiHandlers() {
  const fetchAvenue = (url) => sessions.fetch('avenue', url);
  const resolve = async (name) => avenue.resolveCourse(await liveCourses(), name);
  return {
    status: () => ({
      root: rootFolder(), autoSync: settings.autoSync,
      avenue: { running: running > 0, lastOkAt: health.at ? new Date(health.at).toISOString() : null, error: health.error, session: sessions.status('avenue').state },
    }),
    courses: async () => {
      if (!cachedCourses().length) await liveCourses().catch((error) => { throw new ApiError(error.message, 409); });
      return courseView();
    },
    files: ({ course, limit }) => buildFiles(cachedCourses(), readManifest(), course, limit),
    log: () => activity,
    openSettings: () => { showSettings(); return { opened: true }; },
    setAuto: (on) => { saveSettings({ ...settings, autoSync: on }); return { autoSync: settings.autoSync }; },
    find: async ({ course, words }) => {
      try {
        const target = await resolve(course);
        return await avenue.findTopics({ fetchFn: fetchAvenue, course: target, words, manifestFile: userFile(MANIFEST_FILE), kinds: settings.kinds });
      } catch (error) { throw error instanceof ApiError ? error : new ApiError(error.message); }
    },
    get: async ({ ids }) => {
      const result = await tracked(() => runPass({ only: new Set(ids), pick: (course) => ({ enabled: true, destination: settingsModel.courseSetting(settings, course.orgUnitId).destination }) })).catch((error) => { throw new ApiError(error.message); });
      return { downloaded: result.downloaded, adopted: result.adopted, alreadyHad: result.have, failed: result.failed, missing: result.missing, saved: result.saved };
    },
    sync: async ({ courses }) => {
      if (running > 0 || scheduler.isRunning('avenue')) throw new ApiError('A sync is already running.', 409);
      let wanted = null;
      if (courses.length) {
        const list = await liveCourses().catch((error) => { throw new ApiError(error.message, 409); });
        try { wanted = new Set(courses.map((name) => avenue.resolveCourse(list, name).orgUnitId)); } catch (error) { throw new ApiError(error.message); }
      }
      const pick = wanted
        ? (course) => (wanted.has(course.orgUnitId) ? { enabled: true, destination: settingsModel.courseSetting(settings, course.orgUnitId).destination } : null)
        : undefined;
      void tracked(() => runPass({ pick })).catch((error) => log(`Avenue sync stopped: ${error.message}`, 'error'));
      return { started: ['avenue'], courses: wanted ? courses : [] };
    },
  };
}

async function startApi() {
  const token = createToken(app.getPath('userData'));
  const api = createApi({ token, handlers: apiHandlers() });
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

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: statusLine(), enabled: false },
    { type: 'separator' },
    { label: 'Sync now', click: () => { void scheduler.runNow('avenue'); } },
    { label: 'Automatic sync', type: 'checkbox', checked: settings.autoSync, click: (item) => { try { saveSettings({ ...settings, autoSync: item.checked }); } catch (error) { log(error.message, 'error'); } } },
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
    width: 760, height: 820, minWidth: 560, title: 'Avenue Sync', show: true,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu?.();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.on('closed', () => { win = null; });
  void win.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
}

// Every handler answers { ok, value } or { ok: false, error }, so a refusal reaches the page as a message.
const handle = (channel, fn) => ipcMain.handle(channel, async (_event, value) => {
  try { return { ok: true, value: await fn(value) }; } catch (error) { return { ok: false, error: error.message }; }
});

function registerIpc() {
  handle('avenue:initial', async () => ({
    settings, activity, courses: courseView(), hasPassword: await store.hasPassword('mcmaster'), kinds: settingsModel.KINDS,
    status: sessions.status('avenue'), running: running > 0, health, version: app.getVersion(),
    commandLine: commandLineStatus({ userData: app.getPath('userData'), appExecutable: process.execPath }), platform: process.platform,
  }));
  handle('avenue:save', (next) => saveSettings(next));
  handle('avenue:password', async (password) => {
    await store.savePassword('mcmaster', password);
    await sessions.unblock('mcmaster');
    return true;
  });
  handle('avenue:sign-in', async () => sessions.signInNow('avenue'));
  // The sign-in page itself, for typing a one-time code or approving by hand.
  handle('avenue:show-window', () => { sessions.showSignInWindow('avenue'); return true; });
  handle('avenue:sync-now', () => { void scheduler.runNow('avenue'); return true; });
  handle('avenue:refresh-courses', async () => { await liveCourses(); return courseView(); });
  handle('avenue:pick', async ({ start }) => {
    const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: start || rootFolder() });
    return picked.canceled ? null : picked.filePaths[0];
  });
  handle('avenue:relative', ({ root, folder }) => settingsModel.confineDestination(folder, root));
  handle('avenue:open-folder', () => shell.openPath(rootFolder()));
  handle('avenue:install-cli', () => installCommandLine({ userData: app.getPath('userData'), appExecutable: process.execPath }));
}

app.whenReady().then(async () => {
  store = new SettingsStore(app.getPath('userData'), safeStorage);
  try { settings = loadSettings(); } catch (error) {
    dialog.showErrorBox('Avenue Sync', error.message);
    app.exit(1);
    return;
  }
  await createSessions();
  registerIpc();
  createScheduling();
  createTray();
  await startApi();
  syncCliCopy(app.getPath('userData'));
  app.setLoginItemSettings({ openAtLogin: app.isPackaged && !smokeTest });
  if (smokeTest) { log('Smoke test passed.'); setTimeout(() => app.exit(0), 500); return; }
  sessions.start();
  void scheduler.start();
  if (!settings.macId || !(await store.hasPassword('mcmaster'))) showSettings();
});

// A tray app stays alive with no window.
app.on('window-all-closed', () => {});
app.on('before-quit', () => { scheduler?.stop(); sessions?.stop(); });
