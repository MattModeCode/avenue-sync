'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionManager } = require('../src/session/session-manager.cjs');

const MS = 'https://login.microsoftonline.com/tenant/saml2';
const HOME = 'https://avenue.cllmcmaster.ca/d2l/home';

// One signed-out Avenue, a clock, and a sign-in window that shows `pages` in turn. `landing` is the page that signs in.
function setup({ hour, pages }) {
  let clock = new Date(2026, 11, 16, hour, 30).getTime();
  let alive = false;
  const typed = [];
  let windows = 0;
  const manager = createSessionManager({
    fetchFn: async (_partition, url) => {
      const response = alive ? new Response('{"Identifier":"1"}', { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('', { status: 403 });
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
    now: () => clock, sleep: async (ms) => { clock += ms; }, setTimer: () => 0, clearTimer: () => {},
  });
  return { manager, typed, windows: () => windows, advance: (ms) => { clock += ms; } };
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
