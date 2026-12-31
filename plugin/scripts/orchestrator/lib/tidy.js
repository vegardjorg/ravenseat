// =============================================================
// tidy.js: what `ravenseat tidy` lists and removes: worktrees and branches that are merged and left behind, and the
// demo folders next to them (roadmap 1b, owner decision 2026-11-20).
//
// Why: agents and tracks leave merged worktrees and branches behind, also outside .claude/worktrees (the owner removed
// 105 of them by hand on 2026-11-20, 2.4 GB). cleanup-worktree.mjs only ever touches .claude/worktrees; this module
// looks at every worktree `git worktree list --porcelain` knows, wherever it lives.
//
// The rules (each one has a red test in lib/__tests__/tidy.test.ts):
//   * A worktree is removable only when it is merged into the base branch AND clean AND not locked AND not used by an
//     active task (lib/logic/base.js ACTIVE: running, review, picked, external) AND older than tidy.minAgeHours (a
//     fresh worktree with no commits yet looks merged). Never the main checkout, never the worktree the command runs
//     in, never one that has the base branch checked out.
//   * The order per worktree is the owner's manual order: first the shared links (config().sharedLinks, node_modules
//     by default) are removed as links, then the whole folder is searched for any other link (junction or symlink,
//     never followed); one found means the folder is skipped and named. Only then the folder is deleted, then
//     `git worktree prune`, then `git branch -d` (git refuses a branch that is not merged). -D only for a squash-merged branch
//     (GITFLOW-2B: merge.strategy squash, its tip named by a Queue-Tip trailer on the base) still at that tip. Never
//     `git worktree remove` (it can follow links on some setups and leaves half folders, cleanup-worktree.mjs header).
//   * A link is removed with fs.unlinkSync and, on Windows, a non-recursive fs.rmdirSync as the fallback: the same as
//     `cmd /c rmdir <junction>` without a shell, so a path with `&` cannot be split into a second command. Neither
//     follows the link. The links' targets are counted before and after; a changed count stops everything.
//   * Branches: the ones with the queue's branch prefix that are merged, have no worktree and belong to no active
//     task, deleted with `git branch -d` (a squash-merged one with -D, as above). Never the base branch, the production
//     branch or excludeBranches.
//     CANCEL-BRANCH-1 (scan option finished, `ravenseat tidy`): a done or cancelled task's branch with no worktree
//     whose every commit is on the base as a patch (git cherry) goes too, with `git branch -D` (-d refuses a
//     cherry-picked branch); one with a commit the base lacks stays, listed with the count (finishedKept).
//   * Demo folders (names ending in -demo or -shots next to the worktrees' parent folders) are not worktrees: a list
//     of their own, removed only with --demo --execute, by the same link rules.
//   * Clean-gate copies (GOS-1, <dataFolder>/clean-gate): tidy only counts what is there and never deletes it
//     (cleanCopies). The removal belongs to lib/gateClean.js sweep (pid and age rules), run by every clean gate run, by
//     doctor and by the cleanup sweep's clean-gate rule (cli/cleanupSweep.mjs).
//   * TIDY-STALE-1: merge-state-<id>.json of a done or cancelled task and empty lock folders in the data folder
//     (staleStateFiles), removed by execute() and the sweep. The age rule reads the newest file, not a folder's mtime
//     (lastChangedMs).
//
// tidyWorktree() is the one-worktree form (`tidy --worktree <path>`, FR-18): the same rules without the age rule.
// sweepAfterMerge() (TIDY-AUTO) is execute() after a merge: every rule including the age rule, git status only of
// candidates (lazyStatus), at most every 30 minutes (<dataFolder>/tidy-sweep.json).
// TIDY-LOCK-1: Claude Code locks each subagent worktree ("claude agent agent-<id> (pid N)") and never unlocks it.
// canUnlockAgentLock lifts only that lock, never for an active task's agent or a transcript changed within 3 h; a merge
// runs the sweep as a detached child (startAutoSweep / runAutoSweep, at most every 6 h, <dataFolder>/tidy-auto.json).
//
// Pure where it can be: scan() and the removers take every input as a parameter (main, base, prefix, tasks, cwd), so
// the tests run against temporary repos. Used by cli/tidy.mjs, cli/doctor.mjs (the INFO row), cli/merge.mjs
// (tidy.afterMerge) and queue-board.mjs (one line in Settings > Project).
// =============================================================
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const GF = require('./gitFacts.js');
const { escapeRe } = require('./escapeRe.js');

const WIN = process.platform === 'win32';
/** The statuses in which a task owns its branch and worktree (lib/logic/base.js ACTIVE, copied so this file loads no config). */
const ACTIVE = new Set(['running', 'review', 'picked', 'external']);
/** Folder names that are demo or screenshot folders, never worktrees. */
const DEMO_NAME = /-(demo|shots)$/i;
/** A size walk stops after this many entries and says "at least". */
const SIZE_CAP = 400_000;
/** TIDY-FAST-1: untracked files at a worktree's root that never keep a merged worktree (scan's ignoreUntracked). */
const IGNORE_UNTRACKED = Object.freeze(['track-result.md']);
/** The longest one git call of tidy may take (a status of a large worktree on Windows takes seconds, never minutes). */
const GIT_TIMEOUT_MS = 120_000;

/** git, read only (GIT_OPTIONAL_LOCKS=0: git status does not rewrite the index). */
function gitIn(cwd) {
  return (args) => {
    const r = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 256 << 20,
      windowsHide: true,
      // B7-TIDY-SWEEP-SAFE: a git that hangs (a credential prompt, a held index lock) no longer holds tidy or the sweep.
      timeout: GIT_TIMEOUT_MS,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    // `worktree prune` (after a folder was removed): the path answers kept for this process go (lib/gitFacts.js).
    if (GF.changesFacts(args)) GF.invalidate();
    return { ok: r.status === 0, out: (r.stdout || '').trim(), error: (r.stderr || '').trim() };
  };
}

/**
 * GITFLOW-2B: merge.strategy squash writes a task as one commit with one parent, so its tip is no ancestor of the base
 * and `merge-base --is-ancestor` / `git branch -d` say "not merged". This asks lib/batchMerge.js squashedInto instead:
 * true only under merge.strategy squash and only when `base`'s first-parent line holds a one-parent commit whose
 * Queue-Tip trailer is `tip`. With `branchTip` (a detached worktree at an older commit of the branch), the branch tip is
 * the one asked, and `tip` must be its ancestor. `git` as gitIn's ({ ok, out }); `cfg` undefined reads config(). Fail
 * closed: anything unreadable is false, so the ancestry answer stands.
 */
function squashMergedIn(git, tip, base, { cfg, branchTip = null } = {}) {
  if (!tip || !base) return false;
  try {
    const BM = require('./batchMerge.js');
    let k = cfg;
    if (k === undefined) k = require('./queueConfig.js').config();
    if (BM.mergeStrategyOf(k) !== 'squash') return false;
    const asked = branchTip || tip;
    const read = (args) => {
      const r = git(args);
      return r.ok ? r.out : null;
    };
    if (!BM.squashedInto(read, asked, base, k)) return false;
    return asked === tip || git(['merge-base', '--is-ancestor', tip, asked]).ok;
  } catch {
    return false; // error-ignored: no config or no batchMerge, the ancestry answer stands (fail closed: kept)
  }
}

/**
 * GITFLOW-2B: `git branch -d`, or for a squash-merged branch (`squashTip`, the tip squashMergedIn accepted) `git branch
 * -D`, and that only while the branch still points at that tip (a commit added after the scan keeps the branch).
 * Returns gitIn's { ok, out, error }.
 */
function deleteBranch(git, name, squashTip = null) {
  if (!squashTip) return git(['branch', '-d', name]);
  return forceDeleteAtTip(git, name, squashTip, 'the branch moved after its squash merge');
}

/**
 * TIDY-CANCEL-SAFE-1 (review 18.12 #2 M3): `git branch -D` only while the branch still points at `tip`, read right before
 * the delete (a commit added after the scan keeps the branch). No tip known: nothing is deleted. Returns gitIn's shape.
 */
function forceDeleteAtTip(git, name, tip, moved = 'the branch moved after the scan') {
  if (!tip) return { ok: false, out: '', error: 'its tip was not read, so -D is not used' };
  const at = git(['rev-parse', '--verify', '-q', `refs/heads/${name}`]);
  if (!at.ok || at.out !== tip) return { ok: false, out: '', error: moved };
  return git(['branch', '-D', name]);
}

/**
 * GITFLOW-2B, the merge's own branch (cli/merge/afterMerge.mjs): `git branch -d`, and when git refuses, `git branch -D`
 * only when lib/batchMerge.js squashedInto finds the branch's tip in a squash commit on `base` (merge.strategy squash).
 * `run(args)` gives git's stdout or null on a failure (cli/context.mjs git). Never a protected branch (branchKeepReason,
 * as every other tidy delete; the prefix is the caller's check). `mergedHead`: the head a pull request merged, the only
 * tip the branch may then go at. Returns { deleted, squash }.
 */
function deleteMergedBranch(run, branch, { base, cfg, mergedHead = null } = {}) {
  const keep = protectedBranches({ base, production: cfg?.productionBranch, exclude: cfg?.excludeBranches });
  if (branchKeepReason(branch, { keep, anyPrefix: true })) return { deleted: false, squash: false };
  if (mergedHead) {
    // `git branch -d` asks HEAD, not the pull request, so it is never used here; update-ref -d is atomic on the old tip.
    return { deleted: run(['update-ref', '-d', `refs/heads/${branch}`, mergedHead]) != null, squash: false };
  }
  if (run(['branch', '-d', branch]) != null) return { deleted: true, squash: false };
  const tip = run(['rev-parse', '--verify', '-q', `refs/heads/${branch}`]);
  let squashed = false;
  try {
    squashed = !!tip && require('./batchMerge.js').squashedInto(run, tip, base, cfg);
  } catch {
    squashed = false; // error-ignored: fail closed, the branch stays
  }
  if (squashed && run(['branch', '-D', branch]) != null) return { deleted: true, squash: true };
  return { deleted: false, squash: false };
}

