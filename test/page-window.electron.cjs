'use strict';

// Runs in Electron (npm run test:electron): the page window against an invented Avenue answered in-process.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');
const { createHiddenBrowser } = require('../src/hidden-browser.cjs');
const { createPageReader } = require('../src/page-reader.cjs');
const { refusal, ORIGIN } = require('../src/sync/avenue/reach.cjs');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-page-window-')));
const html = (body) => new Response(`<!doctype html><title>T</title><body>${body}`, { headers: { 'content-type': 'text/html' } });
const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const asked = [];
const PAGES = {
  '/d2l/plain': () => html('<p>Hello <a href="/d2l/next">next</a></p>'),
  // The text stands still for seconds while the content is on its way.
  '/d2l/slow': () => html('<p>Navbar</p><div id="c"></div><script>fetch("/d2l/data").then((r) => r.text()).then((t) => { c.textContent = t; });</script>'),
  '/d2l/data': () => later(3500, new Response('The late content')),
  '/d2l/tool': () => html('<p>Lesson</p><iframe src="/d2l/le/lti/1/toolLaunch/2"></iframe><iframe src="/d2l/inner"></iframe><form id="f" method="post" target="p" action="/d2l/post"></form><iframe name="p"></iframe><script>f.submit()</script>'),
  '/d2l/stuck': () => html('<p>Navbar</p><script>fetch("/d2l/never")</script>'),
  '/d2l/never': () => new Promise(() => {}),
  '/d2l/objects': () => html('<p>Lesson</p><object data="/d2l/le/lti/1/toolLaunch/3"></object><embed src="/d2l/le/lti/1/toolLaunch/4"><object data="/d2l/inner"></object>'),
  '/d2l/popup': () => html('<p>Still here</p><form id="f" target="_blank" action="/d2l/inner"></form><script>f.submit(); open("/d2l/inner")</script>'),
  '/d2l/broken': () => Response.error(),
  '/d2l/inner': () => html('<p>Inside</p>'),
  '/d2l/away': () => new Response(null, { status: 302, headers: { location: '/d2l/login' } }),
  '/d2l/silent': () => new Promise(() => {}),
};

app.whenReady().then(async () => {
  const partition = 'page-window-test';
  session.fromPartition(partition).protocol.handle('https', (request) => {
    const { pathname } = new URL(request.url);
    asked.push(`${request.method} ${pathname}`);
    return PAGES[pathname]?.() || new Response('', { status: 404 });
  });
  const hidden = createHiddenBrowser({ BrowserWindow, session });
  const allows = (url) => !refusal(url);
  const reader = createPageReader({ openWindow: (rule) => hidden.createPageWindow(partition, rule), loadMs: 3000 });
  const read = (address) => reader.read(ORIGIN + address, allows);

  const plain = await read('/d2l/plain');
  assert.deepEqual([plain.text, plain.complete, plain.links], ['Hello next', true, [{ text: 'next', url: `${ORIGIN}/d2l/next` }]]);

  const slow = await read('/d2l/slow');
  assert.match(slow.text, /The late content/);
  assert.equal(slow.complete, true);

  const tool = await read('/d2l/tool');
  assert.match(tool.text, /Lesson[\s\S]*Inside/);
  assert.ok(!asked.some((line) => line.includes('/lti/')), 'a frame must not launch a tool');
  assert.ok(!asked.some((line) => line.startsWith('POST')), 'a frame must not submit a form');

  const objects = await read('/d2l/objects');
  assert.match(objects.text, /Lesson/);
  assert.ok(!asked.some((line) => line.includes('/lti/')), 'an object or embed must not launch a tool');

  const stuck = await read('/d2l/stuck');
  assert.deepEqual([stuck.text, stuck.complete], ['Navbar', false], 'a page still waiting for something is not complete');
  assert.equal((await read('/d2l/popup')).text, 'Still here', 'a page cannot replace itself through a new window');
  await assert.rejects(read('/d2l/broken'), /did not open/);

  await assert.rejects(read('/d2l/away'), /did not open/);
  assert.ok(!asked.includes('GET /d2l/login'));
  await assert.rejects(read('/d2l/silent'), /did not open|did not answer/);
  assert.equal((await read('/d2l/plain')).text, 'Hello next', 'a page that never answers must not block the next');
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  console.log('Page window tests passed.');
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
app.on('window-all-closed', () => {});
setTimeout(() => { console.error('Page window tests took too long.'); app.exit(1); }, 90 * 1000);
