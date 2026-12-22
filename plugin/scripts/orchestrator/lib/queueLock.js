// =============================================================
// lib/queueLock.js: the owner of the queue lock (<dataFolder>/.lockState), the takeover rule and the atomic takeover.
//
// WHY: the lock was a bare folder, and a folder older than 60 s was deleted by the next caller. A slow or paused holder
// lost the lock without knowing, kept going, published queue.json, and at the end removed the lock a new holder had
// taken. Atomic rename and queue.json.prev protect the file, not the right to write it.
//
// THE LOCK: a folder (mkdir is exclusive) holding a token file, owner-<generation>.json, with pid, a random nonce,
// hostname and start time. Every step below rests on two operations that are atomic on Windows and Linux alike:
// creating a file that must not exist (the `wx` flag) and rmdir, which only removes an empty folder.
//   * Holding = the file with my generation holds my nonce. A holder asks with isHeld before it publishes and before it
//     releases.
//   * Taking over generation g = creating owner-<g+1>.json with `wx`. Of any number of waiters on the same stale lock
//     exactly one creates that name. The lock folder never moves, so a live lock is never out of place, not even for a
//     moment, and a waiter that is wrong about what it saw touches nothing of anyone else's.
//     NOT by renaming the stale token or folder: on Windows two processes renaming the same file to different names can
//     BOTH succeed (seen in this file's race test, 8 rounds of 30), so a rename decides no winner there.
//   * After creating its token a process lists the folder. Everything else in it must be what it saw when it judged the
//     lock (same file, same bytes). Then it removes those and goes on. Anything new means its view was old (the lock was
//     released and taken again since): it takes its own token out, tries rmdir, and starts over. Write first, list after:
//     of two processes that meet like this at most one sees nothing new, and the other's token is never touched.
//   * Releasing = removing my own token, then rmdir. A holder that lost the lock between its check and its release still
//     cannot remove the new holder's lock: its token check fails, and even past that rmdir refuses a folder with a token.
// An empty folder is a holder between mkdir and its token, or what is left when a holder died there or when Windows refused
// the rmdir of a release (a waiter was reading the folder, seen in CI). Nobody holds it, so waiters leave it alone for
// EMPTY_AGE_MS and then take it. That is safe: taking it means creating owner-1.json with `wx`, so a holder that was paused
// between its mkdir and its token finds its name taken and starts over. A folder with something else in it, as from before
// tokens, falls under the age rule.
//
// THE RULE (assessLock, pure):
//   same host, pid dead       take over at once; also a token that started before the last boot (its pid is reused),
//                             lib/pidIdentity.js holderAlive (isAlive gets the token as its second argument)
//   same host, pid alive      never take over, whatever the age; after the wait the error names pid, age and ravenseat unlock
//   other host, no owner      the age rule (older than 60 s, by the folder's mtime)
//   empty folder              taken after EMPTY_AGE_MS (2 s), by the folder's mtime
//
// WHAT REMAINS (no lock file can settle these):
//   * Pid reuse within one boot: a dead holder's pid taken by another process reads as alive (on Linux the live pid's
//     own start time settles it; on Windows that is too dear to ask). That errs on the safe side: the lock is not taken
//     over, and the owner releases it with ravenseat unlock. Across a reboot the boot rule above settles it (LH-6).
//   * Same hostname but separate pid spaces (WSL next to Windows on one folder, containers with one hostname): a live
//     holder's pid reads as dead there and the lock is taken over. Do not share a data folder across those.
//   * Another host: its pid cannot be asked, so a slow holder there can lose the lock by age. See stopIfLockLost in
//     cli/context.mjs on what that means.
//
// ANOTHER FILE SYSTEM: lockOn(io) gives the same functions on an injected fs, clock, pid and sleep (the storage
// layer's memory backend, lib/store/memoryBackend.js). The rule above is the same there; only the io differs.
//
// Used by: cli/context.mjs (withLock, write, die), cli/unlock.mjs, lib/store/index.js. Tested in:
// lib/__tests__/queueLock.test.ts, lib/__tests__/storeContract.test.ts, lib/__tests__/queueLockCleanup.test.ts (a delete
// Windows refuses: see WINDOWS REFUSES A DELETE below).
// =============================================================

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PI = require('./pidIdentity.js');
const { RETRY_CODES } = require('./stateFile.js');

