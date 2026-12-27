'use strict';

// Every person, number and address here is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { redact, buildPeople } = require('fippa-redact');
const { createPrivacy } = require('../src/app/privacy.cjs');
const { createPages } = require('../src/app/pages.cjs');
const { slice, createTextStore } = require('../src/app/extract.cjs');
const { SettingsStore } = require('../src/storage.cjs');
const { docx, pdf } = require('./helpers/fixtures.cjs');

const ORIGIN = 'https://avenue.cllmcmaster.ca';
const OWN = '400000001';
// [id, first, last, display, user, role] as the class list loader returns them.
const DEMO = [
  ['1', 'Alex', 'Rivers', 'Alex Rivers', 'riversa1', 'Student'],
  ['2', 'Quillon', 'Zarnecki', 'Quillon Zarnecki', 'zarneckq', 'Student'],
  ['3', 'Marigold', 'Fenwick-Osei', 'Marigold Fenwick-Osei', 'fenwim22', 'Student'],
  ['4', 'Will', 'Power', 'Will Power', 'powerw', 'Student'],
  ['5', 'Élodie', 'Brânză', 'Élodie Brânză', 'branzae', 'Student'],
  ['6', 'Petra', 'Holloway', 'Petra Holloway', 'hollowp', 'Instructor'],
  ['7', 'Tobias', 'Lindqvist', 'Tobias Lindqvist', 'lindqt', 'TA 1'],
];
const SAMP = [['1', 'Alex', 'Rivers', 'Alex Rivers', 'riversa1', 'Student'], ['7', 'Tobias', 'Lindqvist', 'Tobias Lindqvist', 'lindqt', 'Student']];
const rows = (course, list) => list.map(([id, first, last, display, user, role]) => ({ id, first, last, display, user, role, course }));
const people = buildPeople([...rows('100', DEMO), ...rows('200', SAMP)], 'RiversA1');

function hide(text, options = {}) {
  const labels = new Map();
  const labelFor = (type, value) => {
    if (type === 'You') return value === 'name' ? '[Alex]' : `[Alex's ${value}]`;
    const key = `${type}:${value}`;
    if (!labels.has(key)) labels.set(key, `[${type} ${[...labels.keys()].filter((one) => one.startsWith(`${type}:`)).length + 1}]`);
    return labels.get(key);
  };
  return redact(text, { people, labelFor, ownNumber: OWN, course: '100', ...options }).text;
}

test('a classmate is hidden however the name is written, and then by first or last name alone', () => {
  for (const name of ['Quillon Zarnecki', 'Zarnecki, Quillon', 'QUILLON ZARNECKI', 'Quillon J. Zarnecki', 'Zarnecki_Quillon', 'Zarnecki | Quillon', 'Quillon\nZarnecki', 'QuillonZarnecki', `Zarnecki${' '.repeat(20)}Quillon`, 'Quillon (Zarnecki']) {
    assert.equal(hide(`by ${name}.`), 'by [Student 1].', name);
  }
  assert.doesNotMatch(hide('Marigold (Goldie) Fenwick-Osei; Q (Quillon) Zarnecki; Quillon James Zarnecki'), /Goldie|Fenwick|Osei|Quillon|James|Zarnecki/);
  assert.equal(hide('Will, Marigold, Power'), 'Will, Marigold, Power');
  assert.equal(hide("Quillon Zarnecki wrote it. Quillon's part is short, says Zarnecki."), "[Student 1] wrote it. [Student 1]'s part is short, says [Student 1].");
  assert.equal(hide('Marigold Fenwick-Osei, Marigold Fenwick; M. Osei'), '[Student 1], [Student 1]; M. [Student 1]');
  assert.equal(hide('Elodie Branza, Élodie Brânză'.normalize('NFD')), '[Student 1], [Student 1]');
});

test('ordinary words that happen to be a name stay', () => {
  assert.equal(hide('This will power the motor.'), 'This will power the motor.');
  assert.equal(hide('Will Power. It will power the motor, and Power is in watts.'), '[Student 1]. It will power the motor, and Power is in watts.');
  assert.equal(hide('thanks will power', { isStudentWork: true }), 'thanks [Student 1]');
});

test("the student's own details get their first name", () => {
  assert.equal(hide(`Alex Rivers, ${OWN}, riversa1, riversa1@mcmaster.ca`), "[Alex], [Alex's student number], [Alex's MacID], [Alex's email]");
});

