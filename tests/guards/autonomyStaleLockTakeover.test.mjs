// Gate (cicd-RV38, from the KS-S22 review, security L1): the auto-transitions lock (plugin/scripts/orchestrator/lib/
// autonomy.js takeLock) must never have two holders. Before the fix a stale lock was taken over by renaming it aside:
// pulse A saw a stale lock, pulse B took it over and wrote a fresh one, then A renamed B's fresh lock aside, and a
// pulse C could create a lock before A put it back. Now a takeover runs inside a short exclusive mutex
// (<lock>.takeover) and checks staleness again there, so a fresh lock is never removed.
//
// Real files in a temp folder (no git, no process). Run: node --test tests/guards/autonomyStaleLockTakeover.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AU = createRequire(import.meta.url)(path.join(REPO, 'plugin/scripts/orchestrator/lib/autonomy.js'));
const LOCK = 'auto-transitions.lock';
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'au-lock-'));
const writeLock = (d, token) => fs.writeFileSync(path.join(d, LOCK), JSON.stringify({ pid: 1, at: new Date().toISOString(), token }));
const tokenIn = (d) => JSON.parse(fs.readFileSync(path.join(d, LOCK), 'utf8')).token;
const age = (file, ms) => {
  const t = new Date(Date.now() - ms);
  fs.utimesSync(file, t, t);
};

test('a stale lock is taken over, and the takeover leaves no side file', () => {
  const d = temp();
  writeLock(d, 'dead-pulse');
  age(path.join(d, LOCK), 120_000);
  assert.equal(AU.takeLock(d), true);
  assert.notEqual(tokenIn(d), 'dead-pulse');
  assert.deepEqual(fs.readdirSync(d), [LOCK]);
  AU.releaseLock(d);
  assert.deepEqual(fs.readdirSync(d), []);
});

test('while another pulse takes a stale lock over (its mutex is live), a second takeover touches nothing', () => {
  const d = temp();
  writeLock(d, 'dead-pulse');
  age(path.join(d, LOCK), 120_000);
  fs.writeFileSync(path.join(d, `${LOCK}.takeover`), 'pulse-b');
  assert.equal(AU.takeLock(d), false);
  assert.equal(tokenIn(d), 'dead-pulse');
  assert.equal(fs.readFileSync(path.join(d, `${LOCK}.takeover`), 'utf8'), 'pulse-b');
});

test('a fresh lock stands, and inside the mutex the lock is checked stale again before it is moved', () => {
  const d = temp();
  writeLock(d, 'pulse-b');
  assert.equal(AU.takeLock(d), false);
  assert.equal(tokenIn(d), 'pulse-b');
  assert.deepEqual(fs.readdirSync(d), [LOCK]);
  // The interleaving itself (B writes a fresh lock between A's first stat and A's takeover) has no hook to stage it;
  // the order in the source holds it: the mutex first, then the second stat, then the only removal of the lock.
  const src = fs.readFileSync(path.join(REPO, 'plugin/scripts/orchestrator/lib/autonomy.js'), 'utf8');
  const over = src.slice(src.indexOf('function takeOverStale('), src.indexOf('function lockToken('));
  const iMutex = over.indexOf("{ flag: 'wx' }");
  const iStat = over.indexOf('fs.statSync(file)');
  const iMove = over.indexOf('renameWithRetry(file,');
  assert.ok(iMutex > 0 && iMutex < iStat && iStat < iMove, `order: mutex ${iMutex}, stat ${iStat}, move ${iMove}`);
  assert.equal(iMove, over.lastIndexOf('renameWithRetry(file,'));
  assert.doesNotMatch(over, /fs\.rmSync\(file\b/);
});

test('a mutex left by a pulse that died inside the takeover is cleared, and the next pulse takes the lock over', () => {
  const d = temp();
  writeLock(d, 'dead-pulse');
  age(path.join(d, LOCK), 120_000);
  const mutex = path.join(d, `${LOCK}.takeover`);
  fs.writeFileSync(mutex, 'died-inside');
  age(mutex, 120_000);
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