/** The one spelling of a path (git prints the long real path; the temp folder can be an 8.3 short path). */
function canonical(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}
const same = (a, b) => {
  const rel = path.relative(canonical(a), canonical(b));
  return rel === '';
};
/** true when `p` is `root` or inside it. */
const within = (p, root) => {
  const rel = path.relative(canonical(root), canonical(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Where a `ravenseat heavy --now` run has its row (cli/heavy.mjs): beside the lanes, so no lane counts it as a waiter. */
const nowRoot = (setup) => path.join(require('./gateQueue.js').laneRoots(setup)[0].root, 'now');

/** The live rows (holders, waiters and --now runs) of the machine's gate queue; [] when it is off or cannot be read. */
function liveRuns(cfg, env = process.env) {
  try {
    const GQ = require('./gateQueue.js');
    const setup = GQ.setupFrom(cfg ?? {}, env);
    if (!setup.enabled) return [];
    const lanes = GQ.laneRoots(setup).flatMap((l) => [...GQ.heldBy(l.root, l.slots), ...GQ.readLine(l.root, { prune: false })]);
    return [...lanes, ...GQ.readLine(nowRoot(setup), { prune: false })];
  } catch {
    return []; // error-ignored: no queue to read, so the folder goes as before
  }
}

/**
 * Does a row's command name the worktree? Any spelling of the path: the part from .claude/worktrees/ on is compared.
 * lib/waitMode.js shownCommand cuts a long command and ends it with an ellipsis: a cut path counts as this one, but not
 * when it fits one of `others` (the paths of the other worktrees) too, since it then names neither for sure.
 */
function commandNames(command, wtPath, others = []) {
  const plain = (s) => String(s ?? '').replace(/[\\/]+/g, '/').toLowerCase();
  const root = '.claude/worktrees/';
  const nameOf = (p) => {
    const full = plain(p);
    const at = full.lastIndexOf(root);
    return at < 0 ? full : full.slice(at);
  };
  const name = nameOf(wtPath);
  const text = plain(command);
  if (new RegExp(`${escapeRe(name)}(?![\\w.-])`).test(text)) return true;
  const cut = text.endsWith('…') ? text.slice(text.lastIndexOf(root), -1) : '';
  if (cut.length <= root.length || !cut.startsWith(root) || !name.startsWith(cut)) return false;
  return !others.map(nameOf).some((other) => other !== name && other.startsWith(cut));
}

/**
 * MERGE-BUSY-REST-1: does a word of the command, read from the run's folder `cwd`, lead into the worktree: a relative path,
 * a junction, an 8.3 short name or the \\?\ prefix? Both sides are resolved by lib/pathKey.js key; a path that does not
 * exist is compared as text. A cut last word counts by commandNames' rule. A network path is not looked up (it can hang).
 */
function commandLeadsTo(command, cwd, wtPath, others = []) {
  const PK = require('./pathKey.js');
  const text = String(command ?? '');
  const tree = PK.key(wtPath);
  const quoted = [...text.matchAll(/"([^"]*)(?:"|$)|'([^']*)(?:'|$)/g)].map((m) => m[1] ?? m[2]);
  for (const raw of new Set([...quoted, ...text.split(/[\s"'`;|&<>()=]+/)])) {
    const cut = raw.endsWith('…') && text.endsWith(raw);
    const word = (cut ? raw.slice(0, -1) : raw).replace(/^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/, '');
    if (!word || /^(?:-|[\\/]{2})/.test(word) || (typeof cwd !== 'string' && !path.isAbsolute(word))) continue;
    for (const p of PK.localPaths(word, cwd ?? path.parse(word).root)) {
      const at = PK.key(p);
      if (at === tree || at.startsWith(`${tree}/`)) return true;
      if (!cut || /(?:^|[\\/])\.{0,2}$/.test(word)) continue;
      const start = `${PK.key(path.dirname(p)).replace(/\/$/, '')}/${PK.key(path.basename(p), { real: false }).split('/').pop()}`;
      const fits = (key) => key.startsWith(start) && !key.slice(start.length).includes('/');
      if (fits(tree) && !others.map((o) => PK.key(o)).some((o) => o !== tree && fits(o))) return true;
    }
  }
  return false;
}

/**
 * WT-BUSY-1: why a live run of the gate queue still needs this worktree, or null. A run needs it when it was started in
 * it (cwd), its command names it, or it is a run of the task whose branch the worktree has. Only the queue's own live
 * rows count (pid and heartbeat, lib/gateQueue.js), so a dead run never keeps a folder. Reads files only, never waits.
 * `others`: the paths of the project's other worktrees, when the caller knows them (commandNames); without them a cut
 * name that may be this worktree keeps it. `rows` and `cfg` are for the tests.
 */
function busyRun(wtPath, { branch = null, cfg = undefined, rows = null, others = [] } = {}) {
  let c = cfg;
  if (c === undefined) {
    try {
      c = require('./queueConfig.js').config();
    } catch {
      c = {}; // error-ignored: no config, the defaults of the gate queue
    }
  }
  const track = require('./timeLogRows.js').trackFromBranch(branch, c?.branchPrefix ?? 'queue/');
  const project = c?.projectName ?? (c?.root ? path.basename(c.root) : null);
  const run = (rows ?? liveRuns(c)).find((r) => {
    if (!r?.pid || r.pid === process.pid) return false; // the caller's own row is no reason
    if (typeof r.cwd === 'string' && within(r.cwd, wtPath)) return true;
    // `worktrees`: the paths of the whole command (cli/heavy.mjs worktreePaths); `command` is cut.
    const named = [r.command, ...(Array.isArray(r.worktrees) ? r.worktrees : [])];
    if (named.some((c) => commandNames(c, wtPath, others)) || (!!track && r.track === track && r.project === project)) return true;
    return commandLeadsTo(r.command, r.cwd, wtPath, others);
  });
  return run ? `a live ${run.kind ?? 'test'} run (pid ${run.pid}) still uses it; the next sweep after the run removes it` : null;
}

/** `git worktree list --porcelain` as objects: { path, head, branch, locked, detached, prunable, bare }. */
function parseWorktrees(text) {
  const out = [];
  let cur = null;
  for (const l of String(text).split(/\r?\n/)) {
    if (l.startsWith('worktree ')) {
      cur = { path: path.resolve(l.slice(9)), head: null, branch: null, locked: false, detached: false, prunable: false, bare: false };
      out.push(cur);
    } else if (!cur) continue;
    else if (l.startsWith('HEAD ')) cur.head = l.slice(5);
    else if (l.startsWith('branch ')) cur.branch = l.slice(7).replace(/^refs\/heads\//, '');
    else if (l === 'detached') cur.detached = true;
    else if (l === 'bare') cur.bare = true;
    else if (l === 'locked' || l.startsWith('locked ')) {
      cur.locked = true;
      cur.lockReason = l.slice(7);
    }
    else if (l === 'prunable' || l.startsWith('prunable ')) cur.prunable = true;
  }
  return out;
}

/** 'link' (a symlink or a junction: Node reports both as a symbolic link), 'folder', 'file' or 'missing'. Never follows. */
function linkType(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    return 'missing';
  }
  if (st.isSymbolicLink()) return 'link';
  return st.isDirectory() ? 'folder' : 'file';
}

/**
 * Every link inside `root` (junction or symlink), never followed, as paths relative to root with '/'. Unreadable
 * folders are listed too (unknown counts as unsafe). `skip` holds relative paths that are allowed (the shared links).
 */
function linksInside(root, skip = []) {
  const allowed = new Set(skip.map((s) => s.toLowerCase()));
  const links = [];
  const unreadable = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      unreadable.push(`${path.relative(root, dir) || '.'} (${e.code})`);
      continue;
    }
    for (const name of names) {
      const p = path.join(dir, name);
      const t = linkType(p);
      if (t === 'link') {
        const rel = path.relative(root, p).split(path.sep).join('/');
        if (!allowed.has(rel.toLowerCase())) links.push(rel);
      } else if (t === 'folder') stack.push(p);
    }
  }
  return { links, unreadable };
}

/** Tool caches a test or build run writes into node_modules when the link is missing (vitest/vite, babel and friends). */
const CACHE_ONLY = new Set(['.vite', '.vite-temp', '.vitest', '.cache']);

/**
 * CLEANUP-1: a real folder where a shared link belongs that holds nothing but tool caches (CACHE_ONLY) and no link at
 * any depth (never followed). On 13.12, 14 of 30 worktrees were kept for ever as "node_modules is not a link" because a
 * vitest run had made node_modules/.vite after the link was gone. Such a folder is no installed package tree: it is
 * deleted with the worktree. Anything else in it (a package, a link, an unreadable folder) keeps the old refusal.
 * B7-TIDY-SWEEP-SAFE: the one rule for tidy (removeFolderSafely) and the sweep (cleanup-worktree.mjs re-exports it).
 */
function cacheOnlyFolder(p) {
  let names;
  try {
    if (linkType(p) !== 'folder') return false;
    names = fs.readdirSync(p);
  } catch {
    return false;
  }
  if (!names.every((n) => CACHE_ONLY.has(n))) return false;
  const stack = names.map((n) => path.join(p, n));
  while (stack.length) {
    const q = stack.pop();
    let st;
    try {
      st = fs.lstatSync(q);
    } catch {
      return false;
    }
    if (st.isSymbolicLink()) return false;
    if (!st.isDirectory()) continue;
    try {
      for (const n of fs.readdirSync(q)) stack.push(path.join(q, n));
    } catch {
      return false;
    }
  }
  return true;
}

/** The size of a folder in bytes, never following links. `capped` when the walk stopped at SIZE_CAP entries. */
function folderSize(root, cap = SIZE_CAP) {
  let bytes = 0;
  let seen = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (++seen > cap) return { bytes, capped: true };
      let st;
      try {
        st = fs.lstatSync(path.join(dir, name));
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(path.join(dir, name));
      else bytes += st.size;
    }
  }
  return { bytes, capped: false };
}

/** "2.4 GB", "18 MB", "512 KB", "0 B". */
function sizeText(bytes, capped = false) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Math.max(0, Number(bytes) || 0);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const n = i === 0 ? String(Math.round(v)) : v >= 10 ? String(Math.round(v)) : v.toFixed(1);
  return `${capped ? 'at least ' : ''}${n} ${units[i]}`;
}

/** The gitdir of a linked worktree (its .git file), or null. */
function gitdirOf(wt) {
  try {
    const m = fs.readFileSync(path.join(wt, '.git'), 'utf8').match(/^gitdir:\s*(.+)$/m);
    return m ? path.resolve(wt, m[1].trim()) : null;
  } catch {
    return null;
  }
}

/** TIDY-STALE-1: the most entries the age walk reads before it falls back to the folder's own mtime. */
const AGE_WALK_CAP = 50_000;

/**
 * Last activity: the worktree's HEAD and logs/HEAD (checkout and commit) and the newest FILE in it outside .git and
 * any link (the shared node_modules junction and every other junction or symlink are never entered). Not the index (a
 * plain git status rewrites it, the same rule as cleanup-worktree.mjs lastChangedMs) and not a folder's own mtime:
 * TIDY-STALE-1 (owner 14.12, 20 merged worktrees days old kept as "changed recently") found that the folder's mtime moves
 * whenever an entry is added or removed in it: prepare-track making its node_modules junction, a sweep that removed the
 * junction and then kept the folder, a deleted temp file. None of those is work in the worktree.
 * `since` (ms): stop at the first file at or after it (the caller only asks "newer than since?"). Over AGE_WALK_CAP
 * entries the folder's own mtime counts too (the old rule: on the safe side, it may keep a worktree, never remove one).
 */
function lastChangedMs(wt, { since = Infinity, skip = [], cap = AGE_WALK_CAP } = {}) {
  const gd = gitdirOf(wt);
  let max = 0;
  for (const k of gd ? [path.join(gd, 'HEAD'), path.join(gd, 'logs', 'HEAD')] : []) {
    try {
      max = Math.max(max, fs.statSync(k).mtimeMs);
    } catch {
      // not there
    }
  }
  if (max >= since) return max;
  const skipped = new Set(['.git', ...skip.map((s) => String(s).toLowerCase())]);
  const stack = [wt];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop();
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const p = path.join(dir, name);
      if (skipped.has(path.relative(wt, p).split(path.sep).join('/').toLowerCase())) continue;
      if (++seen > cap) {
        try {
          return Math.max(max, fs.statSync(wt).mtimeMs);
        } catch {
          return max;
        }
      }
      let st;
      try {
        st = fs.lstatSync(p);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(p);
      else if (st.mtimeMs > max) {
        max = st.mtimeMs;
        if (max >= since) return max;
      }
    }
  }
  return max;
}

/** The normalized shared links (relative, '/', no '..' or absolute), node_modules when none are given. */
function sharedLinksOf(list) {
  const src = Array.isArray(list) ? list : ['node_modules'];
  return src
    .map((s) => String(s ?? '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, ''))
    .filter((s) => s && !s.startsWith('/') && !/^[A-Za-z]:/.test(s) && !s.split('/').includes('..'));
}

/** The task (id) whose branch or worktree this is, among the active ones; null when none. */
function activeTaskFor({ branch, wtPath }, tasks, prefix) {
  for (const o of tasks ?? []) {
    if (!o || !ACTIVE.has(o.status)) continue;
    const names = new Set([o.branch, o.id ? `${prefix}${o.id}` : null, o.cloud?.branch].filter(Boolean));
    if (branch && names.has(branch)) return o.id ?? '?';
    if (wtPath && o.worktree && same(o.worktree, wtPath)) return o.id ?? '?';
  }
  return null;
}

/** Branches never deleted, whatever else holds. */
function protectedBranches({ base, production, exclude, mainBranch }) {
  return new Set([base, production, mainBranch, ...(Array.isArray(exclude) ? exclude : [])].filter(Boolean));
}

/**
 * TIDY-CANCEL-SAFE-1 (review 18.12 #2 H1): the one "may tidy delete this branch" check every tidy branch delete asks.
 * null when it may, else the reason it is kept. Never a protected branch (keep: protectedBranches), never a branch a
 * worktree has checked out (checkedOut), never one another task that is not done or cancelled names (its branch, its
 * <prefix><id> or its cloud branch; selfId is the task whose branch it is), and only under the queue prefix unless
 * anyPrefix (the branch of a worktree tidy itself just removed, deleted with -d or at a verified squash tip). Pure.
 * @returns {string | null}
 */
function branchKeepReason(branch, { prefix = 'queue/', keep = null, checkedOut = null, tasks = [], selfId = null, anyPrefix = false } = {}) {
  if (!branch || typeof branch !== 'string') return 'no branch';
  if (keep && keep.has(branch)) return 'a protected branch';
  if (!anyPrefix && (!prefix || !branch.startsWith(prefix) || branch.length === prefix.length)) return `outside the queue prefix ${prefix}`;
  if (checkedOut && checkedOut.has(branch)) return 'a worktree has it checked out';
  for (const t of tasks ?? []) {
    if (!t || FINISHED.has(t.status) || (selfId != null && t.id === selfId)) continue;
    if ([t.branch, t.id ? `${prefix}${t.id}` : null, t.cloud?.branch].includes(branch)) return `task ${t.id ?? '?'} (${t.status ?? '?'}) uses it`;
  }
  return null;
}

/**
 * The first reason a worktree stays, cheapest facts first, or null when it can be removed. Pure: every fact is given.
 * Facts: isMain, isCurrent, missing, locked, baseCheckedOut, activeTask, merged, recent, dirty (count, or -1 unknown).
 */
function keepReason(f) {
  if (f.isMain) return 'the main checkout';
  if (f.isCurrent) return 'the command runs in it';
  if (f.missing) return 'the folder is gone (git worktree prune clears the record)';
  if (f.locked) return f.lockNote ? `locked: ${f.lockNote}` : 'locked';
  if (f.baseCheckedOut) return 'has the base branch checked out';
  if (f.activeTask) return `used by the active task ${f.activeTask}`;
  if (!f.merged) return 'not merged';
  if (typeof f.dirty !== 'number' || f.dirty < 0) return 'unknown state (git status failed)';
  if (f.dirty > 0) return `uncommitted changes (${f.dirty})${f.dataOnly ? ', only data or log files' : ''}`;
  if (f.recent) return 'changed recently (below tidy.minAgeHours)';
  return null;
}

/**
 * The read-only picture. o: { main, base, prefix = 'queue/', tasks = [], cwd = process.cwd(), sizes = true,
 * minAgeHours = 3, sharedLinks, production, exclude, dataFolder, stateTasks = tasks, now = Date.now() }.
 * Returns { worktrees, branches, demos, cleanCopies, stateFiles, totals }.
 */
function scan(o) {
  const main = o.main;
  const base = o.base ?? 'main';
  const prefix = o.prefix ?? 'queue/';
  const cwd = o.cwd ?? process.cwd();
  const sizes = o.sizes === 'removable' ? 'removable' : o.sizes !== false;
  const minAgeHours = Number.isFinite(Number(o.minAgeHours)) ? Number(o.minAgeHours) : 3;
  const now = o.now ?? Date.now();
  const sharedLinks = sharedLinksOf(o.sharedLinks);
  const git = gitIn(main);
  // BOARD-SETTINGS-FAST-1: callers running scan() + idleAgentWorktrees() back-to-back can pass `sharedFacts`
  // to reuse `git worktree list` and ancestry/squash lookups without changing unlockAgentLocked or age rules.
  const shared = o.sharedFacts && typeof o.sharedFacts === 'object' ? o.sharedFacts : null;
  let listed;
  if (shared && Array.isArray(shared.listed)) {
    listed = shared.listed;
  } else {
    const list = git(['-c', 'core.quotepath=off', 'worktree', 'list', '--porcelain']);
    if (!list.ok) throw new Error(`git worktree list failed: ${list.error}`);
    listed = parseWorktrees(list.out).filter((w) => !w.bare);
    if (shared) shared.listed = listed;
  }
  // TIDY-FAST-1: `only` (one target path) inspects the main checkout and that worktree, not every worktree in the
  // repo (git status and merge-base per worktree made tidy --execute O(N^2) over 100+ worktrees).
  // onlyBranch (tidyBranch): the main checkout and the worktrees with that branch, so tidy.afterMerge does not probe
  // every worktree after each merge (audit 11.12).
  const all = o.only
    ? listed.filter((w, i) => i === 0 || same(w.path, o.only))
    : o.onlyBranch
      ? listed.filter((w, i) => i === 0 || w.branch === o.onlyBranch)
      : listed;
  // TIDY-FAST-1: untracked files that never block removal of a merged worktree (a track's own report).
  const ignoreUntracked = new Set((o.ignoreUntracked ?? IGNORE_UNTRACKED).map((x) => String(x).replace(/\\/g, '/')));
  const mainPath = all[0]?.path ?? main;
  // CANCEL-BRANCH-1: the data folder as a path inside a checkout (null when it lives outside the repo).
  const dataRelRaw = o.dataFolder ? path.relative(canonical(mainPath), canonical(o.dataFolder)).replace(/\\/g, '/') : '';
  const dataRel = dataRelRaw && !dataRelRaw.startsWith('..') && !path.isAbsolute(dataRelRaw) ? dataRelRaw : null;
  const mainBranch = all[0]?.branch ?? null;
  const keep = protectedBranches({ base, production: o.production, exclude: o.exclude, mainBranch });
  const ancestorCache = shared ? (shared.ancestorCache ??= new Map()) : null;
  const isAncestor = (rev) => {
    if (!rev) return false;
    const key = `${base}\0${rev}`;
    if (ancestorCache?.has(key)) return ancestorCache.get(key);
    const ok = git(['merge-base', '--is-ancestor', rev, base]).ok;
    ancestorCache?.set(key, ok);
    return ok;
  };
  // GITFLOW-2B: a squash-merged tip (merge.strategy squash) counts as merged; the config is read once, on first need.
  let squashCfg;
  const cfgOf = () => {
    if (squashCfg === undefined) {
      try {
        squashCfg = o.config !== undefined ? o.config : require('./queueConfig.js').config();
      } catch {
        squashCfg = null; // error-ignored: no config, the default merge strategy, so nothing counts as squashed
      }
    }
    return squashCfg;
  };
  const squashCache = shared ? (shared.squashCache ??= new Map()) : null;
  // A pull request merged on GitHub (task.pr): exactly the head GitHub merged counts as merged, whatever the merge button
  // did to its commits. A tip that moved after it is not in the set, so its branch and worktree stay.
  const prHeads = new Set((o.tasks ?? []).filter((t) => t?.pr?.state === 'merged' && t.pr.head).map((t) => t.pr.head));
  const squashed = (rev) => {
    if (!rev) return false;
    if (prHeads.has(rev)) return true;
    const key = `${base}\0${rev}`;
    if (squashCache?.has(key)) return squashCache.get(key);
    const ok = squashMergedIn(git, rev, base, { cfg: cfgOf() });
    squashCache?.set(key, ok);
    return ok;
  };
  // TIDY-LOCK-1: the agent transcripts' times, read once and only when an agent lock may be lifted.
  let transcripts = null;
  const transcriptMsOf = (id) => {
    if (!transcripts) transcripts = agentTranscriptTimes(o.transcriptsDir === undefined ? defaultTranscriptsDir(main) : o.transcriptsDir);
    return transcripts.get(id) ?? null;
  };

  const worktrees = all.map((w, i) => {
    const isMain = i === 0 || same(w.path, mainPath);
    const missing = w.prunable || !fs.existsSync(w.path);
    const unlock =
      !isMain && w.locked && o.unlockAgentLocked && isAgentLock(w.lockReason)
        ? canUnlockAgentLock({
            lockReason: w.lockReason,
            branch: w.branch,
            wtPath: w.path,
            tasks: o.tasks,
            prefix,
            transcriptMs: transcriptMsOf(agentFromLockReason(w.lockReason)),
            now,
            minAgeHours: o.agentMinAgeHours ?? AGENT_MIN_AGE_HOURS,
          })
        : null;
    const ancestor = isMain ? null : isAncestor(w.head);
    const squashTip = isMain || ancestor ? null : squashed(w.head) ? w.head : null;
    const f = {
      path: w.path,
      branch: w.branch,
      head: w.head,
      isMain,
      isCurrent: !isMain && !missing && within(cwd, w.path),
      missing,
      // TIDY-LOCK-1: Claude Code locks an agent's worktree ("claude agent agent-<id> (pid N)") and never unlocks it; with
      // unlockAgentLocked that lock alone no longer keeps a merged, clean worktree no active task uses. A manual lock does.
      // canUnlockAgentLock refuses an active task's agent and a transcript changed below agentMinAgeHours (default 3).
      locked: w.locked && !unlock?.ok,
      lockNote: unlock && !unlock.ok ? unlock.reason : null,
      agentLock: w.locked && isAgentLock(w.lockReason) ? w.lockReason : null,
      baseCheckedOut: !!w.branch && keep.has(w.branch),
      activeTask: isMain ? null : activeTaskFor({ branch: w.branch, wtPath: w.path }, o.tasks, prefix),
      merged: isMain ? null : ancestor || !!squashTip,
      // GITFLOW-2B: the tip a squash merge holds (merged only by its Queue-Tip trailer), so its branch goes with -D.
      squashTip,
      dirty: null,
      recent: false,
      bytes: 0,
      capped: false,
    };
    // TIDY-AUTO: lazyStatus (the sweep after a merge) asks git status only of a worktree every other rule lets go, so a
    // sweep over 150 worktrees pays one status per candidate, not one per worktree. The reason is the same either way.
    // (recent is checked after dirty in keepReason, so a recent worktree still gets its status: same reason.)
    if (!isMain && !missing && o.lazyStatus) {
      const other = keepReason({ ...f, dirty: 0, recent: false });
      if (other !== null) {
        f.reason = other;
        f.removable = false;
        return f;
      }
    }
    if (!isMain && !missing) {
      const s = gitIn(w.path)(['status', '--porcelain']);
      // Only an untracked line (`?? <path>`) on the allowlist is left out, and only on a merged worktree; a tracked
      // change or any other untracked file still counts.
      const harmless = (l) => f.merged && l.startsWith('?? ') && ignoreUntracked.has(l.slice(3).trim().replace(/^"|"$/g, ''));
      const changed = s.ok ? s.out.split('\n').filter(Boolean).filter((l) => !harmless(l)) : null;
      f.dirty = changed ? changed.length : -1;
      // CANCEL-BRANCH-1: a merged worktree whose only changes are data or log files is named as such (still kept).
      f.dataOnly = !!changed && changed.length > 0 && f.merged === true && changed.every((l) => isDataOrLogPath(statusPath(l), dataRel));
      // TIDY-STALE-1: the age walk only for a worktree every other rule lets go (recent is the last reason in keepReason,
      // so the reason is the same), and it stops at the first file inside the age window.
      if (minAgeHours > 0 && keepReason({ ...f, recent: false }) === null) {
        const since = now - minAgeHours * 3600e3;
        f.recent = lastChangedMs(w.path, { since, skip: sharedLinks }) >= since;
      }
    }
    f.reason = keepReason(f);
    f.removable = f.reason === null;
    // sizes 'removable' (doctor, the board): only what tidy --execute would remove is walked.
    if (sizes && !isMain && !missing && (sizes !== 'removable' || f.removable)) Object.assign(f, folderSize(w.path));
    return f;
  });

  // TIDY-CANCEL-SAFE-1 (L1): onlyBranch (tidyBranch) reads only the worktrees too, so it skips the branch lists below.
  if (o.only || o.onlyBranch) {
    const removable = worktrees.filter((w) => w.removable);
    return { worktrees, branches: [], demos: [], cleanCopies: null, totals: { worktrees: removable.length, worktreeBytes: 0, capped: false, branches: 0, demos: 0, demoBytes: 0 } };
  }

  // Branches with the prefix, merged, with no worktree, of no active task.
  const checkedOut = new Set(all.map((w) => w.branch).filter(Boolean));
  const merged = git(['branch', '--format=%(refname:short)', '--merged', base, '--list', `${prefix}*`]);
  const branches = (merged.ok ? merged.out.split('\n').map((s) => s.trim()).filter(Boolean) : [])
    .filter((b) => !branchKeepReason(b, { prefix, keep, checkedOut, tasks: o.tasks }))
    .map((name) => ({ name }));
  // GITFLOW-2B: under merge.strategy squash, also the unmerged ones whose tip a squash commit on the base holds; and those
  // whose tip a pull request merged.
  if (prHeads.size || require('./batchMerge.js').mergeStrategyOf(cfgOf()) === 'squash') {
    const rest = git(['branch', '--format=%(refname:short)|%(objectname)', '--no-merged', base, '--list', `${prefix}*`]);
    for (const line of rest.ok ? rest.out.split('\n') : []) {
      const [name, tip] = line.trim().split('|');
      if (!name || !tip || branchKeepReason(name, { prefix, keep, checkedOut, tasks: o.tasks })) continue;
      if (squashed(tip)) branches.push({ name, squashTip: tip });
    }
  }

  // CANCEL-BRANCH-1 (o.finished, `ravenseat tidy`): the branches of done and cancelled tasks that still exist and are not
  // in the merged list. Every commit on the base as a patch: removable (force, git branch -D); else kept and listed.
  const finishedKept = [];
  if (o.finished) {
    const run = (args) => {
      const r = git(args);
      return r.ok ? r.out : null;
    };
    const existing = git(['branch', '--format=%(refname:short)', '--list', `${prefix}*`]);
    const exists = new Set(existing.ok ? existing.out.split('\n').map((s) => s.trim()).filter(Boolean) : []);
    const listed = new Set(branches.map((b) => b.name));
    for (const t of o.stateTasks ?? o.tasks ?? []) {
      if (!t || !FINISHED.has(t.status)) continue;
      const name = typeof t.branch === 'string' && t.branch ? t.branch : t.id ? `${prefix}${t.id}` : null;
      if (!name || !exists.has(name) || listed.has(name) || branchKeepReason(name, { prefix, keep, tasks: o.tasks, selfId: t.id ?? null })) continue;
      listed.add(name);
      // M3: the tip the verdict judged; execute deletes with -D only while the branch is still there.
      const tip = run(['rev-parse', '--verify', '-q', `refs/heads/${name}`]);
      const v = finishedBranchVerdict({ branch: name, base, run, inWorktree: checkedOut.has(name) });
      if (v.action === 'delete') branches.push({ name, force: v.flag === '-D', ...(v.flag === '-D' ? { tip } : {}), why: `${t.status} task ${t.id}: ${v.why}` });
      else if (v.action === 'keep' && v.unique > 0) finishedKept.push({ name, task: t.id ?? null, status: t.status, unique: v.unique });
    }
  }

  // Demo folders next to the worktrees (their parent folders), never a worktree themselves.
  const parents = new Map();
  for (const w of all.slice(1)) parents.set(canonical(path.dirname(w.path)).toLowerCase(), path.dirname(w.path));
  const known = new Set(all.map((w) => canonical(w.path).toLowerCase()));
  const demos = [];
  for (const dir of parents.values()) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!DEMO_NAME.test(name)) continue;
      const p = path.join(dir, name);
      if (linkType(p) !== 'folder' || known.has(canonical(p).toLowerCase()) || within(cwd, p)) continue;
      demos.push({ path: p, ...(sizes ? folderSize(p) : { bytes: 0, capped: false }) });
    }
  }

  const cleanCopies = cleanCopiesIn(o.dataFolder, { sizes });
  // TIDY-STALE-1: merge-state files of finished tasks and empty lock folders in the data folder. KS-S28 (review KS-S20
  // light#1 L2): judged by o.stateTasks (the queue with its archive: cli/tidy.mjs stateTasks); a caller that passes only
  // o.tasks (the queue) keeps the file of an archived task, which is the safe side (an unknown task's file stays). A
  // scan for one worktree or one branch (only, onlyBranch: tidyWorktree, tidyBranch) never removes state files, so it
  // does not read the data folder for them.
  const stateFiles = o.only || o.onlyBranch ? [] : staleStateFiles({ dataFolder: o.dataFolder, tasks: o.stateTasks ?? o.tasks, now });
  const removable = worktrees.filter((w) => w.removable);
  const totals = {
    worktrees: removable.length,
    worktreeBytes: removable.reduce((n, w) => n + w.bytes, 0),
    capped: removable.some((w) => w.capped),
    branches: branches.length,
    demos: demos.length,
    demoBytes: demos.reduce((n, d) => n + d.bytes, 0),
    stateFiles: stateFiles.length,
  };
  return { worktrees, branches, finishedKept, demos, cleanCopies, stateFiles, totals };
}

/** TIDY-STALE-1: the task statuses whose merge state is over (nothing is left to resume). */
const FINISHED = new Set(['done', 'cancelled']);
/** A merge-state file younger than this stays, whatever its task says (a merge that is writing it now). */
const STATE_MIN_AGE_MS = 10 * 60 * 1000;
/** The data folder's lock folders (lib/queueLock.js and the per-file locks, e.g. gate-evidence.json.lock). */
const LOCK_DIR = /\.(lock|lockState)$/;

/**
 * TIDY-STALE-1 (owner 14.12): what is left over in the data folder, read only.
 *   merge state  merge-state-<id>.json whose task is done or cancelled (in the queue or its archive), older than
 *                STATE_MIN_AGE_MS. A green merge removes its own (lib/mergeLock.js clearState); a merge that stopped keeps
 *                it for --resume, and when the task is closed another way after that (set done, cancel), nobody did.
 *                A task the queue does not know keeps its file: it may still be resumed. The batch key's file
 *                (merge-state---batch.json) goes when every task it landed is done or cancelled (HF2-GATE B2c).
 *   empty lock   a lock folder (*.lock, *.lockState) with nothing in it, older than lockMaxAgeMs (queueLock STALE_AGE_MS,
 *                60 s: the age at which a lock without a readable holder is free anyway). An empty folder is no holder
 *                (queueLock: a holder between mkdir and its token, or a release Windows refused); removing it is what
 *                the next taker would do.
 * @returns {{ kind: 'merge state'|'empty lock', path: string, name: string, why: string }[]}
 */
function staleStateFiles({ dataFolder, tasks = [], now = Date.now(), lockMaxAgeMs = null } = {}) {
  if (!dataFolder) return [];
  let names;
  try {
    names = fs.readdirSync(dataFolder);
  } catch {
    return [];
  }
  const maxAge = Number.isFinite(lockMaxAgeMs) ? lockMaxAgeMs : require('./queueLock.js').STALE_AGE_MS;
  // The file name keeps only [A-Za-z0-9._-] of the id (lib/mergeLock.js stateFile).
  const fileId = (id) => String(id).replace(/[^A-Za-z0-9._-]/g, '_');
  const status = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) if (t?.id != null) status.set(fileId(t.id), String(t.status ?? ''));
  const out = [];
  for (const name of names) {
    const p = path.join(dataFolder, name);
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      continue;
    }
    const m = /^merge-state-(.+)\.json$/.exec(name);
    if (m && st.isFile() && m[1] === BATCH_STATE_KEY) {
      // HF2-GATE (B2c): a cut-off batch whose every landed task is done or cancelled has nothing left to resume.
      const b = batchStateOf(p, tasks);
      if (b?.stale && now - st.mtimeMs >= STATE_MIN_AGE_MS) out.push({ kind: 'merge state', path: p, name, why: `every task of the cut-off batch is done or cancelled (${b.ids.join(', ')})` });
      continue;
    }
    if (m && st.isFile()) {
      const s = status.get(m[1]);
      if (FINISHED.has(s) && now - st.mtimeMs >= STATE_MIN_AGE_MS) out.push({ kind: 'merge state', path: p, name, why: `task ${m[1]} is ${s}` });
      continue;
    }
    if (LOCK_DIR.test(name) && st.isDirectory() && !st.isSymbolicLink() && now - st.mtimeMs >= maxAge) {
      let inside;
      try {
        inside = fs.readdirSync(p);
      } catch {
        continue;
      }
      if (!inside.length) out.push({ kind: 'empty lock', path: p, name, why: `an empty lock folder, ${Math.round((now - st.mtimeMs) / 1000)} s old` });
    }
  }
  return out;
}

