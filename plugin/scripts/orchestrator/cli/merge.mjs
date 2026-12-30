// =============================================================
// cli/merge.mjs: the commands that finish work: receive, merge, block, unblock, blockers, deliver, release, deliveries, next-migr, migr.
//
// receive (take in a finished track), merge (merge-track.mjs, the gates and the migration push, with the merge guard
// and the base gate of cli/baseHealth.mjs: a red base branch refuses the merge, a merge that makes it red adds a fix task),
// the merge blocks, deliver/release of a picked task, deliveries (a track-result.md that has not been received yet), and the
// migration number blocks (next-migr, migr). merge holds the merge lock, refuses while git has a merge (or rebase,
// cherry-pick, revert) in progress, checks that the track tip is in base before done, records each step in the merge
// state and continues a cut-off merge with --resume (lib/mergeLock.js).
//
// The map (SPLIT-1): this file is the entry point; the code lives in cli/merge/, one module per step of the flow.
//   receive: receiveIntake (merge/receive.mjs: the task, the stops, the delivery read)
//            -> receiveEvidence (merge/receiveChecks.mjs: the quick gates on the tip and the done command; red = a fix round)
//            -> receivePackage (merge/receive.mjs: the checks' lines, the review package, the reviewer prompts)
//            -> receiveRecord (merge/receiveRecord.mjs: the record on the task, the finding log, the closing lines)
//   merge:   mergeChecks (merge/mergeChecks.mjs: the lock, the status and resume cases, the stops before the merge)
//            -> mergeSteps (merge/mergeSteps.mjs: the plan, the merge state, the steps, executeMerge)
//            -> afterMerge (merge/afterMerge.mjs: the stop reports, the bookkeeping, the cleanup, the exit code)
//   shared:  merge/evidence.mjs (the git surface stop, the owner rows, the gate evidence, the done command),
//            merge/lock.mjs (the merge lock, the in-progress markers, the merge commit of a tip),
//            merge/receiveChecks.mjs (red on base, the secret scan, the scope and catalog notes, the control files).
//   others:  merge/blocks.mjs (block, unblock, blockers, next-migr, migr, deliver, release, deliveries).
// Each step returns what the next one reads, so nothing is shared at module level; null from a merge step ends the
// command where it ended before the split. The code was moved as it was: same output, exit codes and files.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueOrchestrator.test.ts, mergeGuard.test.ts, queueBlockers.test.ts, queueMigrBlock.test.ts,
//   queueExternal.test.ts, __tests__/queueAdopt.test.ts, __tests__/queueBaseGate.test.ts, __tests__/queueMergeResume.test.ts,
//   __tests__/queueDispatch.test.ts (the dispatch reaches the functions below). Each module in cli/merge/ names its own.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import {
  a, BASE, CLI, CONFIG, die, edit, FOLDER, GIT_ROOT, HERE, L, TK, branchFor, positional, read, require, saveOwnerLog, underLock, val,
} from './context.mjs';
import { logTime, readTimeLog, reviewerFindingsLines, scratchpadFor, trackReport } from './tracks.mjs';
import { BASE_SETUP, guardBeforeMerge, readHealth, recordVerdict, redLines } from './baseHealth.mjs';
import { registerReviewItems, registerRunning, reviewReports } from './reviewItem.mjs';
import { receiveIntake, receivePackage } from './merge/receive.mjs';
import { catalogRulesFor, receiveEvidence } from './merge/receiveChecks.mjs';
import { receiveRecord } from './merge/receiveRecord.mjs';
import { fastForward, fixRoundStop, landingStopLines, landingStops, mergeChecks, receiveRunningStop, reviewGateStop, reviewItemsStop, tipNow, typeReviewLines } from './merge/mergeChecks.mjs';
import { mergeSteps, stagingCopy } from './merge/mergeSteps.mjs';
import { afterMerge, qaAfterMergeStep, releaseBeforeFill, stillFinishing, tidyAfterMerge } from './merge/afterMerge.mjs';
import { GE_MODE, stopOnDrift, trackEvidenceQuery, trackGates } from './merge/evidence.mjs';
import { containsCommit, gitPathOf, lockWaitMs, ML, takeMergeLock } from './merge/lock.mjs';
import * as BLOCKS from './merge/blocks.mjs';
import { parseMergeArgs, unknownFlagLine } from './merge/mergeFlags.mjs';
import { triggerAutoPush } from './autoPush.mjs';
import { logEvent } from './events.mjs';

const BM = require('./lib/batchMerge.js');
const RH = require('./lib/logic/reviewHold.js');
const ME = require('./lib/mergedExit.js');
const PRF = require('./lib/pullRequest.js');

// Exported from here before the split; kept so the import path stays.
export { controlFileLines, outsideCliLines } from './merge/receiveChecks.mjs';
// What pulse-check needs to tell a cut-off merge from a live one (RESUME-NAMES-1). From here, so the read-only pulse does
// not import the merge's own parts, which read the merge's flags (tests/guards/readOnlyHiddenWrite.test.mjs).
export { containsCommit, ML, stillFinishing };

/** `ravenseat receive` (the usage is at the top of queue.mjs). */
export function cmdReceive() {
  const intake = receiveIntake();
  const evidence = receiveEvidence(intake);
  const pkg = receivePackage({ ...intake, ...evidence });
  receiveRecord({ ...intake, ...evidence, ...pkg });
  // MERGE-RECEIVE-RUNNING-1: said once, last: before the record a later check can still add a reviewer.
  if (pkg.lightSkipped) console.log(pkg.lightSkipped);
}

/** `ravenseat merge` (the usage is at the top of queue.mjs). */
export async function cmdMerge() {
  // ---- merge-track -> migrationPush (only with a migration flow, with the environment guard) -> gates --quick -> set done -> fill,
  // in one call. The steps, the stop rules and the environment check are in queueLogic (mergePlan, executeMerge, environmentCheck); here is only
  // the I/O. With --resume: the steps after the merge that have not run yet (the merge state, lib/mergeLock.js). ----
  // --batch (BM-2): several review-ready tasks with one gate run (cmdMergeBatch below, the rules in lib/batchMerge.js).
  if (a[1] === '--auto-batch-run') return (await import('./pulseCheck.mjs')).cmdAutoBatchRun(); // AUTO-BATCH: the pulse's own run, under queueWork merge
  if (a[1] === '--batch-stop') return cmdBatchStop(); // BATCH-CLOG-1: before the merge hold, which must never keep a batch from being stopped
  // KS-S38 (cicd-RV65): one parse of the flags (merge/mergeFlags.mjs parseMergeArgs) decides the refusal, the hold and the
  // route, so a flag hidden as a flag value (`--by --plan`) or one the mode does not read (`--batch --dry`) never runs.
  const parsed = parseMergeArgs(a.slice(1));
  if (parsed.bad.length) die(unknownFlagLine(parsed.bad, { cli: CLI, batch: parsed.batch }));
  // MERGE-HOLD-1: while a push is tested (pause --merges) no merge starts: one MERGE HOLD line and exit 15 (held, not a
  // failure). A cut-off merge's --resume finishes what already started, and a batch --plan only reads, so both pass.
  if (!parsed.holdExempt) {
    const held = L.mergeHoldGuard(read(), CLI);
    if (held) {
      console.log(held.message);
      process.exit(held.code);
    }
  }
  // One pull request per task. A local batch that was cut off before the setting was turned on can still be finished.
  if (parsed.batch && PRF.isOn(CONFIG) && !a.includes('--resume'))
    die(`merge --batch merges locally, and merge.deliver is pull-request here: deliver each task with ${CLI} merge <id>. Nothing was done.`);
  if (parsed.batch) return cmdMergeBatch();
  // A task that has a pull request: what GitHub says about it comes before any check on the branch.
  if (PRF.isOn(CONFIG) && !a.includes('--resume') && !a.includes('--dry') && (await (await import('./merge/pullRequestFinish.mjs')).finishPullRequest())) return;
  const checked = await mergeChecks();
  if (!checked) return;
  if (checked.deliver) {
    await (await import('./merge/pullRequest.mjs')).deliverPullRequest(checked);
    checked.lockCtl.release();
    return;
  }
  const ran = await mergeSteps(checked);
  if (!ran) return;
  // WAIT-EXIT-1: a merge that landed but stopped at the done step (open wiring or review items) is not a failed merge. It
  // says MERGED first and ends with its own action code, so a caller that reads exit 1 as "nothing landed" is not misled.
  // The decision is pure (lib/mergedExit.js, unit tested); the git check (is the tip in base) runs only for a stop at done.
  const landed = () => containsCommit(ran.trackTip, `refs/heads/${BASE}`);
  if (ME.landedWithStepsLeft({ ok: ran.res.ok, stopStep: ran.res.stop?.step, landed })) {
    console.log(`MERGED ${ran.id}: ${ran.short(ran.trackTip)} is in ${BASE}; open items stop done (exit ${MERGED_ACTION_EXIT}, action needed, not a failed merge).`);
    const realExit = process.exit;
    process.exit = (code) => realExit(ME.mergedExitCode(code));
  }
  afterMerge(ran);
}

/** WAIT-EXIT-1: the exit code of a merge that landed with steps left (done and fill not run); documented in the exit code table. */
export const MERGED_ACTION_EXIT = ME.MERGED_ACTION_EXIT;

// The smaller commands (merge/blocks.mjs), named here so queue.mjs's dispatch finds them in this file.

/** `ravenseat block` (the usage is at the top of queue.mjs). */
export function cmdBlock() {
  BLOCKS.cmdBlock();
}

/** `ravenseat unblock` (the usage is at the top of queue.mjs). */
export function cmdUnblock() {
  BLOCKS.cmdUnblock();
}

/** `ravenseat blockers` (the usage is at the top of queue.mjs). */
export function cmdBlockers() {
  BLOCKS.cmdBlockers();
}

/** `ravenseat next-migr` (the usage is at the top of queue.mjs). */
export function cmdNextMigr() {
  BLOCKS.cmdNextMigr();
}

/** `ravenseat migr` (the usage is at the top of queue.mjs). */
export function cmdMigr() {
  BLOCKS.cmdMigr();
}

/** `ravenseat deliver` (the usage is at the top of queue.mjs). */
export function cmdDeliver() {
  BLOCKS.cmdDeliver();
}

/** `ravenseat release` (the usage is at the top of queue.mjs). */
export function cmdRelease() {
  BLOCKS.cmdRelease();
}

/** `ravenseat deliveries` (the usage is at the top of queue.mjs). */
export function cmdDeliveries() {
  BLOCKS.cmdDeliveries();
}

// ---- ravenseat merge --batch (BM-2) ------------------------------------------------------------------------------------
//
// merge --batch [<id> ...] [--plan [--json]] [--max <n>]: the review-ready tasks (the ids given, else every task in review, oldest
// delivery first) that may go together (lib/batchMerge.js eligibility; the rest is named SOLO with why, and merges with
// `ravenseat merge <id>`; RV-BM1: batchFacts runs the solo merge's own guards per task too, so a batch never lands what
// a solo merge refuses: the git identity, the custom helper paths, the hotspots, share and privatePaths, the owner rows) are packed onto the base head as one chain of ordinary merge commits, which lands on
// the tasks' own green gates by the single merge's reuse rule (BATCH-FAST-1, reuseAsker) or is gated ONCE with the quick
// gate set (batchGateSet; gates.mjs, recording evidence) in a copy of the chain tip, and on green the base is fast-forwarded to the tip
// under the merge lock (only when the base has not moved: else nothing lands and the next run packs on the new base; the
// base is never merged into a batch). Each task is set done in one queue edit with its own merge commit, so pushBatch,
// push-check, undo and doctor see N ordinary merges. Red: the culprit is isolated (lib/batchMerge.js findCulprit), gets an
// open gate-red block for its fix round, and the rest is gated again without it. --plan: the eligibility and the packing
// only. After a green gate a merge state (merge-state---batch.json) is written before the fast-forward and updated per
// step (ff, verdict, done, tidy); `merge --batch --resume` finishes a cut-off batch, and a new batch waits for it. Done is
// the solo merge's: `set <id> done` plus afterMerge's record (doneBatchTask). The tests inject the gate and the file runs (QUEUE_MERGE_RUNNING, steps batch-gate and batch-files), as for merge.
// RV-BM2: every child has a time bound (BATCH_TIMEOUT_MS); the gate's verdict is read from its exit code and its own
// stdout (lib/batchMerge.js gateVerdict: cut off, exit 3, 4 or 7, a stall or a budget stop is no verdict, never a
// culprit search); the red-files runs go through `ravenseat heavy` (a gate queue slot, no shell here); a task whose
// receive gate was deferred or stopped at its budget joins the batch (receiveWaived), as receive's line says.
// BATCH-RECHECK-1: a task stopped while the gate ran (a hold, a block, another status, a new commit, a fix round, a high
// report or a newly required review) does not land: finishBatch asks again under the lock right before the fast-forward,
// and the rest goes once more without it (packed anew, on its own green gates or gated, as the first time).

