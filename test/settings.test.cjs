'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const s = require('../src/app/settings.cjs');

const home = path.resolve('/home/student');
const documents = path.join(home, 'Documents');
const options = { home, documents };

test('defaults download into Documents/Avenue with automatic sync off and no course list', () => {
  const d = s.defaults(options);
  assert.equal(d.root, path.join(documents, 'Avenue'));
  assert.equal(d.autoSync, false);
  assert.deepEqual(d.courses, {});
  assert.ok(Object.values(d.kinds).every(Boolean));
});

test('a saved file validates to itself, and junk falls back to defaults', () => {
  const once = s.validate({ macId: 'smithj', autoSync: true, interval: 30, layout: 'mirror' }, options);
  assert.deepEqual(s.validate(once, options), once);
  assert.equal(s.validate('nope', options).autoSync, false);
});

test('only an explicit true turns automatic sync on', () => {
  assert.equal(s.validate({ autoSync: 'yes' }, options).autoSync, false);
  assert.equal(s.validate({ autoSync: true }, options).autoSync, true);
});

test('rejects a bad MacID, layout, interval and relative root', () => {
  assert.throws(() => s.validate({ macId: 'a@b.c' }, options), /MacID/);
  assert.throws(() => s.validate({ layout: 'x' }, options), /Layout/);
  assert.throws(() => s.validate({ interval: 5 }, options), /interval/);
  assert.throws(() => s.validate({ root: 'relative/path' }, options), /absolute/);
});

test('courses are keyed by Avenue id; bad keys are dropped and new ones default to enabled', () => {
  const v = s.validate({ courses: { 123: { enabled: false }, 'bad key': { enabled: false }, 456: {} } }, options);
  assert.deepEqual(Object.keys(v.courses), ['123', '456']);
  assert.equal(v.courses['123'].enabled, false);
  assert.equal(v.courses['456'].enabled, true);
  assert.deepEqual(s.courseSetting(v, '999'), { enabled: true, destination: '' });
});

test('a course folder must stay inside the download folder', () => {
  assert.throws(() => s.validate({ courses: { 1: { destination: '../elsewhere' } } }, options), /inside/);
  const v = s.validate({ courses: { 1: { destination: 'Year 1/Calc' } } }, options);
  assert.equal(v.courses['1'].destination, 'Year 1/Calc');
});

test('two enabled courses cannot share or nest a chosen folder', () => {
  assert.throws(() => s.validate({ courses: { 1: { destination: 'A' }, 2: { destination: 'A/B' } } }, options), /share or nest/);
  assert.doesNotThrow(() => s.validate({ courses: { 1: { destination: 'A' }, 2: { destination: 'A', enabled: false } } }, options));
});

test('the download folder cannot be the home folder or a drive root', () => {
  assert.throws(() => s.validate({ root: home }, options), /folder of its own/);
  assert.throws(() => s.validate({ root: path.parse(home).root }, options), /folder of its own/);
  assert.doesNotThrow(() => s.validate({ root: path.join(home, 'School') }, options));
});

test('the sorted layout asks the core to route files into course subfolders', () => {
  assert.equal(s.avenueOverrides(s.validate({}, options)).flattenIntoFirstYear, true);
  assert.equal(s.avenueOverrides(s.validate({ layout: 'mirror' }, options)).flattenIntoFirstYear, false);
});
