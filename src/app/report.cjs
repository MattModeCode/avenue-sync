'use strict';

// Read-only views over the ledger for the command line: per-course totals and the newest files.
const { courseSetting } = require('./settings.cjs');

const entriesOf = (manifest) => Object.values(manifest?.entries || {});

function buildCourses(settings, courses, manifest) {
  const totals = new Map();
  for (const entry of entriesOf(manifest)) {
    const row = totals.get(entry.courseId) || { files: 0, failed: 0, bytes: 0 };
    if (entry.status === 'ok') { if (!entry.sha256) row.unverified = true; row.files += 1; row.bytes += entry.bytes || 0; } else row.failed += 1;
    totals.set(entry.courseId, row);
  }
  return courses.map((course) => {
    const { enabled, destination } = courseSetting(settings, course.orgUnitId);
    const row = totals.get(course.orgUnitId) || { files: 0, failed: 0, bytes: 0 };
    return {
      id: course.orgUnitId, code: course.code, name: course.name, term: course.termName || '', enabled,
      folder: destination || course.code, files: row.files, unverified: Boolean(row.unverified), failed: row.failed, bytes: row.bytes,
      lastSyncedAt: manifest?.courses?.[course.orgUnitId]?.lastSyncedAt || null,
    };
  });
}

function buildFiles(courses, manifest, course, limit) {
  const wanted = course.toLowerCase();
  const codeOf = (id) => courses.find((c) => c.orgUnitId === id)?.code || manifest?.courses?.[id]?.code || id;
  return Object.entries(manifest?.entries || {})
    .filter(([, entry]) => entry.status === 'ok' && entry.savedAs)
    .map(([id, entry]) => ({ id, course: codeOf(entry.courseId), kind: entry.kind, title: entry.title, path: entry.savedAs, bytes: entry.bytes || 0, fetchedAt: entry.fetchedAt }))
    .filter((file) => !wanted || file.course.toLowerCase().includes(wanted))
    .sort((a, b) => String(b.fetchedAt).localeCompare(String(a.fetchedAt)))
    .slice(0, limit);
}

module.exports = { buildCourses, buildFiles };
