// fillReadsPreload.cjs: loaded with `node --require` by queueAttempt.test.ts into one queue.mjs process. Counts the reads
// of queue.json and writes { reads } to FILL_READS_OUT at exit. Test only; it patches fs in that process, nothing on disk.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const file = path.resolve(process.env.QUEUE_FOLDER, 'queue.json');
const state = { reads: 0 };

const realRead = fs.readFileSync;
fs.readFileSync = function readFileSync(p, ...rest) {
  if (typeof p === 'string' && path.resolve(p) === file) state.reads++;
  return realRead.call(this, p, ...rest);
};

process.on('exit', () => {
  try {
    fs.writeFileSync(process.env.FILL_READS_OUT, JSON.stringify(state));
  } catch {
    /* the test then fails on the missing file */
  }
});
