'use strict';

// A light, on-disk copy of what each course holds on Avenue (titles, kinds, module paths, announcement dates and
// deadlines), so searching does not walk Avenue's content tree again for every question.
// Holds nothing that is downloaded: the manifest is still the truth about files.
const fsp = require('node:fs/promises');
const path = require('node:path');

const TTL_MS = 15 * 60 * 1000;
const VERSION = 1;

// Every word must appear somewhere in the text, case-insensitive.
const wordMatcher = (words = []) => {
  const wanted = words.map((word) => String(word).toLowerCase()).filter(Boolean);
  return (text) => {
    const hay = text.toLowerCase();
    return wanted.every((word) => hay.includes(word));
  };
};

const toRecords = (topics, keyOf) => topics.map((topic) => ({
  id: keyOf(topic), kind: topic.kind, title: topic.title, module: topic.modulePath.join(' / '),
  file: topic.suggestedFileName || '', revision: topic.revision || '',
}));

const matchRecords = (records, words) => {
  const matches = wordMatcher(words);
  return records.filter((record) => matches(`${record.title} ${record.kind} ${record.module} ${record.file}`));
};

// What was crawled depends on which kinds are switched on, so a change to them makes the copy stale.
const kindsKey = (kinds) => JSON.stringify(Object.keys(kinds || {}).filter((kind) => kinds[kind]).sort());

const isFresh = (stamp, now = Date.now()) => Boolean(stamp) && now - Date.parse(stamp) < TTL_MS && now >= Date.parse(stamp);

// An assignment folder and a calendar event often announce the same deadline; keep the first of each.
const uniqueDeadlines = (items) => {
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.course}|${item.title.trim().toLowerCase()}|${Date.parse(item.dueAt)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

function createCatalog(file) {
  let data = null;
  let loading = null;
  let queue = Promise.resolve();
  // One shared read, so a search racing the first update cannot replace newer data with the older file.
  const load = () => {
    if (data) return Promise.resolve(data);
    loading ||= fsp.readFile(file, 'utf8').then((raw) => {
      const parsed = JSON.parse(raw);
      return parsed.version === VERSION && parsed.courses && typeof parsed.courses === 'object' ? parsed : { version: VERSION, courses: {} };
    }).catch(() => ({ version: VERSION, courses: {} })).then((loaded) => { data ||= loaded; return data; });
    return loading;
  };
  const write = async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fsp.writeFile(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 });
    await fsp.rename(`${file}.tmp`, file);
  };
  return {
    get: async (courseId) => (await load()).courses[courseId] || null,
    // Updates are applied one after another, so a sync and a search finishing together cannot undo each other.
    put: (courseId, patch) => {
      const run = queue.then(async () => {
        const current = await load();
        data = { ...current, courses: { ...current.courses, [courseId]: { ...current.courses[courseId], ...patch } } };
        await write();
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}

module.exports = { createCatalog, uniqueDeadlines, toRecords, matchRecords, wordMatcher, kindsKey, isFresh, TTL_MS };
