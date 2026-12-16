// =============================================================
// cli/sync.mjs: `ravenseat sync`, bring the base branch up to date when <remote>/<base> moved.
//
//   ravenseat sync [--dry-run]
//
// Why (owner 13.12, git-feature review #1): when a colleague, a PR merge or Dependabot moves origin/main while main
// holds unpushed queue merges, push-check says BLOCKED ("origin/main has N commit(s) not in main") and the user fixed
// it by hand. sync does it under the merge lock (lib/mergeLock.js, so no `ravenseat merge` runs at the same time):
//   1. git fetch <remote> <base> into refs/remotes/<remote>/<base>, without a "+": a rewritten (force-pushed) remote
//      branch is refused by git and sync stops; it never follows rewritten history.
//   2. Reports what moved: the fetch, the counts both ways, the commits and the files coming in (lib/gitSync.js).
//   3. Nothing to bring in: done. Nothing unpushed on the base: a fast-forward. Both: a trial merge with
//      `git merge-tree` (no working tree, no index, no ref touched); clean = a merge commit made from that tree with
//      git commit-tree (the orchestrator trailer, so push-check and external count it as the orchestrator's), then a
//      fast-forward of the base to it; conflicts = stop with the paths, exit 2, the base unchanged.
//   4. After a sync that changed the base: the base health is reset (lib/gitSync.js syncedHealth; a red stays red) and a
//      `git-sync` row goes to the time log.
// Never a rebase, never a force, never a push. --dry-run fetches and reports (with the trial merge) and changes nothing
// else. The main checkout must be on the base branch with no merge, rebase, cherry-pick or revert in progress, and the
// git hooks and config must match the accepted baseline (lib/gitSurfaceBaseline.js), as for receive and merge. The
// fast-forward in the checkout is git's own `merge --ff-only`, which refuses to overwrite uncommitted changes.
// Refused from a track worktree (and the push guard denies it to queue agents: not in AGENT_QUEUE_COMMANDS).
// Exit: 0 synced or up to date (or no remote), 1 refused or failed (the base unchanged unless the line says otherwise),
// 2 conflicts in the trial merge (nothing changed).
//
// Used by: queue.mjs (dispatch). Tested in: tests/orchestrator/lib/__tests__/gitSync.test.ts,
//   tests/orchestrator/__tests__/queueSync.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { a, BASE, CLI, die, FOLDER, G, git, GIT_ROOT, gitRead, queueBranchId, REMOTE, require, TIME_LOG } from './context.mjs';
import { gitPathOf, ML } from './merge/lock.mjs';

const GS = require('./lib/gitSync.js');
const BH = require('./lib/baseHealth.js');
const GB = require('./lib/gitSurfaceBaseline.js');
const TL = require('./lib/timeLogRows.js');

const USE = `Use: ${CLI} sync [--dry-run]`;
/** A fetch or a fast-forward that hangs (a credential prompt, a lock) must never hold the merge lock without end. */
const GIT_TIMEOUT_MS = 120_000;
const short = (sha) => String(sha ?? '').slice(0, 12);

/** git in the main checkout with a time limit and no prompt: { status, stdout, stderr }. */
function gitTimed(args) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: GIT_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  const why = r.error ? r.error.message : String(r.stderr || '').trim();
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: why };
}

