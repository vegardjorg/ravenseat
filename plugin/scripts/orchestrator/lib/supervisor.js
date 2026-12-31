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
//   - Never uses --force, --allow-partial or --by owner. merge.autoAgreed (lib/autoAgreed.js) changes nothing here:
//     its partial-auto merge is for an attended merge only.
//   - Never merges tasks with delivered_partial, open blockers, an owner question with no answer (unansweredQuestions),
//     or an answer that is no clear yes to the merge (logic/conflicts.js mergeWaits).
//   - Single-tick lock uses lib/queueLock.js (token with pid + nonce, created with wx; pidIdentity.holderAlive), so dead
//     holders are taken over by exactly one tick, and a release never removes another tick's lock (RACE-2).
//   - Every step runs through lib/treeRun.js runBounded with a limit derived from the gate budget, so a step over its
//     limit is ended with its whole tree (RACE-2).
//
// Tested in lib/__tests__/runOnce.test.ts and lib/__tests__/runOnceTimeout.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { holdOf } = require('./logic/base.js');
const { mergeWaits } = require('./logic/conflicts.js');
const { openBlockOf } = require('./logic/monitor.js');
const RH = require('./logic/reviewHold.js');
const PI = require('./pidIdentity.js');

const EXIT_WORK_LEFT = 0;
const EXIT_ERROR = 1;
const EXIT_IDLE = 3;
const EXIT_WAITING_OWNER = 14;

const LOCK_FILE = '.lockRunOnce';

/**
 * The owner questions of a task that have no answer: the ones it waits on (`waiting_on`, `merge_waiting_on`) and the ones
 * its own track registered. Every automatic merge asks here (`run --once`, and the pulse in cli/pulse/act.mjs); a merge by
 * hand is less strict (logic/conflicts.js mergeWaits). Left out: a checkpoint after this very task, which would wait for
 * the merge. A question hidden from the owner for any other reason counts. Pure.
 * @returns {string[]}
 */
function unansweredQuestions(o, queue) {
  const { registeredQuestions, questionPending } = require('./logic/questions.js');
  const resolved = new Set(queue?.resolved ?? []);
  const own = registeredQuestions(queue, o?.id, 0).registered.filter((q) => !questionPending(queue, q).includes(o.id));
  return [...new Set([...(o?.waiting_on ?? []), ...(o?.merge_waiting_on ?? []), ...own])].filter((q) => !resolved.has(q));
}

/** Tasks in review that are safe for --auto-merge (no hold or park, no partial delivery, no open blocker, no unanswered owner question). */
function findReadyToMerge(queue) {
  return (queue?.tasks ?? [])
    .filter((o) => {
      if (o?.status !== 'review') return false;
      // FAULT-HOLD-1: the owner's hold (pulse-check --hold) holds here too; cli/runOnce.mjs taskHolds says why.
      if (RH.heldInReview(o) || holdOf(o)) return false;
      if (o.delivered_partial) return false;
      if (openBlockOf(o)) return false;
      if (mergeWaits(o, queue).length > 0) return false;
      // An unattended merge is stricter than a manual one: any unanswered owner question on the task holds it.
      return unansweredQuestions(o, queue).length === 0;
    })
    .map((o) => o.id);
}

/**
 * Tasks with open owner questions or merge holds that require an owner decision. A checkpoint whose stage is not done
 * is not one of them (the owner cannot answer it yet), also when a task waits on it.
 */