/**
 * The bounds of the batch's child processes (BM-2c, the wait-bounds guard): a git call, the batch gate (gates.mjs has its
 * own budget; this is the backstop, and a cut-off gate is "no verdict", never red), one red-files run (its wait for a
 * gate queue slot included), one `set done`.
 */
const BATCH_TIMEOUT_MS = Object.freeze({ git: 10 * 60_000, gate: 3 * 60 * 60_000, files: 60 * 60_000, done: 5 * 60_000 });

/** git in the main repo with an exit code, stdin and extra env (the packing needs all three). */
function gitRun(args, { input = null, env = null } = {}) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: GIT_ROOT,
    encoding: 'utf8',
    input: input ?? undefined,
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 256 * 1024 * 1024,
    timeout: BATCH_TIMEOUT_MS.git,
    windowsHide: true,
  });
  return { code: r.status ?? 1, out: r.stdout ?? '', err: r.stderr ?? String(r.error?.message ?? '') };
}
const gitOut = (args) => {
  const r = gitRun(args);
  return r.code === 0 ? r.out.trim() : null;
};
const short = (sha) => String(sha ?? '').slice(0, 12);
/** The task's branch, the one key its git reads are kept and forgotten under (batchShared `branches`); an empty one is none. */
const taskBranch = (o) => o.branch || branchFor(o.id);

/**
 * What the solo merge checks once per merge and is the same for every task of a batch run (RV-BM1), read once:
 *   identityStop: merge-track.mjs's identity guard (lib/gitIdentity.js readIdentity): every merge commit of the batch
 *     carries this git identity, so a test identity (or none) sends every task solo, where merge-track.mjs stops it.
 *   helperPaths: the custom helpers' agent files (lib/queueHelpers.js customPaths), which merge-track.mjs adds to the
 *     merge guard's protected paths. helperError: they could not be read, which sends every task solo (fail closed).
 *   queue: the queue the run read (BM-AUDIT-2, P1-1: given by the caller, else read here once), and entries(): the
 *     evidence store's entries, read on the first call only (lib/batchMerge.js readOnce; a caller such as the pulse
 *     passes its own, so the store is read once per pulse). batchFacts reads neither file again per task.
 *   branches: the git reads of the task branches (lib/batchMerge.js branchReads, MERGE-GIT-ONCE-1), one per branch.
 */
function batchShared({ queue = null, entries = null } = {}) {
  const GI = require('./lib/gitIdentity.js');
  const { ident, refused } = GI.readIdentity(GIT_ROOT);
  const out = {
    identityStop: refused
      ? `the git identity looks like a test or is missing (${ident || 'none'}), and every merge commit would carry it. Set it first: ${GI.IDENTITY_FIX}`
      : null,
    helperPaths: [],
    helperError: null,
    queue: queue ?? read(),
    entries: entries ?? evidenceReader(),
    branches: BM.branchReads({ git: gitRun, baseRef: `refs/heads/${BASE}`, readDiff: require('./lib/mergeGuard.js').readDiff }),
  };
  try {
    const HELP = require('./lib/queueHelpers.js');
    out.helperPaths = HELP.customPaths(HELP.helperSetup(CONFIG, out.queue));
  } catch (e) {
    out.helperError = `the custom helper paths could not be read (${e?.message ?? e})`;
  }
  return out;
}

/**
 * BM-AUDIT-2 (P1-1): the evidence store's entries, read once on the first call (lib/batchMerge.js readOnce). Exported
 * for the pulse (cli/pulseCheck.mjs), which hands one reader to the auto batch's count and the MERGE BATCH item.
 */
export function evidenceReader() {
  return BM.readOnce(() => require('./lib/gateEvidence.js').readStore(require('./lib/gateEvidence.js').storeFile(FOLDER)).entries);
}

/**
 * BM-AUDIT-2 (P1-4.1): the evidence store's fact for a task's tip, as batchFacts reads it (lib/batchMerge.js tipGate on
 * the quick commands receive ran for it), for the auto batch's count (cli/pulseCheck.mjs autoReady, lib/batchMerge.js
 * mergeReady). null when the evidence is off or the track has no quick gate (receive's record decides then, as before).
 * `entries` is a reader (evidenceReader), called only when needed.
 */
export function evidenceGate(o, tip, entries) {
  if (GE_MODE === 'off' || !tip) return null;
  const pick = trackGates(o, { tip });
  if (!pick.commands.length) return null;
  // AUDIT-1812C-CORE-1 (H1): receive's own query (evidence.mjs trackEvidenceQuery: the { cmd, paths } rows and the track's
  // changed files), so a green tip whose quick gate skipped a row for its paths is not read as stale.
  return BM.tipGate(o, tip, entries(), { ...trackEvidenceQuery(pick, tip), setupHash: require('./lib/gateEvidence.js').setupHash(CONFIG.gates) });
}

/**
 * The owner rows a task relies on, against the owner log, as cli/merge/evidence.mjs stopOnOwnerRows checks them at
 * receive and merge (RV-BM1: a row forged after receive): a reason when one is missing, else null. `write` (a real
 * run): under the queue lock with the first use's baseline written, as the solo merge does. Read-only (the plan, the
 * pulse): no log yet is nothing missing (the first use's baseline would record every row), and nothing is written.
 */
function ownerRowsStop(id, { write, queue = null }) {
  if (GE_MODE === 'off' || CONFIG.ownerLog?.check === false) return null;
  const OL = require('./lib/ownerLog.js');
  try {
    let r;
    if (write) r = underLock(() => OL.check(FOLDER, read(), id, { save: saveOwnerLog }));
    else if (OL.load(FOLDER).state === 'missing') return null;
    // BM-AUDIT-2 (P1-1): read-only, the run's own queue (batchShared), not a read per task.
    else r = OL.check(FOLDER, queue ?? read(), id);
    if (r.baseline) console.log(`Owner log started (${OL.logFile(FOLDER)}): the owner rows in the queue now are its baseline.`);
    if (!r.missing.length) return null;
    const labels = r.missing.slice(0, 3).map((x) => x.label).join('; ');
    return (
      `it relies on ${r.missing.length} owner row(s) in queue.json that no ${CLI} write recorded in the owner log (${labels}); ` +
      `if they are yours: ${CLI} owner-log accept ${id} --by owner ${require('./lib/ownedFilesAdd.js').OWNER_SAID}`
    );
  } catch (e) {
    return `the owner log could not be checked (${e?.message ?? e})`;
  }
}

/**
 * The facts lib/batchMerge.js eligibility reads, for one task (no writes unless `register`: the review items and the
 * owner log's first baseline, as merge). `shared`: batchShared(), read once per run: the queue and the evidence store
 * are never read again per task (BM-AUDIT-2, P1-1).
 * BM-AUDIT-2 (P1-1): the facts are gathered in eligibility's order and checked twice on the way, so a task already
 * ruled out (D+, an open block, no commits ahead, a red or missing gate, ...) costs no full git diff, no review read and
 * no owner log check. Each check sees every fact eligibility reads before the reason it can give, so the reason is the
 * one the full facts would give; a task that is out has only the facts up to its reason (eligibility reads no more).
 * `receiving`: receiveRunningStop's answer, when the caller asked before it read `o` (BATCH-RECHECK-1).
 */
