'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TOKEN_BYTES = 32;
const TOKEN_FILE = 'api-token';

// The bearer token the avenue command presents. Created once, readable only by this user.
// A fresh token on every launch, so a port file left behind by a crash can never hand an old token to a stranger.
function createToken(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, TOKEN_FILE);
  const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
  return token;
}

module.exports = { createToken, TOKEN_FILE };
