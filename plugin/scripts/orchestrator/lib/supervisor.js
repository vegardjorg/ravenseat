// =============================================================
// supervisor.js: pure rules, exit codes and single-tick lock for `ravenseat run --once` (HL-0 & SEAM-5).
//
// No daemon loop in Ravenseat: external schedulers invoke `ravenseat run --once` on their own cadence.
// Exit codes (checked against all Ravenseat CLI codes; 14 is dedicated to waiting-on-owner):
//   0   work in progress or work advanced this tick
//   3   idle (no waiting, running, picked or review tasks left; matches `ravenseat state`)
//   14  waiting on owner decisions (open owner questions / merge_waiting_on / merge-hold; no runnable work)
//   1   error (lock contention, invalid flags, or fatal step failure)
//
// Unattended safety rules (HL-0):
//   - Merge only when --auto-merge is passed.
//   - Never uses --force, --allow-partial or --by owner.
//   - Never merges tasks with delivered_partial, open blockers, or unresolved waiting_on / merge_waiting_on.
//   - Single-tick lock uses lib/pidIdentity.js holderAlive so dead holders are cleanly taken over.
//
// Tested in lib/__tests__/runOnce.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mergeWaitingOn } = require('./logic/conflicts.js');
const { openBlockOf } = require('./logic/monitor.js');
const PI = require('./pidIdentity.js');

const EXIT_WORK_LEFT = 0;
const EXIT_ERROR = 1;
const EXIT_IDLE = 3;
const EXIT_WAITING_OWNER = 14;

const LOCK_FILE = '.lockRunOnce';

/** Tasks in review that are safe for --auto-merge (no partial delivery, no open blocker, no unresolved owner wait). */
function findReadyToMerge(queue) {
  const resolved = queue?.resolved ?? [];
  return (queue?.tasks ?? [])
    .filter((o) => {
      if (o?.status !== 'review') return false;
      if (o.delivered_partial) return false;
      if (openBlockOf(o)) return false;
      if (mergeWaitingOn(o, resolved).length > 0) return false;
      // An unattended merge is stricter than a manual one: any unanswered owner question on the task holds it.
      if ((o.waiting_on ?? []).some((q) => !resolved.includes(q))) return false;
      return true;
    })
    .map((o) => o.id);
}

/** Tasks with open owner questions or merge holds that require an owner decision. */
function findOwnerWaiting(queue) {
  const resolved = new Set(queue?.resolved ?? []);
  const open = new Set();
  for (const o of queue?.tasks ?? []) {
    if (['done', 'cancelled', 'external'].includes(o?.status)) continue;
    for (const q of [...(o.waiting_on ?? []), ...(o.merge_waiting_on ?? [])]) {
      if (!resolved.has(q)) open.add(q);
    }
    if (o?.status === 'proposed') open.add(`proposed:${o.id}`);
  }
  for (const q of Object.keys(queue?.question ?? {})) {
    if (!resolved.has(q)) open.add(q);
  }
  return [...open];
}

/** Computes the ravenseat run --once exit code from the post-tick queue state and step counts. */
function decideTickExit({ queue, advanced = 0, errors = 0 }) {
  if (errors > 0 && advanced === 0) return EXIT_ERROR;
  const active = (queue?.tasks ?? []).filter((o) => ['waiting', 'running', 'picked', 'review'].includes(o?.status));
  const ownerWaits = findOwnerWaiting(queue);
  if (active.length === 0) {
    return ownerWaits.length > 0 ? EXIT_WAITING_OWNER : EXIT_IDLE;
  }
  const runningOrReview = active.filter((o) => o.status === 'running' || o.status === 'picked' || o.status === 'review');
  if (advanced > 0 || runningOrReview.length > 0) {
    // If everything left in review/waiting is strictly blocked on owner questions and nothing moved, signal 14.
    const allReviewHeldByOwner =
      advanced === 0 &&
      runningOrReview.every((o) => o.status === 'review' && mergeWaitingOn(o, queue?.resolved).length > 0) &&
      active.filter((o) => o.status === 'waiting').every((o) => (o.waiting_on ?? []).some((q) => !(queue?.resolved ?? []).includes(q)));
    if (allReviewHeldByOwner && ownerWaits.length > 0) return EXIT_WAITING_OWNER;
    return EXIT_WORK_LEFT;
  }
  // Only waiting tasks remain: if any owner questions hold them and nothing started, return 14.
  if (ownerWaits.length > 0) return EXIT_WAITING_OWNER;
  return EXIT_WORK_LEFT;
}

/** Acquires the single-tick lock in `folder` with PID + start-time liveness check (takes over dead holders). */
function acquireTickLock(folder, { pid = process.pid, now = new Date(), isAlive } = {}) {
  const file = path.join(folder, LOCK_FILE);
  fs.mkdirSync(folder, { recursive: true });
  const writeLock = () => {
    const holder = { pid, hostname: os.hostname(), started: now.toISOString() };
    const fd = fs.openSync(file, 'wx');
    try {
      fs.writeFileSync(fd, `${JSON.stringify(holder)}\n`);
    } finally {
      fs.closeSync(fd);
    }
    return {
      ok: true,
      file,
      holder,
      release: () => {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          /* already gone */
        }
      },
    };
  };
  try {
    return writeLock();
  } catch (e) {
    if (e?.code !== 'EEXIST') return { ok: false, reason: e?.message ?? String(e), holder: null };
  }
  let existing = null;
  try {
    existing = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    existing = null;
  }
  const alive =
    existing &&
    Number.isInteger(existing.pid) &&
    existing.hostname === os.hostname() &&
    PI.holderAlive({ pid: existing.pid, started: existing.started }, isAlive ? { isAlive } : undefined);
  if (alive) {
    return { ok: false, reason: `another ravenseat run --once is active (pid ${existing.pid})`, holder: existing };
  }
  try {
    fs.rmSync(file, { force: true });
    return writeLock();
  } catch (e) {
    return { ok: false, reason: `could not take over stale run lock: ${e?.message ?? e}`, holder: existing };
  }
}

/** Event row for times.jsonl (schema_v: 1). */
function runTickRow({ time, received = 0, merged = 0, filled = 0, waitingOnOwner = 0, exitCode = 0 }) {
  return {
    schema_v: 1,
    time: time ?? new Date().toISOString(),
    event: 'runTick',
    received,
    merged,
    filled,
    waiting_on_owner: waitingOnOwner,
    exit_code: exitCode,
  };
}

module.exports = {
  EXIT_WORK_LEFT,
  EXIT_ERROR,
  EXIT_IDLE,
  EXIT_WAITING_OWNER,
  LOCK_FILE,
  findReadyToMerge,
  findOwnerWaiting,
  decideTickExit,
  acquireTickLock,
  runTickRow,
};