function batchFacts(o, tasks, { register, shared = batchShared(), receiving = receiveRunningStop(o.id) }) {
  const branch = taskBranch(o);
  const { tip, ahead } = shared.branches.tipOf(branch);
  // MERGE-RECEIVE-RUNNING-1: a live receive stops the task as early as the identity does (eligibility gives the text).
  // BATCH-RECHECK-1: so does a fix round that is not received yet (the plan, the run and the pulse's MERGE BATCH item).
  // MACH-MERGE-1: and so does work from another machine without the owner's yes, its own or in its commits (tipStop). A
  // real run reads the answer fresh, as ownerWaits below.
  const MACHINE = require('./lib/machineHold.js');
  const machineStop = () => {
    if (!tasks.some((x) => MACHINE.machineOf(x))) return null;
    const queue = register ? read() : shared.queue;
    return MACHINE.mergeStop(o, queue, { cli: CLI }) ?? (tip ? MACHINE.tipStop(tip, queue, { git: gitRun, base: `refs/heads/${BASE}`, branchOf: taskBranch, cli: CLI }) : null);
  };
  const f = { branch, tip, identityStop: shared.identityStop ?? receiving ?? fixRoundStop(o) ?? machineStop() };
  if (!tip) return f;
  f.ahead = ahead;
  f.blockCode = L.openBlockOf(o)?.code ?? null;
  // The cheap stops (status, a hold, D+, the identity, no commits ahead, PARTIAL, a secret, an open block, migr_block).
  if (!BM.eligibility(o, f).ok) return f;
  // The merge guard on the task's OWN diff (base...tip), as merge-track.mjs runs it: the custom helpers' agent files
  // are protected paths there too (RV-BM1).
  const MG = require('./lib/mergeGuard.js');
  const { ok: diffRead, changes } = shared.branches.changesOf(tip);
  const files = [...new Set(changes.flatMap((c) => c.paths))];
  f.files = files;
  f.names = BM.changedNames(changes);
  f.migration = o.migr_block ? null : (files.find((p) => MG.isMigrationPath(p, CONFIG.migrations)) ?? null);
  const MH = require('./lib/mergeHooks.js');
  f.mergeHooks = MH.HOOK_STEPS.some((s) => MH.hasHook(CONFIG, s));
  // BM-AUDIT-2 review (security L1): a real run (register) reads the queue fresh, so an owner question opened while the
  // batch runs still holds the task; the plan and the pulse use the run's one read.
  f.ownerWaits = require('./lib/logic/conflicts.js').mergeWaits(o, register ? read() : shared.queue, { tip }).map(require('./lib/logic/conflicts.js').mergeWaitName);
  // The quick gates on the tip: ravenseat's own evidence (gateEvidence own/external), else receive's gate_check (off).
  const GE = require('./lib/gateEvidence.js');
  // GL-6: the same list receive ran for this track (evidence.mjs trackGates), so its green evidence is not called stale.
  const pick = trackGates(o, { tip });
  // EX-S10 (review BM-2 L4): under off, only receive's gate_check ON THIS TIP counts as green; a missing or older one
  // is 'missing' (the task merges solo, where mergeChecks reads it as before), never a free green in the batch.
  if (GE_MODE === 'off') f.gate = GE.mergeStop(o.gate_check, tip) ? 'red' : o.gate_check?.tip === tip && o.gate_check?.ok === true ? 'green' : 'missing';
  else if (!pick.commands.length) f.gate = 'off';
  else {
    // RV-BM2: a receive gate deferred (wide) or stopped at its budget with nothing red, on this tip: the batch gate decides,
    // as receive's BATCH GATE DECIDES line says (lib/batchMerge.js receiveWaived). HF-1: so does a green entry on exactly
    // this tip under an older gate setup ('stale', capped per batch with staleCap).
    // AUDIT-1812C-CORE-1 (H1): with receive's query (trackEvidenceQuery: rows and changed), as mergeChecks asks it.
    f.gate = BM.tipGate(o, tip, shared.entries(), { ...trackEvidenceQuery(pick, tip), setupHash: GE.setupHash(CONFIG.gates) });
  }
  const doneWhen = typeof o.done_when === 'string' ? o.done_when.trim() : '';
  if (!doneWhen) f.done = 'off';
  else if (GE_MODE === 'off') {
    const last = o.done_check;
    f.done = last?.tip === tip && last.command === doneWhen ? (last.ok ? 'green' : 'red') : 'missing';
  } else {
    const known = GE.latestDone(shared.entries(), { sha: tip, command: doneWhen, task: o.id });
    f.done = !known ? 'missing' : known.ok === true ? 'green' : 'red';
  }
  // Everything up to the done command is known: a migration, merge hooks, an owner wait, a red or missing gate or done
  // command sends the task solo before the guard, the review and the full diff are read.
  if (!BM.eligibility(o, f).ok) return f;
  const guard = MG.assessGuard({
    changes,
    ownedFiles: o.owned_files ?? [],
    sharedPatch: o.shared_patch ?? [],
    migrBlock: o.migr_block ?? null,
    migrations: CONFIG.migrations,
    protectedPaths: MG.withPaths(Array.isArray(CONFIG.protectedPaths) ? CONFIG.protectedPaths : undefined, shared.helperPaths),
    dependencyFiles: CONFIG.dependencyFiles,
    // Always stop (SAFETY-ALWAYS-ON-1, owner 14.12): mergeGuard.mode "warn" in the config is ignored (lib/alwaysOn.js).
    mode: 'stop',
    stopAll: CONFIG.mergeGuard?.stopAll === true,
    ...(Array.isArray(CONFIG.mergeGuard?.warnOnly) ? { warnOnly: CONFIG.mergeGuard.warnOnly } : {}),
  });
  if (!diffRead) f.guardStop = 'its diff could not be read';
  else if (shared.helperError) f.guardStop = shared.helperError;
  // BM-RV12-RED-1: a protected path SEC-EASE-2 eased to a warning also sends the task solo (BM.guardStopText).
  else if (BM.guardStopText(guard)) {
    // cicd-RV95 (security L2): an eased path is no stop in merge-track.mjs (it warns and merges), so the text says so and
    // f.guardEased lets the batch reason tell the two apart.
    f.guardEased = !guard.stop;
    f.guardStop = guard.stop ? BM.guardStopText(guard) : `${BM.guardStopText(guard)} (a protected path eased to a warning; the solo merge warns and merges it)`;
  }
  else {
    // AUD-B6-3 (audit bolk 6, 2.2): the solo merge's ratchet check (merge-track.mjs checkBaselinesAtMerge) in its
    // non-exiting form. A granted baseline is owned, so the guard above passes it; a raise sends the task solo, where the
    // solo merge asks as today. Only a task that changes a baseline costs the git reads.
    const RM = require('./lib/ratchetMerge.js');
    if (files.some((p) => RM.isRatchetBaseline(p))) f.guardStop = BM.baselineStop(RM.raises({ tip, base: `refs/heads/${BASE}`, cwd: GIT_ROOT, id: o.id }));
  }
  // As merge-track.mjs: a copy's source is not changed, so it is no collision (audit 11.12).
  const touched = BM.touchedPaths(changes);
  // HF-6: a sibling in review holds only what its branch changed (MERGE-GIT-ONCE-1: the diff its own facts read too, and
  // only for a sibling whose owned files meet this task's).
  const changedOf = (x) => shared.branches.changedOf(taskBranch(x));
  f.foreign = BM.foreignOwnersOf({ foreignOwners: MG.foreignOwners, touched, task: o, tasks, sharedPatchCollides: CONFIG.ownership?.sharedPatchCollides !== false, changedOf }).map((x) => (typeof x === 'string' ? x : (x.path ?? JSON.stringify(x))));
  // A hotspot changed without the task's hotspot_patch (lib/hotspots.js unagreed, the paths merge-track.mjs reads).
  const H = require('./lib/hotspots.js');
  f.hotspots = H.unagreed(touched, o, H.hotspotsOf(CONFIG));
  // The review gate and the review items, as merge reads them (mergeChecks).
  const reports = reviewReports(o);
  if (register) registerReviewItems(o.id, reports);
  // A real run registered review items just now, so it reads the queue again; the plan and the pulse use the run's queue.
  const fresh = (register ? read() : shared.queue).tasks.find((x) => x.id === o.id) ?? o;
  f.reviewStop = reviewGateStop(o, { tip, reports }) ?? reviewItemsStop(fresh);
  const WI = require('./lib/wiringItems.js');
  if (WI.stopOn(CONFIG) && WI.refusalLines(fresh, { cli: CLI, base: BASE })) {
    if (WI.doneStopOn(CONFIG)) f.wiringOpen = Math.max(1, (fresh.wiring ?? []).filter((x) => x?.status === 'open').length);
    // WIRE-BATCH-1: open items that are all exact text go in the batch (made on its merge tree before the gate); a
    // free-text item, a guard change or a protected path keeps the task solo, with the reason (lib/wiringApply.js).
    const WA = require('./lib/wiringApply.js');
    const open = WI.openItems(fresh);
    const prot = MG.withPaths(Array.isArray(CONFIG.protectedPaths) ? CONFIG.protectedPaths : undefined, shared.helperPaths);
    const needReport = open.some((x) => x?.file && !(typeof x.full === 'string' && x.full.trim()));
    const w = WA.batchWiring({ items: open, reportText: needReport ? wiringReportText(fresh) : null, isProtected: (p) => MG.isProtected(p, prot) });
    if (w.ok) f.wiringBatch = w.items;
    else f.wiringWhy = w.reason;
  }
  const diffRun = gitRun(['diff', `refs/heads/${BASE}...${tip}`]);
  // An unread diff read as empty gave focus 0 and no catalog stop (fail open; audit 11.12): stop as the guard above does.
  if (diffRun.code !== 0 && !f.guardStop) f.guardStop = 'its diff could not be read';
  const diff = diffRun.out;
  if (CONFIG.testWeakening?.enabled !== false && CONFIG.testWeakening?.focusStop !== false) {
    const TW = require('./lib/testWeakening.js');
    f.focus = TW.focusHits(TW.assess(diff, CONFIG.testWeakening)).length;
  }
  f.noTest = Boolean(require('./lib/fixTests.js').mergeStop(o, { config: CONFIG, cli: CLI }));
  if (require('./lib/catalog.js').setupOf(CONFIG).checkStop)
    f.catalogStop = Boolean(require('./lib/catalogChecks.js').mergeStop(catalogRulesFor(o.id, diff).result, { id: o.id, cli: CLI }));
  // What must stay out of git (H3 share, H4 privatePaths), as cli/merge/mergeChecks.mjs refuses it: lib/queueShare.js
  // denyReason on the files the task adds or changes (RV-BM1). A shared queue file merges solo as before, where the
  // repo's visibility is asked (an async lookup this read does not make). The solo merge stops it (share.trackingGuard is
  // always stop since SAFETY-ALWAYS-ON-1, lib/alwaysOn.js).
  const QS = require('./lib/queueShare.js');
  if (QS.shareOf(CONFIG).on && files.some((p) => QS.sharedFile(p, CONFIG)))
    f.shareStop = 'it changes a shared queue file (the tracking guard runs in a solo merge)';
  else {
    // BM-AUDIT-2 (P1-1): the added and changed files from the name-status diff above (lib/batchMerge.js addedFiles), not a
    // second git diff of the same range.
    const refused =
      !diffRead
        ? 'its diff could not be read for what must stay out of git'
        : QS.denyReason({ files: BM.addedFiles(changes), cfg: CONFIG, cache: null, cli: CLI });
    if (refused) f.shareStop = refused;
  }
  f.ownerRowsStop = ownerRowsStop(o.id, { write: register, queue: shared.queue });
  f.pick = receivePick(o);
  return f;
}

/**
 * WIRE-BATCH-1: the track report's text for items recorded before receive stored the whole WIRE text (`full`), as
 * `ravenseat wiring --apply` reads it (cli/wiring.mjs). null when there is none (the task then merges solo).
 */
function wiringReportText(o) {
  try {
    const found = trackReport(o, [scratchpadFor(o.scratchpad ?? null), o.scratchpad ?? null]);
    const p = found.report?.path;
    return p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  } catch {
    // error-ignored: no readable report, the items stay free of a whole text and the task merges solo
    return null;
  }
}

// ---- The cost verdict of merge --batch --plan and the pulse trigger (MB-1, BM-1 section 2) -----------------------------

/**
 * The share of the test files receive's quick gate picked on the task (lib/batchMerge.js pickShare), from its newest
 * gates-receive-<id>.log (cli/merge/evidence.mjs receiveGates: in the receive scratchpad, else the queue folder). null
 * when there is no log or no pick line: unknown, counted as a full pick in the cost and never a reason to merge solo.
 */
function receivePick(o) {
  const roots = [...new Set([scratchpadFor(o.scratchpad ?? null), FOLDER].filter(Boolean))];
  let best = null;
  for (const root of roots) {
    const file = path.join(root, `gates-receive-${o.id}.log`);
    try {
      const at = fs.statSync(file).mtimeMs;
      if (!best || at > best.at) best = { file, at };
    } catch {
      // error-ignored: no log in this folder
    }
  }
  if (!best) return null;
  try {
    return BM.pickShare(fs.readFileSync(best.file, 'utf8'));
  } catch {
    return null; // error-ignored: an unreadable log is an unknown share
  }
}

/** Q and F (seconds) from the local test run log, as scripts/test-runs.mjs writes it (RAVENSEAT_TEST_RUNS_LOG, else <dataFolder>/test-runs.jsonl). */
function runTimesNow() {
  const file = process.env.RAVENSEAT_TEST_RUNS_LOG || path.join(FOLDER, 'test-runs.jsonl');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { Q: null, F: null, file };
  }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // error-ignored: a cut or broken row
    }
  }
  // BM-AUDIT-1 (P0-1): F is the whole batch gate (every gates.full command, redteam too), from the time log's full gate
  // rows of the last 30 days on top of the suite's own time.
  const commands = require('./lib/controls.js').commandsOf(CONFIG.gates?.full);
  const gateRows = commands.length ? readTimeLog({ from: new Date(Date.now() - 30 * 86_400_000).toISOString() }).filter((r) => r?.event === 'gate' && r.kind === 'full') : [];
  return { ...BM.runTimes(rows, { gateRows, commands }), file };
}

/**
 * BATCH-CLOG-1: how long one gate run of these tasks takes (lib/batchMerge.js batchEstimate, seconds or null) and why it
 * cannot fit in the limit gates.mjs holds a batch's gate to (overTimeLimit, or null), with the setting it comes from
 * (gateLimit).
 */
function batchFit(tasks, t = runTimesNow(), gateSet = batchGateSet(tasks)) {
  const estSec = BM.batchEstimate({ kind: gateSet.kind, shares: tasks.map((c) => c.pick ?? null), Q: t.Q, F: t.F, memory: BM.readAutoMemory(FOLDER) });
  const limit = BM.gateLimit(CONFIG, gateSet.kind);
  return { estSec, over: BM.overTimeLimit({ estSec, ...limit }), setting: limit.setting };
}

/** The plan's cost lines: one per task in the chain with its pick, the COST line and the one VERDICT line (returned). */
function planVerdict(chain, setup, say = (l) => console.log(l)) {
  for (const c of chain)
    say(
      `BATCH ${c.id}: ${c.pick == null ? 'pick unknown (no pick line in its receive gate log; counted as a full pick)' : `pick ${Math.round(c.pick * 100)} % of the test files`}`,
    );
  const t = runTimesNow();
  const cost = BM.batchCost({ shares: chain.map((c) => c.pick ?? null), Q: t.Q, F: t.F, kind: batchGateSet(chain).kind });
  say(`COST: ${cost.text} (run times from ${t.file})`);
  const verdict = BM.verdictLine({ ids: chain.map((c) => c.id), cost, minSize: setup.minSize, over: batchFit(chain, t).over });
  say(`VERDICT: ${verdict}`);
  return verdict;
}

