// =============================================================
// lib/mergeLock.js: the merge lock, the merge state file and the check for an unfinished git operation, for `ravenseat merge`.
//
// WHY: `ravenseat merge` runs several steps in a row (merge-track, the migration push, the gates, the base gate, set done,
// fill). Three things went wrong before (review 2026-11-02, M6, M7, M8):
//   * A merge left in place (MERGE_HEAD from an earlier conflict) made the next `ravenseat merge B` commit A's merge and mark
//     B done. Now the merge refuses to start while git has a merge, rebase, cherry-pick or revert in progress
//     (gitInProgress), and the tip of the track must be in the base before `done` (cli/merge.mjs).
//   * Ctrl-C or a crash after the merge but before `done` left the task in review with nothing to continue from. Now
//     every step is written to a small state file (merge-state-<id>.json in the data folder) as it starts and ends,
//     so `ravenseat merge <id> --resume` knows which steps are left.
//   * Two `ravenseat merge` at the same time could merge on top of each other. Now one merge runs at a time per data folder
//     (the lock <dataFolder>/.mergeLock, with pid, host, start time, task and command).
//
// THE LOCK (LAGRING step 6: one lock implementation): a lib/queueLock.js folder, so the merge lock has the queue lock's
// generation rule and takeover. A holder on this host is taken over the moment its pid is gone (or it started before
// the last boot, so its pid belongs to another process: lib/pidIdentity.js) and never while it runs,
// whatever its age (before, a live merge older than 6 h was taken over too; a stuck one is now released by the owner:
// delete the folder). A holder on another host (a network data folder) is taken over after maxAgeMs (6 h). The task and
// command ride in the token (queueLock meta), so a refusal names the merge that holds it. Only the holder's own token
// (its nonce) is ever released. A folder with no holder to see (empty, or a token that cannot be read) is retried for
// 2.5 s before the merge is refused, so a merge starting or ending at that moment does not fail the next one (RACE-3).
// A merge.lock FILE from an older version is still honoured by the old rule (staleReason): a live holder holds, a stale
// one is removed before the new lock is taken.
//
// No I/O beyond the data folder and the lock and state files; git is reached through a `gitPath` callback, so the
// rules can be tested without a repo.
//
// Used by: cli/merge.mjs (cmdMerge). Tested in: lib/__tests__/mergeLock.test.ts, __tests__/queueMergeResume.test.ts,
// lib/__tests__/queueLockCleanup.test.ts.
// =============================================================

const fs = require('node:fs');
const QL = require('./queueLock.js');
const PI = require('./pidIdentity.js');
const os = require('node:os');
const path = require('node:path');

/** A merge with slow gates and a migration push can run for a long time; a lock older than this is stale anyway. */
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

const LOCK_NAME = '.mergeLock';
/** The lock file of the versions before the lock moved to lib/queueLock.js; still honoured (see acquire). */
const LEGACY_NAME = 'merge.lock';

/** How long a merge retries when it sees no holder in the lock folder (see acquire). */
const NO_HOLDER_RETRY_MS = 2_500;
const RETRY_POLL_MS = 100;
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The lock (a lib/queueLock.js folder) in the data folder. */
function lockFile(folder) {
  return path.join(folder, LOCK_NAME);
}

function legacyFile(folder) {
  return path.join(folder, LEGACY_NAME);
}

/**
 * True when the process with this pid runs on this machine. `process.kill(pid, 0)` sends no signal; it only checks.
 * EPERM means it runs but belongs to another user (alive). Anything that is not a positive integer is not alive.
 */
function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

/**
 * The default alive check: the holder's pid and start (lib/pidIdentity.js holderAlive), so a holder from before the
 * last boot is gone even when its pid now belongs to another process (LH-6).
 */
function holderAlive(pid, holder) {
  return PI.holderAlive({ pid, started: holder?.started });
}

/** An injected clock makes the boot rule meaningless (it compares with the real boot): the pid alone then. */
const defaultAlive = (clock) => (clock == null ? holderAlive : pidAlive);

