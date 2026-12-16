'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionManager } = require('../src/session/session-manager.cjs');

const MS = 'https://login.microsoftonline.com/tenant/saml2';
const HOME = 'https://avenue.cllmcmaster.ca/d2l/home';

// One signed-out Avenue, a clock, and a sign-in window that shows `pages` in turn. `landing` is the page that signs in.
function setup({ hour, pages, backoff, server = { silent: false } }) {
  let clock = new Date(2026, 11, 16, hour, 30).getTime();
  let alive = false;
  const typed = [];
  let windows = 0;
  let saved = {};
  const manager = createSessionManager({
    fetchFn: async (_partition, url) => {
      const response = alive ? new Response('{"Identifier":"1"}', { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('', { status: server.silent && windows ? 503 : 403 });
      Object.defineProperty(response, 'url', { value: url });
      return response;
    },
    createHiddenWindow: () => {
      windows += 1;
      let index = 0;
      return {
        ready: Promise.resolve(), navigate: async () => {}, destroy() {}, isDestroyed: () => false,
        execute: async (fn, argument) => {
          if (fn.name !== 'inspectAuthPage') { typed.push(argument?.selector || argument); return true; }
          const page = pages[Math.min(index++, pages.length - 1)];
          if (page.url === HOME) alive = true;
          return page;
        },
      };
    },
    getCredentials: async () => ({ email: 'student@mcmaster.ca', password: 'pw' }),
    now: () => clock, sleep: async (ms) => { clock += ms; }, setTimer: () => 0, clearTimer: () => {}, backoff, saveBackoff: (entries) => { saved = entries; },
  });
  return { manager, typed, windows: () => windows, saved: () => saved, advance: (ms) => { clock += ms; } };
}

test('at night the saved Microsoft session signs in again without the password', async () => {
  const { manager, typed } = setup({ hour: 2, pages: [{ url: MS, kmsi: true }, { url: HOME }] });
  assert.equal(await manager.ensure('avenue', { automatic: true }), true);
  assert.ok(!typed.includes('input[name="passwd"]'));
});

test('at night a password page ends the try, nothing is typed, and it is not tried again until morning', async () => {
  const { manager, typed, windows, advance } = setup({ hour: 2, pages: [{ url: MS, msPassword: true }] });
  assert.equal(await manager.ensure('avenue', { automatic: true }), false);
  assert.deepEqual(typed, []);
  assert.match(manager.status('avenue').detail, /8:00/);
  advance(60 * 60 * 1000);
  assert.equal(await manager.ensure('avenue', { automatic: true }), false);
  assert.equal(windows(), 1);
});

test('by day, or when the person asks at night, the password is used', async () => {
  for (const [hour, automatic] of [[12, true], [2, false]]) {
    const { manager, typed } = setup({ hour, pages: [{ url: MS, msPassword: true }, { url: HOME }] });
    assert.equal(await manager.ensure('avenue', { automatic }), true, String(hour));
    assert.ok(typed.includes('input[name="passwd"]'));
  }
});

test('a restart at night does not earn another try', async () => {
  const pages = [{ url: MS, msPassword: true }];
  const first = setup({ hour: 2, pages });
  await first.manager.ensure('avenue', { automatic: true });
  await new Promise(setImmediate);
  const second = setup({ hour: 3, pages, backoff: first.saved() });
  assert.equal(await second.manager.ensure('avenue', { automatic: true }), false);
  assert.equal(second.windows(), 0);
});

test('an assistant asking again and again gets one sign-in, by night or by day', async () => {
  for (const hour of [2, 12]) {
    const { manager, typed, windows } = setup({ hour, pages: [{ url: MS, msPassword: true }, { url: MS, mfaNumber: '12', mfa: true }] });
    for (let i = 0; i < 3; i += 1) await manager.signInForPeer('avenue');
    assert.equal(windows(), 1, String(hour));
    assert.ok(typed.filter((value) => value === 'input[name="passwd"]').length <= (hour === 2 ? 0 : 1));
  }
});

test('an approval followed by no answer from Avenue waits before the phone is asked again', async () => {
  const server = { silent: true };
  const { manager, windows } = setup({ hour: 12, server, pages: [{ url: MS, msPassword: true }, { url: MS, mfaNumber: '12', mfa: true }] });
  assert.equal(await manager.signInForPeer('avenue'), false);
  server.silent = false;
  assert.equal(await manager.signInForPeer('avenue'), false);
  assert.equal(windows(), 1);
});
