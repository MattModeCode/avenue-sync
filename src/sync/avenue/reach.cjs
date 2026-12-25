'use strict';

// Which Avenue addresses an assistant may read. Every request is a GET, but on D2L some addresses act when they are
// merely opened: starting a quiz attempt, signing out, launching an outside tool. Those are refused here, for the
// address asked for and for every redirect after it. Pure, so each rule is unit-tested.
const ORIGIN = 'https://avenue.cllmcmaster.ca';
const MAX_URL = 2000;

const AREAS = [/^\/d2l\//, /^\/content\//];
// Quiz, survey and self-assessment tools: only the pages that show a list, a summary or past results.
const ATTEMPT_TOOLS = /^\/d2l\/lms\/(quizzing|survey|selfassess)\//;
const ATTEMPT_TOOL_PAGES = /\/(quizzes_list|quiz_summary|quiz_submissions|quiz_submissions_attempt|surveys_list|survey_list|selfassessments_list|selfassessment_list)\.d2l$/;
const REFUSED = [
  [/\/(logout|login|signout)\b|\/processlogin/, 'it signs you in or out'],
  [/soaptoken|\/d2l\/lp\/auth|\/oauth|\/d2l\/auth\/|xsrf|\/ipsis\//, 'it hands out sign-in tokens'],
  [/\/lti\b|\/lti\/|\/ltilaunch|\/remoteplugins?\/|\/openlti/, 'it launches an outside tool'],
  [/quiz_start|quiz_attempt|\/attempt\/|\/attempts?\/(new|start|create)/, 'it could start an attempt'],
  [/\/classlist\b|\/lms\/(email|addressbook)\/|\/lp\/[\d.]+\/users\/(?!whoami)|\/enrollments\/(orgunits|users)\/|\/userprofile|\/profile\/(?!myprofile)/, 'it lists other students, and that is not shared with assistants'],
  [/[/_-](delete|remove|impersonat)|[/_-](un)?enroll?\b|\/selfregistration/, 'it changes something'],
];
const REFUSED_QUERY = [
  [(query) => [...query.keys()].some((key) => /^d2l_(action|actionparam|hitcode|rf)$/i.test(key)), 'it submits a form'],
  [(query) => [...query].some(([key, value]) => /^type$/i.test(key) && /^\s*lti/i.test(value)), 'it launches an outside tool'],
];

// Decoded until it stops changing, so %2564elete cannot hide a word from the rules. Only plain characters matter to
// them, and one escape that means nothing must not leave the rest undecoded.
function decoded(text) {
  let current = text;
  for (;;) {
    const next = current.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === current) return current;
    current = next;
  }
}

// The reason an address may not be read, or '' when it may.
function refusal(value) {
  let url;
  try { url = new URL(value, ORIGIN); } catch { return 'that is not an address'; }
  if (url.origin !== ORIGIN || url.username || url.password) return 'only avenue.cllmcmaster.ca can be read';
  if (url.pathname.length > MAX_URL) return 'that is not an address';
  const path = decoded(url.pathname).toLowerCase().replace(/\/{2,}/g, '/');
  if (/\\|\/\.\.?(\/|$)|[\u0000-\u001f]/.test(path)) return 'that is not an address';
  if (!AREAS.some((area) => area.test(path))) return 'only /d2l/ and /content/ can be read';
  if (path.startsWith('/content/')) return ''; // plain course files, whatever they are called
  if (ATTEMPT_TOOLS.test(path) && !ATTEMPT_TOOL_PAGES.test(path)) return 'it could start an attempt';
  const rule = REFUSED.find(([pattern]) => pattern.test(path)) || REFUSED_QUERY.find(([test]) => test(url.searchParams));
  return rule ? rule[1] : '';
}

// An absolute, allowed address, or an error that says why not. A bare path is read as a path on Avenue.
function checkAddress(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > MAX_URL) throw new Error('Give an Avenue address, like /d2l/home or a link copied from Avenue.');
  const reason = refusal(text);
  if (reason) throw new Error(`That address is not read: ${reason}.`);
  return new URL(text, ORIGIN).href;
}

// The course an address belongs to, or ''.
const courseOf = (address) => /[?&]ou=(\d+)|\/content\/enforced\/(\d+)|\/(\d{4,})(?:\/|$)/.exec(address)?.slice(1).find(Boolean) || '';

module.exports = { ORIGIN, refusal, checkAddress, courseOf };
