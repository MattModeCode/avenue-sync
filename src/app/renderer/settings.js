'use strict';

const $ = (id) => document.getElementById(id);
const api = window.avenue;
const paths = {
  crest:'M3 18 11 4a1.2 1.2 0 0 1 2 0l8 14M7 20l4-7a1.2 1.2 0 0 1 2 0l4 7M8 20h8',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  plug:'M9 3v5m6-5v5M5 8h14M7 8v4a5 5 0 0 0 10 0V8m-5 9v4',
  shield:'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  lock:'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4m-4 4v2',
  history:'M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v6l3 2',
  sliders:'M3 6h3m4 0h11M3 12h11m4 0h3M3 18h3m4 0h11M6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M14 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  sun:'M7.5 12a4.5 4.5 0 1 0 9 0 4.5 4.5 0 1 0-9 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4',
  monitor:'M4 4h16q2 0 2 2v10H2V6q0-2 2-2M12 16v4m-5 0h10',
  moon:'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z',
  right:'m9 6 6 6-6 6',
  folder:'M3 19V6q0-2 2-2h5l2 3h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2M3 10h18',
  campus:'M2 9l10-6 10 6H2m3 3v6m5-6v6m4-6v6m5-6v6M2 21h20',
  sync:'M21 4v6h-6M3 20v-6h6M4 9A8.5 8.5 0 0 1 20.5 10m-17 4A8.5 8.5 0 0 0 20 15',
  search:'M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0m12 5 6 6',
  terminal:'M4 5h16q2 0 2 2v12H2V7q0-2 2-2m2 4 3 3-3 3m6 0h5',
  code:'m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  math:'M5 8h3l3 12 4-16h6M3 14h3m11-3 4 5m0-5-4 5',
  book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  flask:'M8 3h8M10 3v7L4 20q0 1 2 1h12q2 0 2-1l-6-10V3M8 14h8',
  bolt:'M13 2 4 14h7l-1 8 10-13h-8z',
  pencil:'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
};
function icon(name, host = document.createElement('span')) {
  host.dataset.icon = name;
  host.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  host.append(svg);
  return host;
}
document.querySelectorAll('[data-icon]').forEach((el) => icon(el.dataset.icon, el));
const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const tile = (name) => icon(name, el('span', { className:'tile' }));
const kinds = {
  file:'Files', link:'Links', html:'Pages', 'assignment-attachment':'Assignment files',
  'assignment-submission':'Your submissions', 'assignment-feedback':'Feedback',
  announcement:'Announcements', 'announcement-attachment':'Announcement files', discussion:'Discussions',
  assignment:'Assignment details', grades:'Grades', quiz:'Quizzes', survey:'Surveys', checklist:'Checklists',
  calendar:'Calendar', overview:'Course overview', video:'Videos',
};
const clients = [
  ['codex','Codex','codex','code'], ['claude','Claude Code','claudeCode','terminal'],
  ['claudeDesktop','Claude Desktop','claudeDesktop','monitor'],
];
const labels = { overview:'Overview', connections:'AI connections', privacy:'Hidden from AI', activity:'Activity', settings:'Sync settings', account:'Account' };
const states = { 'signed-in':'Signed in', 'signed-out':'Signed out', disabled:'Signed out', blocked:'Needs attention',
  'waiting-mfa':'Approve sign-in', 'signing-in':'Signing in…', unknown:'Checking…' };
const prefersDark = matchMedia('(prefers-color-scheme: dark)');
function theme(choice) {
  document.documentElement.classList.toggle('dark', choice === 'night' || (choice === 'system' && prefersDark.matches));
  document.querySelectorAll('[data-theme]').forEach((btn) => btn.setAttribute('aria-pressed', btn.dataset.theme === choice));
}
const applyTheme = () => theme(localStorage.theme || 'system');
document.querySelectorAll('[data-theme]').forEach((btn) => btn.onclick = () => { localStorage.theme = btn.dataset.theme; applyTheme(); });
prefersDark.addEventListener('change', applyTheme);
applyTheme();

let model;
let page;
let timer;
let revision = 0;
let pending = 0;
let connecting = false;
let previousCourses;
let previousClients;
let previousHidden;
const openDocuments = new Set();

