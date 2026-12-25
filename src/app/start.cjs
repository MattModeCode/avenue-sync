'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Some MCP clients drop ELECTRON_RUN_AS_NODE, which starts the whole app with the command's script as its argument.
// Become the plain Node process they meant: no window, and macOS does not mistake it for the running app.
const script = process.argv.findIndex((arg, index) => index > 0 && path.basename(arg) === 'avenue.cjs');
if (script > 0) {
  const args = [path.join(__dirname, 'cli.cjs'), ...process.argv.slice(script + 1)];
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  // Windows cannot replace a process, so there the command runs as a child on the same pipes.
  if (process.platform !== 'win32') process.execve(process.execPath, [process.execPath, ...args], env);
  require('electron').app.exit(spawnSync(process.execPath, args, { env, stdio: 'inherit', windowsHide: true }).status ?? 1);
} else if (['remote-debugging-port', 'remote-debugging-pipe'].some((name) => require('electron').app.commandLine.hasSwitch(name))) {
  // With either, any program could drive the window that shows what was hidden.
  require('electron').app.exit(1);
} else {
  require('./main.cjs');
}
