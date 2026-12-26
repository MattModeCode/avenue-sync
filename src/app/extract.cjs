'use strict';

// Plain text out of a downloaded course file, so an assistant can read it without opening an app or guessing at
// binary formats. FIPPA Redact does the reading, in threads of its own. The result is kept on disk, encrypted and keyed by
// the file's path, size and modified time, so a second read (or a search over many files) costs nothing.
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const tool = require('fippa-redact');
const { version: READER } = require('fippa-redact/package.json');

const HTML = new Set(['.html', '.htm']);
const MAX_BYTES = 200 * 1024 * 1024;
const TIMEOUT_MS = 25 * 1000;
const THREADS = 4;
const IDLE_MS = 30 * 1000;

const { canRead } = tool;
const isHtml = (file) => HTML.has(path.extname(file).toLowerCase());
const htmlToText = (html) => tool.htmlToText(html).replace(/\n{3,}/g, '\n\n').trim();

// The links of a saved page, with addresses on Avenue made whole. Text alone would drop where they lead.
const LINK = /<(a|iframe|video|audio|source|embed)\b[^>]*?\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>(?:(?<=<a\b[^>]*>)([\s\S]*?)<\/a>)?/gi;
function htmlLinks(html, base = 'https://avenue.cllmcmaster.ca/') {
  const found = new Map();
  for (const [, , double, single, label = ''] of html.matchAll(LINK)) {
    const address = htmlToText(double ?? single ?? '');
    // A bare file name is relative to a folder this page does not name, so it is listed as written.
    let url = address;
    if (/^(https?:)?\//i.test(address)) { try { url = new URL(address, base).href; } catch { /* listed as written */ } }
    if (url && !/^(#|javascript:|data:)/i.test(url) && !found.has(url)) found.set(url, { text: htmlToText(label).replace(/\s+/g, ' ').slice(0, 200), url });
  }
  return [...found.values()];
}

// One huge or hostile file can freeze or crash its thread, never the app, which also serves the assistants.
let pool = null;
let reading = 0;
let idle = null;
async function read(file) {
  clearTimeout(idle);
  reading += 1;
  try {
    pool ||= tool.createPool({ size: THREADS, timeoutMs: TIMEOUT_MS }).catch((error) => { pool = null; throw error; });
    return await (await pool).call('read', { file, isThorough: true });
  } finally {
    reading -= 1;
    if (!reading) {
      idle = setTimeout(() => { const old = pool; pool = null; void old?.then((threads) => threads.close(), () => {}); }, IDLE_MS);
      idle.unref?.();
    }
  }
}

// { text, about, unread }: see readDocument in fippa-redact. No message names a folder, because assistants see them.
async function extract(file) {
  const kind = path.extname(file).toLowerCase();
  if (!canRead(file)) throw new Error(`Cannot read ${kind || 'this'} files as text.`);
  const { size } = await fsp.stat(file);
  if (size > MAX_BYTES) throw new Error(`This file is ${(size / 1048576).toFixed(0)} MB, too large to read as text.`);
  const { text, about, unread } = await read(file).catch((error) => { throw new Error(`This file cannot be read as text: ${error.message}.`); });
  return { text: text.replace(/\r\n?/g, '\n').trim(), about, unread };
}

// `cacheDirectory` is created on demand. getKey() gives the 32 bytes the cache is encrypted with; without it nothing is kept.
// `files` finds and opens a file that may be locked.
function createTextStore(directory, getKey, reader = READER, files = { where: async (file) => file, withPlain: (file, work) => work(file) }) {
  // A newer reader finds more in the same file, so nothing that an older one read is used again.
  const cacheDirectory = path.join(directory, reader);
  void fsp.readdir(directory).then((names) => Promise.all(names.filter((name) => name !== reader).map((name) => fsp.rm(path.join(directory, name), { recursive: true, force: true })))).catch(() => {});
  const inflight = new Map();
  const seal = (key, value) => {
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    return Buffer.concat([nonce, cipher.update(JSON.stringify(value), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  };
  const unseal = (key, bytes) => {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8'));
  };
  async function textOf(file) {
    const { size, mtimeMs } = await fsp.stat(await files.where(file));
    const name = crypto.createHash('sha1').update(`${file}|${size}|${mtimeMs}`).digest('hex');
    const cached = path.join(cacheDirectory, `${name}.bin`);
    const key = await getKey().catch(() => null);
    if (key) try { return { ...unseal(key, await fsp.readFile(cached)), cached: true }; } catch { /* not extracted yet, or with another key */ }
    if (!inflight.has(name)) {
      inflight.set(name, (async () => {
        const value = await files.withPlain(file, extract);
        if (key) {
          await fsp.mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
          await fsp.writeFile(`${cached}.tmp`, seal(key, value), { mode: 0o600 });
          await fsp.rename(`${cached}.tmp`, cached);
        }
        return value;
      })().finally(() => inflight.delete(name)));
    }
    return { ...(await inflight.get(name)), cached: false };
  }
  return { textOf };
}

// One window of text, so a long document is read in pieces. `next` is where to continue, or null at the end.
function slice(text, offset = 0, maxChars = 8000) {
  const start = Math.min(Math.max(0, Math.floor(offset)), text.length);
  const end = Math.min(text.length, start + Math.max(1, Math.floor(maxChars)));
  return { text: text.slice(start, end), chars: text.length, offset: start, next: end < text.length ? end : null };
}

// Lines containing every word, each cut to a short snippet around the first word.
function findLines(text, matches, words, limit, context = 70) {
  const hits = [];
  const first = (words[0] || '').toLowerCase();
  let position = 0;
  for (const line of text.split('\n')) {
    if (line.trim() && matches(line)) {
      const at = Math.max(0, line.toLowerCase().indexOf(first));
      const from = Math.max(0, at - context);
      hits.push({ at: position + at, snippet: `${from > 0 ? '...' : ''}${line.slice(from, at + context + first.length).trim()}${at + context + first.length < line.length ? '...' : ''}` });
      if (hits.length >= limit) break;
    }
    position += line.length + 1;
  }
  return hits;
}

module.exports = { canRead, isHtml, extract, htmlToText, htmlLinks, createTextStore, slice, findLines };
