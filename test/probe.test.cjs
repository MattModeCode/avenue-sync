'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, probeUrl, isLoginUrl } = require('../src/session/probe.cjs');

const ok = { status: 200, url: 'https://avenue.cllmcmaster.ca/d2l/api/lp/1.63/users/whoami', contentType: 'application/json', body: '{"Identifier":"1","UniqueName":"x"}' };

test('the probe asks the smallest Avenue API call that needs a session', () => {
  assert.match(probeUrl('avenue'), /users\/whoami$/);
  assert.throws(() => probeUrl('echo'), /No session check/);
});

test('signed in only on the API answering with the user', () => {
  assert.equal(classify('avenue', ok), 'signed-in');
  assert.equal(classify('avenue', { ...ok, body: '{}' }), 'unknown');
  assert.equal(classify('avenue', { ...ok, url: 'https://example.com/d2l/api/x' }), 'unknown');
});

test('signed out on a refusal, a sign-in hop or a sign-in form', () => {
  assert.equal(classify('avenue', { ...ok, status: 401 }), 'signed-out');
  assert.equal(classify('avenue', { ...ok, url: 'https://login.microsoftonline.com/x' }), 'signed-out');
  assert.equal(classify('avenue', { ...ok, contentType: 'text/html', body: '<input name="loginfmt">' }), 'signed-out');
  assert.ok(isLoginUrl('https://avenue.mcmaster.ca/login.php?x=1'));
});

test('an outage or a surprise page is unknown, never a reason to sign in again', () => {
  assert.equal(classify('avenue', { ...ok, status: 503 }), 'unknown');
  assert.equal(classify('avenue', { error: 'offline' }), 'unknown');
  assert.equal(classify('avenue', { ...ok, contentType: 'text/html', body: '<p>maintenance</p>' }), 'unknown');
});