const firstLine = (s) => String(s ?? '').trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '';
const tipOf = (ref) => git(['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
/** The commit count of a range; a failed rev-list stops the sync (never read as 0). */
const countOf = (range) => {
  const n = GS.parseCount(git(['rev-list', '--count', range]));
  if (n === null) die(`${CLI} sync: git rev-list --count ${range} failed, so what to bring in is not known. ${BASE} was not changed.`);
  return n;
};

/** The checks before the lock: a track worktree, the git surface, the checkout's branch and an operation in progress. */
function refuseUnsafe({ dryRun }) {
  const id = queueBranchId();
  if (id) die(`${CLI} sync runs from the main checkout, not from the track worktree of ${id}. Nothing was done.`);
  if (!GB.ensure(FOLDER, GIT_ROOT)) {
    const detail = GB.stopDetail(FOLDER, GIT_ROOT, { ravenseat: CLI });
    if (detail) die(GB.driftMessage({ ...detail, ravenseat: CLI, again: `${CLI} sync` }));
  }
  if (dryRun) return;
  const head = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (head !== BASE)
    die(`${CLI} sync: the main checkout ${GIT_ROOT} is on ${head ?? 'an unknown branch'}, not ${BASE}. Check ${BASE} out there first. Nothing was done.`);
  const busy = ML.gitInProgress(gitPathOf);
  if (busy.length)
    die(
      `${CLI} sync: a git ${busy[0].kind} is in progress in ${GIT_ROOT} (${busy[0].marker}). Finish it (${busy[0].finish}) ` +
        `or undo it (${busy[0].undo}) first. Nothing was done.`,
    );
}

/**
 * The merge lock for the whole sync, released however the process ends: as cli/merge/lock.mjs takeMergeLock (the
 * 'exit' handler and SIGINT/SIGTERM/SIGHUP, the tookOver note, ML.heldMessage's wording for a held, empty or unreadable
 * lock). Not takeMergeLock itself: it records the holder as `merge <id>` and its messages say `merge <id> --resume`;
 * sync records `sync` and has nothing to resume (it changes the base in one fast-forward at the end).
 */
function takeLock() {
  const got = ML.acquire(FOLDER, { task: null, command: 'sync' });
  if (!got.ok) {
    // heldMessage says "run <cli> merge <id> again"; for sync the command to run again is sync.
    const MARK = '\u0000sync\u0000';
    die(ML.heldMessage({ file: got.file, holder: got.holder, ravenseat: CLI, id: MARK }).split(`${CLI} merge ${MARK}`).join(`${CLI} sync`));
  }
  if (got.tookOver) {
    const h = got.tookOver.holder;
    console.log(`NB: took over a stale merge lock (${h?.command ?? 'merge'} ${h?.task ?? '?'}: ${got.tookOver.reason}).`);
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      ML.release(FOLDER, got.lock);
    } catch {
      /* a lock that cannot be removed is taken over as stale by the next merge (the pid is gone) */
    }
  };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    try {
      process.on(sig, () => {
        release();
        process.exit(130);
      });
    } catch {
      /* a signal this platform does not have */
    }
  }
  return release;
}

/** Fetches <remote>/<base>; dies with the reason when git refuses (a rewritten remote branch, no network, no branch). */
function fetchRemote(remoteRef) {
  // Not --quiet: it drops git's "! [rejected] ... (non-fast-forward)" line too, and a force-pushed remote then read as a
  // plain "fetch failed" (KS-S7-REST-1, queueSync.test.ts case 4). The output is captured, never printed on success.
  const r = gitTimed(['fetch', '--no-tags', REMOTE, `refs/heads/${BASE}:refs/remotes/${remoteRef}`]);
  if (r.status === 0) return;
  const rewritten = /non-fast-forward|\[rejected\]/i.test(r.stderr);
  die(
    rewritten
      ? `${CLI} sync: ${remoteRef} was rewritten on ${REMOTE} (not a fast-forward of the last fetched tip). sync never follows ` +
          `rewritten history; look at it by hand (git fetch ${REMOTE}, then compare). ${BASE} was not changed.`
      : `${CLI} sync: git fetch ${REMOTE} ${BASE} failed: ${firstLine(r.stderr) || `exit ${r.status}`}. ${BASE} was not changed.`,
  );
}

/** Moves the base to `target` with git's own fast-forward in the main checkout; dies with where the base is when it fails. */
function fastForward(target, before) {
  const r = gitTimed(['merge', '--ff-only', '-q', target]);
  const now = tipOf(`refs/heads/${BASE}`);
  if (r.status !== 0 || now !== target)
    die(
      `${CLI} sync: the fast-forward of ${BASE} to ${short(target)} failed: ${firstLine(r.stderr) || `exit ${r.status}`}. ` +
        (now === before ? `${BASE} is unchanged at ${short(before)}.` : `${BASE} is at ${short(now)} now: check it before the next merge.`),
    );
}