/**
 * Why a lock is stale, or null when it is held. A lock that cannot be read or parsed (a crash in the middle of the
 * write) is stale only when the file is older than a minute, so a lock being written right now is not taken.
 * @param {object|null} holder the parsed lock (null when it could not be parsed)
 * @param {{ now?: number, host?: string, alive?: (pid: number, holder?: object) => boolean, maxAgeMs?: number, mtimeMs?: number }} x
 * @returns {string|null}
 */
function staleReason(holder, { now: clock, host = os.hostname(), alive = defaultAlive(clock), maxAgeMs = MAX_AGE_MS, mtimeMs } = {}) {
  const now = clock ?? Date.now();
  mtimeMs ??= now;
  if (!holder || typeof holder !== 'object') return now - mtimeMs > 60_000 ? 'the lock file cannot be read' : null;
  const started = Date.parse(holder.started ?? '');
  const age = Number.isFinite(started) ? now - started : Infinity;
  if (holder.host === host && !alive(holder.pid, holder)) return `the process ${holder.pid} on ${host} is no longer running`;
  if (age > maxAgeMs)
    return `it is older than ${Math.round(maxAgeMs / 60000)} min${Number.isFinite(age) ? ` (${Math.round(age / 60000)} min)` : ''}`;
  return null;
}

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const READ_RETRY_TRIES = 6;

function readLock(file, { fsMod = fs, sleep = sleepMs } = {}) {
  let text;
  let mtimeMs;
  for (let i = 1; ; i++) {
    try {
      text = fsMod.readFileSync(file, 'utf8');
      mtimeMs = fsMod.statSync(file).mtimeMs;
      break;
    } catch (e) {
      if (e?.code === 'ENOENT') return { missing: true };
      if (i >= READ_RETRY_TRIES || !RETRY_CODES.has(e?.code)) throw e;
      sleep(25 * 2 ** (i - 1));
    }
  }
  try {
    return { text, mtimeMs, holder: JSON.parse(text) };
  } catch {
    return { text, mtimeMs, holder: null };
  }
}

/**
 * Takes the merge lock. Never waits on a holder: a held lock is an answer for the caller (a clear message), not a reason
 * to queue. Only when no holder is seen at all does it retry, for up to retryMs (see below).
 * @param {string} folder the data folder
 * @param {{ task: string, command?: string, now?: number, pid?: number, host?: string, alive?: Function,
 *   maxAgeMs?: number, retryMs?: number, sleep?: (ms: number) => void }} x  retryMs and sleep: for the tests
 * @returns {{ ok: true, file: string, lock: object, tookOver: { holder: object|null, reason: string }|null }
 *   | { ok: false, file: string, holder: object|null, seen?: string }}  seen: what the folder showed when no holder was
 *   seen (for heldMessage)
 */
