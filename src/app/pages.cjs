'use strict';

// Reads or saves anything on Avenue by its address: a D2L page, an API route, or a file behind a link. This is what
// covers the parts of D2L that have no command of their own.
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { checkAddress, courseOf, refusal } = require('../sync/avenue/reach.cjs');
const extractor = require('./extract.cjs');

const KEEP_MS = 5 * 60 * 1000;
const KEEP_PAGES = 30;
const MAX_JSON = 20 * 1024 * 1024;
const MAX_READ_FILE = 60 * 1024 * 1024;
const SAVED_FOLDER = 'Saved from Avenue';

const typeOf = (response) => (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
const isPage = (type) => type === 'text/html' || type === 'application/xhtml+xml';

// The name Avenue gives a file, else the last part of its address.
function fileName(response, address) {
  const header = response.headers.get('content-disposition') || '';
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
  const raw = star ? decode(star[1]) : plain ? decode(plain[1]) : decode(new URL(address).pathname.split('/').filter(Boolean).pop() || 'file');
  return raw.trim() || 'file';
}

async function limitedText(response, limit) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    size += value.length;
    if (size > limit) { await reader.cancel().catch(() => {}); throw new Error('That answer is too large to read. Use save instead.'); }
    chunks.push(Buffer.from(value));
  }
}

const statusProblem = (status) => (status === 403 ? 'Avenue does not let your account open that (403).'
  : status === 404 ? 'There is nothing at that address (404).' : `Avenue answered ${status}.`);

// A video's own address, which its player is handed for a short while. It is on D2L's media host, not on Avenue.
const MEDIA_HOST = /^content\.[a-z0-9-]+\.content-service\.brightspace\.com$/;
const isMediaAddress = (value) => {
  try { const url = new URL(value); return url.protocol === 'https:' && MEDIA_HOST.test(url.hostname); } catch { return false; }
};
const mediaOn = (seen) => seen.links.find((link) => isMediaAddress(link.url))?.url;

// fetchAvenue(url, init) is the signed-in session (it throws when the session ended); reader opens pages;
// store({ course, name, body }) puts a response or a text in the download folder; scratch is a folder for short-lived copies.
// fetchMedia(url, init) asks the media host, without Avenue's cookies.
// clean({ url, title, text }) hides personal details before a page is kept or cut into pieces.
function createPages({ fetchAvenue, fetchMedia, reader, store, scratch, clean, now = Date.now }) {
  let kept = new Map();

  async function open(address) {
    const response = await fetchAvenue(address, { mayFollow: (next) => !refusal(next) });
    if (response.status >= 300 && response.status < 400) {
      const reason = refusal(response.url);
      return { leadsTo: response.url, reason };
    }
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(statusProblem(response.status)); }
    return { response, type: typeOf(response), url: response.url || address };
  }

  // A document behind a link is read from a copy that is removed straight away.
  async function textOfFile(response, name) {
    if (!extractor.canRead(name)) { await response.body?.cancel().catch(() => {}); return null; }
    if (Number(response.headers.get('content-length')) > MAX_READ_FILE) { await response.body?.cancel().catch(() => {}); return null; }
    await fsp.mkdir(scratch, { recursive: true, mode: 0o700 });
    const file = path.join(scratch, `${crypto.randomUUID()}${path.extname(name).toLowerCase()}`);
    try {
      await fsp.writeFile(file, Buffer.from(await response.arrayBuffer()), { mode: 0o600, flag: 'wx' });
      return (await extractor.extract(file)).text;
    } finally { await fsp.rm(file, { force: true }); }
  }

  async function load(address) {
    const opened = await open(address);
    if (opened.leadsTo) return { url: address, title: 'A link that leaves Avenue', kind: 'link', text: `This address leads to ${opened.leadsTo}`, links: [{ text: 'Where it leads', url: opened.leadsTo }], complete: true };
    const { response, type, url } = opened;
    if (type === 'application/json') {
      const raw = await limitedText(response, MAX_JSON);
      let text = raw;
      try { text = JSON.stringify(JSON.parse(raw), null, 1); } catch { /* shown as it came */ }
      return { url, title: new URL(url).pathname, kind: 'data', text, links: [], complete: true };
    }
    if (isPage(type)) {
      await response.body?.cancel().catch(() => {});
      return { kind: 'page', ...(await reader.read(url, (next) => !refusal(next))) };
    }
    const name = fileName(response, url);
    const text = await textOfFile(response, name);
    return { url, title: name, kind: 'file', text: text ?? `${name} cannot be read as text. Use save to download it.`, links: [], complete: text !== null };
  }

  // One copy answers every piece of a long page, so the pieces always fit together.
  async function page({ url, offset = 0, maxChars = 8000, fresh = false }) {
    const address = checkAddress(url);
    kept = new Map([...kept].filter(([, entry]) => now() - entry.at < KEEP_MS).slice(-KEEP_PAGES));
    const value = (!fresh && kept.get(address)?.value) || await load(address).then((loaded) => ({ ...loaded, ...clean(loaded) }));
    // A page caught while loading is answered once, so asking again looks again. Later pieces still need its text.
    if (value.complete || value.kind !== 'page' || extractor.slice(value.text, offset, maxChars).next !== null) kept.set(address, { at: now(), value });
    const { text, links, ...rest } = value;
    return { ...rest, ...extractor.slice(text, offset, maxChars), links: offset === 0 ? links : [] };
  }

  async function save({ url }) {
    const address = checkAddress(url);
    const opened = await open(address);
    if (opened.leadsTo) throw new Error(`That link leads outside what can be saved: ${opened.leadsTo}`);
    const { response, type } = opened;
    const course = courseOf(address);
    if (isPage(type) && !new URL(opened.url).pathname.startsWith('/content/')) {
      await response.body?.cancel().catch(() => {});
      const seen = await reader.read(opened.url, (next) => !refusal(next));
      const body = `${seen.title}\n${seen.url}\n${seen.complete ? '' : 'This page was still loading when it was saved.\n'}\n${seen.text}\n\nLinks\n${seen.links.map((link) => `${link.text || '(no text)'}: ${link.url}`).join('\n')}\n`;
      return { ...(await store({ course, name: `${seen.title || 'Avenue page'}.txt`, body })), complete: seen.complete };
    }
    const name = type === 'application/json' ? `${new URL(address).pathname.split('/').filter(Boolean).slice(-3).join(' ')}.json` : fileName(response, opened.url);
    return store({ course, name, body: response });
  }

  // The bytes of the video on this topic's page.
  async function openMedia(url) {
    // Asked for as a plain page first: that is where an ended session shows, and where it is signed in again.
    const opened = await open(checkAddress(url));
    if (opened.leadsTo) throw new Error(`The video's page leads to ${opened.leadsTo}`);
    await opened.response.body?.cancel().catch(() => {});
    const seen = await reader.read(opened.url, (next) => !refusal(next), (found) => Boolean(mediaOn(found)));
    const address = mediaOn(seen);
    if (!address) throw new Error('Avenue showed no player for this video');
    return fetchMedia(address, { mayFollow: isMediaAddress });
  }

  return { page, save, openMedia, forget: () => { kept = new Map(); } };
}

module.exports = { createPages, fileName, SAVED_FOLDER };
