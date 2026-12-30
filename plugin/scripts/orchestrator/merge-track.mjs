#!/usr/bin/env node
// =============================================================
// merge-track.mjs: merges one track branch into baseBranch (config().baseBranch) and resolves the most common conflicts
// automatically. See docs/orchestration.md.
//
// WHY: when several tracks work in parallel, they often add blocks at the end of the same files (registries, lists,
// translations, test lists). Git sees two insertions at the same place as a conflict, and the sides often share lines (a
// closing "}" or "];"). Resolving this by hand per track is slow and error prone: conflict markers
// get committed, or a missing comma joins two strings together.
//
// HOW: git merges first. For each file in conflict the script does its OWN three-way merge from base (:1:), HEAD (:2:)
// and branch (:3:), instead of cutting in git's markers:
//   * text files: the changes from each side against base (git diff -U0) are applied to base.
//       - changes in different places: both are included
//       - insertions at the same place: HEAD's first, then the branch's
//       - the same base lines changed identically on both sides (for example a comma added to the previous element): the
//         changed lines once, then the rest from HEAD, then the rest from the branch
//       - otherwise: a real conflict, resolved by hand
//     In SQL and JS/TS a missing comma is inserted where HEAD's block ends with list values and the branch's block
//     starts with a new one.
//   * translation files (JSON under a locales/ folder): the HEAD text, plus top-level keys the branch has added, inserted
//     verbatim. Checked three-way against base; a text the branch changed that HEAD's side would replace is a real conflict.
//
// AFTERWARDS the affected files are validated: no conflict markers, JSON parses, `node --check` on JS, and in SQL files that
// were merged automatically: list values or tuples without a comma before a new one. If everything is green, the merge is
// committed. Otherwise the merge is left in place (git merge --abort to undo), and the script says what must be resolved by
// hand. The project's own gates (gates.mjs) are run by `queue.mjs merge` after this script, not here.
//
// BEFORE the merge: the guard check (lib/mergeGuard.js). If the branch touches a protected path (config().protectedPaths:
// .claude/, the orchestrator scripts, hooks, agents, queue.config.json, package.json and so on) that the task does not
// own in queue.json, the merge stops (exit 4). Other files outside the ownership only give a warning.
//
// With migrations turned on (config().migrations.folder) it also reports SQL functions that the branch rewrites entirely
// (create or replace) and that another track in the same wave has also rewritten. Then the one with the highest
// migration number wins, and the other's change silently disappears.
//
// THE TIP: what is merged is one commit, never "whatever the branch points at by then". With --tip <sha> (ravenseat merge
// passes the tip its checks ran on: the red gate at receive, the done command, the focus markers) the branch must still
// point there, or nothing is merged (exit 6): a commit that landed after the checks has had no receive and no review.
// Without --tip the tip is read once at the start. The guard, the trial merge and `git merge` all use that sha, and the
// merge commit must have it as its second parent (review 2026-11-11, G2).
//
// THE TRIAL MERGE before the real one (git >= 2.38): `git merge-tree --write-tree HEAD <sha>` writes objects only, never
// the index, the checkout or a ref. Each conflicting file it names goes through the same text merge as below, in memory.
// A file that would have to be resolved by hand stops the merge BEFORE git touches the checkout, so a conflict never
// leaves the main tree in the middle of a merge (review 2026-11-11, V2). An older git keeps the old way (with a note):
// the merge is then left in place for such a file.
//
// SQUASH (GITFLOW-2, merge.strategy "squash", opt-in): `git merge --squash <sha>`, the same conflict handling and
// checks, then ONE commit with one parent (the base before), the task's subject and the Queue-Task and Queue-Tip
// trailers; the repo's commit hooks run on it. A conflict by hand, a failed check or a refused commit undoes the squash
// (git reset --merge), so the base never moves. git.commitStyle "conventional" gives "<type>(<area>): <title> (<id>)"
// for a merge or a squash (lib/batchMerge.js conventionalSubject). The defaults (merge, plain) are as before.
//
// AFTER a successful merge the track worktree is cleaned up (cleanup-worktree.mjs: the links are removed as links, then
// `git worktree remove` without --force). The branch is kept here (`ravenseat merge` deletes a merged queue branch at the very end). The cleanup is best effort: it never turns a successful merge
// into exit ≠ 0, and locked, dirty or unmerged worktrees are left alone.
//
// USE:
//   node scripts/orchestrator/merge-track.mjs <branch> [--tip <sha>] [--wave-base <sha>] [--without-commit]
//                                             [--keep-worktree] [--allow-guard]
//     --tip <sha>        the commit of the branch that was checked; it is what is merged, and a branch that has moved
//                        since stops the merge (exit 6)
//     --wave-base <sha>  the base branch commit the wave started from (for the check of functions rewritten by several tracks)
//     --without-commit       resolve and validate, but do not commit (the merge is left in place)
//     --keep-worktree   do not clean up the track worktree after the merge
//     --allow-guard     merge even if the branch touches protected paths it does not own (logged as "guard-overridden"
//                       in the time log). Without it: exit 4 BEFORE the merge, with the list.
//     --check-only <ref> run the guards with <ref> in place of HEAD, then stop: 0 passed, nothing is merged
//   Exit: 0 merged, 1 merge or validation failed, 2 usage or no diff, 3 identity guard, 4 merge guard,
//         5 a merge, rebase, cherry-pick or revert is already in progress in the checkout (nothing was merged),
//         6 the branch moved after the checks (--tip; nothing was merged).
// NB: never use String.replace with a replacement text that may contain "$" (patterns such as $& are interpreted); build with slice.
// =============================================================

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { cleanupWorktree } from './cleanup-worktree.mjs';

const require = createRequire(import.meta.url);
// WINHIDE-1: every process call in this merge defaults to windowsHide, however the merge was started.
require('./lib/hideWindows.cjs').installHideDefault();
const { config } = require('./lib/queueConfig.js');
const CLI = require('./lib/projectRoot.js').cliCommand();
/** LOCK-SOFT-1: a merge stop on a soft-locked file counts in the follow entry F-LOCK-SOFT-1 (best effort, never stops the merge). */
function logSoftConflicts(lines) {
  try {
    const soft = require('./lib/logic/conflicts.js').softConflictFiles(lines.map((x) => String(x).split(': ')[0]));
    if (!soft.length) return;
    spawnSync(
      process.execPath,
      [require.resolve('./queue.mjs'), 'follow', 'log', 'F-LOCK-SOFT-1', '--value', 'conflicts=1', '--text', `soft-lock merge stop: ${soft.join(', ')}`, '--source', 'merge-track'],
      { stdio: 'ignore' },
    );
  } catch {
    /* counting must never break a merge */
  }
}
const K = config();

const args = process.argv.slice(2);
const val = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const waveBase = val('--wave-base');
const tipArg = val('--tip');
// MERGE-REUSE-1: the track's gate class (lib/gateClass.js, the list receive ran), so the evidence match asks for the
// same commands. Without it: gates.quick, as before.
const gateClass = val('--gate-class');
// MERGE-ONCE-1: the base branch the merge is for, when this runs in a staging copy on a detached HEAD (ravenseat merge
// tests the merged tree there and moves the base only after green). The merge message names it, as git would.
const intoArg = val('--into');
const branch = args.find(
  (a, i) =>
    !a.startsWith('--') && !['--wave-base', '--tip', '--gate-class', '--into', '--check-only'].includes(args[i - 1]),
);
// PR-FLOW-1: every guard below, against <ref> in place of HEAD, and then the end: nothing is merged. For a branch that is
// delivered as a pull request (cli/merge/pullRequest.mjs), so both ways out pass the same guards.
const CHECK_ONLY = args.includes('--check-only');
const AGAINST = CHECK_ONLY ? val('--check-only') : 'HEAD';
if (CHECK_ONLY && (!AGAINST || AGAINST.startsWith('-'))) {
  console.error('--check-only needs the ref to check against, such as refs/remotes/origin/main. Nothing was checked.');
  process.exit(2);
}
const WITHOUT_COMMIT = args.includes('--without-commit');
const KEEP_WORKTREE = args.includes('--keep-worktree');
const ALLOW_GUARD = args.includes('--allow-guard');
if (!branch) {
  console.error(
    `Use: ${CLI} merge-track <branch> [--tip <sha>] [--wave-base <sha>] [--without-commit] [--keep-worktree] [--allow-guard]`,
  );
  process.exit(2);
}
// HOST-OWNER-1: an override from under Codex or Antigravity is refused, as in queue.mjs (this script also runs on its own).
{
  const refused = require('./lib/approval/hostOwner.js').check({ name: 'merge-track', args, config: K });
  if (refused) {
    console.error(refused);
    process.exit(1);
  }
}

// Best-effort cleanup of the track worktree after a successful merge. One log line; an error here NEVER makes the merge
// fail (exit stays 0).
function cleanupAfterMerge() {
  if (KEEP_WORKTREE) {
    console.log('Worktree: kept (--keep-worktree).');
    return;
  }
  try {
    const r = cleanupWorktree(branch, { against: 'HEAD' });
    console.log(`Worktree: ${r.status}: ${r.message}`);
  } catch (e) {
    console.log(`Worktree: the cleanup failed, the merge stands: ${e.message}`);
  }
}

// core.quotepath=off: git gives a path with non-ASCII characters as it is, not quoted with octal escapes. Every path list
// below is read as plain paths (the guard, the conflicts, the staged and changed files; review 2026-11-11, S1).
const QUOTE_OFF = ['-c', 'core.quotepath=off'];
// WINHIDE-1: windowsHide on the wrappers too (a merge runs below a detached auto batch; installHideDefault above covers
// the other calls in this file).
const git = (...a) => execFileSync('git', [...QUOTE_OFF, ...a], { encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true });
const gitOk = (...a) => spawnSync('git', [...QUOTE_OFF, ...a], { encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true });

// Identity guard BEFORE merge: merge commits must have the owner's real git identity. A test identity left behind
// in the repo config (for example from a test of this script) would otherwise end up in all merge commits.
// Tests for this script must use a temporary repo.
{
  const GI = require('./lib/gitIdentity.js');
  const { ident, refused } = GI.readIdentity();
  if (refused) {
    process.stderr.write(
      `The identity guard stopped the merge: the git identity looks like a test or is missing (${ident || 'none'}). ` +
        `Set it first: ${GI.IDENTITY_FIX}\n`,
    );
    process.exit(3);
  }
}