function findOwnerWaiting(queue) {
  const { openQuestionIds, hiddenQuestionIds } = require('./queueDiff.js');
  const skip = new Set([...(queue?.resolved ?? []), ...hiddenQuestionIds(queue)]);
  const open = new Set();
  for (const o of queue?.tasks ?? []) {
    if (['done', 'cancelled', 'external'].includes(o?.status)) continue;
    for (const q of [...(o.waiting_on ?? []), ...(o.merge_waiting_on ?? [])]) {
      if (!skip.has(q)) open.add(q);
    }
    if (o?.status === 'proposed') open.add(`proposed:${o.id}`);
  }
  for (const q of openQuestionIds(queue)) open.add(q);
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
    // If everything left in review/waiting is strictly blocked on owner questions and nothing moved, signal 14. An answer
    // that asks for a fix round is work left, not a wait on the owner.
    const allReviewHeldByOwner =
      advanced === 0 &&
      runningOrReview.every((o) => o.status === 'review' && mergeWaits(o, queue).some((w) => w.why === 'open')) &&
      active.filter((o) => o.status === 'waiting').every((o) => (o.waiting_on ?? []).some((q) => !(queue?.resolved ?? []).includes(q)));
    if (allReviewHeldByOwner && ownerWaits.length > 0) return EXIT_WAITING_OWNER;
    return EXIT_WORK_LEFT;
  }
  // Only waiting tasks remain: if any owner questions hold them and nothing started, return 14.
  if (ownerWaits.length > 0) return EXIT_WAITING_OWNER;
  return EXIT_WORK_LEFT;
}

/**
 * A lock FILE at the lock's path, as ticks before RACE-2 wrote it. A live holder refuses; a dead one is removed, but only
 * when its bytes are still what was judged (another tick may have replaced it meanwhile). Then the folder protocol decides.
 * @returns {{ ok: false, reason: string, holder: object|null } | null} null = go on with the folder lock
 */
function clearLegacyLockFile(file, isAlive) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch {
    return null;
  }
  if (st.isDirectory()) return null;
  let text = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let existing = null;
  try {
    existing = JSON.parse(text);
  } catch {
    existing = null;
  }
  const alive =
    existing &&
    Number.isInteger(existing.pid) &&
    existing.hostname === os.hostname() &&
    (isAlive ? isAlive(existing.pid, existing) : PI.holderAlive({ pid: existing.pid, started: existing.started }));
  if (alive) return { ok: false, reason: `another ravenseat run --once is active (pid ${existing.pid})`, holder: existing };
  try {
    if (fs.readFileSync(file, 'utf8') === text) fs.rmSync(file, { force: true });
  } catch {
    /* gone already: the folder protocol below decides */
  }
  return null;
}

/**
 * Acquires the single-tick lock in `folder` (RACE-2). The lock is `<folder>/.lockRunOnce`, a folder run by the queue lock's
 * protocol (lib/queueLock.js acquire with waitMs 0): a token with pid, start time and a random nonce, created with `wx`,
 * so of two ticks on the same stale lock exactly one wins, and a live holder (pidIdentity.holderAlive) is never taken
 * over. `release` removes only this tick's own token (checked by its nonce), so a tick that lost the lock never removes
 * the next holder's. `isAlive(pid, owner)` replaces the liveness check (tests).
 */
function acquireTickLock(folder, { pid = process.pid, now, isAlive } = {}) {
  const QL = require('./queueLock.js');
  const dir = path.join(folder, LOCK_FILE);
  fs.mkdirSync(folder, { recursive: true });
  const legacy = clearLegacyLockFile(dir, isAlive);
  if (legacy) return legacy;
  const clock = now instanceof Date ? () => now.getTime() : typeof now === 'function' ? now : Date.now;
  let r;
  try {
    r = QL.acquire(dir, { waitMs: 0, pid, now: clock, ...(isAlive ? { isAlive } : {}) });
  } catch (e) {
    return { ok: false, reason: `could not take the run lock: ${e?.message ?? e}`, holder: null };
  }
  if (!r.ok) {
    // The first token with a usable owner (GATE-5), not simply the first: a newer unreadable token hides the live holder.
    const holder = QL.holderToken(r.state)?.owner ?? null;
    const reason = r.verdict?.holderAlive
      ? `another ravenseat run --once is active (pid ${holder?.pid ?? '?'})`
      : `another ravenseat run --once holds or is taking the run lock (${r.verdict?.reason ?? 'lost the race for it'})`;
    return { ok: false, reason, holder };
  }
  let released = false;
  return {
    ok: true,
    file: dir,
    holder: r.me,
    tookOver: r.tookOver,
    /** Gives the lock back once; true when this tick still held it. */
    release: () => {
      if (released) return false;
      released = true;
      return QL.release(dir, r.me);
    },
  };
}

