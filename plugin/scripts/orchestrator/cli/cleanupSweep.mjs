// =============================================================
// cli/cleanupSweep.mjs: CLEANUP-1, the one registry of cleanup rules for what the queue and its agents leave behind,
// and the one sweep that runs them.
//
// WHY (owner 12.12): worktrees stayed behind although they should go, and each data kind had its own sweep, or none
// (1,143 runs/key-*.run pointers on 13.12 that nothing ever removed). One registry says, per kind, where it lies, what
// is kept, the safety check and who removes it; one sweep runs every rule, throttled, with a dry-run report.
//
// RULES (one per kind; `action` remove = this sweep removes it, report = it only counts, and `owner` says who removes it):
//   worktrees       <mainTree>/.claude/worktrees/* (track and agent worktrees, registered or left as bare folders)
//   branches        merged <branchPrefix>* and worktree-agent-* branches with no worktree (report: ravenseat tidy)
//   runs            <dataFolder>/runs/<command>-<id>.* (report count; lib/waitMode.js sweep removes them, called here)
//   run-keys        <dataFolder>/runs/key-<key>.run pointers (nothing removed them before CLEANUP-1)
//   gate-logs       <dataFolder>/gate-logs/<run>-<n>.log (DEVTEST-LOG-1's keep rule: the last 20 runs, none over 3 days)
//   run-leftovers   <dataFolder>/runs/* the two rules above do not own, finished and older than 24 h (LOG-PRUNE-1)
//   changelog-archive <dataFolder>/changelog-archive-<YYYY-MM>.jsonl over 90 days or a 20 MB cap, never the newest
//   tmp             *.tmp files of interrupted atomic writes in <dataFolder> and its direct subfolders; never the
//                   .journal folder or a file an open store journal names (B7-TIDY-SWEEP-SAFE: its recovery needs it)
//   clean-gate      <dataFolder>/clean-gate copies and prove-*.patch files of runs that are gone, older than 1 h
//   processes      <dataFolder>/processes rows (report: lib/processGuard.js, run by every pulse-check)
//   review-folders  rev-<id> review packages of ended tasks in the session scratchpad (report: outside the project)
//   scratch         <scratchpad>/<id> track folders and prompt-<id>.md of ended tasks (report: outside the project)
//
// THE WORKTREE RULE is cleanup-worktree.mjs's (assess, cleanupRegistered, cleanupUnregistered): removed only when merged
// into the base branch (or its task is done or cancelled: --abandon, the branch keeps the commits), clean, unlocked,
// not the current directory, at least minAgeHours (3) old, and never while its task is active (running, review,
// picked, external), by branch name or a detached HEAD at the task branch's tip. Claude Code's own agent lock no longer
// keeps one (lib/tidy.js canUnlockAgentLock: never an active task's agent, never a transcript changed within 3 h; a
// manual lock always stays): it is lifted right before the removal and put back if that fails. The shared links (node_modules) are
// unlinked BEFORE `git worktree remove` (never --force), and the main tree's fingerprint must stay the same. No worktree
// is touched when the queue cannot be read or lives outside the repo (QUEUE_FOLDER elsewhere): its tasks say nothing then.
//
// sweep(ctx, { execute, force }): a dry run (execute false, the default) reads only: no marker, no log, nothing removed.
// With execute: at most every SWEEP_EVERY_MS (15 min, the marker <dataFolder>/cleanup-sweep.json; force skips it, the
// hand-run CLI), one sweep at a time (lock <dataFolder>/cleanup-sweep.lockState, busy = skip), and one row per removal
// in <dataFolder>/cleanup-log.jsonl ({ at, kind, path, reason, unlinked }). A rule that throws is an error on its kind
// only; the worktree rule stops at a fingerprint alarm.
//
// Used by: cli/pulseCheck.mjs (pulseSweep, execute, throttled), cli/doctor.mjs (doctorRow, a dry run), and
// cleanup-worktree.mjs --sweep [--dry | --execute] (by hand). Under the test runner (VITEST set) pulseSweep and
// doctorRow do nothing unless QUEUE_CLEANUP_SWEEP=on, so a test's pulse never sweeps the real repo; QUEUE_CLEANUP_SWEEP=off
// turns the pulse sweep off anywhere.
// Test: tests/orchestrator/__tests__/cleanupSweep.test.mjs
// =============================================================

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import * as CW from '../cleanup-worktree.mjs';

const require = createRequire(import.meta.url);
const WM = require('../lib/waitMode.js');
const QL = require('../lib/queueLock.js');
const { writeText } = require('../lib/store/fileBackend.js');

/** The sweep runs at most this often from the pulse (the owner's 15 minutes). */
export const SWEEP_EVERY_MS = 15 * 60 * 1000;
export const MARKER = 'cleanup-sweep.json';
export const LOCK = 'cleanup-sweep.lockState';
export const LOG = 'cleanup-log.jsonl';
/** The log keeps its last rows when it grows past this size. */
const LOG_MAX_BYTES = 1024 * 1024;
const LOG_KEEP_ROWS = 2000;