function acquire(
  folder,
  { task, command = 'merge', now: clock, pid = process.pid, host = os.hostname(), alive = defaultAlive(clock), maxAgeMs = MAX_AGE_MS, retryMs = NO_HOLDER_RETRY_MS, sleep = sleepMs } = {},
) {
  const now = clock ?? Date.now();
  fs.mkdirSync(folder, { recursive: true });
  const file = lockFile(folder);
  // A merge.lock file from an older version: a live holder still holds (the old rule, staleReason), a stale one is
  // removed, but only while it is the same bytes that were judged (a fresh one written in between is left alone).
  let tookOver = null;
  const legacy = legacyFile(folder);
  const seen = readLock(legacy);
  if (!seen.missing) {
    const reason = staleReason(seen.holder, { now, host, alive, maxAgeMs, mtimeMs: seen.mtimeMs });
    if (!reason) return { ok: false, file: legacy, holder: seen.holder };
    try {
      if (fs.readFileSync(legacy, 'utf8') === seen.text) fs.rmSync(legacy, { force: true });
    } catch {
      /* gone meanwhile */
    }
    if (fs.existsSync(legacy)) return { ok: false, file: legacy, holder: readLock(legacy).holder ?? null };
    tookOver = { holder: seen.holder, reason };
  }
  // A held merge lock is an answer, not a reason to wait: one try when a holder is seen. With no holder in sight (an
  // empty folder, a token that cannot be read, a race lost to a merge starting or ending) a short retry instead: an
  // empty folder is taken after QL.EMPTY_AGE_MS, which fits in NO_HOLDER_RETRY_MS (RACE-3). staleAgeMs: another host's
  // holder after 6 h. The clock runs while retrying (the empty-folder age needs it), unless a test fixed it.
  const tick = clock == null ? Date.now : () => clock;
  const deadline = Date.now() + retryMs;
  let got;
  for (;;) {
    got = QL.acquire(file, { waitMs: 0, pid, hostname: host, isAlive: alive, now: tick, staleAgeMs: maxAgeMs, meta: { task, command } });
    if (got.ok || holderSeen(got, host)) break;
    const left = deadline - Date.now();
    if (left <= 0) break;
    sleep(Math.min(RETRY_POLL_MS, left));
  }
  if (!got.ok) {
    // The first token with a usable owner (RACE-3b): an unreadable or vanished newer token never hides a live one below it.
    const holder = holderOf((got.state?.tokens ?? []).find((t) => namedOwner(t.owner))?.owner);
    return { ok: false, file, holder, ...(holderSeen(got, host) ? {} : { seen: seenText(got.state) }) };
  }
  if (got.tookOver) tookOver = { holder: holderOf(got.previous), reason: got.tookOver };
  return { ok: true, file, lock: got.me, tookOver };
}

/** A token with a pid and a host (the queue lock's usable owner). */
const namedOwner = (o) => !!o && typeof o === 'object' && Number.isInteger(o.pid) && o.pid > 0 && typeof o.hostname === 'string' && o.hostname !== '';

/** Did the try see a holder: a live one on this host, or one on another host (judged by its age, never retried)? */
function holderSeen(got, host) {
  if (got.verdict?.holderAlive) return true;
  return (got.state?.tokens ?? []).some((t) => namedOwner(t.owner) && t.owner.hostname !== host);
}

/** What the lock folder showed when no holder was seen, for the message. */
function seenText(state) {
  if (!state) return 'the lock folder changed or could not be read on every try (a merge starting or ending at that moment)';
  const age = Number.isFinite(state.ageMs) && state.ageMs >= 0 ? `, ${Math.round(state.ageMs / 1000)} s old` : '';
  if (state.tokens.length) return `a lock token (${state.tokens.map((t) => t.name).join(', ')}) that cannot be read${age}`;
  if (state.other.length) return `a lock folder without a token, with ${state.other.join(', ')} in it${age}`;
  return `an empty lock folder${age}`;
}

/** A token as the holder the messages show ({ task, command, pid, host, started }), or null when it cannot be read. */
function holderOf(owner) {
  return owner && typeof owner === 'object' ? { ...owner, host: owner.hostname } : null;
}

/**
 * The live holder of the merge lock, or null (BATCH-LOCK-1, FR-105: the pulse's auto batch waits instead of running
 * merges that the lock would refuse). Read only: never takes, writes or removes a lock. Null for no lock, a stale holder
 * (staleReason) and a lock folder without a readable holder (acquire's short retry handles those).
 * The legacy merge.lock file is read first, as acquire does.
 * @param {string} folder the data folder
 * @param {{ now?: number, host?: string, alive?: Function, maxAgeMs?: number, onError?: Function }} [x]  for the tests;
 *   onError(e) hears a lock that is there and cannot be read, whatever its age: a file system error, a token being
 *   written or broken, a folder without a token (the answer is the same as without onError)
 * @returns {{ task: string|null, command: string, pid: number|null, started: string|null, host: string|null }|null}
 */
