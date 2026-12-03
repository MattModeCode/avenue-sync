'use strict';

// Decides the next sign-in step from a snapshot of the current page.
// Pure, so every branch is unit-tested without a browser.
//
// Observed flows (signed out, 2026-10-27):
//   Avenue:  avenue.cllmcmaster.ca/d2l/login -> avenue.mcmaster.ca/login.php -> Microsoft SAML

const MICROSOFT_HOST = 'login.microsoftonline.com';
const ENTRY = Object.freeze({
  avenue: 'https://avenue.mcmaster.ca/login.php?target=%2Fd2l%2Fhome',
});

function parse(url) {
  try { return new URL(url); } catch { return null; }
}

// True once the browser is on the real site with a session.
function isSignedIn(site, url) {
  const parsed = parse(url);
  if (!parsed || parsed.protocol !== 'https:') return false;
  const { hostname, pathname } = parsed;
  if (site === 'avenue') return hostname === 'avenue.cllmcmaster.ca' && pathname.startsWith('/d2l/') && !pathname.startsWith('/d2l/login');
  return false;
}

// After the password goes in, Microsoft leaves its password page within a few seconds, for MFA or the site.
// The page still showing well after that means the password was refused, whatever the markup says, so an
// unrecognised error never turns into a second submission.
const MICROSOFT_REJECT_MS = 15 * 1000;
// The way out of a block the app inferred, rather than read from the site: the password may be fine.
const PAUSED = 'Automatic sign-in is paused. Save your password again in Settings (even if unchanged) to resume, or press Sign in to sign in yourself.';
const MICROSOFT_REJECTED = `Microsoft did not accept the password, or the page changed. ${PAUSED}`;

function microsoftStep(page, { email, password, passwordTried, triedFor = 0 }) {
  if (page.error) return { type: 'error', message: page.error };
  if (page.mfaNumber) return { type: 'mfa', number: page.mfaNumber };
  // Ahead of the MFA text check: a changed page with "Verify your identity" beside the password box is not MFA.
  if (page.msPassword && passwordTried && triedFor > MICROSOFT_REJECT_MS) return { type: 'error', message: MICROSOFT_REJECTED, unclear: true };
  if (page.mfaPrompt) return { type: 'mfa', number: '' };
  if (page.kmsi) return { type: 'click', selector: '#idSIButton9', label: 'stay-signed-in' };
  if (page.picker) return { type: 'pick-account', email };
  if (page.msPassword) {
    if (!password) return { type: 'error', message: 'No saved password. Enter it in Settings, or sign in here by hand.' };
    // One submission per attempt: a wrong password must never be retried automatically.
    if (passwordTried) return { type: 'wait' };
    return { type: 'fill', field: 'password', selector: 'input[name="passwd"]', submit: '#idSIButton9' };
  }
  if (page.msEmail) return { type: 'fill', field: 'email', selector: 'input[name="loginfmt"]', value: email, submit: '#idSIButton9', host: MICROSOFT_HOST };
  return { type: 'wait' };
}

function nextStep(site, page, credentials) {
  const parsed = parse(page.url);
  if (!parsed) return { type: 'wait' };
  if (isSignedIn(site, page.url)) return { type: 'done' };
  if (parsed.hostname === MICROSOFT_HOST) return microsoftStep(page, credentials);
  if (site === 'avenue' && /^avenue\.(cll)?mcmaster\.ca$/.test(parsed.hostname)) return { type: 'navigate', url: ENTRY.avenue };
  return { type: 'wait' };
}

module.exports = { nextStep, isSignedIn, MICROSOFT_HOST, MICROSOFT_REJECT_MS, PAUSED, ENTRY };