/**
 * The pulse's batch item (cli/pulseCheck.mjs): with at least two tasks in review, their batch facts read-only (no review
 * items registered, nothing packed), and one `MERGE BATCH` line when lib/batchMerge.js batchTrigger holds. Never throws.
 * BM-AUDIT-2 (P1-1): the pulse's own queue and its evidence reader (evidenceReader) are used, so the item reads neither
 * queue.json nor the evidence store again.
 * @returns {{ ids: string[], line: string }|null}
 */
export function batchPulseItem(queue, { entries = null } = {}) {
  if (PRF.isOn(CONFIG)) return null; // merge --batch is refused there (cmdMerge)
  try {
    const use = L.spaceUse(queue);
    const tasks = queue.tasks ?? [];
    // HF2-PARK (A4): use.review leaves every park out, also an auto park (AUTO-PARK-2) that merge --batch takes; count
    // what the batch may take (in review, not merge-held), so auto-parked merge-ready tasks still raise MERGE BATCH.
    if (tasks.filter((x) => x.status === 'review' && !RH.mergeHeld(x)).length < 2) return null;
    const setup = BM.setupOf(CONFIG);
    // BATCH-CLOG-1: no batch is proposed on a base head where one hit the time limit or was stopped (the pulse names the
    // single merges there, cli/pulse/act.mjs autoBatchStep), nor with a task from one that did not land there.
    const inReview = tasks.filter((x) => x.status === 'review');
    const hold = BM.batchHold(BM.readAutoMemory(FOLDER), gitOut(['rev-parse', '--verify', `refs/heads/${BASE}`]), inReview.map((x) => x.id));
    if (hold.all) return null;
    const review = inReview
      .filter((x) => !hold.out.has(x.id))
      .sort((x, y) => String(x.delivered ?? '').localeCompare(String(y.delivered ?? '')));
    const eligible = [];
    const shared = batchShared({ queue, entries });
    let stale = 0;
    for (const o of review) {
      const f = batchFacts(o, tasks, { register: false, shared });
      if (!BM.eligibility(o, f).ok || BM.staleCap(f.gate, stale, setup.maxStale)) continue;
      if (f.gate === 'stale') stale++;
      eligible.push({ id: o.id, pick: f.pick ?? null, class: o.class ?? null, migr_block: o.migr_block ?? null, files: f.files });
    }
    // BM-AUDIT-1 review L2: under two eligible tasks batchTrigger never holds, so the 30-day time log is not read.
    if (eligible.length < 2) return null;
    const first = eligible.slice(0, setup.maxSize);
    const t = runTimesNow();
    const cost = BM.batchCost({ shares: first.map((e) => e.pick), Q: t.Q, F: t.F, kind: batchGateSet(first).kind });
    if (!BM.batchTrigger({ eligible: eligible.length, review: use.review, maxReview: use.maxReview, cost })) return null;
    if (batchFit(first, t).over) return null; // the plan would only say SOLO
    const ids = first.map((e) => e.id);
    return {
      ids,
      line:
        `MERGE BATCH ${ids.join(' ')}: ${eligible.length} task(s) in review may merge in one batch (${cost.text}). ` +
        `Next: ${CLI} merge --batch --plan ${ids.join(' ')}`,
    };
  } catch {
    return null; // error-ignored: the rest of the pulse
  }
}

// The copy of the repo the batch gate and the file runs use (stagingCopy) is in merge/mergeSteps.mjs since MERGE-ONCE-1:
// a solo merge stages its merge and its one gate run in the same kind of copy.

/**
 * One task's turn in a batch's choice: its queue record and its facts ({ o, f }).
 * BATCH-RECHECK-1: a run asks for a running receive first and reads the task after it, so a receive that recorded and
 * ended since the queue was read is seen (the plan changes nothing, so it keeps the one read).
 * MERGE-GIT-ONCE-1: a new record must not meet an old tip, read before it for a sibling, so a run forgets the tip in between.
 * `receiving` and `fresh` are for tests.
 */
export function taskTurn(listed, { plan, branches, facts, receiving = receiveRunningStop, fresh = (id) => read().tasks.find((x) => x.id === id) }) {
  const running = receiving(listed.id);
  const o = plan ? listed : (fresh(listed.id) ?? listed);
  if (!plan) branches.forget(taskBranch(o));
  return { o, f: facts(o, running) };
}

/** `ravenseat merge --batch` (the usage is at the top of queue.mjs). */
async function cmdMergeBatch() {
  const plan = a.includes('--plan');
  const setup = BM.setupOf(CONFIG);
  const max = val('--max') != null ? Number(val('--max')) : null;
  if (max != null && !(Number.isInteger(max) && max >= 2 && max <= BM.MAX_SIZE_CAP))
    die(`merge --batch --max takes a whole number from 2 to ${BM.MAX_SIZE_CAP}.`);
  if (max != null) setup.maxSize = max;
  const ids = positional(1, ['--max', '--scratchpad', '--skip']);
  stopOnDrift(`${CLI} merge --batch`);
  // The lock and the state are keyed '--batch' (never a task id), so the lock's own hints read `merge --batch --resume`.
  const resume = !plan && a.includes('--resume');
  if (a.includes('--skip') && !resume) die(`merge --batch --skip <id> goes with --resume: it passes a task's done step in a cut-off batch.`);
  // BM-LOCK-SHORT-1 (owner answer BM-AUDIT-2 choice 1): a new batch holds no merge lock while it packs and gates, so
  // other merges are not held up for hours; landBatch takes it for the fast-forward and done and checks again under it
  // (the base tip, a cut-off batch's state, git in progress). Only --resume, which runs those steps alone, takes it here.
  if (resume) return resumeBatch(takeMergeLock(BATCH_KEY, { resume }));
  const before = plan ? null : ML.readState(FOLDER, BATCH_KEY);
  if (before)
    die(
      batchTidyingText(before) ??
      `A batch merge was cut off after its gate (${ML.stateFile(FOLDER, BATCH_KEY)}): run ${CLI} merge --batch --resume first, ` +
        'which finishes it (the fast-forward, done and the cleanup). Nothing was done.',
    );
  if (!plan) {
    const busy = ML.gitInProgress(gitPathOf);
    if (busy.length)
      die(`git has an unfinished ${busy.map((b) => b.kind).join(', ')} in ${GIT_ROOT}: settle it first. Nothing was done.`);
  }
  // The batch logs belong to no task: with no scratchpad named they stay in the data folder's own gate-logs/.
  const folder = scratchpadFor(FOLDER) ?? FOLDER;
  if (!plan) guardBeforeMerge({ id: 'batch', force: false, folder });
  const queue = read();
  const tasks = queue.tasks;
  for (const id of ids) if (!tasks.some((x) => x.id === id)) die(`Unknown task ${id}`);
  const chosen = ids.length
    ? ids.map((id) => tasks.find((x) => x.id === id))
    : tasks.filter((x) => x.status === 'review').sort((x, y) => String(x.delivered ?? '').localeCompare(String(y.delivered ?? '')));
  const candidates = [];
  const solo = [];
  const shared = batchShared({ queue });
  // BM-AUDIT-2 (P1-4.2): `--plan --json` (the auto batch's run, cli/pulseCheck.mjs autoRunSteps) prints one JSON line,
  // { verdict, chain, solo, next, lines }, read with lib/batchMerge.js planFromJson; `lines` are the plan's text lines.
  const json = plan && a.includes('--json');
  const planLines = [];
  const say = (l) => (json ? planLines.push(l) : console.log(l));
  const sayPlan = (data) => {
    if (json) console.log(JSON.stringify({ ...data, lines: planLines }));
  };
  const heldSplit = RH.splitHeld(chosen, { cli: CLI, what: 'merge --batch' });
  for (const l of heldSplit.lines) say(l);
  let stale = 0;
  for (const listed of heldSplit.keep) {
    const { o, f } = taskTurn(listed, { plan, branches: shared.branches, facts: (x, receiving) => batchFacts(x, tasks, { register: !plan, shared, receiving }) });
    let e = BM.eligibility(o, f);
    const capped = e.ok ? BM.staleCap(f.gate, stale, setup.maxStale) : null;
    if (capped) e = { ok: false, reason: capped };
    else if (e.ok && f.gate === 'stale') stale++;
    if (e.ok)
      candidates.push({
        id: o.id, title: o.title ?? null, feature: o.feature ?? null, domain: o.domain ?? null, project: o.project ?? null, branch: f.branch, tip: f.tip, files: f.files ?? [], names: f.names ?? [], head_start: o.head_start ?? null, issue: o.issue ?? null, pick: f.pick ?? null,
        class: o.class ?? null, migr_block: o.migr_block ?? null, gate: f.gate, gate_class: gateClassOf(o, f.tip), ...(f.wiringBatch?.length ? { wiring: f.wiringBatch } : {}),
      });
    else solo.push({ id: o.id, reason: e.reason });
  }
  // HOOKS-5: the project's before.merge hooks run for each batch task, as merge-track runs them for a solo merge; a task
  // they stop leaves the batch before any gate runs. The plan (the pulse) runs no hook.
  if (!plan && candidates.length) {
    const hooked = require('./lib/lifecycle.js').batchBeforeMerge(candidates, { gitCwd: GIT_ROOT });
    candidates.splice(0, candidates.length, ...hooked.keep);
    solo.push(...hooked.stopped);
  }
  for (const s of solo) say(BM.soloLine(s, CLI));
  if (candidates.length < setup.minSize) {
    say(
      `No batch: ${candidates.length} task(s) may go in one, and a batch needs ${setup.minSize}. ` +
        `${candidates.length ? `Merge ${candidates.map((c) => c.id).join(', ')} with ${CLI} merge <id>.` : ''}`.trim(),
    );
    if (plan) {
      const verdict = BM.verdictLine({ ids: candidates.map((c) => c.id), minSize: setup.minSize });
      say(`VERDICT: ${verdict}`);
      sayPlan({ verdict: BM.verdictOf(verdict), chain: candidates.map((c) => c.id), solo, next: [] });
    }
    process.exitCode = plan ? 0 : 1;
    return;
  }
  const { sha: mainHead, onBase } = BM.baseNow(gitRun, `refs/heads/${BASE}`);
  if (!mainHead) die(`${BASE} has no commit. Nothing was done.`);
  const message = messageWriter();
  if (plan) {
    const p = BM.pack({ strategy: BM.mergeStrategyOf(CONFIG), git: gitRun, base: mainHead, into: BASE, candidates, maxSize: setup.maxSize, unionFiles: setup.unionFiles, message });
    say(BM.planLine({ ids: p.chain.map((c) => c.id), base: BASE, head: mainHead, canReuse: !p.chain.length || canReuseGates(batchGateSet(p.chain)) }));
    for (const c of p.chain) if (c.union.length) say(`UNION ${c.id}: ${c.union.join(', ')} (append-only, both sides kept)`);
    for (const w of p.waiting) say(`NEXT BATCH ${w.id}: ${w.reason}`);
    const verdict = planVerdict(p.chain, setup, say);
    say(
      p.chain.length && BM.verdictOf(verdict) === 'SOLO'
        ? `Nothing was changed. One at a time: ${p.chain.map((c) => `${CLI} merge ${c.id}`).join(', then ')}`
        : `Nothing was changed. Run it: ${CLI} merge --batch ${p.chain.map((c) => c.id).join(' ')}`,
    );
    sayPlan({
      verdict: BM.verdictOf(verdict), chain: p.chain.map((c) => c.id), solo,
      next: p.waiting.map((w) => ({ id: w.id, reason: w.reason })),
    });
    return;
  }
  // Staged changes in the main checkout, or uncommitted work in a file the batch changes, make the fast-forward fail at
  // the end, after hours of gating: said now, before any gate runs (audit 11.12; LOG-11 and BATCH-USERWORK-1: the solo
  // merge's own check and texts, lib/mergeUserWork.js, over every task tip of the batch).
  // MERGE-GIT-ONCE-1: the files each task changes against the base were read with its facts, so git is not asked again.
  const own = batchUserWork({ onBase, incoming: candidates.flatMap((c) => c.names) }, `the batch (${candidates.map((c) => c.id).join(', ')})`);
  if (own) die(own);
  // BATCH-CLOG-1: a batch whose gate cannot fit in the time limit gives no verdict after all that time, so it is not
  // started (the plan says SOLO for the same reason).
  // BATCH-QUICK-1: the batch's gate set (quick or full), the same for the batch tip and the culprit search.
  const { inBatch, gateSet, packable, later } = batchScope(candidates, setup, (list) =>
    BM.pack({ strategy: BM.mergeStrategyOf(CONFIG), git: gitRun, base: mainHead, into: BASE, candidates: list, maxSize: setup.maxSize, unionFiles: setup.unionFiles, message }).chain);
  const fit = batchFit(inBatch, runTimesNow(), gateSet);
  if (fit.over)
    die(
      `NOT STARTED: ${fit.over}, so this batch would end with no verdict. Merge one at a time: ` +
        `${CLI} merge ${candidates[0].id}${candidates.length > 1 ? `, then the same for ${candidates.slice(1).map((c) => c.id).join(' ')}` : ''}. ` +
        `Or raise ${fit.setting}. Nothing was done.`,
    );
  // cicd-RV9: one batch run at a time (lib/batchMerge.js BATCH_RUN_LOCK): the merge lock is no longer held while the
  // batch gates, so two runs would share the gate log names. A run that dies leaves a dead pid, taken over as stale.
  const runLock = BM.takeAutoLock(FOLDER, { name: BM.BATCH_RUN_LOCK, key: candidates.map((c) => c.id).join(' ') });
  if (!runLock.ok) die(runLock.error ? `merge --batch could not take its run lock: ${runLock.error}. Nothing was done.` : BM.batchRunHeldText(runLock.held, { cli: CLI }));
  // AUD-B6-3 (audit bolk 6, 2.6): a die or process.exit inside the run skips the finally, so the exit releases it too.
  const offExit = BM.releaseOnExit(FOLDER, { name: BM.BATCH_RUN_LOCK });
  try {
    console.log(`BATCH GATE ${gateSet.kind}${gateSet.cls ? ` (class ${gateSet.cls})` : ''}: ${gateSet.why}.`);
    for (const c of later) console.log(`NEXT BATCH ${c.id}: it needs a heavier gate than this batch runs, and it is not in it (still in review)`);
    // BATCH-RECHECK-1: a task stopped while the gate ran leaves the batch, and the rest is gated once more in this run
    // (as after a culprit): the pulse starts no second batch with them on this base head. Once, so a run stays bounded.
    // BATCH-FAST-1: the rest is a new chain with a new tip, so nothing of the first try counts for it: the reuse rule is
    // asked again for each task on the new chain, and after a red gate in this run nothing is reused (as in runBatch).
    let pool = packable;
    let sawRed = false;
    for (let regate = true; pool.length; regate = false) {
      // BATCH-CLOG-1: this run in the auto batch's memory, so a batch that does not land is not started again on this head.
      const track = BM.batchRunTracker(FOLDER, { base: mainHead, kind: gateSet.kind, estSec: fit.estSec });
      track.begin(pool.slice(0, setup.maxSize).map((c) => c.id)); // the packing writes the exact tasks before the gate
      const since = Date.now();
      const result = await runBatchGated({ candidates: pool, setup, mainHead, folder, message, gateSet, track, sawRed });
      track.end(result);
      sawRed ||= result.culprits.length > 0;
      const { rest, landed } = landBatch({ result, mainHead, gateSet, gateSec: Math.round((Date.now() - since) / 1000), regateMin: regate ? setup.minSize : null });
      if (landed) track.landed();
      pool = candidates.filter((c) => rest.includes(c.id));
    }
  } finally {
    offExit();
    BM.releaseAutoLock(FOLDER, { name: BM.BATCH_RUN_LOCK });
  }
}