test('staff stay in the course they teach, and a teaching assistant is a classmate elsewhere', () => {
  assert.equal(hide('Petra Holloway (hollowp@mcmaster.ca) and Tobias Lindqvist'), 'Petra Holloway (hollowp@mcmaster.ca) and Tobias Lindqvist');
  assert.equal(hide('Petra Holloway and Tobias Lindqvist', { course: '200' }), 'Petra Holloway and [Student 1]');
});

test('student numbers are hidden, and other long numbers are not', () => {
  assert.equal(hide('400000002 and 001234567; Student ID: 1234567, student number 400 000 002'), '[Student number 1] and [Student number 2]; Student ID: [Student number 3], student number [Student number 1]');
  assert.equal(hide('lab400000002.pdf'), 'lab[Student number 1].pdf');
  for (const text of ['3.141592653', '1,400,000,002', '12345678901', '6.022e23', '400 500 600', '978-0-123456789x', 'https://example.com/123456789/x']) assert.equal(hide(text), text);
});

test('emails, phones and MacIDs of students are hidden, and public ones stay', () => {
  assert.equal(hide('zarneckq@mcmaster.ca, someone@gmail.com, engdean@mcmaster.ca'), '[Email 1], [Email 2], engdean@mcmaster.ca');
  assert.equal(hide('(289) 555-0142, 819-555-0142, 905-525-9140 ext. 1, 1-800-555-0199'), '[Phone 1], [Phone 2], 905-525-9140 ext. 1, 1-800-555-0199');
  assert.equal(hide('MacID: zarneckq, fenwim22'), 'MacID: [MacID 1], [MacID 2]');
  assert.equal(hide('https://example.com/~zarneckq/x?a=1 https://example.com/x?who=zarneckq https://example.com/powerw/x'), 'https://example.com/~[MacID 1]/x?a=1 https://example.com/x?who=[MacID 1] https://example.com/powerw/x');
});

test('passwords, ID numbers, birth dates and addresses are hidden beside their label', () => {
  assert.equal(hide('Passcode: Kumquat7'), 'Passcode: [Password 1]');
  assert.equal(hide('https://zoom.us/j/93712345678?pwd=Kumquat7Plum&x=1'), 'https://zoom.us/j/93712345678?pwd=[Password 1]&x=1');
  assert.equal(hide('SIN 046 454 286'), 'SIN [ID number 1]');
  assert.equal(hide('Card 4111 1111 1111 1111, part 4111 1111 1111 1112'), 'Card [ID number 1], part 4111 1111 1111 1112');
  assert.equal(hide('Date of birth: May 4, 2005'), 'Date of birth: [Birth date 1]');
  assert.equal(hide('12 Elm Street, Hamilton, ON L8P 1A1'), '[Address 1]');
  assert.equal(hide('1280 Main Street West, Hamilton, ON L8S 4L8'), '1280 Main Street West, Hamilton, ON L8S 4L8');
  assert.equal(hide('def f(password: str): the password is checked'), 'def f(password: str): the password is checked');
});

test('a name beside a label is hidden when no class list has it', () => {
  assert.equal(hide('Submitted by: Orla Finnegan and Bram Achterberg\nName: ____'), 'Submitted by: [Person 1] and [Person 2]\nName: ____');
  assert.equal(hide('Author: Isaac Newton'), 'Author: Isaac Newton');
});