/** The statuses in which a task owns its worktree (lib/logic/base.js, one list for the queue) and the ended ones. */
const { ACTIVE } = require('../lib/logic/base.js');
const ENDED = new Set(['done', 'cancelled']);
/** Keep rules (gate-logs: lib/gateLogKeep.js, shared with gates.mjs). */
const GK = require('../lib/gateLogKeep.js');
/** changelog-archive month pruning (LOG-PRUNE-1). */
const CA = require('../lib/changelogArchive.js');
const PI = require('../lib/pidIdentity.js');
/** Leftovers in runs/ outside the runs and run-keys rules go after this (LOG-PRUNE-1, owner 17.12). */
const RUN_LEFTOVER_KEEP_MS = 24 * 60 * 60 * 1000;
const TMP_KEEP_MS = 60 * 60 * 1000;
const RUN_NAME = /^([a-z]+-[a-z0-9]+)\.json$/;
const KEY_NAME = /^key-(.+)\.run$/;
/** The most run-key pointers one sweep removes (each under its own lock). */
const RUN_KEYS_PER_SWEEP = 100;
/** The most worktrees one sweep removes (a git worktree remove takes seconds on Windows; the pulse waits for it). */
const WORKTREES_PER_SWEEP = 5;
/** The longest one git call of the sweep may take (the pulse waits for it). */
const GIT_TIMEOUT_MS = 60_000;
/** The store's transaction journal folder (lib/store/families.js 'journal'): its files are never this sweep's. */
const JOURNAL_DIR = '.journal';
/** Clean-gate copies and prove patches (lib/gateClean.js, lib/guardProve.js) go once their run is gone this long. */
const CLEAN_GATE_KEEP_MS = 60 * 60 * 1000;
const PROVE_PATCH = /^prove-(\d+)-(\d+)\.patch$/;

function emptyResult() {
  return { found: 0, remove: [], removed: [], kept: {}, error: null, note: null, stranded: [] };
}
function keep(out, reason, n = 1) {
  const g = String(reason).replace(/\(\d+\)/, '(n)');
  out.kept[g] = (out.kept[g] ?? 0) + n;
}
/**
 * A worktree that stays although its links were already unlinked (git worktree remove refused): kept, and also listed
 * in `stranded`, so the pulse prints a CLEANUP line (it has no node_modules now; CLEANUP-1 review).
 */
export function keptAfterUnlink(out, where, r) {
  const reason = reasonOf(r?.message ?? '');
  keep(out, reason);
  if (Array.isArray(r?.unlinked) && r.unlinked.length) out.stranded.push({ path: where, reason, unlinked: r.unlinked });
}
function list(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}
function lstat(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}
const lower = (p) => path.resolve(p).toLowerCase();
const reasonOf = (message) => String(message).slice(String(message).indexOf(': ') + 2);

/**
 * The task per branch name, from ctx.tasks: its stored branch, else <prefix><id>, as lib/mergeGuard.js and
 * lib/queueBoard.js read it (CLEANUP-1 review). Both names point at the task, so a stored branch still protects it.
 * cicd-RV45 (review of BATCH-S20, security L1): when two tasks claim one name (an ended task's stored branch equal to
 * an active task's branch), the active task keeps it, whatever the queue order, so its worktree is never swept.
 */
export function taskByBranch(ctx) {
  const out = new Map();
  const put = (name, o) => {
    const had = out.get(name);
    if (had && ACTIVE.has(had.status) && !ACTIVE.has(o.status)) return;
    out.set(name, o);
  };
  for (const o of ctx.tasks ?? []) {
    if (!o?.id) continue;
    put(`${ctx.prefix}${o.id}`, o);
    if (typeof o.branch === 'string' && o.branch) put(o.branch, o);
  }
  return out;
}

function gitOut(args, cwd) {
  const r = require('node:child_process').spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 << 20,
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  return r.status === 0 ? String(r.stdout ?? '').trim() : null;
}

// ---- The rules ---------------------------------------------------------------------------------------------------

function worktreeRule(ctx, { execute, force = false }) {
  const out = emptyResult();
  if (!Array.isArray(ctx.tasks)) {
    out.note = 'the queue could not be read, so no worktree is touched (a running task could not be told apart)';
    return out;
  }
  if (ctx.queueInMain === false) {
    // QUEUE_FOLDER points outside this repo (a test or another project's queue): its tasks say nothing about these worktrees.
    out.note = 'the queue lives outside this repo, so no worktree is touched (its tasks say nothing about them)';
    return out;
  }
  const root = path.join(ctx.main, '.claude', 'worktrees');
  let wts;
  try {
    wts = CW.worktreeList(ctx.main);
  } catch (e) {
    out.error = String(e?.message ?? e).split('\n')[0];
    return out;
  }
  const byBranch = taskByBranch(ctx);
  // A detached worktree at the tip of an active task's branch is that task's (an agent switched off the branch).
  const activeTips = new Map();
  for (const [branch, o] of byBranch) {
    if (!ACTIVE.has(o.status)) continue;
    const tip = gitOut(['rev-parse', '-q', '--verify', `refs/heads/${branch}`], ctx.main);
    if (tip) activeTips.set(tip, o);
  }
  const minAgeHours = ctx.minAgeHours ?? 3;
  // B7-TIDY-SWEEP-SAFE (audit bolk 7, 2.5): Claude Code locks every subagent worktree and never unlocks it, so without
  // this the sweep kept each agent-* worktree for good. The checks are the ones afterMerge.mjs and tidy --auto-sweep use
  // (lib/tidy.js canUnlockAgentLock): only Claude Code's own agent lock, never an active task's agent or worktree, never
  // a transcript changed within 3 h; a manual lock always stays. The transcripts are read once per sweep.
  let times = null;
  const unlockOf = (w) => {
    if (!w.locked) return null;
    if (!times) {
      let dir = ctx.transcriptsDir;
      if (dir === undefined) {
        try {
          dir = require('../lib/clients/claude/transcript.js').transcriptsDir(ctx.main);
        } catch {
          dir = null; // error-ignored: no transcripts folder known, so the other rules decide
        }
      }
      times = require('../lib/tidy.js').agentTranscriptTimes(dir);
    }
    return CW.agentUnlockFor(w, { main: ctx.main, tasks: ctx.tasks, times, now: ctx.now ?? Date.now() });
  };
  for (const w of wts) {
    if (!CW.isUnder(w.path, root)) continue; // the main tree and anything outside .claude/worktrees/ is never touched
    out.found += 1;
    const task = (w.branch && byBranch.get(w.branch)) || (w.detached && w.head ? activeTips.get(w.head) : null) || null;
    if (task && ACTIVE.has(task.status)) {
      keep(out, `its task is active (${task.status})`);
      continue;
    }
    const opts = { against: ctx.base, minAgeHours, main: ctx.main, abandon: !!task && ENDED.has(task.status), unlockAgentLocked: true, unlock: unlockOf(w) };
    if (execute && !force && out.removed.length >= WORKTREES_PER_SWEEP) {
      keep(out, `left for the next sweep (at most ${WORKTREES_PER_SWEEP} a sweep)`);
      continue;
    }
    if (!execute) {
      const v = CW.assess(w, opts);
      if (v.cleanup) out.remove.push({ path: w.path, reason: v.reason });
      else keep(out, v.reason);
      continue;
    }
    const r = CW.cleanupRegistered(w, opts);
    if (r.status === 'removed') out.removed.push({ path: w.path, reason: r.reason ?? reasonOf(r.message), unlinked: r.unlinked ?? [] });
    else if (r.status === 'error') {
      out.error = r.message;
      return out;
    } else keptAfterUnlink(out, w.path, r);
  }
  // Folders git does not list (leftovers after an earlier cleanup).
  const known = new Set(wts.map((w) => lower(w.path)));
  for (const name of list(root)) {
    const p = path.join(root, name);
    if (known.has(lower(p))) continue;
    const st = lstat(p);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    out.found += 1;
    if (execute && !force && out.removed.length >= WORKTREES_PER_SWEEP) {
      keep(out, `left for the next sweep (at most ${WORKTREES_PER_SWEEP} a sweep)`);
      continue;
    }
    const r = CW.cleanupUnregistered(p, { minAgeHours, main: ctx.main, execute });
    if (r.status === 'would remove') out.remove.push({ path: p, reason: reasonOf(r.message) });
    else if (r.status === 'removed') out.removed.push({ path: p, reason: 'leftovers after an earlier cleanup', unlinked: r.unlinked ?? [] });
    else if (r.status === 'error') {
      out.error = r.message;
      return out;
    } else keptAfterUnlink(out, p, r);
  }
  return out;
}

