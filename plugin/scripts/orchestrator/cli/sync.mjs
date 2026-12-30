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
// GITFLOW-3: `ravenseat sync --auto` and the pulse (pulseAutoSync, a WIRE line in cli/pulseCheck.mjs) do only the safe
// case by themselves: fetch, and when the remote moved and the base has nothing unpushed, git's own fast-forward under
// the merge lock (lib/gitSync.js autoSync). Unpushed commits, uncommitted files in the way, a merge running, a git
// operation in progress, another branch checked out, a changed git surface or a rewritten remote: nothing changes and
// one line names `ravenseat sync`. The pulse fetches at most once per 10 minutes (git-sync-auto.json in the data
// folder keeps the time), never without a remote, and never throws into the pulse.
// SYNC-BATCH-LOCK-1 (review 18.12 H6, H7, M4, M5): while any merge of the merge family runs (the merge lock,
// batch-run.lock, auto-batch.lock or a merge state, read once in mergeFamilyBusy) the automatic sync skips quietly and
// the next pulse tries again; a manual sync that changes the base says one line and waits for a running batch. The git
// surface is checked before the fetch; every git call here runs without a prompt (GS.quietGitEnv).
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
const BM = require('./lib/batchMerge.js');
const GB = require('./lib/gitSurfaceBaseline.js');
const TL = require('./lib/timeLogRows.js');

const USE = `Use: ${CLI} sync [--dry-run | --auto]`;
/** A fetch or a fast-forward that hangs (a credential prompt, a lock) must never hold the merge lock without end. */
const GIT_TIMEOUT_MS = 120_000;
/** GITFLOW-3: the pulse waits less for one git call; a slow remote is tried again at the next due fetch. */
const AUTO_GIT_TIMEOUT_MS = 30_000;
/** GITFLOW-3: the time of the pulse's last fetch (the 10-minute throttle). */
const STORE_FAMILIES = require('./lib/store/families.js');
const AUTO_STATE = STORE_FAMILIES.family('git-sync-auto').file;
const short = (sha) => String(sha ?? '').slice(0, 12);

/** git in the main checkout with a time limit and no prompt: { status, stdout, stderr }. */
function gitTimed(args, timeout = GIT_TIMEOUT_MS) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: GIT_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    // SYNC-BATCH-LOCK-1 (review 18.12 M4): no terminal prompt and no credential manager window (GCM_INTERACTIVE).
    env: GS.quietGitEnv(process.env),
  });
  const why = r.error ? r.error.message : String(r.stderr || '').trim();
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: why };
}

/**
 * SYNC-BATCH-LOCK-1 (review 18.12 H7): the merge family read in one place (GS.mergeBusyReason): the merge lock, the
 * batch run lock, the auto batch lock and any merge state. `batchOnly`: the batch locks alone (the manual sync's wait;
 * the merge lock and a cut-off merge are handled by takeLock and merge --resume as before). A reason or null.
 */
function mergeFamilyBusy({ batchOnly = false } = {}) {
  const batchRun = BM.readAutoLock(FOLDER, { name: BM.BATCH_RUN_LOCK });
  const autoBatch = BM.readAutoLock(FOLDER);
  if (batchOnly) return GS.mergeBusyReason({ batchRun, autoBatch });
  let states = [];
  try {
    states = fs.readdirSync(FOLDER);
  } catch {
    states = []; // error-ignored: no data folder yet, so no merge state
  }
  return GS.mergeBusyReason({ mergeLock: ML.heldBy(FOLDER), batchRun, autoBatch, states, selfPid: process.pid });
}

/** How often a manual sync looks again while a batch merge runs. */
const BATCH_WAIT_POLL_MS = 5_000;
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * SYNC-BATCH-LOCK-1 (owner 18.12): a manual sync during a batch merge says one line and waits for it (never a refusal).
 * The batch locks are taken over as stale when their run dies, so the wait ends with the run. The parameters are for the
 * unit test.
 */