/** The trial merge of the base and the remote tip (git merge-tree: no ref, index or working tree is touched). */
function trialMerge(baseTip, remoteTip) {
  const r = gitTimed(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', baseTip, remoteTip]);
  const t = GS.parseMergeTree(r.stdout, r.status);
  if (!t.ok) die(`${CLI} sync: the trial merge could not run: ${t.error}${r.stderr ? ` (${firstLine(r.stderr)})` : ''}. ${BASE} was not changed.`);
  return t;
}

/** After a sync that changed the base: the base health reset (only when something was recorded) and the time log row. */
function afterSync({ from, to, mode, remoteRef, behind, ahead }) {
  const file = path.join(FOLDER, 'base-health.json');
  if (fs.existsSync(file)) {
    const state = GS.syncedHealth(BH.readState(file), { from, to, branch: BASE, mode, remoteRef });
    BH.writeState(file, state);
    console.log(GS.healthResetLine({ state, branch: BASE, ravenseat: CLI }));
  }
  TL.appendRows(TIME_LOG, { time: new Date().toISOString(), event: 'git-sync', branch: BASE, remote_ref: remoteRef, mode, from, to, behind, ahead });
}

/** `ravenseat sync` (the usage is usage/sync.txt). */
export function cmdSync() {
  const args = a.slice(1);
  const unknown = args.filter((x) => x !== '--dry-run');
  if (unknown.length) die(`${USE}\n(unknown: ${unknown.join(' ')})`, 2);
  const dryRun = args.includes('--dry-run');
  // The remote and branch names go to git as arguments: one that starts with "-" would be read as an option.
  if ([REMOTE, BASE].some((n) => !n || String(n).startsWith('-')))
    die(`${CLI} sync: the remote (${REMOTE}) or base branch (${BASE}) in queue.config.json is not a plain name. Nothing was done.`);
  if (!G.hasRemote(gitRead, REMOTE)) {
    console.log(`No remote ${REMOTE} in this repository: nothing to sync.`);
    return;
  }
  refuseUnsafe({ dryRun });
  const release = takeLock();
  const remoteRef = `${REMOTE}/${BASE}`;
  const fetchedBefore = tipOf(`refs/remotes/${remoteRef}`);
  fetchRemote(remoteRef);
  const remoteTip = tipOf(`refs/remotes/${remoteRef}`);
  const baseTip = tipOf(`refs/heads/${BASE}`);
  if (!remoteTip) die(`${CLI} sync: ${REMOTE} has no branch ${BASE}. Nothing was done.`);
  if (!baseTip) die(`${CLI} sync: there is no ${BASE} branch here. Nothing was done.`);
  const behind = countOf(`${baseTip}..${remoteTip}`);
  const ahead = countOf(`${remoteTip}..${baseTip}`);
  const commits = behind
    ? String(git(['log', '--format=%H %s', '-n', '11', `${baseTip}..${remoteTip}`]) ?? '')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => ({ sha: l.slice(0, 40), subject: l.slice(41) }))
    : [];
  const files = behind ? String(git(['diff', '--name-only', `${baseTip}...${remoteTip}`]) ?? '').split(/\r?\n/).filter(Boolean) : [];
  for (const l of GS.movedLines({ remoteRef, base: BASE, before: fetchedBefore, after: remoteTip, behind, ahead, commits, files })) console.log(l);

  const plan = GS.syncPlan({ behind, ahead });
  if (plan === 'up-to-date') {
    console.log(`${BASE} already has everything in ${remoteRef}: nothing to sync.${ahead ? ` Push when the owner says so (${ahead} unpushed).` : ''}`);
    release();
    return;
  }
  if (plan === 'fast-forward') {
    if (dryRun) {
      console.log(`DRY RUN: would fast-forward ${BASE} ${short(baseTip)} -> ${short(remoteTip)}. Nothing else was changed.`);
      release();
      return;
    }
    fastForward(remoteTip, baseTip);
    console.log(`SYNCED: ${BASE} fast-forwarded ${short(baseTip)} -> ${short(remoteTip)} (${behind} commit(s) from ${remoteRef}).`);
    afterSync({ from: baseTip, to: remoteTip, mode: 'fast-forward', remoteRef, behind, ahead });
    release();
    return;
  }

  const trial = trialMerge(baseTip, remoteTip);
  if (!trial.clean) {
    for (const l of GS.conflictLines({ remoteRef, base: BASE, tip: baseTip, conflicts: trial.conflicts })) console.log(l);
    TL.appendRows(TIME_LOG, {
      time: new Date().toISOString(), event: 'git-sync', branch: BASE, remote_ref: remoteRef, mode: 'conflict', from: baseTip, to: baseTip,
      behind, ahead, conflicts: trial.conflicts.length,
    });
    release();
    process.exit(GS.EXIT_CONFLICT);
  }
  if (dryRun) {
    console.log(`DRY RUN: the trial merge is clean; would merge ${remoteRef} into ${BASE} (${ahead} unpushed kept). Nothing else was changed.`);
    release();
    return;
  }
  const message = GS.mergeMessage({ remoteRef, base: BASE, behind, ahead });
  const made = gitTimed(['commit-tree', trial.tree, '-p', baseTip, '-p', remoteTip, '-m', message]);
  const commit = made.status === 0 ? made.stdout.trim() : '';
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(commit))
    die(`${CLI} sync: could not make the merge commit: ${firstLine(made.stderr) || `exit ${made.status}`}. ${BASE} was not changed.`);
  if (tipOf(`refs/heads/${BASE}`) !== baseTip)
    die(`${CLI} sync: ${BASE} moved during the sync (it was ${short(baseTip)}); nothing was merged. Run ${CLI} sync again.`);
  fastForward(commit, baseTip);
  console.log(
    `SYNCED: merged ${remoteRef} (${behind} commit(s)) into ${BASE}: ${short(baseTip)} -> ${short(commit)}, the ${ahead} unpushed commit(s) kept.`,
  );
  afterSync({ from: baseTip, to: commit, mode: 'merge', remoteRef, behind, ahead });
  release();
}