/** The key of the batch merge's state (cli/merge.mjs BATCH_KEY): merge-state---batch.json. */
const BATCH_STATE_KEY = '--batch';

/**
 * HF2-GATE (B2c): a cut-off batch merge's state, read: { file, ids (the landed tasks), left (those not done or
 * cancelled), step (the step it stopped in, or the first one not done), stale (every landed task is done or cancelled:
 * nothing is left to resume) }. Null when there is no such file. A file that does not parse, or names no landed task, is
 * not stale (kept, the safe side: `merge --batch --resume` says what it is). `tasks`: the queue with its archive; an id it
 * does not know counts as left.
 */
function batchStateOf(file, tasks = []) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let s = null;
  try {
    s = JSON.parse(text);
  } catch {
    // error-ignored: a broken file is kept and named
  }
  const ids = Array.isArray(s?.landed) ? s.landed.map((c) => String(c?.id ?? '')).filter(Boolean) : [];
  const status = new Map((Array.isArray(tasks) ? tasks : []).filter((t) => t?.id != null).map((t) => [String(t.id), String(t.status ?? '')]));
  const left = ids.filter((id) => !FINISHED.has(status.get(id)));
  const done = Array.isArray(s?.steps_done) ? s.steps_done : [];
  const plan = Array.isArray(s?.plan) ? s.plan : [];
  const step = s?.stopped?.step ?? s?.current ?? plan.find((x) => !done.includes(x)) ?? null;
  return { file, ids, left, step, stale: ids.length > 0 && left.length === 0 };
}