function toast(text) {
  clearTimeout(timer);
  $('message').textContent = text;
  $('message').hidden = false;
  timer = setTimeout(() => { $('message').hidden = true; }, 4800);
}
async function run(work, button) {
  if (button) { button.disabled = true; button.setAttribute('aria-busy','true'); }
  try { return await work(); }
  catch (err) { toast(err.message); }
  finally {
    if (button) { button.disabled = false; button.removeAttribute('aria-busy'); }
  }
}
function navigate(name) {
  page = name;
  for (const section of document.querySelectorAll('main section')) section.hidden = section.id !== name;
  for (const btn of document.querySelectorAll('[data-page]')) {
    if (btn.dataset.page === name) btn.setAttribute('aria-current','page');
    else btn.removeAttribute('aria-current');
  }
  $('title').textContent = labels[name];
  $('scene').hidden = !['overview','account'].includes(name);
  $('openRoot').hidden = name === 'account';
  document.querySelector('main').scrollTop = 0;
  if (model) renderStatus();
  if (name === 'privacy') run(hiddenFromAi);
  if (model) $('title').focus();
}
document.querySelectorAll('[data-page]').forEach((btn) => {
  if (btn.closest('aside')) { btn.title = labels[btn.dataset.page]; btn.setAttribute('aria-label', btn.title); }
  btn.onclick = () => navigate(btn.dataset.page);
});

