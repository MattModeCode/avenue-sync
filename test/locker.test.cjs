'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocker, plainPath, plainSize, toCode, fromCode } = require('../src/app/locker.cjs');
const { buildIndex } = require('../src/app/dedupe.cjs');
const { createTextStore } = require('../src/app/extract.cjs');
const { createPrivacy } = require('../src/app/privacy.cjs');
const avenue = require('../src/sync/avenue/sync.cjs');

const SECRET = 'Quillon Zarnecki';
const MIB = 1024 * 1024;
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const list = (root) => fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => path.relative(root, path.join(one.parentPath, one.name)).split(path.sep).join('/')).sort();

// A computer with a keychain of its own.
async function computer(t, { isOn = true, ...overrides } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-locker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'courses');
  const scratch = path.join(dir, 'scratch');
  fs.mkdirSync(root);
  const saved = {};
  const vault = { load: async (name) => JSON.parse(saved[name] || 'null'), save: async (name, value) => { saved[name] = JSON.stringify(value); } };
  const make = (more = {}) => createLocker({ vault, root: () => root, scratch, ...overrides, ...more });
  const locker = make();
  if (isOn) await locker.turnOn();
  const put = (name, body) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); return file; };
  return { dir, root, scratch, saved, vault, locker, make, put };
}

test('a locked file gives nothing away and opens to exactly the same bytes, whatever its size', async (t) => {
  const { root, scratch, locker, put } = await computer(t);
  for (const size of [0, 1, 40, MIB - 1, MIB, MIB + 1, 2 * MIB + 7]) {
    const body = Buffer.alloc(size, `${SECRET} 400000002 `);
    const file = put(`lab ${size}.pdf`, body);
    const when = new Date('2026-10-02T13:30:00Z');
    fs.utimesSync(file, when, when);
    await locker.lock(file);
    assert.ok(!fs.existsSync(file));
    const sealed = fs.readFileSync(`${file}.locked`);
    assert.ok(!sealed.includes('Quillon') && !sealed.includes('400000002'));
    assert.equal(plainSize(sealed.length), size);
    assert.equal(await locker.holds(file, sha(body)), true);
    assert.equal(await locker.holds(file, sha('other')), false);
    assert.equal(sha(await locker.withPlain(file, (at) => { assert.equal(path.basename(at), path.basename(file)); return fs.promises.readFile(at); })), sha(body));
    assert.deepEqual(fs.readdirSync(scratch), [], 'the readable copy is gone again');
    await locker.unlock(file);
    assert.equal(sha(fs.readFileSync(file)), sha(body));
    assert.equal(fs.statSync(file).mtimeMs, when.getTime());
  }
  assert.ok(list(root).every((name) => /^lab \d+\.pdf$/.test(name)), list(root).join());
});

test('a locked file that was changed, cut short or locked elsewhere is refused, and stays', async (t) => {
  const { locker, put } = await computer(t);
  const file = put('film.mp4', crypto.randomBytes(2 * MIB + 50));
  await locker.lock(file);
  const whole = fs.readFileSync(`${file}.locked`);
  const flipped = Buffer.from(whole);
  flipped[MIB + 500] ^= 1;
  for (const bad of [flipped, whole.subarray(0, 32 + MIB + 16), whole.subarray(0, 32 + 2 * (MIB + 16)), whole.subarray(0, 20), Buffer.concat([whole, Buffer.alloc(20)])]) {
    fs.writeFileSync(`${file}.locked`, bad);
    await assert.rejects(locker.unlock(file), /damaged|did not lock/);
    assert.ok(fs.existsSync(`${file}.locked`) && !fs.existsSync(file));
  }
  fs.writeFileSync(`${file}.locked`, whole);
  const other = await computer(t);
  const moved = path.join(other.root, 'film.mp4');
  fs.copyFileSync(`${file}.locked`, `${moved}.locked`);
  await assert.rejects(other.locker.unlock(moved), /recovery code/);

  // With the code from the first computer it opens on the second, also after a restart, and the second keeps its own key.
  const [code] = await locker.codes();
  const [own] = await other.locker.codes();
  await other.locker.addCode(` ${code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o')} `);
  await other.make().unlock(moved);
  assert.equal(await locker.holds(file, sha(fs.readFileSync(moved))), true);
  assert.deepEqual(await other.locker.codes(), [own, code]);
});