/**
 * HF2-GATE (B2c): the one line that names a cut-off batch merge and the step that clears it (pulse, tidy, a refused solo
 * merge), or null when there is none. A stale one (batchStateOf) says tidy or the next merge removes it.
 */
function batchStateLine(dataFolder, tasks = [], { cli = 'ravenseat' } = {}) {
  if (!dataFolder) return null;
  const b = batchStateOf(path.join(dataFolder, `merge-state-${BATCH_STATE_KEY}.json`), tasks);
  if (!b) return null;
  if (b.stale) return `BATCH STATE: ${path.basename(b.file)} is left over (every task of the batch, ${b.ids.join(', ')}, is done or cancelled); the next merge or ${cli} tidy --execute removes it.`;
  const skip = b.left.length ? ` (or ${cli} merge --batch --resume --skip <id> to finish without one of them)` : '';
  return (
    `BATCH CUT OFF: a batch merge stopped${b.step ? ` in the step ${b.step}` : ''} with ${b.left.join(', ') || 'its tasks'} not done; ` +
    `every merge waits for it. Next: ${cli} merge --batch --resume${skip}.`
  );
}

/**
 * Removes what staleStateFiles found: a merge-state file with rm, an empty lock folder with a NON-recursive rmdir (it
 * refuses a folder a holder wrote its token into since the scan, so a live lock is never removed).
 * @returns {{ removed: { kind: string, name: string }[], skipped: { kind: string, name: string, reason: string }[] }}
 */
function removeStaleStateFiles(found) {
  const removed = [];
  const skipped = [];
  for (const x of found ?? []) {
    try {
      if (x.kind === 'empty lock') fs.rmdirSync(x.path);
      else fs.rmSync(x.path, { force: true });
      removed.push({ kind: x.kind, name: x.name });
    } catch (e) {
      skipped.push({ kind: x.kind, name: x.name, reason: e.code ?? String(e.message) });
    }
  }
  return { removed, skipped };
}

/**
 * The clean-gate copies (GOS-1, gates.runner clean): <dataFolder>/clean-gate/. This only counts what is there and tidy
 * never deletes it: whether a copy is stale needs its pid and age rules, which lib/gateClean.js sweep owns (run by each
 * clean gate run, by doctor and by the cleanup sweep's clean-gate rule).
 */
function cleanCopiesIn(dataFolder, { sizes = true } = {}) {
  const folder = dataFolder ? path.join(dataFolder, 'clean-gate') : null;
  const out = { folder, count: 0, bytes: 0 };
  if (!folder || linkType(folder) !== 'folder') return out;
  try {
    const names = fs.readdirSync(folder);
    out.count = names.length;
    if (sizes) out.bytes = folderSize(folder).bytes;
  } catch {
    // unreadable: counted as none
  }
  return out;
}