/**
 * BATCH-CLOG-1: `ravenseat merge --batch-stop`: ends the running batch (the pulse's or one started by hand) and its own
 * processes, and frees its locks; the rules are in lib/batchMerge.js stopBatch. A track never stops the queue's batch.
 */
async function cmdBatchStop() {
  if (a.length > 2) die(`${CLI} merge --batch-stop takes nothing else. Nothing was done.`);
  if ((await import('./runStop.mjs')).trackHere()) die(`${CLI} merge --batch-stop is the orchestrator's, not a track's. Nothing was done.`);
  const W = require('./lib/waitMode.js');
  const r = BM.stopBatch({
    folder: FOLDER,
    cli: CLI,
    base: BASE,
    takeMerge: () =>
      takeMergeLock(BATCH_KEY, {
        resume: false,
        onHeld: (got) => ({ held: got.holder ? `${got.holder.command ?? 'merge'} ${got.holder.task ?? '?'} (pid ${got.holder.pid ?? '?'})` : 'another process' }),
      }),
    readState: () => ML.readState(FOLDER, BATCH_KEY),
    startTimeOf: (pid) => require('./lib/pidIdentity.js').osStartMs(pid),
    kill: W.killRunTree,
    pause: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  });
  for (const l of r.lines) console.log(l);
  process.exitCode = r.code;
}

/**
 * LOG-11 and BATCH-USERWORK-1: the solo merge's check of the user's own work in the main checkout (lib/mergeUserWork.js
 * checkUserWork: staged changes, or uncommitted work in a file a tip changes, also inside a wholly untracked folder),
 * for the files the tasks change (`incoming`, before the gate) or the batch tip (`tip`, before the fast-forward). Only when
 * the main checkout has the base checked out (`onBase`, lib/batchMerge.js baseNow): otherwise the fast-forward moves the ref
 * alone (update-ref) and no file in the checkout changes. Prints the stale index entries it cleaned. Gives the stop text, or null.
 */
function batchUserWork({ onBase, tip = null, incoming = null }, label) {
  if (!onBase) return null;
  const own = require('./lib/mergeUserWork.js').checkUserWork({ cwd: GIT_ROOT, tip, incoming, branch: label });
  for (const f of own.cleaned) console.log(`  cleaned stale index for ${f} (equal to HEAD)`);
  return own.stop;
}

/**
 * BATCH-QUICK-1: the gate set of a batch (lib/batchMerge.js gateKindFor) from its candidates: their class, migration and
 * whether their changed files touch a raise path (gates.raisePaths when a list, else protectedPaths; lib/gateClass.js
 * protectedHit, the core floor included). `args` are gates.mjs's mode flags, `commands` the list that runs (the verdict
 * step's base gate cover reads it). BATCH-FAST-1: push.ciProof no longer decides; with no quick gate commands set up
 * there is nothing quick to run, so the full gate runs.
 */
function batchGateSet(candidates) {
  const GC = require('./lib/gateClass.js');
  const raise = GC.raiseList(CONFIG.gates, CONFIG.protectedPaths).raise;
  const tasks = (candidates ?? []).map((c) => {
    const hit = Array.isArray(c.files) ? GC.protectedHit(c.files, raise) : null;
    const raised = !Array.isArray(c.files) ? 'its changed files are not known' : hit ? `${hit.path} (${hit.entry})` : null;
    return { id: c.id, class: c.class ?? null, migr_block: c.migr_block ?? null, raised };
  });
  const k = BM.gateKindFor(tasks);
  const byClass = GC.byClassOn(CONFIG.gates);
  const list = GC.classList(CONFIG.gates, byClass ? k.cls : null);
  // A task type's own gates run beside the batch's list, in a full gate too: no later gate has them.
  const typed = [...new Set((candidates ?? []).map((c) => c.gate_class).filter((x) => x?.startsWith(GC.TYPE_ARG)))].sort();
  const types = typed.length ? (GC.readArg(typed.join(','), CONFIG)?.types ?? []) : [];
  const together = (rows) => GC.withLists(rows, types).map((r) => r.cmd);
  if (k.kind !== 'quick' || !list.commands.length)
    return {
      kind: 'full', cls: null, why: k.kind !== 'quick' ? k.why : 'no quick gate commands are set up',
      args: ['--full', ...(typed.length ? ['--class', typed.join(',')] : [])], commands: typed.length ? together(GC.gateRows(CONFIG.gates?.full)) : GC.commandsOf(CONFIG.gates?.full),
    };
  // With a type the class is always named: `type:` alone would run the types' lists and nothing else.
  const cls = [...(byClass || typed.length ? [k.cls] : []), ...typed];
  return { ...k, args: ['--quick', ...(cls.length ? ['--class', cls.join(',')] : [])], commands: typed.length ? together(list.rows) : list.commands };
}

/**
 * BATCH-SAFE-PACK-1: the gate set of a run from the tasks in the batch (`inBatch`), not from those maxSize cuts off. The
 * first maxSize are in it, unless a conflict lets a later one in: when the later ones would change the gate, the packing
 * (`chainOf`) says which are in. `later` are the ones left out that need a heavier gate than that: they are never packed
 * (`packable`) in this run, not after a culprit either, so nothing lands on a gate lighter than its own.
 */
function batchScope(candidates, { maxSize }, chainOf) {
  const first = candidates.slice(0, maxSize);
  const same = (x, y) => x.args.join(' ') === y.args.join(' ');
  const set = batchGateSet(first);
  if (same(set, batchGateSet(candidates))) return { inBatch: first, gateSet: set, packable: candidates, later: [] };
  const ids = new Set(chainOf(candidates).map((c) => c.id));
  const inBatch = ids.size ? candidates.filter((c) => ids.has(c.id)) : first;
  const gateSet = batchGateSet(inBatch);
  const later = candidates.filter((c) => !same(gateSet, batchGateSet([...inBatch, c])));
  return { inBatch, gateSet, packable: candidates.filter((c) => !later.includes(c)), later };
}

/** BATCH-FAST-1: the class whose list receive ran for the task (evidence.mjs trackGates, raised or not), as the single merge passes it to merge-track.mjs (mergeSteps.mjs gateClass), or `type:<name>` for a task type's own list. null for the plain quick list. */
const gateClassOf = (o, tip) => require('./lib/gateClass.js').classArg(trackGates(o, { tip }), CONFIG.gates);

/** BATCH-FAST-1: does the project have before.merge hooks? A trial merge would run each of them twice, so none is made. */
const beforeMergeHooks = () => Boolean(CONFIG.hooks && require('./lib/userHooks.js').readHooks(CONFIG).hooks['before.merge']?.length);
/** BATCH-FAST-1: can a batch with this gate set reuse a green gate at all (reuseAsker's fixed conditions; the plan says so)? */
const canReuseGates = (gateSet) => gateSet.kind === 'quick' && GE_MODE !== 'off' && !beforeMergeHooks();

/**
 * BATCH-FAST-1: the single merge's own reuse rule for one task on the chain before it (lib/batchMerge.js chainReuse). The
 * rule lives in merge-track.mjs (gateReuseLine), so that script itself makes the trial merge in the batch's staging copy,
 * as a staged single merge does, and its line is read (reuseVerdict): never a second version of the rule here. The trial
 * commit is thrown away; what lands is the packed chain. null (no reuse, the gate runs) for a full gate set or with the
 * gate evidence off. With before.merge hooks no trial runs: merge-track.mjs would run each hook a second time. `sawRed`: a
 * gate was red earlier in this run (cmdMergeBatch's second try), so nothing is reused. `start`: the base is unverified and
 * this gate proves it again (lib/batchMerge.js gateStartOf), so nothing is reused either.
 */
function reuseAsker({ gateSet, copy, injected, sawRed = false, start = null }) {
  if (gateSet.kind !== 'quick' || GE_MODE === 'off') return null;
  if (sawRed) return () => ({ ok: false, why: 'a gate of this run was red, so the rest is gated again' });
  if (start) return () => ({ ok: false, why: `${BASE} is unverified, so the gate runs from its newest green commit ${short(start)}` });
  if (beforeMergeHooks())
    return () => ({ ok: false, why: 'the project has before.merge hooks, which a trial merge would run twice' });
  return (prev, c) => {
    const args = [
      path.join(HERE, 'merge-track.mjs'), c.branch, '--tip', c.tip, '--into', BASE, '--keep-worktree',
      ...(c.head_start ? ['--wave-base', c.head_start] : []), ...(c.gate_class ? ['--gate-class', c.gate_class] : []),
    ];
    try {
      if (injected) return BM.reuseVerdict(injected({ step: 'batch-reuse', cmd: process.execPath, args, base: prev, tip: c.tip, at: () => copy.at(prev) }), c.tip);
      const r = spawnSync(process.execPath, args, {
        cwd: copy.at(prev), encoding: 'utf8', env: process.env, maxBuffer: 256 * 1024 * 1024, timeout: BATCH_TIMEOUT_MS.git, windowsHide: true,
      });
      return BM.reuseVerdict({ code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }, c.tip);
    } catch (e) {
      return { ok: false, why: `its trial merge could not run (${e?.message ?? e})` };
    }
  };
}