/** How long one bounded step may run in a tick, in ms, with the margin over the budgets it waits on. */
const STEP_MARGIN_SEC = 300;
const PULSE_STEP_MS = 30_000;
const FILL_STEP_MS = 120_000;

/**
 * The time limits of a tick's steps, derived from the gate budget (RACE-2): a receive runs the quick gates with
 * baseGate.timeoutSec, may wait gateQueue.maxWaitMin for a gate slot and runs the done command (doneCheck.timeoutSec);
 * a merge can run a gate and the base gate, so it gets one more gate budget and slot wait. A fixed limit below the gate
 * budget killed a normal receive in the middle of its gates.
 * @returns {{ pulse: number, receive: number, merge: number, fill: number }}
 */
function stepTimeoutsMs(cfg = {}, { marginSec = STEP_MARGIN_SEC, env = process.env } = {}) {
  const gateSec = require('./baseHealth.js').baseGateSetup(cfg).timeoutSec;
  const waitSec = require('./gateQueue.js').setupFrom(cfg, env).maxWaitMin * 60;
  const doneSec = require('./doneCheck.js').doneCheckSetup(cfg).timeoutSec;
  const receiveSec = gateSec + waitSec + doneSec + marginSec;
  const mergeSec = receiveSec + gateSec + waitSec;
  return { pulse: PULSE_STEP_MS, receive: receiveSec * 1000, merge: mergeSec * 1000, fill: FILL_STEP_MS };
}

/** One argument for the shell runBounded starts (cmd.exe on Windows, sh on POSIX). Throws on what cmd.exe cannot carry. */
function shellArg(value, platform = process.platform) {
  const t = String(value);
  if (platform === 'win32') {
    if (/["%\r\n^&|<>]/.test(t)) throw new Error(`cannot pass ${JSON.stringify(t)} to a step safely`);
    return `"${t}"`;
  }
  return `'${t.replace(/'/g, `'\\''`)}'`;
}

/**
 * Runs `node <script> <args...>` in `cwd` through lib/treeRun.js runBounded (RACE-2): at `timeoutMs` the WHOLE tree is
 * ended (queue.mjs and the gates.mjs and test runner it started), and it is also ended when this tick dies. spawnSync's
 * own timeout killed only queue.mjs, and the gate it started kept its slot and ran on in the main checkout.
 * @returns {{ code: number, out: string, err: string, timedOut: boolean }} code 124 on a timeout
 */
function runStepBounded({ script, args = [], cwd, timeoutMs, env = process.env, runBounded = null }) {
  const TR = require('./treeRun.js');
  let command;
  try {
    command = [process.execPath, script, ...args].map((x) => shellArg(x)).join(' ');
  } catch (e) {
    return { code: 1, out: '', err: e.message, timedOut: false };
  }
  const { spawnSync } = require('node:child_process');
  const spawn = (file, argv, opts) => spawnSync(file, argv, { ...opts, env });
  const r = (runBounded ?? TR.runBounded)(command, { cwd, timeoutMs, spawn });
  return {
    code: r.timedOut ? 124 : (r.status ?? 1),
    out: r.stdout ?? '',
    err: r.stderr ?? '',
    timedOut: !!r.timedOut,
  };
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
  unansweredQuestions,
  findReadyToMerge,
  findOwnerWaiting,
  decideTickExit,
  acquireTickLock,
  STEP_MARGIN_SEC,
  stepTimeoutsMs,
  shellArg,
  runStepBounded,
  runTickRow,
};