// An unfinished merge, rebase, cherry-pick or revert in this checkout BEFORE anything else (review 2026-11-02, M6):
// with MERGE_HEAD from an earlier conflict, `git merge <branch>` fails with "unmerged files", the conflict list is the
// earlier merge's files, and this script would resolve and commit THAT merge and report this branch as merged.
/** Where this checkout's MERGE_HEAD is when a merge is open (null: not known, git is asked). */
let mergeHeadFile = null;
{
  const ML = require('./lib/mergeLock.js');
  // MERGE-GATE-GIT-1: where the five marker files are, in one git call (whether one is there is looked at on disk). An
  // answer that is not one line per name: each name is asked on its own, as before.
  const markers = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];
  const all = spawnSync('git', ['rev-parse', ...markers.flatMap((m) => ['--git-path', m])], { encoding: 'utf8', windowsHide: true });
  const paths = all.status === 0 ? all.stdout.split(/\r?\n/).filter((l) => l.trim()) : [];
  if (paths.length === markers.length) mergeHeadFile = path.resolve(paths[0].trim());
  const gitPath = (name) => {
    const i = markers.indexOf(name);
    if (i >= 0 && paths.length === markers.length) return path.resolve(paths[i].trim());
    const r = spawnSync('git', ['rev-parse', '--git-path', name], { encoding: 'utf8' });
    return r.status === 0 && r.stdout.trim() ? path.resolve(r.stdout.trim()) : null;
  };
  const found = ML.gitInProgress(gitPath);
  if (found.length) {
    const tip = spawnSync('git', ['rev-parse', '-q', '--verify', `refs/heads/${branch}`], { encoding: 'utf8' });
    const own = tip.status === 0 ? (tip.stdout || '').trim() : ''; // no branch tip read: no match claimed
    const lines = [];
    for (const x of found)
      lines.push(
        `A ${x.kind} is in progress in this checkout (${x.marker}${x.sha ? ` ${x.sha.slice(0, 12)}` : ''}` +
          `${x.sha && x.sha === own ? `, the tip of ${branch}` : ''}). Finish it (${x.finish}) or undo it (${x.undo}).`,
      );
    process.stderr.write(`${lines.join('\n')}\nNothing was merged.\n`);
    process.exit(5);
  }
}

