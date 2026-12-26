'use strict';

// Locks the downloaded files that hold personal details, so a program that reads the download folder, such as an AI
// assistant, finds only scrambled bytes and a redacted text copy beside them. `Lab.pdf` becomes `Lab.pdf.locked`.
// Everything else in the app keeps calling the file `Lab.pdf`; this module finds it in either form.
//
// A locked file is a 32-byte header (the word AVSLOCK1, 8 bytes that name the key, 16 random bytes), then pieces of 1 MiB,
// each sealed with AES-256-GCM. The key of a file comes from the secret and its random bytes, so a piece's nonce is its
// number, with the last byte set on the last piece: a file that was cut short, reordered or changed does not open.
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createLock } = require('../sync/lock.cjs');

const SUFFIX = '.locked';
const STATE_FILE = 'file-lock.bin';
const MAGIC = Buffer.from('AVSLOCK1');
const HEADER = 32;
const PIECE = 1024 * 1024;
const TAG = 16;
const SECRET_BYTES = 16;
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // no I, L, O or U, which are misread
const CODE_LENGTH = 28; // 128 bits of secret and 12 bits that catch a typing mistake
const SWEEP_MS = 30 * 1000;
const SETTLE_MS = 60 * 1000; // for the program to start and take hold of the file
const UNKNOWN_MS = 10 * 60 * 1000; // where nothing can say whether a file is still open

const plainPath = (file) => (file.endsWith(SUFFIX) ? file.slice(0, -SUFFIX.length) : file);
const piecesIn = (sealed) => Math.max(1, Math.ceil((sealed - HEADER) / (PIECE + TAG)));
const plainSize = (sealed) => sealed - HEADER - piecesIn(sealed) * TAG;

const derive = (secret, salt, purpose, length) => Buffer.from(crypto.hkdfSync('sha256', secret, salt, `avenue-sync ${purpose}`, length));
const idOf = (secret) => derive(secret, '', 'key id', 8);
const nonceOf = (number, isLast) => { const nonce = Buffer.alloc(12); nonce.writeUInt32BE(number, 4); nonce[11] = isLast ? 1 : 0; return nonce; };

const checkOf = (secret) => BigInt(crypto.createHash('sha256').update(secret).digest().readUInt16BE(0) >> 4);
function toCode(secret) {
  let bits = (BigInt(`0x${secret.toString('hex')}`) << 12n) | checkOf(secret);
  let code = '';
  for (let n = 0; n < CODE_LENGTH; n += 1) { code = LETTERS[Number(bits & 31n)] + code; bits >>= 5n; }
  return code.match(/.{4}/g).join('-');
}
function fromCode(typed) {
  const code = String(typed).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
  let bits = 0n;
  for (const letter of code) bits = (bits << 5n) | BigInt(Math.max(0, LETTERS.indexOf(letter)));
  const isWhole = code.length === CODE_LENGTH && [...code].every((letter) => LETTERS.includes(letter));
  const secret = Buffer.from((bits >> 12n).toString(16).padStart(SECRET_BYTES * 2, '0').slice(-SECRET_BYTES * 2), 'hex');
  if (!isWhole || checkOf(secret) !== (bits & 4095n)) throw new Error('That is not a recovery code. Check it for a typing mistake.');
  return secret;
}

async function readExactly(handle, length) {
  const buffer = Buffer.allocUnsafe(length);
  let at = 0;
  while (at < length) {
    const { bytesRead } = await handle.read(buffer, at, length - at);
    if (!bytesRead) throw new Error('The file ended early.');
    at += bytesRead;
  }
  return buffer;
}

const isFile = async (file) => { try { return (await fsp.lstat(file)).isFile(); } catch { return false; } };

// Whether another program has the file open: true, false, or null when this computer cannot say.
const isHeld = (file) => new Promise((resolve) => {
  if (process.platform === 'win32') { resolve(null); return; }
  execFile('lsof', ['-t', '--', file], (error, stdout) => resolve(stdout.trim() ? true : error && error.code !== 1 ? null : false));
});

