'use strict';

// Run from the repo root after electron-builder, before uploading any installers.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { docx, pdf } = require('../test/helpers/fixtures.cjs');

const mac = process.platform === 'darwin';
const contents = mac
  ? path.resolve('dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Avenue Sync.app', 'Contents')
  : path.resolve('dist', 'win-unpacked');
const exe = mac ? path.join(contents, 'MacOS', 'Avenue Sync') : path.join(contents, 'Avenue Sync.exe');
const worker = path.join(contents, mac ? 'Resources' : 'resources', 'app.asar', 'src', 'app', 'extract-worker.cjs');
execFileSync(exe, ['--smoke-test'], { timeout: 60000, stdio: 'inherit' });

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-package-'));
try {
  for (const [extension, create] of Object.entries({ pdf, docx })) {
    const file = path.join(temporary, 'sample.' + extension);
    fs.writeFileSync(file, create(['Midterm handout']));
    const text = execFileSync(exe, [worker, file], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000, encoding: 'utf8',
    });
    assert.match(text, /Midterm handout/);
  }
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