function branchRule(ctx) {
  const out = emptyResult();
  const raw = gitOut(
    ['for-each-ref', '--merged', ctx.base, '--format=%(refname:short)|%(worktreepath)', `refs/heads/${ctx.prefix}`, 'refs/heads/worktree-agent-*'],
    ctx.main,
  );
  if (raw == null) {
    out.error = 'git for-each-ref failed';
    return out;
  }
  for (const [b, wt] of raw.split(/\r?\n/).filter(Boolean).map((l) => l.split('|'))) {
    if (!b) continue;
    out.found += 1;
    keep(out, wt ? 'checked out in a worktree (the worktrees rule goes first)' : 'merged, no worktree: ravenseat tidy --execute deletes it');
  }
  return out;
}

function runsRule(ctx, { execute, now }) {
  const out = emptyResult();
  const dir = WM.runsFolder(ctx.folder);
  for (const n of list(dir)) {
    const m = RUN_NAME.exec(n);
    if (!m) continue;
    out.found += 1;
    const st = lstat(path.join(dir, n));
    if (!st || now - st.mtimeMs < WM.KEEP_MS) {
      keep(out, 'younger than 12 h');
      continue;
    }
    const s = WM.runState(dir, m[1], { now });
    if (s.running) keep(out, 'still running');
    else out.remove.push({ path: path.join(dir, n), reason: 'finished or lost, older than 12 h' });
  }
  if (!execute || !out.remove.length) return out;
  // waitMode's own sweep removes them (with its .out/.pid/.done files); it is throttled on its own marker.
  WM.sweep(dir, { now });
  for (const r of out.remove) {
    if (fs.existsSync(r.path)) keep(out, 'left for lib/waitMode.js sweep (its own 15-minute marker)');
    else out.removed.push(r);
  }
  out.remove = [];
  return out;
}

/** A pointer that still names this id, is older than the keep time, and whose run is not running. */
function staleKey(dir, file, now) {
  const st = lstat(file);
  if (!st || !st.isFile()) return { keep: 'not a file' };
  if (now - st.mtimeMs < WM.KEEP_MS) return { keep: 'younger than 12 h' };
  let id = '';
  try {
    id = fs.readFileSync(file, 'utf8').trim();
  } catch {
    return { keep: 'unreadable' };
  }
  if (id && WM.runState(dir, id, { now }).running) return { keep: 'its run is running' };
  return { id };
}

function runKeyRule(ctx, { execute, now, force = false }) {
  const out = emptyResult();
  const dir = WM.runsFolder(ctx.folder);
  for (const n of list(dir)) {
    const m = KEY_NAME.exec(n);
    if (!m) continue;
    out.found += 1;
    const file = path.join(dir, n);
    const s = staleKey(dir, file, now);
    if (s.keep) {
      keep(out, s.keep);
      continue;
    }
    const reason = 'its run is over and the pointer is older than 12 h';
    if (!execute) {
      out.remove.push({ path: file, reason });
      continue;
    }
    // Each removal takes and gives back a lock: a backlog (1,080 on 13.12) is spread over sweeps, so a pulse stays short.
    if (!force && out.removed.length >= RUN_KEYS_PER_SWEEP) {
      keep(out, `left for the next sweep (at most ${RUN_KEYS_PER_SWEEP} a sweep)`);
      continue;
    }
    // Under the key's own lock (waitMode.startOrAttach reads and writes the pointer under it), checked again there.
    const lockDir = path.join(dir, `key-${m[1]}.lockState`);
    const got = QL.acquire(lockDir, { waitMs: 0 });
    if (!got.ok) {
      keep(out, 'its key lock is busy');
      continue;
    }
    try {
      const again = staleKey(dir, file, now);
      if (again.keep || again.id !== s.id) keep(out, again.keep ?? 'changed while it was checked');
      else {
        fs.rmSync(file, { force: true });
        out.removed.push({ path: file, reason });
      }
    } finally {
      QL.release(lockDir, got.me);
    }
  }
  return out;
}