// vault keeps JSON encrypted by the system keychain. scratch is a private folder for short-lived readable copies, emptied
// when the app starts and quits. root() is the download folder.
function createLocker({ vault, root, scratch, held = isHeld, now = Date.now }) {
  let state = null;
  let loading = null;
  let saving = Promise.resolve();
  let sweeping = null;
  const shown = new Map(); // readable copies that were opened for the student
  const known = new Map(); // what a locked file holds, for as long as it is not touched, so a sync need not open them all
  const inTurn = createLock();

  // A state that is there but cannot be read is an error, never a fresh start: a new key would not open the old files.
  async function ready() {
    if (state) return;
    loading ||= vault.load(STATE_FILE).then((saved) => { state = { secrets: [], isOn: false, isCodeSeen: false, unlocked: [], ...saved }; }).finally(() => { loading = null; });
    await loading;
  }
  // Nothing counts before it is on the disk, least of all a key.
  const save = (change) => {
    const next = saving.catch(() => {}).then(async () => {
      const wanted = { ...state, ...change(state) };
      await vault.save(STATE_FILE, wanted);
      state = wanted;
    });
    saving = next;
    return next;
  };
  const secrets = () => state.secrets.map((secret) => Buffer.from(secret, 'base64'));

  async function* piecesOf(locked) {
    await ready();
    const handle = await fsp.open(locked);
    try {
      const { size } = await handle.stat();
      const header = size >= HEADER + TAG ? await readExactly(handle, HEADER) : Buffer.alloc(HEADER);
      if (!header.subarray(0, 8).equals(MAGIC)) throw new Error('Avenue Sync did not lock this file.');
      const secret = secrets().find((one) => idOf(one).equals(header.subarray(8, 16)));
      if (!secret) throw new Error('This file was locked with another key. Open Avenue Sync, go to Hidden from AI and enter the recovery code from when it was locked.');
      const key = derive(secret, header.subarray(16), 'file', 32);
      const count = piecesIn(size);
      for (let n = 0, left = size - HEADER; n < count; n += 1) {
        const sealed = await readExactly(handle, Math.min(PIECE + TAG, left));
        left -= sealed.length;
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonceOf(n, n === count - 1), { authTagLength: TAG }).setAAD(header);
        decipher.setAuthTag(sealed.subarray(-TAG));
        const plain = decipher.update(sealed.subarray(0, -TAG));
        try { decipher.final(); } catch { throw new Error('This locked file is damaged, so it cannot be opened.'); }
        yield plain;
      }
    } finally { await handle.close(); }
  }

  async function hashOf(locked) {
    const hash = crypto.createHash('sha256');
    for await (const plain of piecesOf(locked)) hash.update(plain);
    return hash.digest('hex');
  }

  // Writes `target`, then opens it again from the disk: nothing is ever removed on the strength of a file that was not tried.
  async function seal(source, target) {
    await ready();
    const [secret] = secrets();
    const header = Buffer.concat([MAGIC, idOf(secret), crypto.randomBytes(16)]);
    const key = derive(secret, header.subarray(16), 'file', 32);
    const hash = crypto.createHash('sha256');
    const from = await fsp.open(source);
    try {
      const { size, mode, atime, mtime } = await from.stat();
      const to = await fsp.open(target, 'wx', mode & 0o777);
      try {
        await to.writeFile(header);
        const count = Math.max(1, Math.ceil(size / PIECE));
        for (let n = 0; n < count; n += 1) {
          const plain = await readExactly(from, Math.min(PIECE, size - n * PIECE));
          hash.update(plain);
          const cipher = crypto.createCipheriv('aes-256-gcm', key, nonceOf(n, n === count - 1)).setAAD(header);
          await to.writeFile(Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]));
        }
        await to.sync();
      } finally { await to.close(); }
      await fsp.utimes(target, atime, mtime);
    } finally { await from.close(); }
    const sha256 = hash.digest('hex');
    if (await hashOf(target) !== sha256) throw new Error('The locked copy did not match, so the file was left as it is.');
    return sha256;
  }

  async function unseal(locked, target, mode) {
    const { atime, mtime } = await fsp.stat(locked);
    const to = await fsp.open(target, 'wx', mode);
    try { for await (const plain of piecesOf(locked)) await to.writeFile(plain); await to.sync(); } finally { await to.close(); }
    await fsp.utimes(target, atime, mtime);
  }

  // The path a file has on disk right now. The readable form wins if both are there.
  const where = async (file) => (!(await isFile(file)) && await isFile(file + SUFFIX) ? file + SUFFIX : file);
  const isLocked = async (file) => (await where(file)) !== file;

  async function contentsMatch(file, sha256) {
    const { size, mtimeMs } = await fsp.stat(file + SUFFIX);
    const stamp = `${size}|${mtimeMs}`;
    if (known.get(file)?.stamp !== stamp) known.set(file, { stamp, sha256: await hashOf(file + SUFFIX) });
    return known.get(file).sha256 === sha256;
  }

  // Runs `work` on a readable form of the file, which is a private copy when the file is locked.
  async function withPlain(file, work) {
    if (!(await isLocked(file))) return work(file);
    const folder = path.join(scratch, crypto.randomUUID());
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
    try {
      const copy = path.join(folder, path.basename(file));
      await unseal(file + SUFFIX, copy, 0o600);
      return await work(copy);
    } finally { await fsp.rm(folder, { recursive: true, force: true }); }
  }

  const part = (file) => path.join(path.dirname(file), `${crypto.randomBytes(8).toString('hex')}.part`);
  // Puts a finished file in place without ever replacing one.
  async function settle(temporary, file) {
    try { await fsp.link(temporary, file); } catch (error) {
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
      await fsp.copyFile(temporary, file, fs.constants.COPYFILE_EXCL);
      const { atime, mtime } = await fsp.stat(temporary);
      await fsp.utimes(file, atime, mtime);
    }
  }

  // Locks the file, unless it is locked already, and keeps its redacted copy up to date. Says whether it had to.
  async function lock(file, text = null) {
    if (!state.isOn) return false;
    const isNew = !(await isLocked(file));
    if (isNew) await replaceByLocked(file);
    await keepCopy(file, text);
    return isNew;
  }

  async function replaceByLocked(file) {
    const before = await fsp.stat(file);
    const temporary = part(file);
    try {
      const sha256 = await seal(file, temporary);
      try { await settle(temporary, file + SUFFIX); } catch (error) {
        if (error.code !== 'EEXIST' || await hashOf(file + SUFFIX) !== sha256) throw error;
      }
      const after = await fsp.stat(file);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error('The file was changed while it was being locked, so it was left as it is.');
      await fsp.rm(file);
    } finally { await fsp.rm(temporary, { force: true }); }
  }

  async function unlock(file) {
    const locked = file + SUFFIX;
    const temporary = part(file);
    try {
      await unseal(locked, temporary, (await fsp.stat(locked)).mode & 0o777);
      try { await settle(temporary, file); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const there = crypto.createHash('sha256');
        for await (const chunk of fs.createReadStream(file)) there.update(chunk);
        if (there.digest('hex') !== await hashOf(locked)) throw new Error(`There is already another ${path.basename(file)} in that folder.`);
      }
      await fsp.rm(locked);
      await keepCopy(file, null);
    } finally { await fsp.rm(temporary, { force: true }); }
  }

  // The redacted text beside a locked file, or none for null. Its first line says whose copy it is, so a file of the
  // student's own with the same name is never touched.
  async function keepCopy(file, text) {
    const { dir, name, base } = path.parse(file);
    // The name of a file can hold a person's name, so the copy does not repeat it.
    const mark = crypto.createHash('sha256').update(base).digest('hex').slice(0, 8);
    const title = `Redacted copy made by Avenue Sync (${mark}). Labels stand for personal details. The original is locked beside it.`;
    for (let n = 1; ; n += 1) {
      const copy = path.join(dir, `${name} (redacted${n === 1 ? '' : ` ${n}`}).txt`);
      const there = await fsp.readFile(copy, 'utf8').catch((error) => { if (error.code !== 'ENOENT') throw error; return null; });
      if (there !== null && there.split('\n', 1)[0] !== title) continue;
      if (text === null) { if (there !== null) await fsp.rm(copy); return; }
      const wanted = `${title}\n\n${text}\n`;
      if (there === wanted) return;
      const temporary = part(file);
      await fsp.writeFile(temporary, wanted, { mode: 0o644, flag: 'wx' });
      await fsp.rename(temporary, copy);
      return;
    }
  }

  // A copy that some program still has open stays; the others go.
  async function sweep() {
    for (const [copy, at] of shown) {
      const age = now() - at;
      if (age < SETTLE_MS) continue;
      const inUse = await held(copy);
      if (inUse || (inUse === null && age < UNKNOWN_MS)) continue;
      // Windows refuses while the file is open, and then it is tried again.
      try { await fsp.rm(path.dirname(copy), { recursive: true, force: true }); shown.delete(copy); } catch { /* next time */ }
    }
    if (!shown.size) { clearInterval(sweeping); sweeping = null; }
  }

  return {
    ready, seal, where, isLocked, withPlain, keepCopy, sweep,
    lock: (file, text) => inTurn.run(() => lock(file, text)),
    unlock: (file) => inTurn.run(() => unlock(file)),
    // Whether the file is there in its locked form with exactly these contents.
    holds: async (file, sha256) => { try { return await isLocked(file) && (sha256 === undefined || await contentsMatch(file, sha256)); } catch { return false; } },
    isOn: () => Boolean(state?.isOn),
    isCodeSeen: () => Boolean(state?.isCodeSeen),
    unlockedByHand: () => state?.unlocked || [],
    turnOn: async () => {
      await ready();
      await save(({ secrets: kept }) => ({ isOn: true, secrets: kept.length ? kept : [crypto.randomBytes(SECRET_BYTES).toString('base64')] }));
      const saved = await vault.load(STATE_FILE);
      if (saved?.secrets?.[0] !== state.secrets[0]) { state = null; throw new Error('The key could not be kept by the system keychain, so nothing was locked.'); }
    },
    leaveUnlocked: async (file, on) => { await ready(); await save(({ unlocked }) => ({ unlocked: [...unlocked.filter((one) => one !== file), ...(on ? [file] : [])] })); },
    // Every locked file in the download folder, also ones that no longer belong to a course. What cannot be unlocked stays.
    unlockAll: async () => {
      await ready();
      await save(() => ({ isOn: false, unlocked: [] }));
      await inTurn.run(() => {}); // one may be under way
      const failed = [];
      let done = 0;
      const all = await fsp.readdir(root(), { recursive: true, withFileTypes: true }).catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
      for (const file of all.filter((one) => one.isFile() && one.name.endsWith(SUFFIX)).map((one) => plainPath(path.join(one.parentPath, one.name)))) {
        try { await inTurn.run(() => unlock(file)); done += 1; } catch (error) { failed.push(`${path.basename(file)}: ${error.message}`); }
      }
      return { done, failed };
    },
    codes: async () => { await ready(); await save(() => ({ isCodeSeen: true })); return secrets().map(toCode); },
    addCode: async (typed) => { const secret = fromCode(typed).toString('base64'); await ready(); await save(({ secrets: kept }) => ({ secrets: kept.includes(secret) ? kept : [...kept, secret] })); },
    // A readable copy for looking at, gone once the program that shows it lets go of it.
    show: async (file) => {
      const folder = path.join(scratch, `open-${crypto.randomUUID()}`);
      await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
      const copy = path.join(folder, path.basename(file));
      await unseal(file + SUFFIX, copy, 0o400);
      shown.set(copy, now());
      sweeping ||= setInterval(() => { void sweep(); }, SWEEP_MS);
      sweeping.unref?.();
      return copy;
    },
    // A private place for a download that has not been checked yet.
    incoming: async (file) => { await fsp.mkdir(scratch, { recursive: true, mode: 0o700 }); return path.join(scratch, `${crypto.randomUUID()}${path.extname(file)}`); },
  };
}

module.exports = { createLocker, plainPath, plainSize, toCode, fromCode, SUFFIX };