/**
 * The merge message of each task, the one merge-track.mjs writes (lib/batchMerge.js messageFor): the subject and the
 * issue's "Refs: #n" trailer, the origin repo read once. Fail open to the bare subject.
 */
function messageWriter() {
  let origin = null;
  try {
    const IL = require('./lib/issueLink.js');
    origin = IL.originRepo(require('./lib/repoVisibility.js').remoteUrlOf(GIT_ROOT, CONFIG.remote ?? 'origin'));
  } catch {
    origin = null; // no remote: no repo part, withRefs decides what it can write
  }
  return (c) => BM.messageFor(c, { into: BASE, originRepo: origin, config: CONFIG });
}

/**
 * RV-BM2: does ravenseat's own trusted evidence hold a green full gate run on the base head, under the gate setup in
 * use (lib/gateEvidence.js latest, kind full, the configured full commands)? Then the full-gate culprit search skips
 * its base run. false when evidence is off, no full gate is set up, or anything cannot be read (the search runs it).
 */
function baseFullGreen(sha) {
  if (GE_MODE === 'off') return false;
  try {
    const GE = require('./lib/gateEvidence.js');
    const commands = require('./lib/controls.js').commandsOf(CONFIG.gates?.full);
    if (!commands.length) return false;
    const known = GE.latest(GE.readStore(GE.storeFile(FOLDER)).entries, {
      sha, kinds: ['full'], commands, setupHash: GE.setupHash(CONFIG.gates), legacy: false,
    });
    return known?.ok === true;
  } catch {
    return false; // error-ignored: unknown is not green, so the search checks the base itself
  }
}

/**
 * The batch through lib/batchMerge.js runBatch with the real gate: the full gate in the staging copy, recording ravenseat's
 * own evidence on the tip (QUEUE_GATE_BASE = the base head), and the red files' own command for the search. The tests
 * inject both (QUEUE_MERGE_RUNNING: steps batch-gate and batch-files).
 */
async function runBatchGated({ candidates, setup, mainHead, folder, message, gateSet, track, sawRed = false }) {
  const injected = process.env.QUEUE_MERGE_RUNNING
    ? (await import(pathToFileURL(path.resolve(process.env.QUEUE_MERGE_RUNNING)).href)).default
    : null;
  const copy = stagingCopy();
  let gateNo = 0;
  // BATCH-LOCK-TIDY-1: on an unverified base every quick gate of this batch picks its tests from the newest green commit.
  const start = gateSet.kind === 'quick' && BASE_SETUP.enabled
    ? BM.gateStartOf({ health: readHealth(), head: mainHead, isAncestor: (x, y) => gitRun(['merge-base', '--is-ancestor', x, y]).code === 0 })
    : null;
  // RV-BM2: the gate's verdict comes from its exit code and its OWN output (lib/batchMerge.js gateVerdict): gates.mjs's
  // stdout is teed live to this process's stdout and to a file of this run (the commands' output is in the log, never on gates.mjs's stdout), so a test that
  // prints a "Red test files" or "STALLED" line is never read as the gate's. Both files are removed before each run:
  // the numbers start at 1 in every batch, and a run that ends before gates.mjs writes its log (exit 7, a usage stop)
  // must not leave the last batch's log to be read as this one's.
  // BATCH-FAST-1: `from` is the last commit of the reused tasks when only some are (runBatch), else the base head.
  const gate = (sha, from = null) => {
    const since = from ?? start ?? mainHead;
    gateNo++;
    BM.refreshAutoLock(FOLDER, { name: BM.BATCH_RUN_LOCK }); // a long culprit search stays under the stale time per step
    track.gateStarts();
    // GATE-LOGS-TIDY-1: under gate-logs/ (lib/batchMerge.js batchGateLogs), loose ones from before moved there.
    const { logFile, outFile } = BM.batchGateLogs(folder, gateNo);
    for (const f of [logFile, outFile]) fs.rmSync(f, { force: true });
    // BATCH-QUICK-1: gateSet.args (--full, or --quick [--class X]) on the tip and in every culprit search step alike.
    // P1-2 (review 13.12): the culprit search's run on the base head itself gets no --track-base/--track-tip. Its diff
    // against itself is empty, so a quick gate (test-changed from QUEUE_GATE_BASE) would pick no test and pass on a broken
    // base, and the first task would be blamed. Without them gates.mjs gives no gate base there and test-changed runs FULL.
    const trackArgs = sha === mainHead ? [] : ['--track-base', since, '--track-tip', sha];
    const args = [path.join(HERE, 'gates.mjs'), ...gateSet.args, '--evidence', '--log', logFile, ...trackArgs];
    // HF-3: fail-fast, so a red lint ends the batch gate in seconds and names itself for the culprit search.
    const env = { ...process.env, QUEUE_GATE_BASE: since, QUEUE_GATE_FAIL_FAST: '1' };
    let code;
    let out;
    if (injected) ({ code, out } = injected({ step: 'batch-gate', cmd: process.execPath, args, tip: sha, base: mainHead, env }));
    else {
      const cwd = copy.at(sha);
      // r1: through the tee (lib/batchMerge.js batchGateTee): gates.mjs's lines stay live here (a wait-mode run's <id>.out
      // keeps moving, so the pulse sees no quiet run) and land in outFile too. The tee holds the gate to
      // BATCH_TIMEOUT_MS.gate and ends its tree there; this bound is the backstop around the tee.
      const r = spawnSync(
        process.execPath,
        BM.teeArgs({ outFile, maxMs: BATCH_TIMEOUT_MS.gate, gateArgs: [...args, '--cwd', cwd] }),
        { cwd, env, stdio: 'inherit', windowsHide: true, timeout: BATCH_TIMEOUT_MS.gate + 5 * 60_000 },
      );
      code = r.status;
      try {
        out = fs.readFileSync(outFile, 'utf8');
      } catch {
        out = '';
      }
    }
    const verdict = BM.gateVerdict({ code, out });
    track.gateEnded(verdict);
    return verdict;
  };
  // Three-way (lib/batchMerge.js findCulprit, filesVerdict): true red, false green, null no verdict (cut off by its
  // bound, not started, or an exit code that is no verdict). Each command runs through `ravenseat heavy` (cli/heavy.mjs)
  // as one argv word: no shell here, a slot of the gate queue as every heavy run (the same queue folder as gates.mjs),
  // and the time bound BATCH_TIMEOUT_MS.files around the wait and the run.
  const filesRun = (sha, commands) => {
    // BM-AUDIT-2 (P1-3.2): the gate's own QUEUE_GATE_BASE and run kind (lib/batchMerge.js filesRunEnv), so the red files
    // run as the batch gate ran them; the temp folder is the heavy run's own (cli/heavy.mjs, FR-22), as gates.mjs's.
    const base = require('./lib/gateEnv.js').gateEnv(process.env).env;
    for (const k of ['QUEUE_GATE_QUEUE_DIR', 'QUEUE_GATE_QUEUE']) if (process.env[k] != null) base[k] = process.env[k];
    const env = BM.filesRunEnv(base, { base: start ?? mainHead });
    if (injected) return BM.filesVerdict(injected({ step: 'batch-files', cmd: commands.join(' ; '), args: [], tip: sha, base: mainHead, env }).code);
    const cwd = copy.at(sha);
    let red = false;
    for (const c of commands) {
      const heavyArgs = [path.join(HERE, 'queue.mjs'), 'heavy', '--', c];
      const r = spawnSync(process.execPath, heavyArgs, { cwd, env, stdio: 'inherit', windowsHide: true, timeout: BATCH_TIMEOUT_MS.files });
      const v = r.error ? null : BM.filesVerdict(r.status);
      if (v == null) return null;
      if (v) red = true;
    }
    return red;
  };
  // The base's own full gate, when trusted evidence holds it green: the full-gate culprit search need not run it again.
  // BATCH-QUICK-1: only for a full batch gate; a quick one checks the base with its own (cheap) run.
  const baseGreen = gateSet.kind === 'full' && baseFullGreen(mainHead);
  try {
    return BM.runBatch({
      strategy: BM.mergeStrategyOf(CONFIG), git: gitRun, base: mainHead, into: BASE, candidates, setup, gate, filesRun, filesOf: (c) => c.files, log: (l) => console.log(l), message, baseGreen, onPacked: track.packed,
      reuse: reuseAsker({ gateSet, copy, injected, sawRed, start }), start,
    });
  } finally {
    copy.remove();
  }
}

/**
 * After the gate: the culprits' blocks, then (green part only) the fast-forward, the base verdict, done, the cleanup.
 * Returns `rest`, the ids to gate again (finishBatch), else an empty list, and `landed`: the batch tip is on the base (its
 * ff step ended, whatever a later step did).
 */
