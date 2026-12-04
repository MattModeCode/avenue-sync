'use strict';

const $ = (id) => document.getElementById(id);
const KIND_LABELS = {
  file: 'Files', link: 'Links', html: 'Pages', 'assignment-attachment': 'Assignment files', 'assignment-submission': 'Your submissions',
  'assignment-feedback': 'Feedback', announcement: 'Announcements', 'announcement-attachment': 'Announcement files', discussion: 'Discussions',
};
const ASSISTANTS = [
  { key: 'claude', name: 'Claude Code', command: 'claudeCode' },
  { key: 'codex', name: 'ChatGPT Codex', command: 'codex' },
  { key: 'claudeDesktop', name: 'Claude Desktop', command: 'claudeDesktop' },
];
const CONNECTION_TEXT = { connected: 'Connected', stale: 'Needs reconnecting', off: 'Not connected' };
const SAVE_DELAY_MS = 400;
const TOAST_MS = 3200;
const POLL_MS = 5000;
const SIGN_IN_TEXT = {
  'signed-in': ['ok', 'Signed in'], 'signing-in': ['warn', 'Signing in…'], 'waiting-mfa': ['warn', 'Approve on your phone'],
  blocked: ['bad', 'Needs you'], 'signed-out': ['bad', 'Signed out'], unknown: ['warn', 'Checking…'],
};

let state = { settings: null, courses: [], kinds: [], commandLine: null, connections: {} };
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

const element = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

function showSignIn(status) {
  const [tone, label] = SIGN_IN_TEXT[status.state] || SIGN_IN_TEXT.unknown;
  $('signinState').dataset.tone = tone;
  $('signinText').textContent = status.mfaNumber ? `Enter ${status.mfaNumber} in Authenticator` : label;
  $('signinState').title = status.detail || '';
}

function showSyncNote({ running, health }) {
  const note = $('syncNote');
  note.className = `hint${health.error && !running ? ' error' : ''}`;
  note.textContent = running ? 'Syncing…' : health.error || health.text;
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
  const box = element('input', { type: 'checkbox', checked: course.enabled, id: `course-${course.id}`, className: 'switch' });
  box.setAttribute('role', 'switch');
  box.addEventListener('change', () => setCourse(course.id, { enabled: box.checked }));
  const size = course.bytes ? ` · ${(course.bytes / 1048576).toFixed(1)} MB` : '';
  const li = element('li', { className: 'row course' },
    element('label', { className: 'name', htmlFor: box.id }, `${course.code}  ${course.name}`.trim()),
    element('div', { className: 'meta' }, `${course.files} ${course.files === 1 ? 'file' : 'files'}${size}`),
    box);
  li.dataset.off = String(!course.enabled);
  return li;
}

async function setCourse(id, patch) {
  const current = state.settings.courses[id] || { enabled: true, destination: '' };
  state.settings = { ...state.settings, courses: { ...state.settings.courses, [id]: { ...current, ...patch } } };
  await commit();
}

function renderKinds() {
  const kinds = $('kinds');
  if (!kinds.children.length) {
    for (const kind of state.kinds) {
      const box = element('input', { type: 'checkbox' });
      box.dataset.kind = kind;
      box.addEventListener('change', queueSave);
      kinds.append(element('label', {}, box, KIND_LABELS[kind] || kind));
    }
  }
  for (const box of kinds.querySelectorAll('input')) box.checked = state.settings.kinds[box.dataset.kind] === true;
}

function render() {
  const { settings } = state;
  $('macId').value = settings.macId;
  $('layout').value = settings.layout;
  $('interval').value = settings.interval;
  $('autoSync').checked = settings.autoSync;
  $('intervalRow').hidden = !settings.autoSync;
  $('root').value = settings.root;
  $('root').title = settings.root;
  renderKinds();
  $('courses').replaceChildren(...state.courses.map((course) => courseRow({ ...course, ...(settings.courses[course.id] ? { enabled: settings.courses[course.id].enabled } : {}) })));
  $('coursesEmpty').hidden = state.courses.length > 0;
  $('courses').hidden = state.courses.length === 0;
}

// ---- Connect your AI ----

function assistantRow(assistant) {
  const status = state.connections[assistant.key] || 'off';
  const button = element('button', { className: status === 'connected' ? '' : 'primary', id: `connect-${assistant.key}` }, status === 'connected' ? 'Reconnect' : status === 'stale' ? 'Reconnect' : 'Connect');
  button.setAttribute('aria-label', `${button.textContent} ${assistant.name}`);
  button.addEventListener('click', () => connect(assistant, button));
  const row = element('div', { className: 'row' },
    element('div', { className: 'text' }, element('span', { className: 'label' }, assistant.name), element('span', { className: 'state-text' }, CONNECTION_TEXT[status])),
    element('div', { className: 'control' }, button));
  const li = element('li', { className: 'assistant' }, row);
  li.dataset.state = status;
  li.id = `assistant-${assistant.key}`;
  return li;
}