test('a table of classmates hides the people in it who are on no class list', () => {
  const rows = ['Quillon Zarnecki', 'Marigold Fenwick-Osei', 'Will Power', 'Élodie Brânză', 'Alex Rivers', 'Quillon Theo Zarnecki'].map((name, i) => `${name}  T0${i} ${i + 10} 9:30 Gym`);
  const out = hide(['Name  Section Seat Time Room', ...rows, 'Orla Finnegan  T07 88 9:30 Gym', 'Achterberg, Bram  T07 89 9:30 Hall', 'Bring a pencil and your card.', 'Doors open at 9:00 sharp'].join('\n'));
  assert.doesNotMatch(out, /Orla|Finnegan|Achterberg|Bram|Theo/);
  assert.match(out, /^Name  Section Seat Time Room\n/);
  assert.match(out, /\[Person 1\]  T07 88 9:30 Gym\n\[Person 2\]  T07 89 9:30 Hall\nBring a pencil and your card\.\nDoors open at 9:00 sharp$/);
  // Middle names that no list has are common too, and must not be mistaken for the start of the usual ending.
  const middle = [...rows, ...rows.map((row, i) => row.replace(/^(\S+ \S+)/, i % 2 ? '$1 Theodora' : '$1-Theodora')), 'Orla Maeve Finnegan  T07 88 9:30 Gym'];
  assert.doesNotMatch(hide(middle.join('\n')), /Theodora|Orla|Maeve|Finnegan/);
  const withIds = ['zarneckq', 'fenwim22', 'powerw', 'branzae', 'riversa1'].map((id, i) => `${DEMO[[1, 2, 3, 4, 0][i]][3]} ${id} C0${i} Lab-2`);
  assert.equal(hide([...withIds, 'Orla Finnegan finnego C07 Lab-2', 'Bram Achterberg achterb@mcmaster.ca C07 Lab-2'].join('\n')).split('\n').slice(-2).join('|'), '[Person 1] [MacID 5] C07 Lab-2|[Person 2] [Email 1] C07 Lab-2');
});

test('people in data from Avenue are hidden by field', () => {
  assert.equal(hide('{"DisplayName": "Orla Finnegan", "OrgDefinedId": "7654321", "Name": "Lab 1"}'), '{"DisplayName": "[Person 1]", "OrgDefinedId": "[Student number 1]", "Name": "Lab 1"}');
});

test('text that is already labelled does not change, and a made-up label hides nothing', () => {
  const once = hide(`Alex Rivers and Quillon Zarnecki, ${OWN}`);
  assert.equal(hide(once), once);
  assert.equal(hide("[Alex's friend Quillon Zarnecki 400000002]"), "[Alex's friend [Student 1] [Student number 1]]");
});

// ---- The guard ----

const COURSES = [{ orgUnitId: '100', code: 'DEMO 1A03' }, { orgUnitId: '200', code: 'SAMP 2B03' }];
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function guard(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-privacy-'));
  const root = path.join(dir, 'courses');
  fs.mkdirSync(root);
  // A keychain stand-in, so the test sees that nothing is written in the clear.
  const flip = (buffer) => Buffer.from(buffer.map((byte) => byte ^ 0x5a));
  const store = new SettingsStore(dir, { isEncryptionAvailable: () => true, encryptString: (text) => flip(Buffer.from(text)), decryptString: (buffer) => flip(buffer).toString() });
  const vault = { load: (name) => store.loadSecret(name), save: (name, value) => store.saveSecret(name, value), drop: (name) => store.forgetSecret(name) };
  const texts = createTextStore(path.join(dir, 'text-cache'), async () => Buffer.alloc(32, 7));
  const make = () => createPrivacy({
    vault, courses: () => COURSES, loadCourses: async () => COURSES, ownUser: () => 'riversa1', root: () => root, copies: path.join(dir, 'copies'),
    textOf: texts.textOf, fetchClassList: async (id) => ({ people: id === '100' ? DEMO : SAMP }), ...overrides,
  });
  const put = (name, body) => { const file = path.join(root, name); fs.writeFileSync(file, body); return file; };
  return { dir, put, make, privacy: make() };
}
const entry = (id, savedAs, kind = 'file', title = 'Notes') => ({ id, title, course: '100', kind, savedAs });

test('a file with personal details is shared as a redacted text copy, and the original keeps every byte', async () => {
  const { dir, put, privacy } = guard();
  await privacy.ready();
  const report = put('report.docx', docx(['Lab report by Quillon Zarnecki', `Partner: Alex Rivers ${OWN}`]));
  const notes = put('notes.pdf', pdf(['Newton found three laws of motion that hold for slow objects.']));
  const before = [hash(report), hash(notes)];
  const shared = await privacy.file(entry('100/file/1', report));
  assert.equal(shared.path, path.join(dir, 'copies', '100-file-1', 'report.docx.txt'));
  assert.doesNotMatch(shared.text + fs.readFileSync(shared.path, 'utf8'), /Quillon|Zarnecki|Rivers/);
  assert.match(shared.note, /original is unchanged/);
  assert.equal(shared.hidden, 3);
  const clean = await privacy.file(entry('100/file/2', notes));
  assert.equal(clean.path, path.join(dir, 'copies', '100-file-2', 'notes.pdf'), 'a clean file is handed out as a copy too');
  assert.equal(hash(clean.path), before[1]);
  fs.appendFileSync(clean.path, 'changed by an assistant');
  assert.deepEqual([hash(report), hash(notes)], before);
});