function landBatch({ result, mainHead, gateSet = null, gateSec = null, regateMin = null }) {
  const kind = gateSet?.kind ?? 'full';
  console.log(`Gate runs: ${result.gateRuns} ${kind}, ${result.fileRuns} with only the red files.`);
  // The culprits: an open gate-red block each, so the fix round is the next step (they stay in review, unmerged).
  if (result.culprits.length)
    edit((queue) => {
      for (const c of result.culprits) {
        const x = queue.tasks.find((y) => y.id === c.id);
        if (x) L.openBlock(x, 'gate-red', { note: `merge --batch: ${c.how}${c.files.length ? ` (${c.files.slice(0, 5).join(', ')})` : ''}` });
      }
      return null;
    });
  for (const c of result.culprits) {
    logTime(c.id, 'batch-culprit', `tip ${short(c.tip)}: ${c.how}`);
    console.log(`CULPRIT ${c.id}: not merged; ${c.how}. Fix round: ${CLI} resume ${c.id} --reason fix, then ${CLI} receive ${c.id}.`);
  }
  for (const w of result.waiting) console.log(`NEXT BATCH ${w.id}: ${w.reason} (still in review)`);
  if (!result.landed.length) {
    console.log(`NOT MERGED: ${result.stop ?? 'nothing landed'}. ${BASE} is untouched at ${short(mainHead)}.`);
    recordBaseRed(result, mainHead, gateSet);
    process.exitCode = 1;
    return { rest: [], landed: false };
  }
  // BM-LOCK-SHORT-1: the merge lock from here on only (the fast-forward, the verdict, done, the cleanup); the gates ran
  // without it. A merge holding it now lands nothing of the batch: it may move the base, so the next run packs again.
  // BATCH-RECHECK-1: a lock held for a moment is waited for (lock.mjs LOCK_WAIT_MS), as long as the base has not moved.
  const holderText = (got) => {
    const h = got.holder;
    return h ? `${h.command ?? 'merge'} ${h.task ?? '?'} (pid ${h.pid ?? '?'} on ${h.host ?? '?'})` : `another process (${got.seen ?? 'no holder seen'})`;
  };
  const waitMs = lockWaitMs();
  const lockCtl = takeMergeLock(BATCH_KEY, {
    resume: false,
    wait: {
      waitMs,
      giveUp: () => gitOut(['rev-parse', '--verify', `refs/heads/${BASE}`]) !== mainHead,
      onWait: (got) => console.log(`The merge lock is held by ${holderText(got)}: the green batch is waiting up to ${waitMs / 1000} s for it.`),
    },
    onHeld: (got) => {
      console.log(
        `NOT MERGED: the merge lock is held by ${holderText(got)} at the batch's fast-forward. Nothing of the batch is on ${BASE}; ` +
          `${result.landed.map((c) => c.id).join(', ')} stay in review: run ${CLI} merge --batch again once that merge is done.`,
      );
      process.exitCode = 1;
      return null;
    },
  });
  if (!lockCtl) return { rest: [], landed: false };
  const notMerged = (why) => {
    console.log(`NOT MERGED: ${why}`);
    process.exitCode = 1;
    lockCtl.release();
    return { rest: [], landed: false };
  };
  // Checked again under the lock, as the start checked them without it: another batch cut off after its gate while this
  // one ran (its state is resumed first), and a git operation left open in the main checkout.
  const other = ML.readState(FOLDER, BATCH_KEY);
  if (other)
    return notMerged(
      batchTidyingText(other) ??
      `a batch merge was cut off after its gate while this one ran (${ML.stateFile(FOLDER, BATCH_KEY)}): run ${CLI} merge --batch --resume, ` +
        `then ${CLI} merge --batch again. ${BASE} is untouched.`,
    );
  const busy = ML.gitInProgress(gitPathOf);
  if (busy.length)
    return notMerged(`git has an unfinished ${busy.map((b) => b.kind).join(', ')} in ${GIT_ROOT}: settle it, then run ${CLI} merge --batch again. ${BASE} is untouched.`);
  // The base must still be where the batch was packed (read under the lock, so no other merge moves it from here to the
  // fast-forward). It is never merged into the batch (BM-1 6.1): the staging is done again by the next run instead.
  const at = BM.baseNow(gitRun, `refs/heads/${BASE}`);
  if (at.sha !== mainHead)
    return notMerged(
      `${BASE} moved during the batch (${short(mainHead)} -> ${short(at.sha)}). The batch is not merged into it ` +
        `and it is not merged into the batch: run ${CLI} merge --batch again, which packs on the new ${BASE}.`,
    );
  // The merge state (lib/mergeLock.js, keyed BATCH_KEY) is written BEFORE the fast-forward: a crash anywhere after it
  // leaves a record that `merge --batch --resume` finishes (finishBatch reads where the base is and runs what is left).
  // The per-task facts the done record needs (the size and the files, measured before the merge) go in it too.
  const state = {
    task: BATCH_KEY,
    kind: 'batch',
    base: BASE,
    base_before: mainHead,
    tip: result.tip,
    gate_runs: result.gateRuns,
    // BATCH-QUICK-1: the gate set that ran (the verdict step and a resume read it); absent in an older state: full.
    // BATCH-FAST-1: 'reused' when no gate ran on the tip (its commands are then none), with how long it took and why.
    gate_kind: result.reused ? 'reused' : kind,
    gate_commands: result.reused ? [] : (gateSet?.commands ?? null),
    gate_sec: gateSec,
    gate_why: result.gateWhy ?? gateSet?.why ?? null,
    // The tasks that kept their own green gate: every one ('reused'), or some beside a gate run for the others.
    ...(result.reused || result.reusedPart ? { reused: result.reused ?? result.reusedPart } : {}),
    ...(result.gateStart ? { gate_start: result.gateStart } : {}),
    plan: BATCH_STEPS,
    steps_done: [],
    done_ids: [],
    landed: result.landed.map((c) => ({
      id: c.id, branch: c.branch, tip: c.tip, commit: c.commit, head_start: c.head_start ?? null,
      // WIRE-BATCH-1: the wiring items made in this merge commit; the done step closes them with it.
      ...(c.wired?.length ? { wired: c.wired } : {}),
      diff_lines: TK.diffLinesFromShortstat(gitOut(['diff', '--shortstat', `${c.head_start ?? mainHead}...${c.tip}`]) ?? ''),
      name: c.names.join('\n'), // read with the task's facts: the diff is from the merge base, so a base that moved on since changes no name
    })),
    started: new Date().toISOString(),
    pid: process.pid,
  };
  if (!ML.writeState(FOLDER, state)) {
    console.log(`NOT MERGED: the batch merge state could not be written in ${FOLDER}, so a cut-off merge could not be resumed. ${BASE} is untouched.`);
    process.exitCode = 1;
    return { rest: [], landed: false };
  }
  const rest = finishBatch(state, lockCtl, { regateMin, at }) ?? [];
  return { rest, landed: state.steps_done.includes('ff') };
}

/**
 * BATCH-RECHECK-1: landingStops on the queue and the branches as they are now (the caller holds the merge lock). The
 * reviewers' reports are read and recorded as items first, as batchFacts does, so the queue read after them holds a high
 * finding that arrived while the gate ran. The receive claims are read before the queue too, so a receive that ends in
 * between has its record in the read. `resumed`: see mergeChecks.mjs tipNow (a branch deleted since the gate).
 */
