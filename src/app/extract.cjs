'use strict';

// Plain text out of a downloaded course file, so an assistant can read it without opening an app or guessing at
// binary formats. The result is kept on disk, keyed by the file's path, size and modified time, so a second read
// (or a search over many files) costs nothing.
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');

const OFFICE = new Set(['.pdf', '.docx', '.pptx', '.xlsx', '.odt', '.odp', '.ods', '.rtf']);
const PLAIN = new Set(['.txt', '.md', '.csv', '.tsv', '.tex', '.json', '.xml', '.py', '.java', '.c', '.cpp', '.h', '.js', '.m', '.ipynb']);
const HTML = new Set(['.html', '.htm']);
const MAX_BYTES = 60 * 1024 * 1024;
const WORKER_TIMEOUT_MS = 25 * 1000;
const WORKER_MEMORY_MB = 1024;
const WORKER_OUTPUT_BYTES = 32 * 1024 * 1024;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...' };

const extensionOf = (file) => path.extname(file).toLowerCase();
const canRead = (file) => OFFICE.has(extensionOf(file)) || PLAIN.has(extensionOf(file)) || HTML.has(extensionOf(file));

function htmlToText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/i, ' ')
    // Cells of a row stay apart, so a grade cannot run into the points beside it.
    .replace(/<\/t[dh]>\s*(?=<t[dh]\b)/gi, ' | ')
    .replace(/<\/(p|div|li|tr|h[1-6]|br)>|<br\s*\/?>/gi, '\n')
    // Inline tags sit inside a sentence, so removing them must not leave a gap ("<b>room 1</b>." is "room 1.").
    .replace(/<\/?(b|i|u|em|strong|span|a|font|sub|sup|small|mark|code)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
      if (code[0] === '#') {
        const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
        return Number.isInteger(point) && point > 0 && point < 0x110000 ? String.fromCodePoint(point) : ' ';
      }
      return ENTITIES[code.toLowerCase()] ?? whole;
    })
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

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

async function readOffice(file) {
  // Loaded on first use: it is large, and most calls never need it.
  const { parseOffice } = require('officeparser');
  const ast = await parseOffice(file);
  return (await ast.to('text')).value;
}

// PDF and Office files are parsed in a child process with a time and memory limit, so one huge or hostile file
// cannot freeze the app (which also serves the assistants) or run it out of memory.
function readOfficeIsolated(file) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [`--max-old-space-size=${WORKER_MEMORY_MB}`, path.join(__dirname, 'extract-worker.cjs'), file], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: WORKER_TIMEOUT_MS, maxBuffer: WORKER_OUTPUT_BYTES, windowsHide: true, encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (!error) { resolve(stdout); return; }
      if (error.killed || error.signal) reject(new Error(`${path.basename(file)} took too long or was too complex to read as text. Open it from ${file}.`));
      else reject(new Error(String(stderr || error.message).trim().split('\n')[0]));
    });
  });
}

async function extract(file) {
  const kind = extensionOf(file);
  const { size } = await fsp.stat(file);
  if (size > MAX_BYTES) throw new Error(`${path.basename(file)} is ${(size / 1048576).toFixed(0)} MB, too large to read as text. Open it from ${file}.`);
  if (HTML.has(kind)) return htmlToText(await fsp.readFile(file, 'utf8'));
  if (PLAIN.has(kind)) return (await fsp.readFile(file, 'utf8')).replace(/\r\n?/g, '\n').trim();
  if (OFFICE.has(kind)) return String(await readOfficeIsolated(file)).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  throw new Error(`Cannot read ${kind || 'this'} files as text. Open it from ${file}.`);
}

// `cacheDirectory` is created on demand.
function createTextStore(cacheDirectory) {
  const inflight = new Map();
  async function textOf(file) {
    const { size, mtimeMs } = await fsp.stat(file);
    const key = crypto.createHash('sha1').update(`${file}|${size}|${mtimeMs}`).digest('hex');
    const cached = path.join(cacheDirectory, `${key}.txt`);
    try { return { text: await fsp.readFile(cached, 'utf8'), cached: true }; } catch { /* not extracted yet */ }
    if (!inflight.has(key)) {
      inflight.set(key, (async () => {
        const text = await extract(file);
        await fsp.mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
        await fsp.writeFile(`${cached}.tmp`, text, { mode: 0o600 });
        await fsp.rename(`${cached}.tmp`, cached);
        return text;
      })().finally(() => inflight.delete(key)));
    }
    return { text: await inflight.get(key), cached: false };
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

module.exports = { canRead, isHtml: (file) => HTML.has(extensionOf(file)), extract, readOffice, htmlToText, htmlLinks, createTextStore, slice, findLines };
