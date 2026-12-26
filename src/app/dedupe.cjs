'use strict';

// Name and size identify candidates only. Sync checks their contents before reuse.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { plainPath, plainSize } = require('./locker.cjs');

const SKIP_DIRS = new Set(['.git', 'node_modules', '.obsidian']);
const SKIP_FILES = new Set(['.DS_Store']);
const keyOf = (name, bytes) => `${name.toLowerCase()}|${bytes}`;

async function walk(directory, visit) {
  let entries;
  try {
    if (!(await fsp.lstat(directory)).isDirectory()) return;
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch { return; }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) await walk(full, visit); } else if (entry.isFile() && !SKIP_FILES.has(entry.name) && !entry.name.endsWith('.part')) await visit(full);
  }
}

async function buildIndex(root) {
  const files = new Map();
  await walk(root, async (file) => {
    try {
      const stat = await fsp.lstat(file);
      // A locked file is listed as what it holds, under its own name.
      const plain = plainPath(file);
      const key = keyOf(path.basename(plain), plain === file ? stat.size : plainSize(stat.size));
      if (stat.isFile() && !files.has(key)) files.set(key, plain);
    } catch { /* vanished mid-walk */ }
  });
  return {
    lookup: (name, bytes) => files.get(keyOf(name, bytes)) || null,
    add: (file, bytes) => { if (!files.has(keyOf(path.basename(file), bytes))) files.set(keyOf(path.basename(file), bytes), file); },
    size: () => files.size,
  };
}

module.exports = { buildIndex };
