'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { shimText, syncCliCopy, mcpCommands, isTemporaryLocation } = require('../src/app/command-line.cjs');
const { createToken } = require('../src/token.cjs');

test('the shim runs the app binary as plain Node on the copied CLI, quoting awkward paths', { skip: process.platform === 'win32' }, () => {
  const text = shimText("/Apps/Avenue Sync.app/Contents/MacOS/Avenue Sync", "/data/it's here/avenue.cjs");
  assert.match(text, /^#!\/bin\/sh\n/);
  assert.match(text, /ELECTRON_RUN_AS_NODE=1/);
  assert.match(text, /'\/data\/it'\\''s here\/avenue\.cjs'/);
});

test('the shim works end to end with node standing in for the app binary', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-shim-'));
  const cliFile = syncCliCopy(dir);
  const shim = path.join(dir, 'avenue');
  fs.writeFileSync(shim, shimText(process.execPath, cliFile), { mode: 0o755 });
  assert.match(execFileSync(shim, ['help'], { encoding: 'utf8' }), /avenue find \[COURSE\]/);
});

test('the copied CLI uses the data folder it was copied into, without a variable', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-copy-')));
  const { AVENUE_SYNC_DATA: _, ...env } = process.env;
  const out = execFileSync(process.execPath, ['-p', 'require(process.argv[1]).dataDirectory()', syncCliCopy(dir)], { encoding: 'utf8', env });
  assert.equal(out.trim(), dir);
});

test('MCP registration uses absolute paths and the node-mode variable, for Claude Code, Codex and Claude Desktop', () => {
  const m = mcpCommands('/Applications/Avenue Sync.app/Contents/MacOS/Avenue Sync', '/data/cli/avenue.cjs');
  assert.match(m.claudeCode, /^claude mcp add --scope user avenue --env ELECTRON_RUN_AS_NODE=1 -- /);
  assert.match(m.codex, process.platform === 'win32' ? /^codex mcp add avenue --env ELECTRON_RUN_AS_NODE=1 -- / : /^codex mcp add avenue -- \/usr\/bin\/env ELECTRON_RUN_AS_NODE=1 /);
  const desktop = JSON.parse(m.claudeDesktop).mcpServers.avenue;
  assert.deepEqual(desktop.args, ['/data/cli/avenue.cjs', 'mcp']);
  assert.equal(desktop.env.ELECTRON_RUN_AS_NODE, '1');
  assert.ok(path.isAbsolute(desktop.command));
});

test('a disk image or translocated copy is not a place to build commands on', () => {
  assert.ok(isTemporaryLocation('/Volumes/Avenue Sync/Avenue Sync.app/Contents/MacOS/Avenue Sync'));
  assert.ok(isTemporaryLocation('/private/var/folders/x/AppTranslocation/abc/d/Avenue Sync.app/Contents/MacOS/x'));
  assert.ok(!isTemporaryLocation('/Applications/Avenue Sync.app/Contents/MacOS/Avenue Sync'));
});

test('every launch gets a new API token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-token-'));
  const a = createToken(dir);
  const b = createToken(dir);
  assert.notEqual(a, b);
  assert.equal(fs.readFileSync(path.join(dir, 'api-token'), 'utf8').trim(), b);
  assert.equal(a.length, 64);
});