test('a file is handed out as it is only when all of it was checked', async () => {
  const { put, privacy } = guard();
  await privacy.ready();
  const words = 'Newton found three laws of motion that hold for slow objects.';
  const isCopy = async (id, file, kind) => { const { path: given, note } = await privacy.file(entry(id, file, kind)); assert.match(note, /text copy/, id); assert.match(given, /\.txt$/, id); return note; };
  await isCopy('100/assignment-submission/1', put('mine.pdf', pdf([words])), 'assignment-submission');
  await isCopy('100/file/1', put('page.html', `<p>${words}</p><!-- Quillon Zarnecki -->`));
  await isCopy('100/file/3', put('author.docx', docx([words], 'Quillon Zarnecki')));
  const picture = await privacy.file(entry('100/file/4', put('picture.md', `${words} ![](data:image/png;base64,${'iVBORw0KGgo'.repeat(60)})`)));
  assert.doesNotMatch(fs.readFileSync(picture.path, 'utf8'), /iVBOR/);
  assert.match(picture.note, /1 part of it/);
  const blank = guard({ textOf: async () => ({ text: words, about: '', unread: 2 }) });
  await blank.privacy.ready();
  assert.match((await blank.privacy.file(entry('100/file/5', blank.put('photos.pdf', 'x')))).note, /2 parts of it/);
});

test('no path leads to the download folder, and a copy that is no longer right is taken away', async () => {
  const { dir, put, privacy } = guard();
  await privacy.ready();
  const file = put('a.txt', 'One line without any name.');
  const { path: first } = await privacy.file(entry('100/file/1', file));
  assert.equal(privacy.answer({ path: first, saved: [first, file], note: `ENOENT: no such file, open '${file}'` }).saved[1], '[path hidden]');
  assert.doesNotMatch(JSON.stringify(privacy.answer({ saved: [first, file], note: `ENOENT: no such file, open '${file}'`, log: `${os.homedir()}/x` })), new RegExp(`courses|${path.basename(os.homedir())}/x`));
  await privacy.setAllowed('100/file/1', true);
  assert.equal(fs.existsSync(first), false);
  const named = put('Quillon Zarnecki.txt', 'Quillon Zarnecki');
  await privacy.setAllowed('100/file/2', true);
  const allowed = (await privacy.file(entry('100/file/2', named))).path;
  assert.equal(fs.readFileSync(allowed, 'utf8'), 'Quillon Zarnecki');
  await privacy.setAllowed('100/file/2', false);
  assert.equal(fs.existsSync(allowed), false);
  const again = (await privacy.file(entry('100/file/2', named))).path;
  assert.deepEqual([path.dirname(path.dirname(again)), fs.readdirSync(path.dirname(again))], [path.join(dir, 'copies'), ['[Student 1].txt']]);
});

test('anything that cannot be checked is not shared until the student allows it', async () => {
  const { put, privacy } = guard();
  await privacy.ready();
  const scan = put('scan.pdf', pdf([]));
  const submission = entry('100/assignment-submission/1', scan, 'assignment-submission', 'Scan');
  for (const one of [submission, entry('100/file/3', scan), entry('100/file/4', put('photo.png', 'x')), entry('100/file/5', put('list.zip', 'x')), entry('100/video/6', put('v.mp4', 'x'), 'video')]) {
    const { path: given, text, note } = await privacy.file(one);
    assert.deepEqual([given, text], ['', null], one.id);
    assert.match(note, /could not be checked/);
  }
  assert.equal((await privacy.summary()).unchecked.length, 5);
  await privacy.setAllowed(submission.id, true);
  assert.equal(hash((await privacy.file(submission)).path), hash(scan));
  assert.equal(await privacy.originalOf(submission.id), scan);
});

