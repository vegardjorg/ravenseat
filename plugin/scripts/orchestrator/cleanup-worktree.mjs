#!/usr/bin/env node
// =============================================================
// cleanup-worktree.mjs: cleans up a track's worktree after a successful merge (called from merge-track.mjs),
// and the backlog under .claude/worktrees/ with --all. See docs/orchestration.md.
//
// WHY: worktrees pile up (one per track), and file watchers and tools get slow or give up. They must be cleaned up
// continuously. Two traps make the cleanup dangerous:
//   * prepare-track.mjs creates links (junction on Windows, symlink otherwise) for config().sharedLinks (default
//     node_modules) to the MAIN TREE's folders. A delete that follows such a link empties the folder in mainTree, and then
//     both the owner's dev server and all other tracks stop.
//   * `git worktree remove` often fails with "Directory not empty"/"Permission denied" on folders with symlinks and hard
//     links. Git has then ALREADY unregistered the worktree, but the folder is left behind.
//
// HOW (cleanupWorktree): the criteria in shouldCleanUp → fingerprint of mainTree → each path in sharedLinks is removed as a LINK
// (removeLinkOnly: fs.unlinkSync, rmdirSync without recursion as the Windows junction fallback; removes the link and never the
// target; a real folder there stops everything) → new fingerprint → `git worktree remove` WITHOUT --force (git itself refuses on
// changes or a lock) → if the folder is left behind and git has unregistered it, and no folder link inside it points OUT of the
// worktree: fs.rmSync on every platform (removeFolderTree; does not follow links, and no shell, so `&` in a path is safe)
// → final fingerprint. The branch is NEVER deleted (the commits must remain).
//
// NEVER: --force on git worktree remove, touching locked worktrees, PowerShell Remove-Item -Recurse (PS 5.1 can follow junctions)
// or a recursive delete before the links are removed, or cleaning up anything outside .claude/worktrees/.
//
// USE:
//   node scripts/orchestrator/cleanup-worktree.mjs --all [--execute] [--min-age-hours 3]
//       A dry run is the default: lists what would be removed and why the rest stays. Merged = in baseBranch
//       (config().baseBranch). Folders under .claude/worktrees/ that git does not know (leftovers after an earlier cleanup)
//       are included too, but never one whose .git is a folder or points to an existing gitdir, and only when
//       `git status --porcelain` there runs and shows nothing (unregisteredRefusal).
//       --min-age-hours is the minimum age in hours.
//       --unlock-agent-locked (TIDY-LOCK-1): a worktree locked only by Claude Code's own "claude agent agent-<id>" lock
//       is unlocked right before its removal and locked again with the original reason if it is still registered
//       after a failed removal. Never a manual lock, an active task's agent, or an agent whose transcript changed
//       within 3 h (lib/tidy.js canUnlockAgentLock). Without the flag every locked worktree stays untouched.
//   node scripts/orchestrator/cleanup-worktree.mjs <branch> [--execute] [--against <ref>]     (one branch, default against baseBranch)
//       --abandon: also when the branch is not merged (a cancelled task). The branch and its commits stay.
//   node scripts/orchestrator/cleanup-worktree.mjs --sweep [--dry | --execute]
//       CLEANUP-1: the one sweep over every kind the queue leaves behind (cli/cleanupSweep.mjs RULES: worktrees, runs,
//       run keys, gate logs, tmp files, and the report-only kinds). A dry run is the default and --dry always wins: it
//       lists what would go per kind and changes nothing. --execute runs it now (no 15-minute throttle; pulse-check runs
//       the same sweep throttled) and logs one row per removal in <dataFolder>/cleanup-log.jsonl.
//   import { cleanupWorktree } from './cleanup-worktree.mjs'                            (merge-track.mjs, against HEAD)
// Test: npx vitest run tests/orchestrator/__tests__/cleanup-worktree.test.mjs
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { trackLinks } = require('./lib/orchestratorHelp.js');
const { config } = require('./lib/queueConfig.js');

/** The links tracks get (config().sharedLinks), normalized. Read on use, so the test can import without a config. */
const links = () => trackLinks(config().sharedLinks);

const WIN = process.platform === 'win32';

const T = require('./lib/tidy.js');

/** The longest one git call may take (B7-TIDY-SWEEP-SAFE: a hanging git no longer holds the pulse's sweep). */
const GIT_TIMEOUT_MS = 120_000;