function gateLogRule(ctx, { execute, now }) {
  const out = emptyResult();
  const dir = path.join(ctx.folder, 'gate-logs');
  // lib/gateLogKeep.js, the rule gates.mjs prunes with; no reserve here, so the newest runs (also one still writing) stay.
  const files = GK.listGateLogs(dir);
  out.found = files.length;
  for (const { file: f, keep: kept, reason } of GK.verdicts(files, { now })) {
    if (kept) {
      keep(out, reason);
      continue;
    }
    if (!execute) out.remove.push({ path: f.full, reason });
    else {
      fs.rmSync(f.full, { force: true });
      out.removed.push({ path: f.full, reason });
    }
  }
  return out;
}

/**
 * The newest mtime of a file, or of a folder and everything in it (links are not followed). NaN when it is gone.
 * Not lib/trackActivity.js newestMtime: that one follows links (statSync), skips SKIP_DIRS and stops at maxEntries with
 * the newest seen so far, so a large or linked run folder could look older than it is; a delete decision needs all.
 */
function newestMtime(p, depth = 0) {
  const st = lstat(p);
  if (!st) return NaN;
  let t = st.mtimeMs;
  if (st.isDirectory() && depth < 8) for (const n of list(p)) t = Math.max(t, newestMtime(path.join(p, n), depth + 1) || 0);
  return t;
}

/**
 * LOG-PRUNE-1: why a leftover in runs/ stays although it is old (an active run), or null. A run is active while a
 * <stem>.lockState lock exists, while its <stem>.pid names a live process (started by the pid file's time), or, for a
 * folder, while it holds a .lockState.
 */
function leftoverActive(dir, stem, full, st, alive) {
  if (fs.existsSync(path.join(dir, `${stem}.lockState`))) return 'its run holds a lock';
  const pidFile = path.join(dir, `${stem}.pid`);
  const pst = lstat(pidFile);
  if (pst?.isFile()) {
    // An unreadable pid file, or one without a positive whole number (0, NaN, text), names no process: not live.
    let pid = 0;
    try {
      pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    } catch {
      pid = 0;
    }
    if (Number.isInteger(pid) && pid > 0 && alive({ pid, started: pst.mtimeMs })) return 'its run is still running';
  }
  if (st.isDirectory() && list(full).some((n) => n.endsWith('.lockState'))) return 'its run holds a lock';
  return null;
}

/**
 * LOG-PRUNE-1 (owner 17.12): what lies in runs/ beside the runs and run-keys rules' files (loose logs such as
 * auto-batch-<ms>.log, a run's .out/.err/.pid/.done whose meta file is gone, finished run folders) goes once it, and
 * every file of its stem, is older than RUN_LEFTOVER_KEEP_MS. Never a run with its meta file (the runs rule), a key
 * pointer, a lock, a dot file (waitMode's .swept marker), a link, or an active run (leftoverActive).
 */
function runLeftoverRule(ctx, { execute, now }) {
  const out = emptyResult();
  const dir = WM.runsFolder(ctx.folder);
  const alive = typeof ctx.pidAlive === 'function' ? ctx.pidAlive : PI.holderAlive;
  const names = list(dir);
  const metas = new Set(names.map((n) => RUN_NAME.exec(n)?.[1]).filter(Boolean));
  const stemOf = (n) => n.split('.')[0];
  const newest = new Map();
  for (const n of names) {
    const t = newestMtime(path.join(dir, n));
    if (Number.isFinite(t)) newest.set(stemOf(n), Math.max(newest.get(stemOf(n)) ?? 0, t));
  }
  for (const n of names) {
    if (n.startsWith('.') || RUN_NAME.test(n) || KEY_NAME.test(n) || n.endsWith('.lockState')) continue;
    const stem = stemOf(n);
    if (metas.has(stem)) continue; // the runs rule's (waitMode removes a run's files with its meta)
    const full = path.join(dir, n);
    const st = lstat(full);
    if (!st) continue;
    out.found += 1;
    if (st.isSymbolicLink()) {
      keep(out, 'a link');
      continue;
    }
    if (!(now - (newest.get(stem) ?? now) > RUN_LEFTOVER_KEEP_MS)) {
      keep(out, 'younger than 24 h');
      continue;
    }
    const active = leftoverActive(dir, stem, full, st, alive);
    if (active) {
      keep(out, active);
      continue;
    }
    const reason = st.isDirectory() ? 'a finished run folder older than 24 h' : 'a finished run file older than 24 h';
    if (!execute) out.remove.push({ path: full, reason });
    else {
      fs.rmSync(full, { recursive: true, force: true });
      out.removed.push({ path: full, reason });
    }
  }
  return out;
}

/** LOG-PRUNE-1: changelog-archive month files by age and size (lib/changelogArchive.js pruneVerdicts). */
function changelogArchiveRule(ctx, { execute, now }) {
  const out = emptyResult();
  const { months, currentSize } = CA.archiveMonths(ctx.folder);
  out.found = months.length;
  for (const v of CA.pruneVerdicts(months, { now, currentSize })) {
    if (v.keep) {
      keep(out, v.reason);
      continue;
    }
    if (!execute) out.remove.push({ path: v.file, reason: v.reason });
    else {
      fs.rmSync(v.file, { force: true });
      out.removed.push({ path: v.file, reason: v.reason });
    }
  }
  return out;
}

