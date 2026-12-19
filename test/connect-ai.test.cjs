'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ai = require('../src/app/connect-ai.cjs');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'avenue-ai-'));
const APP = '/Applications/Avenue Sync.app/Contents/MacOS/Avenue Sync';
const CLI = '/data/cli/avenue.cjs';
const posix = { skip: process.platform === 'win32' };

// A stand-in for `claude` or `codex` that records its arguments and can be told to refuse.
function fakeTool(dir, name, { refuseAdd = false, refuseUntilRemoved = false } = {}) {
  const log = path.join(dir, `${name}.log`);
  const file = path.join(dir, name);
  const removed = path.join(dir, `${name}.removed`);
  const rules = [
    refuseAdd ? 'case "$2" in add) echo "boom: already broken" >&2; exit 1;; esac' : '',
    refuseUntilRemoved ? `case "$2" in remove) touch '${removed}';; add) [ -f '${removed}' ] || { echo "already exists" >&2; exit 1; };; esac` : '',
  ].join('\n');
  fs.writeFileSync(file, `#!/bin/sh\necho "$@" >> '${log}'\n${rules}\nexit 0\n`, { mode: 0o755 });
  return { log, lines: () => fs.readFileSync(log, 'utf8').trim().split('\n') };
}

test('findBinary returns an executable file and skips a plain one', posix, () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'claude'), 'x', { mode: 0o644 });
  assert.equal(ai.findBinary('claude', [dir]), null);
  fs.chmodSync(path.join(dir, 'claude'), 0o755);
  assert.equal(ai.findBinary('claude', ['/nonexistent', dir]), path.join(dir, 'claude'));
});

test('the search covers places a Finder-launched app would miss', () => {
  const dirs = ai.searchDirectories('/Users/x');
  assert.ok(dirs.includes(path.join('/Users/x', '.local', 'bin')));
  if (process.platform !== 'win32') assert.ok(dirs.includes('/opt/homebrew/bin'));
});

test('Claude Code is registered for the user (not one folder), with a single add when nothing is in the way', posix, async () => {
  const dir = temp();
  const tool = fakeTool(dir, 'claude');
  const result = await ai.connect('claude', { appExecutable: APP, cliFile: CLI, directories: [dir] });
  assert.equal(result.done, true);
  assert.deepEqual(tool.lines(), [`mcp add --scope user avenue --env ELECTRON_RUN_AS_NODE=1 -- ${APP} ${CLI} mcp`]);
});

test('an existing entry is replaced only after the first add is refused', posix, async () => {
  const dir = temp();
  const tool = fakeTool(dir, 'claude', { refuseUntilRemoved: true });
  assert.equal((await ai.connect('claude', { appExecutable: APP, cliFile: CLI, directories: [dir] })).done, true);
  assert.deepEqual(tool.lines().map((line) => line.split(' ').slice(0, 2).join(' ')), ['mcp add', 'mcp remove', 'mcp add']);
});

test('Codex uses its own command shape', posix, async () => {
  const dir = temp();
  const tool = fakeTool(dir, 'codex');
  assert.equal((await ai.connect('codex', { appExecutable: APP, cliFile: CLI, directories: [dir] })).done, true);
  assert.equal(tool.lines()[0], `mcp add avenue -- /usr/bin/env ELECTRON_RUN_AS_NODE=1 ${APP} ${CLI} mcp`);
});

test('a missing program and a refusal both come back with a reason, never a throw', posix, async () => {
  const none = await ai.connect('claude', { appExecutable: APP, cliFile: CLI, directories: [temp()] });
  assert.deepEqual([none.done, /not found/.test(none.reason)], [false, true]);
  const dir = temp();
  const tool = fakeTool(dir, 'claude', { refuseAdd: true });
  const refused = await ai.connect('claude', { appExecutable: APP, cliFile: CLI, directories: [dir] });
  assert.equal(refused.done, false);
  assert.match(refused.reason, /already broken/);
  assert.deepEqual(tool.lines(), [`mcp add --scope user avenue --env ELECTRON_RUN_AS_NODE=1 -- ${APP} ${CLI} mcp`]);
});

test('Claude Desktop: adds the server, keeps every other server and setting, and backs up once', async () => {
  const dir = temp();
  const file = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(file, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }));
  const result = await ai.connectClaudeDesktop({ appExecutable: APP, cliFile: CLI, file });
  assert.equal(result.done, true);
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.theme, 'dark');
  assert.deepEqual(written.mcpServers.other, { command: 'x' });
  assert.deepEqual(written.mcpServers.avenue, { command: APP, args: [CLI, 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1' } });
  const backup = fs.readFileSync(`${file}.avenue-backup`, 'utf8');
  await ai.connectClaudeDesktop({ appExecutable: APP, cliFile: '/other/avenue.cjs', file });
  assert.equal(fs.readFileSync(`${file}.avenue-backup`, 'utf8'), backup, 'the backup holds the original, not a later write');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.avenue.args[0], '/other/avenue.cjs', 'reconnecting replaces the entry');
});