// ---- The tip: the one commit this run merges (G2) ------------------------------------------------------------------
// Read once. Every git command below uses TIP, never the branch name, so a commit that lands on the branch while this
// script runs is not merged either. With --tip the branch must still be there: the checks ran on that commit.
// MERGE-GATE-GIT-1: the branch, --tip and HEAD in one git call (HEAD_AT_CHECKS: what the guard's diff below is against).
// When git cannot resolve one of them, each is asked on its own, so the stop names the one that failed, as before.
const REFS = [branch, ...(tipArg ? [tipArg] : []), AGAINST];
const REF_SHAS = (() => {
  const r = gitOk('rev-parse', ...REFS.map((ref) => `${ref}^{commit}`));
  const lines = r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
  return lines.length === REFS.length && lines.every((l) => /^[0-9a-f]{40,64}$/.test(l)) ? lines : null;
})();
const HEAD_AT_CHECKS = REF_SHAS ? REF_SHAS[REFS.length - 1] : null;
const TIP = (() => {
  const sha = (ref) => {
    if (REF_SHAS) return REF_SHAS[REFS.indexOf(ref)];
    const r = gitOk('rev-parse', '-q', '--verify', `${ref}^{commit}`);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const now = sha(branch);
  if (!now) {
    console.error(`Not merged: ${branch} is not a branch or commit here.`);
    process.exit(2);
  }
  if (!tipArg) return now;
  const checked = sha(tipArg);
  if (!checked) {
    console.error(`Not merged: --tip ${tipArg} is not a commit here.`);
    process.exit(2);
  }
  if (checked === now) return checked;
  const newer = gitOk('log', '--oneline', '--no-decorate', '-n', '10', `${checked}..${now}`).stdout.trim();
  console.error(
    `Not merged: ${branch} moved after the checks. They ran on ${checked.slice(0, 12)}; the branch is now at ` +
      `${now.slice(0, 12)}.\n` +
      (newer
        ? `Commits that came after the checks:\n${newer.split('\n').map((l) => `  ${l}`).join('\n')}\n`
        : 'The branch was rewritten (the checked commit is not under its tip).\n') +
      `The new commits have had no receive and no review. Run ${CLI} receive <id> again (the gates and the review), ` +
      'then merge. Nothing was touched.',
  );
  process.exit(6);
})();
// The subject git itself would write for `git merge <branch>` (with the default merge.suppressDest): the branch name
// stays in it, so the queue still finds the task in the base's history (lib/logic/commits.js queueIdFromMerge).
// One message writer (BM-2): lib/batchMerge.js subjectFor/messageFor, shared with the batch merge.
const BM = require('./lib/batchMerge.js');
// GIT-SIGN-1: messageFor adds commits.trailers, so a task without an issue link gets them too.
const mergeMessage = (into) => BM.messageFor({ branch }, { into, config: K });
// GIT-SIGN-1: ravenseat's commits here (merge, changelog amend, merge conclusion) run through lib/commitSign.js: with
// commit.gpgsign on, a time limit and one COMMIT SIGNING line first in stderr. Same cwd, env and prefix as gitOk.
const CS = require('./lib/commitSign.js');
const commitOk = (what, ...a) => CS.commitOk({ cfg: K, what, cwd: process.cwd(), env: process.env, prefix: QUOTE_OFF }, ...a);

// Windows locks large files for a moment after git has written them (virus scanner or file watcher): the write gives
// UNKNOWN/EBUSY/EPERM. Try again a few times with a short pause before giving up.
function writeWithNewAttempt(file, text) {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.writeFileSync(file, text);
      return;
    } catch (e) {
      if (attempt >= 10 || !['UNKNOWN', 'EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 * attempt);
    }
  }
}
// ---- 0) Guard check: protected paths need ownership ---------------------------------------------------------------
// Hooks, settings, agent definitions, orchestrator scripts, the queue config and package.json can only be changed by a
// task that owns the path (owned_files/shared_patch in queue.json). Otherwise the merge stops BEFORE it starts;
// --allow-guard overrides and is logged. The logic and the rules are in lib/mergeGuard.js, the list in
// config().protectedPaths. The diff is HEAD...<branch> (the branch's own changes since the fork point), so base branch
// commits merged into the branch are not counted as the track's.
/**
 * The files the merge writes, from the guard's diff, for the user's own work check: the list `git diff --name-only -z`
 * gives (a moved file by its new name only, each path byte for byte, never trimmed as lib/mergeGuard.js readDiff does).
 */
let incomingFiles = null;
function newNames(nameStatusZ) {
  const fields = nameStatusZ.split('\0');
  const out = [];
  for (let i = 0; fields[i]; ) {
    i += /^[RC]/.test(fields[i]) ? 2 : 1; // a rename or a copy: the old name first, then the new one
    if (fields[i]) out.push(fields[i]);
    i += 1;
  }
  return out;
}
{
  const G = require('./lib/mergeGuard.js');
  const { dataFolder, timeLog } = require('./lib/queueConfig.js');
  const id = G.taskIdFromBranch(branch, K.branchPrefix);
  let task = null;
  // The agent files of the custom helpers (ravenseat helpers add) are protected like .claude/, also when protectedPaths was
  // changed: a track cannot rewrite an approved helper without owning its file.
  let helperPaths = [];
  // Every task, for the ownership check: a file another active task owns stops the merge (lib/mergeGuard.js foreignOwners).
  let allTasks = [];
  try {
    const queue = JSON.parse(fs.readFileSync(path.join(dataFolder(), 'queue.json'), 'utf8'));
    const tasks = queue.tasks || [];
    allTasks = tasks;
    task = tasks.find((o) => o.branch === branch) ?? (id ? tasks.find((o) => o.id === id) : null) ?? null;
    // MACH-MERGE-1: work built on another machine needs the owner's yes. Asked here too: receive names this script as the
    // merge by hand, and a merge that went through its own checks minutes ago reads the answer once more. Then the commits
    // themselves (tipStop): a sha, another spelling or another task's branch can bring in the same work.
    const MACHINE = require('./lib/machineHold.js');
    const machine =
      MACHINE.mergeStop(task, queue) ??
      MACHINE.tipStop(TIP, queue, {
        base: HEAD_AT_CHECKS ?? AGAINST,
        branchOf: (o) => o.branch || `${K.branchPrefix ?? 'queue/'}${o.id}`,
        git: (a) => {
          const r = gitOk(...a);
          return { code: r.status ?? 1, out: r.stdout ?? '' };
        },
      });
    if (machine) {
      console.error(`STOP: ${machine}. Nothing was merged.`);
      process.exit(2);
    }
    const HELP = require('./lib/queueHelpers.js');
    helperPaths = HELP.customPaths(HELP.helperSetup(K, queue));
  } catch (e) {
    // No queue here (a wave track or a test): empty ownership, so every protected path stops. BM-HELPER-RED-1 review
    // (security L1): a queue.json that is there but cannot be read, or helpers that cannot be read, stops the merge (fail
    // closed, as the batch does with helperError in cli/merge.mjs): without the helper paths a helper agent file would
    // only warn.
    if (e?.code !== 'ENOENT') {
      console.error(`Guard check: queue.json or the custom helper paths could not be read (${String(e?.message ?? e).split('\n')[0]}); the merge stops (fail closed). Fix queue.json and merge again.`);
      process.exit(2);
    }
  }
  const taskName = task?.id ?? id;
  // -z: NUL separated and never quoted, so a path with æøå, a tab or a quote reaches the guard as it is (lib/mergeGuard.js readDiff).
  const diff = gitOk('diff', '--name-status', '-z', '-M', `${AGAINST}...${TIP}`);
  if (diff.status !== 0) {
    console.error(`Guard check: could not get the diff ${AGAINST}...${TIP.slice(0, 12)} (${branch}):\n${diff.stderr}`);
    process.exit(2);
  }
  const changes = G.readDiff(diff.stdout);
  incomingFiles = newNames(diff.stdout);
  const guard = G.assessGuard({
    changes,
    ownedFiles: task?.owned_files ?? [],
    sharedPatch: task?.shared_patch ?? [],
    migrBlock: task?.migr_block ?? null,
    migrations: K.migrations,
    protectedPaths: G.withPaths(Array.isArray(K.protectedPaths) ? K.protectedPaths : undefined, helperPaths),
    allowGuard: ALLOW_GUARD,
    dependencyFiles: K.dependencyFiles,
    // mergeGuard.mode is always on (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js): "warn" in the config is ignored, the guard stops.
    // Only mergeGuard.warnOnly (a test folder) still turns a protected path into a warning.
    mode: 'stop',
    stopAll: K.mergeGuard?.stopAll === true,
    ...(Array.isArray(K.mergeGuard?.warnOnly) ? { warnOnly: K.mergeGuard.warnOnly } : {}),
  });
  if (guard.guardWarned.length > 0) {
    console.log(
      `WARNING protected path (${taskName ?? branch}): ${guard.guardWarned.length} file(s) the task does not own, merged ` +
        `because the path is a test folder (mergeGuard.warnOnly) or outside the merge stop floor (mergeGuard.stopAll true makes it a stop). Read the diff (git diff ${AGAINST}...${branch} -- <path>):`,
    );
    for (const b of guard.guardWarned.slice(0, 30)) console.log(`  ${b.path}  (${b.reason})`);
    if (guard.guardWarned.length > 30) console.log(`  … and ${guard.guardWarned.length - 30} more`);
  }
  if (guard.warned.length > 0) {
    console.log(
      `WARNING dependency file(s) changed (${taskName ?? branch}): ${guard.warned.join(', ')}. They can run code on install ` +
        `and hold check settings, so read the diff (git diff ${AGAINST}...${branch} -- <path>). dependencyFiles: "stop" in ` +
        'queue.config.json makes this a stop.',
    );
  }
  if (guard.drift.length > 0) {
    console.log(
      `WARNING ownership drift (${taskName ?? branch}): ${guard.drift.length} file(s) outside owned_files + shared_patch:`,
    );
    for (const f of guard.drift.slice(0, 30)) console.log(`  ${f}`);
    if (guard.drift.length > 30) console.log(`  … and ${guard.drift.length - 30} more`);
  }
  if (guard.autoOwned?.length) {
    console.log(
      `NOTE ${taskName ?? branch}: ${guard.autoOwned.length} new test file(s) counted as owned: ${guard.autoOwned.slice(0, 10).join(', ')}${guard.autoOwned.length > 10 ? ', …' : ''}`,
    );
  }
  // A queue task without owned_files merges freely, so the owner at least sees what it changed. A wave track has no task.
  if (task && guard.unlisted.length > 0) {
    console.log(`NOTE ${taskName}: no owned_files, and this merge changes ${guard.unlisted.length} file(s). Check that they fit the mission:`);
    for (const f of guard.unlisted.slice(0, 30)) console.log(`  ${f}`);
    if (guard.unlisted.length > 30) console.log(`  … and ${guard.unlisted.length - 30} more`);
  }
  if (guard.violations.length > 0) {
    const list = guard.violations.map((b) => `  ${b.path}  (${b.reason})`).join('\n');
    if (guard.stop) {
      const OFA = require('./lib/ownedFilesAdd.js');
      const id = taskName ?? '<id>';
      const files = guard.violations.map((b) => b.path);
      console.error(
        `\nGUARD: ${branch} changes protected paths that the task${taskName ? ` ${taskName}` : ''} does not own:\n${list}\n\n` +
          'Hooks, settings, agents, orchestrator scripts, the queue config and package.json can run code with the owner\'s rights.\n' +
          'The test, lint and type configs (vitest.config.*, tsconfig*.json, pytest.ini …) can switch checks off.\n' +
          `Read the diff (git diff ${AGAINST}...${branch} -- <path>). If the change is intended:\n` +
          `${OFA.ownerAddQuestion(id, files)}: ${OFA.ownerAddCommand(id, files, { cli: CLI })}\n` +
          'Then merge again (--allow-guard goes past it once instead, logged as "guard-overridden"). Nothing was merged.',
      );
      process.exit(4);
    }
    console.log(`GUARD OVERRIDDEN (--allow-guard) for ${branch}:\n${list}`);
    try {
      require('./lib/timeLogArchive.js').appendText( // through the monthly rotation (B5)
        timeLog(),
        `${JSON.stringify({
          time: new Date().toISOString(),
          wave: task ? 'queue' : null,
          track: taskName ?? branch,
          event: 'guard-overridden',
          branch,
          paths: guard.violations.map((b) => b.path),
        })}\n`,
      );
    } catch (e) {
      console.error(`  (could not log guard-overridden: ${e.message})`);
    }
  }
  // A pull request that comes back from a fix round carries the wiring ravenseat put in the shared files itself, for the
  // two checks below. The protected paths above get no such pass: that wiring never touches one.
  const wired = require('./lib/pullRequest.js').wiredOnly({
    wired: CHECK_ONLY ? task?.pr?.wired : [],
    against: AGAINST,
    tip: TIP,
    git: (a) => {
      const r = gitOk(...a);
      return r.status === 0 ? r.stdout : null;
    },
  });
  if (wired.size) console.log(`NOTE ${taskName ?? branch}: only ravenseat's own wiring changes ${[...wired].join(', ')}.`);
  const changedPaths = G.readDiff(diff.stdout)
    .flatMap((e) => (e.status === 'C' ? e.paths.slice(1) : e.paths))
    .filter((p) => !wired.has(p));
  // A file another active task owns (running, in review or picked): that task is building on it now, so the merge stops
  // here instead of going in with a warning. Same exit code and override as the protected paths.
  const foreign = G.foreignOwners(
    changedPaths,
    task,
    allTasks,
    // HF-6: a task in review holds only what its branch changed (diff from this HEAD, the base before the merge).
    { sharedPatchCollides: K.ownership?.sharedPatchCollides !== false, changedOf: G.branchChangedOf({ cwd: process.cwd(), base: AGAINST }) },
  );
  if (foreign.length > 0) {
    // via 'shared_patch' (B4): the path is in this task's shared_patch, which no longer covers a file another task owns.
    const list = foreign
      .map((f) => `  ${f.path}  (owned by ${f.owner}${f.via === 'shared_patch' ? ", in this task's shared_patch" : ''})`)
      .join('\n');
    const viaPatch = foreign.some((f) => f.via === 'shared_patch')
      ? '\nA path in shared_patch does not cover a file another active task owns (ownership.sharedPatchCollides, on by\n' +
        'default). Turning it off is a confirmed weakening: ravenseat settings set ownership.sharedPatchCollides off\n' +
        `--i-understand --by owner ${require('./lib/ownedFilesAdd.js').OWNER_SAID}, after the owner's yes in chat.`
      : '';
    // Friction: this stops the merge (exit 4) until --allow-guard per merge. ownership.foreignStop "warn" (default
    // "stop"; a weakened guard doctor names) prints the files as one WARNING block, and the merge goes on.
    const foreignWarn = K.ownership?.foreignStop === 'warn' && !ALLOW_GUARD;
    if (foreignWarn)
      console.log(`WARNING ownership (${taskName ?? branch}): ${foreign.length} file(s) another active task owns, merged because ownership.foreignStop is "warn":\n${list}`);
    else if (!ALLOW_GUARD) {
      console.error(
        `\nOWNERSHIP: ${branch} changes file(s) that another active task owns:\n${list}\n\n` +
          'That task is building on them now, so this merge would change them under it. Read the diff\n' +
          `(git diff ${AGAINST}...${branch} -- <path>). Not intended: a fix round that leaves the file alone. Intended: merge\n` +
          'the owner task first. To merge now anyway (logged as "guard-overridden"):\n' +
          `${require('./lib/ownedFilesAdd.js').ownerMergeAsk(taskName ?? '<id>', foreign.map((f) => f.path), {
            why: `Active work in ${[...new Set(foreign.map((f) => f.owner))].join(', ')} owns it and would change under it.`,
            advice: 'no, merge that task first',
            cli: CLI,
          })}\nNothing was merged.` +
          viaPatch,
      );
      process.exit(4);
    }
    // An override is the owner's flag, logged; the warn mode is a setting, so it writes no override row.
    if (!foreignWarn) console.log(`OWNERSHIP OVERRIDDEN (--allow-guard) for ${branch}:\n${list}`);
    if (!foreignWarn) try {
      require('./lib/timeLogArchive.js').appendText( // through the monthly rotation (B5)
        timeLog(),
        `${JSON.stringify({
          time: new Date().toISOString(),
          wave: 'queue',
          track: taskName ?? branch,
          event: 'guard-overridden',
          branch,
          foreign,
        })}\n`,
      );
    } catch (e) {
      console.error(`  (could not log guard-overridden: ${e.message})`);
    }
  }
  // A hotspot (shared config: routes, registries, i18n, feature flags; `hotspots` in queue.config.json, lib/hotspots.js)
  // changed without the task's hotspot_patch: the change was not agreed, so the merge stops. Same exit code and override.
  const H = require('./lib/hotspots.js');
  const hot = H.unagreed(
    changedPaths,
    task,
    H.hotspotsOf(K),
  );
  if (hot.length > 0) {
    const list = hot.map((p) => `  ${p}`).join('\n');
    if (!ALLOW_GUARD) {
      console.error(
        `\nHOTSPOT: ${branch} changes shared config that was not agreed (hotspots in queue.config.json):\n${list}\n\n` +
          "Parallel tracks break each other on these files. The track's report should say what to add where (a wiring\n" +
          'spec); the orchestrator makes that change after the merge. Not intended: a fix round that leaves the file\n' +
          'alone. Agreed for this task: its hotspot_patch names the path (one task at a time). To merge now anyway (logged\n' +
          'as "guard-overridden"):\n' +
          `${require('./lib/ownedFilesAdd.js').ownerMergeAsk(taskName ?? '<id>', hot, {
            why: 'It is shared config that was not agreed for this task, and parallel tracks can break each other on it.',
            advice: 'no, let the orchestrator make that change after the merge',
            cli: CLI,
          })}\nNothing was merged.`,
      );
      process.exit(4);
    }
    console.log(`HOTSPOT OVERRIDDEN (--allow-guard) for ${branch}:\n${list}`);
    try {
      require('./lib/timeLogArchive.js').appendText( // through the monthly rotation (B5)
        timeLog(),
        `${JSON.stringify({ time: new Date().toISOString(), wave: task ? 'queue' : null, track: taskName ?? branch, event: 'guard-overridden', branch, hotspots: hot })}\n`,
      );
    } catch (e) {
      console.error(`  (could not log guard-overridden: ${e.message})`);
    }
  }
}

{ const uhStop = require('./lib/lifecycle.js').beforeMergeStep({ branch, tip: TIP, prefix: K.branchPrefix }); if (uhStop.stop) process.exit(4); }
require('./lib/ratchetMerge.js').checkBaselinesAtMerge({ branch, tip: TIP, base: AGAINST, allowGuard: ALLOW_GUARD, branchPrefix: K.branchPrefix, logFile: require('./lib/queueConfig.js').timeLog() });
if (CHECK_ONLY) {
  console.log(`Guards passed for ${branch} at ${TIP.slice(0, 12)} against ${AGAINST}. Nothing was merged (--check-only).`);
  process.exit(0);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-track-'));

// ---- 1) Merge ------------------------------------------------------------------------
// Read anew here, never HEAD_AT_CHECKS: a before.merge hook has run since. Commit and branch in one git call; an answer
// in another shape: each on its own, as before.
const headRead = gitOk('rev-parse', 'HEAD', '--abbrev-ref', 'HEAD');
const [headSha, headBranch] = headRead.status === 0 ? headRead.stdout.split(/\r?\n/).map((l) => l.trim()) : [];
const now = intoArg || headBranch || git('rev-parse', '--abbrev-ref', 'HEAD').trim();
// The base tip before the merge (MRG-R1): a branch that already holds it gives a merge commit with the tip's own tree.
const HEAD_BEFORE = /^[0-9a-f]{40,64}$/.test(headSha ?? '') ? headSha : git('rev-parse', '--verify', 'HEAD').trim();
console.log(`Merging ${branch} at ${TIP.slice(0, 12)} into ${now} …`);
// The user's own work in this checkout (lib/mergeUserWork.js, one check with the staged merge in cli/merge/mergeSteps.mjs):
// stale index entries equal to HEAD are cleaned, then a stop before git touches anything on staged changes, or on
// uncommitted work in a file the branch changes. git merge would refuse either, after its own save and restore of the
// working tree, which with core.autocrlf rewrites the user's other files (red team flow 3 and RT-01).
{
  // The guard's file list stands for HEAD...TIP only while HEAD is the commit it was read against; else it is read again.
  const same = incomingFiles && HEAD_AT_CHECKS === HEAD_BEFORE;
  const own = require('./lib/mergeUserWork.js').checkUserWork({ cwd: process.cwd(), ...(same ? { incoming: incomingFiles } : { tip: TIP }), branch });
  for (const f of own.cleaned) console.log(`  cleaned stale index for ${f} (equal to HEAD)`);
  if (own.stop) {
    console.error(own.stop);
    process.exit(1);
  }
}
// The merge itself runs after the text merge's helpers below (1b and 1c), so the trial merge can use them.

// ---- 2) Three-way merge per file -------------------------------------------------------
// The stage as bytes (null when it does not exist). Read as a Buffer, never straight as utf8: a binary or non-UTF-8 stage
// would otherwise turn into text with U+FFFD in it before anything could see that (review 2026-11-11, G1).
const stage = (n, file) => {
  const r = spawnSync('git', [...QUOTE_OFF, 'show', `:${n}:${file}`], { maxBuffer: 256 << 20 });
  return r.status === 0 ? r.stdout : null;
};
// Why a stage cannot go through the text merge, or null. A NUL byte is how git itself tells binary from text (in the first
// 8000 bytes); text that does not survive a round trip through utf8 (Latin-1, an encrypted or filtered blob) would be
// written back changed. Both go to the owner: the text merge would return the base and drop both sides' changes.
function notText(buf) {
  if (buf.subarray(0, 8000).includes(0)) return 'binary file, both sides changed it (resolve by hand)';
  if (!Buffer.from(buf.toString('utf8'), 'utf8').equals(buf)) return 'not UTF-8 text, the text merge would change its bytes (resolve by hand)';
  return null;
}

// Changes from base to side as hunks: { a: start line (0-based) in base, n: number of base lines, new: [lines] }.
function hunker(base, side, name) {
  const fb = path.join(tmp, `${name}.base`);
  const fside = path.join(tmp, `${name}.side`);
  fs.writeFileSync(fb, base);
  fs.writeFileSync(fside, side);
  const r = spawnSync(
    'git',
    ['diff', '--no-index', '-U0', '--no-color', '--diff-algorithm=myers', fb, fside],
    {
      encoding: 'utf8',
      maxBuffer: 256 << 20,
    },
  );
  // git diff --no-index exits 1 when the files differ and 0 when not; anything else (or no start) is a failed diff,
  // whose empty output would read as "nothing changed": stop instead (fails closed).
  if (r.error || (r.status !== 0 && r.status !== 1))
    throw new Error(`git diff --no-index failed (${r.error?.code ?? `exit ${r.status}`}): ${String(r.stderr ?? '').trim().slice(0, 200)}`);
  // A diff git calls binary has no hunks, and no hunks would read as "nothing changed" (G1). The stages are checked for
  // this before the text merge; this is the last stop if git still judges the pair binary (a .gitattributes rule).
  if (/^Binary files .* differ$/m.test(r.stdout)) throw new BinaryDiff();
  const out = [];
  let cur = null;
  for (const l of r.stdout.split('\n')) {
    const h = l.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (h) {
      const bStart = Number(h[1]);
      const bCount = h[2] === undefined ? 1 : Number(h[2]);
      // For a pure insertion (bCount = 0) bStart points to the line BEFORE the insertion.
      cur = { a: bCount === 0 ? bStart : bStart - 1, n: bCount, new: [] };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (l.startsWith('+')) cur.new.push(l.slice(1)); // the "+++" file header is above the first hunk: "+++x" here is the line "++x"
  }
  return out;
}

// A line that consists only of list values ('a' or 'a', 'b') and does not end with a comma.
const LIT = `('[^']*'|"[^"]*")`;
const LIST_LINE = new RegExp(`^\\s*${LIT}(\\s*,\\s*${LIT})*\\s*(--.*|//.*)?$`);
const LAST_VALUE = new RegExp(`${LIT}(\\s*(--.*|//.*)?)$`);
const startsWithListValue = (l) => /^\s*['"]/.test(l);
// A tuple row in a VALUES list: "('a', 'b')" without a comma at the end (optional comment). If two tracks add a row
// at the end of the same list, the merge could otherwise lose the comma between the tuples.
// The code part of the line: everything before a "--"/"//" comment that sits OUTSIDE a string. Then a parenthesis in
// the comment ("-- row (2)") does not look like the end of a tuple.
function codePart(l) {
  let inString = null;
  for (let i = 0; i < l.length; i++) {
    const c = l[i];
    if (inString) {
      if (c === inString) inString = null;
    } else if (c === "'" || c === '"') inString = c;
    else if ((c === '-' || c === '/') && l[i + 1] === c) return l.slice(0, i);
  }
  return l;
}
const isTupleLine = (l) => /^\s*\(.*\)\s*$/.test(codePart(l));
const startsWithTuple = (l) => /^\s*\(/.test(l);

// Inserts a comma when block A ends with list values (or a tuple) without a comma and block B starts with a new one.
function commaBetween(a, b, file) {
  if (!/\.(sql|js|mjs|ts|tsx)$/.test(file)) return a;
  const isContent = (l) => l.trim() && !/^\s*(--|\/\/)/.test(l);
  let i = a.length - 1;
  while (i >= 0 && !isContent(a[i])) i--;
  const firstB = b.find(isContent);
  if (i < 0 || firstB === undefined) return a;
  const copy = [...a];
  // Without String.replace: build the line with slice, so "$" in the content is never interpreted as a pattern.
  if (LIST_LINE.test(a[i]) && startsWithListValue(firstB)) {
    const match = copy[i].match(LAST_VALUE);
    const pos = match.index + match[1].length;
    copy[i] = `${copy[i].slice(0, pos)},${copy[i].slice(pos)}`;
    return copy;
  }
  if (isTupleLine(a[i]) && startsWithTuple(firstB)) {
    const pos = codePart(copy[i]).lastIndexOf(')') + 1;
    copy[i] = `${copy[i].slice(0, pos)},${copy[i].slice(pos)}`;
    return copy;
  }
  return a;
}

class BinaryDiff extends Error {}

function mergeText(file, base, ours, theirs) {
  const bl = base.split('\n');
  let ho;
  let ht;
  try {
    ho = hunker(base, ours, 'o');
    ht = hunker(base, theirs, 't');
  } catch (e) {
    if (e instanceof BinaryDiff) return { ok: false, reason: 'git diffs it as a binary file (resolve by hand)' };
    throw e;
  }
  const all = [...ho.map((h) => ({ ...h, s: 'o' })), ...ht.map((h) => ({ ...h, s: 't' }))].sort(
    (x, y) => x.a - y.a || (x.s === 'o' ? -1 : 1),
  );
  const out = [];
  let pos = 0;
  for (let i = 0; i < all.length;) {
    const h = all[i];
    const end = (x) => x.a + x.n;
    // Groups hunks that overlap (same base range, or insertion at the same anchor point).
    const group = [h];
    let gEnd = end(h);
    let j = i + 1;
    while (j < all.length && (all[j].a < gEnd || (all[j].a === h.a && all[j].a === gEnd))) {
      group.push(all[j]);
      gEnd = Math.max(gEnd, end(all[j]));
      j++;
    }
    for (; pos < h.a; pos++) out.push(bl[pos]);
    const fromO = group.filter((x) => x.s === 'o');
    const fromT = group.filter((x) => x.s === 't');
    if (!fromO.length || !fromT.length) {
      for (const x of group) out.push(...x.new);
    } else if (
      fromO.length === 1 &&
      fromT.length === 1 &&
      fromO[0].a === fromT[0].a &&
      fromO[0].n === fromT[0].n
    ) {
      const o = fromO[0].new;
      const t = fromT[0].new;
      const n = fromO[0].n;
      if (o.join('\n') === t.join('\n')) out.push(...o);
      else if (n === 0) {
        // Pure insertions at the same place: HEAD's block, then the branch's. NEVER a common prefix here: both may start
        // with the same line (for example a closing "}" that the diff has "rotated" into the block), and it is needed twice.
        out.push(...commaBetween(o, t, file), ...t);
      } else {
        // The same base lines changed on both sides: accepted only when both changed them identically (for example a comma
        // added to the previous element), and the rest is insertions. Then the changed lines are taken once, then the rest from each side.
        if (o.slice(0, n).join('\n') !== t.slice(0, n).join('\n'))
          return { ok: false, reason: `the same lines changed differently (base line ${h.a + 1})` };
        const common = o.slice(0, n);
        const oRest = o.slice(n);
        const tRest = t.slice(n);
        out.push(...commaBetween(common.concat(oRest), tRest, file), ...tRest);
      }
    } else {
      return { ok: false, reason: `overlapping changes around base line ${h.a + 1}` };
    }
    pos = gEnd;
    i = j;
  }
  for (; pos < bl.length; pos++) out.push(bl[pos]);
  return { ok: true, text: out.join('\n') };
}

// Translation files: HEAD's text (conflict free after the HEAD side), plus top-level keys the branch has added, verbatim.
function mergeIn18n(base, ours, theirs, current) {
  const main = [];
  let mode = 'common';
  for (const l of current.split('\n')) {
    if (/^<<<<<<< /.test(l)) {
      mode = 'ours';
      continue;
    }
    if (l === '=======' && mode === 'ours') {
      mode = 'theirs';
      continue;
    }
    if (/^>>>>>>> /.test(l)) {
      mode = 'common';
      continue;
    }
    if (mode !== 'theirs') main.push(l);
  }
  let s = main.join('\n');
  let res;
  try {
    res = JSON.parse(s);
  } catch (e) {
    return { ok: false, reason: `the HEAD side does not parse: ${e.message}` };
  }
  const B = JSON.parse(base);
  const O = JSON.parse(ours);
  const T = JSON.parse(theirs);
  const tl = theirs.split('\n');
  for (const k of Object.keys(T)) {
    if (k in res || k in B) continue;
    const start = tl.findIndex((l) => l.startsWith(`  ${JSON.stringify(k)}: `));
    if (start < 0) return { ok: false, reason: `could not find top-level key ${k} in the branch` };
    let end = start;
    if (tl[start].trim().endsWith('{')) {
      for (let i = start + 1; i < tl.length; i++)
        if (/^ {2}\},?$/.test(tl[i])) {
          end = i;
          break;
        }
    }
    let block = tl.slice(start, end + 1).join('\n');
    if (block.endsWith(',')) block = block.slice(0, -1);
    const last = s.lastIndexOf('}');
    s = `${s.slice(0, last).trimEnd()},\n${block}\n}\n`;
    res = JSON.parse(s);
  }
  // Three-way check: everything the branch added exists; everything HEAD has exists unless the branch removed it from the base.
  const missing = [];
  const checkT = (a, b, bb, filePath) => {
    for (const k of Object.keys(b)) {
      const fresh = !bb || !(k in bb);
      if (!(k in a)) {
        if (fresh) missing.push(filePath + k);
        continue;
      }
      if (b[k] && typeof b[k] === 'object') checkT(a[k], b[k], bb && bb[k], `${filePath + k}.`);
    }
  };
  const checkO = (a, o, t, bb, filePath) => {
    for (const k of Object.keys(o)) {
      const removed = bb && k in bb && !(t && k in t);
      if (!(k in a)) {
        if (!removed) missing.push(filePath + k);
        continue;
      }
      if (o[k] && typeof o[k] === 'object')
        checkO(a[k], o[k], t && t[k], bb && bb[k], `${filePath + k}.`);
    }
  };
  checkT(res, T, B, '');
  checkO(res, O, T, B, '');
  if (missing.length)
    return { ok: false, reason: `keys missing after merge: ${missing.slice(0, 5).join(', ')}` };
  // The values too: a text the branch changed must be in the result, else HEAD's side of the conflict replaced it.
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const lost = [];
  const checkTexts = (a, t, b, filePath) => {
    for (const k of Object.keys(t)) {
      const [av, bv] = [a, b].map((x) => (isObj(x) && Object.hasOwn(x, k) ? x[k] : undefined));
      if (isObj(t[k])) checkTexts(av, t[k], bv, `${filePath + k}.`);
      else if (![av, bv].some((v) => JSON.stringify(v) === JSON.stringify(t[k]))) lost.push(filePath + k);
    }
  };
  checkTexts(res, T, B, '');
  if (lost.length)
    return { ok: false, reason: `the branch's changed text would be lost: ${lost.slice(0, 5).join(', ')}` };
  return { ok: true, text: s };
}

// One conflicting file: { ok: true, text } or { ok: false, reason }. `stages` are the three versions as bytes (null when
// one is missing); `current()` gives the file with git's conflict markers (only the translation merge reads it). The
// trial merge and the real one both go through here, so the trial predicts exactly what the real merge will do.
function resolveOne(file, stages, current) {
  if (stages.includes(null)) return { ok: false, reason: 'added or deleted on one side' };
  const why = stages.map(notText).find(Boolean);
  if (why) return { ok: false, reason: why };
  const [base, ours, theirs] = stages.map((b) => b.toString('utf8'));
  if (/(^|\/)locales\/[A-Za-z_-]+\.json$/.test(file)) {
    const text = current();
    return text == null ? { ok: false, reason: 'could not read the conflicted file' } : mergeIn18n(base, ours, theirs, text);
  }
  const ratchet = require('./lib/ratchetMerge.js');
  if (ratchet.isRatchetBaseline(file)) return ratchet.mergeRatchet(base, ours, theirs);
  if (file.endsWith('.json')) return { ok: false, reason: 'JSON outside locales/ is resolved by hand' };
  return mergeText(file, base, ours, theirs);
}

// ---- 1b) The trial merge of TIP, before git touches the checkout (V2) ---------------------------------------------
// `git merge-tree --write-tree` (git >= 2.38) merges HEAD and TIP the way `git merge` does, but writes objects only.
// Exit 0: clean. Exit 1: conflicts, and with -z the output is "<tree>\0" followed by "<mode> <oid> <stage>\t<path>\0"
// per conflicting stage (--no-messages leaves out the informational part). Each file is resolved in memory; when one
// would have to be done by hand, the merge stops here and the checkout is never in the middle of a merge. Anything
// else (another exit code, an output this cannot read) falls back to the real merge, which handles it as before.
// The git version is asked only when the trial gave no answer (MERGE-GATE-GIT-1): an older git refuses the options with a
// usage error (exit 129) and writes nothing. A version set by QUEUE_GIT_VERSION needs no git and is looked at first.
{
  const CP = require('./lib/conflictPredict.js');
  const version = () => CP.gitVersion(CP.makeRunner(process.cwd()));
  const tooOld = (v) => {
    if (CP.supportsMergeTree(v)) return false;
    console.log(
      `NOTE: git ${v ?? '(unknown version)'} is older than ${CP.MIN_GIT_TEXT} (no git merge-tree --write-tree), ` +
        'so there is no trial merge first: a conflict that must be resolved by hand leaves the merge in place, as before.',
    );
    return true;
  };
  if (!process.env.QUEUE_GIT_VERSION || !tooOld(version())) {
    const t = spawnSync('git', [...QUOTE_OFF, 'merge-tree', '--write-tree', '-z', '--no-messages', 'HEAD', TIP], {
      encoding: 'utf8',
      maxBuffer: 256 << 20,
    });
    if (t.status !== 0 && t.status !== 1 && !process.env.QUEUE_GIT_VERSION) tooOld(version());
    if (t.status === 1) {
      const [tree, ...entries] = String(t.stdout ?? '').split('\0').filter(Boolean);
      const files = new Map();
      for (const e of entries) {
        const x = /^(\d+) ([0-9a-f]+) ([123])\t(.+)$/s.exec(e);
        if (!x) continue;
        if (!files.has(x[4])) files.set(x[4], [null, null, null]);
        files.get(x[4])[Number(x[3]) - 1] = x[2];
      }
      const blob = (spec) => {
        const r = spawnSync('git', [...QUOTE_OFF, 'cat-file', 'blob', spec], { maxBuffer: 256 << 20 });
        return r.status === 0 ? r.stdout : null;
      };
      const byHand = [];
      for (const [file, oids] of files) {
        let r;
        try {
          const current = () => blob(`${tree}:${file}`)?.toString('utf8') ?? null;
          r = resolveOne(file, oids.map((o) => (o ? blob(o) : null)), current);
        } catch (e) {
          r = { ok: false, reason: `the text merge failed (${e.message})` };
        }
        if (!r.ok) byHand.push(`${file}: ${r.reason}`);
      }
      if (byHand.length) {
        logSoftConflicts(byHand);
        fs.rmSync(tmp, { recursive: true, force: true });
        console.log(`Conflicts in ${files.size} files.`);
        console.log(
          `\nMUST BE RESOLVED BY HAND (trial merge with git merge-tree: nothing was merged, the checkout is untouched):`,
        );
        for (const x of byHand) console.log(`  ${x}`);
        console.log(
          `\nNothing was merged and nothing is left open. Resolve it on the branch: a fix round (${CLI} resume <id> ` +
            `--reason fix) merges ${now} into ${branch} and resolves it there, or do that yourself in the track's ` +
            `worktree (git merge ${now}). Then ${CLI} receive <id> and ${CLI} merge <id>.`,
        );
        process.exit(1);
      }
      console.log(`Trial merge: ${files.size} conflicting file(s), all resolved automatically in the trial.`);
    }
  }
}

// ---- 1c) The real merge of TIP ---------------------------------------------------------------------------------------
// A task linked to a GitHub issue (GH-2) gets a local "Refs: #12" trailer on the merge commit, never "Closes": the
// issue stays open until someone closes it on GitHub. issues.refsTrailer false leaves it out. The repo part comes from
// the stored link and the origin remote, never from issue text (lib/issueLink.js withRefs). No queue: no trailer.
// GITFLOW-2: merge.strategy squash (one commit, one parent, the Queue-Tip trailer) and git.commitStyle conventional
// ("<type>(<area>): <title> (<id>)") are opt-in; with the defaults the message is exactly as before.
const SQUASH = BM.mergeStrategyOf(K) === 'squash';
const CONVENTIONAL = BM.commitStyleOf(K) === 'conventional';
/** The task's fields a conventional or squash subject reads (title, area, files, changelog fragment). */
const subjectFields = (task, id) => {
  if (!SQUASH && !CONVENTIONAL) return {};
  const files = gitOk('diff', '--name-only', '--no-renames', `HEAD...${TIP}`);
  return {
    id: task?.id ?? id ?? undefined,
    title: task?.title ?? null,
    feature: task?.feature ?? null,
    domain: task?.domain ?? null,
    project: task?.project ?? null,
    kind: task?.kind ?? null,
    type: task?.type ?? null,
    files: files.status === 0 ? files.stdout.split(/\r?\n/).filter(Boolean) : [],
    fragment: () => {
      const r = id ? gitOk('show', `${TIP}:changelog.d/${id}.md`) : null;
      return r?.status === 0 ? r.stdout : null;
    },
    ...(SQUASH ? { squash: true, tip: TIP } : {}),
  };
};
const mergeSubject = (() => {
  try {
    const { dataFolder } = require('./lib/queueConfig.js');
    const tasks = JSON.parse(fs.readFileSync(path.join(dataFolder(), 'queue.json'), 'utf8')).tasks || [];
    const id = require('./lib/mergeGuard.js').taskIdFromBranch(branch, K.branchPrefix);
    const task = tasks.find((o) => o.branch === branch) ?? (id ? tasks.find((o) => o.id === id) : null);
    const extra = subjectFields(task, id);
    if (!task?.issue) return SQUASH || CONVENTIONAL ? BM.messageFor({ branch, ...extra }, { into: now, config: K }) : mergeMessage(now);
    const IL = require('./lib/issueLink.js');
    const origin = IL.originRepo(require('./lib/repoVisibility.js').remoteUrlOf(process.cwd(), K.remote ?? 'origin'));
    return BM.messageFor({ branch, issue: task.issue, ...extra }, { into: now, originRepo: origin, config: K });
  } catch {
    try {
      // No queue here (a wave track or a test): the subject from the branch's task id alone.
      const id = require('./lib/mergeGuard.js').taskIdFromBranch(branch, K.branchPrefix);
      if (SQUASH || CONVENTIONAL) return BM.messageFor({ branch, ...subjectFields(null, id) }, { into: now, config: K });
    } catch {
      // error-ignored: the plain subject below
    }
    return mergeMessage(now);
  }
})();
// GITFLOW-1: the trailer "Queue-Task: <id>" beside the other trailers, so the task is found from the commit even when
// its subject changes or the merge is a squash (lib/pushBatch.js taskIdFromCommit). The subject stays as it is.
const mergeMessageWithTask = (() => {
  try {
    const id = require('./lib/mergeGuard.js').taskIdFromBranch(branch, K.branchPrefix);
    return require('./lib/pushBatch.js').withTaskTrailer(mergeSubject, id);
  } catch {
    return mergeSubject;
  }
})();
// GITFLOW-2: a squash stages the tip's changes without a commit (git merge --squash never commits); the one commit with
// the task's message is written at the end, so a refusal anywhere before it puts the checkout back (squashUndo).
const m = SQUASH
  ? gitOk('merge', '--squash', TIP)
  : commitOk('the merge commit', 'merge', '--no-ff', '-m', mergeMessageWithTask, TIP);
// git merge exits 0 only when no path is left unmerged (a conflict is exit 1, also with rerere), so only a failed merge
// has a conflict list to read.
const conflicts = m.status === 0 ? [] : git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
/**
 * GITFLOW-2: undo a squash that will not be committed: the index and the files it staged back to HEAD (git reset
 * --merge keeps the user's own unstaged work; there is no MERGE_HEAD, so git merge --abort cannot), and the
 * SQUASH_MSG file removed. Then the stop, with what to do. The base branch never moved: a squash commits nothing before.
 */
function squashUndo(why, next) {
  const r = gitOk('reset', '--merge');
  try {
    const p = gitOk('rev-parse', '--git-path', 'SQUASH_MSG');
    if (p.status === 0 && p.stdout.trim()) fs.rmSync(path.resolve(p.stdout.trim()), { force: true });
  } catch {
    // error-ignored: a leftover SQUASH_MSG only pre-fills the next hand commit's message
  }
  const back = r.status === 0 ? `${now} is unchanged at ${HEAD_BEFORE.slice(0, 12)} and the squash was undone` : `the squash could not be undone (git reset --merge: ${`${r.stderr}${r.stdout}`.trim().split('\n')[0]}); run git reset --merge yourself`;
  console.error(`\nNOT MERGED (squash): ${why}\nNothing was committed: ${back}.\nWhat to do: ${next}`);
  process.exit(1);
}
if (m.status !== 0 && !conflicts.length) {
  if (SQUASH) squashUndo(`git merge --squash failed without conflicts: ${`${m.stdout}${m.stderr}`.trim().split('\n')[0]}`, `read git status, fix the cause, then ${CLI} merge <id> again.`);
  console.error(`git merge failed without conflicts:\n${m.stdout}${m.stderr}`);
  process.exit(1);
}
console.log(conflicts.length ? `Conflicts in ${conflicts.length} files.` : 'No conflicts.');

const resolved = [];
const manual = [];
for (const file of conflicts) {
  const r = resolveOne(file, [stage(1, file), stage(2, file), stage(3, file)], () => fs.readFileSync(file, 'utf8'));
  if (!r.ok) {
    manual.push(`${file}: ${r.reason}`);
    continue;
  }
  writeWithNewAttempt(file, r.text);
  resolved.push(file);
}

// ---- 3) Validation ---------------------------------------------------------------------
const error = [];
// Only the files resolved here: git merged the others itself, and after a clean merge a diff against HEAD shows only the
// user's own uncommitted work.
const checked = resolved.filter((f) => fs.existsSync(f));
// Two identifier-like list values in a row without a comma: SQL joins them into one string, and
// both disappear from the list. Messages split over several lines have whitespace inside the string and are
// deliberate concatenations; they are not flagged.
const IDENT = `'[A-Za-z0-9_.:/-]+'`;
const identLine = new RegExp(`^\\s*${IDENT}(\\s*,\\s*${IDENT})*\\s*(--.*)?$`);
const identStart = new RegExp(`^\\s*${IDENT}`);
for (const f of checked) {
  const t = fs.readFileSync(f, 'utf8');
  if (/^(<<<<<<<|>>>>>>>) /m.test(t) || /^=======$/m.test(t)) error.push(`${f}: conflict markers`);
  if (f.endsWith('.json')) {
    try {
      require('./lib/stateFile.js').parseJson(t); // a BOM is no parse error: the readers strip it too
    } catch (e) {
      error.push(`${f}: JSON does not parse (${e.message})`);
    }
  }
  if (/\.(js|mjs|cjs)$/.test(f)) {
    const r = spawnSync('node', ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) error.push(`${f}: node --check failed`);
  }
  if (f.endsWith('.sql')) {
    const L = t.split('\n');
    for (let i = 0; i < L.length; i++) {
      if (!identLine.test(L[i])) continue;
      let j = i + 1;
      while (j < L.length && /^\s*(--|$)/.test(L[j])) j++;
      if (j < L.length && identStart.test(L[j]))
        error.push(`${f}:${i + 1}: list value without a comma before a new value on line ${j + 1}`);
    }
    // The same error for tuple rows in a VALUES list ("('a', 'b')" followed by a new "(" row): gives a syntax error, which
    // is only discovered when the SQL actually runs.
    for (let i = 0; i < L.length; i++) {
      if (!isTupleLine(L[i]) || !/^\s*\('/.test(L[i])) continue;
      let j = i + 1;
      while (j < L.length && /^\s*(--|$)/.test(L[j])) j++;
      if (j < L.length && /^\s*\('/.test(L[j]))
        error.push(`${f}:${i + 1}: tuple without a comma before a new tuple on line ${j + 1}`);
    }
  }
}
// ---- 4) Functions rewritten by several tracks in the wave ---------------------------------------
const overlap = [];
const migFolder = K.migrations?.folder;
if (waveBase && migFolder) {
  const fnInFiles = (ref, files) => {
    const name = new Map();
    for (const f of files) {
      const r = gitOk('show', `${ref}:${f}`);
      if (r.status !== 0) continue;
      for (const x of r.stdout.matchAll(
        /create\s+or\s+replace\s+function\s+(?:public\.)?([a-z_0-9]+)/gi,
      ))
        name.set(x[1].toLowerCase(), f);
    }
    return name;
  };
  const branchFiles = git(
    'diff',
    '--name-only',
    `${waveBase}...${TIP}`,
    '--',
    migFolder,
  )
    .split('\n')
    .filter(Boolean);
  const otherFiles = git('diff', '--name-only', waveBase, 'HEAD', '--', migFolder)
    .split('\n')
    .filter((f) => f && !branchFiles.includes(f));
  const g = fnInFiles(TIP, branchFiles);
  const a = fnInFiles('HEAD', otherFiles);
  for (const [fn, f] of g)
    if (a.has(fn)) overlap.push(`${fn}: ${path.basename(f)} and ${path.basename(a.get(fn))}`);
}

// ---- 4b) What the quick gates after the merge still have to check (MRG-R1) ---------------------------------------
// WHY: receive already ran the quick gates on TIP (ravenseat's own run, in the gate evidence store). When the branch held
// the base tip before the merge, `git merge --no-ff` gives a merge commit with TIP's own tree, so a second quick gate run
// on it checks the same files again. When the base moved, only the base's changes since TIP are new to the merge commit.
// HOW: one line after the merge for `ravenseat merge` (cli/merge/mergeSteps.mjs reads it from this script's output):
//   REUSED RECEIVE EVIDENCE <tip> | <reason>           the gates step is skipped and recorded green with the reason
//   GATE SCOPE base-delta <tip> <merge commit> | <why>  the gates step tests only TIP..merge commit (--track-base TIP
//                                                       --track-tip <merge commit>), never FULL by the share rule
//   GATE EVIDENCE none <tip> | <why>                    the gates step runs as before
// The rows are the trusted evidence store (lib/gateEvidence.js, the current gate setup, no legacy entries), the same
// filter and the same skip rule (lib/baseHealth.js skipEvidence) as the base gate's skip, never the time log or
// queue.json. Best effort: an error prints no line, and the gates step then runs as before (fail closed: nothing skipped).
/**
 * MERGE-ONCE-1: did `file` change between two commits only in its version fields? package.json: the top-level "version";
 * package-lock.json and npm-shrinkwrap.json: the top-level "version" and packages[""].version. Anything else (another
 * field, a file that is new, gone or does not parse, another file name) is false: fail closed, the gate widens as before.
 */
function versionOnlyChange(file, from, to) {
  const name = path.posix.basename(String(file).replace(/\\/g, '/')).toLowerCase();
  const lock = name === 'package-lock.json' || name === 'npm-shrinkwrap.json';
  if (name !== 'package.json' && !lock) return false;
  const read = (ref) => {
    const r = gitOk('show', `${ref}:${file}`);
    if (r.status !== 0) return null;
    try {
      const j = JSON.parse(r.stdout);
      return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
    } catch {
      return null; // error-ignored: unreadable JSON is a real change (fail closed)
    }
  };
  const a = read(from);
  const b = read(to);
  if (!a || !b) return false;
  const strip = (j) => {
    const c = { ...j };
    delete c.version;
    if (lock && c.packages && typeof c.packages === 'object' && c.packages[''] && typeof c.packages[''] === 'object') {
      const root = { ...c.packages[''] };
      delete root.version;
      c.packages = { ...c.packages, '': root };
    }
    return JSON.stringify(c);
  };
  return strip(a) === strip(b);
}

/**
 * FIX-CORE-WIRE-1: may git's names (relative to the top of the checkout) be held against the rows' paths (relative to the
 * project root)? Only when the root sits at the top of a checkout of this same repo, as cli/merge/evidence.mjs
 * trackChanged asks. False makes every path-skipped row uncovered, so the gate runs. No paths list: nothing to ask.
 */
function pathsFromTop(gateRows) {
  if (!require('./lib/gatePaths.js').hasPaths(gateRows)) return false;
  const at = (dir) => {
    const r = gitOk('-C', dir, 'rev-parse', '--show-prefix', '--path-format=absolute', '--git-common-dir');
    return r.status === 0 ? r.stdout.split(/\r?\n/) : null;
  };
  const root = at(K.root ?? process.cwd());
  const here = at(process.cwd());
  return Boolean(root && here && root[0] === '' && root[1] && root[1].toLowerCase() === here[1]?.toLowerCase());
}

/**
 * MERGE-GATE-GIT-1: the commit HEAD is at once this run's own steps are done (the merge or squash commit, after the
 * changelog fold's amend), with TIP's tree beside it, in ONE git call: { sha, parents, tree, line (`git log --oneline`),
 * tipTree }. Called after the last step that moves HEAD, never before it. Null when git gave something else: the readers
 * below then ask their own question, as before.
 */
function readFinalCommit() {
  const r = gitOk('log', '--no-walk=unsorted', '--no-show-signature', '--format=%H%n%P%n%T%n%h %s', 'HEAD', TIP);
  if (r.status !== 0) return null;
  const l = r.stdout.split(/\r?\n/);
  const hex = (x) => /^[0-9a-f]{40,64}$/.test(x ?? '');
  if (l.length !== 9 || !hex(l[0]) || !hex(l[2]) || l[4] !== TIP || !hex(l[6])) return null;
  return { sha: l[0], parents: l[1].split(' ').filter(Boolean), tree: l[2], line: l[3].trim(), tipTree: l[6] };
}
const onelineOf = (at) => at?.line ?? git('log', '--oneline', '-1').trim();

function gateReuseLine(at) {
  const t0 = Date.now();
  const ms = () => `${Date.now() - t0} ms`;
  try {
    const GC = require('./lib/gateClass.js');
    // A task type's own list (`type:<name>`): one that is not known here is no list to reuse a run of, so the gates run.
    const typed = gateClass?.startsWith(GC.TYPE_ARG) ? GC.readArg(gateClass, K) : null;
    if (gateClass?.startsWith(GC.TYPE_ARG) && !typed) return `GATE EVIDENCE none ${TIP} | the gates of ${gateClass} are not in the config (${ms()})`;
    const gateRows = typed ? GC.withLists([], typed.types) : GC.classList(K.gates, gateClass).rows;
    const commands =
      typed ? gateRows : gateClass && GC.byClassOn(K.gates) ? GC.classList(K.gates, gateClass).commands : require('./lib/controls.js').commandsOf(K.gates?.quick);
    if (!commands.length) return null;
    const head = at?.sha ?? git('rev-parse', '--verify', 'HEAD').trim();
    const GE = require('./lib/gateEvidence.js');
    const BH = require('./lib/baseHealth.js');
    const trust = { setupHash: GE.setupHash(K.gates), legacy: false };
    const rows = GE.readStore(GE.storeFile(require('./lib/queueConfig.js').dataFolder())).entries.filter((e) =>
      GE.trusted(e, trust),
    );
    // -z: a name git would quote (a tab, a double quote) is the real path, so it cannot slip past a paths list.
    const names = (from, to) => {
      const r = gitOk('diff', '--name-only', '-z', '--no-renames', from, to);
      return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
    };
    const mb = gitOk('merge-base', HEAD_BEFORE, TIP);
    const base0 = mb.status === 0 ? mb.stdout.trim() : null;
    // The base before the merge is in TIP exactly when it is their merge base (it is then the only best one).
    const heldBase = base0 !== null && base0 === HEAD_BEFORE;
    const fromTop = pathsFromTop(gateRows);
    // Only a moved base and a row with a paths list need the track's own files.
    const trackFiles = base0 && (!heldBase || fromTop) ? names(base0, TIP) : null;
    // FIX-CORE-WIRE-1: receive's question (cli/merge/evidence.mjs trackEvidenceQuery): the { cmd, paths } rows and the
    // track's changed files, so a row a --quick run skipped for its paths counts only when the track touched none of them.
    const newest = GE.latest(rows, { sha: TIP, commands: gateRows, changed: fromTop ? trackFiles : null });
    // EVIDENCE-SIMPLIFY-2: the one rule for a sealed entry (skipEvidence below asks it too). merge --batch reads this answer.
    const mayUse = GE.mergeMayUse(newest);
    // The merge commit must hold exactly TIP as its second parent (checked by secondParentIsTip before this runs).
    if (!heldBase) {
      // MERGE-REUSE-1 (owner 13.12: tests once at merge, once before push): a clean merge (no conflict: this runs after
      // the conflict step) whose track files do not overlap what landed on the base since the track's merge base reuses
      // the tip's own green run; the full gate before push tests the tracks together. An overlap, or no green trusted run
      // on the tip for the track's commands, runs the base delta as before.
      const baseFiles = base0 ? names(base0, HEAD_BEFORE) : null;
      // A base change to a file every test run depends on (manifests, lockfiles, tool configs) counts as an overlap.
      // MERGE-REUSE-1 (owner 13.12): the manifests and lockfiles of Python, Go, Rust, Ruby and the JVM too, so a non-Node
      // project never reuses a tip run after its dependencies moved on the base. KS-S7 (review L1): also poetry, uv,
      // pipenv and setuptools, Gradle settings and .NET (project files, NuGet lock, the shared build props, global.json).
      const GLOBAL =
        /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|tsconfig[^/]*\.json|[^/]*\.config\.[cm]?[jt]s|queue\.config\.json|pyproject\.toml|requirements[^/]*\.txt|poetry\.lock|uv\.lock|Pipfile|Pipfile\.lock|setup\.cfg|setup\.py|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|Gemfile|Gemfile\.lock|pom\.xml|build\.gradle[^/]*|settings\.gradle[^/]*|[^/]*\.(cs|fs|vb)proj|packages\.lock\.json|Directory\.(Build|Packages)\.(props|targets)|global\.json)$/i;
      // MERGE-ONCE-1: a release bump (only the version fields of package.json or package-lock.json changed on the base)
      // does not change what any run depends on, so it does not widen the gate.
      const global = (f) => GLOBAL.test(f) && !versionOnlyChange(f, base0, HEAD_BEFORE);
      const shared =
        trackFiles && baseFiles ? [...new Set([...trackFiles.filter((f) => baseFiles.includes(f)), ...baseFiles.filter(global)])] : null;
      // The gates after a merge are also how a red or unverified base gets checked again (JAM-1 M1): reuse only when
      // the last recorded base check is not red or unverified.
      const last = BH.readState(path.join(require('./lib/queueConfig.js').dataFolder(), 'base-health.json'))?.current;
      const baseOpen = last && ['red', 'unverified'].includes(last.status) ? last.status : null;
      if (shared && shared.length === 0 && newest?.ok === true && mayUse && !baseOpen)
        return (
          `REUSED TIP EVIDENCE ${TIP} | clean merge, none of the track's ${trackFiles.length} file(s) changed on the base since ` +
          `${base0.slice(0, 12)}; ravenseat's own ${newest.kind} gate run on the tip was green at ${newest.time ?? '?'} (${ms()})`
        );
      const why = baseOpen
        ? `the last base check was ${baseOpen}`
        : !shared
        ? 'the file lists could not be read'
        : shared.length
          ? `${shared.length} file(s) changed on both sides or every run depends on (${shared.slice(0, 3).join(', ')})`
          : newest?.ok === true && !mayUse
            ? `the green run on ${TIP.slice(0, 12)} was recorded while another gate run was open`
            : `no green trusted run of the track's commands on ${TIP.slice(0, 12)}`;
      return (
        `GATE SCOPE base-delta ${TIP} ${head} | the base moved since ${branch} was last synced (${HEAD_BEFORE.slice(0, 12)} ` +
        `is not in ${TIP.slice(0, 12)}) and ${why}: only the base's changes since the tip are new (${ms()})`
      );
    }
    const treeOf = (sha) => {
      if (at && sha === at.sha) return at.tree;
      if (at && sha === TIP) return at.tipTree;
      const r = gitOk('rev-parse', '--verify', `${sha}^{tree}`);
      return r.status === 0 ? r.stdout.trim() : null;
    };
    // `newest` is the row for the track's commands already (path-scoped above), so it is the only row left to judge here.
    const sk = BH.skipEvidence({ newTip: head, trackTip: TIP, treeOf, rows: newest ? [newest] : [], commands: [] });
    if (sk.skip) return `REUSED RECEIVE EVIDENCE ${TIP} | ${sk.reason} (${ms()})`;
    return `GATE EVIDENCE none ${TIP} | ${sk.reason} (${ms()})`;
  } catch (e) {
    console.log(`(gate reuse not decided: ${e.message}; the quick gates run as before)`);
    return null;
  }
}
const printGateReuse = (at) => {
  const line = gateReuseLine(at);
  if (line) console.log(line);
};

// ---- 5) Result and commit --------------------------------------------------------------
fs.rmSync(tmp, { recursive: true, force: true });
if (resolved.length) console.log(`Resolved automatically: ${resolved.join(', ')}`);
if (overlap.length) {
  console.log(
    'WARNING: SQL functions rewritten entirely by several tracks in the wave (the one with the highest number wins):',
  );
  for (const o of overlap) console.log(`  ${o}`);
}
if (manual.length || error.length) {
  logSoftConflicts(manual);
  if (SQUASH && !WITHOUT_COMMIT) {
    console.log('\nMUST BE RESOLVED BY HAND:');
    for (const x of [...manual, ...error]) console.log(`  ${x}`);
    squashUndo(
      `${manual.length + error.length} file(s) must be resolved by hand.`,
      `resolve it on the branch: a fix round (${CLI} resume <id> --reason fix) merges ${now} into ${branch} and ` +
        `resolves it there. Then ${CLI} receive <id> and ${CLI} merge <id>.`,
    );
  }
  console.log('\nMUST BE RESOLVED BY HAND (the merge is left in place; git merge --abort undoes it):');
  for (const x of [...manual, ...error]) console.log(`  ${x}`);
  process.exit(1);
}
if (WITHOUT_COMMIT) {
  console.log('\nEverything resolved and validated. Not committed (--without-commit).');
  process.exit(0);
}
if (resolved.length) git('add', '--', ...resolved);
// Without conflicts git merge has already committed itself (no MERGE_HEAD). Then there is nothing to commit.
// The merge commit must have TIP as its second parent (G2): then it holds exactly the checked commit and nothing else.
const secondParentIsTip = (at) => {
  if (at?.parents[1] === TIP) return;
  const p2 = gitOk('rev-parse', '-q', '--verify', 'HEAD^2');
  if (p2.status === 0 && p2.stdout.trim() === TIP) return;
  console.error(
    `The merge commit ${git('rev-parse', '--short=12', 'HEAD').trim()} does not have ${TIP.slice(0, 12)} (${branch}, the ` +
      `commit that was checked) as its second parent. Check git log -3 before anything else.`,
  );
  process.exit(1);
};
/**
 * CHANGELOG-FRAG-1: this task's own changelog fragment (changelog.d/<id>.md, lib/changelogFrag.js) folded into
 * CHANGELOG.md under `## Unreleased`, and the fragment removed, in the merge commit itself: staged before the commit
 * when the merge is still open, else the merge commit is amended (same parents, same message). A fragment in another
 * form stays in place (one line says so); a git step that fails puts the files back and the merge stands.
 * Security review L2/L3: only the fragment named after this task (another task's fragment is left alone), read from
 * the checked commit TIP with git show (never through the worktree), and only as a regular file: a symlink (mode
 * 120000) or anything else is refused.
 */
function foldChangelog({ amend }) {
  const CF = require('./lib/changelogFrag.js');
  const id = require('./lib/mergeGuard.js').taskIdFromBranch(branch, K.branchPrefix);
  if (!id) return;
  const f = `${CF.FOLDER}/${id}.md`;
  if (!CF.isFragment(f)) return;
  const ls = gitOk('ls-tree', '-z', TIP, '--', f);
  if (ls.status !== 0) return;
  const row = ls.stdout.split('\0').find((l) => l.endsWith(`\t${f}`));
  if (!row) return;
  // P1-4 (review 13.12): never twice. Only while the merged result (the index: the open merge, or the merge commit) still
  // holds the fragment; a repeat or partial merge of the same task whose base already folded and removed it has it deleted.
  const inMerge = gitOk('ls-files', '-s', '-z', '--', f);
  if (inMerge.status !== 0 || !inMerge.stdout.split('\0').some((l) => l.endsWith(`\t${f}`))) return;
  const frags = [f];
  const entries = [];
  const bad = [];
  const mode = row.split(' ')[0];
  if (mode !== '100644' && mode !== '100755') bad.push(`${f}: mode ${mode}${mode === '120000' ? ' (a symlink)' : ''}, not a regular file`);
  else {
    const shown = gitOk('show', `${TIP}:${f}`);
    if (shown.status !== 0) bad.push(`${f}: not readable at ${TIP.slice(0, 12)}`);
    else {
      const p = CF.parseFragment(shown.stdout);
      entries.push(...p.entries);
      for (const e of p.errors) bad.push(`${f}: ${e}`);
    }
  }
  const top = git('rev-parse', '--show-toplevel').trim();
  if (bad.length) {
    console.log(`CHANGELOG NOT FOLDED: ${bad.slice(0, 3).join('; ')}. The fragments stay in ${CF.FOLDER}/ for a later merge.`);
    return;
  }
  // CHANGELOG-FRAG-2: task ids stripped; a fragment that looks internal stays for the release step.
  const cur = CF.curate(entries);
  if (cur.internal.length) return void console.log(CF.flaggedLine(f, cur.internal));
  entries.splice(0, entries.length, ...cur.entries);
  const file = path.join(top, CF.FILE);
  let st = null;
  try {
    st = fs.lstatSync(file);
  } catch {
    st = null; // error-ignored: no CHANGELOG.md yet, the fold starts one
  }
  if (st && !st.isFile()) {
    console.log(`CHANGELOG NOT FOLDED: ${CF.FILE} is not a regular file (a symlink?). The fragment stays in ${CF.FOLDER}/.`);
    return;
  }
  // P1-4 (review 13.12): the rollback puts back exactly what was there before the fold, index entry and file, path by
  // path. `git checkout HEAD -- <paths>` failed (exit 128, nothing restored) when CHANGELOG.md or the fragment was not on
  // HEAD, and with the merge still open (amend false) HEAD is the base side, so the fragment fell out of the merge.
  const snap = [];
  for (const p of [CF.FILE, ...frags]) {
    const s = gitOk('ls-files', '-s', '-z', '--', p);
    if (s.status !== 0) {
      console.log(`CHANGELOG NOT FOLDED: the index entry of ${p} could not be read. The fragment stays in ${CF.FOLDER}/.`);
      return;
    }
    const idx = s.stdout.split('\0').find((l) => l.endsWith(`\t${p}`)) ?? null;
    const abs = path.join(top, p);
    let work = null;
    try {
      if (fs.lstatSync(abs).isFile()) work = fs.readFileSync(abs);
    } catch {
      work = null; // error-ignored: no file there, the rollback leaves none
    }
    snap.push({ p, idx, abs, work });
  }
  const rollback = () => {
    for (const s of snap) {
      if (s.idx) {
        const [mode, oid] = s.idx.slice(0, s.idx.indexOf('\t')).split(' ');
        gitOk('update-index', '--add', '--cacheinfo', `${mode},${oid},${s.p}`);
      } else gitOk('update-index', '--force-remove', '--', s.p);
      try {
        if (s.work == null) fs.rmSync(s.abs, { force: true });
        else {
          fs.mkdirSync(path.dirname(s.abs), { recursive: true });
          fs.writeFileSync(s.abs, s.work);
        }
      } catch (e) {
        console.log(`(the rollback could not restore ${s.p}: ${e.message}; check git status)`);
      }
    }
  };
  const before = st ? fs.readFileSync(file, 'utf8') : '# Changelog\n';
  fs.writeFileSync(file, CF.fold(before, entries));
  // --force: with the merge still open the fragment's index entry differs from HEAD (the base side), which plain rm refuses.
  const steps = [['rm', '-q', '--force', '--', ...frags], ['add', '--', CF.FILE], ...(amend ? [['commit', '-q', '--amend', '--no-edit']] : [])];
  for (const s of steps) {
    const r = s[0] === 'commit' ? commitOk('the changelog amend', ...s) : gitOk(...s);
    if (r.status === 0) continue;
    rollback();
    console.log(`CHANGELOG NOT FOLDED: git ${s[0]} failed (${`${r.stderr}${r.stdout}`.trim().split('\n')[0]}); the fragments stay.`);
    return;
  }
  console.log(`CHANGELOG FOLDED: ${entries.length} line(s) from ${frags.join(', ')} into ${CF.FILE} under ${CF.OPEN}; the fragment(s) removed.`);
}
// GITFLOW-2: the squash commit. One parent (the base before), the task's message with Queue-Task and Queue-Tip, and
// the repo's own commit hooks (a commitlint commit-msg hook among them) run as on any commit. A refusal (a hook, a
// signing failure, nothing to commit) undoes the squash: the base stays where it was.
if (SQUASH) {
  foldChangelog({ amend: false });
  const staged = gitOk('diff', '--cached', '--quiet');
  if (staged.status === 0)
    squashUndo(`${branch} at ${TIP.slice(0, 12)} adds no change to ${now} (it is already in it).`, `nothing to merge; check git log ${now} for the task's commit.`);
  const c = commitOk('the squash commit', 'commit', '-q', '-m', mergeMessageWithTask);
  if (c.status !== 0) {
    const said = `${c.stdout ?? ''}${c.stderr ?? ''}`.trim().split('\n').slice(0, 6).map((l) => `  ${l}`).join('\n');
    squashUndo(
      `git commit refused the squash commit (a commit-msg or pre-commit hook, or commit signing):\n${said}`,
      `fix what the hook names (a commitlint hook wants git.commitStyle "conventional" in queue.config.json), then ` +
        `${CLI} merge <id> again.`,
    );
  }
  const at = readFinalCommit();
  const parents = at?.parents ?? git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(/\s+/).slice(1);
  if (parents.length !== 1 || parents[0] !== HEAD_BEFORE) {
    console.error(
      `The squash commit ${git('rev-parse', '--short=12', 'HEAD').trim()} does not have ${HEAD_BEFORE.slice(0, 12)} ` +
        `(${now} before the merge) as its only parent. Check git log -3 before anything else.`,
    );
    process.exit(1);
  }
  console.log(`\nSquashed and committed (merge.strategy squash): ${onelineOf(at)}`);
  printGateReuse(at);
  cleanupAfterMerge();
  process.exit(0);
}
const mergeInProgress = mergeHeadFile ? fs.existsSync(mergeHeadFile) : gitOk('rev-parse', '-q', '--verify', 'MERGE_HEAD').status === 0;
if (!mergeInProgress) {
  foldChangelog({ amend: true });
  const at = readFinalCommit();
  secondParentIsTip(at);
  console.log(`\nMerged and committed by git merge: ${onelineOf(at)}`);
  printGateReuse(at);
  cleanupAfterMerge();
  process.exit(0);
}
foldChangelog({ amend: false });
const c = commitOk('the merge commit', 'commit', '--no-edit');
if (c.status !== 0 && !/nothing to commit/.test(`${c.stdout}${c.stderr}`)) {
  console.error(`commit failed:\n${c.stdout}${c.stderr}`);
  process.exit(1);
}
const at = readFinalCommit();
secondParentIsTip(at);
console.log(`\nMerged and committed: ${onelineOf(at)}`);
printGateReuse(at);
cleanupAfterMerge();
process.exit(0);
