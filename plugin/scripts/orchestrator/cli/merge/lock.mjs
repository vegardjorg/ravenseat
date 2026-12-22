// =============================================================
// cli/merge/lock.mjs: the merge lock, the in-progress refusal and the resume helpers (lib/mergeLock.js): one
// ravenseat merge at a time per data folder, released however the process ends, the git markers of an unfinished merge,
// rebase, cherry-pick or revert, and the merge commit that brought a tip into the base.
//
// Why a module: the merge flow in steps (SPLIT-1, see cli/merge.mjs); the checks, the steps and the after-merge part all
// read these. Moved as it was: same output, exit codes and files.
//
// Used by: cli/merge/mergeChecks.mjs, cli/merge/mergeSteps.mjs, cli/merge/afterMerge.mjs.
// Tested in: lib/__tests__/mergeLock.test.ts, __tests__/queueMergeResume.test.ts, __tests__/redteam/rt07-interrupted.test.ts,
//   __tests__/redteam/mergeTipLock.test.ts, lib/__tests__/batchRecheck.test.ts (waitForLock),
//   __tests__/batchUserWork.test.ts (taken twice).
// =============================================================

import path from 'node:path';

import { CLI, die, FOLDER, git, GIT_ROOT, require } from '../context.mjs';

// ---- The merge lock, the in-progress refusal and the resume (lib/mergeLock.js) -------------------------------------

export const ML = require('./lib/mergeLock.js');

/** True when `ancestor` is in the history of `ref` (git merge-base --is-ancestor). */
export const containsCommit = (ancestor, ref) =>
  !!ancestor && !!ref && (git(['merge-base', '--is-ancestor', ancestor, ref]) !== null || require('./lib/batchMerge.js').squashedInto(git, ancestor, ref));

/**
 * The absolute paths of files in the main checkout's git directory, from ONE `git rev-parse --git-path a --git-path b ...`
 * (one line per name, in order). A path, not whether the file exists, so the answer is kept for the process
 * (lib/gitFacts.js) and gitInProgress asks git once, not once per marker. A name maps to null when git failed.
 */
const gitPaths = (names) => {
  const out = git(['rev-parse', ...names.flatMap((n) => ['--git-path', n])]);
  const found = out == null ? [] : out.split(/\r?\n/).map((l) => l.trim());
  return new Map(names.map((n, i) => [n, found[i] ? path.resolve(GIT_ROOT, found[i]) : null]));
};
const MARKERS = ML.IN_PROGRESS.map((x) => x.marker);
/** The absolute path of a file in the main checkout's git directory (MERGE_HEAD, rebase-merge, ...). */
export const gitPathOf = (name) => gitPaths(MARKERS.includes(name) ? MARKERS : [name]).get(name) ?? null;

/**
 * The merge commit that brought `tip` into `base`: the first commit on base's first-parent line that descends from
 * the tip (a merge done by ravenseat merge, by hand or a fast-forward), or the squash commit that holds it (H5, review
 * 18.12: lib/batchMerge.js mergeCommitOf). null when the tip is not in base.
 */
export function mergeCommitFor(tip, base) {
  return require('./lib/batchMerge.js').mergeCommitOf(git, tip, base);
}

/**
 * BATCH-RECHECK-1: how long a green batch waits for the merge lock. A holder that leaves the base alone (a merge that is
 * refused, a sync, a stop) is done within seconds; one that runs its own gates takes minutes and then moves the base, so
 * the batch must be packed again whatever it waits.
 */
export const LOCK_WAIT_MS = 30_000;
/** That wait in ms. QUEUE_MERGE_LOCK_WAIT_MS exists for the tests and can only shorten it (as QUEUE_LOCK_WAIT_MS does). */
export function lockWaitMs(value = process.env.QUEUE_MERGE_LOCK_WAIT_MS) {
  const n = Number(value);
  return value != null && value !== '' && Number.isFinite(n) && n >= 0 ? Math.min(n, LOCK_WAIT_MS) : LOCK_WAIT_MS;
}
const LOCK_POLL_MS = 250;
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Tries `take` (ML.acquire's answer) until it is ok, `waitMs` has gone or `giveUp()` says that waiting is no use.
 * onWait(got) is called once, before the first pause. now and sleep: for the unit tests.
 */
export function waitForLock(take, { waitMs = LOCK_WAIT_MS, giveUp = () => false, onWait = () => {}, now = Date.now, sleep = sleepMs } = {}) {
  const until = now() + waitMs;
  let got = take();
  for (let first = true; !got.ok && now() < until && !giveUp(); first = false) {
    if (first) onWait(got);
    sleep(Math.min(LOCK_POLL_MS, Math.max(1, until - now())));
    got = take();
  }
  return got;
}

/**
 * Takes the merge lock (one ravenseat merge at a time per data folder) and makes sure it is released however the process ends:
 * a normal end, die()/process.exit (the 'exit' handler), an uncaught error (also 'exit') and Ctrl-C or a kill
 * (the signal handlers, which also record the interruption in the merge state). A hard crash (power, kill -9) leaves
 * the lock behind; the next merge sees that its pid is gone and takes it over.
 * onHeld (BM-LOCK-SHORT-1, merge --batch at its fast-forward): called with acquire's answer when another merge holds
 * the lock, and its result returned, instead of the stop; without it a held lock stops the command as before.
 * wait (BATCH-RECHECK-1): waitForLock's options, for a caller with a finished gate to lose; without it no wait.
 */
export function takeMergeLock(id, { resume, onHeld = null, wait = null }) {
  const got = waitForLock(() => ML.acquire(FOLDER, { task: id, command: resume ? 'merge --resume' : 'merge' }), wait ?? { waitMs: 0 });
  if (!got.ok && onHeld) return onHeld(got);
  if (!got.ok) die(ML.heldMessage({ file: got.file, holder: got.holder, ravenseat: CLI, id }));
  if (got.tookOver) {
    const h = got.tookOver.holder;
    console.log(
      `NB: took over a stale merge lock (${h?.command ?? 'merge'} ${h?.task ?? '?'}: ${got.tookOver.reason}).` +
        `${h?.task ? ` If that merge was cut off, ${CLI} merge ${h.task} --resume finishes it.` : ''}`,
    );
  }
  const ctl = { lock: got.lock, released: false, onSignal: null };
  const listeners = [];
  ctl.release = () => {
    if (ctl.released) return;
    ctl.released = true;
    // BATCH-RECHECK-1: a batch can take the lock twice in one process. A given-back lock's handlers go, or its signal
    // handler (first in line) would end the process before the second one noted the interruption.
    for (const [name, fn] of listeners) process.off(name, fn);
    try {
      ML.release(FOLDER, ctl.lock);
    } catch {
      /* a lock that cannot be removed is taken over as stale by the next merge (the pid is gone) */
    }
  };
  const listen = (name, fn) => {
    process.on(name, fn);
    listeners.push([name, fn]);
  };
  listen('exit', ctl.release);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    try {
      listen(sig, () => {
        if (ctl.onSignal) ctl.onSignal(sig);
        ctl.release();
        process.exit(130);
      });
    } catch {
      /* a signal this platform does not have */
    }
  }
  return ctl;
}

/** Ctrl-C reached the child of a step: a signal on POSIX, STATUS_CONTROL_C_EXIT (0xC000013A) on Windows. */
export const interruptedBy = (s) =>
  s.signal && ['SIGINT', 'SIGTERM', 'SIGHUP'].includes(s.signal) ? s.signal : s.status === 3221225786 ? 'Ctrl-C' : null;
