'use strict';

// Runs in Electron (npm run test:electron): the whole app against an invented Avenue, with invented personal details
// planted in every place Avenue can put them. Nothing an assistant can ask for may contain one.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { app, BrowserWindow, dialog, safeStorage, session, shell } = require('electron');
const { PARTITION } = require('../src/sites.cjs');
const core = require('../src/sync/avenue/core.cjs');
const { docx, pdf } = require('./helpers/fixtures.cjs');
const { canRead, extract } = require('../src/app/extract.cjs');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-hidden-'));
app.setPath('userData', data);
process.argv.push('--hidden');
// A stand-in keychain, so the test never asks for the real one.
Object.assign(safeStorage, {
  isAsyncEncryptionAvailable: async () => true, encryptStringAsync: async (text) => Buffer.from(text).map((byte) => byte ^ 0x5a),
  decryptStringAsync: async (buffer) => ({ result: Buffer.from(buffer.map((byte) => byte ^ 0x5a)).toString(), shouldReEncrypt: false }),
});

const root = path.join(data, 'courses');
process.env.FIPPA_REDACT_DATA = path.join(data, 'records');
const write = (name, value) => fs.writeFileSync(path.join(data, name), JSON.stringify(value));
write('settings.json', { macId: 'riversa1', root, autoSync: false });
// Two submissions from before the update: the number in most of them is the student's own.
fs.mkdirSync(path.join(root, 'DEMO 1A03'), { recursive: true });
write('avenue-manifest.json', { ...core.emptyManifest(), entries: Object.fromEntries([1, 2].map((n) => {
  const savedAs = path.join(root, 'DEMO 1A03', `Alex Rivers lab ${n}.txt`);
  const body = `Lab ${n} by Alex Rivers 400000001${n === 2 ? ' and Quillon Zarnecki 400000002' : ''}`;
  fs.writeFileSync(savedAs, body);
  return [`100/assignment-submission/dropbox-9-submission-${n}`, { topicId: `dropbox-9-submission-${n}`, path: `DEMO 1A03/Alex Rivers lab ${n}.txt`, courseId: '100', kind: 'assignment-submission', title: `Alex Rivers lab ${n}.txt`, savedAs, status: 'ok', bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex'), revision: '', fetchedAt: '2026-12-01T00:00:00Z' }];
})) });

const OWN = ['Rivers', 'riversa1', '400000001'];
const OTHERS = ['Quillon', 'Zarnecki', 'zarneckq', '400000002', 'Marigold', 'Fenwick', 'Osei', 'fenwim22', '555-0142', 'Kumquat7', 'someone@gmail.com', 'Lindqvist'];
const SECRETS = new RegExp([...OWN, ...OTHERS].join('|'), 'i');
const LINE = 'Quillon Zarnecki (zarneckq@mcmaster.ca, 400000002, 289-555-0142) and Marigold Fenwick-Osei worked with Alex Rivers 400000001. Passcode: Kumquat7.';
const LINK = 'https://zoom.us/j/1?pwd=Kumquat7';
const rich = (html) => ({ Text: '', Html: html });
const person = (Identifier, FirstName, LastName, Username, ClasslistRoleDisplayName = 'Student') => ({ Identifier, FirstName, LastName, DisplayName: `${FirstName} ${LastName}`, Username, ClasslistRoleDisplayName });
const alex = person('1', 'Alex', 'Rivers', 'riversa1');
const soon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
const topic = (Id, Title, Url) => ({ Id, Title, Type: 1, TopicType: 1, Url, LastModifiedDate: '2026-09-01T00:00:00Z' });
const FILES = {
  '/content/enforced/100-DEMO/Quillon Zarnecki notes.docx': docx([LINE, 'The widget turns at forty.']),
  '/content/enforced/100-DEMO/long.txt': `${'filler words here '.repeat(9)}${LINE} `.repeat(30),
  '/content/enforced/200-SAMP/clean.pdf': pdf(['Newton found three laws of motion that hold for slow objects.', 'Petra Holloway teaches this course.']),
  '/content/enforced/100-DEMO/page.html': `<p>${LINE}</p><a href="${LINK}">Zoom for Quillon Zarnecki</a> <a href="/d2l/home/100?who=zarneckq">x</a>`,
};
const API = {
  'lp/1.63/users/whoami': { Identifier: '1', FirstName: 'Alex', LastName: 'Rivers', UniqueName: 'riversa1' },
  'lp/1.63/enrollments/myenrollments/': { Items: [100, 200].map((Id) => ({ OrgUnit: { Id, Name: Id === 100 ? 'DEMO 1A03: Widgets' : 'SAMP 2B03: Gadgets' }, Access: { IsActive: true } })), PagingInfo: { HasMoreItems: false } },
  'le/1.99/100/classlist/': [alex, person('2', 'Quillon', 'Zarnecki', 'zarneckq'), person('3', 'Marigold', 'Fenwick-Osei', 'fenwim22'), person('4', 'Petra', 'Holloway', 'hollowp', 'Instructor')],
  'le/1.99/200/classlist/': [alex, person('5', 'Tobias', 'Lindqvist', 'lindqt')],
  'le/1.99/100/content/root/': [{ Id: 1, Title: 'Group of Quillon Zarnecki', Type: 0 }],
  'le/1.99/200/content/root/': [{ Id: 2, Title: 'Week 1', Type: 0 }],
  'le/1.99/200/content/modules/2/structure/': [topic(21, 'Clean handout', '/content/enforced/200-SAMP/clean.pdf')],
  'le/1.99/100/content/modules/1/structure/': [
    topic(11, 'Notes by Quillon Zarnecki', '/content/enforced/100-DEMO/Quillon Zarnecki notes.docx'), topic(12, 'Long handout', '/content/enforced/100-DEMO/long.txt'),
    topic(14, 'Web page', '/content/enforced/100-DEMO/page.html'),
  ],
  'le/1.99/100/news/': [{ Id: 9, Title: 'Congratulations Quillon Zarnecki', Body: rich(`<p>${LINE}</p>`), CreatedDate: '2026-12-01T00:00:00Z', StartDate: '2026-12-01T00:00:00Z' }],
  'le/1.99/100/grades/': [{ Id: 5, Name: 'Lab with Quillon Zarnecki', MaxPoints: 10, Weight: 50, CategoryId: null, IsHidden: false }],
  'le/1.99/100/grades/values/myGradeValues/': [{ GradeObjectIdentifier: '5', GradeObjectName: 'Lab with Quillon Zarnecki', GradeObjectType: 1, DisplayedGrade: '80 %', PointsNumerator: 8, PointsDenominator: 10, Comments: rich(`<p>${LINE}</p>`) }],
  'le/1.99/100/dropbox/folders/': [{ Id: 20, Name: 'Report of Marigold Fenwick-Osei', GroupTypeId: null, DueDate: soon, CustomInstructions: rich(`<p>${LINE}</p>`), Attachments: [], LinkAttachments: [], Assessment: {} }],
  'le/1.99/100/calendar/events/': [{ CalendarEventId: 61, OrgUnitId: 100, Title: 'Meet Quillon Zarnecki', StartDateTime: soon, EndDateTime: soon, LocationName: 'Home of Marigold Fenwick-Osei', Description: `${LINE} ${LINK}` }],
  'le/1.99/100/discussions/forums/': { note: LINE, DisplayName: 'Orla Finnegan', OrgDefinedId: '7654321' },
};
const PAGE = `<!doctype html><title>Home of Quillon Zarnecki</title><body><p>${LINE}</p><a href="${LINK}">Quillon Zarnecki room</a><a href="/d2l/le/content/100/Home">Content</a>`;

function answer(request) {
  const url = new URL(request.url);
  // A topic's file is asked for by the topic's number.
  const topicId = /viewContent\/(\d+)|topics\/(?:files\/download\/)?(\d+)/.exec(url.pathname)?.slice(1).find(Boolean);
  const name = [...API['le/1.99/100/content/modules/1/structure/'], ...API['le/1.99/200/content/modules/2/structure/']].find((one) => String(one.Id) === topicId)?.Url || decodeURIComponent(url.pathname);
  const body = FILES[name];
  const types = { '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.pdf': 'application/pdf', '.txt': 'text/plain', '.html': 'text/html' };
  if (body) return new Response(body, { headers: { 'content-type': types[path.extname(name)] } });
  if (name.startsWith('/d2l/api/')) {
    const found = API[name.slice('/d2l/api/'.length)];
    return found ? Response.json(found) : new Response('', { status: 404 });
  }
  return new Response(PAGE, { headers: { 'content-type': 'text/html' } });
}

// The app's own window, kept off the screen.
app.on('browser-window-created', (_event, created) => created.once('show', () => created.hide()));
const inWindow = (code) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('settings.html')).webContents.executeJavaScript(code);

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let port;
const token = () => fs.readFileSync(path.join(data, 'api-token'), 'utf8').trim();
const seen = [];
async function ask(route, body) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.doesNotMatch(text, SECRETS, `${route} ${text.slice(Math.max(0, text.search(SECRETS) - 80), text.search(SECRETS) + 80)}`);
  seen.push(text);
  return { status: response.status, value: JSON.parse(text) };
}
const hashes = () => Object.fromEntries(fs.readdirSync(root, { recursive: true }).map(String).filter((name) => fs.statSync(path.join(root, name)).isFile())
  .map((name) => [name, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));

app.whenReady().then(async () => {
  session.fromPartition(PARTITION).protocol.handle('https', answer);
  require('../src/app/main.cjs');
  for (let i = 0; !port && i < 100; i += 1) { await later(100); try { port = Number(fs.readFileSync(path.join(data, 'api-port'), 'utf8')); } catch { /* not listening yet */ } }
  assert.ok(port, 'the app did not start');

  await ask('/open', {});
  await later(1000);
  await inWindow('window.ready');
  for (let i = 0; !(await inWindow('window.avenue.hidden()')).checked && i < 100; i += 1) await later(100);
  const found = (await ask('/find?q=')).value;
  assert.ok(found.topics?.length >= 6, JSON.stringify(found));
  assert.equal((await ask('/find?q=zarnecki')).value.matched, 0, 'a search must not confirm a classmate');
  const ids = found.topics.map((item) => item.id);
  const got = (await ask('/get', { ids })).value;
  assert.equal(got.failed, 0, JSON.stringify((await ask('/log')).value));
  const originals = hashes();
  assert.ok(Object.keys(originals).some((name) => SECRETS.test(name)), 'the originals keep their names');

  for (const id of ids) {
    for (const max of [8000, 211]) {
      for (let offset = 0, turns = 0; offset !== null && turns < 60; turns += 1) {
        const piece = await ask(`/read?id=${encodeURIComponent(id)}&max=${max}&offset=${offset}`);
        assert.equal(piece.status, 200, `${id} ${JSON.stringify(piece.value)}`);
        if (piece.value.path) assert.doesNotMatch(fs.readFileSync(piece.value.path, 'latin1'), SECRETS, `the path given for ${id}`);
        offset = piece.value.next;
      }
    }
  }
  const files = (await ask('/files?limit=100')).value.files;
  assert.ok(files.length >= ids.length);
  for (const file of files) if (file.path) assert.doesNotMatch(fs.readFileSync(file.path, 'latin1'), SECRETS, file.id);
  assert.ok(files.some((file) => /\.pdf$/.test(file.path)), 'a clean file is given as it is');
  assert.ok(files.every((file) => !file.path || file.path.startsWith(`${data} for assistants`)), 'no path leads to the download folder');
  assert.doesNotMatch(seen.join('\n'), new RegExp(JSON.stringify(root).slice(1, -1).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')), 'nor does any other text');
  for (const name of fs.readdirSync(data, { recursive: true }).map(String).filter((one) => /^read-files/.test(one) && fs.statSync(path.join(data, one)).isFile())) assert.doesNotMatch(fs.readFileSync(path.join(data, name), 'latin1'), SECRETS, name);

  assert.equal((await ask('/grep?q=zarnecki')).value.hits.length, 0);
  assert.equal((await ask('/grep?q=400000002')).value.hits.length, 0);
  assert.ok((await ask('/grep?q=worked')).value.hits.length > 0);
  for (const route of ['/status', '/courses', '/due?days=30', '/grades', '/calendar?days=30', '/news', '/find?q=lab&course=DEMO&fresh=1']) assert.equal((await ask(route)).status, 200, route);

  const at = (address) => `/page?url=${encodeURIComponent(address)}`;
  assert.match((await ask(at('/d2l/home/100'))).value.text, /\[Student \d+\]/);
  assert.equal((await ask(at('/d2l/api/le/1.99/100/discussions/forums/'))).status, 200);
  assert.equal((await ask(at('/content/enforced/100-DEMO/Quillon Zarnecki notes.docx'))).status, 200);
  assert.equal((await ask(at('/d2l/api/le/1.99/100/classlist/'))).status, 400);
  assert.equal((await ask(at('/d2l/lms/classlist/classlist.d2l?ou=100'))).status, 400);
  for (const url of ['/d2l/home/100', '/content/enforced/100-DEMO/Quillon Zarnecki notes.docx']) {
    const saved = await ask('/save', { url });
    assert.equal(saved.status, 200, JSON.stringify(saved.value));
    assert.doesNotMatch(fs.readFileSync(saved.value.path, 'utf8'), SECRETS);
  }
  await ask('/read?id=100/file/999');
  assert.doesNotMatch(JSON.stringify((await ask('/find?course=Quillon%20Zarnecki')).value), /\[Student/, 'asking for a course must not confirm a classmate');
  await ask('/sync', { courses: ['DEMO 1A03'] });
  await later(1500);
  await ask('/signin', {});
  await ask('/log');
  for (const route of ['/hidden', '/reveal', '/record', '/class-lists']) assert.equal((await ask(route)).status, 404);

  const everything = seen.join('\n');
  for (const label of ["[Alex]", "[Alex's student number]", '[Student 1]', '[Password 1]', '[Email 1]', '[Phone 1]', '[Person 1]', 'Petra Holloway']) assert.ok(everything.includes(label), label);
  const after = hashes();
  for (const [name, hash] of Object.entries(originals)) assert.equal(after[name], hash, name);
  for (const name of fs.readdirSync(data).filter((one) => one.endsWith('.bin'))) assert.doesNotMatch(fs.readFileSync(path.join(data, name), 'latin1'), SECRETS, name);

  // The same through the command that assistants run.
  const rpc = (id, method, params) => `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
  const call = (id, name, args) => rpc(id, 'tools/call', { name, arguments: args });
  const spoken = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [path.join(data, 'cli', 'avenue.cjs'), 'mcp'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', AVENUE_SYNC_DATA: data, AVENUE_SYNC_NO_LAUNCH: '1' }, timeout: 20000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin.end(rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } }) + rpc(undefined, 'notifications/initialized') + rpc(2, 'tools/list')
      + call(3, 'avenue_files', {}) + call(4, 'avenue_read', { id: ids[0] }) + call(5, 'avenue_grades', {}) + call(6, 'avenue_page', { url: '/d2l/home/100' }));
  });
  assert.doesNotMatch(spoken, SECRETS);
  assert.match(spoken, /Do not guess who/);
  assert.match(spoken, /personal details are hidden here/);
  assert.doesNotMatch(spoken, /avenue_(reveal|hidden)/);

  // Only the window shows what a label stands for.
  assert.deepEqual(await inWindow('window.avenue.reveal(["[Alex\'s student number]", "[Student 1]"])'), ['400000001', 'Quillon Zarnecki']);
  const shown = await inWindow(`(async () => {
    document.querySelector('nav [data-page=privacy]').click();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const before = document.querySelector('#privacy').innerText;
    const one = document.querySelector('.document');
    one.open = true;
    await new Promise((resolve) => setTimeout(resolve, 200));
    one.querySelector('.tools button').click();
    await new Promise((resolve) => setTimeout(resolve, 500));
    return [before, one.innerText];
  })()`);
  // Other files on the computer, through the same page.
  const others = path.join(data, 'others');
  fs.mkdirSync(others);
  fs.writeFileSync(path.join(others, 'Quillon Zarnecki.docx'), docx([LINE, 'The widget turns at forty.']));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [others] });
  shell.showItemInFolder = () => {};
  const made = await inWindow(`(async () => {
    document.querySelector('#redactFolder').click();
    for (let i = 0; i < 100 && document.querySelector('#othersPart').hidden; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    document.querySelector('#showOthers').click();
    for (let i = 0; i < 100 && !document.querySelector('#others li'); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    document.querySelector('#others details').open = true;
    return [document.querySelector('#othersHint').innerText, document.querySelector('#others').innerText];
  })()`);
  const [copy] = fs.readdirSync(`${others} (redacted)`);
  assert.doesNotMatch(copy + fs.readFileSync(path.join(`${others} (redacted)`, copy), 'utf8'), SECRETS);
  assert.match(made[0], /^1 copy made, \d+ details hidden\.$/);
  assert.match(made[1], /Quillon Zarnecki/);
  assert.match(shown[0], /files checked/);
  assert.match(shown[1], SECRETS);

  // Locked, so that a program which reads the download folder itself finds nothing either.
  const until = async (isDone, what) => { for (let i = 0; !(await isDone()); i += 1) { assert.ok(i < 200, what); await later(100); } };
  const state = async () => (await inWindow('window.avenue.hidden()')).locking;
  const plain = hashes();
  const before = (await ask('/status')).value.locking;
  assert.equal(before.on, false);
  assert.ok(before.files > 5);
  await ask('/lock', {});
  await until(async () => { const { files: count, progress } = await state(); return count >= before.files && !progress; }, 'the files were not locked');
  const namesNow = () => Object.keys(hashes()).sort();
  const lockedNames = namesNow();
  assert.ok(lockedNames.some((name) => name.endsWith('.docx.locked')) && lockedNames.some((name) => name.endsWith('clean.pdf') || name.endsWith('Clean handout.pdf')), lockedNames.join('\n'));
  const readable = async () => {
    const found = [];
    for (const name of namesNow()) {
      const file = path.join(root, name);
      const text = fs.readFileSync(file, 'latin1') + (name.endsWith('.locked') || !canRead(file) ? '' : (await extract(file)).text);
      if (SECRETS.test(text)) found.push(name);
    }
    return found;
  };
  assert.deepEqual(await readable(), []);
  assert.ok(lockedNames.some((name) => / \(redacted\)\.txt$/.test(name) && /\[Student 1\]/.test(fs.readFileSync(path.join(root, name), 'utf8'))));
  for (const id of ids) assert.equal((await ask(`/read?id=${encodeURIComponent(id)}`)).status, 200, id);
  assert.ok((await ask('/files?limit=100')).value.files.every((file) => !file.path || !file.path.endsWith('.locked')));
  assert.ok((await ask('/grep?q=worked')).value.hits.length > 0);
  await ask('/sync', {});
  await until(async () => { const { avenue: { running, error } } = (await ask('/status')).value; assert.equal(error, ''); return !running; }, 'the sync did not end');
  await later(1000);
  assert.deepEqual(namesNow(), lockedNames, 'a sync knows its locked files again');
  const kept = await ask('/save', { url: '/d2l/home/100' });
  assert.equal(kept.value.alreadyHad, true, JSON.stringify(kept.value));
  assert.deepEqual(await readable(), []);

  // Only a person can open one: any program can ask the system to.
  const target = lockedNames.find((name) => name.endsWith('.docx.locked') && !name.startsWith('Saved'));
  const original = target.slice(0, -'.locked'.length);
  const sum = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const opened = [];
  shell.openPath = async (file) => { opened.push([path.basename(file), sum(file)]); return ''; };
  const press = async (label) => {
    let shownBox = null;
    dialog.showMessageBox = async (parent, options) => { assert.ok(parent instanceof BrowserWindow, 'without a window behind it, the question stops the app'); shownBox = options; return { response: options.buttons.indexOf(label) }; };
    app.emit('open-file', { preventDefault: () => {} }, path.join(root, target));
    await until(async () => shownBox, 'nobody was asked');
    await later(300);
    return shownBox;
  };
  assert.deepEqual((await press('Cancel')).buttons, ['Open', 'Unlock', 'Cancel']);
  assert.deepEqual(opened, []);
  await press('Open');
  assert.deepEqual(opened, [[path.basename(original), plain[original]]]);
  assert.ok(!fs.existsSync(path.join(root, original)));
  await press('Unlock');
  assert.equal(sum(path.join(root, original)), plain[original]);
  assert.equal((await state()).unlocked.length, 1);
  await ask('/lock', {});
  await later(1500);
  assert.ok(fs.existsSync(path.join(root, original)), 'what a person unlocked stays unlocked');
  await inWindow('window.avenue.hidden().then(({ locking }) => window.avenue.lockAgain(locking.unlocked[0].file))');
  await until(async () => fs.existsSync(path.join(root, target)) && !fs.existsSync(path.join(root, original)), 'it was not locked again');

  assert.equal((await state()).isCodeSeen, false);
  const [code] = await inWindow('window.avenue.recoveryCodes()');
  assert.match(code, /^(?:[0-9A-Z]{4}-){6}[0-9A-Z]{4}$/);
  for (const route of ['/unlock', '/recovery-codes', '/codes']) assert.equal((await ask(route, {})).status, 404);
  assert.ok(!seen.join('').includes(code) && !fs.readFileSync(path.join(data, 'file-lock.bin'), 'latin1').includes(code.slice(0, 9)));

  const page = await inWindow(`(async () => {
    document.querySelector('nav [data-page=privacy]').click();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const locked = document.querySelector('#privacy').innerText;
    document.querySelector('#lockFiles').click();
    for (let i = 0; i < 200 && document.querySelector('#lockState').innerText !== 'Not locked'; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    return [locked, document.querySelector('#lockState').innerText, document.querySelector('#lockFiles').innerText];
  })()`);
  assert.match(page[0], /\d+ files locked/);
  assert.deepEqual(page.slice(1), ['Not locked', 'Lock files']);
  assert.deepEqual(hashes(), plain, 'unlocking everything puts every byte back');
  console.log(`Hidden from AI tests passed (${seen.length} answers checked).`);
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
setTimeout(() => { console.error('Hidden from AI tests took too long.'); app.exit(1); }, 90 * 1000);
