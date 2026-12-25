'use strict';

// Run from the repo root after electron-builder, before uploading any installers.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { docx, pdf } = require('../test/helpers/fixtures.cjs');

const mac = process.platform === 'darwin';
const contents = mac
  ? path.resolve('dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Avenue Sync.app', 'Contents')
  : path.resolve('dist', 'win-unpacked');
const exe = mac ? path.join(contents, 'MacOS', 'Avenue Sync') : path.join(contents, 'Avenue Sync.exe');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-package-'));
try {
  const files = Object.entries({ pdf, docx }).map(([extension, create]) => {
    const file = path.join(temporary, `sample.${extension}`);
    fs.writeFileSync(file, create(['Midterm handout with enough words in it to be taken for a document']));
    return file;
  });
  execFileSync(exe, ['--smoke-test'], { timeout: 60000, stdio: 'inherit', env: { ...process.env, AVENUE_SYNC_SMOKE_FILES: files.join(path.delimiter) } });
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