/** A lock whose holder cannot be asked (other host, no readable owner) is stale after this long. */
const STALE_AGE_MS = 60_000;
/** A lock folder with nothing in it is free after this long: well inside WAIT_MS, so nobody gives up on an unheld lock. */
const EMPTY_AGE_MS = 2_000;
/** How long a caller waits for the lock before it gives up with an error. */
const WAIT_MS = 15_000;
const POLL_MS = 100;

const TOKEN_RE = /^owner-([1-9][0-9]*)\.json$/;
const tokenName = (generation) => `owner-${generation}.json`;

/** A blocking sleep (the CLI is synchronous). */
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The file system and the sleep every function below uses. The real ones, except inside a lockOn(io) call, which swaps
// them for that call only (everything here is synchronous, so nothing else runs while they are swapped). That lets the
// storage layer's memory backend (lib/store/memoryBackend.js) run THIS rule, not a copy of it (LAGRING step 4).
let IO = { fs, sleep: sleepMs };

function using(io, fn) {
  const prev = IO;
  IO = { fs: io?.fs ?? fs, sleep: io?.sleep ?? sleepMs };
  try {
    return fn();
  } finally {
    IO = prev;
  }
}

/**
 * True when the pid runs on this machine, on Windows and Linux alike. `process.kill(pid, 0)` sends no signal. ESRCH =
 * dead; EPERM = alive (another user's process). Any other error also counts as alive: not taking over is the safe side.
 */
function pidAlive(pid) {
  return require('./pidIdentity.js').pidAlive(pid); // the one bare pid check (GL-2)
}

/**
 * The default isAlive: the token's pid and start (lib/pidIdentity.js holderAlive), so a token from before the last boot
 * is dead even when its pid now belongs to another process.
 */
function tokenAlive(pid, owner) {
  return PI.holderAlive({ pid, started: owner?.started });
}

/** Has the parsed token what the same-host rule needs? */
const usableOwner = (owner) =>
  !!owner && Number.isInteger(owner.pid) && owner.pid > 0 && typeof owner.hostname === 'string' && owner.hostname !== '';

/**
 * The takeover rule. `holderAlive` tells the error message which of the waits this is.
 * @param {{ owner: object|null, ageMs: number, hostname: string, isAlive: (pid: number, owner: object) => boolean }} x
 * @returns {{ action: 'wait'|'take_over', reason: string, holderAlive: boolean }}
 */
function assessLock({ owner, ageMs, hostname, isAlive, staleAgeMs = STALE_AGE_MS }) {
  if (usableOwner(owner) && owner.hostname === hostname) {
    if (isAlive(owner.pid, owner))
      return { action: 'wait', reason: `process ${owner.pid} on this host is alive`, holderAlive: true };
    return { action: 'take_over', reason: `process ${owner.pid} on this host is gone (or its pid is reused since a reboot)`, holderAlive: false };
  }
  // staleAgeMs: a lock held for long (the merge lock, the waiter) sets how old another host's holder may get.
  const who = usableOwner(owner) ? `the holder on ${owner.hostname}` : 'a lock without a readable owner';
  if (ageMs > staleAgeMs)
    return { action: 'take_over', reason: `${who} is older than ${Math.round(staleAgeMs / 1000)} s`, holderAlive: false };
  return { action: 'wait', reason: `${who} is not older than ${Math.round(staleAgeMs / 1000)} s`, holderAlive: false };
}

/**
 * The wait in ms, at most `max` (the merge lock has its own, cli/merge/lock.mjs). QUEUE_LOCK_WAIT_MS exists for the
 * tests and can only shorten it, so it never weakens anything.
 */
function waitMsFrom(value, max = WAIT_MS) {
  const n = Number(value);
  return value != null && value !== '' && Number.isFinite(n) && n >= 0 ? Math.min(n, max) : max;
}

/**
 * A new owner: the content of the token. withLock keeps it to ask whether it still holds the lock. `meta` adds fields
 * for the holder's message (the merge lock's task and command); it can never replace the lock's own fields.
 */
function newOwner({ generation = 1, pid = process.pid, hostname = os.hostname(), now = Date.now(), nonce = crypto.randomBytes(12).toString('hex'), meta = null } = {}) {
  return { ...(meta && typeof meta === 'object' ? meta : {}), generation, pid, nonce, hostname, started: new Date(now).toISOString() };
}

