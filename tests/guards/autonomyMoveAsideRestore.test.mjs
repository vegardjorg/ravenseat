// Gate (KS-S27-REST, from the KS-S29 review, light L1): plugin/scripts/orchestrator/lib/autonomy.js moveAsideIfStale
// must never delete the only copy of a fresh lock. Before the fix, when the hard link back failed (no hard links on
// this volume) and the rename back failed too, the moved fresh lock was removed: its holder's lock was gone. Now an
// exclusive copy puts it back, and when that fails as well the aside copy is kept.
//
// Real files in a temp folder (no git, no process); fs.linkSync, fs.copyFileSync and stateFile.renameWithRetry are
// stubbed for the failures. Run: node --test tests/guards/autonomyMoveAsideRestore.test.mjs
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const req = createRequire(import.meta.url);
const AU = req(path.join(REPO, 'plugin/scripts/orchestrator/lib/autonomy.js'));
const SF = req(path.join(REPO, 'plugin/scripts/orchestrator/lib/stateFile.js'));
const LOCK = 'auto-transitions.lock';
const real = { link: fs.linkSync, copy: fs.copyFileSync, rename: SF.renameWithRetry };
const fail = (code) => () => {
  throw Object.assign(new Error(`${code} (stub)`), { code });
};
const fresh = () => false; // the moved file is judged fresh: it must go back

/** No hard links, and every rename after the first (the move aside) fails. */
function stubNoLinkNoRenameBack() {
  fs.linkSync = fail('EPERM');
  let calls = 0;
  SF.renameWithRetry = (from, to, o) => {
    calls += 1;
    if (calls > 1) fail('EPERM')();
    return real.rename(from, to, o);
  };
}

afterEach(() => {
  fs.linkSync = real.link;
  fs.copyFileSync = real.copy;
  SF.renameWithRetry = real.rename;
});

// The temp folders go after the file (TEST-HYGIENE-BUGS-1: 3 were left per run); the rs- prefix is one the temp sweep
// knows (redteam/project.ts SWEEP_NAME), for a killed run.
const made = [];
after(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function setup() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-au-aside-'));
  made.push(d);
  const file = path.join(d, LOCK);
  fs.writeFileSync(file, JSON.stringify({ pid: 1, token: 'pulse-c' }));
  return { d, file, aside: `${file}.pulse-b.stale` };
}

test('link and rename back fail: an exclusive copy puts the fresh lock back, no side file left', () => {
  const { d, file, aside } = setup();
  stubNoLinkNoRenameBack();
  assert.equal(AU.moveAsideIfStale(file, aside, fresh), 'kept');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).token, 'pulse-c');
  assert.deepEqual(fs.readdirSync(d), [LOCK]);
});

test('every way back fails: the aside copy is kept, never deleted', () => {
  const { d, file, aside } = setup();
  stubNoLinkNoRenameBack();
  fs.copyFileSync = fail('EIO');
  assert.equal(AU.moveAsideIfStale(file, aside, fresh), 'kept');
  assert.deepEqual(fs.readdirSync(d), [path.basename(aside)]);
  assert.equal(JSON.parse(fs.readFileSync(aside, 'utf8')).token, 'pulse-c');
});

test('a newer file stands at the lock path: it wins and the moved copy goes', () => {
  const { d, file, aside } = setup();
  SF.renameWithRetry = (from, to, o) => {
    real.rename(from, to, o);
    fs.writeFileSync(file, JSON.stringify({ pid: 2, token: 'pulse-d' })); // created right after the move
  };
  fs.linkSync = fail('EPERM');
  assert.equal(AU.moveAsideIfStale(file, aside, fresh), 'kept');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).token, 'pulse-d');
  assert.deepEqual(fs.readdirSync(d), [LOCK]);
});
