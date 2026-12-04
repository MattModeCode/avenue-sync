'use strict';

// Runs in a child process: prints the text of one PDF or Office file. See readOfficeIsolated in extract.cjs.
const { readOffice } = require('./extract.cjs');

readOffice(process.argv[2]).then(
  (text) => { process.stdout.write(String(text), () => process.exit(0)); },
  (error) => { process.stderr.write(`${error.message}\n`); process.exit(1); },
);
