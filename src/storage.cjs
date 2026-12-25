'use strict';

// Small encrypted-and-plain files in the app data folder: the McMaster password (OS-encrypted through
// Electron safeStorage), the class lists and the record behind Hidden from AI (encrypted the same way), and the sign-in
// bookkeeping that must outlive a restart.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ACCOUNTS = Object.freeze(['mcmaster']);
const SIGN_IN_BLOCKS = 'sign-in-blocks.json';
const SIGN_IN_BACKOFF = 'sign-in-backoff.json';
const SIGN_IN_PENDING = 'sign-in-pending.json';
const MAX_PASSWORD = 256;
const MAX_BLOCK_TEXT = 400;

const credentialFile = (account) => {
  if (!ACCOUNTS.includes(account)) throw new Error('Unknown account.');
  return `credentials-${account}.bin`;
};
const isBackoff = (entry) => Boolean(entry) && typeof entry === 'object'
  && Number.isInteger(entry.failures) && entry.failures > 0 && Number.isFinite(entry.at);

class SettingsStore {
  constructor(directory, safeStorage) {
    this.directory = directory;
    this.safeStorage = safeStorage;
  }

  async write(name, content) {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const destination = path.join(this.directory, name);
    // A temp name per write, so two writes in flight never rename each other's half-written file.
    const temporary = `${destination}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporary, content, { mode: 0o600 });
    await fs.rename(temporary, destination);
  }

  async readJson(name) {
    try { return JSON.parse(await fs.readFile(path.join(this.directory, name), 'utf8')); } catch { return null; }
  }

  async encryptionAvailable() {
    return this.safeStorage.isAsyncEncryptionAvailable ? this.safeStorage.isAsyncEncryptionAvailable() : this.safeStorage.isEncryptionAvailable();
  }

  async seal(name, text) {
    await this.write(name, this.safeStorage.encryptStringAsync ? await this.safeStorage.encryptStringAsync(text) : this.safeStorage.encryptString(text));
  }

  // The text of an encrypted file, or '' when there is none.
  async unseal(name, locked) {
    let buffer;
    try { buffer = await fs.readFile(path.join(this.directory, name)); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
    if (!(await this.encryptionAvailable())) throw new Error(locked);
    if (this.safeStorage.decryptStringAsync) {
      const { result, shouldReEncrypt } = await this.safeStorage.decryptStringAsync(buffer);
      if (shouldReEncrypt) await this.seal(name, result);
      return result;
    }
    return this.safeStorage.decryptString(buffer);
  }

  async savePassword(account, password) {
    if (typeof password !== 'string' || !password || password.length > MAX_PASSWORD) throw new Error('Enter a password.');
    if (!(await this.encryptionAvailable())) throw new Error('The system keychain is unavailable, so the password cannot be saved.');
    await this.seal(credentialFile(account), password);
  }

  loadPassword(account) { return this.unseal(credentialFile(account), 'Unlock the system keychain or enter your password again.'); }

  // Class lists and the record of what was hidden from assistants. They hold personal details, so never in the clear.
  async saveSecret(name, value) {
    if (!(await this.encryptionAvailable())) throw new Error('The system keychain is unavailable.');
    await this.seal(name, JSON.stringify(value));
  }

  async loadSecret(name) { return JSON.parse(await this.unseal(name, 'The system keychain is locked.') || 'null'); }

  async forgetSecret(name) { await fs.rm(path.join(this.directory, name), { force: true }); }

  async hasPassword(account) {
    try { await fs.access(path.join(this.directory, credentialFile(account))); return true; } catch { return false; }
  }

  async forgetPassword(account) {
    await fs.rm(path.join(this.directory, credentialFile(account)), { force: true });
  }

  // Why an account's sign-in is blocked after a rejected password: Microsoft's own message, never the password.
  async loadSignInBlocks() {
    const saved = await this.readJson(SIGN_IN_BLOCKS);
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(ACCOUNTS.filter((a) => typeof saved[a] === 'string' && saved[a]).map((a) => [a, saved[a].slice(0, MAX_BLOCK_TEXT)]));
  }

  async saveSignInBlocks(blocked = {}) {
    const clean = Object.fromEntries(ACCOUNTS.map((a) => [a, typeof blocked[a] === 'string' ? blocked[a].slice(0, MAX_BLOCK_TEXT) : '']));
    await this.write(SIGN_IN_BLOCKS, JSON.stringify(clean, null, 2));
  }

  // When the next automatic sign-in may run after a failure, as { account: { failures, at } }.
  async loadSignInBackoff() {
    const saved = await this.readJson(SIGN_IN_BACKOFF);
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(ACCOUNTS.filter((a) => isBackoff(saved[a])).map((a) => [a, { failures: saved[a].failures, at: saved[a].at }]));
  }

  async saveSignInBackoff(backoff = {}) {
    const clean = Object.fromEntries(ACCOUNTS.filter((a) => isBackoff(backoff[a])).map((a) => [a, { failures: backoff[a].failures, at: backoff[a].at }]));
    await this.write(SIGN_IN_BACKOFF, JSON.stringify(clean, null, 2));
  }

  // Accounts whose password is going in right now, as { account: ms }. One found at launch means a run was cut
  // short and the account is blocked: a wrongful pause costs a re-save, a resubmission a lockout. A file that is
  // there but unreadable counts as a marker.
  async loadSignInPending() {
    let saved;
    try { saved = JSON.parse(await fs.readFile(path.join(this.directory, SIGN_IN_PENDING), 'utf8')); } catch (error) {
      return error.code === 'ENOENT' ? {} : Object.fromEntries(ACCOUNTS.map((a) => [a, 0]));
    }
    if (!saved || typeof saved !== 'object') return Object.fromEntries(ACCOUNTS.map((a) => [a, 0]));
    return Object.fromEntries(ACCOUNTS.filter((a) => Number.isFinite(saved[a])).map((a) => [a, saved[a]]));
  }

  async saveSignInPending(pending = {}) {
    const clean = Object.fromEntries(ACCOUNTS.filter((a) => Number.isFinite(pending[a])).map((a) => [a, pending[a]]));
    await this.write(SIGN_IN_PENDING, JSON.stringify(clean, null, 2));
  }
}

module.exports = { SettingsStore, ACCOUNTS };