export function waitForBatch({ busy = () => mergeFamilyBusy({ batchOnly: true }), say = (l) => console.log(l), sleep = sleepMs } = {}) {
  let said = false;
  for (let why = busy(); why; why = busy()) {
    if (!said) say(`WAIT: ${why}; ${CLI} sync goes on when it is done (Ctrl-C stops the wait, nothing changed).`);
    said = true;
    sleep(BATCH_WAIT_POLL_MS);
  }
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

/**
 * After a sync that changed the base: the base health reset (only when something was recorded) and the time log row
 * (`auto: true` for the automatic one). Returns the base health line, or null when nothing was recorded.
 */
function afterSync({ from, to, mode, remoteRef, behind, ahead, auto = false }) {
  const file = path.join(FOLDER, 'base-health.json');
  let line = null;
  if (fs.existsSync(file)) {
    const state = GS.syncedHealth(BH.readState(file), { from, to, branch: BASE, mode, remoteRef });
    BH.writeState(file, state);
    line = GS.healthResetLine({ state, branch: BASE, ravenseat: CLI });
  }
  TL.appendRows(TIME_LOG, {
    time: new Date().toISOString(), event: 'git-sync', branch: BASE, remote_ref: remoteRef, mode, from, to, behind, ahead, ...(auto ? { auto: true } : {}),
  });
  return line;
}

/** GITFLOW-3: the pulse's last fetch time, or null. */
function readAutoState() {
  try {
    return JSON.parse(fs.readFileSync(path.join(FOLDER, AUTO_STATE), 'utf8'))?.fetched_at ?? null;
  } catch {
    return null; // error-ignored: no file yet, or unreadable: a fetch is due
  }
}

/**
 * GITFLOW-3: one round of the automatic sync in the main checkout (lib/gitSync.js autoSync with the real git, lock and
 * records). `throttle` false (`sync --auto` by hand): fetch now. `fetched`: the caller holds the merge lock and has just
 * fetched, so neither is done again. Refused from a track worktree (null).
 * @returns {{ state: string, fetched: boolean, changed: boolean, line: string|null } | null}
 */
function autoRun({ throttle, fetched = false }) {
  if (queueBranchId()) return null;
  const r = GS.autoSync({
    git: (args) => gitTimed(args, AUTO_GIT_TIMEOUT_MS),
    gitRemote: (args) => (fetched ? { status: 0, stdout: '', stderr: '' } : gitTimed(args, AUTO_GIT_TIMEOUT_MS)),
    remote: REMOTE,
    base: BASE,
    cli: CLI,
    hasRemote: Boolean(REMOTE && BASE && !String(REMOTE).startsWith('-') && G.hasRemote(gitRead, REMOTE)),
    checkout: () => ({ head: git(['rev-parse', '--abbrev-ref', 'HEAD']), busy: ML.gitInProgress(gitPathOf) }),
    // As refuseUnsafe: a drift with a stop detail stops; ensure() false without one does not.
    surfaceOk: () => GB.ensure(FOLDER, GIT_ROOT) || !GB.stopDetail(FOLDER, GIT_ROOT, { ravenseat: CLI }),
    // The merge lock this round holds itself is left out by its pid (selfPid), so one reader serves both looks.
    mergeBusy: () => mergeFamilyBusy(),
    takeLock: () => {
      if (fetched) return { ok: true };
      const got = ML.acquire(FOLDER, { task: null, command: 'sync --auto', retryMs: 0 });
      return got.ok ? { ok: true, release: () => ML.release(FOLDER, got.lock) } : { ok: false };
    },
    record: (x) => afterSync({ ...x, auto: true }),
    now: Date.now(),
    lastFetchAt: throttle ? readAutoState() : null,
  });
  if (r.fetched || r.spent) {
    try {
      fs.writeFileSync(path.join(FOLDER, AUTO_STATE), `${JSON.stringify({ fetched_at: new Date().toISOString(), state: r.state })}\n`);
    } catch {
      // error-ignored: without the time the next pulse fetches again, once
    }
  }
  return r;
}

/**
 * GITFLOW-3: the pulse's call (cli/pulseCheck.mjs, a WIRE line): one display line or null. Never throws into the pulse.
 */
export function pulseAutoSync() {
  try {
    return autoRun({ throttle: true })?.line ?? null;
  } catch (e) {
    return `SYNC: the automatic base sync could not run (${String(e?.message ?? e).split('\n')[0]}); ${CLI} sync brings the base up to date.`;
  }
}

/**
 * The same safe fast-forward for a command that holds the merge lock and has just fetched the base
 * (cli/merge/pullRequestFinish.mjs): one display line, or null when the base was up to date.
 */
export function followFetched() {
  const r = autoRun({ throttle: false, fetched: true });
  return r?.line ?? (r?.state === 'up-to-date' ? null : `SYNC: ${BASE} was not brought up to ${REMOTE}/${BASE} now; ${CLI} sync does it.`);
}

/** `ravenseat sync` (the usage is usage/sync.txt). */
export function cmdSync() {
  const args = a.slice(1);
  const unknown = args.filter((x) => x !== '--dry-run' && x !== '--auto');
  if (unknown.length) die(`${USE}\n(unknown: ${unknown.join(' ')})`, 2);
  const dryRun = args.includes('--dry-run');
  if (args.includes('--auto')) {
    if (dryRun) die(`${USE}\n(--auto and --dry-run do not go together: --auto changes the base only in the safe fast-forward case)`, 2);
    if (queueBranchId()) die(`${CLI} sync runs from the main checkout, not from the track worktree of ${queueBranchId()}. Nothing was done.`);
    const r = autoRun({ throttle: false });
    const states = { 'no-remote': `No usable remote ${REMOTE} in this repository: nothing to sync.`, 'up-to-date': `${BASE} already has everything in ${REMOTE}/${BASE}: nothing to sync.`, 'fetch-failed': `${CLI} sync --auto: git fetch ${REMOTE} ${BASE} failed. ${BASE} was not changed.`, 'merge-busy': `A merge is under way: ${BASE} was not changed; the pulse tries again (or ${CLI} sync waits for it).` };
    console.log(r?.line ?? states[r?.state] ?? 'nothing to do');
    if (r?.state === 'fetch-failed' || r?.state === 'failed') process.exitCode = 1;
    return;
  }
  // The remote and branch names go to git as arguments: one that starts with "-" would be read as an option.
  if ([REMOTE, BASE].some((n) => !n || String(n).startsWith('-')))
    die(`${CLI} sync: the remote (${REMOTE}) or base branch (${BASE}) in queue.config.json is not a plain name. Nothing was done.`);
  if (!G.hasRemote(gitRead, REMOTE)) {
    console.log(`No remote ${REMOTE} in this repository: nothing to sync.`);
    return;
  }
  refuseUnsafe({ dryRun });
  // SYNC-BATCH-LOCK-1: a batch gates without the merge lock, so a sync that changes the base waits for it, before the
  // lock and once more under it (a batch that started in between: the lock goes back and the wait starts again).
  // M13 (review 18.12): then the checkout is checked again under the lock (HEAD on the base, no git operation in
  // progress, the git surface): the wait may have been long, and the fast-forward moves whatever HEAD is.
  const release = BM.lockOutsideBatch({
    dryRun,
    waitForBatch: () => waitForBatch(),
    takeLock,
    batchBusy: () => mergeFamilyBusy({ batchOnly: true }),
    recheck: () => refuseUnsafe({ dryRun }),
  });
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
    console.log(`${BASE} already has everything in ${remoteRef}: nothing to sync.${ahead ? ` ${ahead} commit(s) held, not pushed.` : ''}`);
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
    const health = afterSync({ from: baseTip, to: remoteTip, mode: 'fast-forward', remoteRef, behind, ahead });
    if (health) console.log(health);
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
  const health = afterSync({ from: baseTip, to: commit, mode: 'merge', remoteRef, behind, ahead });
  if (health) console.log(health);
  release();
}
