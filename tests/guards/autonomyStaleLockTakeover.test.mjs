// Gate (cicd-RV38, from the KS-S22 review, security L1): the auto-transitions lock (plugin/scripts/orchestrator/lib/
// autonomy.js takeLock) must never have two holders. Before the fix a stale lock was taken over by renaming it aside:
// pulse A saw a stale lock, pulse B took it over and wrote a fresh one, then A renamed B's fresh lock aside, and a
// pulse C could create a lock before A put it back. Now a takeover runs inside a short exclusive mutex
// (<lock>.takeover) and checks staleness again there, so a fresh lock is never removed. cicd-RV43: a dead mutex and a
// stale lock are moved aside and checked once more (moveAsideIfStale), never removed by path; the races run below.
//
// Real files in a temp folder (no git, no process). Run: node --test tests/guards/autonomyStaleLockTakeover.test.mjs
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AU = createRequire(import.meta.url)(path.join(REPO, 'plugin/scripts/orchestrator/lib/autonomy.js'));
const LOCK = 'auto-transitions.lock';
// The temp folders go after the file (TEST-HYGIENE-BUGS-1: 8 were left per run); the rs- prefix is one the temp sweep
// knows (redteam/project.ts SWEEP_NAME), for a killed run.
const made = [];
after(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const temp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-au-lock-'));
  made.push(d);
  return d;
};
const writeLock = (d, token) => fs.writeFileSync(path.join(d, LOCK), JSON.stringify({ pid: 1, at: new Date().toISOString(), token }));
const tokenIn = (d) => JSON.parse(fs.readFileSync(path.join(d, LOCK), 'utf8')).token;
// AUD-B6-6: old enough to be stale (the lock outlives a 120 s pulse child, so its stale age is above that).
const OLD = AU.LOCK_STALE_MS + 60_000;
const age = (file, ms) => {
  const t = new Date(Date.now() - ms);
  fs.utimesSync(file, t, t);
};

test('a stale lock is taken over, and the takeover leaves no side file', () => {
  const d = temp();
  writeLock(d, 'dead-pulse');
  age(path.join(d, LOCK), OLD);
  assert.equal(AU.takeLock(d), true);
  assert.notEqual(tokenIn(d), 'dead-pulse');
  assert.deepEqual(fs.readdirSync(d), [LOCK]);
  AU.releaseLock(d);
  assert.deepEqual(fs.readdirSync(d), []);
});

test('while another pulse takes a stale lock over (its mutex is live), a second takeover touches nothing', () => {
  const d = temp();
  writeLock(d, 'dead-pulse');
  age(path.join(d, LOCK), OLD);
  fs.writeFileSync(path.join(d, `${LOCK}.takeover`), 'pulse-b');
  assert.equal(AU.takeLock(d), false);
  assert.equal(tokenIn(d), 'dead-pulse');
  assert.equal(fs.readFileSync(path.join(d, `${LOCK}.takeover`), 'utf8'), 'pulse-b');
});

test('a fresh lock stands', () => {
  const d = temp();
  writeLock(d, 'pulse-b');
  assert.equal(AU.takeLock(d), false);
  assert.equal(tokenIn(d), 'pulse-b');
  assert.deepEqual(fs.readdirSync(d), [LOCK]);
});

// cicd-RV43 (review of KS-S27, L2/L3): the interleavings run for real, not as an order of strings in the source.
// takeOverStale is the step after takeLock's first stat, so calling it with a fresh lock in place is exactly "pulse B
// wrote a fresh lock between pulse A's first stat and A's takeover".
test('race: B writes a fresh lock after A saw a stale one; A then takes over and leaves B\'s lock alone', () => {
  const d = temp();
  writeLock(d, 'pulse-b');
  assert.equal(AU.takeOverStale(d, path.join(d, LOCK), 'pulse-a', Date.now()), false);
  assert.equal(tokenIn(d), 'pulse-b');
  assert.deepEqual(fs.readdirSync(d), [LOCK], 'no mutex and no side file left behind');
});

test('race: a pulse that moves a lock which turned fresh puts it back (a second mutex holder never removes it)', () => {
  const d = temp();
  const file = path.join(d, LOCK);
  writeLock(d, 'pulse-c');
  const stale = (p) => Date.now() - fs.statSync(p).mtimeMs >= 60_000;
  assert.equal(AU.moveAsideIfStale(file, `${file}.pulse-b.stale`, stale), 'kept');
  assert.equal(tokenIn(d), 'pulse-c');
  assert.deepEqual(fs.readdirSync(d), [LOCK]);
  age(file, OLD);
  assert.equal(AU.moveAsideIfStale(file, `${file}.pulse-b.stale`, stale), 'moved');
  assert.deepEqual(fs.readdirSync(d), []);
  assert.equal(AU.moveAsideIfStale(file, `${file}.pulse-b.stale`, stale), 'gone');
});

test('race: B read a dead mutex, A cleared it, C made a fresh one; B\'s clean-up leaves C\'s mutex in place', () => {
  const d = temp();
  const mutex = path.join(d, `${LOCK}.takeover`);
  fs.writeFileSync(mutex, 'pulse-c'); // C's fresh mutex where the dead one stood
  const dead = (p) => fs.readFileSync(p, 'utf8') === 'died-inside' && Date.now() - fs.statSync(p).mtimeMs >= 60_000;
  assert.equal(AU.moveAsideIfStale(mutex, `${mutex}.pulse-b.dead`, dead), 'kept');
  assert.equal(fs.readFileSync(mutex, 'utf8'), 'pulse-c');
  assert.deepEqual(fs.readdirSync(d), [`${LOCK}.takeover`]);
  // An old file with another token is kept too: only the token B read goes.
  age(mutex, OLD);
  assert.equal(AU.moveAsideIfStale(mutex, `${mutex}.pulse-b.dead`, dead), 'kept');
  assert.equal(fs.readFileSync(mutex, 'utf8'), 'pulse-c');
});

test('a mutex that cannot be created (not EEXIST) makes the pulse step back instead of throwing', () => {
  const d = temp();
  assert.equal(AU.takeOverStale(d, path.join(d, 'no-such-folder', LOCK), 'pulse-a', Date.now()), false);
  assert.deepEqual(fs.readdirSync(d), []);
});

test('a mutex left by a pulse that died inside the takeover is cleared, and the next pulse takes the lock over', () => {
  const d = temp();
  writeLock(d, 'dead-pulse');
  age(path.join(d, LOCK), OLD);
  const mutex = path.join(d, `${LOCK}.takeover`);
  fs.writeFileSync(mutex, 'died-inside');
  age(mutex, OLD);
  assert.equal(AU.takeLock(d), false); // this pulse clears the dead mutex and steps back
  assert.equal(fs.existsSync(mutex), false);
  assert.equal(tokenIn(d), 'dead-pulse');
  assert.equal(AU.takeLock(d), true); // the next one takes over
  assert.deepEqual(fs.readdirSync(d), [LOCK]);
  AU.releaseLock(d);
});

test('takeLock moves no lock itself: only takeOverStale does, inside its mutex (an unguarded move moved a fresh lock)', () => {
  const src = fs.readFileSync(path.join(REPO, 'plugin/scripts/orchestrator/lib/autonomy.js'), 'utf8');
  const take = src.slice(src.indexOf('function takeLock('), src.indexOf('function takeOverStale('));
  assert.ok(take.length > 0);
  assert.doesNotMatch(take, /renameWithRetry|renameSync|rmSync/);
  assert.match(src.slice(src.indexOf('function takeOverStale(')), /\.takeover`/);
});
