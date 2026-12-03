'use strict';

// Finds copies already on disk so nothing is downloaded or kept twice. A copy is the same file name and the same
// size, anywhere under the root: the ledger remembers sizes, and a person may have moved or filed the file since.
const fsp = require('node:fs/promises');
const path = require('node:path');

const SKIP_DIRS = new Set(['.git', 'node_modules', '.obsidian']);
const SKIP_FILES = new Set(['.DS_Store']);
const keyOf = (name, bytes) => `${name.toLowerCase()}|${bytes}`;

async function walk(directory, visit) {
  let entries;
  try { entries = await fsp.readdir(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) await walk(full, visit); } else if (entry.isFile() && !SKIP_FILES.has(entry.name) && !entry.name.endsWith('.part')) await visit(full);
  }
}

async function buildIndex(root) {
  const files = new Map();
  await walk(root, async (file) => {
    try { const { size } = await fsp.stat(file); if (!files.has(keyOf(path.basename(file), size))) files.set(keyOf(path.basename(file), size), file); } catch { /* vanished mid-walk */ }
  });
  return {
    lookup: (name, bytes) => files.get(keyOf(name, bytes)) || null,
    add: (file, bytes) => { if (!files.has(keyOf(path.basename(file), bytes))) files.set(keyOf(path.basename(file), bytes), file); },
    size: () => files.size,
  };
}

module.exports = { buildIndex };