/**
 * B7-TIDY-SWEEP-SAFE (audit bolk 7, 1.4): every path an open store journal (<dataFolder>/.journal/<txid>.json) names in
 * targets[].tmp or targets[].trash, lower case and resolved. Those files are a commit's staged content, waiting for its
 * recovery (lib/store/index.js transaction and scan); deleting one loses that recovery for queue.json for good. A journal
 * that cannot be read makes `unreadable` true: then no .tmp is removed at all (it could name any of them).
 */
export function journalPaths(folder) {
  const paths = new Set();
  let unreadable = false;
  const dir = path.join(folder, JOURNAL_DIR);
  for (const n of list(dir)) {
    if (!n.endsWith('.json')) continue;
    try {
      const j = JSON.parse(String(fs.readFileSync(path.join(dir, n), 'utf8')).replace(/^\uFEFF/, ''));
      for (const t of Array.isArray(j?.targets) ? j.targets : [])
        for (const p of [t?.tmp, t?.trash]) if (typeof p === 'string' && p) paths.add(lower(path.isAbsolute(p) ? p : path.join(folder, p)));
    } catch {
      unreadable = true;
    }
  }
  return { paths, unreadable };
}

function tmpRule(ctx, { execute, now }) {
  const out = emptyResult();
  const dirs = [ctx.folder];
  for (const n of list(ctx.folder)) {
    // The journal folder is the store's own (its files, failed/ and the removed copies): never swept here.
    if (n === JOURNAL_DIR) continue;
    const st = lstat(path.join(ctx.folder, n));
    if (st?.isDirectory() && !st.isSymbolicLink()) dirs.push(path.join(ctx.folder, n));
  }
  const journal = journalPaths(ctx.folder);
  for (const dir of dirs)
    for (const n of list(dir)) {
      if (!n.endsWith('.tmp')) continue;
      const file = path.join(dir, n);
      const st = lstat(file);
      if (!st?.isFile()) continue;
      out.found += 1;
      if (journal.paths.has(lower(file))) {
        keep(out, 'an open store journal names it (its recovery needs it)');
        continue;
      }
      if (journal.unreadable) {
        keep(out, 'a store journal cannot be read (it may name this file)');
        continue;
      }
      if (now - st.mtimeMs < TMP_KEEP_MS) {
        keep(out, 'younger than 1 h (a write may still be going)');
        continue;
      }
      const reason = 'an interrupted atomic write, older than 1 h';
      if (!execute) out.remove.push({ path: file, reason });
      else {
        fs.rmSync(file, { force: true });
        out.removed.push({ path: file, reason });
      }
    }
  return out;
}

/**
 * B7-TIDY-SWEEP-SAFE (audit bolk 7, section 3): <dataFolder>/clean-gate/. A copy (lib/gateClean.js name <pid>-<sha8>-<rand>
 * and its <name>.json meta) goes when its run is gone (pid identity: lib/gateClean.js isAlive, holderAlive with the
 * copy's start) and it is older than 1 h, removed by lib/gateClean.js removeCopy (links first, never through a link).
 * A prove-<pid>-<ms>.patch (lib/guardProve.js applyBreak, left when the run died) goes by the same rule. Nothing else
 * in the folder is touched.
 */
function cleanGateRule(ctx, { execute, now }) {
  const out = emptyResult();
  const GC = require('../lib/gateClean.js');
  const base = path.join(ctx.folder, GC.FOLDER);
  const names = list(base);
  const copies = new Set();
  for (const n of names) {
    const name = n.replace(/\.json$/, '');
    if (GC.parseName(name)) copies.add(name);
  }
  const ageOf = (...files) => {
    let m = 0;
    for (const f of files) m = Math.max(m, lstat(f)?.mtimeMs ?? 0);
    return now - m;
  };
  for (const name of copies) {
    out.found += 1;
    const { pid } = GC.parseName(name);
    const started = GC.readMeta(base, name)?.start ?? lstat(path.join(base, name))?.birthtimeMs ?? null;
    if (GC.isAlive(pid, started || null)) {
      keep(out, 'its gate run is still running');
      continue;
    }
    if (ageOf(path.join(base, name), GC.metaFile(base, name)) < CLEAN_GATE_KEEP_MS) {
      keep(out, 'younger than 1 h');
      continue;
    }
    const reason = 'a clean-gate copy of a run that is gone, older than 1 h';
    if (!execute) {
      out.remove.push({ path: path.join(base, name), reason });
      continue;
    }
    const r = GC.removeCopy({ base, name, gitCwd: ctx.queueInMain === false ? null : ctx.main });
    if (r.removed) out.removed.push({ path: path.join(base, name), reason });
    else keep(out, r.reason ?? 'left in place');
  }
  for (const n of names) {
    const m = PROVE_PATCH.exec(n);
    if (!m) continue;
    const file = path.join(base, n);
    const st = lstat(file);
    if (!st?.isFile()) continue;
    out.found += 1;
    if (GC.isAlive(Number(m[1]), Number(m[2]))) {
      keep(out, 'its prove run is still running');
      continue;
    }
    if (now - st.mtimeMs < CLEAN_GATE_KEEP_MS) {
      keep(out, 'younger than 1 h');
      continue;
    }
    const reason = 'a prove patch of a run that is gone, older than 1 h';
    if (!execute) out.remove.push({ path: file, reason });
    else {
      fs.rmSync(file, { force: true });
      out.removed.push({ path: file, reason });
    }
  }
  return out;
}

