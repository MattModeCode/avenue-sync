'use strict';

// One button per assistant: registers the Avenue MCP server with Claude Code, Codex or Claude Desktop, so nobody
// pastes a command. Anything that cannot be done here (the program is not installed, a config file is unreadable)
// is reported with its reason, and the window falls back to showing the exact text to copy.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const SERVER = 'avenue';
const RUN_TIMEOUT_MS = 30 * 1000;
const isWindows = () => process.platform === 'win32';
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// An app started from the Dock or Start menu has a minimal PATH, so the usual install places are searched too.
function searchDirectories(home = os.homedir()) {
  const fromPath = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const usual = isWindows()
    ? [path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm'), path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local')]
    : [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.volta', 'bin')];
  let nvm = [];
  try { nvm = fs.readdirSync(path.join(home, '.nvm', 'versions', 'node')).map((version) => path.join(home, '.nvm', 'versions', 'node', version, 'bin')); } catch { /* no nvm */ }
  return [...fromPath, ...usual, ...nvm];
}

function findBinary(name, directories = searchDirectories()) {
  // A .cmd wrapper cannot be run without a shell, and a shell would have to quote the paths; those get the copy fallback.
  const names = isWindows() ? [`${name}.exe`] : [name];
  for (const directory of directories) {
    for (const candidate of names) {
      const file = path.join(directory, candidate);
      try { if (fs.statSync(file).isFile()) { fs.accessSync(file, fs.constants.X_OK); return file; } } catch { /* not here */ }
    }
  }
  return null;
}

const run = (file, args) => new Promise((resolve, reject) => {
  const env = { ...process.env, PATH: searchDirectories().join(path.delimiter) };
  execFile(file, args, { timeout: RUN_TIMEOUT_MS, env, windowsHide: true }, (error, stdout, stderr) => (error ? reject(new Error((stderr || stdout || error.message).trim().split('\n')[0])) : resolve(stdout)));
});

