'use strict';

// A loopback-only HTTP API behind a bearer token, so the `avenue` command, its MCP server and other programs
// can read state, search Avenue and ask for downloads. Every handler is injected; this file only does transport and checks.
const http = require('node:http');
const crypto = require('node:crypto');

const HOST = '127.0.0.1';
const MAX_BODY = 64 * 1024;
const MAX_IDS = 500;
const ID_PATTERN = /^\d+\/[a-z-]+\/[^/\s]+$/;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 5000;
const FIND_LIMIT = 20;
const READ_CHARS = 8000;
const MAX_READ_CHARS = 50000;
const DUE_DAYS = 14;
const MAX_DUE_DAYS = 400;

class ApiError extends Error {
  constructor(message, code = 400) { super(message); this.code = code; }
}

const tokenMatches = (header, token) => {
  const given = Buffer.from(String(header || '').replace(/^Bearer /, ''));
  const want = Buffer.from(token);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
};

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new ApiError('Request too large.', 413)); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
        resolve(body);
      } catch { reject(new ApiError('Body must be JSON.')); }
    });
    request.on('error', reject);
  });
}

// A whole-number query parameter within bounds, or its default when absent.
function number(url, name, fallback, min, max) {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new ApiError(`${name} must be a whole number from ${min} to ${max}.`);
  return value;
}
const words = (url) => (url.searchParams.get('q') || '').split(/\s+/).filter(Boolean);

function createApi({ token, handlers }) {
  async function route(request, url) {
    const key = `${request.method} ${url.pathname}`;
    if (key === 'GET /status') return [200, await handlers.status()];
    if (key === 'GET /courses') return [200, { courses: await handlers.courses() }];
    if (key === 'GET /log') return [200, { events: await handlers.log() }];
    if (key === 'GET /files') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || DEFAULT_LIMIT, 1), MAX_LIMIT);
      return [200, { files: await handlers.files({ course: url.searchParams.get('course') || '', limit }) }];
    }
    if (key === 'GET /find') {
      return [200, await handlers.find({
        course: url.searchParams.get('course') || '', words: words(url),
        limit: number(url, 'limit', FIND_LIMIT, 1, MAX_LIMIT), fresh: url.searchParams.get('fresh') === '1',
      })];
    }
    if (key === 'GET /read') {
      const id = url.searchParams.get('id') || '';
      if (!ID_PATTERN.test(id)) throw new ApiError('Send ?id= as returned by find, like 12345/file/678.');
      return [200, await handlers.read({ id, offset: number(url, 'offset', 0, 0, Number.MAX_SAFE_INTEGER), maxChars: number(url, 'max', READ_CHARS, 200, MAX_READ_CHARS) })];
    }
    if (key === 'GET /page') {
      return [200, await handlers.page({ url: url.searchParams.get('url') || '', offset: number(url, 'offset', 0, 0, Number.MAX_SAFE_INTEGER), maxChars: number(url, 'max', READ_CHARS, 200, MAX_READ_CHARS), fresh: url.searchParams.get('fresh') === '1' })];
    }
    if (key === 'POST /save') {
      const body = await readBody(request);
      if (typeof body.url !== 'string' || !body.url.trim()) throw new ApiError('Send { "url": "an Avenue address" }.');
      return [200, await handlers.save({ url: body.url })];
    }
    if (key === 'GET /grep') {
      if (!words(url).length) throw new ApiError('Give at least one word with ?q=.');
      return [200, await handlers.grep({ course: url.searchParams.get('course') || '', words: words(url), limit: number(url, 'limit', 15, 1, 200) })];
    }
    if (key === 'GET /due') {
      return [200, await handlers.due({ course: url.searchParams.get('course') || '', days: number(url, 'days', DUE_DAYS, 1, MAX_DUE_DAYS), fresh: url.searchParams.get('fresh') === '1' })];
    }
    if (key === 'GET /grades') return [200, await handlers.grades({ course: url.searchParams.get('course') || '' })];
    if (key === 'GET /calendar') {
      const since = url.searchParams.get('since') || '';
      if (since && Number.isNaN(Date.parse(since))) throw new ApiError('since must be a date like 2026-12-01.');
      return [200, await handlers.calendar({ course: url.searchParams.get('course') || '', since, days: number(url, 'days', DUE_DAYS, 1, MAX_DUE_DAYS) })];
    }
    if (key === 'GET /news') {
      const since = url.searchParams.get('since') || '';
      if (since && Number.isNaN(Date.parse(since))) throw new ApiError('since must be a date like 2026-12-01.');
      return [200, await handlers.news({ course: url.searchParams.get('course') || '', since, limit: number(url, 'limit', FIND_LIMIT, 1, MAX_LIMIT), fresh: url.searchParams.get('fresh') === '1' })];
    }
    if (key === 'POST /open') return [200, await handlers.openSettings()];
    if (key === 'POST /lock') return [200, await handlers.lock()];
    if (key === 'POST /signin') return [200, await handlers.signIn()];
    if (key === 'POST /auto') {
      const body = await readBody(request);
      if (typeof body.on !== 'boolean') throw new ApiError('Send { "on": true } or { "on": false }.');
      return [200, await handlers.setAuto(body.on)];
    }
    if (key === 'POST /get') {
      const body = await readBody(request);
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      if (!ids.length || ids.length > MAX_IDS || !ids.every((id) => ID_PATTERN.test(id))) throw new ApiError(`Send 1 to ${MAX_IDS} ids as returned by find.`);
      return [200, await handlers.get({ ids })];
    }
    if (key === 'POST /sync') {
      const body = await readBody(request);
      if (Object.keys(body).some((key) => key !== 'courses') || (body.courses !== undefined &&
        (!Array.isArray(body.courses) || !body.courses.every((name) => typeof name === 'string' && name.trim())))) {
        throw new ApiError('Send courses as a list of course names.');
      }
      return [202, await handlers.sync({ courses: body.courses || [] })];
    }
    throw new ApiError('Not found.', 404);
  }

  const server = http.createServer(async (request, response) => {
    const send = (status, body) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(body)); };
    try {
      const url = new URL(request.url, `http://${HOST}`);
      const port = server.address()?.port;
      // A browser page cannot send this Host, so DNS rebinding cannot reach the API.
      if (![`${HOST}:${port}`, `localhost:${port}`].includes(request.headers.host || '')) { send(403, { error: 'Forbidden.' }); return; }
      if (!tokenMatches(request.headers.authorization, token)) { send(401, { error: 'Missing or wrong bearer token.' }); return; }
      const [status, body] = await route(request, url);
      send(status, body);
    } catch (error) {
      const known = error instanceof ApiError;
      if (!known) console.error('Avenue Sync API error:', error);
      send(known ? error.code : 500, { error: known ? error.message : 'Something went wrong.' });
    }
  });

  return {
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, HOST, () => { server.off('error', reject); resolve(server.address().port); });
    }),
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}

module.exports = { createApi, ApiError };
