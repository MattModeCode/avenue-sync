'use strict';

const $ = (id) => document.getElementById(id);
const KIND_LABELS = {
  file: 'Files', link: 'Links', html: 'Pages', 'assignment-attachment': 'Assignment files', 'assignment-submission': 'Your submissions',
  'assignment-feedback': 'Feedback', announcement: 'Announcements', 'announcement-attachment': 'Announcement files', discussion: 'Discussions',
};
const SAVE_DELAY_MS = 400;
const TOAST_MS = 2600;
const SIGN_IN_TEXT = {
  'signed-in': ['ok', 'Signed in'], 'signing-in': ['warn', 'Signing in…'], 'waiting-mfa': ['warn', 'Approve on your phone'],
  blocked: ['bad', 'Needs you'], 'signed-out': ['bad', 'Signed out'], unknown: ['warn', 'Checking…'],
};

let state = { settings: null, courses: [], kinds: [] };
let saveTimer = null;
let toastTimer = null;

function toast(text, isError = false) {
  const el = $('message');
  el.textContent = text;
  el.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, TOAST_MS);
}

async function attempt(work, done) {
  try { const value = await work(); if (done) toast(done); return value; } catch (error) { toast(error.message, true); return undefined; }
}

function showSignIn(status) {
  const [tone, label] = SIGN_IN_TEXT[status.state] || SIGN_IN_TEXT.unknown;
  $('signinState').dataset.tone = tone;
  $('signinText').textContent = status.mfaNumber ? `Enter ${status.mfaNumber} in Authenticator` : label;
  $('signinState').title = status.detail || '';
}

function readForm() {
  const kinds = Object.fromEntries([...document.querySelectorAll('#kinds input')].map((box) => [box.dataset.kind, box.checked]));
  return {
    ...state.settings,
    macId: $('macId').value.trim(), layout: $('layout').value, kinds,
    interval: Number($('interval').value), autoSync: $('autoSync').checked,
  };
}

async function commit(message = 'Saved') {
  clearTimeout(saveTimer);
  const saved = await attempt(() => window.avenue.save(readForm()), message);
  if (saved) { state.settings = saved; render(); }
}

const queueSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => commit(), SAVE_DELAY_MS); };

function courseRow(course) {
  const li = document.createElement('li');
  li.className = 'course';
  li.dataset.off = String(!course.enabled);
  const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: course.enabled, id: `course-${course.id}` });
  box.setAttribute('aria-label', `Include ${course.code}`);
  box.addEventListener('change', () => setCourse(course.id, { enabled: box.checked }));
  const name = document.createElement('label');
  name.className = 'name';
  name.htmlFor = box.id;
  name.textContent = `${course.code}  ${course.name}`.trim();
  const size = course.bytes ? ` · ${(course.bytes / 1048576).toFixed(1)} MB` : '';
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = `${course.files} ${course.files === 1 ? 'file' : 'files'}${size} · ${course.folder}`;
  li.append(box, name, meta);
  return li;
}

async function setCourse(id, patch) {
  const current = state.settings.courses[id] || { enabled: true, destination: '' };
  state.settings = { ...state.settings, courses: { ...state.settings.courses, [id]: { ...current, ...patch } } };
  await commit();
}

function render() {
  const { settings } = state;
  $('macId').value = settings.macId;
  $('layout').value = settings.layout;
  $('interval').value = settings.interval;
  $('autoSync').checked = settings.autoSync;
  $('intervalField').hidden = !settings.autoSync;
  $('root').value = settings.root;
  const kinds = $('kinds');
  if (!kinds.children.length) {
    for (const kind of state.kinds) {
      const label = document.createElement('label');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
      box.dataset.kind = kind;
      box.addEventListener('change', queueSave);
      label.append(box, document.createTextNode(KIND_LABELS[kind] || kind));
      kinds.append(label);
    }
  }
  for (const box of kinds.querySelectorAll('input')) box.checked = settings.kinds[box.dataset.kind] === true;
  const list = $('courses');
  list.replaceChildren(...state.courses.map((course) => courseRow({ ...course, ...(settings.courses[course.id] ? { enabled: settings.courses[course.id].enabled } : {}) })));
  $('coursesEmpty').hidden = state.courses.length > 0;
}

function renderLog(events) {
  const log = $('log');
  log.replaceChildren(...events.slice(-40).map((event) => {
    const line = document.createElement('div');
    line.className = event.kind;
    line.textContent = `${new Date(event.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}  ${event.message}`;
    return line;
  }));
  log.scrollTop = log.scrollHeight;
}

function renderCli(commandLine) {
  $('cmdClaude').textContent = commandLine.mcp.claudeCode;
  $('cmdCodex').textContent = commandLine.mcp.codex;
  $('cmdDesktop').textContent = commandLine.mcp.claudeDesktop;
  $('cliWarning').hidden = !commandLine.unstable;
  $('installCli').textContent = commandLine.installed ? 'Reinstall command' : 'Install command';
  $('cliNote').textContent = commandLine.installed ? `Installed at ${commandLine.path}` : '';
}

async function refreshStatus() {
  const initial = await attempt(() => window.avenue.initial());
  if (initial) { showSignIn(initial.status); state.courses = initial.courses; render(); }
}

async function init() {
  const initial = await attempt(() => window.avenue.initial());
  if (!initial) return;
  state = { settings: initial.settings, courses: initial.courses, kinds: initial.kinds };
  render();
  showSignIn(initial.status);
  renderLog(initial.activity);
  renderCli(initial.commandLine);
  if (initial.hasPassword) $('password').placeholder = 'Saved. Type a new one to replace it.';
  window.avenue.onLog(renderLog);
  setInterval(refreshStatus, 5000);
}

for (const id of ['macId', 'interval']) $(id).addEventListener('input', queueSave);
for (const id of ['layout', 'autoSync']) $(id).addEventListener('change', () => commit(id === 'autoSync' ? (readForm().autoSync ? 'Automatic sync is on' : 'Automatic sync is off') : 'Saved'));
$('savePassword').addEventListener('click', async () => {
  const password = $('password').value;
  if (await attempt(() => window.avenue.savePassword(password), 'Password saved')) { $('password').value = ''; $('password').placeholder = 'Saved. Type a new one to replace it.'; await attempt(() => window.avenue.signIn()); refreshStatus(); }
});
$('showWindow').addEventListener('click', () => attempt(() => window.avenue.showSignInWindow()));
$('pickRoot').addEventListener('click', async () => {
  const picked = await attempt(() => window.avenue.pick(state.settings.root));
  if (picked) { state.settings = { ...state.settings, root: picked }; await commit('Folder changed'); }
});
$('openRoot').addEventListener('click', () => attempt(() => window.avenue.openFolder()));
$('syncNow').addEventListener('click', async () => { await commit(''); await attempt(() => window.avenue.syncNow(), 'Sync started'); });
$('refreshCourses').addEventListener('click', async () => {
  const courses = await attempt(() => window.avenue.refreshCourses(), 'Courses updated');
  if (courses) { state.courses = courses; render(); }
});
$('installCli').addEventListener('click', async () => {
  const result = await attempt(() => window.avenue.installCli());
  if (result) { renderCli(result); toast(result.hint); }
});
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($(button.dataset.copy).textContent); toast('Copied'); } catch { toast('Could not copy. Select the text instead.', true); }
  });
}
init();