const serverEntry = (appExecutable, cliFile) => ({ command: appExecutable, args: [cliFile, 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1' } });

const ENV_COMMAND = '/usr/bin/env';
const NODE_MODE = 'ELECTRON_RUN_AS_NODE=1';

const COMMANDS = {
  claude: {
    label: 'Claude Code',
    add: (appExecutable, cliFile) => ['mcp', 'add', '--scope', 'user', SERVER, '--env', 'ELECTRON_RUN_AS_NODE=1', '--', appExecutable, cliFile, 'mcp'],
    remove: ['mcp', 'remove', '--scope', 'user', SERVER],
  },
  codex: {
    label: 'ChatGPT Codex',
    // Codex can drop a server's env, and the app would then open instead, so the variable goes in the command itself.
    add: (appExecutable, cliFile) => ['mcp', 'add', SERVER, ...(isWindows() ? ['--env', NODE_MODE, '--'] : ['--', ENV_COMMAND, NODE_MODE]), appExecutable, cliFile, 'mcp'],
    remove: ['mcp', 'remove', SERVER],
  },
};

async function connectCommandLineTool(tool, { appExecutable, cliFile, directories }) {
  const { label, add, remove } = COMMANDS[tool];
  const binary = findBinary(tool, directories);
  if (!binary) return { done: false, reason: `${label} was not found on this computer.` };
  try { await run(binary, add(appExecutable, cliFile)); } catch (first) {
    // An existing entry (often one pointing at a moved copy of the app) makes `add` fail; replace it, but only then,
    // so a failure for any other reason leaves a working registration alone.
    if (!/already exists/i.test(first.message)) return { done: false, reason: first.message };
    try { await run(binary, remove); } catch (error) { return { done: false, reason: error.message }; }
    try { await run(binary, add(appExecutable, cliFile)); } catch (error) { return { done: false, reason: `${label} refused it: ${error.message || first.message}` }; }
  }
  return { done: true, message: `${label} is connected. New ${label} sessions can use Avenue.` };
}

const desktopConfigFile = (home = os.homedir()) => {
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (isWindows()) return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  return null;
};

// Adds the server to Claude Desktop's config without touching anything else in it, and keeps a one-time backup.
async function connectClaudeDesktop({ appExecutable, cliFile, file = desktopConfigFile() }) {
  if (!file) return { done: false, reason: 'Claude Desktop is not available on this system.' };
  try { await fsp.access(path.dirname(file)); } catch { return { done: false, reason: 'Claude Desktop was not found on this computer.' }; }
  let config = {};
  try {
    const raw = await fsp.readFile(file, 'utf8');
    config = raw.trim() ? JSON.parse(raw) : {};
  } catch (error) {
    if (error.code !== 'ENOENT') return { done: false, reason: "Claude Desktop's settings file is not valid JSON, so it was left alone." };
  }
  if (!isRecord(config) || (config.mcpServers !== undefined && !isRecord(config.mcpServers))) return { done: false, reason: "Claude Desktop's settings file has an unexpected shape, so it was left alone." };
  const backup = `${file}.avenue-backup`;
  if (fs.existsSync(file) && !fs.existsSync(backup)) await fsp.copyFile(file, backup);
  const next = { ...config, mcpServers: { ...config.mcpServers, [SERVER]: serverEntry(appExecutable, cliFile) } };
  // Written beside the real file with its permissions (it can hold other servers' secrets), through a symlink if there is one.
  const target = await fsp.realpath(file).catch(() => file);
  const mode = await fsp.stat(target).then((stats) => stats.mode & 0o777, () => 0o600);
  await fsp.writeFile(`${target}.tmp`, JSON.stringify(next, null, 2), { mode });
  await fsp.rename(`${target}.tmp`, target);
  return { done: true, message: 'Claude Desktop is connected. Quit and reopen Claude Desktop to use it.' };
}

async function connect(assistant, options) {
  if (assistant === 'claudeDesktop') return connectClaudeDesktop(options);
  if (Object.hasOwn(COMMANDS, assistant)) return connectCommandLineTool(assistant, options);
  throw new Error(`Unknown assistant ${assistant}.`);
}

// Whether each assistant already lists this app's server, read from its own config file (no program is run).
async function connections({ appExecutable, cliFile, home = os.homedir(), desktopFile = desktopConfigFile(home) }) {
  const read = async (file) => { try { return await fsp.readFile(file, 'utf8'); } catch { return null; } };
  const matches = (entry) => isRecord(entry) && entry.command === appExecutable && Array.isArray(entry.args) && entry.args[0] === cliFile
    && entry.args[1] === 'mcp' && entry.env?.ELECTRON_RUN_AS_NODE === '1' && entry.enabled !== false;
  const json = async (file) => { try { return JSON.parse(await read(file)); } catch { return null; } };
  const claudeCode = (await json(path.join(home, '.claude.json')))?.mcpServers?.[SERVER];
  const desktop = desktopFile ? (await json(desktopFile))?.mcpServers?.[SERVER] : null;
  const codexText = (await read(path.join(home, '.codex', 'config.toml'))) || '';
  const sections = codexText.split(/^\s*\[/m);
  const codexSection = sections.find((part) => part.startsWith('mcp_servers.avenue]')) || '';
  const env = sections.find((part) => part.startsWith('mcp_servers.avenue.env]')) || '';
  // Match the configuration written by codex mcp add. Unrecognised TOML stays unverified.
  const command = codexSection.match(/^\s*command\s*=\s*(.+)$/m)?.[1].trim();
  const args = codexSection.match(/^\s*args\s*=\s*(\[[\s\S]*?\])\s*$/m)?.[1];
  let codex = false;
  try {
    let words = [JSON.parse(command), ...JSON.parse(args)];
    const inCommand = words[0] === ENV_COMMAND && words[1] === NODE_MODE;
    if (inCommand) words = words.slice(2);
    const nodeMode = inCommand || /^\s*ELECTRON_RUN_AS_NODE\s*=\s*["']1["']\s*$/m.test(env)
      || /^\s*env\s*=\s*\{[^\n]*\bELECTRON_RUN_AS_NODE\s*=\s*["']1["']/m.test(codexSection);
    codex = nodeMode && !/^\s*enabled\s*=\s*false/m.test(codexSection)
      && matches({ command: words[0], args: words.slice(1), env: { ELECTRON_RUN_AS_NODE: '1' } });
  } catch { /* Not the generated command and arguments. */ }
  return {
    claude: claudeCode ? (matches(claudeCode) ? 'connected' : 'stale') : 'off',
    claudeDesktop: desktop ? (matches(desktop) ? 'connected' : 'stale') : 'off',
    codex: codexSection ? (codex ? 'connected' : 'stale') : 'off',
  };
}

module.exports = { connect, connections, findBinary, searchDirectories, desktopConfigFile, connectClaudeDesktop };