function processRule(ctx) {
  const out = emptyResult();
  const n = list(path.join(ctx.folder, 'processes')).length;
  out.found = n;
  if (n) keep(out, 'lib/processGuard.js removes the rows of dead pids on every pulse-check', n);
  return out;
}

/** The review packages and scratch folders of ended tasks: they live in the session scratchpad, outside the project. */
function scratchFacts(ctx) {
  if (ctx._scratchFacts) return ctx._scratchFacts;
  const roots = new Set();
  const reviews = [];
  for (const o of ctx.tasks ?? []) {
    if (typeof o?.review_package !== 'string' || !o.review_package) continue;
    roots.add(path.dirname(o.review_package));
  }
  // Read each unique scratchpad root once via readdirSync instead of O(R * N) existsSync syscalls (PERF-HOTPATH-1).
  const dirEntries = new Map();
  for (const root of roots) {
    try {
      dirEntries.set(root, new Set(fs.readdirSync(root)));
    } catch {
      dirEntries.set(root, null);
    }
  }
  const hasEntry = (root, name) => {
    const set = dirEntries.get(root);
    return set ? set.has(name) : false;
  };
  const seenReviews = new Set();
  const scratch = [];
  for (const o of ctx.tasks ?? []) {
    if (!o || !ENDED.has(o.status)) continue;
    if (typeof o.review_package === 'string' && o.review_package && !seenReviews.has(o.review_package)) {
      const root = path.dirname(o.review_package);
      if (hasEntry(root, path.basename(o.review_package))) {
        seenReviews.add(o.review_package);
        reviews.push(o.review_package);
      }
    }
    if (!o.id) continue;
    for (const root of roots) {
      if (hasEntry(root, o.id)) scratch.push(path.join(root, o.id));
      const pf = `prompt-${o.id}.md`;
      if (hasEntry(root, pf)) scratch.push(path.join(root, pf));
    }
  }
  const res = { reviews, scratch };
  ctx._scratchFacts = res;
  return res;
}

function reviewRule(ctx) {
  const out = emptyResult();
  const { reviews } = scratchFacts(ctx);
  out.found = reviews.length;
  if (reviews.length) keep(out, 'in the session scratchpad (outside the project): the sweep never deletes there', reviews.length);
  return out;
}

function scratchRule(ctx) {
  const out = emptyResult();
  const { scratch } = scratchFacts(ctx);
  out.found = scratch.length;
  if (scratch.length) keep(out, 'in the session scratchpad (outside the project): the sweep never deletes there', scratch.length);
  return out;
}

/** The registry: one rule per kind. */
export const RULES = Object.freeze([
  {
    kind: 'worktrees',
    where: '<mainTree>/.claude/worktrees/*',
    keep: `not merged into the base (unless its task is done or cancelled), uncommitted work, locked, the current directory, its task active, under 3 h old, a real node_modules folder with more than tool caches; at most ${WORKTREES_PER_SWEEP} go per throttled sweep (a forced one has no cap)`,
    safety: 'shared links (node_modules) unlinked first, then git worktree remove without --force; main tree fingerprint unchanged',
    owner: 'this sweep (cleanup-worktree.mjs; merge-track.mjs also removes a merged track at once)',
    action: 'remove',
    run: worktreeRule,
  },
  {
    kind: 'branches',
    where: 'refs/heads/<branchPrefix>* and refs/heads/worktree-agent-*, merged into the base',
    keep: 'every branch (report only)',
    safety: 'git branch -d only, never -D (lib/tidy.js)',
    owner: 'ravenseat tidy --execute (lib/tidy.js; tidy.afterMerge after each merge)',
    action: 'report',
    run: branchRule,
  },
  {
    kind: 'runs',
    where: '<dataFolder>/runs/<command>-<id>.*',
    keep: 'running runs and runs younger than 12 h',
    safety: 'runState says not running (pid and start time)',
    owner: 'lib/waitMode.js sweep (on every run start and from this sweep; its own 15-minute marker)',
    action: 'remove',
    run: runsRule,
  },
  {
    kind: 'run-keys',
    where: '<dataFolder>/runs/key-<key>.run',
    keep: `pointers younger than 12 h and pointers whose run is running; at most ${RUN_KEYS_PER_SWEEP} go per throttled sweep (a forced one has no cap)`,
    safety: "taken under the key's own lock (key-<key>.lockState) and checked again there",
    owner: 'this sweep',
    action: 'remove',
    run: runKeyRule,
  },
  {
    kind: 'gate-logs',
    where: '<dataFolder>/gate-logs/<run>-<n>.log',
    keep: `the last ${GK.KEEP_RUNS} runs (QUEUE_GATE_LOG_KEEP_RUNS), none older than ${GK.KEEP_DAYS} days`,
    safety: 'only plain files with the gate log name',
    owner: 'this sweep (gates.mjs also prunes at a run start)',
    action: 'remove',
    run: gateLogRule,
  },
  {
    kind: 'run-leftovers',
    where: '<dataFolder>/runs/* that the runs and run-keys rules do not own (loose logs, run files without a meta file, run folders)',
    keep: 'anything whose stem has a file younger than 24 h, an active run (a lock, a live pid), a run with its meta file, key pointers, locks, dot files and links',
    safety: 'pid checked with its start time (lib/pidIdentity.js holderAlive); never a .lockState or a run the runs rule owns',
    owner: 'this sweep',
    action: 'remove',
    run: runLeftoverRule,
  },
  {
    kind: 'changelog-archive',
    where: '<dataFolder>/changelog-archive-<YYYY-MM>[.n].jsonl month files',
    keep: `the newest month file and the current changelog-archive.jsonl always; others under ${CA.ARCHIVE_KEEP_DAYS} days while all together stay under ${CA.ARCHIVE_CAP_BYTES / 1024 / 1024} MB (oldest go first)`,
    safety: 'only month files lib/timeLogArchive.js archives lists (plain files with the archive name)',
    owner: 'this sweep (lib/changelogArchive.js pruneVerdicts)',
    action: 'remove',
    run: changelogArchiveRule,
  },
  {
    kind: 'tmp',
    where: '<dataFolder>/*.tmp and <dataFolder>/<folder>/*.tmp',
    keep: 'files younger than 1 h; every file an open store journal (.journal/) names, and all of them while a journal cannot be read; the .journal folder itself',
    safety: 'only plain files ending in .tmp, never through a link',
    owner: 'this sweep',
    action: 'remove',
    run: tmpRule,
  },
  {
    kind: 'clean-gate',
    where: '<dataFolder>/clean-gate/<pid>-<sha8>-<rand> (and its .json) and clean-gate/prove-<pid>-<ms>.patch',
    keep: 'a copy or patch whose run still runs (pid and start time), and anything younger than 1 h',
    safety: 'lib/gateClean.js removeCopy: our own names only, links removed as links first, never through a link',
    owner: 'this sweep (lib/gateClean.js sweep also runs at each clean gate run and in doctor)',
    action: 'remove',
    run: cleanGateRule,
  },
  {
    kind: 'processes',
    where: '<dataFolder>/processes/*',
    keep: 'every row (report only)',
    safety: 'pid and start time checked by the process guard',
    owner: 'lib/processGuard.js sweepFolder (every pulse-check)',
    action: 'report',
    run: processRule,
  },
  {
    kind: 'review-folders',
    where: '<scratchpad>/rev-<id> (review_package) of done or cancelled tasks',
    keep: 'every folder (report only)',
    safety: 'outside the project: never deleted by the sweep',
    owner: 'the owner or Claude Code (session scratchpad)',
    action: 'report',
    run: reviewRule,
  },
  {
    kind: 'scratch',
    where: '<scratchpad>/<id> and <scratchpad>/prompt-<id>.md of done or cancelled tasks',
    keep: 'everything (report only)',
    safety: 'outside the project: never deleted by the sweep',
    owner: 'the owner or Claude Code (session scratchpad)',
    action: 'report',
    run: scratchRule,
  },
]);