function git(args, cwd) {
  // windowsHide: no console window per call; GIT_OPTIONAL_LOCKS=0: git status does not rewrite the index.
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 << 20,
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), error: (r.stderr || '').trim() };
}

/**
 * The one spelling of a path: git prints the long real path, while the temp folder or the current directory can be a
 * link or a short 8.3 path (RUNNER~1). A path that does not exist yet stays as written.
 */
function canonical(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** true when `path` is INSIDE `root` (not equal to root). path.win32.relative compares case-insensitively. */
export function isUnder(filePath, root) {
  const rel = path.relative(canonical(root), canonical(filePath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
const same = (a, b) => path.relative(canonical(a), canonical(b)) === '';

/**
 * Pure decision: should the worktree be cleaned up? The first reason that applies wins. The order goes from cheap to expensive, so
 * the caller can skip computing `dirty` (git status) and `realLinkFolder` when an earlier reason already stops it.
 *  - underWorktreesFolder: is under <mainTree>/.claude/worktrees/
 *  - locked:               porcelain line "locked"
 *  - isCurrentDirectory:  process.cwd() is in the worktree
 *  - merged:             the branch commit is an ancestor of HEAD (merge-track) or baseBranch (--all)
 *  - forNew:               changed within the minimum age (--all), so newly prepared tracks are not hit
 *  - dirty:              number of lines in `git status --porcelain` (boolean accepted; negative/unknown = no cleanup)
 *  - realLinkFolder:      relative path in sharedLinks that is a REAL folder (npm install in the worktree?), otherwise null
 */
export function shouldCleanUp({
  underWorktreesFolder,
  locked,
  isCurrentDirectory,
  merged,
  forNew = false,
  dirty,
  realLinkFolder = null,
}) {
  if (!underWorktreesFolder) return { cleanup: false, reason: 'not under .claude/worktrees/' };
  if (locked) return { cleanup: false, reason: 'locked' };
  if (isCurrentDirectory) return { cleanup: false, reason: 'is the current directory' };
  if (!merged) return { cleanup: false, reason: 'not merged' };
  if (forNew) return { cleanup: false, reason: 'changed recently (below the minimum age)' };
  const count = typeof dirty === 'boolean' ? (dirty ? 1 : 0) : dirty;
  if (typeof count !== 'number' || Number.isNaN(count) || count < 0)
    return { cleanup: false, reason: 'unknown status (git status failed)' };
  if (count > 0) return { cleanup: false, reason: `uncommitted changes (${count})` };
  if (realLinkFolder) return { cleanup: false, reason: `${realLinkFolder} is not a link` };
  return { cleanup: true, reason: 'merged, clean and unlocked' };
}

export function mainTree(cwd = process.cwd()) {
  const r = git(['rev-parse', '--git-common-dir'], cwd);
  if (!r.ok) throw new Error(`not in a git tree: ${r.error}`);
  return path.dirname(path.resolve(cwd, r.out));
}

/** `git worktree list --porcelain` as objects: { path, head, branch, locked, detached, prunable }. */
export function worktreeList(main) {
  const r = git(['worktree', 'list', '--porcelain'], main);
  if (!r.ok) throw new Error(`git worktree list failed: ${r.error}`);
  const out = [];
  let cur = null;
  for (const l of r.out.split(/\r?\n/)) {
    if (l.startsWith('worktree ')) {
      cur = {
        path: path.resolve(l.slice(9)),
        head: null,
        branch: null,
        locked: false,
        detached: false,
        prunable: false,
      };
      out.push(cur);
    } else if (!cur) continue;
    else if (l.startsWith('HEAD ')) cur.head = l.slice(5);
    else if (l.startsWith('branch ')) cur.branch = l.slice(7).replace(/^refs\/heads\//, '');
    else if (l === 'detached') cur.detached = true;
    else if (l === 'locked' || l.startsWith('locked ')) {
      cur.locked = true;
      cur.lockReason = l.slice(7);
    } else if (l === 'prunable' || l.startsWith('prunable ')) cur.prunable = true;
  }
  return out;
}

/** The active tasks from <dataFolder>/queue.json for the agent-lock rule; a missing or broken file means none. */
function activeTasks() {
  try {
    return JSON.parse(fs.readFileSync(path.join(require('./lib/queueConfig.js').dataFolder(), 'queue.json'), 'utf8')).tasks ?? [];
  } catch {
    return []; // error-ignored: no queue, no tasks (the transcript and age rules still hold)
  }
}

/**
 * TIDY-LOCK-1: whether --unlock-agent-locked may lift this worktree's lock (lib/tidy.js canUnlockAgentLock: only
 * Claude Code's "claude agent agent-<id>" lock, never an active task's agent, never a transcript changed within 3 h).
 * Returns null when the worktree is not locked, else { ok, reason }.
 */
export function agentUnlockFor(w, { main = null, tasks = activeTasks(), transcriptsDir, times = null, now = Date.now(), minAgeHours } = {}) {
  if (!w.locked) return null;
  const T = require('./lib/tidy.js');
  const id = T.agentFromLockReason(w.lockReason);
  if (id && !times) {
    let dir = transcriptsDir;
    if (dir === undefined) {
      try {
        dir = require('./lib/clients/claude/transcript.js').transcriptsDir(main ?? mainTree());
      } catch {
        dir = null; // error-ignored: no transcripts folder known, so only the other rules decide
      }
    }
    times = T.agentTranscriptTimes(dir);
  }
  times = times ?? new Map();
  return T.canUnlockAgentLock({
    lockReason: w.lockReason,
    branch: w.branch,
    wtPath: w.path,
    tasks,
    prefix: config().branchPrefix ?? 'queue/',
    transcriptMs: id ? (times.get(id) ?? null) : null,
    now,
    ...(minAgeHours === undefined ? {} : { minAgeHours }),
  });
}

/**
 * The fingerprint of the main tree's shared folders (sharedLinks): the number of entries in each. It must be unchanged before and
 * after each step; if it changes, something has followed a link into mainTree, and the cleanup stops.
 */
export function fingerprint(main, list = links()) {
  const out = {};
  for (const rel of list) {
    try {
      out[rel] = fs.readdirSync(path.join(main, ...rel.split('/'))).length;
    } catch {
      out[rel] = -1;
    }
  }
  return out;
}
const equalFingerprint = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function alarm(label, before, after) {
  const message =
    `${label}: THE FINGERPRINT OF THE MAIN TREE'S SHARED FOLDERS CHANGED. Stopped. ` +
    `Before ${JSON.stringify(before)}, after ${JSON.stringify(after)}. Check ${Object.keys(before).join(', ') || 'the shared folders'} in mainTree now.`;
  console.error(`\n!!! ${message}\n`);
  return { status: 'error', message };
}

function linkType(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    return 'missing';
  }
  if (st.isSymbolicLink()) return 'link'; // Node reports NTFS junctions as symbolic links
  return st.isDirectory() ? 'folder' : 'other';
}

/**
 * Removes ONLY the link, never the target, and refuses anything that is not a link. No shell: an earlier
 * `cmd /c rmdir <path>` split a path with `&` and no space (C:\dev\R&D\... became `rmdir C:\dev\R` plus a new command).
 * fs.unlinkSync removes a symlink, and on Windows also a junction (libuv removes the reparse point); rmdirSync (never
 * recursive) is the fallback for a directory link that unlink refuses. Neither follows the link.
 */
export function removeLinkOnly(p) {
  if (linkType(p) !== 'link') throw new Error(`${p} is not a link`);
  try {
    fs.unlinkSync(p);
  } catch (e) {
    if (!WIN || !['EPERM', 'EISDIR', 'EACCES'].includes(e.code)) throw e;
    fs.rmdirSync(p);
  }
  if (linkType(p) !== 'missing') throw new Error(`link ${p} is still there`);
}

/**
 * Deletes a folder tree with fs.rmSync (no shell, so `&`, `^`, `%`, `!`, spaces and æøå in the path are plain characters).
 * fs.rmSync does not follow symlinks or junctions: a link inside the tree is removed as a link (deleteRest also checks
 * first that no folder link points out). Errors are thrown; deleteRest checks the result itself.
 */
export function removeFolderTree(p) {
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

/**
 * Folder links inside `root` that point OUT of root. Never follows links. Unreadable folders are reported (unknown = unsafe).
 * `allow`: absolute paths of links that are not reported (the shared links, which removeTrackLinks unlinks as links).
 */
export function findOutLinks(root, { allow = [] } = {}) {
  const allowed = new Set(allow.map((p) => path.resolve(p).toLowerCase()));
  const out = [];
  const unreadable = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entry;
    try {
      entry = fs.readdirSync(dir);
    } catch (e) {
      unreadable.push(`${dir} (${e.code})`);
      continue;
    }
    for (const name of entry) {
      const p = path.join(dir, name);
      let st;
      try {
        st = fs.lstatSync(p);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        if (allowed.has(path.resolve(p).toLowerCase())) continue;
        let measure = null;
        let isFolder = false;
        try {
          measure = fs.realpathSync(p);
          isFolder = fs.statSync(p).isDirectory();
        } catch {
          // Dangling link: the delete only removes the link itself.
        }
        if (isFolder && !isUnder(measure, root) && !same(measure, root)) out.push(`${p} -> ${measure}`);
        continue;
      }
      if (st.isDirectory()) stack.push(p);
    }
  }
  return { out, unreadable };
}

function gitdirFor(wt) {
  try {
    const m = fs.readFileSync(path.join(wt, '.git'), 'utf8').match(/^gitdir:\s*(.+)$/m);
    return m ? path.resolve(wt, m[1].trim()) : null;
  } catch {
    return null;
  }
}
/**
 * Changed within the minimum age? B7-TIDY-SWEEP-SAFE: the one rule of lib/tidy.js lastChangedMs (TIDY-STALE-1):
 * HEAD/logs/HEAD and the newest FILE outside .git and the shared links, never a folder's own mtime. The old rule here
 * read the worktree root's mtime, which moves when a sweep removes the node_modules junction and then keeps the folder,
 * so such a worktree read as new for another 3 hours after each sweep. Not the index either (a plain git status
 * rewrites it). Ongoing, uncommitted work is stopped anyway by the check for dirty worktrees.
 */
function forNewTime(wt, minAgeHours) {
  if (!(minAgeHours > 0)) return false;
  const since = Date.now() - minAgeHours * 3600e3;
  return T.lastChangedMs(wt, { since, skip: links() }) >= since;
}

/** CLEANUP-1: a real folder with only tool caches where a link belongs (the one rule: lib/tidy.js cacheOnlyFolder). */
export function cacheOnlyFolder(p) {
  return T.cacheOnlyFolder(p);
}

function realLinkFolderIn(wt) {
  for (const rel of links()) {
    const p = path.join(wt, ...rel.split('/'));
    const t = linkType(p);
    if (t === 'other' || (t === 'folder' && !cacheOnlyFolder(p))) return rel;
  }
  return null;
}

const label = (w) => `${path.basename(w.path)}${w.branch ? ` (${w.branch})` : ''}`;

/** Computes the criteria for a registered worktree, cheapest first, and returns the shouldCleanUp answer. */
export function assess(w, { against = 'HEAD', minAgeHours = 0, main, abandon = false, unlockAgentLocked = false, unlock = null, branchTip = null, squashConfig = undefined, runBranch = null }) {
  // TIDY-LOCK-1: with --unlock-agent-locked an agent lock canUnlockAgentLock lets go no longer keeps the worktree; any
  // other lock (a manual one) does, and so does a refused agent lock (its reason is named).
  const u = unlockAgentLocked && w.locked ? (unlock ?? agentUnlockFor(w, { main })) : null;
  if (u && !u.ok && u.agentId && isUnder(w.path, path.join(main, '.claude', 'worktrees')))
    return { cleanup: false, reason: `locked: ${u.reason}` };
  const input = {
    underWorktreesFolder: isUnder(w.path, path.join(main, '.claude', 'worktrees')),
    locked: w.locked && !u?.ok,
    isCurrentDirectory: isUnder(process.cwd(), w.path) || same(process.cwd(), w.path),
  };
  const course = shouldCleanUp({ ...input, merged: true, dirty: 0 });
  if (!course.cleanup) return course;
  if (w.prunable || !fs.existsSync(w.path))
    return { cleanup: false, reason: 'the folder does not exist (git worktree prune)' };
  // --abandon (a cancelled task): not merged is fine, since the branch keeps the commits. Uncommitted work still stops it.
  // GITFLOW-2B: or squash-merged (merge.strategy squash: the Queue-Tip trailer on `against`, lib/tidy.js squashMergedIn).
  // branchTip: a detached worktree at an older commit of the branch asks for the branch's tip (cleanupDetachedOf).
  input.merged =
    abandon ||
    (!!w.head &&
      (git(['merge-base', '--is-ancestor', w.head, against], main).ok ||
        T.squashMergedIn((args) => git(args, main), w.head, against, { cfg: squashConfig, branchTip })));
  if (!input.merged) return shouldCleanUp(input);
  input.forNew = forNewTime(w.path, minAgeHours);
  if (input.forNew) return shouldCleanUp(input);
  const s = git(['-C', w.path, 'status', '--porcelain'], main);
  // As lib/tidy.js: an untracked file on IGNORE_UNTRACKED (track-result.md) in a merged worktree is not work (audit 11.12).
  const ignore = new Set(require('./lib/tidy.js').IGNORE_UNTRACKED);
  const harmless = (l) => input.merged && l.startsWith('?? ') && ignore.has(l.slice(3).trim().replace(/^"|"$/g, ''));
  input.dirty = s.ok ? s.out.split('\n').filter(Boolean).filter((l) => !harmless(l)).length : -1;
  input.realLinkFolder = realLinkFolderIn(w.path);
  const answer = shouldCleanUp(input);
  // WT-BUSY-1: a test run that still works in the folder keeps it; the next sweep after the run takes it.
  const busy = answer.cleanup ? T.busyRun(w.path, { branch: w.branch ?? runBranch }) : null;
  if (busy) return { cleanup: false, reason: busy };
  // --abandon did not ask whether it is merged, so the answer must not say it is.
  return abandon && answer.cleanup ? { ...answer, reason: 'clean and unlocked; --abandon does not need it merged, and the branch keeps the commits' } : answer;
}

/** Step 5: the folder is left behind after git has unregistered it. */
function deleteRest(filePath, main, before, name) {
  const { out, unreadable } = findOutLinks(filePath);
  if (out.length)
    return {
      status: 'leftovers',
      message: `${name}: folder link points out of the worktree, leaving it: ${out.slice(0, 3).join('; ')}`,
    };
  if (unreadable.length)
    return {
      status: 'leftovers',
      message: `${name}: could not read ${unreadable.slice(0, 3).join('; ')}, leaving it`,
    };
  try {
    // No shell (removeFolderTree); no folder link points out (checked above).
    removeFolderTree(filePath);
  } catch {
    // a file held open by a process gives an error; the result is checked below.
  }
  const after = fingerprint(main);
  if (!equalFingerprint(before, after)) return alarm(name, before, after);
  if (fs.existsSync(filePath))
    return {
      status: 'leftovers',
      message: `${name}: the folder is left behind (held open by a process?), --all takes it later: ${filePath}`,
    };
  return {
    status: 'removed',
    message: `${name}: removed (the leftovers after git worktree remove deleted)`,
  };
}

/**
 * Removes the links (sharedLinks) as links. Returns null when all went well, otherwise a result that stops the cleanup.
 * `unlinked` (optional) gets each link it removed, in order, so the caller's removal row can show they went first (CLEANUP-1).
 */
function removeTrackLinks(filePath, main, before, name, unlinked = []) {
  for (const rel of links()) {
    const p = path.join(filePath, ...rel.split('/'));
    const t = linkType(p);
    if (t === 'missing') continue;
    if (t === 'folder' && cacheOnlyFolder(p)) continue; // caches only: removed with the worktree (CLEANUP-1)
    if (t !== 'link')
      return { status: 'skipped', message: `${name}: ${rel} is not a link` };
    try {
      removeLinkOnly(p);
    } catch (e) {
      return {
        status: 'skipped',
        message: `${name}: could not remove link ${rel}: ${e.message}`,
      };
    }
    unlinked.push(rel);
  }
  const after = fingerprint(main);
  if (!equalFingerprint(before, after)) return alarm(name, before, after);
  return null;
}

/**
 * Cleans up one registered worktree when assess says so: links first, then `git worktree remove` without --force, then
 * the leftovers. The result carries `unlinked` (the links removed before the remove, CLEANUP-1's removal row).
 */
export function cleanupRegistered(w, { against, minAgeHours, main, abandon = false, unlockAgentLocked = false, unlock = null, removeImpl = removeUnlocked, branchTip = null, squashConfig = undefined, runBranch = null }) {
  const name = label(w);
  const u = unlockAgentLocked && w.locked ? (unlock ?? agentUnlockFor(w, { main })) : null;
  const v = assess(w, { against, minAgeHours, main, abandon, unlockAgentLocked, unlock: u, branchTip, squashConfig, runBranch });
  if (!v.cleanup) return { status: 'skipped', message: `${name}: ${v.reason}` };
  // TIDY-LOCK-1: an agent lock canUnlockAgentLock let go is lifted right before the removal, and put back with the
  // original reason when the worktree is still registered afterwards (any refusal or stop below).
  const lifted = !!(u?.ok && w.locked);
  if (lifted) {
    const un = git(['worktree', 'unlock', w.path], main);
    if (!un.ok) return { status: 'skipped', message: `${name}: git worktree unlock failed: ${un.error.split('\n')[0]}` };
  }
  // removeImpl: the tests' seam for a removal that fails after the unlock (a file held open cannot be made portably).
  const result = removeImpl(w, { main, name, reason: v.reason });
  if (lifted && result.status !== 'removed' && worktreeList(main).some((x) => same(x.path, w.path)))
    git(['worktree', 'lock', '--reason', w.lockReason, w.path], main);
  return result;
}

/** cleanupRegistered's removal once assess said yes (and any agent lock is lifted). */
function removeUnlocked(w, { main, name, reason }) {
  const before = fingerprint(main);
  // B7-TIDY-SWEEP-SAFE (audit bolk 7, 2.5): any folder link out of the worktree besides the shared links (a monorepo
  // package junction) stops it BEFORE git worktree remove is asked, so git never walks a link; nothing is touched yet.
  const pre = findOutLinks(w.path, { allow: links().map((rel) => path.join(w.path, ...rel.split('/'))) });
  if (pre.out.length) return { status: 'skipped', message: `${name}: folder link points out of the worktree, leaving it: ${pre.out.slice(0, 3).join('; ')}`, unlinked: [] };
  if (pre.unreadable.length) return { status: 'skipped', message: `${name}: could not read ${pre.unreadable.slice(0, 3).join('; ')}, leaving it`, unlinked: [] };
  const unlinked = [];
  const stop = removeTrackLinks(w.path, main, before, name, unlinked);
  if (stop) return { ...stop, unlinked };
  const r = git(['worktree', 'remove', w.path], main);
  if (!fs.existsSync(w.path)) {
    const after = fingerprint(main);
    if (!equalFingerprint(before, after)) return { ...alarm(name, before, after), unlinked };
    return { status: 'removed', message: `${name}: removed`, reason, unlinked };
  }
  if (worktreeList(main).some((x) => same(x.path, w.path)))
    return {
      status: 'skipped',
      message: `${name}: git worktree remove refused (${r.error || 'unknown reason'}); the links are removed, run prepare-track.mjs to recreate them`,
      unlinked,
    };
  return { ...deleteRest(w.path, main, before, name), unlinked };
}

/**
 * Cleans up the worktree that has `branch` checked out. Called by merge-track.mjs after a successful merge (against = 'HEAD').
 * Returns { status: 'removed' | 'skipped' | 'leftovers' | 'error', message }. Throws only on unexpected errors.
 */
export function cleanupWorktree(branch, { against = 'HEAD', minAgeHours = 0, main = mainTree(), squashConfig = undefined } = {}) {
  const w = worktreeList(main).find((x) => x.branch === branch);
  if (!w) return { status: 'skipped', message: `no worktree for ${branch}` };
  return cleanupRegistered(w, { against, minAgeHours, main, squashConfig });
}

/** GITFLOW-2B: the branch's tip (the commit a squash merge names in Queue-Tip), or null. */
function branchTipOf(branch, main) {
  const r = git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`], main);
  return r.ok && r.out ? r.out : null;
}

/**
 * The detached worktrees under .claude/worktrees/ holding a task's work (from its start commit up to the branch tip), cleaned
 * up once it is merged. The mission template has an agent run `git switch --detach` when it delivers, so looking for the branch
 * name misses them. assess still stops on uncommitted work or anything not merged. No start commit: nothing is known, nothing is touched.
 */
export function cleanupDetachedOf(branch, { start, against = 'HEAD', main = mainTree(), squashConfig = undefined } = {}) {
  if (!start) return [];
  const within = (x, y) => git(['merge-base', '--is-ancestor', x, y], main).ok;
  const root = path.join(main, '.claude', 'worktrees');
  const found = worktreeList(main).filter((w) => w.detached && w.head && isUnder(w.path, root) && within(w.head, branch) && !within(w.head, start));
  // GITFLOW-2B: a squash merge names the branch's tip, not the older commit a detached worktree may hold.
  const branchTip = found.length ? branchTipOf(branch, main) : null;
  return found.map((w) => cleanupRegistered(w, { against, minAgeHours: 0, main, branchTip, squashConfig, runBranch: branch }));
}

/** What the owner does when a folder git does not list may still be a worktree. */
const REPAIR =
  'if it is a worktree of this project (moved or renamed?), run git worktree repair in the main checkout; ' +
  'otherwise check it and move it out of .claude/worktrees/ by hand';

/**
 * Why a folder git does not list must stay, or null (review 2026-11-11, G4). A moved or renamed project can make a real
 * worktree look unknown, with uncommitted work in it, so only a folder that is clearly no live checkout is removed:
 *   - .git is a folder: a repository of its own;
 *   - .git is a file (or a link) pointing to a gitdir that exists: a worktree git can still find (git worktree repair);
 *   - otherwise `git status --porcelain` of the folder must run and show nothing. A .git file that points nowhere makes
 *     it fail (kept); without .git it reads the folder in the main checkout, where .claude/worktrees/ is normally
 *     ignored.
 */
function unregisteredRefusal(filePath, main) {
  let st = null;
  try {
    st = fs.statSync(path.join(filePath, '.git'));
  } catch {
    // no .git, or a link that points nowhere: decided by git status below
  }
  if (st?.isDirectory()) return 'its .git is a folder, so it is a repository of its own; check it and move it by hand';
  if (st) {
    const gd = gitdirFor(filePath);
    if (!gd || fs.existsSync(gd))
      return `its .git points to a gitdir that exists, so it may be a live worktree: ${REPAIR}`;
  }
  const s = git(['-C', filePath, 'status', '--porcelain', '--', '.'], main);
  if (!s.ok) return `git status cannot read it (${s.error.split('\n')[0] || 'unknown reason'}): ${REPAIR}`;
  if (s.out) return `git status shows changes in it: ${REPAIR}`;
  return null;
}

/**
 * Folders under .claude/worktrees/ that git does not know: leftovers after an earlier cleanup. Removed only when
 * unregisteredRefusal finds nothing (also in a dry run, so the list shows what --execute would really do).
 */
export function cleanupUnregistered(filePath, { minAgeHours, main, execute }) {
  const name = `${path.basename(filePath)} (not registered)`;
  if (isUnder(process.cwd(), filePath) || same(process.cwd(), filePath))
    return { status: 'skipped', message: `${name}: is the current directory` };
  if (forNewTime(filePath, minAgeHours))
    return { status: 'skipped', message: `${name}: changed recently (below the minimum age)` };
  const refusal = unregisteredRefusal(filePath, main);
  if (refusal) return { status: 'skipped', message: `${name}: ${refusal}` };
  const real = realLinkFolderIn(filePath);
  if (real) return { status: 'skipped', message: `${name}: ${real} is not a link` };
  const busy = T.busyRun(filePath);
  if (busy) return { status: 'skipped', message: `${name}: ${busy}` };
  if (!execute)
    return { status: 'would remove', message: `${name}: leftovers after an earlier cleanup` };
  const before = fingerprint(main);
  const unlinked = [];
  const stop = removeTrackLinks(filePath, main, before, name, unlinked);
  if (stop) return { ...stop, unlinked };
  return { ...deleteRest(filePath, main, before, name), unlinked };
}

/** `--sweep [--dry | --execute]` (CLEANUP-1): the registry's sweep by hand. --dry wins over --execute. */
async function sweepProgram(args) {
  const execute = args.includes('--execute') && !args.includes('--dry');
  const CS = await import('./cli/cleanupSweep.mjs');
  const report = CS.sweep(CS.contextFor({ main: mainTree() }), { execute, force: true });
  for (const l of CS.reportLines(report)) console.log(l);
  process.exit(report.kinds.some((k) => k.error) ? 1 : 0);
}

function mainProgram() {
  const args = process.argv.slice(2);
  if (args.includes('--sweep')) return sweepProgram(args);
  const val = (n, s) => (args.includes(n) ? args[args.indexOf(n) + 1] : s);
  const execute = args.includes('--execute');
  const baseBranch = config().baseBranch;
  const main = mainTree();
  const root = path.join(main, '.claude', 'worktrees');
  const results = [];

  if (args.includes('--all')) {
    const minAgeHours = Number(val('--min-age-hours', '3'));
    // TIDY-LOCK-1: without the flag every locked worktree stays untouched, as before.
    const unlockAgentLocked = args.includes('--unlock-agent-locked');
    const list = worktreeList(main);
    const tasks = unlockAgentLocked ? activeTasks() : [];
    let times = null;
    const unlockOf = (w) => {
      if (!unlockAgentLocked || !w.locked) return null;
      return agentUnlockFor(w, { main, tasks, times });
    };
    if (unlockAgentLocked && list.some((w) => w.locked && isUnder(w.path, root))) {
      try {
        times = require('./lib/tidy.js').agentTranscriptTimes(require('./lib/clients/claude/transcript.js').transcriptsDir(main));
      } catch {
        times = new Map(); // error-ignored: no transcripts folder known
      }
    }
    for (const w of list) {
      if (!isUnder(w.path, root)) continue; // mainTree and everything outside .claude/worktrees/ is never touched
      let r;
      const unlock = unlockOf(w);
      if (execute) r = cleanupRegistered(w, { against: baseBranch, minAgeHours, main, unlockAgentLocked, unlock });
      else {
        const v = assess(w, { against: baseBranch, minAgeHours, main, unlockAgentLocked, unlock });
        r = v.cleanup
          ? { status: 'would remove', message: `${label(w)}: ${v.reason}` }
          : { status: 'skipped', message: `${label(w)}: ${v.reason}` };
      }
      results.push(r);
      if (r.status === 'error') break;
    }
    const known = new Set(list.map((w) => path.resolve(w.path).toLowerCase()));
    let folders = [];
    try {
      folders = fs.readdirSync(root).map((n) => path.join(root, n));
    } catch {
      // no worktrees folder
    }
    for (const filePath of folders) {
      if (results.some((r) => r.status === 'error')) break;
      if (known.has(path.resolve(filePath).toLowerCase())) continue;
      if (linkType(filePath) !== 'folder') continue;
      results.push(cleanupUnregistered(filePath, { minAgeHours, main, execute }));
    }
  } else {
    const branch = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--against');
    if (!branch) {
      console.error(
        'use: cleanup-worktree.mjs --all [--execute] [--min-age-hours 3] [--unlock-agent-locked] |<branch> [--execute] [--against <ref>] [--abandon] | --sweep [--dry | --execute]',
      );
      process.exit(2);
    }
    const against = val('--against', baseBranch);
    const abandon = args.includes('--abandon');
    // Also the worktrees an agent detached when it delivered: they hold the branch's work, without its name.
    const within = (x, y) => git(['merge-base', '--is-ancestor', x, y], main).ok;
    const found = require('./lib/queueGit.js').worktreesOfBranch(worktreeList(main), within, branch, against);
    if (!found.length) results.push({ status: 'skipped', message: `no worktree for ${branch}` });
    const branchTip = found.length ? branchTipOf(branch, main) : null; // GITFLOW-2B: what a squash merge names
    for (const w of found) {
      if (execute) results.push(cleanupRegistered(w, { against, minAgeHours: 0, main, abandon, branchTip, runBranch: branch }));
      else {
        const v = assess(w, { against, minAgeHours: 0, main, abandon, branchTip, runBranch: branch });
        results.push({
          status: v.cleanup ? 'would remove' : 'skipped',
          message: `${label(w)}: ${v.reason}`,
        });
      }
    }
  }

  for (const r of results) console.log(`${r.status.padEnd(13)} ${r.message}`);
  const perStatus = {};
  for (const r of results) perStatus[r.status] = (perStatus[r.status] || 0) + 1;
  const perReason = {};
  for (const r of results.filter((x) => x.status === 'skipped')) {
    const g = r.message.slice(r.message.includes(': ') ? r.message.indexOf(': ') + 2 : 0).replace(/\(\d+\)/, '(n)');
    perReason[g] = (perReason[g] || 0) + 1;
  }
  console.log(
    `\n${execute ? 'EXECUTED' : 'DRY RUN (add --execute to clean up)'}: ${JSON.stringify(perStatus)}`,
  );
  for (const [g, n] of Object.entries(perReason).sort((a, b) => b[1] - a[1]))
    console.log(`  kept: ${n} × ${g}`);
  // How many entries the main tree's shared folders hold (the cleanup stops if it changes). A folder that is not there says nothing.
  const shared = Object.entries(fingerprint(main)).filter(([, n]) => n >= 0);
  if (shared.length) console.log(`Shared folders in the main tree, unchanged: ${shared.map(([f, n]) => `${f} (${n} entries)`).join(', ')}`);
  process.exit(results.some((r) => r.status === 'error') ? 1 : 0);
}

// Run the CLI only when the file is started directly (not on import from merge-track.mjs or the test). The case of
// the drive letter can vary on Windows, so the comparison ignores case there.
const started = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
const equal = WIN
  ? started.toLowerCase() === import.meta.url.toLowerCase()
  : started === import.meta.url;
if (equal) mainProgram();