/** Counts the entries of each link's target, to prove afterwards that nothing followed a link. */
function targetCounts(root, rels) {
  const out = {};
  for (const rel of rels) {
    const p = path.join(root, ...rel.split('/'));
    if (linkType(p) !== 'link') continue;
    try {
      const target = fs.realpathSync.native(p);
      out[target] = fs.readdirSync(target).length;
    } catch {
      out[p] = -1; // a dangling link: nothing to follow
    }
  }
  return out;
}
const countsChanged = (before) =>
  Object.entries(before).some(([t, n]) => {
    if (n < 0) return false;
    try {
      return fs.readdirSync(t).length !== n;
    } catch {
      return true;
    }
  });

/** Removes ONLY the link, never its target, and refuses anything that is not a link (cleanup-worktree.mjs removeLinkOnly). */
function removeLinkOnly(p) {
  if (linkType(p) !== 'link') throw new Error(`${p} is not a link`);
  try {
    fs.unlinkSync(p);
  } catch (e) {
    if (!WIN || !['EPERM', 'EISDIR', 'EACCES'].includes(e.code)) throw e;
    fs.rmdirSync(p); // never recursive: removes the junction itself, like `cmd /c rmdir <junction>`
  }
  if (linkType(p) !== 'missing') throw new Error(`the link ${p} is still there`);
}

/**
 * Removes one folder by the link rules: the shared links as links, then any other link inside stops it (named), then
 * the folder. Returns { status: 'removed' | 'skipped' | 'error', reason }.
 */
/** TIDY-LOCK-1: the lock Claude Code puts on a subagent's worktree, "claude agent agent-<id> (pid N)"; never a manual one. */
const AGENT_LOCK = /^claude agent agent-([0-9a-z]+)\b/i;
/** TIDY-LOCK-1: an agent whose transcript changed within this many hours may still run, so its lock stays. */
const AGENT_MIN_AGE_HOURS = 3;

/** The agent id (lower case, without "agent-") of a Claude Code agent lock, or null for any other lock (a manual one). */
function agentFromLockReason(reason) {
  const m = AGENT_LOCK.exec(String(reason ?? '').trim());
  return m ? m[1].toLowerCase() : null;
}

function isAgentLock(reason) {
  return agentFromLockReason(reason) !== null;
}

/**
 * The active task whose own fields name the agent, or null: an attempt's session_id (the agent id, lib/logic/attempt.js),
 * or agent-<id> in its agent, worktree or branch.
 */
function activeTaskOfAgent(agentId, tasks) {
  const needle = `agent-${agentId}`;
  for (const o of tasks ?? []) {
    if (!o || !ACTIVE.has(o.status)) continue;
    const sessions = Array.isArray(o.attempts) ? o.attempts.map((x) => x?.session_id) : [];
    const fields = [o.agent, ...sessions, o.worktree, o.branch, o.cloud?.branch].filter((x) => typeof x === 'string');
    if (fields.some((x) => x.toLowerCase() === agentId || x.toLowerCase().includes(needle))) return o.id ?? '?';
  }
  return null;
}

/**
 * TIDY-LOCK-1 (HMS KO-RYDD-AUTO parity): may this lock be lifted? Pure apart from activeTaskFor's path compare. Refuses
 * a lock that is not Claude Code's agent lock (a manual lock always stays), an agent or branch/worktree an active task
 * uses (running, review, picked, external), and an agent whose transcript changed within minAgeHours (default 3: it may
 * still run). transcriptMs: the transcript's mtime, or null when none was found (then the worktree's own age rule is
 * the guard). Returns { ok, agentId, reason }.
 */
function canUnlockAgentLock({ lockReason, branch = null, wtPath = null, tasks = [], prefix = 'queue/', transcriptMs = null, now = Date.now(), minAgeHours = AGENT_MIN_AGE_HOURS } = {}) {
  const agentId = agentFromLockReason(lockReason);
  if (!agentId) return { ok: false, agentId: null, reason: 'a manual lock (not a Claude Code agent lock)' };
  const byAgent = activeTaskOfAgent(agentId, tasks);
  if (byAgent) return { ok: false, agentId, reason: `the agent belongs to the active task ${byAgent}` };
  const byTree = activeTaskFor({ branch, wtPath }, tasks, prefix);
  if (byTree) return { ok: false, agentId, reason: `used by the active task ${byTree}` };
  const hours = Number.isFinite(Number(minAgeHours)) ? Math.max(0, Number(minAgeHours)) : AGENT_MIN_AGE_HOURS;
  if (hours > 0 && Number.isFinite(transcriptMs) && transcriptMs > 0 && now - transcriptMs < hours * 3600e3)
    return { ok: false, agentId, reason: `the agent's transcript changed within ${hours} h (it may still run)` };
  return { ok: true, agentId, reason: 'a Claude Code agent lock with no live agent' };
}

/**
 * The mtime of each agent transcript under a transcripts folder (<dir>/<session>/subagents/agent-<id>.jsonl), read
 * once per scan: one readdir per session. Missing folder: an empty map.
 */
function agentTranscriptTimes(dir) {
  const out = new Map();
  if (!dir) return out;
  let TR;
  try {
    TR = require('./clients/claude/transcript.js');
  } catch {
    return out; // error-ignored: no transcript client, so no transcript facts (the worktree age rule still holds)
  }
  let sessions = [];
  try {
    sessions = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return out; // error-ignored: no transcripts folder
  }
  for (const s of sessions)
    for (const { agent, file } of TR.listSubagents(dir, s.name)) {
      try {
        const ms = fs.statSync(file).mtimeMs;
        const id = String(agent).toLowerCase();
        if (!out.has(id) || out.get(id) < ms) out.set(id, ms);
      } catch {
        // error-ignored: a transcript that vanished
      }
    }
  return out;
}

/** The transcripts folder of the main tree (the client's rule), or null. */
function defaultTranscriptsDir(main) {
  try {
    return require('./clients/claude/transcript.js').transcriptsDir(main);
  } catch {
    return null; // error-ignored: no client
  }
}

/**
 * Removes one worktree's folder by the tidy rules. TIDY-LOCK-1: a worktree whose only keep reason was its agent lock
 * (scan with unlockAgentLocked) is unlocked first, so git worktree prune clears its record, and locked again with the
 * original reason when the removal does not go through.
 */
function removeWorktreeFolder(w, o) {
  const busy = busyRun(w.path, { branch: w.branch }); // WT-BUSY-1
  if (busy) return { status: 'kept', reason: busy };
  const unlock = !!(w.agentLock && !w.locked && o.unlockAgentLocked);
  const git = gitIn(o.main);
  if (unlock) {
    const u = git(['worktree', 'unlock', w.path]);
    if (!u.ok) return { status: 'kept', reason: `git worktree unlock failed: ${String(u.error).split('\n')[0]}` };
  }
  const r = removeFolderSafely(w.path, o.sharedLinks, { rename: o.renameImpl, remove: o.removeImpl });
  // Locked again only when the folder is still there whole (removeFolderSafely moves it aside before it deletes a file,
  // so a folder at w.path after a refusal is the untouched worktree, never a half-deleted one).
  if (unlock && r.status !== 'removed' && fs.existsSync(w.path) && fs.existsSync(path.join(w.path, '.git')))
    git(['worktree', 'lock', '--reason', w.agentLock, w.path]);
  return r;
}

/** B7-TIDY-SWEEP-SAFE: the sibling a folder is moved to before it is deleted (same parent, so a rename, never a copy). */
function asideName(folder) {
  return path.join(path.dirname(folder), `.${path.basename(folder)}.tidy-${process.pid}-${Date.now().toString(36)}`);
}

/**
 * Removes one folder by the link rules: the shared links as links, then any other link inside stops it (named), then
 * the folder. Returns { status: 'removed' | 'skipped' | 'error', reason, leftover? }.
 * B7-TIDY-SWEEP-SAFE (audit bolk 7, 2.5): the folder is first RENAMED to a sibling (asideName). On Windows a file held
 * open (EBUSY, EPERM) makes that rename fail before one file is gone, so the worktree stays whole where it was; a
 * recursive delete in place instead removed .git and the tracked files, then stopped, and left a half folder that read as
 * "uncommitted changes" for ever. Every later refusal moves the folder back. A delete that stops part way leaves only
 * the sibling (named in `leftover`); the worktree's own path is gone, so git worktree prune clears its record.
 * io (tests): { rename = fs.renameSync, remove = fs.rmSync }.
 */