// ---- The sweep ---------------------------------------------------------------------------------------------------

function readMarker(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, MARKER), 'utf8'));
  } catch {
    return null;
  }
}
/** True when the last executed sweep is at least SWEEP_EVERY_MS ago (or there was none). */
export function due(folder, now = Date.now()) {
  const at = Date.parse(readMarker(folder)?.at ?? '');
  return !Number.isFinite(at) || now - at >= SWEEP_EVERY_MS || at > now;
}
function writeMarker(folder, value) {
  // lib/store/fileBackend.js writeText: a unique tmp name, removed when the rename fails (GL-3).
  writeText(path.join(folder, MARKER), `${JSON.stringify(value)}\n`);
}

/** One row per removal; the log keeps its last LOG_KEEP_ROWS rows when it passes LOG_MAX_BYTES. */
function appendLog(folder, rows) {
  if (!rows.length) return;
  const file = path.join(folder, LOG);
  fs.appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  try {
    if (fs.statSync(file).size <= LOG_MAX_BYTES) return;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-LOG_KEEP_ROWS);
    writeText(file, `${lines.join('\n')}\n`);
  } catch {
    // error-ignored: the trim runs again on the next removal
  }
}

function runRules(ctx, { execute, now, rules, force = false }) {
  const kinds = [];
  for (const rule of rules) {
    let r;
    try {
      r = rule.run(ctx, { execute, now, force });
    } catch (e) {
      r = { ...emptyResult(), error: String(e?.message ?? e).split('\n')[0] };
    }
    kinds.push({ kind: rule.kind, action: rule.action, owner: rule.owner, ...r });
  }
  return kinds;
}

/**
 * Runs every rule. Dry run (execute false): reads only. Execute: throttled (unless force), one at a time, a log row per
 * removal. Returns { at, execute, skipped, kinds: [{ kind, action, owner, found, remove, removed, kept, error, note }] }.
 */
export function sweep(ctx, { execute = false, force = false, rules = RULES, now = ctx.now ?? Date.now() } = {}) {
  const at = new Date(now).toISOString();
  if (!execute) return { at, execute: false, skipped: null, kinds: runRules(ctx, { execute: false, now, rules }) };
  if (!force && !due(ctx.folder, now)) return { at, execute: true, skipped: 'throttled', kinds: [] };
  fs.mkdirSync(ctx.folder, { recursive: true });
  const lockDir = path.join(ctx.folder, LOCK);
  const got = QL.acquire(lockDir, { waitMs: 0 });
  if (!got.ok) return { at, execute: true, skipped: 'busy', kinds: [] };
  try {
    if (!force && !due(ctx.folder, now)) return { at, execute: true, skipped: 'throttled', kinds: [] };
    // The marker first, so a sweep that dies part way is not retried on every pulse.
    writeMarker(ctx.folder, { at, running: true });
    const kinds = runRules(ctx, { execute: true, now, rules, force });
    const rows = [];
    for (const k of kinds)
      for (const r of k.removed) rows.push({ at, kind: k.kind, path: r.path, reason: r.reason, ...(r.unlinked ? { unlinked: r.unlinked } : {}) });
    appendLog(ctx.folder, rows);
    const removed = Object.fromEntries(kinds.filter((k) => k.removed.length).map((k) => [k.kind, k.removed.length]));
    writeMarker(ctx.folder, { at, removed, errors: kinds.filter((k) => k.error).map((k) => k.kind) });
    return { at, execute: true, skipped: null, kinds };
  } finally {
    QL.release(lockDir, got.me);
  }
}

