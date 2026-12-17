// fillReadsPreload.cjs: loaded with `node --require` by fillReads.test.ts into one queue.mjs process. Counts the reads
// of queue.json and records, for every Claude setup fingerprint, whether the queue lock was held at that moment. Writes
// { reads, fps } to FILL_READS_OUT at exit. Test only; it patches the shared module objects, nothing on disk.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ORCH = process.env.FILL_READS_ORCH;
const file = path.resolve(process.env.QUEUE_FOLDER, 'queue.json');
const lockDir = path.resolve(process.env.QUEUE_FOLDER, '.lockState');
const state = { reads: 0, fps: [] };
let depth = 0;

const realRead = fs.readFileSync;
fs.readFileSync = function readFileSync(p, ...rest) {
  if (typeof p === 'string' && path.resolve(p) === file) state.reads++;
  return realRead.call(this, p, ...rest);
};

const QL = require(path.join(ORCH, 'lib', 'queueLock.js'));
const realAcquire = QL.acquire;
const realRelease = QL.release;
QL.acquire = function acquire(dir, ...rest) {
  const got = realAcquire.call(this, dir, ...rest);
  if (got?.ok && path.resolve(dir) === lockDir) depth++;
  return got;
};
QL.release = function release(dir, ...rest) {
  if (path.resolve(dir) === lockDir && depth > 0) depth--;
  return realRelease.call(this, dir, ...rest);
};

const FP = require(path.join(ORCH, 'lib', 'claudeFingerprint.js'));
FP.fingerprint = () => {
  state.fps.push({ locked: depth > 0 });
  return { v: 1, dir: 'fake-claude', at: new Date().toISOString(), entries: [], fields: {} };
};

process.on('exit', () => {
  try {
    fs.writeFileSync(process.env.FILL_READS_OUT, JSON.stringify(state));
  } catch {
    /* the test then fails on the missing file */
  }
});