function heldBy(folder, { now: clock, host = os.hostname(), alive = defaultAlive(clock), maxAgeMs = MAX_AGE_MS, onError = null } = {}) {
  const pick = (h) => ({ task: h.task ?? null, command: h.command ?? 'merge', pid: h.pid ?? null, started: h.started ?? null, host: h.host ?? null });
  try {
    const legacy = readLock(legacyFile(folder));
    if (!legacy.missing && legacy.holder && !staleReason(legacy.holder, { now: clock, host, alive, maxAgeMs, mtimeMs: legacy.mtimeMs }))
      return pick(legacy.holder);
    const state = QL.readState(lockFile(folder));
    // A lock that is there and does not say who holds it: a token being written or broken, or no token at all.
    const unread = state && (!state.tokens.length || state.tokens.some((t) => !namedOwner(t.owner)));
    if (unread || (!legacy.missing && !legacy.holder))
      onError?.(new Error(unread ? seenText(state) : 'the merge.lock file cannot be read'));
    const holder = holderOf(QL.holderToken(state)?.owner);
    if (!holder || staleReason(holder, { now: clock, host, alive, maxAgeMs })) return null;
    return pick(holder);
  } catch (e) {
    onError?.(e);
    return null;
  }
}

/** Gives the lock back, but only when it is still the one this process took (lib/queueLock.js: its own nonce). */
function release(folder, lock) {
  if (!lock) return false;
  return QL.release(lockFile(folder), lock);
}

/**
 * The message when another merge holds the lock. `seen` (acquire's) says what the lock folder showed when no holder was
 * seen; a caller that does not pass it still gets a true text for the lock folder.
 */
function heldMessage({ file, holder, ravenseat = 'ravenseat', id, seen = null }) {
  if (!holder && (seen || path.basename(String(file ?? '')) === LOCK_NAME)) {
    const what = seen ?? 'no holder that could be read (an empty lock folder or a token that cannot be read)';
    return (
      `The merge lock is in the way, but no running merge was seen in it: ${what}, also after ` +
      `${NO_HOLDER_RETRY_MS / 1000} s of retrying. Nothing was done.\n` +
      `A merge may be starting or ending at this moment: run ${ravenseat} merge ${id} again. If it stays like this, ` +
      `no merge holds it: delete ${file}.`
    );
  }
  const who = holder
    ? `${holder.command ?? 'merge'} ${holder.task ?? '?'} (pid ${holder.pid ?? '?'} on ${holder.host ?? '?'}, started ${holder.started ?? '?'})`
    : 'another process (the lock file cannot be read)';
  return (
    `Another ${ravenseat} merge is running in this repo: ${who}. One merge at a time; nothing was done.\n` +
    `Wait for it to finish, then run ${ravenseat} merge ${id} again. A live merge is never taken over; if it hangs, ` +
    `or it ran on another machine that is gone, stop it and delete ${file}.`
  );
}

// ---- An unfinished git operation in the main checkout --------------------------------------------------------------

/** The markers git leaves while an operation waits for the user, with how to finish or undo each one. */
const IN_PROGRESS = [
  { kind: 'merge', marker: 'MERGE_HEAD', finish: 'resolve the files, git add them and git commit --no-edit', undo: 'git merge --abort' },
  { kind: 'rebase', marker: 'rebase-merge', finish: 'git rebase --continue', undo: 'git rebase --abort' },
  { kind: 'rebase', marker: 'rebase-apply', finish: 'git rebase --continue (or git am --continue)', undo: 'git rebase --abort (or git am --abort)' },
  { kind: 'cherry-pick', marker: 'CHERRY_PICK_HEAD', finish: 'git cherry-pick --continue', undo: 'git cherry-pick --abort' },
  { kind: 'revert', marker: 'REVERT_HEAD', finish: 'git revert --continue', undo: 'git revert --abort' },
];

/**
 * The git operations in progress. `gitPath(name)` gives the absolute path of a file in the git directory
 * (`git rev-parse --git-path <name>`, resolved against the checkout), or null.
 * @returns {{ kind: string, marker: string, path: string, finish: string, undo: string, sha: string|null }[]}
 */