/** The sweep's inputs from the project's config and queue (tasks null when queue.json cannot be read). */
export function contextFor({ main, now = Date.now() } = {}) {
  const KK = require('../lib/queueConfig.js');
  const cfg = KK.config();
  const folder = KK.dataFolder();
  let tasks = null;
  try {
    const raw = fs.readFileSync(path.join(folder, 'queue.json'), 'utf8').replace(/^\uFEFF/, '');
    const q = JSON.parse(raw);
    tasks = require('../lib/queueArchive.js').withArchive(q, folder).tasks ?? q.tasks ?? [];
  } catch {
    // tasks stays null: the worktree rule then touches nothing
  }
  const tree = main ?? CW.mainTree();
  return {
    main: tree,
    folder,
    base: cfg.baseBranch,
    prefix: cfg.branchPrefix ?? 'queue/',
    tasks,
    now,
    minAgeHours: 3,
    queueInMain: CW.isUnder(folder, tree),
  };
}

// ---- The report --------------------------------------------------------------------------------------------------

function keptText(kept) {
  const e = Object.entries(kept).sort((x, y) => y[1] - x[1]);
  if (!e.length) return '';
  const shown = e.slice(0, 3).map(([g, n]) => `${n} × ${g}`).join('; ');
  return ` (${shown}${e.length > 3 ? `; ${e.length - 3} more reason(s)` : ''})`;
}

/** The report, one line per kind. */
export function reportLines(report) {
  if (report.skipped) return [`cleanup sweep: skipped (${report.skipped})`];
  const head = report.execute ? `cleanup sweep EXECUTED ${report.at}` : `cleanup sweep DRY RUN ${report.at} (nothing changed; --execute removes)`;
  const lines = [head];
  for (const k of report.kinds) {
    const keptN = Object.values(k.kept).reduce((s, n) => s + n, 0);
    const gone = report.execute ? `${k.removed.length} removed` : `${k.remove.length} would go`;
    const tail = k.action === 'report' ? ` [report only: ${k.owner}]` : '';
    const err = k.error ? ` ERROR: ${k.error}` : '';
    const note = k.note ? ` (${k.note})` : '';
    lines.push(`  ${k.kind}: ${k.found} found, ${gone}, ${keptN} kept${keptText(k.kept)}${tail}${note}${err}`);
    for (const r of (report.execute ? k.removed : k.remove).slice(0, 5)) lines.push(`    ${report.execute ? 'removed' : 'would go'} ${r.path}: ${r.reason}`);
    const more = (report.execute ? k.removed : k.remove).length - 5;
    if (more > 0) lines.push(`    ... ${more} more`);
  }
  return lines;
}

/** True when the pulse and doctor hooks may sweep: never under the test runner unless QUEUE_CLEANUP_SWEEP=on. */
export function sweepAllowed(env = process.env) {
  const mode = String(env.QUEUE_CLEANUP_SWEEP ?? '').trim().toLowerCase();
  if (mode === 'off') return false;
  if (env.VITEST && mode !== 'on') return false;
  return true;
}

/**
 * pulse-check's sweep (execute, throttled): display lines only (never an item or the exit code), and only when it
 * removed something or a kind failed. Never throws.
 */
export function pulseSweep({ main, env = process.env, now = Date.now(), ctx = null } = {}) {
  if (!sweepAllowed(env)) return [];
  try {
    // The throttle is read before anything else, so a pulse inside the 15 minutes costs one small file read.
    if (!ctx && !due(require('../lib/queueConfig.js').dataFolder(), now)) return [];
    const r = sweep(ctx ?? contextFor({ main, now }), { execute: true, now });
    if (r.skipped) return [];
    const gone = r.kinds.filter((k) => k.removed.length).map((k) => `${k.kind} ${k.removed.length}`);
    const errors = r.kinds.filter((k) => k.error).map((k) => `${k.kind}: ${k.error}`);
    const out = [];
    if (gone.length) out.push(`CLEANUP: removed ${gone.join(', ')} (one row each in ${LOG})`);
    for (const e of errors) out.push(`CLEANUP: ${e.split('\n')[0]}`);
    for (const k of r.kinds)
      for (const s of k.stranded ?? [])
        out.push(`CLEANUP: ${k.kind}: ${s.path} stays without its links (${s.unlinked.join(', ')}): ${s.reason.split('\n')[0]}`);
    return out;
  } catch (e) {
    return [`(cleanup sweep: ${String(e?.message ?? e).split('\n')[0]})`];
  }
}

/**
 * doctor's row (a dry run): what the sweep would remove per kind, or null when nothing would go. Never throws.
 * @returns {{ message: string, fix: string } | null}
 */
export function doctorRow({ main, env = process.env, cli = 'ravenseat', ctx = null } = {}) {
  if (!sweepAllowed(env)) return null;
  try {
    const c = ctx ?? contextFor({ main });
    const r = sweep(c, { execute: false });
    const would = r.kinds.filter((k) => k.remove.length).map((k) => `${k.kind} ${k.remove.length}`);
    const errors = r.kinds.filter((k) => k.error).map((k) => `${k.kind}: ${k.error}`);
    if (!would.length && !errors.length) return null;
    const last = readMarker(c.folder);
    const when = last?.at ? `; last sweep ${last.at}` : '; no sweep has run yet';
    return {
      message: `the cleanup sweep would remove ${would.join(', ') || 'nothing'}${errors.length ? `; ${errors.join('; ')}` : ''}${when} (pulse-check runs it at most every 15 min)`,
      fix: `${cli} cleanup-worktree --sweep lists each item (a dry run); --sweep --execute removes them now`,
    };
  } catch {
    return null;
  }
}
