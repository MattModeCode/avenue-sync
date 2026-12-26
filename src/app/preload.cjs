'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const invoke = async (channel, value) => {
  const result = await ipcRenderer.invoke(channel, value);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
contextBridge.exposeInMainWorld('avenue', Object.freeze({
  initial: () => invoke('avenue:initial'),
  save: (settings) => invoke('avenue:save', settings),
  savePassword: (password) => invoke('avenue:password', password),
  signOut: () => invoke('avenue:sign-out'),
  signIn: () => invoke('avenue:sign-in'),
  showSignInWindow: () => invoke('avenue:show-window'),
  syncNow: () => invoke('avenue:sync-now'),
  refreshCourses: () => invoke('avenue:refresh-courses'),
  pick: (start) => invoke('avenue:pick', { start }),
  relative: (root, folder) => invoke('avenue:relative', { root, folder }),
  openFolder: () => invoke('avenue:open-folder'),
  installCli: () => invoke('avenue:install-cli'),
  connect: (assistant) => invoke('avenue:connect', assistant),
  hidden: () => invoke('avenue:hidden'),
  reveal: (labels) => invoke('avenue:reveal', labels),
  setPersonal: (value, on) => invoke('avenue:set-personal', { value, on }),
  setAllowed: (id, on) => invoke('avenue:set-allowed', { id, on }),
  redactFiles: (folders) => invoke('avenue:redact-files', { folders }),
  redactedValues: () => invoke('avenue:redacted-values'),
  openOriginal: (id) => invoke('avenue:open-original', id),
  lockFiles: (on) => invoke('avenue:lock-files', on),
  unlockFile: (id) => invoke('avenue:unlock-file', id),
  lockAgain: (file) => invoke('avenue:lock-again', file),
  recoveryCodes: () => invoke('avenue:recovery-codes'),
  enterCode: (code) => invoke('avenue:enter-code', code),
  onLog: (callback) => { ipcRenderer.on('avenue:log', (_event, value) => callback(value)); },
  onProgress: (callback) => { ipcRenderer.on('avenue:progress', (_event, value) => callback(value)); },
}));