function gitInProgress(gitPath) {
  const found = [];
  for (const x of IN_PROGRESS) {
    const p = gitPath(x.marker);
    if (!p || !fs.existsSync(p)) continue;
    let sha = null;
    try {
      if (fs.statSync(p).isFile()) sha = fs.readFileSync(p, 'utf8').trim().split(/\s+/)[0] || null;
    } catch {
      /* the marker went away: still reported */
    }
    found.push({ ...x, path: p, sha });
  }
  return found;
}

/**
 * The refusal text for an unfinished operation, with a recovery hint. `branchOf(sha)` names the queue branch whose tip
 * is that sha (null when none); `taskOf(branch)` the task id for a branch.
 */
function inProgressMessage(found, { root, id, ravenseat = 'ravenseat', branch = null, branchTip = null, branchOf = () => null, taskOf = () => null }) {
  const lines = [];
  for (const x of found) {
    if (x.kind === 'merge') {
      const own = x.sha && branchTip && x.sha === branchTip;
      const other = own ? branch : branchOf(x.sha);
      const otherTask = own ? id : other ? taskOf(other) : null;
      lines.push(
        `A merge is in progress in ${root} (MERGE_HEAD ${String(x.sha ?? '?').slice(0, 12)}${other ? `, the tip of ${other}` : ''}): ` +
          'an earlier merge stopped on a conflict or was interrupted. Merging on top of it would commit that merge ' +
          'instead (review 2026-11-02, M6).',
      );
      lines.push(
        `  Finish it: ${x.finish}${otherTask ? `; then ${ravenseat} merge ${otherTask} --resume runs the rest of its steps` : ''}.`,
      );
      lines.push(`  Or undo it: ${x.undo}.`);
    } else {
      lines.push(`A ${x.kind} is in progress in ${root} (${x.marker}). Finish it (${x.finish}) or undo it (${x.undo}).`);
    }
  }
  lines.push(`Then run ${ravenseat} merge ${id}${found.some((x) => x.kind === 'merge' && x.sha && x.sha === branchTip) ? ' --resume' : ' again'}. Nothing was done.`);
  return lines.join('\n');
}

// ---- The merge state file: which steps of one merge have run -------------------------------------------------------

/** The state file for one task (the id is made safe for a file name). */
function stateFile(folder, id) {
  return path.join(folder, `merge-state-${String(id).replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
}

function readState(folder, id) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(folder, id), 'utf8'));
    return s && typeof s === 'object' && s.task === id ? s : null;
  } catch {
    return null;
  }
}

/** Writes the state through a temp file and a rename, so a crash never leaves half a file. Fail open: never throws. */
function writeState(folder, state) {
  const file = stateFile(folder, state.task);
  try {
    fs.mkdirSync(folder, { recursive: true });
    // A unique tmp name, renameWithRetry, the tmp removed on a failure (GL-3).
    require('./store/fileBackend.js').writeText(file, `${JSON.stringify({ ...state, updated: new Date().toISOString() }, null, 2)}\n`, {
      mkdir: false,
    });
    return true;
  } catch {
    return false;
  }
}

function clearState(folder, id) {
  try {
    fs.rmSync(stateFile(folder, id), { force: true });
  } catch {
    /* fail open */
  }
}

/** The steps of `plan` that are still to run: never `merge` (resume continues after it) and never one that is done. */
function remainingSteps(plan, done = []) {
  const ran = new Set(done);
  return plan.filter((s) => s !== 'merge' && !ran.has(s));
}

/**
 * The steps before `step` in `order`, added to `done` (a step that the flow went past has succeeded: executeMerge
 * stops at the first error). `done` keeps its own order first. `step` null marks every step in `order`.
 */
function markBefore(order, done, step) {
  const out = [...done];
  for (const s of order) {
    if (s === step) break;
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

module.exports = {
  MAX_AGE_MS,
  lockFile,
  legacyFile,
  pidAlive,
  readLock,
  staleReason,
  acquire,
  release,
  heldBy,
  heldMessage,
  IN_PROGRESS,
  gitInProgress,
  inProgressMessage,
  stateFile,
  readState,
  writeState,
  clearState,
  remainingSteps,
  markBefore,
};