test('a recovery code survives being typed by hand, and a mistake in it is noticed', () => {
  for (let n = 0; n < 200; n += 1) {
    const secret = crypto.randomBytes(16);
    const code = toCode(secret);
    assert.match(code, /^(?:[0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.deepEqual(fromCode(code), secret);
  }
  const code = toCode(Buffer.alloc(16, 7));
  for (const wrong of ['', 'hello', code.slice(1), `${code}A`, code.replace(/^./, (letter) => (letter === '5' ? '6' : '5')), code.replace(/^./, 'U')]) assert.throws(() => fromCode(wrong), /not a recovery code/);
});

test('nothing is locked with a key that was not kept, and a key that cannot be read is never replaced', async (t) => {
  const { saved, vault, make, locker } = await computer(t, { isOn: false });
  const forgetful = make({ vault: { load: async () => null, save: async () => {} } });
  await assert.rejects(forgetful.turnOn(), /nothing was locked/);
  assert.equal(forgetful.isOn(), false);
  const failing = make({ vault: { load: vault.load, save: async () => { throw new Error('no keychain'); } } });
  await assert.rejects(failing.turnOn(), /no keychain/);
  assert.equal(failing.isOn(), false);
  await locker.turnOn();
  const before = saved['file-lock.bin'];
  const unreadable = make({ vault: { load: async () => { throw new Error('The system keychain is locked.'); }, save: vault.save } });
  await assert.rejects(unreadable.turnOn(), /keychain is locked/);
  assert.equal(saved['file-lock.bin'], before);
});

test('the redacted copy is kept up to date and never replaces a file of the student', async (t) => {
  const { root, locker, put } = await computer(t);
  const file = put('Lab.pdf', SECRET);
  const twin = put('Lab.docx', SECRET);
  put('Lab (redacted).txt', 'my own notes');
  assert.equal(await locker.lock(file), true);
  await locker.lock(twin);
  assert.equal(await locker.lock(file, 'one [Student 1]'), false);
  assert.equal(await locker.lock(file, 'two [Student 1]'), false);
  await locker.keepCopy(twin, 'three');
  assert.deepEqual(list(root), ['Lab (redacted 2).txt', 'Lab (redacted 3).txt', 'Lab (redacted).txt', 'Lab.docx.locked', 'Lab.pdf.locked']);
  assert.match(fs.readFileSync(path.join(root, 'Lab (redacted 2).txt'), 'utf8'), /^Redacted copy made by Avenue Sync .*\n\ntwo \[Student 1\]\n$/);
  put('Lab.pdf', 'another file');
  assert.deepEqual(await locker.unlockAll(), { done: 1, failed: ['Lab.pdf: There is already another Lab.pdf in that folder.'] });
  assert.equal(locker.isOn(), false);
  assert.deepEqual(list(root), ['Lab (redacted 2).txt', 'Lab (redacted).txt', 'Lab.docx', 'Lab.pdf', 'Lab.pdf.locked']);
  assert.equal(fs.readFileSync(path.join(root, 'Lab (redacted).txt'), 'utf8'), 'my own notes');
});

test('a copy opened for reading goes away once its program lets go of it', async (t) => {
  let time = 0;
  let inUse = true;
  const { scratch, locker, put } = await computer(t, { now: () => time, held: async () => inUse });
  const file = put('Lab.pdf', SECRET);
  await locker.lock(file);
  const copy = await locker.show(file);
  assert.equal(fs.readFileSync(copy, 'utf8'), SECRET);
  if (process.platform !== 'win32') assert.equal(fs.statSync(copy).mode & 0o777, 0o400);
  inUse = false;
  await locker.sweep();
  assert.ok(fs.existsSync(copy), 'the program may still be starting');
  time = 2 * 60 * 1000;
  inUse = true;
  await locker.sweep();
  assert.ok(fs.existsSync(copy));
  inUse = null;
  await locker.sweep();
  assert.ok(fs.existsSync(copy), 'nobody can say whether it is open');
  inUse = false;
  await locker.sweep();
  assert.deepEqual(fs.readdirSync(scratch), []);
  assert.ok(fs.existsSync(`${file}.locked`));
});

// ---- With a sync ----

const TOPICS = { 10: 'Team.txt', 11: 'Clean.txt', 12: 'Model.zip', 13: 'Hidden.html' };
const BODIES = { 10: `Our group is ${SECRET}.`, 11: 'Newton found three laws of motion.', 12: 'PK invented bytes', 13: `<p>Newton found three laws.</p><!-- by ${SECRET} -->` };
function avenueWith(bodies, news) {
  return async (url) => {
    const { pathname } = new URL(url);
    const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
    if (pathname.endsWith('/enrollments/myenrollments/')) return json({ Items: [{ OrgUnit: { Id: 100, Name: 'DEMO 1A03: Widgets' }, Access: { IsActive: true } }], PagingInfo: { HasMoreItems: false } });
    if (pathname.endsWith('/100/content/root/')) return json([{ Id: 1, Title: 'Week 1', Type: 0 }]);
    if (pathname.endsWith('/100/content/modules/1/structure/')) return json(Object.keys(bodies).map((id) => ({ Id: Number(id), Title: TOPICS[id], Type: 1, TopicType: 1, Url: `/content/enforced/100/${TOPICS[id]}`, LastModifiedDate: '2026-09-01T00:00:00Z' })));
    if (news && pathname.endsWith('/100/overview')) return json({ Description: { Text: '', Html: news }, HasAttachment: false });
    const id = pathname.match(/\/(\d+)\/DirectFileTopicDownload$/)?.[1];
    return bodies[id] ? new Response(bodies[id], { headers: { 'content-type': id === '13' ? 'text/html' : 'text/plain' } }) : new Response('', { status: 404 });
  };
}

test('a sync puts a file with personal details in the folder only when it is locked, and knows it again', async (t) => {
  const box = await computer(t);
  const { dir, root, locker, vault } = box;
  const texts = createTextStore(path.join(dir, 'cache'), async () => Buffer.alloc(32, 7), undefined, locker);
  const privacy = createPrivacy({
    vault, courses: () => [{ orgUnitId: '100', code: 'DEMO 1A03' }], loadCourses: async () => [], ownUser: () => 'riversa1', root: () => root, copies: path.join(dir, 'copies'), textOf: texts.textOf, withPlain: locker.withPlain,
    fetchClassList: async () => ({ people: [['1', 'Alex', 'Rivers', 'Alex Rivers', 'riversa1', 'Student'], ['2', 'Quillon', 'Zarnecki', SECRET, 'zarneckq', 'Student']] }),
  });
  const readable = () => list(root).filter((name) => fs.readFileSync(path.join(root, name)).includes('Zarnecki'));
  const asked = [];
  const guard = {
    incoming: locker.incoming, seal: locker.seal, keepCopy: locker.keepCopy,
    check: async (entry, at) => { asked.push(entry.id); assert.ok(!at.startsWith(root)); assert.deepEqual(readable(), [], 'nothing readable is in the folder while it is checked'); return privacy.inspect(entry, at); },
  };
  const pass = async (fetchFn, more = {}) => avenue.runAvenueSync({ fetchFn, sleep: async () => {}, root, manifestFile: path.join(dir, 'm.json'), locker, guard, index: await buildIndex(root), ...more });

  const first = await pass(avenueWith(BODIES, `<p>Thanks to ${SECRET}</p>`));
  assert.deepEqual([first.downloaded, first.failed], [5, 0]);
  const names = list(root);
  const has = (pattern) => names.filter((name) => pattern.test(name)).length;
  assert.deepEqual(readable(), []);
  assert.deepEqual([has(/Team\.txt\.locked$/), has(/Team \(redacted\)\.txt$/), has(/Clean\.txt$/), has(/Model\.zip\.locked$/), has(/Model \(redacted/), has(/Hidden\.html\.locked$/), has(/verview.*\.locked$/), has(/\.part$/)], [1, 1, 1, 1, 0, 1, 1, 0], names.join('\n'));
  assert.match(fs.readFileSync(path.join(root, names.find((name) => /Team \(redacted/.test(name))), 'utf8'), /Our group is \[Student 1\]\./);
  assert.deepEqual(fs.readdirSync(box.scratch), []);

  // Nothing is downloaded again, not even with an empty ledger.
  assert.equal((await pass(avenueWith(BODIES, `<p>Thanks to ${SECRET}</p>`))).downloaded, 0);
  fs.renameSync(path.join(dir, 'm.json'), path.join(dir, 'old.json'));
  const again = await pass(avenueWith(BODIES, `<p>Thanks to ${SECRET}</p>`));
  assert.deepEqual([again.downloaded, again.adopted], [0, 5]);
  assert.deepEqual(list(root), names);

  // A page that changes stays one file, in whichever form its new text needs.
  await pass(avenueWith(BODIES, '<p>Thanks to everyone</p>'));
  const overview = () => list(root).filter((name) => /verview/.test(name));
  assert.deepEqual(overview().filter((name) => /locked|redacted/.test(name)), []);
  assert.equal(overview().length, 1);
  await pass(avenueWith(BODIES, `<p>Thanks again to ${SECRET}</p>`));
  assert.deepEqual(readable(), []);
  assert.equal(overview().length, 2, 'the locked page and its redacted copy');

  // Unlocked, each file is what Avenue sent.
  assert.deepEqual((await locker.unlockAll()).failed, []);
  for (const [id, name] of Object.entries(TOPICS)) assert.equal(fs.readFileSync(path.join(root, list(root).find((one) => one.endsWith(name))), 'utf8'), BODIES[id]);
  assert.ok(!list(root).some((name) => /locked|redacted/.test(name)));
  assert.ok(asked.length >= 7);

  // When the check fails, nothing is kept.
  const second = await computer(t);
  const refused = await avenue.runAvenueSync({ fetchFn: avenueWith(BODIES), sleep: async () => {}, root: second.root, manifestFile: path.join(second.dir, 'm.json'), locker: second.locker, guard: { ...guard, incoming: second.locker.incoming, check: async () => { throw new Error('no class list'); } } });
  assert.equal(refused.failed, 4);
  assert.deepEqual([list(second.root), fs.readdirSync(second.scratch)], [[], []]);
  assert.equal(plainPath('a/Lab.pdf.locked'), 'a/Lab.pdf');
});