test('Claude Desktop: no file yet is fine; broken JSON, a wrong shape or no app leaves everything alone', async () => {
  const dir = temp();
  const fresh = path.join(dir, 'claude_desktop_config.json');
  assert.equal((await ai.connectClaudeDesktop({ appExecutable: APP, cliFile: CLI, file: fresh })).done, true);
  assert.ok(JSON.parse(fs.readFileSync(fresh, 'utf8')).mcpServers.avenue);

  const broken = path.join(temp(), 'c.json');
  fs.writeFileSync(broken, '{ "mcpServers": ');
  const refused = await ai.connectClaudeDesktop({ appExecutable: APP, cliFile: CLI, file: broken });
  assert.equal(refused.done, false);
  assert.equal(fs.readFileSync(broken, 'utf8'), '{ "mcpServers": ', 'untouched');

  const odd = path.join(temp(), 'c.json');
  fs.writeFileSync(odd, JSON.stringify({ mcpServers: [] }));
  assert.equal((await ai.connectClaudeDesktop({ appExecutable: APP, cliFile: CLI, file: odd })).done, false);

  const absent = await ai.connectClaudeDesktop({ appExecutable: APP, cliFile: CLI, file: path.join(dir, 'no', 'such', 'c.json') });
  assert.match(absent.reason, /not found/);
});

test('connections reads each assistant\'s own config: connected, stale (app moved) or off', async () => {
  const home = temp();
  const desktopFile = path.join(home, 'desktop.json');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { avenue: { command: APP, args: [CLI, 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1' } } } }));
  fs.writeFileSync(desktopFile, JSON.stringify({ mcpServers: { avenue: { command: '/old/Avenue Sync', args: [CLI, 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1' } } } }));
  assert.deepEqual(await ai.connections({ appExecutable: APP, cliFile: CLI, home, desktopFile }), { claude: 'connected', claudeDesktop: 'stale', codex: 'off' });
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), `[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.avenue]\ncommand = "${APP}"\nargs = [${JSON.stringify(CLI)}, "mcp"]\n[mcp_servers.avenue.env]\nELECTRON_RUN_AS_NODE = "1"\n`);
  assert.equal((await ai.connections({ appExecutable: APP, cliFile: CLI, home, desktopFile })).codex, 'connected');
});

test('Codex with Node mode in the command itself counts as connected, and only for this app', async () => {
  const home = temp();
  fs.mkdirSync(path.join(home, '.codex'));
  for (const [args, expected] of [
    [['ELECTRON_RUN_AS_NODE=1', APP, CLI, 'mcp'], 'connected'],
    [['ELECTRON_RUN_AS_NODE=1', '/old/Avenue Sync', CLI, 'mcp'], 'stale'],
    [[APP, CLI, 'mcp'], 'stale'],
  ]) {
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), `[mcp_servers.avenue]\ncommand = "/usr/bin/env"\nargs = ${JSON.stringify(args)}\n`);
    assert.equal((await ai.connections({ appExecutable: APP, cliFile: CLI, home, desktopFile: null })).codex, expected);
  }
});

test('an unknown assistant is refused, including names that exist on every object', async () => {
  await assert.rejects(() => ai.connect('gemini', { appExecutable: APP, cliFile: CLI }), /Unknown assistant/);
  await assert.rejects(() => ai.connect('toString', { appExecutable: APP, cliFile: CLI }), /Unknown assistant/);
});

test('Claude Desktop: the file keeps its permissions and a symlinked file stays a symlink', posix, async () => {
  const dir = temp();
  const real = path.join(dir, 'real.json');
  const link = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(real, '{}', { mode: 0o600 });
  fs.symlinkSync(real, link);
  assert.equal((await ai.connectClaudeDesktop({ appExecutable: APP, cliFile: CLI, file: link })).done, true);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.statSync(real).mode & 0o777, 0o600);
  assert.ok(JSON.parse(fs.readFileSync(real, 'utf8')).mcpServers.avenue);
});

test('Codex counts as connected only when both the app and the command file match', async () => {
  const home = temp();
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), `[mcp_servers.avenue]\ncommand = "/old/Avenue Sync"\nargs = [${JSON.stringify(CLI)}, "mcp"]\n[mcp_servers.avenue.env]\nELECTRON_RUN_AS_NODE = "1"\n`);
  assert.equal((await ai.connections({ appExecutable: APP, cliFile: CLI, home, desktopFile: null })).codex, 'stale');
});

test('all assistants require the mcp argument and explicit Node mode on the Avenue server', async () => {
  const home = temp();
  const desktopFile = path.join(home, 'desktop.json');
  fs.mkdirSync(path.join(home, '.codex'));
  for (const [args, mode, expected] of [
    [[CLI, 'mcp'], '1', 'connected'],
    [[CLI], '1', 'stale'],
    [[CLI, 'mcp'], undefined, 'stale'],
    [[CLI, 'mcp'], '0', 'stale'],
  ]) {
    const avenue = { command: APP, args };
    if (mode) avenue.env = { ELECTRON_RUN_AS_NODE: mode };
    const json = JSON.stringify({ mcpServers: { avenue } });
    fs.writeFileSync(path.join(home, '.claude.json'), json);
    fs.writeFileSync(desktopFile, json);
    const toml = [
      '[mcp_servers.avenue]',
      `command = "${APP}"`,
      `args = ${JSON.stringify(args)}`,
      ...(mode ? ['[mcp_servers.avenue.env]', `ELECTRON_RUN_AS_NODE = "${mode}"`] : []),
      '[mcp_servers.other.env]',
      'ELECTRON_RUN_AS_NODE = "1"',
    ].join('\n');
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), toml);
    assert.deepEqual(await ai.connections({ appExecutable: APP, cliFile: CLI, home, desktopFile }),
      { claude: expected, claudeDesktop: expected, codex: expected }, json);
  }
});