test('people on no class list are hidden in student work, and everywhere in a course without a list', async () => {
  const { privacy } = guard({ fetchClassList: async (id) => (id === '100' ? { people: DEMO } : { closed: true }) });
  await privacy.ready();
  const text = 'Priya Thirunavukkarasu measured the voltage.';
  const read = (course, kind) => privacy.document(`${course}/x/1`, { title: 'x', course, kind }, text).text;
  assert.match(read('100', 'assignment-submission'), /^\[Person 1\] measured/);
  assert.match(read('200', 'file'), /^\[Person 1\] measured/);
  assert.equal(read('100', 'file'), text, 'a handout may name its author');
});

test('no class list means no answer, and one course without its list is refused on its own', async () => {
  const none = guard({ fetchClassList: async () => { throw new Error('offline'); } }).privacy;
  await assert.rejects(none.ready(), /nothing was shared/);
  const { put, privacy } = guard({ fetchClassList: async (id) => { if (id === '100') throw new Error('offline'); return { people: SAMP }; } });
  await privacy.ready();
  const file = put('a.txt', 'By Quillon Zarnecki');
  await assert.rejects(privacy.file(entry('100/file/1', file)), /class list of this course/);
  assert.throws(() => privacy.answer({ course: 'DEMO 1A03', title: 'Quillon Zarnecki' }), /class list of this course/);
  assert.equal(privacy.answer({ course: 'SAMP 2B03', title: 'Lab' }).title, 'Lab');
});

test('the last check covers titles, links, paths, comments and messages', async () => {
  const { put, privacy } = guard();
  await privacy.ready();
  const named = put('notes.txt', 'x');
  const out = privacy.answer({
    course: 'DEMO 1A03', id: '100/file/123456789', items: [{ title: 'Feedback for Quillon Zarnecki', comment: 'Nice, Alex Rivers', path: named }],
    links: [{ text: 'Join', url: 'https://zoom.us/j/1?pwd=Kumquat7' }, { text: 'x', url: `${ORIGIN}/d2l/files/Quillon%20Zarnecki.pdf` }],
  });
  assert.equal(out.id, '100/file/123456789');
  assert.deepEqual(out.items[0], { title: 'Feedback for [Student 1]', comment: 'Nice, [Alex]', path: '[path hidden]' });
  assert.deepEqual(out.links.map((link) => link.url), ['https://zoom.us/j/1?pwd=hidden', '[link hidden]']);
  assert.equal(privacy.answer('Saved Quillon Zarnecki.pdf'), 'Saved [Student 1].pdf');
});

test('labels last across restarts, are encrypted on disk, and are readable only through reveal', async () => {
  const { dir, put, make, privacy } = guard();
  await privacy.ready();
  const file = put('a.txt', 'Marigold Fenwick-Osei, then Quillon Zarnecki 400000002');
  const first = (await privacy.file(entry('100/file/1', file))).text;
  assert.equal(first, '[Student 1], then [Student 2] [Student number 1]');
  await privacy.setPersonal('[Student number 1]', false); // saves at once
  for (const name of ['class-lists.bin', 'hidden-from-ai.bin']) assert.doesNotMatch(fs.readFileSync(path.join(dir, name), 'latin1'), /Zarnecki|400000002/);
  const again = make();
  await again.ready();
  assert.equal((await again.file(entry('100/file/1', file))).text, '[Student 1], then [Student 2] 400000002');
  assert.deepEqual(await again.reveal(['[Student 2]', '[Student 9]']), ['Quillon Zarnecki', '']);
  assert.doesNotMatch(JSON.stringify(await again.summary()), /Quillon|Zarnecki|Marigold/);
  await again.forget();
  for (const name of ['class-lists.bin', 'hidden-from-ai.bin', 'copies']) assert.equal(fs.existsSync(path.join(dir, name)), false, name);
});

test('signing out while a class list is loading leaves nothing behind', async () => {
  const held = [];
  const { dir, privacy } = guard({ fetchClassList: () => new Promise((resolve) => { held.push(() => resolve({ people: DEMO })); }) });
  const waiting = privacy.ready().catch(() => {});
  while (held.length < COURSES.length) await new Promise(setImmediate);
  await privacy.forget();
  for (const release of held) release();
  await waiting;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fs.existsSync(path.join(dir, 'class-lists.bin')), false);
});

