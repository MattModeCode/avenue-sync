'use strict';

// Two ways in for an assistant, both running the app's own binary as plain Node (ELECTRON_RUN_AS_NODE) on a copy
// of cli.cjs kept in the app's data folder, so neither needs Node installed and both survive app updates:
//   1. the MCP server, registered with absolute paths (works from Claude Code, Codex and Claude Desktop alike,
//      with no PATH and no .cmd wrapper involved);
//   2. an `avenue` shim on the person's PATH, for a terminal or an assistant that just runs commands.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const CLI_COPY = path.join('cli', 'avenue.cjs');
const SHIM_MARKER = 'Avenue Sync shim';
const isWindows = () => process.platform === 'win32';

const shimDirectory = () => (isWindows()
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Avenue Sync', 'bin')
  : path.join(os.homedir(), '.local', 'bin'));
const shimPath = () => path.join(shimDirectory(), isWindows() ? 'avenue.cmd' : 'avenue');

// A disk image or a quarantined copy runs from a path that disappears; a command built on it would break.
const isTemporaryLocation = (executable) => /^\/Volumes\/|\/AppTranslocation\//.test(executable);

// Refreshed on every launch, so an update reaches the command line too.
function syncCliCopy(userData) {
  const target = path.join(userData, CLI_COPY);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'cli.cjs'), target);
  return target;
}

const shSingleQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
const winQuote = (value) => `"${String(value)}"`;
const quote = (value) => (isWindows() ? winQuote(value) : shSingleQuote(value));

function shimText(appExecutable, cliFile) {
  if (isWindows()) {
    // % would be expanded inside the quoted paths, so it is doubled.
    const esc = (value) => String(value).replace(/%/g, '%%');
    return `@echo off\r\nrem ${SHIM_MARKER}\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${esc(appExecutable)}" "${esc(cliFile)}" %*\r\n`;
  }
  return `#!/bin/sh\n# ${SHIM_MARKER}\nexec env ELECTRON_RUN_AS_NODE=1 ${shSingleQuote(appExecutable)} ${shSingleQuote(cliFile)} "$@"\n`;
}

// The exact text to register the MCP server, with absolute paths.
function mcpCommands(appExecutable, cliFile) {
  const run = `${quote(appExecutable)} ${quote(cliFile)} mcp`;
  return {
    claudeCode: `claude mcp add --scope user avenue --env ELECTRON_RUN_AS_NODE=1 -- ${run}`,
    codex: isWindows() ? `codex mcp add avenue --env ELECTRON_RUN_AS_NODE=1 -- ${run}` : `codex mcp add avenue -- /usr/bin/env ELECTRON_RUN_AS_NODE=1 ${run}`,
    claudeDesktop: JSON.stringify({ mcpServers: { avenue: { command: appExecutable, args: [cliFile, 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1' } } } }),
  };
}

function onPath(directory) {
  const entries = (process.env.PATH || '').split(path.delimiter).filter(Boolean).map((entry) => path.resolve(entry));
  return entries.includes(path.resolve(directory));
}

// Adds the folder to the person's own PATH (never the machine's); new terminals pick it up. The folder travels in
// an environment variable, never inside the script text.
function addToWindowsPath(directory) {
  const script = '$d=$env:AVENUE_BIN;$p=[Environment]::GetEnvironmentVariable("Path","User");'
    + 'if(-not(($p -split ";") -contains $d)){[Environment]::SetEnvironmentVariable("Path",(("$p;$d").TrimStart(";")),"User")}';
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, env: { ...process.env, AVENUE_BIN: directory } }, (error) => (error ? reject(error) : resolve()));
  });
}

function isOurShim(file) {
  try { return fs.statSync(file).isFile() && fs.statSync(file).size < 16384 && fs.readFileSync(file, 'utf8').includes(SHIM_MARKER); }
  catch { return false; }
}

function commandLineStatus({ userData, appExecutable } = {}) {
  const file = shimPath();
  const status = { installed: isOurShim(file), path: file, onPath: onPath(shimDirectory()), unstable: false, mcp: null };
  if (userData && appExecutable) {
    status.unstable = isTemporaryLocation(appExecutable);
    status.mcp = mcpCommands(appExecutable, path.join(userData, CLI_COPY));
  }
  return status;
}

async function installCommandLine({ userData, appExecutable }) {
  if (isTemporaryLocation(appExecutable)) throw new Error('Move Avenue Sync to your Applications folder and open it from there first.');
  const cliFile = syncCliCopy(userData);
  const file = shimPath();
  // Never replace a program of the same name that is not ours.
  if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(SHIM_MARKER)) throw new Error(`${file} already exists and is not Avenue Sync's. Remove it or rename it first.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, shimText(appExecutable, cliFile), { mode: 0o755 });
  if (isWindows()) await addToWindowsPath(shimDirectory());
  const status = commandLineStatus({ userData, appExecutable });
  const hint = isWindows()
    ? 'Open a new terminal window, then run: avenue help'
    : `Open a new terminal and run: avenue help. If it is not found, add ${shimDirectory()} to your PATH.`;
  return { ...status, hint };
}

module.exports = { installCommandLine, commandLineStatus, syncCliCopy, shimText, shimPath, mcpCommands, isTemporaryLocation };