function renderStatus() {
  const { status, settings, health, running, progress, hasPassword } = model;
  const signed = status.state === 'signed-in';
  const account = page === 'account';
  const signIn = !settings.macId || !hasPassword || ['blocked','signed-out','waiting-mfa','disabled'].includes(status.state);
  const label = settings.macId ? states[status.state] || 'Checking…' : 'Signed out';
  $('identity').textContent = settings.macId || 'Account';
  $('avatar').textContent = settings.macId.slice(0,2).toUpperCase() || 'AS';
  $('signinState').textContent = label;
  $('signinState').classList.toggle('online', signed);
  $('detail').textContent = status.mfaNumber ? 'Enter ' + status.mfaNumber + ' in Microsoft Authenticator.' : status.detail || '';
  $('attention').hidden = account || !(signIn || health.error);
  $('attention').textContent = signIn ? ($('detail').textContent || 'Open your account to sign in to Avenue.') : health.error;
  $('attention').onclick = () => navigate(signIn ? 'account' : 'activity');
  $('showWindow').disabled = !settings.macId;
  $('signOut').hidden = !settings.macId;
  $('macId').readOnly = Boolean(settings.macId);
  if (settings.macId) $('macId').value = settings.macId;
  $('password').required = !hasPassword;
  $('password').placeholder = hasPassword ? 'Saved securely on this computer' : 'Your McMaster password';
  if (!$('savePassword').disabled) $('savePassword').textContent = signed && hasPassword ? 'Update password' : 'Sign in';
  let headline = 'Ready to sync';
  let summary = 'Choose your courses below';
  if (health.at) {
    headline = 'Sync complete';
    summary = 'Last synced ' + new Date(health.at).toLocaleString('en-CA', { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
  }
  if (health.error) { headline = 'Sync interrupted'; summary = 'Check activity for details'; }
  if (running) {
    headline = 'Syncing…';
    summary = progress?.total ? progress.done + ' of ' + progress.total + ' items processed' : 'Checking for new files';
  }
  if (signIn || account) {
    headline = signed ? 'Signed in' : settings.macId ? label : 'Welcome';
    summary = signed ? settings.macId + '@mcmaster.ca' : 'Sign in to Avenue to Learn';
  }
  $('headline').textContent = headline;
  $('summary').textContent = summary;
  $('syncNow').hidden = account;
  $('syncNow').disabled = running && !signIn;
  $('syncNow').dataset.account = String(signIn);
  $('syncNow').setAttribute('aria-busy', running && !signIn);
  $('action').textContent = signIn ? 'Open account' : running ? 'Syncing' : 'Sync now';
  $('progress').hidden = !running || account || signIn || !progress?.total;
  if (progress?.total) { $('progress').max = progress.total; $('progress').value = progress.done; }
  else $('progress').removeAttribute('value');
}

const size = (n) => n >= 1073741824 ? (n/1073741824).toFixed(1)+' GB' : n >= 1048576 ? (n/1048576).toFixed(1)+' MB' : Math.ceil(n/1024)+' KB';
function courseRow(course) {
  const { id, code, name, files, bytes, failed } = course;
  const symbol = /^math|^stats/i.test(code) ? 'math' : /^chem|^biol/i.test(code) ? 'flask' :
    /^comp|^soft/i.test(code) ? 'code' : /^phys|^elec/i.test(code) ? 'bolt' : /^eng/i.test(code) ? 'pencil' : 'book';
  const box = el('input', { type:'checkbox', id:'course-'+id, checked:model.settings.courses[id]?.enabled ?? course.enabled });
  box.setAttribute('role','switch');
  box.onchange = () => save({ courses:{ ...model.settings.courses, [id]:{ ...model.settings.courses[id], enabled:box.checked } } });
  const info = el('span', { className:'grow' }, el('b',{},code),el('small',{ title:name },name));
  const count = el('span', { className:failed ? 'warn' : '', title:failed ? failed+' failed' : '' }, String(files)+(failed ? ' !' : ''));
  count.setAttribute('aria-label',files+' files, '+failed+' failed');
  return el('li',{ className:'course' },el('label',{ htmlFor:box.id },tile(symbol),info),count,el('span',{},size(bytes)),box);
}
function courses() {
  const query = $('search').value.trim().toLowerCase();
  const rows = model.courses.filter((c) => [c.code,c.name,c.term].join(' ').toLowerCase().includes(query));
  const key = JSON.stringify([model.courses,model.settings.courses,query]);
  if (previousCourses === key) return;
  previousCourses = key;
  const focus = $('courses').contains(document.activeElement) ? document.activeElement.id : '';
  $('courses').replaceChildren(...rows.map(courseRow));
  if (focus) $(focus)?.focus({ preventScroll:true });
  $('count').textContent = rows.length;
  $('legacy').hidden = !model.courses.some((course) => course.unverified && course.enabled);
  $('coursesEmpty').hidden = rows.length > 0;
  $('coursesEmpty').textContent = query ? 'No courses match this search.' : 'Refresh to load your active courses from Avenue.';
  $('totals').textContent = rows.reduce((n,c) => n+c.files,0)+' files · '+size(rows.reduce((n,c) => n+c.bytes,0));
}
function activity(events) {
  model.activity = events;
  const visible = events.filter((event) => !$('errors').checked || event.kind === 'error').reverse();
  $('events').replaceChildren(...visible.map(({time,message,kind}) => el('li',{ className:'row'+(kind === 'error' ? ' warn' : '') },
    el('time',{},new Date(time).toLocaleTimeString()),message)));
  if (!visible.length) $('events').append(el('li',{ className:'empty' },$('errors').checked ? 'No errors this session.' : 'Sync activity will appear here.'));
}
const copy = (text) => run(async () => { await navigator.clipboard.writeText(text); toast('Copied'); });
function assistants() {
  const { connections, commandLine:cli } = model;
  $('cliWarning').hidden = !cli.unstable;
  $('installCli').textContent = cli.installed ? 'Reinstall' : 'Install';
  $('cliHint').textContent = cli.installed ? cli.path : 'Install the command for terminal access.';
  $('config').textContent = JSON.stringify(JSON.parse(cli.mcp.claudeDesktop), null, 2);
  const key = JSON.stringify(connections);
  if (previousClients === key || connecting) return;
  previousClients = key;
  $('assistants').replaceChildren(...clients.map(([id,name,command,symbol]) => {
    const status = connections[id];
    const btn = el('button',{},status === 'off' ? 'Connect' : 'Reconnect');
    btn.setAttribute('aria-label',btn.textContent+' '+name);
    const subtitle = { off:'Not connected', connected:'Configured', stale:'Needs reconnecting' }[status];
    const li = el('li',{ className:'assistant' },el('div',{ className:'row' },tile(symbol),
      el('div',{ className:'grow' },el('b',{},name),el('small',{},subtitle)),btn));
    li.dataset.state = status;
    btn.onclick = () => run(async () => {
      if (connecting) return;
      connecting = true;
      li.querySelector('.manual')?.remove();
      let outcome;
      try { outcome = await api.connect(id); }
      finally { connecting = false; }
      model.connections = outcome.connections;
      if (outcome.result.done) { assistants(); toast(outcome.result.message); return; }
      const button = el('button',{},'Copy');
      button.onclick = () => copy(cli.mcp[command]);
      li.append(el('div',{ className:'manual' },el('p',{ className:'warn' },outcome.result.reason),
        el('p',{},id === 'claudeDesktop' ? 'Merge this into claude_desktop_config.json.' : 'Run this command in a terminal.'),
        el('pre',{},cli.mcp[command]),button));
    },btn);
    return li;
  }));
}

const plural = (n, one, many = one+'s') => n.toLocaleString('en-CA')+' '+(n === 1 ? one : many);
const button = (text, work, name) => {
  const btn = el('button',{},text);
  if (name) btn.setAttribute('aria-label',name);
  btn.onclick = () => run(work,btn);
  return btn;
};
const change = async (work) => { await work(); await hiddenFromAi(); };
// Hidden values are asked for only when the person opens a document and presses Show.
function documentRow({ id, title, course, isFile, isLocked, items }, isShared) {
  const row = el('details',{ className:'document', open:openDocuments.has(id) },el('summary',{},el('b',{},title),
    el('small',{},[course,isShared ? 'Shared as is' : plural(items.reduce((n,item) => n+item.count,0),'detail')+' hidden',isLocked && 'Locked'].filter(Boolean).join(' · '))));
  const fill = () => {
    if (!row.open || row.querySelector('ul')) return;
    const values = items.map(() => el('span',{ className:'value' },'••••••'));
    const show = button('Show what was hidden',async () => {
      const real = await api.reveal(items.map((item) => item.label));
      real.forEach((value,i) => { values[i].textContent = value || 'No longer kept'; });
      show.remove();
    });
    const tools = el('div',{ className:'tools' },show);
    if (isLocked) tools.append(button('Unlock',() => change(() => api.unlockFile(id)),'Unlock '+title));
    if (isFile) tools.append(button('Open original',() => api.openOriginal(id)),
      button(isShared ? 'Hide details again' : 'Share as is',() => change(() => api.setAllowed(id,!isShared))));
    row.append(tools,el('ul',{},...items.map(({ label, count },i) => el('li',{ className:'hiddenItem' },el('code',{},label),values[i],
      el('small',{},plural(count,'time')),button('Not personal',() => change(() => api.setPersonal(label,false)),'Let assistants see '+label)))));
  };
  row.ontoggle = () => { openDocuments[row.open ? 'add' : 'delete'](id); fill(); };
  fill();
  return el('li',{},row);
}
function renderLocking({ isOn, files, progress, isCodeSeen }, checked) {
  $('lockState').textContent = progress ? 'Locking '+progress.done.toLocaleString('en-CA')+' of '+progress.total.toLocaleString('en-CA') : isOn ? plural(files,'file')+' locked' : 'Not locked';
  $('lockHint').textContent = isOn ? 'Double-click a locked file to read it. AI assistants find only a redacted copy beside it. New downloads are checked and locked before they reach your folder.' :
    (checked?.toLock ? plural(checked.toLock,'file')+(checked.toLock === 1 ? ' has' : ' have')+' personal details or could not be checked. ' : '')+'Locking scrambles these files where they are, so an assistant that can open your download folder cannot read them. You still can.';
  $('lockFiles').textContent = isOn ? 'Unlock everything' : 'Lock files';
  $('lockFiles').dataset.on = String(isOn);
  $('codeRow').hidden = !isOn;
  $('codeHint').textContent = 'Keep it somewhere other than this computer. It opens your files if this computer is lost or erased.'+(isCodeSeen ? '' : ' You have not looked at it yet.');
}
async function hiddenFromAi() {
  const state = await api.hidden();
  const { checked, checking, documents, unchecked, notPersonal, allowedFiles, unavailable, locking } = state;
  renderLocking(locking,checked);
  $('checked').textContent = checking ? 'Checking your files: '+checking.done.toLocaleString('en-CA')+' of '+checking.total.toLocaleString('en-CA') :
    checked ? plural(checked.files,'file')+' checked'+(checked.skipped ? ', and '+plural(checked.skipped,'file')+' without readable text.' : '.') :
      'Your files are checked after you sign in.';
  $('unlisted').hidden = !unavailable.length;
  $('unlisted').textContent = 'No class list for '+unavailable.join(', ')+'. Names there are found by the words themselves, so look out for ones that were missed.';
  const key = JSON.stringify([documents,unchecked,notPersonal,allowedFiles,locking.unlocked]);
  if (previousHidden === key) return;
  previousHidden = key;
  const isShared = (id) => allowedFiles.includes(id);
  $('documents').replaceChildren(...documents.map((one) => documentRow(one,isShared(one.id))));
  if (!documents.length) $('documents').append(el('li',{ className:'empty' },'Nothing has been hidden yet.'));
  $('uncheckedPart').hidden = !unchecked.length;
  $('unlockedPart').hidden = !locking.unlocked.length;
  $('unlocked').replaceChildren(...locking.unlocked.map(({ file, name }) => el('li',{ className:'row' },
    el('b',{ className:'grow' },name),button('Lock again',() => change(() => api.lockAgain(file)),'Lock '+name+' again'))));
  $('unchecked').replaceChildren(...unchecked.map(({ id, title, course, isLocked }) => el('li',{ className:'row' },
    el('div',{ className:'grow' },el('b',{},title),el('small',{},[course,isShared(id) && 'Shared',isLocked && 'Locked'].filter(Boolean).join(' · '))),
    ...(isLocked ? [button('Unlock',() => change(() => api.unlockFile(id)),'Unlock '+title)] : []),
    button('Open original',() => api.openOriginal(id),'Open '+title),
    button(isShared(id) ? 'Stop sharing' : 'Share',() => change(() => api.setAllowed(id,!isShared(id))),(isShared(id) ? 'Stop sharing ' : 'Share ')+title))));
  $('notPersonalPart').hidden = !notPersonal.length;
  $('notPersonal').replaceChildren(...notPersonal.map(({ key:value, value:text }) => el('li',{ className:'row' },
    el('span',{ className:'grow' },text),button('Hide again',() => change(() => api.setPersonal(value,true)),'Hide '+text+' again'))));
}

function render() {
  const { settings } = model;
  $('autoSync').checked = settings.autoSync;
  $('intervalRow').hidden = !settings.autoSync;
  if (document.activeElement !== $('interval')) $('interval').value = settings.interval;
  $('layout').value = settings.layout;
  $('root').textContent = settings.root;
  $('schedule').textContent = settings.autoSync ? 'Auto-sync every '+settings.interval+' min' : 'Auto-sync off';
  if (!$('kinds').children.length) for (const kind of model.kinds) {
    const box = el('input',{ type:'checkbox', id:'kind-'+kind });
    box.onchange = () => save({ kinds:{ ...model.settings.kinds,[kind]:box.checked } });
    $('kinds').append(el('label',{ className:'inline' },box,kinds[kind]));
  }
  for (const kind of model.kinds) $('kind-'+kind).checked = settings.kinds[kind];
  renderStatus();
  courses();
  assistants();
  activity(model.activity);
}
async function refresh() {
  const at = ++revision;
  const next = await api.initial();
  if (at !== revision || pending) return;
  const first = !model;
  model = next;
  if (page === 'privacy') await hiddenFromAi();
  if (first) navigate(model.settings.macId && model.hasPassword ? 'overview' : 'account');
  render();
}
// Submit only changed fields, so a concurrent MCP auto-sync preference survives a UI edit.
async function save(patch) {
  const at = ++revision;
  pending++;
  model.settings = { ...model.settings, ...patch };
  try {
    const settings = await api.save(patch);
    if (at === revision) { model.settings = settings; render(); }
    return true;
  } catch (error) {
    toast(error.message);
    previousCourses = null;
    return false;
  } finally {
    pending--;
    if (!pending) await run(refresh);
  }
}
$('search').oninput = courses;
$('errors').onchange = () => activity(model.activity);
$('schedule').onclick = () => navigate('settings');
$('autoSync').onchange = () => save({ autoSync:$('autoSync').checked });
$('layout').onchange = () => save({ layout:$('layout').value });
$('interval').onchange = () => {
  if ($('interval').reportValidity()) save({ interval:$('interval').valueAsNumber });
  else $('interval').value = model.settings.interval;
};
$('openRoot').onclick = () => run(() => api.openFolder());
$('pickRoot').onclick = () => run(async () => {
  const root = await api.pick(model.settings.root);
  if (root) await save({ root });
});
$('syncNow').onclick = () => run(async () => {
  if ($('syncNow').dataset.account === 'true') return navigate('account');
  if (pending) return toast('Wait for settings to finish saving.');
  $('syncNow').disabled = true;
  try { await api.syncNow(); } finally { $('syncNow').disabled = false; }
  await refresh();
});
$('refreshCourses').onclick = () => run(async () => {
  model.courses = await api.refreshCourses();
  previousCourses = null;
  courses();
},$('refreshCourses'));
$('installCli').onclick = () => run(async () => {
  const result = await api.installCli();
  toast(result.hint);
  await refresh();
},$('installCli'));
for (const [id, folders] of [['redactFiles',false],['redactFolder',true]]) $(id).onclick = ({ currentTarget }) => run(async () => {
  const done = await api.redactFiles(folders);
  if (!done) return;
  $('othersHint').textContent = plural(done.copied,'copy','copies')+' made, '+plural(done.hidden,'detail')+' hidden'+(done.refused ? ', and '+plural(done.refused,'file')+' left out because they could not be checked.' : '.');
  $('others').replaceChildren();
  $('othersPart').hidden = !done.hidden;
  $('showOthers').hidden = false;
},currentTarget);
$('lockFiles').onclick = ({ currentTarget }) => run(async () => {
  const isOn = currentTarget.dataset.on === 'true';
  const done = await api.lockFiles(!isOn);
  if (done) toast(plural(done.done,'file')+' unlocked'+(done.failed ? ', and '+done.failed+' could not be. See Activity.' : '.'));
  await hiddenFromAi();
},currentTarget);
$('showCode').onclick = ({ currentTarget }) => run(async () => {
  const isShown = !$('codes').hidden;
  $('codes').textContent = isShown ? '' : (await api.recoveryCodes()).join('\n');
  $('codes').hidden = isShown;
  $('showCode').textContent = isShown ? 'Show' : 'Hide';
  await hiddenFromAi();
},currentTarget);
$('codeForm').onsubmit = (event) => {
  event.preventDefault();
  run(async () => { await api.enterCode($('code').value); $('codeForm').reset(); toast('Added. Files locked with that code open here now.'); });
};
$('showOthers').onclick = ({ currentTarget }) => run(async () => {
  const documents = await api.redactedValues();
  $('others').replaceChildren(...documents.map(({ copy, labels:found }) => el('li',{},el('details',{ className:'document' },el('summary',{},el('b',{},copy),el('small',{},plural(found.length,'detail')+' hidden')),
    el('ul',{},...found.map(({ label, value }) => el('li',{ className:'hiddenItem' },el('code',{},label),el('span',{ className:'value' },value))))))));
  $('showOthers').hidden = true;
},currentTarget);
$('copyConfig').onclick = () => copy($('config').textContent);
$('showWindow').onclick = () => run(() => api.showSignInWindow());
$('login').onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    if (!model.settings.macId && !await save({ macId:$('macId').value })) return;
    const password = $('password').value;
    if (password) {
      await api.savePassword(password);
      $('password').value = '';
    } else if (model.status.state === 'signed-in') return toast('Enter your new password first.');
    const ok = await api.signIn();
    await refresh();
    if (ok) {
      navigate('overview');
      if (!model.courses.length) $('refreshCourses').click();
    }
  },$('savePassword')).finally(() => renderStatus());
};
$('signOut').onclick = () => {
  $('confirm').returnValue = '';
  $('confirm').showModal();
};
$('confirm').onclose = () => {
  if ($('confirm').returnValue !== 'forget') return;
  run(async () => {
    await api.signOut();
    $('login').reset();
    $('macId').value = '';
    $('search').value = '';
    openDocuments.clear();
    await refresh();
    navigate('account');
  },$('signOut'));
};
api.onLog((events) => { if (model) activity(events); });
api.onProgress((value) => {
  if (!model) return;
  model.progress = value;
  model.running = Boolean(value);
  renderStatus();
  if (!value) run(refresh);
});
window.ready = run(async () => {
  await refresh();
  setInterval(() => { if (!document.hidden && !pending) run(refresh); }, 5000);
  return true;
});
