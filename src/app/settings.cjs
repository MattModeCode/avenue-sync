'use strict';

// The person's choices, validated. Courses are not listed here: they come from the Avenue enrolments, and
// this file keeps only a per-course switch and folder, keyed by Avenue's course id.
const os = require('node:os');
const path = require('node:path');

const KINDS = Object.freeze(['file', 'link', 'html', 'assignment-attachment', 'assignment-submission', 'assignment-feedback', 'announcement', 'announcement-attachment', 'discussion', 'assignment', 'grades', 'quiz', 'survey', 'checklist', 'calendar', 'overview', 'video']);
const LAYOUTS = Object.freeze(['sorted', 'mirror']);
const INTERVAL_MIN = 15;
const INTERVAL_MAX = 7 * 24 * 60;
const DEFAULT_INTERVAL = 60;
const MAC_ID = /^[A-Za-z0-9._-]{1,40}$/;
const COURSE_ID = /^\d{1,20}$/;

const expandHome = (value, home = os.homedir()) => (value === '~' ? home : value.startsWith('~/') ? path.join(home, value.slice(2)) : value);

// A destination is a folder inside the root, written relative to it. Empty means the course's own folder.
function confineDestination(raw, root, home = os.homedir()) {
  const text = expandHome(String(raw ?? '').trim(), home);
  if (!text) return '';
  const absolute = path.resolve(path.isAbsolute(text) ? text : path.join(expandHome(root, home), text));
  const relative = path.relative(path.resolve(expandHome(root, home)), absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Pick a folder inside the download folder.');
  return relative.split(path.sep).join('/');
}

function defaults({ documents = path.join(os.homedir(), 'Documents') } = {}) {
  return {
    root: path.join(documents, 'Avenue'),
    macId: '',
    layout: 'sorted',
    kinds: Object.fromEntries(KINDS.map((kind) => [kind, true])),
    interval: DEFAULT_INTERVAL,
    // Off by default: nothing downloads until the person asks, here or through the command line.
    autoSync: false,
    courses: {},
  };
}

function validate(input, options = {}) {
  const home = options.home || os.homedir();
  const base = defaults(options);
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const root = String(raw.root ?? base.root).trim() || base.root;
  const resolvedRoot = path.resolve(expandHome(root, home));
  if (!path.isAbsolute(expandHome(root, home))) throw new Error('The download folder must be an absolute path.');
  // The whole folder is scanned for duplicates on every pass, so a home or drive root would be walked in full.
  if (resolvedRoot === path.resolve(home) || resolvedRoot === path.parse(resolvedRoot).root) throw new Error('Choose a folder of its own, not your home folder or a drive root.');
  const macId = String(raw.macId ?? '').trim();
  if (macId && !MAC_ID.test(macId)) throw new Error('Enter your MacID without @mcmaster.ca.');
  const layout = raw.layout ?? base.layout;
  if (!LAYOUTS.includes(layout)) throw new Error('Layout must be sorted or mirror.');
  const interval = Number(raw.interval ?? base.interval);
  if (!Number.isInteger(interval) || interval < INTERVAL_MIN || interval > INTERVAL_MAX) {
    throw new Error(`The interval must be a whole number of minutes from ${INTERVAL_MIN} to ${INTERVAL_MAX}.`);
  }
  const courses = {};
  for (const [id, course] of Object.entries(raw.courses && typeof raw.courses === 'object' ? raw.courses : {})) {
    if (!COURSE_ID.test(id) || !course || typeof course !== 'object') continue;
    courses[id] = { enabled: course.enabled !== false, destination: confineDestination(course.destination, root, home) };
  }
  assertDistinct(courses);
  return {
    root,
    macId,
    layout,
    // A kind the saved file has never heard of came with an update, so it starts on like the rest.
    kinds: Object.fromEntries(KINDS.map((kind) => [kind, raw.kinds && Object.hasOwn(raw.kinds, kind) ? raw.kinds[kind] === true : base.kinds[kind]])),
    interval,
    autoSync: raw.autoSync === true,
    courses,
  };
}

// Two courses sharing or nesting a chosen folder would mix their files and their same-named documents.
function assertDistinct(courses) {
  const chosen = Object.entries(courses).filter(([, c]) => c.enabled && c.destination).map(([id, c]) => [id, c.destination.toLowerCase()]);
  for (const [a, pa] of chosen) {
    for (const [b, pb] of chosen) {
      if (a !== b && (pa === pb || pb.startsWith(`${pa}/`))) throw new Error('Two courses cannot share or nest folders.');
    }
  }
}

const courseSetting = (settings, orgUnitId) => settings.courses[orgUnitId] || { enabled: true, destination: '' };

// What runAvenueSync needs: whether a course is wanted, and where its files go.
const avenueOverrides = (settings) => ({ kinds: settings.kinds, flattenIntoFirstYear: settings.layout === 'sorted', downloadSubpath: '' });

module.exports = { KINDS, LAYOUTS, INTERVAL_MIN, INTERVAL_MAX, defaults, validate, confineDestination, expandHome, courseSetting, avenueOverrides };
