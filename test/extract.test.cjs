'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { canRead, extract, htmlToText, createTextStore, slice, findLines } = require('../src/app/extract.cjs');
const { wordMatcher } = require('../src/sync/avenue/catalog.cjs');
const { docx, pdf } = require('./helpers/fixtures.cjs');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-extract-'));
const put = (dir, name, content) => { const file = path.join(dir, name); fs.writeFileSync(file, content); return file; };

test('a PDF yields its text', async () => {
  const file = put(temp(), 'DEMO 1A03 syllabus.pdf', pdf(['DEMO 1A03 course outline', 'Midterm on October 22']));
  const text = await extract(file);
  assert.match(text, /course outline/);
  assert.match(text, /Midterm on October 22/);
});

test('a DOCX yields its paragraphs', async () => {
  const file = put(temp(), 'notes.docx', docx(['Lab 2 handout', 'Bring a calculator & goggles']));
  const text = await extract(file);
  assert.match(text, /Lab 2 handout/);
  assert.match(text, /calculator & goggles/);
});

test('HTML keeps the words and drops tags, scripts and entities', () => {
  const text = htmlToText('<p>Test 1 is <b>moved</b> to Friday&nbsp;at 7 &amp; 8</p><script>alert(1)</script><p>Room &#65;</p>');
  assert.equal(text, 'Test 1 is moved to Friday at 7 & 8\nRoom A');
});

test('an unreadable type says so and names the file', async () => {
  const file = put(temp(), 'picture.png', 'x');
  assert.equal(canRead(file), false);
  await assert.rejects(() => extract(file), /Cannot read \.png files as text/);
});

test('the text store extracts once, then answers from its cache', async () => {
  const dir = temp();
  const file = put(dir, 'a.txt', 'first line\nsecond line');
  const store = createTextStore(path.join(dir, 'cache'));
  assert.deepEqual(await store.textOf(file), { text: 'first line\nsecond line', cached: false });
  assert.equal((await store.textOf(file)).cached, true);
  fs.writeFileSync(file, 'changed text');
  const again = await store.textOf(file);
  assert.equal(again.text, 'changed text');
  assert.equal(again.cached, false);
});

test('slice pages through text and reports where to continue', () => {
  const text = 'abcdefghij';
  assert.deepEqual(slice(text, 0, 4), { text: 'abcd', chars: 10, offset: 0, next: 4 });
  assert.deepEqual(slice(text, 8, 4), { text: 'ij', chars: 10, offset: 8, next: null });
  assert.equal(slice(text, 99, 4).text, '');
});

test('findLines needs every word on one line and cuts a snippet', () => {
  const text = 'Welcome\nThe midterm is on Oct 22 in room 1\nmidterm only\nExam: Oct 22';
  const words = ['midterm', 'oct'];
  const hits = findLines(text, wordMatcher(words), words, 5);
  assert.equal(hits.length, 1);
  assert.match(hits[0].snippet, /midterm is on Oct 22/);
  assert.equal(text.slice(hits[0].at, hits[0].at + 7), 'midterm');
});

test('a file that cannot be parsed is reported without crashing the caller, and the PDF path runs in a child process', async () => {
  const dir = temp();
  const file = put(dir, 'broken.pdf', 'this is not a pdf');
  await assert.rejects(() => extract(file));
  const good = put(dir, 'ok.pdf', pdf(['Child process line']));
  assert.match(await extract(good), /Child process line/);
});