function stoppedNow(landed, { resumed = false } = {}) {
  const reports = new Map();
  const known = read().tasks;
  for (const c of landed) {
    const o = known.find((x) => x.id === c.id);
    if (!o) continue;
    reports.set(c.id, reviewReports(o));
    registerReviewItems(c.id, reports.get(c.id));
    if (!reviewGateStop(o, { tip: c.tip, reports: reports.get(c.id) })) registerRunning(c.id, reports.get(c.id));
    if (o.review_steps) for (const l of typeReviewLines(c.id, reports.get(c.id))) console.log(l);
  }
  const receiving = new Map(landed.map((c) => [c.id, receiveRunningStop(c.id)]));
  const queue = read();
  const { tasks, resolved } = queue;
  // MERGE-GIT-ONCE-1: every branch in one fresh read; one that is not in the answer is asked for alone (tipNow's own rules).
  const tips = BM.tipsNow(gitRun, landed.map((c) => c.branch));
  const git = (args) => {
    const known = args[0] === 'rev-parse' ? tips.get(args[args.length - 1].replace(/^refs\/heads\//, '')) : null;
    return known ? { code: 0, out: known, err: '' } : gitRun(args);
  };
  return landingStops(landed, {
    tasks,
    resolved,
    queue,
    receiving: (id) => receiving.get(id),
    reports: (id) => reports.get(id) ?? [],
    tipOf: (c) => tipNow(c, { resumed, git }),
  });
}

/**
 * BM-AUDIT-1 (P0-4): the culprit search proved the base itself red (lib/batchMerge.js runBatch baseRed): base-health.json
 * says so, as a red base gate would (recordVerdict: the red record and its fix task, or the open one reused), so the next
 * merge does not pay another full run to learn it. Only while the base is still at the head the batch was packed on, and
 * only with the base gate on. Review M1: only a red the base gate would see (lib/batchMerge.js baseRedCovered); a red in a
 * command the base gate never runs is said (BASE UNCHECKED) and not recorded, as finishBatch does for green.
 */
function recordBaseRed(result, mainHead, gateSet = null) {
  if (!result.baseRed || !BASE_SETUP.enabled) return;
  if (gitOut(['rev-parse', '--verify', `refs/heads/${BASE}`]) !== mainHead) return;
  const cover = BM.baseRedCovered(result.baseRed, BASE_SETUP.commands, gateSet?.commands ?? require('./lib/controls.js').commandsOf(CONFIG.gates?.full));
  if (!cover.covered) {
    console.log(
      `BASE UNCHECKED: ${BASE} at ${short(mainHead)} is red under the batch gate (${cover.red.join(' ; ') || 'the full gate'}), ` +
        'which the base gate commands do not cover, so no red is recorded; fix it as a task, or let the base gate decide.',
    );
    return;
  }
  const cur = readHealth().current;
  const wasRed = cur?.status === 'red' ? cur : null;
  const failed = result.baseRed.commands.length ? result.baseRed.commands.join(' ; ') : null;
  const run = { ok: false, failed, exit: 1 };
  const v = recordVerdict({ tip: mainHead, ok: false, run, wasRed, note: `merge --batch: ${result.baseRed.how}` });
  for (const l of redLines({ entry: v.entry, run, fix: v.fix })) console.log(l);
}

/** The key of the batch merge's lock and state: never a task id (a task id cannot start with "--"). */
const BATCH_KEY = '--batch';
/** The steps after a green batch gate, in order (the merge state lists the ones that ran). */
const BATCH_STEPS = ['ff', 'verdict', 'done', 'tidy'];

/**
 * BATCH-LOCK-TIDY-1: the stop for a second batch and a resume while the batch of `state` lives and tidies: the merge lock
 * is back by then, so only its state says so (merge/afterMerge.mjs stillFinishing). null when that batch was cut off.
 */
function batchTidyingText(state) {
  const live = stillFinishing(state);
  return live
    ? `The batch ${state.landed.map((c) => c.id).join(' ')} is on ${BASE}, and its run (pid ${live.pid} on ${live.host}) still tidies its worktrees and branches. ` +
        `Nothing was done. Wait for it to end; if it was cut off, ${CLI} merge --batch --resume finishes it then.`
    : null;
}

/** `ravenseat merge --batch --resume`: finishes a batch that was cut off after its gate (the merge state BATCH_KEY). */
function resumeBatch(lockCtl) {
  const state = ML.readState(FOLDER, BATCH_KEY);
  if (!state) {
    console.log(`No cut-off batch merge to resume (no ${ML.stateFile(FOLDER, BATCH_KEY)}). Nothing was done.`);
    lockCtl.release();
    return;
  }
  const tidying = batchTidyingText(state);
  if (tidying) {
    console.log(tidying);
    process.exitCode = 1;
    lockCtl.release();
    return;
  }
  state.resumed = (state.resumed ?? 0) + 1;
  if (a.includes('--skip')) { const s = BM.skipDone(state, val('--skip')); for (const l of s.lines) console.log(l); if (!s.ok) { process.exitCode = 1; lockCtl.release(); return; } }
  console.log(
    `RESUME batch ${state.landed.map((c) => c.id).join(' ')} (tip ${short(state.tip)}): steps done: ${state.steps_done.join(', ') || 'none'}.`,
  );
  finishBatch(state, lockCtl);
}

/**
 * BATCH-LOCK-TIDY-1: the batch's cleanup. It never writes to the base (merge/afterMerge.mjs MERGE-LOCK-SHORT-1), so the
 * lock goes back first, as in a single merge. The state stays until it ends: it holds a second batch and a resume out, and
 * a crash here leaves it for --resume. A state that cannot be written keeps the lock, and the cleanup runs all the same.
 * `tidy` and `say` are for tests.
 */
export function tidyBatch({ state, lockCtl, save, tidy = tidyAfterMerge, say = (l) => console.log(l) }) {
  const released = releaseBeforeFill({ lockCtl, mstate: state, saveState: save });
  for (const c of state.landed) {
    // The time counts per task: a batch may tidy for longer than stillFinishing gives one merge.
    if (released) state.lock_released.at = new Date().toISOString();
    save();
    try {
      tidy(c.branch, { resume: true, start: c.head_start });
    } catch (e) {
      say(`Tidy ${c.id}: the cleanup failed, the merge stands: ${e?.message ?? e}`);
    }
  }
}

/**
 * BATCH-FAST-1: one gate layer row per reused gate, as the single merge logs it (mergeSteps.mjs logReuse). Once per batch:
 * the mark is saved before the rows are written, so a resume of the verdict step adds no second row. `log` is for tests.
 */
export function logReusedOnce(state, { save, log = logEvent }) {
  if (!state.reused?.length || state.reuse_logged) return;
  state.reuse_logged = true;
  save();
  log(state.reused.map((r) => require('./lib/timeLogRows.js').gateLayerRow({ layer: r.layer, source: 'merge', track: r.id, sha: r.tip })));
}

/**
 * MERGE-GIT-ONCE-1: what the base read right before the fast-forward (lib/batchMerge.js baseNow) says: null (still where
 * the batch was packed), { moved: sha }, or { unread: the text } when git gave no answer. Not known is not moved: the
 * green batch's state stays then, as after a failed fast-forward.
 */
export function lastBaseStop(last, packedOn) {
  if (!last.sha) return { unread: `NOT MERGED: git could not read ${BASE} right before the fast-forward. ${BASE} is untouched. ${CLI} merge --batch --resume lands the green batch.` };
  return last.sha === packedOn ? null : { moved: last.sha };
}

/**
 * The steps after a green batch gate, each recorded in the merge state as it ends so a cut-off run resumes where it
 * stopped: ff (the fast-forward, only from the base the batch was packed on), verdict (the base gate's record), done (per
 * task: `set <id> done` as the solo merge's done step runs it, then the done record afterMerge writes), tidy.
 * BATCH-RECHECK-1: right before the fast-forward, also on a resume, each task is asked once more whether it may land. One
 * that may not stops the whole batch (its gate proved the set, not a part); with at least `regateMin` tasks left their
 * ids are returned, for the caller to gate again.
 * MERGE-GIT-ONCE-1: `at` is the base as landBatch read it under this same lock (a resume reads it here). The base is read
 * once more right before the fast-forward, after the checks, so one that moved during them stops the batch the same way.
 */
function finishBatch(state, lockCtl, { regateMin = null, at = null } = {}) {
  const save = () => ML.writeState(FOLDER, state);
  const mark = (step) => {
    if (!state.steps_done.includes(step)) state.steps_done.push(step);
    state.current = null;
    save();
  };
  lockCtl.onSignal = (sig) => {
    state.interrupted = { step: state.current ?? null, by: sig, at: new Date().toISOString() };
    save();
    console.error(`\nINTERRUPTED (${sig}) in the batch merge. Continue with ${CLI} merge --batch --resume.`);
  };
  const ids = state.landed.map((c) => c.id);
  if (!state.steps_done.includes('ff')) {
    state.current = 'ff';
    save();
    const baseRef = `refs/heads/${BASE}`;
    const { sha: head, onBase } = at ?? BM.baseNow(gitRun, baseRef);
    // The base moved away from where the batch was packed and the batch is not in it: nothing landed.
    const moved = (sha) => {
      ML.clearState(FOLDER, BATCH_KEY);
      console.log(
        `NOT MERGED: ${BASE} is at ${short(sha)}, not at ${short(state.base_before)} where the batch was packed. ` +
          `${ids.join(', ')} stay in review: run ${CLI} merge --batch again, which packs on the new ${BASE}.`,
      );
      process.exitCode = 1;
    };
    // The batch tip is built on base_before, so a base still there cannot hold it: only a moved base is asked.
    if (head === state.base_before || (head !== state.tip && !(head && containsCommit(state.tip, baseRef)))) {
      if (head !== state.base_before) return moved(head);
      // BATCH-USERWORK-1: the solo merge's check on the batch tip, before the fast-forward moves anything. A stop keeps
      // the state: the batch is green and the base has not moved, so --resume lands it once the checkout is settled.
      const own = batchUserWork({ onBase, tip: state.tip }, `the batch (${ids.join(', ')})`);
      if (own) {
        console.log(`${own}\nThe green batch is kept: ${CLI} merge --batch --resume lands it once that is settled (no gate runs again).`);
        process.exitCode = 1;
        return;
      }
      const stopped = stoppedNow(state.landed, { resumed: Boolean(state.resumed) });
      if (stopped.length) {
        const rest = ids.filter((id) => !stopped.some((s) => s.id === id));
        const again = regateMin != null && rest.length >= regateMin;
        lockCtl.onSignal = null; // or Ctrl-C in the next gate would write this batch's state again
        ML.clearState(FOLDER, BATCH_KEY);
        for (const l of landingStopLines({ stopped, rest, again, base: BASE })) console.log(l);
        for (const s of stopped) logTime(s.id, 'batch-stopped', `tip ${short(state.landed.find((c) => c.id === s.id)?.tip)}: ${s.reason}`);
        lockCtl.release();
        if (again) return rest;
        process.exitCode = 1;
        return [];
      }
      const last = BM.baseNow(gitRun, baseRef);
      const stop = lastBaseStop(last, state.base_before);
      if (stop?.unread) {
        console.log(stop.unread);
        process.exitCode = 1;
        return;
      }
      if (stop) return moved(stop.moved);
      // AUD-B6-3 (audit bolk 6, 2.8): the solo merge's fast-forward (mergeChecks.mjs fastForward: a time limit and a
      // retry on a lock or a busy index) when the base is checked out; else an update-ref from the packed base.
      const ff = BM.landBatchTip(
        { onBase: last.onBase, tip: state.tip, baseRef, baseBefore: state.base_before },
        { fastForward, updateRef: (ref, sha, old) => gitRun(['update-ref', ref, sha, old]) },
      );
      if (!ff.ok) {
        // The state is kept: the batch is green and the base has not moved, so once the main tree is settled (most
        // often local changes in the way) --resume lands it without hours of gating again (audit 11.12).
        console.log(
          `NOT MERGED: the fast-forward of ${BASE} to ${short(state.tip)} failed: ${ff.why}. ` +
            `${BASE} is untouched. Settle that, then ${CLI} merge --batch --resume lands the green batch.`,
        );
        process.exitCode = 1;
        return;
      }
    }
    mark('ff');
  }
  if (!state.steps_done.includes('verdict')) {
    state.current = 'verdict';
    save();
    // BM-AUDIT-1 (P0-4): BASE GREEN only when the batch gate ran every base gate command. Otherwise nothing is recorded
    // for the tip, so its verdict is unknown and the next merge checks the base first (guardBeforeMerge).
    // BATCH-FAST-1: and a quick gate only when the commit it started from is recorded green (lib/batchMerge.js batchBaseVerdict).
    const base = BASE_SETUP.enabled
      ? BM.batchBaseVerdict({ state, setup: BASE_SETUP, health: readHealth(), fullCommands: require('./lib/controls.js').commandsOf(CONFIG.gates?.full) })
      : null;
    logReusedOnce(state, { save });
    if (base?.status === 'unverified') {
      // As the single merge's tip reuse (mergeSteps.mjs, AUD-B6-4): the tip was not tested in full, so never green.
      const run = { ok: false, failed: null, exit: null, timedOut: false, unverified: true, notCompleted: true, durationSec: null, tail: [] };
      // A red recorded while the batch gated stays red: this proves nothing about it.
      const cur = readHealth().current;
      const v = recordVerdict({ tip: state.tip, ok: false, run, causeId: ids[0], wasRed: cur?.status === 'red' ? cur : null, unverified: true, note: `unverified: merge --batch: ${base.why}` });
      console.log(
        v.entry.status === 'red'
          ? `BASE RED: ${BASE} at ${short(state.tip)} stays red as recorded before: ${base.why}.`
          : `BASE UNVERIFIED: ${BASE} at ${short(state.tip)}: ${base.why}. ` +
              'Not red: no fix task, merges go on. The full gate before a push or CI decides.',
      );
    } else if (base?.status === 'green')
      recordVerdict({ tip: state.tip, ok: true, causeId: ids[0], skipped: `the batch's ${state.gate_kind ?? 'full'} gate ran on this commit (${ids.join(', ')})` });
    else if (base)
      console.log(
        `BASE UNCHECKED: ${BASE} at ${short(state.tip)}: the batch gate did not run the base gate command(s) ` +
          `${base.missing.join(' ; ')}, so no green is recorded; the next merge checks the base first.`,
      );
    mark('verdict');
  }
  if (!state.steps_done.includes('done')) {
    state.current = 'done';
    save();
    for (const c of state.landed) {
      if (state.done_ids.includes(c.id)) continue;
      const err = doneBatchTask(c, state);
      if (err) {
        for (const l of BM.doneStopLines({ id: c.id, err, base: BASE, tip: state.tip, cli: CLI })) console.log(l);
        process.exitCode = 1;
        return;
      }
      state.done_ids.push(c.id);
      save();
      console.log(`MERGED ${c.id}: ${short(c.commit)} ${BM.subjectFor(c.branch, BASE)}`);
    }
    mark('done');
  }
  if (!state.steps_done.includes('tidy')) {
    state.current = 'tidy';
    tidyBatch({ state, lockCtl, save });
    mark('tidy');
  }
  lockCtl.onSignal = null;
  ML.clearState(FOLDER, BATCH_KEY);
  // PPM-2: the batch is recorded and the merge lock is back (released before tidy, else here), and push mode per-merge pushes the base in the
  // background, or here to its end on a host that ends a run with its command (modes owner and threshold: nothing); a push
  // failure never fails the batch.
  lockCtl.release?.();
  const push = triggerAutoPush({ cfg: CONFIG, folder: FOLDER, root: GIT_ROOT });
  if (push.line) console.log(push.line);
  qaAfterMergeStep(); // QA-OFFER-1: qa.auto once for the whole batch, after the lock is back
  console.log(
    `BATCH DONE: ${ids.length} task(s) on ${BASE} at ${short(state.tip)} with ${BM.gateUsedText(state)}. Next: ${CLI} fill.`,
  );
}

/**
 * One landed task set done, as the solo merge does it: the done step's own command (`set <id> done --remark ...
 * --findings ...`, which measures the cost, logs the done time and runs set done's own rules), then the record
 * afterMerge writes (verification, t_merge, merge_commit, diff_lines, changed_files, t_review, the block closed) and
 * merge_batch. A task already done is not set again. Returns an error text, or null.
 */
function doneBatchTask(c, state) {
  const o = read().tasks.find((x) => x.id === c.id);
  if (!o) return 'the task is no longer in the queue';
  // WIRE-BATCH-1: the wiring items made in the task's merge commit are closed with it (now on the base) before set done,
  // which waits for open items. A resume closes what is still open; an item closed meanwhile stays as it is.
  if (c.wired?.length && o.status !== 'done') {
    const WI = require('./lib/wiringItems.js');
    const at = new Date().toISOString();
    const closed = edit((queue) => {
      const ox = queue.tasks.find((x) => x.id === c.id);
      if (!ox) return [];
      return c.wired.filter((w) => (ox.wiring ?? []).some((y) => y.id === w && y.status === 'open') && !WI.closeItem(ox, w, { commit: c.commit, now: at, by: 'merge --batch' }).error);
    });
    if (Array.isArray(closed) && closed.length) console.log(`WIRING ${c.id}: closed ${closed.join(', ')} with ${short(c.commit)} (made in its merge commit on the batch).`);
  }
  if (o.status !== 'done') {
    const remark = `merged with ravenseat merge --batch (${state.landed.length} task(s), ${state.gate_kind === 'reused' ? 'their own green gates reused' : `one gate on ${short(state.tip)}`})`;
    const setRun = spawnSync(
      process.execPath,
      [path.join(HERE, 'queue.mjs'), 'set', c.id, 'done', '--remark', remark, ...reviewerFindingsLines(o).flatMap((l) => ['--findings', l])],
      { encoding: 'utf8', env: process.env, windowsHide: true, timeout: BATCH_TIMEOUT_MS.done },
    );
    const out = `${setRun.stdout ?? ''}${setRun.stderr ?? ''}`.trim();
    if (out) console.log(out);
    if (setRun.status !== 0) return `set ${c.id} done exited ${setRun.status ?? setRun.error?.message ?? '?'}`;
  }
  const CONTROLS = require('./lib/controls.js');
  const verified = CONTROLS.verification({
    quickGates: CONTROLS.commandsOf(CONFIG.gates?.quick).length > 0,
    doneCommand: !!o.done_when,
    reviewed: require('./lib/queueHelpers.js').agentReviewed(o, reviewerFindingsLines(o), { tip: c.tip, reports: () => reviewReports(o) }),
  });
  // BM-AUDIT-2 (P1-6): the first reviewer start is read from the time log BEFORE the queue edit, so the queue lock is
  // never held while the log (several MB, and its monthly archives) is read. writeDoneRecord keeps an existing t_review.
  const from = o.t_receive ?? null;
  const reviewStart = o.t_review ? null : TK.firstReviewStart(readTimeLog({ from }), c.id, { types: L.REVIEWER_TYPES, from });
  edit((queue) => {
    const ox = queue.tasks.find((x) => x.id === c.id);
    if (!ox) return null;
    BM.writeDoneRecord(ox, { verified, commit: c.commit, resume: Boolean(state.resumed), diffLines: c.diff_lines ?? null, name: c.name ?? null, reviewStart, batch: { tip: state.tip, base: state.base_before, tasks: state.landed.map((x) => x.id) } });
    return null;
  });
  return null;
}