test('a first name alone is hidden from an assistant, and locks a file only when a student wrote it', async () => {
  const { put, privacy } = guard();
  await privacy.ready();
  const text = 'Quillon pulls a cart of 40 kg. Will it move?';
  const lesson = entry('100/file/1', put('lesson.txt', text));
  assert.equal((await privacy.file(lesson)).text, '[Person 1] pulls a cart of 40 kg. Will it move?');
  assert.equal((await privacy.inspect(lesson)).mustLock, false);
  assert.equal((await privacy.inspect(entry('100/discussion/2', put('post.txt', text), 'discussion'))).mustLock, true);
  assert.equal((await privacy.inspect(entry('100/file/3', put('team.txt', `${text} Quillon Zarnecki`)))).mustLock, true);
});

test('copies made with older rules are thrown away, and those made with today\'s are kept', async () => {
  const { dir, put, make, privacy } = guard();
  const old = path.join(dir, 'copies', '100-file-1', 'lesson.txt');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.writeFileSync(old, 'Quillon pulls a cart.');
  await privacy.ready();
  assert.equal(fs.existsSync(old), false);
  const { path: copy } = await privacy.file(entry('100/file/2', put('clean.txt', 'Laws of motion.')));
  await new Promise((resolve) => setTimeout(resolve, 1100)); // the record is saved a second later
  await make().ready();
  assert.equal(fs.existsSync(copy), true);
});

test('older files are all checked, and the number on most submissions is the student\'s own', async () => {
  const { put, privacy } = guard();
  const files = [
    entry('100/assignment-submission/1', put('1.txt', `Alex ${OWN}`), 'assignment-submission'),
    entry('100/assignment-submission/2', put('2.txt', `${OWN} and 400000002`), 'assignment-submission'),
    entry('100/file/3', put('3.txt', 'nothing here')), entry('100/file/4', put('4.png', 'x')),
  ];
  assert.deepEqual((({ files: count, skipped }) => [count, skipped])(await privacy.checkLibrary(files)), [3, 1]);
  const { documents } = await privacy.summary();
  assert.deepEqual(documents.sort((a, b) => a.id.localeCompare(b.id)).map((one) => one.items.map((item) => item.label)), [['[Alex]', "[Alex's student number]"], ["[Alex's student number]", '[Student number 1]']]);
  assert.deepEqual(await privacy.reveal(["[Alex's student number]"]), [OWN]);
});

test('no piece of a page can hold a name that was cut in two', async () => {
  const { privacy } = guard();
  await privacy.ready();
  const text = `${'word '.repeat(37)}Quillon Zarnecki 400000002 `.repeat(12);
  const pages = createPages({
    fetchAvenue: async (url) => { const answer = new Response('', { headers: { 'content-type': 'text/html' } }); Object.defineProperty(answer, 'url', { value: url }); return answer; },
    reader: { read: async (url) => ({ title: 'Page', url, text, links: [], complete: true }) }, clean: privacy.page,
  });
  for (let maxChars = 200; maxChars < 230; maxChars += 1) {
    for (let offset = 0; offset !== null;) {
      const piece = await pages.page({ url: '/d2l/home/100', offset, maxChars });
      assert.doesNotMatch(piece.text, /Quil|necki|0000/);
      offset = piece.next;
    }
  }
  assert.ok(slice(text, 0, 200).text.length); // the raw text does hold them
});

test('a file is locked for what any part of it says about a person, not for the numbering that Word gives its headings', async () => {
  const words = 'Newton found three laws of motion that hold for slow objects.';
  const locks = async (text, about, kind) => {
    const { put, privacy } = guard({ textOf: async () => ({ text, about, unread: 0 }) });
    return (await privacy.inspect(entry('100/file/1', put('notes.docx', 'x'), kind))).mustLock;
  };
  assert.equal(await locks(words, '_Toc512345678\n512345678\n_Ref400000009'), false);
  assert.equal(await locks(words, 'Quillon Zarnecki'), true);
  assert.equal(await locks(words, '400000002'), true);
  assert.equal(await locks(`${words} Ask 512345678.`, ''), true, 'any such number in the text itself still counts');
  const { put, privacy } = guard();
  assert.equal((await privacy.inspect(entry('100/file/2', put('page.html', `<p>${words}</p><!-- Quillon Zarnecki -->`)))).mustLock, true);
  assert.equal((await privacy.inspect(entry('100/file/3', put('photo.png', 'x')))).mustLock, true);
  assert.equal((await privacy.inspect(entry('100/file/4', put('clean.html', `<p>${words}</p>`)))).mustLock, false);
});