function renderAssistants() {
  $('assistants').replaceChildren(...ASSISTANTS.map(assistantRow));
  $('cliWarning').hidden = !state.commandLine.unstable;
  $('installCli').textContent = state.commandLine.installed ? 'Reinstall' : 'Install';
  $('cliHint').textContent = state.commandLine.installed ? `Installed at ${state.commandLine.path}` : 'Adds avenue for any assistant that runs commands.';
}

// When a connection cannot be made automatically, the exact text to run is shown under that assistant.
function showManual(assistant, reason) {
  const li = $(`assistant-${assistant.key}`);
  li.querySelector('.manual')?.remove();
  const command = element('code', {}, state.commandLine.mcp[assistant.command]);
  const copy = element('button', {}, 'Copy');
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(state.commandLine.mcp[assistant.command]); toast('Copied'); } catch { toast('Could not copy. Select the text instead.', true); }
  });
  const where = assistant.key === 'claudeDesktop' ? 'Add this to claude_desktop_config.json' : 'Run this once in a terminal';
  li.append(element('div', { className: 'manual' }, element('span', { className: 'hint error' }, reason), element('span', { className: 'hint' }, `${where}:`), command, element('div', { className: 'actions' }, copy)));
}

async function connect(assistant, button) {
  const before = button.textContent;
  button.disabled = true;
  button.textContent = 'Connecting…';
  const outcome = await attempt(() => window.avenue.connect(assistant.key));
  button.disabled = false;
  button.textContent = before;
  if (!outcome) return;
  state.connections = outcome.connections;
  renderAssistants();
  if (outcome.result.done) toast(outcome.result.message);
  else showManual(assistant, outcome.result.reason);
}

async function refreshStatus() {
  const initial = await attempt(() => window.avenue.initial());
  if (!initial) return;
  showSignIn(initial.status);
  showSyncNote(initial);
  state.courses = initial.courses;
  // A running sync changes course counts; leave a field the person is typing in alone.
  if (!document.activeElement || !document.activeElement.closest('.group')) render();
}

async function init() {
  const initial = await attempt(() => window.avenue.initial());
  if (!initial) return;
  state = { settings: initial.settings, courses: initial.courses, kinds: initial.kinds, commandLine: initial.commandLine, connections: initial.connections };
  render();
  renderAssistants();
  showSignIn(initial.status);
  showSyncNote(initial);
  if (initial.hasPassword) $('password').placeholder = 'Saved. Type a new one to replace it.';
  setInterval(refreshStatus, POLL_MS);
}

for (const id of ['macId', 'interval']) $(id).addEventListener('input', queueSave);
for (const id of ['layout', 'autoSync']) $(id).addEventListener('change', () => commit(id === 'autoSync' ? (readForm().autoSync ? 'Automatic sync is on' : 'Automatic sync is off') : 'Saved'));
$('savePassword').addEventListener('click', async () => {
  const password = $('password').value;
  if (!password) { toast('Type your password first.', true); return; }
  if (await attempt(() => window.avenue.savePassword(password), 'Password saved')) { $('password').value = ''; $('password').placeholder = 'Saved. Type a new one to replace it.'; await attempt(() => window.avenue.signIn()); refreshStatus(); }
});
$('showWindow').addEventListener('click', () => attempt(() => window.avenue.showSignInWindow()));
$('pickRoot').addEventListener('click', async () => {
  const picked = await attempt(() => window.avenue.pick(state.settings.root));
  if (picked) { state.settings = { ...state.settings, root: picked }; await commit('Folder changed'); }
});
$('openRoot').addEventListener('click', () => attempt(() => window.avenue.openFolder()));
$('syncNow').addEventListener('click', async () => { await commit(''); await attempt(() => window.avenue.syncNow(), 'Sync started'); refreshStatus(); });
$('refreshCourses').addEventListener('click', async () => {
  const courses = await attempt(() => window.avenue.refreshCourses(), 'Courses updated');
  if (courses) { state.courses = courses; render(); }
});
$('installCli').addEventListener('click', async () => {
  const result = await attempt(() => window.avenue.installCli());
  if (result) { state.commandLine = { ...state.commandLine, ...result }; renderAssistants(); toast(result.hint); }
});
init();
