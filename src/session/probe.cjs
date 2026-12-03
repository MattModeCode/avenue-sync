'use strict';

// Decides from one plain request whether a site's server-side session is alive. Pure, so every branch
// is unit-tested. A tab's URL is not evidence: a page keeps showing signed-in content long after the
// session behind it has expired, which is why this asks the server instead.
//
// The rule throughout: only clear evidence counts. 'signed-in' needs the site's own signed-in answer;
// 'signed-out' needs a 401/403, a sign-in hop (isLoginUrl) or a sign-in form (looksLikeLoginPage).
// A network error, a 5xx or anything unrecognised is 'unknown', so an outage or a changed page cannot
// start a loop of sign-ins.

const { MICROSOFT_HOST } = require('../auth/flows.cjs');

const AVENUE_HOST = 'avenue.cllmcmaster.ca';

const PROBE_URLS = Object.freeze({
  // The smallest call that needs a session; the crawler uses the same LP API version.
  avenue: `https://${AVENUE_HOST}/d2l/api/lp/1.63/users/whoami`,
});

// Generic, so only the probe uses it: course content an instructor wrote may carry a password form too.
const PASSWORD_FORM = /<form\b[\s\S]*?<input\b[^>]*\btype\s*=\s*["']?password\b/i;
const MICROSOFT_EMAIL_BOX = /\bname\s*=\s*["']loginfmt["']/i;

const parse = (url) => { try { return new URL(url); } catch { return null; } };
const isHtml = (contentType) => /text\/html|application\/xhtml/i.test(contentType || '');
const is2xx = (status) => status >= 200 && status < 300;
const isAuthRefusal = (status) => status === 401 || status === 403;

function probeUrl(site) {
  const url = PROBE_URLS[site];
  if (!url) throw new Error(`No session check for ${site}.`);
  return url;
}

// True when a URL is one of the sign-in hops the sites send a lapsed session to.
function isLoginUrl(url) {
  const parsed = parse(url);
  if (!parsed) return false;
  const { hostname, pathname, search } = parsed;
  if (hostname === MICROSOFT_HOST) return true;
  if (hostname === 'avenue.mcmaster.ca' && pathname.startsWith('/login')) return true;
  if (/^avenue\.(cll)?mcmaster\.ca$/.test(hostname) && pathname.startsWith('/d2l/login')) return true;
  return false;
}

function looksLikeLoginPage(site, body = '') {
  const text = String(body);
  return looksLikeSignInContent(site, text) || PASSWORD_FORM.test(text);
}

// The narrower check for content fetches: only a site's own sign-in markers, never a generic password
// form, so a course file that happens to contain one is not mistaken for an ended session.
function looksLikeSignInContent(site, body = '') {
  const text = String(body);
  return MICROSOFT_EMAIL_BOX.test(text);
}

const CLASSIFIERS = Object.freeze({
  avenue({ status, url, contentType, body }) {
    if (isAuthRefusal(status) || isLoginUrl(url)) return 'signed-out';
    if (isHtml(contentType)) return looksLikeLoginPage('avenue', body) ? 'signed-out' : 'unknown';
    const parsed = parse(url);
    const onApi = Boolean(parsed) && parsed.hostname === AVENUE_HOST && parsed.pathname.startsWith('/d2l/api/');
    if (onApi && is2xx(status) && /"(Identifier|UniqueName)"\s*:/.test(body)) return 'signed-in';
    return 'unknown';
  },
});

// response: { ok, status, url (final, after redirects), contentType, body } or { error }.
function classify(site, response) {
  const check = CLASSIFIERS[site];
  if (!check || !response || response.error || !Number.isFinite(response.status)) return 'unknown';
  if (response.status >= 500) return 'unknown';
  return check({ ...response, body: String(response.body ?? ''), contentType: response.contentType || '' });
}

module.exports = { classify, probeUrl, isLoginUrl, looksLikeLoginPage, looksLikeSignInContent, isHtml, PROBE_URLS };