// A file Windows holds for a moment (a reader, a virus scanner, the indexer) answers EPERM, EBUSY or EACCES. Reads and
// deletes here retry as lib/stateFile.js renameWithRetry does: RETRY_TRIES tries in all, 25, 50, 100 ... ms apart,
// about 3.2 s (audit bolk 4: one EBUSY on the token read made release keep its own lock).
const RETRY_TRIES = 8;
const retryWait = (i) => 25 * 2 ** (i - 1);

// The read retries' share of acquire's wait: acquire sets it to the time it has left for each round, so a busy token
// never makes acquire({ waitMs: 0 }) sleep 3.2 s. Infinity outside acquire (release, isHeld, readState).
let readBudgetMs = Infinity;

/** The text of a token file, or null when it is gone (or still held after the retries, or the budget is spent). */
function readText(file) {
  for (let i = 1; ; i++) {
    try {
      return IO.fs.readFileSync(file, 'utf8');
    } catch (e) {
      const w = retryWait(i);
      if (i >= RETRY_TRIES || !RETRY_CODES.has(e?.code) || w > readBudgetMs) return null;
      readBudgetMs -= w;
      IO.sleep(w);
    }
  }
}

/** The JSON in a token's text, or null while it is being written or when it is broken. */
function parseOwner(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * What is in the lock folder now, or null when there is no lock. Listed before the stat, so an mtime is never older than
 * the list it is read with. Tokens are sorted by generation, highest first.
 * @returns {{ ageMs: number, tokens: { name: string, generation: number, text: string|null, owner: object|null }[], other: string[] }|null}
 */
function readState(lockDir, now = Date.now) {
  let names;
  let mtimeMs;
  try {
    names = IO.fs.readdirSync(lockDir);
    mtimeMs = IO.fs.statSync(lockDir).mtimeMs;
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
  const tokens = [];
  const other = [];
  for (const name of names) {
    const m = TOKEN_RE.exec(name);
    if (!m) {
      other.push(name);
      continue;
    }
    const text = readText(path.join(lockDir, name));
    tokens.push({ name, generation: Number(m[1]), text, owner: parseOwner(text) });
  }
  tokens.sort((x, y) => y.generation - x.generation);
  return { ageMs: now() - mtimeMs, tokens, other };
}

/** Does this owner still hold the lock? Anything but my own nonce in my own file is no (and then nothing gets written). */
function isHeld(lockDir, me) {
  return parseOwner(readText(path.join(lockDir, tokenName(me.generation))))?.nonce === me.nonce;
}

/** rmdir, with a few tries for the moment Windows holds the folder. Never removes a folder with something in it. */
function removeFolderIfEmpty(lockDir) {
  for (let i = 0; i < 8; i++) {
    try {
      IO.fs.rmdirSync(lockDir);
      return true;
    } catch (e) {
      if (e.code === 'ENOENT') return false;
      try {
        if (IO.fs.readdirSync(lockDir).length) return false;
      } catch {
        return false;
      }
      IO.sleep(25);
    }
  }
  return false;
}

// WINDOWS REFUSES A DELETE now and then (a reader, a virus scanner or the search indexer holds the file for a moment).
// Nothing after a won takeover may throw on that: the lock is mine by then, and a throw made acquire try again with a new
// nonce, see its own token with its own live pid, and wait the whole wait on itself (RACE-3). So:
//   * deletes get a few tries (removeWithRetry) and never throw;
//   * the old tokens a won takeover could not delete are kept (DEBRIS) and tried again at release;
//   * a back-out whose own token could not be deleted is kept (LEFTOVERS: pid and nonce of that attempt). The next try
//     deletes it first, and while it is still there, it is recognised as this process's own and never waited on.
// Both maps are per process and keyed by the random nonce, so the memory backend's several pids in one process stay apart.

/** Deletes a file (recursive: a folder), with RETRY_TRIES tries (about 3.2 s). True when it is gone. Never throws. */
function removeWithRetry(file, { recursive = false } = {}) {
  for (let i = 1; ; i++) {
    try {
      IO.fs.rmSync(file, { force: true, recursive });
      return true;
    } catch {
      if (i >= RETRY_TRIES) return false;
      IO.sleep(retryWait(i));
    }
  }
}

/** My tokens that a back-out could not delete: nonce -> { lockDir, name, pid, hostname }. */
const LEFTOVERS = new Map();
/** What a won takeover could not delete: my nonce -> [{ file, text }] (text undefined: not a token, no bytes to check). */
const DEBRIS = new Map();

/** Deletes a file only while it still holds `text` (the bytes that were judged). True when it is gone. */
function removeIfSame(file, text) {
  if (text === undefined) return removeWithRetry(file, { recursive: true });
  const now = readText(file);
  if (now == null) return true;
  return now === text && removeWithRetry(file);
}

/** Tries again to delete my leftover tokens in this lock folder (only while they still hold my nonce). */
function clearLeftovers(lockDir) {
  for (const [nonce, l] of LEFTOVERS) {
    if (l.lockDir !== lockDir) continue;
    const file = path.join(lockDir, l.name);
    const text = readText(file);
    if (text == null || parseOwner(text)?.nonce !== nonce || removeWithRetry(file)) LEFTOVERS.delete(nonce);
  }
}

/** Is this token one of my own leftovers (the pid, host and nonce of an earlier attempt of this process)? */
function isOwnLeftover(lockDir, t, pid, hostname) {
  const o = t.owner;
  const l = o && typeof o === 'object' ? LEFTOVERS.get(o.nonce) : null;
  return !!l && l.lockDir === lockDir && l.name === t.name && o.pid === pid && l.pid === pid && o.hostname === hostname;
}

/**
 * Creates my token (only one process can create a name) and checks the folder against what I saw. On a yes, the tokens I
 * saw are removed (best effort: what Windows refuses is tried again at release) and the lock is mine. On a no, my token
 * is taken out again and nothing else is touched. Never throws after my token is written.
 * @param {{ tokens: { name: string, text: string|null }[], other: string[] }} seen what the decision was based on
 * @returns {boolean}
 */
function placeToken(lockDir, me, seen) {
  const mine = tokenName(me.generation);
  try {
    IO.fs.writeFileSync(path.join(lockDir, mine), `${JSON.stringify(me)}\n`, { flag: 'wx' });
  } catch {
    // Another process has that name, or the folder went away. After a mkdir of my own that failed for another reason,
    // this leaves no empty folder for the others to wait on.
    removeFolderIfEmpty(lockDir);
    return false;
  }
  const saw = new Map(seen.tokens.map((t) => [t.name, t.text]));
  let unchanged = false;
  try {
    unchanged = IO.fs
      .readdirSync(lockDir)
      .filter((n) => TOKEN_RE.test(n) && n !== mine)
      .every((n) => saw.has(n) && saw.get(n) === readText(path.join(lockDir, n)));
  } catch {
    /* the folder went away, and my token with it */
  }
  if (!unchanged) {
    if (!removeWithRetry(path.join(lockDir, mine))) LEFTOVERS.set(me.nonce, { lockDir, name: mine, pid: me.pid, hostname: me.hostname });
    removeFolderIfEmpty(lockDir);
    return false;
  }
  const debris = [];
  for (const t of seen.tokens) {
    const file = path.join(lockDir, t.name);
    if (removeWithRetry(file)) LEFTOVERS.delete(t.owner?.nonce);
    else debris.push({ file, text: t.text });
  }
  for (const name of seen.other) {
    const file = path.join(lockDir, name);
    if (!removeWithRetry(file, { recursive: true })) debris.push({ file, text: undefined });
  }
  if (debris.length) DEBRIS.set(me.nonce, debris);
  return true;
}

const NOTHING_SEEN = { tokens: [], other: [] };

/**
 * One attempt to get the lock.
 * @returns {{ ok: true, me: object, tookOver: string|null, previous: object|null } | { ok: false, verdict: object|null, state: object|null }}
 *   previous: the holder that was taken over (its parsed token), for the caller's report.
 */
function tryOnce(lockDir, { hostname, isAlive, now, pid, meta = null, staleAgeMs = STALE_AGE_MS }) {
  const lost = { ok: false, verdict: null, state: null };
  if (LEFTOVERS.size) clearLeftovers(lockDir);
  let made = false;
  try {
    IO.fs.mkdirSync(lockDir);
    made = true;
  } catch {
    /* it exists, or (Windows) is being deleted: read below */
  }
  if (made) {
    const me = newOwner({ pid, hostname, now: now(), meta });
    if (placeToken(lockDir, me, NOTHING_SEEN)) return { ok: true, me, tookOver: null, previous: null };
    return lost;
  }
  const state = readState(lockDir, now);
  if (!state) return lost;
  const judge = (owner) => assessLock({ owner, ageMs: state.ageMs, hostname, isAlive, staleAgeMs });
  // My own leftover tokens (a back-out Windows would not let me delete) are never a holder to wait on. They stay in
  // `state`, so the check after my token is written sees them unchanged, and the cleanup deletes them.
  const theirs = state.tokens.filter((t) => !isOwnLeftover(lockDir, t, pid, hostname));
  const onlyMine = theirs.length < state.tokens.length && !theirs.length && !state.other.length;
  // Any token that says wait decides: a live holder is never taken over, also not next to a leftover older token.
  const verdicts = theirs.map((t) => judge(t.owner));
  if (!verdicts.length)
    verdicts.push(
      onlyMine
        ? { action: 'take_over', reason: 'only tokens this process left behind are in the lock folder', holderAlive: false }
        : !state.other.length && state.ageMs > EMPTY_AGE_MS
          ? { action: 'take_over', reason: `an empty lock folder is older than ${EMPTY_AGE_MS / 1000} s`, holderAlive: false }
          : judge(null),
    );
  const waiting = verdicts.find((v) => v.action === 'wait');
  if (waiting) return { ok: false, verdict: waiting, state: { ...state, tokens: theirs } };
  // The generation goes above every token in the folder, my leftovers included (their names are taken).
  const me = newOwner({ generation: (state.tokens[0]?.generation ?? 0) + 1, pid, hostname, now: now(), meta });
  if (!placeToken(lockDir, me, state)) return lost;
  return { ok: true, me, tookOver: onlyMine ? null : verdicts[0].reason, previous: theirs[0]?.owner ?? null };
}

/**
 * Gets the lock, waiting up to waitMs.
 * @param {string} lockDir
 * @param {{ waitMs?: number, hostname?: string, isAlive?: Function, pid?: number, now?: () => number, meta?: object,
 *   staleAgeMs?: number }} [o]  waitMs 0 = one try. meta: extra token fields (newOwner). staleAgeMs: see assessLock.
 * @returns {{ ok: true, me: object, tookOver: string|null, previous: object|null } | { ok: false, waitedMs: number, verdict: object|null, state: object|null }}
 */
function acquire(lockDir, { waitMs = WAIT_MS, hostname = os.hostname(), isAlive = tokenAlive, pid = process.pid, now = Date.now, meta = null, staleAgeMs = STALE_AGE_MS } = {}) {
  const started = now();
  let last = { verdict: null, state: null };
  for (;;) {
    let r;
    const outer = readBudgetMs;
    readBudgetMs = Math.min(outer, Math.max(0, waitMs - (now() - started)));
    try {
      r = tryOnce(lockDir, { hostname, isAlive, now, pid, meta, staleAgeMs });
    } catch {
      // A file system error in this round: try until the deadline, which then ends in the error, as an unusable data
      // folder always did.
      r = { ok: false, verdict: null, state: null };
    } finally {
      readBudgetMs = outer;
    }
    if (r.ok) return r;
    // A round that lost a race says nothing about the holder: keep the last real answer for the message.
    if (r.state) last = r;
    // >=, not >: with waitMs 0 and a clock that does not move (a test's, or a coarse timer) this is still one try.
    if (now() - started >= waitMs) {
      // Giving up: a leftover of mine from the last round would hold the others up until this process ends.
      if (LEFTOVERS.size) clearLeftovers(lockDir);
      return { ok: false, waitedMs: now() - started, verdict: last.verdict, state: last.state };
    }
    IO.sleep(Math.min(POLL_MS, Math.max(1, waitMs)));
  }
}

/** Gives the lock back. False, with nothing touched, when it is not mine any more. */
function release(lockDir, me) {
  const debris = DEBRIS.get(me?.nonce);
  DEBRIS.delete(me?.nonce);
  try {
    if (!isHeld(lockDir, me)) return false;
  } catch {
    return false;
  }
  // Could not be removed: a leftover, as a back-out's (RACE-3b), so a later acquire of this folder in this process
  // knows it as its own and never waits on its own live pid; the next round (or the give-up) tries the delete again.
  const name = tokenName(me.generation);
  if (!removeWithRetry(path.join(lockDir, name))) {
    LEFTOVERS.set(me.nonce, { lockDir, name, pid: me.pid, hostname: me.hostname });
    return false;
  }
  // What my takeover could not delete, while it is still the same bytes it was judged by.
  for (const d of debris ?? []) removeIfSame(d.file, d.text);
  removeFolderIfEmpty(lockDir);
  return true;
}

/**
 * The owner's release (ravenseat unlock --force): takes out exactly what `state` shows, checked against the bytes, so a holder
 * that arrived after that is left alone. Returns how many tokens it took and whether the folder is gone.
 */
function forceRelease(lockDir, state) {
  let taken = 0;
  for (const t of state.tokens) {
    const file = path.join(lockDir, t.name);
    if (readText(file) !== t.text) continue;
    if (removeWithRetry(file)) taken++;
  }
  for (const name of state.other) removeWithRetry(path.join(lockDir, name), { recursive: true });
  return { taken, removed: removeFolderIfEmpty(lockDir) };
}

/** "pid 12 on box, started 2026-..." for one token; `no readable owner` otherwise. */
function holderText(token) {
  const o = token?.owner;
  return usableOwner(o) ? `pid ${o.pid} on ${o.hostname}, started ${o.started ?? '?'}` : 'no readable owner';
}

/**
 * The holder of a lock: the first token (newest generation first) with a usable owner, or null. Never simply the first token: a
 * newer token can be unreadable (half written, or gone between the listing and the read) and would hide the live
 * holder below it (GATE-5, RACE-3b).
 * @param {{ tokens?: { owner: object|null }[] }|null|undefined} state  readState's result, or acquire's `state`
 */
function holderToken(state) {
  return (state?.tokens ?? []).find((t) => usableOwner(t?.owner)) ?? null;
}

/** The error when the wait ran out. `folder` is the data folder and `ravenseat` the command to show. */
function heldMessage({ folder, ravenseat = 'ravenseat', verdict, state, waitedMs = WAIT_MS }) {
  const tried = `tried for ${Math.round(waitedMs / 1000)} s`;
  const how = `Look with ${ravenseat} unlock; release it with ${ravenseat} unlock --force --by owner.`;
  if (!state) return `Could not get the lock on ${folder} (${tried}). Try again.`;
  const ageS = Math.round(state.ageMs / 1000);
  const token = holderToken(state);
  if (verdict?.holderAlive)
    return (
      `Could not get the lock on ${folder} (${tried}): ${holderText(token)} holds it, for ${ageS} s now, and is still ` +
      `running. A live holder is never taken over, whatever the age. Let it finish; if it hangs: ${how}`
    );
  return `Could not get the lock on ${folder} (${tried}): ${holderText(token)}, ${ageS} s old. Try again. ${how}`;
}

/**
 * The lock on another io: { fs, sleep, now, pid, pidAlive, hostname } (each optional; the real one when left out).
 * The same rule and code as the functions above; used by the storage layer (lib/store/index.js { io }) and its memory
 * backend's tests.
 */
function lockOn(io = {}) {
  const base = () => ({
    hostname: io.hostname ?? os.hostname(),
    // An injected clock makes the boot rule meaningless (it compares with the real boot): the pid alone then.
    isAlive: io.pidAlive ?? (io.now ? pidAlive : tokenAlive),
    pid: io.pid ?? process.pid,
    now: io.now ?? Date.now,
  });
  return {
    acquire: (lockDir, o = {}) => using(io, () => acquire(lockDir, { ...base(), ...o })),
    release: (lockDir, me) => using(io, () => release(lockDir, me)),
    isHeld: (lockDir, me) => using(io, () => isHeld(lockDir, me)),
    readState: (lockDir) => using(io, () => readState(lockDir, base().now)),
    forceRelease: (lockDir, state) => using(io, () => forceRelease(lockDir, state)),
  };
}

module.exports = {
  lockOn,
  STALE_AGE_MS,
  EMPTY_AGE_MS,
  WAIT_MS,
  pidAlive,
  tokenAlive,
  assessLock,
  waitMsFrom,
  newOwner,
  tokenName,
  readState,
  isHeld,
  placeToken,
  acquire,
  release,
  forceRelease,
  holderText,
  holderToken,
  heldMessage,
};