function removeFolderSafely(folder, sharedLinks, io = {}) {
  const rename = io.rename ?? fs.renameSync;
  const remove = io.remove ?? fs.rmSync;
  const rels = sharedLinksOf(sharedLinks);
  // Looked at before anything is touched as well, so a folder that will be skipped is left exactly as it was.
  const first = linksInside(folder, rels);
  if (first.links.length) return { status: 'skipped', reason: `has another link inside: ${first.links.slice(0, 3).join(', ')}` };
  if (first.unreadable.length) return { status: 'skipped', reason: `could not read ${first.unreadable.slice(0, 3).join(', ')}` };
  for (const rel of rels) {
    const p = path.join(folder, ...rel.split('/'));
    const t = linkType(p);
    // A real node_modules with only tool caches (CLEANUP-1) goes with the folder; anything else stays.
    if (t === 'file' || (t === 'folder' && !cacheOnlyFolder(p))) return { status: 'skipped', reason: `${rel} is a real folder, not a link` };
  }
  const aside = asideName(folder);
  try {
    rename(folder, aside);
  } catch (e) {
    return { status: 'skipped', reason: `the folder is in use (${e?.code ?? e?.message ?? e}: a program holds a file in it); nothing was deleted` };
  }
  /** Puts the folder back after a refusal; when that fails too, the reason says where it is. */
  const back = (r) => {
    try {
      rename(aside, folder);
      return r;
    } catch (e) {
      return { ...r, reason: `${r.reason}; it could not be moved back (${e?.code ?? e?.message ?? e}) and is at ${aside}`, leftover: aside };
    }
  };
  const before = targetCounts(aside, rels);
  for (const rel of rels) {
    const p = path.join(aside, ...rel.split('/'));
    if (linkType(p) !== 'link') continue;
    try {
      removeLinkOnly(p);
    } catch (e) {
      return back({ status: 'skipped', reason: `could not remove the link ${rel}: ${e.message}` });
    }
  }
  if (countsChanged(before)) return back({ status: 'error', reason: 'a link target changed while its link was removed; stopped' });
  // The check after the links are gone (the owner's order): any link left means the folder stays.
  const after = linksInside(aside, []);
  if (after.links.length) return back({ status: 'skipped', reason: `has another link inside: ${after.links.slice(0, 3).join(', ')}` });
  if (after.unreadable.length) return back({ status: 'skipped', reason: `could not read ${after.unreadable.slice(0, 3).join(', ')}` });
  try {
    // No link is left inside, so nothing here can be followed. No shell.
    remove(aside, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    // checked below
  }
  if (countsChanged(before)) return { status: 'error', reason: 'a link target changed during the delete; stopped' };
  if (fs.existsSync(aside))
    return { status: 'removed', reason: `removed; a part is left in ${aside} (a file held open by a program?)`, leftover: aside };
  return { status: 'removed', reason: 'removed' };
}

/**
 * KS-S30 (general-RV1, TIDY-LOCK-1 review L2): the worktrees the background sweep may take: under the main checkout's
 * .claude/worktrees/, or on a queue branch (prefix) or a Claude Code agent branch (worktree-agent-*), or held by an agent
 * lock. A zero-commit worktree counts as merged (its HEAD is a base commit), and git status does not list ignored files,
 * so a hand-made worktree elsewhere (its .env) is never the sweep's to delete; tidy --execute still lists and takes it.
 * Returns a predicate over scan() worktrees.
 */
function madeByQueue(mainPath, prefix) {
  const agentsHome = mainPath ? path.join(mainPath, '.claude', 'worktrees') : null;
  return (w) =>
    Boolean(w.agentLock) ||
    (typeof w.branch === 'string' && (w.branch.startsWith(prefix) || w.branch.startsWith('worktree-agent-'))) ||
    (agentsHome != null && within(w.path, agentsHome) && !same(w.path, agentsHome));
}

// ---- CANCEL-BRANCH-1: the branch of a done or cancelled task ---------------------------------------------------------
// A cancelled task's queue branch with nothing on it the base lacks only piles up: `set <id> cancelled` deletes it
// (dropCancelledBranch) and `tidy --execute` does the same for every done or cancelled task whose branch still exists
// (scan's `finished` option). Only a branch no worktree uses, and either an ancestor of the base (git branch -d) or one
// whose every commit is on the base as a patch (`git cherry <base> <branch>` shows only "-" lines: git branch -D, since
// -d refuses a cherry-picked branch). A branch with a commit the base lacks stays, listed with the count.

/** `git cherry <base> <branch>` output as counts: the commits ahead, and those whose patch the base lacks ("+"). Pure. */
function cherryCounts(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return { ahead: lines.length, unique: lines.filter((l) => !l.startsWith('-')).length };
}

/**
 * What to do with a finished task's branch. run(args) is git giving stdout, or null when the command failed.
 * inWorktree: true when a worktree has the branch checked out, null when that could not be read (both keep it).
 * @returns {{ action: 'none'|'keep'|'delete', flag?: '-d'|'-D', unique?: number, why: string }}
 */
function finishedBranchVerdict({ branch, base, run, inWorktree }) {
  if (!branch || !base || branch === base || run(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) == null)
    return { action: 'none', why: 'no such branch' };
  if (inWorktree !== false) return { action: 'keep', why: inWorktree ? 'a worktree uses it' : 'its worktrees could not be read' };
  if (run(['merge-base', '--is-ancestor', branch, base]) != null) return { action: 'delete', flag: '-d', unique: 0, why: `no commits ahead of ${base}` };
  const cherry = run(['cherry', base, branch]);
  if (cherry == null) return { action: 'keep', why: 'git cherry failed' };
  const c = cherryCounts(cherry);
  if (c.ahead > 0 && c.unique === 0) return { action: 'delete', flag: '-D', unique: 0, why: `every commit is already on ${base} as a patch` };
  return { action: 'keep', unique: c.unique, why: `unmerged commits: ${c.unique}` };
}

/**
 * `set <id> cancelled`: deletes the task's branch when finishedBranchVerdict allows it, and says so in one line through
 * log. Returns { dropped, verdict, line? }; when nothing is deleted the caller prints its "Left behind" line as before.
 * run(args): git giving stdout or null (cli/context.mjs git).
 */
function dropCancelledBranch({ branch, base, run, log = () => {}, prefix = 'queue/', production = null, exclude = [], tasks = [], selfId = null }) {
  // core.quotepath=off: a worktree path with non-ASCII letters stays readable (gate-23), whatever runner run is.
  const list = run(['-c', 'core.quotepath=off', 'worktree', 'list', '--porcelain']);
  const worktrees = list == null ? null : parseWorktrees(list);
  // M15 (review 18.12): a detached worktree (a PARTIAL track after `git switch --detach`) on one of the branch's
  // commits the base lacks holds the branch too (the same rule as lib/queueGit.js worktreesOfBranch), so the branch is
  // kept and the caller names the worktree in its "Left behind" line.
  const within = (x, y) => run(['merge-base', '--is-ancestor', x, y]) != null;
  const holds = (w) => w.branch === branch || (w.detached && !!w.head && !!branch && within(w.head, branch) && (!base || !within(w.head, base)));
  const inWorktree = worktrees == null ? null : worktrees.some(holds);
  // TIDY-CANCEL-SAFE-1 (review 18.12 #2 H1, owner 18.12 [om-bda5340012e9]): a branch tidy may not delete (outside the
  // prefix, protected, the main checkout's, or named by another open task) is kept with one line; cancel still succeeds.
  const tipOf = () => {
    const t = branch ? run(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) : null;
    return t == null ? null : String(t).trim();
  };
  const tip = tipOf();
  if (tip) {
    const keep = protectedBranches({ base, production, exclude, mainBranch: worktrees?.[0]?.branch ?? null });
    const why = branchKeepReason(branch, { prefix, keep, tasks, selfId });
    if (why) {
      const line = `Kept branch ${branch}: ${why}, so cancel does not delete it.`;
      log(line);
      return { dropped: false, kept: why, verdict: { action: 'keep', why }, line };
    }
  }
  const verdict = finishedBranchVerdict({ branch, base, run, inWorktree });
  if (verdict.action !== 'delete') return { dropped: false, verdict };
  // M3: -D only while the branch is still at the tip the verdict judged.
  if (verdict.flag === '-D' && (!tip || tipOf() !== tip)) return { dropped: false, verdict: { action: 'keep', why: 'the branch moved during the check' } };
  if (run(['branch', verdict.flag, branch]) == null) return { dropped: false, verdict };
  const line = `Deleted branch ${branch} (${verdict.why}; git branch ${verdict.flag}).`;
  log(line);
  return { dropped: true, verdict, line };
}

/** CANCEL-BRANCH-1: a path a worktree's status names that is data or a log (the data folder, *.log, *.jsonl, logs/). Pure. */
function isDataOrLogPath(p, dataRel = null) {
  const s = String(p ?? '').replace(/\\/g, '/').replace(/^"|"$/g, '');
  if (!s) return false;
  if (/\.(log|jsonl)$/i.test(s) || /(^|\/)logs?(\/|$)/i.test(s)) return true;
  return !!dataRel && (s === dataRel || s.startsWith(`${dataRel}/`));
}

/** The path of one `git status --porcelain` line (the new name of a rename). Pure. */
function statusPath(line) {
  const m = /^[ MADRCUT?!]{1,2} (.*)$/.exec(String(line ?? ''));
  const rest = m ? m[1] : '';
  const arrow = rest.indexOf(' -> ');
  return arrow >= 0 ? rest.slice(arrow + 4) : rest;
}

/**
 * Removes the removable worktrees and branches of a scan (scan() is run again first, so the facts are fresh). Each
 * worktree: links, check for other links, folder, git worktree prune, git branch -d. Then the merged branches with no
 * worktree. Returns { removed: [{ kind, name }], skipped: [{ kind, name, reason }], stopped }.
 * o: the scan options plus { demo: false } (true removes the demo folders instead of worktrees and branches).
 */
function execute(o) {
  const picture = scan({ ...o, sizes: false });
  const git = gitIn(o.main);
  const removed = [];
  const skipped = [];
  let stopped = null;
  if (o.demo) {
    for (const d of picture.demos) {
      const r = removeFolderSafely(d.path, o.sharedLinks);
      if (r.status === 'removed') removed.push({ kind: 'demo folder', name: d.path });
      else skipped.push({ kind: 'demo folder', name: d.path, reason: r.reason });
      if (r.status === 'error') {
        stopped = r.reason;
        break;
      }
    }
    return { removed, skipped, stopped };
  }
  const keep = protectedBranches({ base: o.base, production: o.production, exclude: o.exclude, mainBranch: picture.worktrees[0]?.branch });
  const made = o.madeOnly ? madeByQueue(picture.worktrees[0]?.path ?? o.main, o.prefix ?? 'queue/') : null;
  for (const w of picture.worktrees) {
    const name = `${w.path}${w.branch ? ` (${w.branch})` : ''}`;
    if (!w.removable) {
      if (!w.isMain) skipped.push({ kind: 'worktree', name, reason: w.reason });
      continue;
    }
    if (made && !made(w)) {
      skipped.push({ kind: 'worktree', name, reason: 'not made by the queue or an agent (the background sweep leaves it; tidy --execute looks at it)' });
      continue;
    }
    const r = removeWorktreeFolder(w, o);
    if (r.status !== 'removed') {
      skipped.push({ kind: 'worktree', name, reason: r.reason });
      if (r.status === 'error') {
        stopped = r.reason;
        break;
      }
      continue;
    }
    git(['worktree', 'prune']);
    removed.push({ kind: 'worktree', name: w.path, ...(r.leftover ? { leftover: r.leftover } : {}) });
    // cicd-RV71: a delete that stopped part way left the moved-aside sibling; it is named among the kept, never lost.
    if (r.leftover) skipped.push({ kind: 'leftover folder', name: r.leftover, reason: `${r.reason}; delete it by hand once the program that holds the file is closed` });
    const why = w.branch ? branchKeepReason(w.branch, { prefix: o.prefix ?? 'queue/', keep, tasks: o.tasks, anyPrefix: true }) : null;
    if (w.branch && why) skipped.push({ kind: 'branch', name: w.branch, reason: `kept: ${why}` });
    else if (w.branch) {
      const d = deleteBranch(git, w.branch, w.squashTip);
      if (d.ok) removed.push({ kind: 'branch', name: w.branch });
      else skipped.push({ kind: 'branch', name: w.branch, reason: `git branch -d refused: ${d.error.split('\n')[0]}` });
    }
  }
  if (!stopped)
    for (const b of picture.branches) {
      // CANCEL-BRANCH-1: -D only for a finished task's branch whose every commit scan found on the base as a patch.
      // GITFLOW-2B: -D for a squash-merged branch only while it is still at the squashed tip (deleteBranch).
      // TIDY-CANCEL-SAFE-1 (M3): the finished task's -D also only while the branch is at the tip scan judged.
      const flag = b.force || b.squashTip ? '-D' : '-d';
      const d = b.squashTip ? deleteBranch(git, b.name, b.squashTip) : b.force ? forceDeleteAtTip(git, b.name, b.tip) : git(['branch', flag, b.name]);
      if (d.ok) removed.push({ kind: 'branch', name: b.name });
      else skipped.push({ kind: 'branch', name: b.name, reason: `git branch ${flag} refused: ${d.error.split('\n')[0]}` });
    }
  // TIDY-STALE-1: the merge-state files of finished tasks and the empty lock folders (data folder files, no links).
  const s = removeStaleStateFiles(picture.stateFiles);
  removed.push(...s.removed);
  skipped.push(...s.skipped);
  return { removed, skipped, stopped };
}

/**
 * tidy.afterMerge: the worktrees of one merged branch (anywhere on disk) and the branch, by the same rules. Only the
 * worktrees with that branch checked out are looked at; everything else is left alone.
 * TIDY-LOCK-1: o.onlyAgentLocked looks only at the ones Claude Code's agent lock holds (merge-track's own cleanup took
 * the unlocked one already and refuses a locked one), so the merged task's own agent worktree goes by default.
 */
function tidyBranch(branch, o) {
  const picture = scan({ ...o, sizes: false, onlyBranch: branch });
  const git = gitIn(o.main);
  const out = [];
  for (const w of picture.worktrees.filter((x) => x.branch === branch && !x.isMain && (!o.onlyAgentLocked || x.agentLock))) {
    if (!w.removable) {
      out.push(`Tidy: ${w.path} kept: ${w.reason}.`);
      continue;
    }
    const r = removeWorktreeFolder(w, o);
    if (r.status !== 'removed') {
      out.push(`Tidy: ${w.path} kept: ${r.reason}.`);
      continue;
    }
    git(['worktree', 'prune']);
    out.push(`Tidy: ${w.path} removed.`);
  }
  return out;
}

/**
 * TIDY-AUTO: the sweep's marker in the data folder ({ at, done, worktrees, branches, stopped }) and its interval. A
 * constant, not a setting (scope freeze 14.12: no new non-risk settings); o.everyMinutes exists for the tests only.
 */
const SWEEP_MARKER = 'tidy-sweep.json';
const SWEEP_EVERY_MINUTES = 30;

/** true when no sweep ran in the last `everyMinutes` (no marker, or one that does not parse, counts as due). */
function sweepDue(dataFolder, everyMinutes, now = Date.now(), marker = SWEEP_MARKER) {
  if (!dataFolder || everyMinutes <= 0) return true;
  try {
    const at = Date.parse(JSON.parse(fs.readFileSync(path.join(dataFolder, marker), 'utf8')).at);
    return !Number.isFinite(at) || now - at >= everyMinutes * 60e3 || at > now;
  } catch {
    return true;
  }
}

function writeSweepMarker(dataFolder, row, marker = SWEEP_MARKER) {
  if (!dataFolder) return;
  try {
    // The store's atomic writer (unique tmp name, rename): a marker cut half way would only mean one sweep too many.
    require('./store/fileBackend.js').writeText(path.join(dataFolder, marker), JSON.stringify(row) + '\n');
  } catch {
    // error-ignored: without the marker the next merge sweeps again, which is only slower
  }
}

/**
 * TIDY-AUTO: after a merge, every merged, clean worktree anywhere on disk and the merged queue branches with no worktree,
 * by execute()'s rules WITH the age rule (o.minAgeHours, tidy.minAgeHours: a fresh worktree with no commits looks
 * merged) and agent locks lifted (TIDY-LOCK-1). Why: load review 6.5, 152 worktrees and 4.5 GB with the disk at 94%; a
 * merge cleaned only its own worktree and CLEANUP-1's pulse sweep only .claude/worktrees, so the rest waited for a hand
 * run of tidy --execute. Throttled to once per 30 minutes (SWEEP_EVERY_MINUTES) by <dataFolder>/tidy-sweep.json,
 * written before the sweep so a sweep that throws is not retried by every merge. o: the scan options (cli/tidy.mjs
 * tidyOptions). Returns the lines to print: none when it is not due or removed nothing.
 */
function sweepAfterMerge(o) {
  const now = o.now ?? Date.now();
  const every = Number.isFinite(o.everyMinutes) && o.everyMinutes >= 0 ? o.everyMinutes : SWEEP_EVERY_MINUTES;
  const marker = o.marker ?? SWEEP_MARKER;
  // o.force: the caller checked and wrote the marker itself (startAutoSweep, before it started the detached child).
  if (!o.force && !sweepDue(o.dataFolder, every, now, marker)) return [];
  if (!o.force) writeSweepMarker(o.dataFolder, { at: new Date(now).toISOString(), done: false }, marker);
  const r = execute({ ...o, demo: false, lazyStatus: true, unlockAgentLocked: o.unlockAgentLocked !== false });
  const trees = r.removed.filter((x) => x.kind === 'worktree');
  const branches = r.removed.filter((x) => x.kind === 'branch');
  const states = r.removed.filter((x) => x.kind === 'merge state' || x.kind === 'empty lock');
  writeSweepMarker(o.dataFolder, { at: new Date(now).toISOString(), done: true, worktrees: trees.length, branches: branches.length, stateFiles: states.length, stopped: r.stopped ?? null }, marker);
  const out = [];
  if (trees.length || branches.length) {
    const names = trees.slice(0, 5).map((x) => x.name).join(', ');
    out.push(
      `Tidy sweep: ${trees.length} merged, clean worktree(s) and ${branches.length} merged branch(es) removed` +
        `${names ? ` (${names}${trees.length > 5 ? ', ...' : ''})` : ''}.`,
    );
  }
  if (states.length) out.push(`Tidy sweep: ${states.length} leftover merge-state file(s) or empty lock folder(s) removed (${states.slice(0, 5).map((x) => x.name).join(', ')}).`);
  if (r.stopped) out.push(`Tidy sweep: stopped: ${r.stopped}. The merge stands; run tidy by hand to look.`);
  return out;
}

/**
 * TIDY-LOCK-1 (HMS KO-RYDD-AUTO parity): the background sweep. A merge no longer waits for the sweep: it starts one
 * detached child (`<queue.mjs> tidy --auto-sweep`) at most once per AUTO_EVERY_MINUTES (6 h), throttled by
 * <dataFolder>/tidy-auto.json, which is written BEFORE the start so two quick merges never start two sweeps. Fail-open:
 * nothing here throws, and a child that fails changes nothing the merge did. Constants, not settings (scope freeze 14.12).
 */
const AUTO_MARKER = 'tidy-auto.json';
const AUTO_EVERY_MINUTES = 360;
/** The sweep removes nothing changed within this many hours, whatever tidy.minAgeHours says. */
const AUTO_MIN_AGE_HOURS = 3;

/**
 * Starts the detached sweep when it is due. o: { dataFolder, script, args = ['tidy', '--auto-sweep'], cwd, env, now,
 * spawn }. Under the test runner (VITEST) only an injected spawn runs, so a test's temporary repo never gets a child
 * that outlives it. Returns { started, reason, pid }.
 */
function startAutoSweep(o = {}) {
  try {
    const env = o.env ?? process.env;
    const now = o.now ?? Date.now();
    if (!o.spawn && env.VITEST) return { started: false, reason: 'under the test runner' };
    if (!o.dataFolder || !o.script) return { started: false, reason: 'no data folder or script' };
    if (!sweepDue(o.dataFolder, AUTO_EVERY_MINUTES, now, AUTO_MARKER)) return { started: false, reason: 'not due' };
    writeSweepMarker(o.dataFolder, { at: new Date(now).toISOString(), done: false, started: true }, AUTO_MARKER);
    const spawn = o.spawn ?? require('node:child_process').spawn;
    const child = spawn(process.execPath, [o.script, ...(o.args ?? ['tidy', '--auto-sweep'])], {
      cwd: o.cwd,
      env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child?.on?.('error', () => {}); // error-ignored: fail-open, the marker holds the next try off for 6 h
    child?.unref?.();
    return { started: true, reason: 'started', pid: child?.pid ?? null };
  } catch (e) {
    return { started: false, reason: `could not start: ${e?.message ?? e}` };
  }
}

/**
 * The detached child's work (`tidy --auto-sweep`): sweepAfterMerge with the 6 h marker and its age rule of at least 3 h.
 * It removes every merged, clean worktree no active task uses that the queue or an agent made (madeByQueue: under
 * .claude/worktrees/, a queue or worktree-agent-* branch, or an agent lock; anywhere on disk), with agent locks lifted by
 * canUnlockAgentLock; a zero-commit detached or worktree-agent-* leftover under .claude/worktrees/ is one of them (its
 * HEAD is a commit of the base, so it counts as merged). Never throws: returns its lines.
 */
function runAutoSweep(o) {
  try {
    const minAge = Number(o.minAgeHours);
    return sweepAfterMerge({
      ...o,
      force: true,
      marker: AUTO_MARKER,
      everyMinutes: AUTO_EVERY_MINUTES,
      minAgeHours: Math.max(Number.isFinite(minAge) ? minAge : 0, AUTO_MIN_AGE_HOURS),
      unlockAgentLocked: true,
      madeOnly: true,
    });
  } catch (e) {
    writeSweepMarker(o.dataFolder, { at: new Date(o.now ?? Date.now()).toISOString(), done: false, error: String(e?.message ?? e).slice(0, 200) }, AUTO_MARKER);
    return [`Tidy sweep: failed: ${e?.message ?? e}`];
  }
}

/**
 * `ravenseat tidy --worktree <path>`: ONE named worktree, now (FR-18). Friction: the orchestrator removed each
 * just-merged worktree by hand (rmdir the node_modules junction, check, `git worktree remove --force`, `git branch -d`),
 * and once a failed rmdir let the remove follow the junction and delete the main tree's node_modules/.bin. tidy already
 * removed links safely, but only for worktrees older than tidy.minAgeHours, so a fresh merge had to wait or go by hand.
 * Every tidy rule holds (merged, clean, not locked, no active task, never the main checkout or the cwd, links removed as
 * links and never followed, any other link left refuses) except the age rule: naming the worktree is the owner's choice
 * that it is done. No setting: nothing runs unless the command is typed, and the read-only answer is the default.
 * o: the scan options plus { execute: false }. Returns { status: 'unknown' | 'kept' | 'would-remove' | 'removed' |
 * 'error', reason, path, branch: null | 'deleted' | 'kept: <why>' }.
 */
function tidyWorktree(target, o) {
  const picture = scan({ ...o, minAgeHours: 0, sizes: false, only: target });
  const w = picture.worktrees.find((x) => same(x.path, target));
  if (!w) return { status: 'unknown', reason: 'not a worktree git knows (git worktree list)', path: path.resolve(target), branch: null };
  const out = { path: w.path, branchName: w.branch, branch: null };
  if (!w.removable) return { ...out, status: 'kept', reason: w.reason };
  if (!o.execute) return { ...out, status: 'would-remove', reason: 'merged, clean, not locked, no active task' };
  const r = removeWorktreeFolder(w, o);
  if (r.status !== 'removed') return { ...out, status: r.status === 'error' ? 'error' : 'kept', reason: r.reason };
  const git = gitIn(o.main);
  git(['worktree', 'prune']);
  const keep = protectedBranches({ base: o.base, production: o.production, exclude: o.exclude, mainBranch: picture.worktrees[0]?.branch });
  const why = w.branch ? branchKeepReason(w.branch, { prefix: o.prefix ?? 'queue/', keep, tasks: o.tasks, anyPrefix: true }) : null;
  if (w.branch && why && why !== 'a protected branch') out.branch = `kept: ${why}`;
  else if (w.branch && !why) {
    const d = deleteBranch(git, w.branch, w.squashTip);
    out.branch = d.ok ? 'deleted' : `kept: git branch -d refused: ${d.error.split('\n')[0]}`;
  }
  return { ...out, status: 'removed', reason: 'removed' };
}

/**
 * TIDY-SCRATCH-1 (17.12 disk report, owner-approved rule): `ravenseat tidy --scratch` removes old per-task scratch entries.
 * Only entries the queue recorded for a task: inside that task's own recorded scratchpad root (task.scratchpad, the root
 * prepare-track gets) and, when that is the default one, the temp work root (lib/scratchRoots.js), the
 * names <id>/, <id>-r<N>/, rev-<id>/ (folders) and prompt-<id>.md, prompt-<id>-r<N>.md, fix-<id>-r<N>.md (files). Never the root itself (other tasks share it), never a name another known task id owns
 * better (the longest matching id wins: prompt-KS-S3-1.md is KS-S3-1's, not KS-S3's), never a link, never an entry of a
 * task with any open record, and only when the task is done or cancelled since more than SCRATCH_MIN_AGE_DAYS: the
 * latest of queue.terminal_since[id], o.done and o.archived_at (no known time keeps it).
 * TEMP-ROOT-1: the record can be wrong about a live task, so an entry that changed within the same days stays too
 * (scratchChanged, asked again right before the delete), and a temp work root that is a link is skipped with one line.
 */
const SCRATCH_MIN_AGE_DAYS = 7;
const DAY_MS = 24 * 3600e3;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The entries one task id owns in its scratchpad root: [pattern, 'folder' | 'file']. */
function scratchPatterns(id) {
  const e = escapeRe(id);
  return [
    [new RegExp(`^${e}$`), 'folder'],
    [new RegExp(`^${e}-r\\d+$`), 'folder'],
    [new RegExp(`^rev-${e}$`), 'folder'],
    [new RegExp(`^prompt-${e}(-r\\d+)?\\.md$`), 'file'],
    [new RegExp(`^fix-${e}-r\\d+\\.md$`), 'file'],
  ];
}

/** When a finished task finished (ms), the latest time the queue knows, or null when none is known. */
function finishedAtMs(o, terminalSince = {}) {
  const id = String(o?.id);
  const times = [terminalSince?.[id], o?.status === 'done' ? o.done : null, o?.archived_at].map((t) => Date.parse(t ?? '')).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}

/**
 * TEMP-ROOT-1: did this scratch entry change at or after `since` (ms)? Its own time counts (a new, still empty folder has
 * no other), and for a folder every file in it, however many, also in a .git folder at its top. An entry that cannot be
 * looked at counts as changed.
 */
function scratchChanged(p, kind, since) {
  try {
    if (fs.lstatSync(p).mtimeMs >= since) return true;
  } catch {
    return true;
  }
  return kind === 'folder' && [p, path.join(p, '.git')].some((d) => lastChangedMs(d, { since, cap: Infinity }) >= since);
}

/**
 * The scratch entries tidy --scratch would remove (read only). o: { tasks (the queue with its archive), terminalSince
 * (queue.terminal_since), now, minAgeDays = 7, sizes = true, at (lib/scratchRoots.js; default: this
 * project's), note (gets the line of a skipped temp work root) }. Returns [{ task, status, finishedAt, root, path, name,
 * kind, bytes, capped }].
 */
function scratchCandidates({ tasks = [], terminalSince = {}, now = Date.now(), minAgeDays = SCRATCH_MIN_AGE_DAYS, sizes = true, at: scratchAt = null, note = () => {} } = {}) {
  const byId = new Map();
  const open = new Set();
  for (const o of Array.isArray(tasks) ? tasks : []) {
    if (!o || o.id == null) continue;
    const id = String(o.id);
    if (!FINISHED.has(o.status)) open.add(id);
    if (!byId.has(id)) byId.set(id, o);
  }
  const ids = [...byId.keys()];
  const patterns = new Map();
  const patternsOf = (id) => {
    if (!patterns.has(id)) patterns.set(id, scratchPatterns(id));
    return patterns.get(id);
  };
  let where = scratchAt;
  const rootsOf = (scratch) => {
    if (!where) {
      const KK = require('./queueConfig.js');
      where = { folder: KK.dataFolder(), gitRoot: process.env.QUEUE_GIT ?? KK.config().root };
    }
    return require('./scratchRoots.js').withWorkRoot([scratch], where).map((r) => path.resolve(r));
  };
  const listing = new Map();
  const seen = new Set();
  const out = [];
  const days = Number.isFinite(Number(minAgeDays)) ? Math.max(0, Number(minAgeDays)) : SCRATCH_MIN_AGE_DAYS;
  for (const [id, o] of byId) {
    if (open.has(id) || !FINISHED.has(o.status) || !SAFE_ID.test(id)) continue;
    if (typeof o.scratchpad !== 'string' || !o.scratchpad.trim()) continue;
    const at = finishedAtMs(o, terminalSince);
    if (at == null || now - at <= days * DAY_MS) continue;
    const longer = ids.filter((y) => y.length > id.length && y.startsWith(id));
    for (const root of rootsOf(o.scratchpad.trim())) {
      if (path.parse(root).root === root) continue; // a drive root is never a scratchpad root
      if (!listing.has(root)) {
        // The temp work root is the one withWorkRoot added: the named scratchpad may be a link, as before.
        if (root !== path.resolve(o.scratchpad.trim()) && [root, path.dirname(root)].some((p) => linkType(p) === 'link')) {
          listing.set(root, []);
          note(`Skipped the temp work folder ${root}: it, or the folder above it, is a link.`);
          continue;
        }
        try {
          listing.set(root, fs.readdirSync(root));
        } catch {
          listing.set(root, []); // error-ignored: the root is gone, so nothing of it is left to remove
        }
      }
      for (const name of listing.get(root)) {
        const hit = patternsOf(id).find(([re]) => re.test(name));
        if (!hit) continue;
        if (longer.some((y) => patternsOf(y).some(([re]) => re.test(name)))) continue;
        const p = path.join(root, name);
        if (linkType(p) !== hit[1] || seen.has(p.toLowerCase())) continue;
        seen.add(p.toLowerCase());
        if (scratchChanged(p, hit[1], now - days * DAY_MS)) continue;
        let size = { bytes: 0, capped: false };
        if (sizes) {
          if (hit[1] === 'folder') size = folderSize(p);
          else {
            try {
              size = { bytes: fs.lstatSync(p).size, capped: false };
            } catch {
              // error-ignored: a file that vanished counts as 0 B
            }
          }
        }
        out.push({ task: id, status: o.status, finishedAt: new Date(at).toISOString(), root, path: p, name, kind: hit[1], ...size });
      }
    }
  }
  return out;
}

/**
 * Removes the entries scratchCandidates found. A folder goes through removeFolderSafely with no allowed link (any link
 * inside keeps it, named); a file only while it is still a plain file. One that changed since the list was made stays.
 * Returns { removed: [x], skipped: [{ ...x, reason }] }.
 */
function removeScratch(found) {
  const removed = [];
  const skipped = [];
  for (const x of found ?? []) {
    const t = linkType(x.path);
    if (t === 'missing') continue;
    if (t !== x.kind) {
      skipped.push({ ...x, reason: `is a ${t} now, not a ${x.kind}` });
      continue;
    }
    if (scratchChanged(x.path, x.kind, Date.now() - SCRATCH_MIN_AGE_DAYS * DAY_MS)) {
      skipped.push({ ...x, reason: `changed within the last ${SCRATCH_MIN_AGE_DAYS} days` });
      continue;
    }
    if (x.kind === 'folder') {
      const r = removeFolderSafely(x.path, []);
      if (r.status === 'removed') removed.push(x);
      else skipped.push({ ...x, reason: r.reason });
      continue;
    }
    try {
      fs.unlinkSync(x.path);
      removed.push(x);
    } catch (e) {
      skipped.push({ ...x, reason: `could not remove: ${e.code ?? e.message}` });
    }
  }
  return { removed, skipped };
}

/**
 * TIDY-SCRATCH-1: idle agent worktrees under <main>/.claude/worktrees/. One goes only when ALL hold: 0 commits beyond
 * the base (scan's merged: its HEAD is in the base), no uncommitted or untracked change, no active task points at it, no
 * live agent (no attempt of any task that is not ended names its agent id or its folder, an agent lock only when
 * canUnlockAgentLock allows it, and no agent transcript changed within the window), not locked by hand, and nothing in
 * it changed within AGENT_IDLE_HOURS (48). Read only. o: the scan options plus { idleHours = 48, transcriptsDir }.
 * Returns [{ ...scan worktree, agentId, removable, reason }].
 */
const AGENT_IDLE_HOURS = 48;
const AGENT_FOLDER = /^agent-([0-9a-z]+)$/i;

function agentIdOf(w) {
  const byLock = agentFromLockReason(w.agentLock);
  if (byLock) return byLock;
  const byFolder = AGENT_FOLDER.exec(path.basename(w.path));
  if (byFolder) return byFolder[1].toLowerCase();
  const byBranch = /^worktree-agent-([0-9a-z]+)$/i.exec(String(w.branch ?? ''));
  return byBranch ? byBranch[1].toLowerCase() : null;
}

/** The task whose attempt is not ended and names this agent or worktree, or null. Any status: an attempt is the fact. */
function liveAttemptFor({ agentId, wtPath }, tasks) {
  for (const o of tasks ?? []) {
    for (const x of Array.isArray(o?.attempts) ? o.attempts : []) {
      if (!x || x.state === 'ended') continue;
      const sid = typeof x.session_id === 'string' ? x.session_id.toLowerCase() : '';
      if (agentId && (sid === agentId || sid === `agent-${agentId}`)) return o.id ?? '?';
      if (wtPath && typeof o.worktree === 'string' && same(o.worktree, wtPath)) return o.id ?? '?';
    }
  }
  return null;
}

function idleAgentWorktrees(o) {
  const hours = Number.isFinite(Number(o.idleHours)) ? Math.max(0, Number(o.idleHours)) : AGENT_IDLE_HOURS;
  const now = o.now ?? Date.now();
  const picture = scan({ ...o, sizes: o.sizes ?? false, minAgeHours: hours, unlockAgentLocked: true, agentMinAgeHours: hours, now });
  const home = path.join(picture.worktrees[0]?.path ?? o.main, '.claude', 'worktrees');
  let transcripts = null;
  const transcriptMs = (id) => {
    if (!transcripts) transcripts = agentTranscriptTimes(o.transcriptsDir === undefined ? defaultTranscriptsDir(o.main) : o.transcriptsDir);
    return transcripts.get(id) ?? null;
  };
  const out = [];
  for (const w of picture.worktrees) {
    if (w.isMain || w.missing || !within(w.path, home) || same(w.path, home)) continue;
    const agentId = agentIdOf(w);
    let reason = w.reason === 'not merged' ? 'has commits beyond the base' : w.reason;
    if (!reason) {
      const live = liveAttemptFor({ agentId, wtPath: w.path }, o.tasks);
      if (live) reason = `a live agent: an attempt of ${live} has not ended`;
    }
    if (!reason && agentId && hours > 0) {
      const t = transcriptMs(agentId);
      if (Number.isFinite(t) && now - t < hours * 3600e3) reason = `the agent's transcript changed within ${hours} h (it may still run)`;
    }
    if (reason === 'changed recently (below tidy.minAgeHours)') reason = `changed within ${hours} h`;
    out.push({ ...w, agentId, removable: !reason, reason: reason ?? null });
  }
  return out;
}

/**
 * Removes the idle agent worktrees idleAgentWorktrees lets go, each through removeWorktreeFolder (the shared links as
 * links first, any other link keeps it), then git worktree prune and git branch -d of an unprotected branch. Never a raw
 * git worktree remove. Returns { removed: [{ kind, name }], skipped: [{ kind, name, reason }], stopped }.
 */
function removeIdleAgentWorktrees(o) {
  const list = idleAgentWorktrees({ ...o, sizes: false });
  const git = gitIn(o.main);
  const keep = protectedBranches({ base: o.base, production: o.production, exclude: o.exclude, mainBranch: null });
  const removed = [];
  const skipped = [];
  let stopped = null;
  for (const w of list) {
    const name = `${w.path}${w.branch ? ` (${w.branch})` : ''}`;
    if (!w.removable) {
      skipped.push({ kind: 'agent worktree', name, reason: w.reason });
      continue;
    }
    const r = removeWorktreeFolder(w, { ...o, unlockAgentLocked: true });
    if (r.status !== 'removed') {
      skipped.push({ kind: 'agent worktree', name, reason: r.reason });
      if (r.status === 'error') {
        stopped = r.reason;
        break;
      }
      continue;
    }
    git(['worktree', 'prune']);
    removed.push({ kind: 'agent worktree', name: w.path });
    const why = w.branch ? branchKeepReason(w.branch, { prefix: o.prefix ?? 'queue/', keep, tasks: o.tasks, anyPrefix: true }) : null;
    if (w.branch && why) skipped.push({ kind: 'branch', name: w.branch, reason: `kept: ${why}` });
    else if (w.branch) {
      const d = deleteBranch(git, w.branch, w.squashTip);
      if (d.ok) removed.push({ kind: 'branch', name: w.branch });
      else skipped.push({ kind: 'branch', name: w.branch, reason: `git branch -d refused: ${d.error.split('\n')[0]}` });
    }
  }
  return { removed, skipped, stopped };
}

/** The doctor's INFO row text, or null when there is nothing to remove. */
function doctorText(t, cli = 'ravenseat') {
  if (!t.worktrees && !t.branches) return null;
  const parts = [];
  if (t.worktrees) parts.push(`${t.worktrees} merged, clean worktree(s) (${sizeText(t.worktreeBytes, t.capped)})`);
  if (t.branches) parts.push(`${t.branches} merged branch(es) with no worktree`);
  return { message: `${parts.join(' and ')} can be removed`, fix: `${cli} tidy (lists them), then ${cli} tidy --execute` };
}

module.exports = {
  ACTIVE,
  DEMO_NAME,
  IGNORE_UNTRACKED,
  STATE_MIN_AGE_MS,
  lastChangedMs,
  staleStateFiles,
  removeStaleStateFiles,
  BATCH_STATE_KEY,
  batchStateOf,
  batchStateLine,
  parseWorktrees,
  gitdirOf,
  linksInside,
  cacheOnlyFolder,
  folderSize,
  sizeText,
  sharedLinksOf,
  activeTaskFor,
  keepReason,
  scan,
  cleanCopiesIn,
  removeLinkOnly,
  removeFolderSafely,
  isAgentLock,
  agentFromLockReason,
  canUnlockAgentLock,
  agentTranscriptTimes,
  AGENT_MIN_AGE_HOURS,
  busyRun,
  nowRoot,
  removeWorktreeFolder,
  execute,
  tidyBranch,
  squashMergedIn,
  deleteBranch,
  deleteMergedBranch,
  tidyWorktree,
  SWEEP_MARKER,
  SWEEP_EVERY_MINUTES,
  sweepDue,
  sweepAfterMerge,
  AUTO_MARKER,
  AUTO_EVERY_MINUTES,
  startAutoSweep,
  runAutoSweep,
  doctorText,
  SCRATCH_MIN_AGE_DAYS,
  scratchCandidates,
  removeScratch,
  AGENT_IDLE_HOURS,
  idleAgentWorktrees,
  removeIdleAgentWorktrees,
  cherryCounts,
  finishedBranchVerdict,
  dropCancelledBranch,
  branchKeepReason,
  forceDeleteAtTip,
  isDataOrLogPath,
  statusPath,
};
