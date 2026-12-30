// =============================================================
// cli/merge/mergeChecks.mjs: the first step of `ravenseat merge`: everything before the merge itself. The usage,
// the git surface stop, the merge lock, the in-progress refusal, the task's status and the resume cases, then (not on a
// resume) the stops on receive's findings: PARTIAL, a secret, files that must stay out of git, red quick gates (with
// ravenseat's own evidence on the tip: mergeGateKnown, mergeGateRun), focus markers, the catalog's stop rules, a fix
// without a red test and the review gate; then the base gate and the done command once more.
// MERGE-ONCE-1: when the merge runs its quick gates on the merged tree in a staging copy (stagedGateOn), mergeGateRun
// on the tip is dropped; a red receive run on the same tip still stops here first (mergeGateKnown, no run).
//
// Why a module: the merge flow in steps (SPLIT-1, see cli/merge.mjs, which runs checks, steps and the after-merge part
// in that order). Moved as it was: same output, exit codes and files. mergeChecks is cmdMerge up to the plan, cut at
// that seam; it returns null where cmdMerge returned, else what the steps read.
//
// BATCH-RECHECK-1: merge --batch's look at each task right before it lands is here too (landingStops, fixRoundStop).
//
// Used by: cli/merge.mjs (cmdMerge, merge --batch).
// Tested in: __tests__/queueBaseGate.test.ts, __tests__/queueMergeResume.test.ts, __tests__/queueGateEvidence.test.ts,
//   __tests__/redteam/focusStop-cli.test.ts, __tests__/redteam/fixTest-cli.test.ts, __tests__/redteam/secretAtReceive-cli.test.ts,
//   __tests__/reviewItemsFlow.test.ts, __tests__/catalogChecksFlow.test.ts, __tests__/redteam/rt13-outside-files.test.ts,
//   __tests__/receiveGateDeferred.test.ts, lib/__tests__/batchRecheck.test.ts, __tests__/batchUserWork.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { a, BASE, branchFor, branchInfo, CLI, CONFIG, die, edit, FOLDER, git, GIT_ROOT, L, positional, read, require, TRACK_BASE } from '../context.mjs';
import { gitLarge, logTime, scratchpadFor } from '../tracks.mjs';
import { BASE_SETUP, fileAwayStop, gateRowsNow, guardBeforeMerge, HEALTH_FILE } from '../baseHealth.mjs';
import { registerQuietly, registerReviewerDanger, registerReviewItems, registerRunning, reviewReports, unnamedFixes } from '../reviewItem.mjs';
import { doneCommandRed, GE_MODE, receiveGates, runDoneCommand, stopOnDrift, stopOnOwnerRows, trackEvidenceQuery, trackGates } from './evidence.mjs';
import { catalogRulesFor, secretWhere, UNREADABLE_STALE_MS, waitGaveUp } from './receiveChecks.mjs';
import { reportDoneLine } from './receiveRecord.mjs';
import { containsCommit, gitPathOf, ML, takeMergeLock } from './lock.mjs';
import { stillFinishing, tidyAfterMerge } from './afterMerge.mjs';
import { dryPlanLines, unknownFlagLine, unknownFlags } from './mergeFlags.mjs';

const GB = require('./lib/gitSurfaceBaseline.js');
// The time-out rule (JAM-1): a run stopped only by its time budget is unverified, never a red stop (lib/baseHealth.js).
const BH = require('./lib/baseHealth.js');
// The reviewers' findings as items that stop done, and the merge gate on the chosen reviewers (lib/reviewItems.js).
const RI = require('./lib/reviewItems.js');
const RH = require('./lib/logic/reviewHold.js');
const { deliveryOf } = require('./lib/taskFields.js');
const PRF = require('./lib/pullRequest.js');

/** Why the task can not go out as a pull request (lib/pullRequest.js), from the config, its fields and its branch, or null. */
function deliverStop(o, tip) {
  const config = PRF.configStop(CONFIG, CLI);
  if (config) return `STOP: ${config} Nothing was sent.`;
  const names = tip ? git(['diff', '--name-only', `${TRACK_BASE}...${tip}`, '--']) : '';
  if (names === null) return `STOP: ${o.id}: git could not compare its branch with ${PRF.baseName(CONFIG)}. Nothing was sent; run ${CLI} merge ${o.id} again.`;
  const migrations = (o.migr_block != null && o.migr_block !== '') || L.migrFiles(names.split(/\r?\n/).filter(Boolean), CONFIG.migrations).length > 0;
  return PRF.taskStop(o, { openWire: require('./lib/wiringItems.js').openItems(o), migrations, cli: CLI });
}

/** Set by cmdMerge when mergeGateKnown found no evidence for the tip: the gates run after the base gate check. */
let gateRunPending = false;
/** Set by cmdMerge when mergeGateKnown found a green run for the tip (MERGE-ONCE-1: the merged-tree run's scope). */
let tipGreen = false;
/** Set by cmdMerge when receive's deferral on this tip stands (DEFER-MERGE-1, mergeDeferred): no quick gate runs. */
let deferred = null;
/** Set when --force-red-gate took the merge past a red quick gate: a pull request says so. */
let gateForced = false;

/**
 * GATE-PATHS-WIRE-1 (review 18.12 H3): the newest trusted quick/full entry on `tip` for the track's quick gates, asked
 * with receive's own query (evidence.mjs trackEvidenceQuery: the pick's { cmd, paths } rows and the track's changed
 * files), so a row a --quick run skipped for its paths is reused at merge when the track touched none of them, and runs
 * again when it did or the changed files are not known. Before, merge asked with the plain command names, so such a
 * receive green was never found and the gate ran a second time. `io` is trackChanged's (unit tests). null: none, or a
 * green one this merge must not reuse (reusableAtMerge).
 */
export function mergeGateEntry(pick, tip, { entries, setupHash, io = {} }) {
  const GE = require('./lib/gateEvidence.js');
  return reusableAtMerge(GE.latest(entries ?? [], { sha: tip, kinds: ['quick', 'full'], ...trackEvidenceQuery(pick, tip, { io }), setupHash, legacy: false }));
}

/** The done command's newest entry on `tip` that merge may reuse (reusableAtMerge), or null. */
export function mergeDoneEntry(entries, { tip, command, task }) {
  return reusableAtMerge(require('./lib/gateEvidence.js').latestDone(entries, { sha: tip, command, task }));
}

/**
 * EVIDENCE-SIMPLIFY-2 (S-b): the newest entry, or null for a green one this merge must not use (lib/gateEvidence.js
 * mergeMayUse), so the check runs again. A red one is returned as it is: it stops the merge as before.
 */
function reusableAtMerge(entry) {
  return entry?.ok === true && !require('./lib/gateEvidence.js').mergeMayUse(entry) ? null : entry;
}

/**
 * merge in mode own or external, before the merge: the quick gates on the track tip come from ravenseat's own evidence
 * (lib/gateEvidence.js), never from the task's gate_check in queue.json (a file a track can write). A green entry for
 * this tip and setup (the one receive recorded) is used as it is, so nothing runs twice; a red one stops. Returns
 * { stop: null | 'same-tip', run: boolean }: run = there is no evidence, so mergeGateRun runs the gates. No quick gates:
 * nothing to check.
 */
function mergeGateKnown(o, tip) {
  const GE = require('./lib/gateEvidence.js');
  // GL-6: the same list receive ran for this track (gates.byClass by class and protected paths; else gates.quick).
  const pick = trackGates(o, { tip });
  if (!pick.commands.length) return { stop: null, run: false };
  const known = mergeGateEntry(pick, tip, { entries: GE.readStore(GE.storeFile(FOLDER)).entries, setupHash: GE.setupHash(CONFIG.gates) });
  if (!known) return { stop: null, run: true };
  // JAM-1: red only because the time budget stopped it (no red command before it): no evidence either way, so merge runs
  // the gates once itself (mergeGateRun), and that run decides. Not a stop, and no owner's word needed.
  if (known.ok !== true && BH.timeoutOnly({ entry: known }).only) {
    // GATE-STATE-1: a deferral receive made after this time-out is the newer decision; its UNVERIFIED line says so below.
    if (mergeDeferred(o, tip)) return { stop: null, run: true };
    console.log(
      `The quick gates at ${String(tip).slice(0, 12)} were stopped by the time budget (${known.kind}, ravenseat's own run ` +
        `at ${known.time}) with no other red command: that is no evidence either way, so merge runs them once now.`,
    );
    return { stop: null, run: true };
  }
  if (known.ok !== true) return mergeDeferred(o, tip)?.supersedes === known.id ? { stop: null, run: true } : { stop: 'same-tip', run: false };
  const covered = GE.coverageLine(known);
  console.log(`Gates green at ${String(tip).slice(0, 12)} (${known.kind}, ravenseat's own run at ${known.time}${covered ? `, ${covered}` : ''}); not run again.`);
  return { stop: null, run: false };
}

/**
 * DEFER-MERGE-1 (owner 13.12): receive deferred the quick gate on this tip (wide, or its plan over the class's time
 * budget: receiveChecks.mjs wideGateDeferred, record.state 'deferred', 'deferred to the batch/pre-push gate'). Merge
 * honours that instead of running the same 15-40 min gate inside its lock. Only for exactly this tip, under the same
 * gate setup (the record's setup hash and command list), with no open gate-red block. The deferral is no evidence of
 * green: the merge goes on UNVERIFIED and base-health is left unverified on the merge commit (mergeSteps), so the next
 * base check or the pre-push gate runs it. Returns the record, or null (the gate runs as before).
 * Security review M1: the deferral is read only from ravenseat's evidence store (receiveChecks.mjs recordDeferral, writer
 * orchestrator), never from gate_check in queue.json, which a track can write.
 * GATE-STATE-1 (LOG-9): the newest gate decision wins. A trusted run on the tip after the deferral (a time-out that
 * mergeGateKnown reads as "run again") supersedes it, so merge runs the gate; a deferral after the run still stands.
 * The rule is lib/batchMerge.js standingDeferral, which batch merge reads as well. EVIDENCE-SIMPLIFY-2: a sealed deferral
 * is left out here (mergeMayUse), since it would let this merge skip its gate; every run entry stays in, so a newer run
 * still supersedes. `entries` and `query` can be handed in (unit tests).
 */
export function mergeDeferred(o, tip, { entries = null, query = null } = {}) {
  const GE = require('./lib/gateEvidence.js');
  const all = entries ?? GE.readStore(GE.storeFile(FOLDER)).entries;
  const q = query ?? { ...trackEvidenceQuery(trackGates(o, { tip }), tip), setupHash: GE.setupHash(CONFIG.gates) };
  return require('./lib/batchMerge.js').standingDeferral(o, tip, all.filter((e) => e?.kind !== 'deferred' || GE.mergeMayUse(e)), q);
}

/**
 * MERGE-ONCE-1 (owner 13.12: tests once at merge, once before push): does this merge run its quick gates once, on the
 * merged tree in a staging copy, before the base moves (mergeSteps stagedMerge)? Then the separate run on the track tip
 * (mergeGateRun) is dropped. Not on a resume (the merge is in), under gateEvidence.mode off or --force-red-gate (the record
 * in queue.json decides there, as before), for a task with a migration block (its gates run after the migration push),
 * or with no quick gates. An injected test runner (QUEUE_MERGE_RUNNING) takes part only when it exports `staged = true`,
 * so the runners of the older tests keep the flow they were written for.
 * JAM-1 stays on the flow it was built for (timeOutFlow): when the track's newest run or the base stopped only at the
 * time budget, the merge reruns the gates on the track tip and the base gate after the merge judges the base (M1).
 */
export async function stagedGateOn(o, { resume = false, tip = null, branch = null } = {}) {
  if (resume || GE_MODE === 'off' || a.includes('--force-red-gate')) return false;
  if (o?.migr_block != null && o.migr_block !== '') return false;
  if (!trackGates(o, { tip }).commands.length) return false;
  const jam = timeOutFlow(o, branch);
  if (jam) {
    console.log(`The quick gates run on the track tip, then after the merge, as before MERGE-ONCE-1: ${jam}.`);
    return false;
  }
  if (!process.env.QUEUE_MERGE_RUNNING) return true;
  const { pathToFileURL } = await import('node:url');
  const mod = await import(pathToFileURL(path.resolve(process.env.QUEUE_MERGE_RUNNING)).href);
  return mod.staged === true;
}

/**
 * MERGE-ONCE-1 r1: why this merge keeps the JAM-1 flow (the tip run in the track's worktree, the base gate after the
 * merge), or null. The JAM-1 rules compare a run with the one before it in the same place: the track's previous run
 * (M1: a stop on the previous tip and again on the new one is red) and the base's previous run (a base left unverified
 * is red when it stops again on the same command, with a base fix task). A merged-tree run in a staging copy is neither
 * place, so it could not say whether the track or the base stopped twice. Two cases: the track's newest gate evidence
 * (any tip) stopped only at the time budget, or the base is unverified now (lib/baseHealth.js).
 */
function timeOutFlow(o, branch) {
  const GE = require('./lib/gateEvidence.js');
  let newest = null;
  for (const e of GE.readStore(GE.storeFile(FOLDER)).entries ?? []) {
    if (!e || !['quick', 'full'].includes(e.kind)) continue;
    if (e.track !== o.id && !(branch && e.branch === branch)) continue;
    if (!newest || Date.parse(e.time) >= Date.parse(newest.time)) newest = e;
  }
  if (newest && newest.ok !== true && BH.timeoutOnly({ entry: newest }).only)
    return `the track's newest run (${String(newest.sha ?? '').slice(0, 12)}) stopped at the time budget`;
  const base = BH.readState(HEALTH_FILE).current;
  // Review 13.12 P2: only a base left unverified by a time-budget stop (timed_out). One unverified for another reason (a
  // gate deferred at receive, a wait that ran out: not_completed) stopped at no command, so there is nothing to compare.
  if (base?.status === 'unverified' && base.timed_out === true)
    return `${BASE} is unverified at ${String(base.tip ?? '').slice(0, 12)} (time budget)`;
  return null;
}

/**
 * An owner-only stop (its text names the override flag): in away mode it is filed as the morning decide item first
 * (JAM-7B, cli/baseHealth.mjs fileAwayStop prints FILED <id>), then the merge stops as always.
 */
function ownerStop(id, message) {
  fileAwayStop({ id, text: message });
  die(message);
}

/** The stop for a red quick gate before the merge (nothing was done). */
function dieGateRed(id, stop, tip) {
  ownerStop(
    id,
    `STOP: ${id} is not merged. ${stop === 'same-tip'
      ? `The quick gates were red on this exact commit (${String(tip).slice(0, 12)}). Fix it in a fix round: ${CLI} resume ${id}.`
      : `The quick gates were red at the last receive, and the commits since then have not been checked. Run ${CLI} receive ${id}.`} ` +
      `On the owner's word only: ${CLI} merge ${id} --force-red-gate (logged as "gate-red-overridden"). Nothing was done.`,
  );
}

/**
 * M1 (JAM-1): "unverified" is no lasting way past the gate. A stop at the budget is red when one of the same commands
 * already stopped at the budget (lib/baseHealth.js repeatedTimeout) on the track's previous tip (its newest gate evidence
 * entry on another sha: a stop on the same tip, receive's, is the one merge reruns once). The base side (one slow
 * command carrying track after track past the gate) is closed where the base verdict is recorded (cli/baseHealth.mjs
 * recordVerdict: unverified twice in a row on the same command is red). Returns { command, where } or null.
 */
function repeatedTimeoutOf({ o, branch, entry, entries, commands }) {
  const prev = BH.previousEntry(entries, entry, (e) => e.sha !== entry.sha && (e.track === o.id || (!!branch && e.branch === branch)));
  const onTrack = BH.repeatedTimeout({ commands, previous: prev });
  return onTrack ? { command: onTrack, where: `the previous tip ${String(prev.sha).slice(0, 12)} stopped on it too` } : null;
}

/**
 * The quick gates run by merge itself on the track tip when there was no evidence for it (mergeGateKnown): in the
 * track's worktree (receiveGates, step merge), the record stored as the task's gate_check. Returns { stop: null } (green),
 * { stop: 'same-tip' } (red), { stop: null, unverified: { budgetSec } } (JAM-1: red only because the time budget stopped
 * it, with no failed test: lib/baseHealth.js timeoutOnly on this run's own evidence entry), or dies for the owner
 * when the run was tampered, or stopped at the budget after it changed tracked files (NOT CLEAN: exit 3). Never twice
 * in a row (M1, repeatedTimeoutOf): a second stop on the same command is red.
 */
function mergeGateRun(o, { branch, scratch }) {
  // mergeGateKnown has decided that no recorded run can be reused; receiveGates would take a sealed green one again.
  console.log('Merge found no green run it can reuse on this tip (one recorded while another gate run was open does not count), so it runs the quick gates now.');
  const r = receiveGates(o, { branch, scratch, step: 'merge', reuse: false });
  if (r.tampered)
    die(GB.tamperedMessage({ what: 'the check run at merge', reason: r.tampered, ravenseat: CLI, again: `${CLI} merge ${o.id}` }));
  if (r.status === 'off') return { stop: null };
  // GQ-PRIO (owner 10.12, GATE-INFRA-1): a run that never ran a gate command because its wait for a gate queue slot or
  // the evidence lock ran out (NOT COMPLETED, exit 3) is NOT RUN: nothing is recorded, no fix round, the merge stops
  // with exit 3 and is simply run again. 16 fix rounds were gate infrastructure, not code.
  const gaveUp = r.status === 'red' ? waitGaveUp(r) : null;
  if (gaveUp)
    die(
      `GATE NOT RUN: ${o.id} is not merged. Its quick gates gave no verdict: ${gaveUp}. That is neither green nor red, so ` +
        `no fix round and no gate record; nothing was done. Run ${CLI} merge ${o.id} again when the gate slot is free.`,
      3,
    );
  let unverified = null;
  if (r.status === 'red' && r.record?.evidence_id) {
    // This run's own entry (receiveGates found it by time and sha), never one a track wrote: the store is trusted only so.
    const GE = require('./lib/gateEvidence.js');
    const entries = GE.readStore(GE.storeFile(FOLDER)).entries;
    const entry = entries.find((e) => e.id === r.record.evidence_id) ?? null;
    const t = entry ? BH.timeoutOnly({ entry, log: r.log ?? '' }) : null;
    const unclean = require('./lib/batchMerge.js').notCleanWhy(r.log, entry);
    const again = t?.only ? repeatedTimeoutOf({ o, branch, entry, entries, commands: t.commands }) : null;
    if (again) console.log(`The quick gates stopped at the time budget on \`${again.command}\` again (${again.where}): red, not unverified.`);
    else if (t?.only && unclean)
      die(
        `GATE NOT CLEAN: ${o.id} is not merged. Its quick gates on the track tip stopped at the time budget, and the run is no ` +
          `proof: ${unclean} Nothing was merged. The changes are in the worktree of ${branch}: let the ` +
          `gate command only check, or commit what it writes, then ${CLI} receive ${o.id}.`,
        3,
      );
    else if (t?.only) unverified = { budgetSec: t.budgetSec ?? BH.baseGateSetup(CONFIG).timeoutSec };
    else if (t?.reason && entry?.timed_out) console.log(`The quick gates timed out, but are red anyway: ${t.reason}.`);
  }
  // A fresh run's record goes into the queue (red: what resume and the fix brief read); a reused green one is there already.
  if (r.record.ran)
    edit((queue) => {
      const t = queue.tasks.find((x) => x.id === o.id);
      if (t) t.gate_check = mergeGateRecord(r.record, { timedOut: !!unverified });
    });
  if (unverified) return { stop: null, unverified };
  // This merge's own run: merge-track.mjs (a child) and the base gate step may use it, also when it was sealed.
  if (r.status !== 'red' && r.record.evidence_id) process.env[require('./lib/gateEvidence.js').OWN_RUNS_ENV] = r.record.evidence_id;
  return { stop: r.status === 'red' ? 'same-tip' : null };
}

/**
 * The gate_check of merge's own run, marked `step: 'merge'` as mergeSteps marks its red merged-tree run, so fixRoundStop
 * never takes it for a receive (BATCH-RECHECK-1). Pure.
 */
export function mergeGateRecord(record, { timedOut = false } = {}) {
  return { ...record, ...(timedOut ? { timed_out: true } : {}), step: 'merge' };
}

/**
 * MERGE-RECEIVE-RUNNING-1 (FR-165): why `id` may not merge yet, or null. A receive prints its gate result long before it
 * ends and can still add a reviewer, so a task set to review by hand in between was merged without that review. Receive
 * holds a claim (receiveChecks.mjs claimReceive) from its first write until its process ends; a claim whose process is
 * gone holds nothing, so a merge never waits on a receive that ended or died. A half written one holds only while it is
 * younger than UNREADABLE_STALE_MS, one the disk refuses to read holds at any age (readClaims). Also read by
 * merge --batch (cli/merge.mjs batchFacts).
 * `folder` and `alive` can be handed in (unit tests).
 */
export function receiveRunningStop(id, { folder = FOLDER, alive = null } = {}) {
  const live = alive ?? ((h) => require('./lib/pidIdentity.js').holderAlive({ pid: h.pid, started: h.started ?? null }));
  const { held, starting, refused } = readClaims(id, folder, live);
  if (!held && refused)
    return (
      `whether a receive of it still runs is not known: ${refused.file} could not be read (${refused.code}). Run the merge ` +
      'again in half a minute; if it stays so' +
      (refused.folder
        ? ', give your user access to that folder; do not delete it, it holds the claim of every receive that runs'
        : ' and no receive of it runs, delete that file')
    );
  if (!held)
    return starting
      ? 'a receive of it may just have started (its claim cannot be read yet); run the merge again in half a minute'
      : null;
  return (
    `its receive is still running (pid ${held.pid}, since ${held.at ?? '?'}) and can still add a reviewer; ` +
    `wait until that receive has ended, then merge`
  );
}

/**
 * The claims of a receive of `id`, each read once (RECEIVE-CLAIM-ONE-READ-1: with a second read, a claim whose write
 * ended in between was skipped by the first and passed by the second, so it held nothing). `held`: the one whose process
 * lives, or null. `starting`: one is no whole JSON and is younger than UNREADABLE_STALE_MS (receiveChecks.mjs claimFile's
 * own rule): half written. An older one was left by a receive that died. `refused`: { file, code } of a claim (or the
 * folder, then with `folder: true`) the disk would not read (EBUSY, EPERM, EMFILE): its age says nothing, a receive that has run for minutes can
 * hold it. None of them when the folder or the file is gone.
 */
function readClaims(id, dataFolder, live) {
  const dir = path.join(dataFolder, 'receive-claims');
  const end = `--${String(id).replace(/[^\w.-]+/g, '_')}.json`;
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(end));
  } catch (e) {
    // No claims folder: no receive has started.
    return { held: null, starting: false, refused: e?.code === 'ENOENT' ? null : { file: dir, folder: true, code: e?.code ?? 'unknown' } };
  }
  let starting = false;
  let refused = null;
  for (const n of names) {
    const file = path.join(dir, n);
    let text = null;
    let claim = null;
    try {
      text = fs.readFileSync(file, 'utf8');
      claim = require('./lib/stateFile.js').parseJson(text);
    } catch (e) {
      if (text === null) {
        if (e?.code !== 'ENOENT') refused = { file, code: e?.code ?? 'unknown' };
        continue; // ENOENT: removed meanwhile, so that receive has ended
      }
      try {
        if (Date.now() - fs.statSync(file).mtimeMs <= UNREADABLE_STALE_MS) starting = true;
      } catch {
        // error-ignored: removed meanwhile, so that receive has ended
      }
      continue;
    }
    if (String(claim?.id) === String(id) && Number.isInteger(claim.pid) && live(claim)) return { held: claim, starting, refused };
  }
  return { held: null, starting, refused };
}

/**
 * BATCH-RECHECK-1: why a task's fix round keeps it out of a batch, or null: its agent runs (conflicts.js liveAttempt),
 * or the last round was started after everything receive has recorded, so what it fixes is not in the received tip. A
 * continue round opens no attempt, so the time is the only sign of it. `ravenseat merge <id>` is not held by this. A
 * round whose start time cannot be read counts as open: it is never known to be received. A gate_check the merge step
 * wrote (mergeGateRecord) is no receive.
 */
export function fixRoundStop(o, { now = Date.now() } = {}) {
  const ms = (t) => (typeof t === 'number' ? t : new Date(t ?? NaN).getTime());
  const last = Array.isArray(o?.resumed) ? o.resumed.at(-1) : null;
  const gateAt = o?.gate_check?.step === 'merge' ? null : o?.gate_check?.at;
  const received = [o?.report_received, o?.review_at, o?.t_receive, gateAt].map(ms).filter(Number.isFinite);
  const started = ms(last?.time);
  if (last && !Number.isFinite(started)) return `round ${last.round ?? '?'} has no start time that can be read, so it may not be received (${CLI} merge ${o.id} merges it alone)`;
  const open = started > Math.max(0, ...received);
  if (!open && !require('./lib/logic/conflicts.js').liveAttempt(o, now)) return null;
  return `${last ? `round ${last.round ?? '?'} (started ${last.time ?? '?'})` : 'its agent'} is not finished and received yet (${CLI} receive ${o.id} first)`;
}

/** Open review items that stop a merge, as merge and merge --batch read them on the task: a reason, or null. */
export function reviewItemsStop(o, { config = CONFIG } = {}) {
  return RI.stopOn(config) && !require('./lib/mergeGuard.js').reviewItemsSoft(o, config) && RI.refusalLines(o, { cli: CLI }) ? 'open review items' : null;
}

/**
 * The review gate for merge --batch, before its gate (cli/merge.mjs batchFacts) and right before it lands
 * (landingStops): a reason, or null. REVIEW-SHA-1: the review must cover this tip and round (RI.mergeGate, the same check
 * the solo merge makes). A reviewer that is only missing is a stop under review.missingStop, else a warning
 * (reviewGateSoft), as in the solo merge. `reports`: reviewReports(o).
 */
export function reviewGateStop(o, { tip, reports, config = CONFIG }) {
  if (!RI.requireOn(config)) return null;
  const gate = RI.mergeGate(o, { tip, reports });
  if (gate.stale) return `review stale, receive again: commits after the review (${CLI} receive ${o.id}; a delta review covers only the new commits)`;
  if (!RI.gateLines(o.id, gate, { cli: CLI }) || require('./lib/mergeGuard.js').reviewGateSoft(gate, config)) return null;
  return 'the review gate is not met (a reviewer missing or a high finding)';
}

/**
 * BATCH-RECHECK-1: the commit a batch task's branch is at now, or null (landingStops then stops the task). `resumed`: a
 * resume can come long after the gate, so a branch deleted by then has no new commit and counts as the gated tip. Gone is
 * only what git itself answers: for-each-ref ends 0 with no name and no warning. A git that failed, was cut off by its
 * time limit (no error text either) or warns about a broken ref is never read as gone.
 * @param {{ branch: string, tip: string }} c
 * @param {{ resumed?: boolean, git: (args: string[]) => { code: number, out: string, err: string } }} x
 */
export function tipNow(c, { resumed = false, git: run }) {
  const ref = `refs/heads/${c.branch}`;
  const at = run(['rev-parse', '-q', '--verify', ref]);
  if (at.code === 0) return at.out.trim() || null;
  if (!resumed) return null;
  const refs = run(['for-each-ref', '--format=%(refname)', ref]);
  const gone = refs.code === 0 && !refs.err.trim() && !refs.out.split(/\r?\n/).includes(ref);
  return gone ? c.tip : null;
}

/**
 * BATCH-RECHECK-1: which tasks of a green batch may no longer land, with the reason each: what can have changed while the
 * gate ran (a hold, the status, a block, an owner question, a running receive or fix round, a moved branch, a high
 * report or a newly required review, new review items). The batch's own rules (lib/batchMerge.js eligibility,
 * reviewGateStop) on the queue as it is now. No git, no queue and no report is read here.
 * @param {{ id: string, tip: string }[]} landed  the tasks in the batch, each with the tip the gate ran on
 * @param {{ tasks: object[], tipOf: (c: object) => string|null, receiving?: (id: string) => string|null,
 *   reports?: (id: string) => object[], config?: object, queue?: object }} x  reports: the reviewers' reports on the task
 *   (none: missing); queue: the whole queue, for the owner's answers (none: no answer, so a question holds)
 * @returns {{ id: string, reason: string }[]}
 */
export function landingStops(landed, { tasks, tipOf, receiving = () => null, reports = () => [], config = CONFIG, queue = null }) {
  const BM = require('./lib/batchMerge.js');
  const machineStop = (o) => require('./lib/machineHold.js').mergeStop(o, queue, { cli: CLI });
  const { mergeWaits, mergeWaitName } = require('./lib/logic/conflicts.js');
  const out = [];
  for (const c of landed) {
    const o = tasks.find((x) => x.id === c.id);
    const tip = tipOf(c);
    const facts = {
      tip, ahead: 1, identityStop: receiving(c.id) ?? fixRoundStop(o) ?? machineStop(o), blockCode: L.openBlockOf(o)?.code ?? null, ownerWaits: mergeWaits(o, queue, { tip: c.tip }).map(mergeWaitName),
    };
    const reason = !o
      ? 'it is no longer in the queue'
      : (BM.eligibility(o, facts).reason ??
        (tip === c.tip ? null : `its branch has new commits since the gate (${String(c.tip).slice(0, 12)} -> ${String(tip).slice(0, 12)}; ${CLI} receive ${o.id} first)`) ??
        reviewGateStop(o, { tip: c.tip, reports: reports(c.id), config }) ??
        reviewItemsStop(o, { config }));
    if (reason) out.push({ id: c.id, reason });
  }
  return out;
}

/**
 * BATCH-RECHECK-1: what the batch says when landingStops stopped some of it: a line per stopped task, then what happens
 * to the rest. The rest never lands on the batch's gate: that was green for the whole set, so the rest alone is not
 * proven. `again`: this run gates the rest once more. Pure.
 */
export function landingStopLines({ stopped, rest, again, base, cli = CLI }) {
  const out = stopped.map((s) => `NOT MERGED ${s.id}: ${s.reason}.`);
  const without = stopped.map((s) => s.id).join(', ');
  const why = `${base} is untouched. The gate was green for the whole batch, not for a part of it`;
  if (!rest.length) out.push(`${base} is untouched: no other task was in the batch.`);
  else if (again) out.push(`${why}, so for ${rest.join(', ')}: the gate runs once more, without ${without}.`);
  else {
    const next = rest.length > 1 ? `${cli} merge --batch ${rest.join(' ')}` : `${cli} merge ${rest[0]}`;
    out.push(`${why}, so ${rest.join(', ')} ${rest.length > 1 ? 'stay' : 'stays'} in review: ${next}`);
  }
  return out;
}

/** The time limit of one fast-forward of the base in the main checkout (git and its post-merge hook). */
export const FF_TIMEOUT_MS = 120_000;
/** FR-115: a fast-forward that failed on a file lock or a busy index (Windows) is tried this many times in all. */
const FF_TRIES = 3;
const FF_TRANSIENT = /unable to write new index file|index\.lock|Permission denied|Device or resource busy|Resource temporarily unavailable/i;

/**
 * The fast-forward of the base in the main checkout to `sha`, with a time limit (MERGE-ONCE-1 r2 L2). FIXUSER-6 (FR-115,
 * 17.12 "unable to write new index file"): a failure that names a lock or a busy index is tried again after a short
 * wait, as fileBackend does on EPERM/EBUSY; anything else fails at once. { ok, why } (why: the first line git gave).
 */
export function fastForward(sha) {
  let why = '';
  for (let i = 1; i <= FF_TRIES; i++) {
    const ff = spawnSync('git', ['merge', '--ff-only', '-q', sha], { cwd: GIT_ROOT, encoding: 'utf8', windowsHide: true, timeout: FF_TIMEOUT_MS });
    if (ff.status === 0) return { ok: true, why: null };
    why = ff.error ? ff.error.message : String(ff.stderr || ff.stdout || '').trim().split('\n')[0];
    if (ff.error || i === FF_TRIES || !FF_TRANSIENT.test(String(ff.stderr ?? ''))) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000 * i);
  }
  return { ok: false, why };
}

/** The text of a gates log, or '' when there is none. */
function logText(file) {
  try {
    return file ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return ''; // error-ignored: the log only adds the file names to a stop that stands without them
  }
}

/**
 * FIXUSER-6 (FR-115): `merge <id> --resume` after a staged merge whose gates on the merged tree were green but whose
 * fast-forward failed (the base did not move, the merge state was cleared). The tested merge commit is found in the
 * trusted gate evidence (a green quick run for this track, never the time log), and it lands only when it is exactly
 * the merge of the base as it is now and the tip: first parent the base, second parent the tip, and the tree git's own
 * merge of the two gives (so a commit made by hand with other content never lands). Then the fast-forward runs again.
 * AUD-B6-4 (verify-B 2.4): the tree may also be git's merge plus this task's own changelog fold (merge-track folds
 * changelog.d/<id>.md into CHANGELOG.md in the merge commit; foldedTreeMatches redoes that fold and compares). The main
 * checkout must be on the base branch (git merge --ff-only moves whatever HEAD is), and the user's own work there is
 * checked first (lib/mergeUserWork.js), as the staged merge does; either gives a reason instead of a fast-forward.
 * A run that changed tracked files (`clean` false) lands nothing; `gatesLog` is that run's log, which names them.
 * @returns {{ landed: true, sha: string } | { landed: false, why: string|null }} why null: no such tested commit
 */
export function retryStagedFastForward({ id, tip, branch = null, gatesLog = null }) {
  const before = git(['rev-parse', '-q', '--verify', `refs/heads/${BASE}`]);
  if (!before || !tip) return { landed: false, why: null };
  const rows = gateRowsNow().filter((e) => e && e.track === id && e.kind === 'quick' && e.ok === true && /^[0-9a-f]{40}$/.test(String(e.sha ?? '')));
  const short = (s) => String(s ?? '').slice(0, 12);
  for (const e of rows.reverse()) {
    if (git(['rev-parse', '-q', '--verify', `${e.sha}^1`]) !== before) continue;
    if (!require('./lib/batchMerge.js').mergeOfTip(git, e.sha, tip)) continue;
    if (e.clean === false) return { landed: false, why: `the gate run on the tested merge commit ${short(e.sha)} is no proof: ${require('./lib/batchMerge.js').notCleanWhy(logText(gatesLog), e).replace(/\.$/, '')}` };
    // EVIDENCE-SIMPLIFY-2: a sealed green counts only in the merge that ran it, and this is a new process.
    if (!require('./lib/gateEvidence.js').mergeMayUse(e))
      return { landed: false, why: `the green run on the tested merge commit ${short(e.sha)} was recorded while another gate run was open, so the gates run again` };
    const want = (git(['merge-tree', '--write-tree', before, tip]) ?? '').split(/\r?\n/)[0];
    const have = git(['rev-parse', '-q', '--verify', `${e.sha}^{tree}`]);
    if (!want || !have || !foldedTreeMatches({ id, want, have }))
      return { landed: false, why: `the tested merge commit ${short(e.sha)} does not hold git's own merge of ${short(before)} and ${short(tip)}, so it is not landed` };
    const head = git(['symbolic-ref', '-q', 'HEAD']);
    if (head !== `refs/heads/${BASE}`)
      return {
        landed: false,
        why: `the main checkout is on ${head ? head.replace(/^refs\/heads\//, '') : 'a detached HEAD'}, not ${BASE}, so the fast-forward to ${short(e.sha)} would move the wrong branch; switch to ${BASE} first`,
      };
    const uw = require('./lib/mergeUserWork.js').checkUserWork({ cwd: GIT_ROOT, tip: e.sha, branch: branch ?? branchFor(id) });
    if (uw.stop) return { landed: false, why: uw.stop.replace(/\s+/g, ' ').trim() };
    const ff = fastForward(e.sha);
    if (!ff.ok) return { landed: false, why: `the fast-forward of ${BASE} to the tested merge commit ${short(e.sha)} failed again: ${ff.why}` };
    return { landed: true, sha: e.sha };
  }
  return { landed: false, why: null };
}

/**
 * AUD-B6-4: is the tree `have` (a staged merge commit) exactly the tree `want` (git's own merge of the base and the tip),
 * or `want` with only this task's changelog fragment folded (merge-track.mjs foldChangelog): changelog.d/<id>.md removed
 * and CHANGELOG.md exactly lib/changelogFrag.js fold() of `want`'s CHANGELOG.md with the fragment's curated entries
 * (line endings aside: the fold follows the checkout's file). Any other difference, or a fragment the fold would have
 * left in place, is false.
 */
export function foldedTreeMatches({ id, want, have }) {
  if (want === have) return true;
  const CF = require('./lib/changelogFrag.js');
  const frag = `${CF.FOLDER}/${id}.md`;
  if (!id || !CF.isFragment(frag)) return false;
  const raw = git(['diff-tree', '-r', '--no-renames', '--name-status', '-z', want, have]);
  if (raw == null) return false;
  const parts = raw.split('\0').filter((s) => s !== '');
  const changes = new Map();
  for (let i = 0; i + 1 < parts.length; i += 2) changes.set(parts[i + 1], parts[i]);
  const log = changes.get(CF.FILE);
  if (changes.size !== 2 || changes.get(frag) !== 'D' || (log !== 'M' && log !== 'A')) return false;
  const parsed = CF.parseFragment(git(['show', `${want}:${frag}`]) ?? '');
  if (parsed.errors.length || !parsed.entries.length) return false;
  const cur = CF.curate(parsed.entries);
  if (cur.internal.length) return false;
  const norm = (s) => String(s ?? '').replace(/\r\n/g, '\n').trimEnd();
  const from = log === 'A' ? '' : git(['show', `${want}:${CF.FILE}`]);
  const got = git(['show', `${have}:${CF.FILE}`]);
  if (from == null || got == null) return false;
  return norm(CF.fold(norm(from), cur.entries)) === norm(got);
}

/**
 * BASE-SLOT (FR-73 class, owner om-ab6494dc29cd): a run that ended NOT COMPLETED (exit 3: its wait for a gate queue
 * slot or the evidence lock ran out, or it lost its hold) with no failed test in its output proves nothing either way.
 * Returns the reason (receiveChecks waitGaveUp), or null for any other run. `code` is the exit, `text` the output.
 */
export function notCompletedWhy(code, text) {
  return code === 3 ? waitGaveUp({ record: { exit: 3 }, log: String(text ?? '') }) : null;
}

/**
 * BASE-SLOT bonus 3 (FR-73 class): the quick gates after the merge (mergeSteps, step gates) ended NOT COMPLETED. That
 * is unverified, never red: no flaky rerun (it would wait again), no base fix task, and the merge flow goes on to done
 * and fill. With the base gate on the quick gates (sameAsQuick) the verdict for the merge commit is recorded unverified
 * (recordVerdict: not_completed); a base already red stays red, and then the step result stays as it was. Called by
 * mergeSteps with its own closures. Returns the step result to use, or null when the run was not a NOT COMPLETED one.
 */
export function gatesNotCompletedAfterMerge({ r, gatesLog, mergeCommit, settleBase, writeLog }) {
  if (r?.code !== 3) return null;
  let text = '';
  try {
    text = fs.readFileSync(gatesLog, 'utf8');
  } catch {
    // error-ignored: no log file, the step's output below still carries the NOT COMPLETED line
  }
  const all = `${text}\n${r.out ?? ''}`;
  const why = notCompletedWhy(3, all);
  if (!why) return null;
  const line = all.split(/\r?\n/).find((l) => /^\s*NOT COMPLETED:/.test(l))?.trim() ?? 'NOT COMPLETED';
  const what = `the quick gates after the merge did not complete (${why}), so they are neither green nor red`;
  writeLog?.(`===== gates: unverified, ${what} =====`);
  if (BASE_SETUP.enabled && BASE_SETUP.sameAsQuick && mergeCommit && settleBase) {
    const check = {
      ok: false, failed: null, exit: 3, timedOut: false, unverified: true, notCompleted: line, durationSec: null, tail: [line],
    };
    settleBase({ ok: false, check, unverified: true, stayedInReview: true });
  } else console.log(`UNVERIFIED: ${what}. No fix round; the next gate run decides.`);
  if (!BASE_SETUP.enabled || !mergeCommit || BH.verdict(BH.readState(HEALTH_FILE), mergeCommit) !== 'red')
    return { code: 0, out: `${r.out ?? ''}\nunverified: ${what}` };
  return r;
}

/**
 * CLW-2B: the merge's stop for a report delivery (receive.mjs reportDelivery: class U, no commits, its last receive took
 * a finished report), or null. Its branch is at the base, which otherwise reads as "already merged". A recorded merge
 * (merge_commit, a merge state, a partial delivery, commits at its last receive) had code: the merge's own stops. The
 * count is the one receive measured (received_commits); only a task received before that field has the RESULT line's. Pure.
 * @param {object} o the task
 * @param {{ commits?: number, state?: object|null, cli?: string }} f commits ahead of the base; state the merge state file
 */
export function reportMergeStop(o, { commits, state = null, cli = 'ravenseat' } = {}) {
  if (commits !== 0 || o?.status !== 'review' || deliveryOf(o) !== 'report') return null;
  if (!o.report_received || o.result?.status !== 'DONE') return null;
  if (state || o.merge_commit || o.delivered_partial || Number(o.received_commits ?? o.result.commits) > 0) return null;
  // PLUGIN-DECIDE-2: reviewer-light is no review the merge gate waits for, so it alone is not "after an approved review".
  return reportDoneLine(o.id, { reviewed: require('./lib/queueHelpers.js').gateWaitsFor(o.review_reviewers ?? [], RI.gateOf(o).advisory).length > 0, cli });
}

/** What holds the merge of `tip` on the owner's questions, with the commands that end it; '' when nothing does. */
function mergeWaitsText(o, tip) {
  const C = require('./lib/logic/conflicts.js');
  const queue = read();
  return C.mergeWaits(o, queue, { tip }).map((w) => C.mergeWaitText(w, o, queue, { cli: CLI })).join('; ');
}

/**
 * TYPE-REVIEW-1: what a merge says about the reviews of the task's type, read after the reports were registered: that nobody
 * reviewed it by choice, and the findings and missing reports of the reviewers that do not block. [] for every other task.
 */
export function typeReviewLines(id, reports) {
  const o = read().tasks.find((x) => x.id === id);
  const nobody = o && RI.nobodyLine(o);
  return o ? [...(nobody ? [nobody] : []), ...RI.quietLines(o, reports, { cli: CLI })] : [];
}

/**
 * MERGE-DRY-1: the lines of `merge <id> --dry`. Reads git, the queue and the gate evidence only: no merge lock, no
 * merge, no block, no owner stop, no gate or done command run, no worktree removal, no status change. The stops it names
 * are the ones mergeChecks would hit first (not every override is weighed); the text is mergeFlags.mjs dryPlanLines.
 */
async function dryRun(o) {
  const id = o.id;
  const short = (s) => String(s ?? '-').slice(0, 12);
  const branch = o.branch ?? branchFor(id);
  const gi = branchInfo(branch);
  const tip = gi.exists ? git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) : null;
  const resume = a.includes('--resume');
  const force = a.includes('--force');
  const deliver = PRF.isOn(CONFIG) && !resume;
  const stops = [];
  const held = RH.mergeRefusal(o, { cli: CLI });
  if (held) stops.push(held);
  const notOut = deliver ? deliverStop(o, tip) : resume ? null : PRF.configStop(CONFIG, CLI);
  if (notOut) stops.push(notOut);
  const receiving = receiveRunningStop(id);
  if (receiving) stops.push(`${receiving}.`);
  if (!resume && o.status !== 'review' && !(force && ['running', 'picked'].includes(o.status)))
    stops.push(`${id} has status ${o.status}; merge applies to review (after receive and an approved review).`);
  if (!resume) {
    const receiveFirst = require('./lib/logic/pick.js').receiveFirstStop(o, { cli: CLI });
    if (receiveFirst) stops.push(receiveFirst);
  }
  const MACHINE = require('./lib/machineHold.js');
  const queue = read();
  const machine = MACHINE.mergeStop(o, queue, { cli: CLI });
  if (machine) stops.push(`${machine}.`);
  const C = require('./lib/logic/conflicts.js');
  for (const w of C.mergeWaits(o, queue, { tip }))
    if (!machine || w.id !== MACHINE.questionId(id)) stops.push(`${id} is held from merging: ${C.mergeWaitText(w, o, queue, { cli: CLI })}.`);
  const reportStop = gi.exists ? reportMergeStop(o, { commits: gi.commits, state: ML.readState(FOLDER, id), cli: CLI }) : null;
  if (gi.commits === null) stops.push(`git could not count the commits of ${branch}; run ${CLI} merge ${id} again.`);
  else if (reportStop) stops.push(reportStop);
  else if (gi.exists && gi.commits === 0 && !resume) stops.push(`${branch} has no commits ahead of ${deliver ? PRF.baseName(CONFIG) : BASE} (already merged?).`);
  if ((o.secret_found || L.openBlockOf(o)?.code === 'secret-found') && !a.includes('--allow-secret'))
    stops.push('receive found possible secret(s) in its commits.');
  if (!deliver && !scratchpadFor(o.scratchpad ?? null) && !a.includes('--without-fill'))
    stops.push('merge needs --scratchpad <folder> (or QUEUE_SCRATCHPAD) for fill, or --without-fill.');
  // Ownership drift and the merge guard, as merge-track.mjs assesses them (lib/mergeGuard.js assessGuard).
  let drift = [];
  let violations = [];
  if (tip) {
    const G = require('./lib/mergeGuard.js');
    const diff = gitLarge(['diff', '--name-status', '-z', '-M', `${deliver ? TRACK_BASE : `refs/heads/${BASE}`}...${tip}`]);
    // BM-HELPER-RED-1 review (gap L1): the custom helpers' agent files are protected here too, as merge-track.mjs and
    // the batch add them, so the preview names a helper file; helpers that cannot be read are a stop (fail closed).
    let helperPaths = [];
    try {
      const HELP = require('./lib/queueHelpers.js');
      helperPaths = HELP.customPaths(HELP.helperSetup(CONFIG, read()));
    } catch (e) {
      stops.push(`the custom helper paths could not be read (${String(e?.message ?? e).split('\n')[0]}), so the merge guard cannot be checked.`);
    }
    if (diff != null) {
      const guard = G.assessGuard({
        changes: G.readDiff(diff),
        ownedFiles: o.owned_files ?? [],
        sharedPatch: o.shared_patch ?? [],
        migrBlock: o.migr_block ?? null,
        migrations: CONFIG.migrations,
        protectedPaths: G.withPaths(Array.isArray(CONFIG.protectedPaths) ? CONFIG.protectedPaths : undefined, helperPaths),
        allowGuard: a.includes('--allow-guard'),
        dependencyFiles: CONFIG.dependencyFiles,
        mode: 'stop',
        stopAll: CONFIG.mergeGuard?.stopAll === true,
        ...(Array.isArray(CONFIG.mergeGuard?.warnOnly) ? { warnOnly: CONFIG.mergeGuard.warnOnly } : {}),
      });
      drift = guard.drift;
      violations = guard.stop ? guard.violations : [];
    }
  }
  // The quick gates: reused from ravenseat's own evidence on the tip, deferred at receive, red (a stop), or run now.
  let gate = null;
  if (tip && !resume) {
    const GE = require('./lib/gateEvidence.js');
    const pick = trackGates(o, { tip });
    if (GE_MODE === 'off') gate = "gateEvidence.mode off: the record in queue.json decides (only a recorded red stops)";
    else if (!pick.commands.length) gate = 'no quick gates set up: nothing runs';
    else {
      // GATE-PATHS-WIRE-1: receive's query (trackEvidenceQuery), as mergeGateKnown asks it.
      const k = mergeGateEntry(pick, tip, { entries: GE.readStore(GE.storeFile(FOLDER)).entries, setupHash: GE.setupHash(CONFIG.gates) });
      const timeOnly = !!k && k.ok !== true && BH.timeoutOnly({ entry: k }).only;
      const def = !deliver && (!k || timeOnly || k.ok !== true) ? mergeDeferred(o, tip) : null;
      if (k?.ok === true) gate = `green at ${short(tip)} (${k.kind}, ravenseat's own run at ${k.time}): reused, not run again`;
      else if (def && (!k || timeOnly || def.supersedes === k.id)) gate = `deferred at receive (${def.reason}): not run; the merge goes on UNVERIFIED`;
      else if (k && !timeOnly && !a.includes('--force-red-gate')) {
        gate = `red at ${short(tip)} (${k.kind}, ${k.time}): a stop, a fix round`;
        stops.push(`the quick gates were red at ${short(tip)}.`);
      } else
        gate = !deliver && (await stagedGateOn(o, { tip, branch }))
          ? `no green evidence for ${short(tip)}: the quick gates would run once, on the merged tree in a staging copy, before ${BASE} moves`
          : `no green evidence for ${short(tip)}: the quick gates would run on the track tip before the merge`;
    }
  }
  let done = null;
  if (tip && !resume && typeof o.done_when === 'string' && o.done_when.trim()) {
    const command = o.done_when.trim();
    let green = false;
    if (GE_MODE === 'off') green = !!(o.done_check?.ok && o.done_check.tip === tip && o.done_check.command === command);
    else {
      const GE = require('./lib/gateEvidence.js');
      green = mergeDoneEntry(GE.readStore(GE.storeFile(FOLDER)).entries, { tip, command, task: id })?.ok === true;
    }
    done = green ? `green at ${short(tip)}: not run again` : `\`${command}\` would run before the merge`;
  }
  const reviewItems = RI.stopOn(CONFIG) ? RI.openItems(o).map((x) => RI.itemLine(x)) : [];
  let baseVerdict = null;
  if (BASE_SETUP.enabled) {
    const baseTip = git(['rev-parse', '-q', '--verify', `refs/heads/${BASE}`]);
    if (baseTip) baseVerdict = BH.verdict(BH.readState(HEALTH_FILE), baseTip);
  }
  const plan = dryPlanLines({
    id, status: o.status, branch, exists: gi.exists, ahead: gi.commits ?? '?', tip, base: BASE, stops, drift, violations, gate, done,
    reviewItems, baseVerdict, partial: !!o.delivered_partial, migr: o.migr_block != null && o.migr_block !== '',
    withoutFill: a.includes('--without-fill'), cli: CLI,
  });
  plan.push(...typeReviewLines(id, o.review_steps ? reviewReports(o) : []));
  if (!deliver) return plan;
  return [`merge.deliver is pull-request: ${CLI} merge ${id} sends ${branch} and ${PRF.isOpen(o) ? `updates #${o.pr.number}` : `opens a pull request to ${BASE}`}; nothing is merged here. The checks before it:`, ...plan];
}

/**
 * Is there a batch merge state whose merge no longer runs? One read: a batch that ends between two reads would leave
 * nothing for the second one, which reads as cut off.
 */
export function batchCutOff(readState = () => ML.readState(FOLDER, '--batch')) {
  const batchState = readState();
  return !!batchState && !stillFinishing(batchState);
}

/**
 * The checks before the merge of `ravenseat merge` (the usage is at the top of queue.mjs). null when there is nothing to
 * do (a resume of a task that is done); a stop dies. Otherwise what the steps read.
 */
export async function mergeChecks() {
  // MERGE-DRY-1: an unknown flag (a typo, or --dry before it existed) stops here, before anything reads or moves.
  const unknown = unknownFlags(a.slice(1));
  if (unknown.length) die(unknownFlagLine(unknown, { cli: CLI }));
  const id = positional(1, ['--scratchpad', '--done-cwd', '--by', '--session'])[0];
  if (!id)
    die(
      'merge <id> [--dry] [--resume] [--without-migr-push] [--without-fill] [--scratchpad <folder>] [--force] [--allow-guard] [--allow-partial] [--allow-focus] [--allow-catalog] [--allow-secret] [--allow-unreviewed] [--allow-no-test] [--force-red-base] [--force-red-gate]',
    );
  const resume = a.includes('--resume');
  // Only a run of THIS merge counts as its own (mergeGateRun sets it), never an id from the environment it started in.
  delete process.env[require('./lib/gateEvidence.js').OWN_RUNS_ENV];
  // The merge guard's override (see lib/mergeGuard.js): passed on to merge-track.mjs, which logs it.
  const allowGuard = a.includes('--allow-guard');
  // One read: each parse of queue.json costs about 50 ms.
  const known = read().tasks.find((x) => x.id === id);
  if (!known) die(`Unknown task ${id}`);
  // MERGE-DRY-1: --dry reads and prints the plan; no lock, no merge, no worktree removal, no done (null: nothing to do).
  if (a.includes('--dry')) {
    for (const l of await dryRun(known)) console.log(l);
    return null;
  }
  const reviewHeld = resume ? null : RH.mergeRefusal(require('./lib/lifecycle.js').beforeMergeApprove(known, { read }), { cli: CLI });
  if (reviewHeld) die(reviewHeld);
  for (const l of require('./lib/logic/conflicts.js').autoParkSoftLines(known, read().tasks, { what: 'merges' })) console.log(l);
  // Before any git merge step, and also for --resume: the merge itself is what would run a planted hook. A merge cut off
  // part-way is still named, so whoever settles this knows what is left.
  stopOnDrift(`${CLI} merge ${id}${resume ? ' --resume' : ''}`, () => {
    const cut = ML.readState(FOLDER, id);
    const busy = ML.gitInProgress(gitPathOf);
    return [
      ...(cut ? [`A merge of ${id} was cut off earlier (steps done: ${cut.steps_done?.join(', ') || 'none'}): when this is settled, ${CLI} merge ${id} --resume goes on.`] : []),
      ...(busy.length ? [`git also has an unfinished ${busy.map((b) => b.kind).join(', ')} in ${GIT_ROOT}. Settle the above first: git commit there runs the hooks.`] : []),
    ];
  });
  // One merge at a time (review 2026-11-02, M8), before anything reads git or the queue for the merge.
  const lockCtl = takeMergeLock(id, { resume });
  // Before the status check, so nobody sets a half-received task to review by hand to get past it. Before the task is
  // read too (BATCH-RECHECK-1): a receive that ends in between has written its record by then, so the read below has it.
  const receiving = receiveRunningStop(id);
  if (receiving) die(`RECEIVE RUNNING: ${id} is not merged: ${receiving}. Nothing was done.`);
  const o = read().tasks.find((x) => x.id === id);
  if (!o) die(`Unknown task ${id}`);
  const branch = o.branch ?? branchFor(id);
  const branchTip = git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]);
  // An unfinished merge, rebase, cherry-pick or revert in the main checkout refuses the merge and the resume (M6).
  const busy = ML.gitInProgress(gitPathOf);
  if (busy.length) {
    const tasks = read().tasks;
    const tips = new Map();
    for (const t of tasks) {
      const b = t.branch ?? branchFor(t.id);
      const sha = git(['rev-parse', '-q', '--verify', `refs/heads/${b}`]);
      if (sha) tips.set(sha, b);
    }
    die(
      ML.inProgressMessage(busy, {
        root: GIT_ROOT,
        id,
        ravenseat: CLI,
        branch,
        branchTip,
        branchOf: (sha) => tips.get(sha) ?? null,
        taskOf: (b) => tasks.find((t) => (t.branch ?? branchFor(t.id)) === b)?.id ?? null,
      }),
    );
  }
  // A batch merge cut off after its gate holds a fast-forward still to come: a solo merge in between moved the base
  // under it (audit 11.12). '--batch' is merge.mjs BATCH_KEY.
  // HF2-GATE (B2c): under the merge lock (no batch runs now), a cut-off batch whose every landed task is done or
  // cancelled has nothing left to resume: its state goes, with a line. Otherwise the stop names what is left and how.
  if (batchCutOff()) {
    const TIDY = require('./lib/tidy.js');
    const q = read();
    // queue.archived maps an archived id to its status (lib/queueArchive.js).
    const all = [...(q.tasks ?? []), ...Object.entries(q.archived ?? {}).map(([k, v]) => ({ id: k, status: typeof v === 'string' ? v : v?.status }))];
    const b = TIDY.batchStateOf(ML.stateFile(FOLDER, '--batch'), all);
    if (b?.stale) {
      ML.clearState(FOLDER, '--batch');
      console.log(`NB: removed a left-over batch merge state (every task of that batch, ${b.ids.join(', ')}, is done or cancelled).`);
    } else
      die(
        `A batch merge was cut off after its gate (${ML.stateFile(FOLDER, '--batch')}). ` +
          `${TIDY.batchStateLine(FOLDER, all, { cli: CLI }) ?? `Next: ${CLI} merge --batch --resume.`} Then merge ${id}. Nothing was done.`,
      );
  }
  const state0 = ML.readState(FOLDER, id);
  // MERGE-LOCK-SHORT-1: a merge gives its lock back before fill, so the lock alone no longer keeps a second run of the
  // same task out while the first one fills and writes its record. A dead one is a cut-off merge, for --resume below.
  const finishing = stillFinishing(state0);
  if (finishing)
    die(
      `${id} is merged, and that merge (pid ${finishing.pid} on ${finishing.host}) is still running its last steps (fill and the ` +
        `record). Nothing was done. Wait for it to end; if it was cut off, ${CLI} merge ${id} --resume finishes it then.`,
    );
  const force = a.includes('--force');
  // A PARTIAL delivery (receive sets delivered_partial, a later finished delivery clears it): merged only with
  // --allow-partial or as partial-auto (merge.autoAgreed), and then the task stays in review, since the track said the rest is not done. The flag stays until
  // a finished delivery is received; the merge never clears it. A resume of such a merge keeps it in review too.
  const keepReview = !!o.delivered_partial;
  const restLine = `${CLI} resume ${id} --reason context, then ${CLI} receive ${id} and ${CLI} merge ${id}`;
  // A partial merge that already went through has nothing left to resume: what is left is the rest of the task.
  if (resume && keepReview && !state0 && o.status === 'review' && o.merge_commit && containsCommit(branchTip, `refs/heads/${BASE}`))
    die(`${id} was merged as a partial merge (--allow-partial or partial-auto) and stays in review: nothing of the merge is left to resume. The rest of the task remains: ${restLine}.`);
  if (resume) {
    const left = state0 ? ML.remainingSteps(state0.plan ?? [], state0.steps_done ?? []) : [];
    if (o.status === 'done' && !left.some((s) => s !== 'done')) {
      ML.clearState(FOLDER, id);
      console.log(`${id} is done; nothing to resume.`);
      // What an earlier cleanup left behind goes now. Merged work only: both steps refuse anything else. Without the
      // merge lock, as after a merge (MERGE-LOCK-SHORT-1): the cleanup never writes to the base.
      lockCtl.release();
      const leftBranch = o.branch ?? branchFor(id);
      if (branchInfo(leftBranch).exists) tidyAfterMerge(leftBranch, { resume: true, start: o.head_start });
      return null;
    }
    if (!['review', 'done'].includes(o.status) && !(force && ['running', 'picked'].includes(o.status)))
      die(`${id} has status ${o.status}; merge --resume applies to a task in review whose branch is already merged.`);
  } else if (o.status !== 'review' && !(force && ['running', 'picked'].includes(o.status)))
    die(
      `${id} has status ${o.status}; merge applies to review (after receive and an approved review). ` +
        '--force only for running/picked on the owner\'s word.',
    );
  // DELIVERY-STATE-1 (LOG-5): `ravenseat deliver` put the task in review, and no receive has recorded the delivery yet
  // (no package, reviewer choice or gate record), so an empty reviewer list here means "not chosen", not "none needed".
  // No override: receive is the way through. A resume is past the merge already; a task without the field never stops.
  if (!resume) {
    const receiveFirst = require('./lib/logic/pick.js').receiveFirstStop(o, { cli: CLI });
    if (receiveFirst) die(receiveFirst);
  }
  // A merge of a running or picked task skips receive: logged like the other overrides (lib/guardLog.js counts it).
  if (force && ['running', 'picked'].includes(o.status)) logTime(id, 'force-merged', `status ${o.status}${resume ? ', resume' : ''}`);
  // merge.deliver pull-request (merge/pullRequest.mjs): the same checks, measured against the remote's base, and no local
  // merge after them. A --resume finishes a local merge that began before the setting was turned on.
  const deliver = PRF.isOn(CONFIG) && !resume;
  const against = deliver ? TRACK_BASE : `refs/heads/${BASE}`;
  if (deliver && branchTip) {
    const { deliverPreflight } = await import('./pullRequest.mjs');
    const there = await deliverPreflight({ id, o, branch, tip: branchTip, stop: () => deliverStop(o, branchTip) });
    if (there) {
      console.log(there);
      lockCtl.release();
      return null;
    }
  } else if (!resume) {
    const misspelt = PRF.configStop(CONFIG, CLI);
    if (misspelt) die(`STOP: ${misspelt} Nothing was done.`);
    if (PRF.isOpen(o)) console.log(`NB: ${o.pr.url} is still open on GitHub, and merge.deliver is local now: ${id} is merged here all the same. Close the pull request on GitHub when it is not needed.`);
  }
  const gi = branchInfo(branch);
  if (!gi.exists) die(`Branch ${branch} does not exist.`);
  // A count git could not make is never "no commits ahead" (an empty or merged branch).
  if (gi.commits === null)
    die(`${id}: git could not count the commits of ${branch}. Nothing was done; run ${CLI} merge ${id}${resume ? ' --resume' : ''} again.`);
  // Also with --resume: it would run the last steps (gates, base record, done) of a merge that never was. Its done step
  // is `set done` with the same review gate, so this is about the right route, not about a gate it would pass.
  const reportStop = reportMergeStop(o, { commits: gi.commits, state: state0, cli: CLI });
  if (reportStop) die(`${reportStop} Nothing was done.`);
  const trackTip = branchTip;
  let tipInBase = containsCommit(trackTip, against);
  // FIXUSER-6 (FR-115): the staged merge's gates were green but its fast-forward failed: the resume lands that tested
  // merge commit (no second gate run), or says why not.
  let resumedGate = null;
  if (resume && !tipInBase) {
    // FIXUSER-6 review (security#1 L1): this resume moves the base, so the stops that can have changed since the staged
    // merge passed them (the same tip; the receive, partial, secret and focus stops ran before its gates) apply again:
    // a merge hold or park, an open owner question the merge waits on, and the owner's yes to work from another machine.
    const held = RH.mergeRefusal(o, { cli: CLI });
    if (held) die(held);
    const machine = require('./lib/machineHold.js').mergeStop(o, read(), { cli: CLI });
    if (machine) die(`STOP: ${machine}. Nothing was done.`);
    const waits = mergeWaitsText(o, trackTip);
    if (waits) die(`STOP: ${id} is held from merging: ${waits}. Then ${CLI} merge ${id} --resume. Nothing was done.`);
    const gatesLog = path.join(scratchpadFor(o.scratchpad ?? null) ?? FOLDER, `merge-${id}-gates`); // as mergeSteps names it
    const ff = retryStagedFastForward({ id, tip: trackTip, branch, gatesLog });
    if (!ff.landed)
      die(
        `${branch} at ${String(trackTip).slice(0, 12)} is not in ${BASE}, so there is nothing to resume: the merge itself ` +
          `has not happened${gi.commits ? ` (${gi.commits} commit(s) ahead)` : ''}${ff.why ? `; ${ff.why}` : ''}. Run ${CLI} merge ${id} (without --resume).`,
      );
    tipInBase = true;
    resumedGate = { kind: 'green', sha: ff.sha };
    logTime(id, 'merge-ff-retried', `tip ${String(trackTip).slice(0, 12)}, merged tree ${String(ff.sha).slice(0, 12)}`);
    console.log(
      `FAST-FORWARD RETRIED: ${BASE} fast-forwarded to ${String(ff.sha).slice(0, 12)}, the merge commit whose quick gates ` +
        'were green in the staging copy; no new gate run. The remaining steps follow.',
    );
  }
  if (deliver && gi.commits === 0) die(`${branch} has no commits that are not on ${PRF.baseName(CONFIG)} already. Nothing was sent.`);
  if (!resume && gi.commits === 0) {
    // A partial merge that went through (no merge state left): the branch is in base, and the task waits for the rest.
    if (tipInBase && o.status === 'review' && keepReview && !state0)
      die(
        `${branch} is already merged into ${BASE}: ${id} was merged as a partial merge and stays in review until the rest ` +
          `is delivered. Next: ${restLine}. Nothing was done.`,
      );
    // M7: the branch is in base already. A task still in review was cut off after the merge (Ctrl-C, a crash, a stop
    // after the merge): the remaining steps are what is left, not a new merge.
    if (tipInBase && o.status === 'review')
      die(
        `${branch} is already merged into ${BASE} (its tip ${String(trackTip).slice(0, 12)} is on ${BASE}), but ${id} is ` +
          'still in review: the merge was cut off before the end' +
          `${state0?.steps_done?.length ? ` (steps done: ${state0.steps_done.join(', ')})` : ''}. ` +
          `Run the remaining steps (migration push, gates, base gate, done, fill) with: ${CLI} merge ${id} --resume`,
      );
    die(`${branch} has no commits ahead of ${BASE} (already merged?). Nothing completed.`);
  }
  const withoutFill = a.includes('--without-fill');
  const scratch = scratchpadFor(o.scratchpad ?? null);
  if (!scratch && !withoutFill && !deliver)
    die('merge needs --scratchpad <folder> (or QUEUE_SCRATCHPAD) for fill, or --without-fill.');
  // The merge commit when resuming: the one the fast-forward retry just landed, else the one recorded (still in base and
  // holding the tip), otherwise the one found (H5, review 18.12: a squash commit, never the unmerged tip).
  const recorded = state0?.merge_commit ?? o.merge_commit ?? null;
  let resumeCommit = null;
  if (resume)
    resumeCommit = require('./lib/batchMerge.js').resumeMergeCommit({ read: git, landed: resumedGate?.sha ?? null, recorded, tip: trackTip, base: BASE });
  // The first parent of the merge commit: the base as it was before the merge (for the plan's diff when resuming).
  const beforeMerge = resumeCommit ? (git(['rev-parse', '-q', '--verify', `${resumeCommit}^1`]) ?? null) : null;
  // What receive found (lib/gateEvidence.js mergeStop): a red quick gate is a fix round, never a merge. The merge's own
  // gates run after the merge, so without this stop the red code is on the base branch before anyone says no. A resume
  // does not ask: the merge is in already.
  if (resume) {
    // SEAM-4: a merge paused by a merge-hold question cannot resume until that question is resolved.
    const holdId = require('./lib/logic/conflicts.js')
      .mergeWaitingOn(o, read())
      .find((q) => q.startsWith(`${id}.merge-hold`));
    if (holdId)
      die(
        `STOP: ${id} is still held by owner question ${holdId}. ` +
          `Resolve first: ${CLI} resolve ${holdId} --answer "<answer>", then ${CLI} merge ${id} --resume.`,
      );
  }
  if (!resume) {
    // The owner rows the task relies on, against the owner log (owner decision B2): a row written into queue.json some
    // other way stops here, before any step.
    stopOnOwnerRows(id, `${CLI} merge ${id} again`);
    // MACH-MERGE-1: work built on another machine needs the owner's yes. Asked beside the open questions below, which
    // count any answer: "Do not merge", or an answer that is not the owner's, closes the question and must still stop.
    const machine = require('./lib/machineHold.js').mergeStop(o, read(), { cli: CLI });
    if (machine) die(`STOP: ${machine}. Nothing was done.`);
    // SEAM-2: hold the merge on a merge_waiting_on question that is open or whose answer is no clear yes (plain
    // waiting_on holds starts only).
    const waits = mergeWaitsText(o, trackTip);
    if (waits) die(`STOP: ${id} is held from merging: ${waits}. Then ${CLI} merge ${id}. Nothing was done.`);
    // Friction: a PARTIAL delivery stops the merge until a finished receive or --allow-partial per merge.
    // merge.partialStop false (default true, a weakened guard doctor names) merges it with one WARNING line instead; the
    // task still stays in review (afterMerge reads delivered_partial), so nothing of the task is marked done.
    // AUTO-MERGE-1 (lib/autoAgreed.js): merge.autoAgreed on (the default) merges an agreed task's finished part as
    // "partial-auto" (a time log row, not an override); the task stays in review the same way. Off: the stop below.
    const AA = require('./lib/autoAgreed.js');
    const partialMode = o.delivered_partial ? AA.partialMode(CONFIG, o, { flag: a.includes('--allow-partial') }) : null;
    // FIXUSER-6: the text leads with the way that needs no owner dialog; --allow-partial is named last (lib/partialSplit.js).
    if (partialMode === 'stop') ownerStop(id, require('./lib/partialSplit.js').partialStopText(id, { cli: CLI, task: o, config: CONFIG }));
    if (partialMode) {
      logTime(id, partialMode === 'auto' ? AA.PARTIAL_AUTO_EVENT : 'partial-overridden', `tip ${String(trackTip).slice(0, 12)}`);
      console.log(AA.partialLine(id, partialMode));
    }
    // The secret scan at receive (H5): a hit stops the merge until a clean receive. The record on the task decides (an
    // open secret-found block too, when the record was removed by hand); --allow-secret is the owner's, logged.
    const secretOpen = L.openBlockOf(o)?.code === 'secret-found';
    if (o.secret_found || secretOpen) {
      const where = (o.secret_found?.hits ?? []).slice(0, 5).map(secretWhere).join(', ') || L.openBlockOf(o)?.note || 'see ravenseat blockers';
      if (!a.includes('--allow-secret'))
        ownerStop(
          id,
          `STOP: ${id} is not merged. Receive found possible secret(s) in its commits: ${where}. Every commit is merged with ` +
            `its history, so a fix round takes the key out of the branch (rewrite the commits that added it, ${CLI} resume ${id} --reason fix), ` +
            `then ${CLI} receive ${id}; a real key must be changed. A false alarm, on the owner's word only: ${CLI} merge ${id} --allow-secret ` +
            '(logged as "secret-overridden"). Nothing was done.',
        );
      logTime(id, 'secret-overridden', `tip ${String(trackTip).slice(0, 12)}: ${where}`);
      console.log(`WARNING: --allow-secret: merging ${id} past the secret found at receive (${where}); logged as "secret-overridden".`);
    }
    // What must stay out of git (H3 share, H4 privatePaths; lib/queueShare.js denyReason, the same rule as the push
    // hook): a track that adds or changes a data folder file that is not shared, or a file under a private path, is not
    // merged, since the base branch would then carry it to the next push. No override flag: the way out is to take the
    // file out of the track's commits. While share is on, the repo's visibility is asked again when the cached answer
    // is older than a day (lib/repoVisibility.js, a short time limit; no answer is unknown, which counts as public).
    {
      const QS = require('./lib/queueShare.js');
      const RV = require('./lib/repoVisibility.js');
      const nameArgs = ['diff', '--name-only', '--diff-filter=ACMR', `${against}...${trackTip}`, '--'];
      const names = git(nameArgs);
      // null is a git call that failed, never "no changed files" (FAULT-MERGE-1).
      if (names === null)
        die(
          `STOP: ${id} is not merged. git ${nameArgs.join(' ')} failed, so its files cannot be checked for what must stay ` +
            `out of git. Nothing was done. Run ${CLI} merge ${id} again.`,
        );
      const changed = names.split(/\r?\n/).filter(Boolean);
      let cache = null;
      if (QS.shareOf(CONFIG).on && changed.some((f) => QS.sharedFile(f, CONFIG))) {
        try {
          cache = await RV.current({ folder: FOLDER, remoteUrl: RV.remoteUrlOf(GIT_ROOT, CONFIG.remote) });
        } catch {
          cache = RV.readCache(FOLDER, { any: true });
        }
      }
      const refused = QS.denyReason({ files: changed, cfg: CONFIG, cache, cli: CLI });
      // Friction: this stops the merge with no override flag. Always stop (SAFETY-ALWAYS-ON-1, owner 14.12):
      // share.trackingGuard "warn" in the config is ignored and doctor names it (lib/alwaysOn.js).
      if (refused)
        die(
          `STOP: ${id} is not merged. ${refused} The commits are the track's: a fix round takes the file out of its branch ` +
            `(${CLI} resume ${id} --reason fix), then ${CLI} receive ${id}. Nothing was done.`,
        );
    }
    // gateEvidence.mode own and external: ravenseat's own evidence on the tip decides (mergeGateKnown); a red one stops
    // here, and with none the gates run after the base gate check below (mergeGateRun), so a red base gets its own stop
    // first. off, and --force-red-gate: the record in queue.json, as before (only a recorded red stops).
    const known = GE_MODE === 'off' || a.includes('--force-red-gate') ? null : mergeGateKnown(o, trackTip);
    const stop = known ? known.stop : require('./lib/gateEvidence.js').mergeStop(o.gate_check, trackTip);
    gateRunPending = known?.run === true;
    // MERGE-ONCE-1: a green run on the tip lets the merged-tree run test only what the base added since the tip.
    tipGreen = !!known && !known.stop && known.run === false;
    // A pull request says what was tested, so without a green run of ravenseat's own the gates run on the commit it holds.
    if (deliver && !stop && !tipGreen) gateRunPending = trackGates(o, { tip: trackTip }).commands.length > 0;
    if (stop && !a.includes('--force-red-gate')) dieGateRed(id, stop, trackTip);
    gateForced = !!stop;
    // DEFER-MERGE-1: no evidence because receive deferred the gate on this tip and setup: merge does not run it.
    deferred = gateRunPending && !deliver ? mergeDeferred(o, trackTip) : null;
    if (deferred) {
      gateRunPending = false;
      console.log(
        `UNVERIFIED: ${id}'s quick gate at ${String(trackTip).slice(0, 12)} was deferred at receive (${deferred.reason}): ` +
          `deferred to the batch/pre-push gate; push-check / CI proof covers it. Merge does not run it, and ${BASE} stays unverified.`,
      );
    }
    // A focus marker (.only, fit, fdescribe) on an added line in a test file (lib/testWeakening.js focusHits): the gates
    // were green while most tests never ran. The one test-weakening finding that stops; testWeakening.focusStop false = off.
    if (CONFIG.testWeakening?.enabled !== false && CONFIG.testWeakening?.focusStop !== false) {
      const TW = require('./lib/testWeakening.js');
      const focusDiff = gitLarge(['diff', `${deliver ? TRACK_BASE : BASE}...${trackTip}`]);
      // A failed diff stops, also with --allow-focus: that flag is for markers someone has seen (FAULT-MERGE-1).
      if (focusDiff === null)
        die(
          `STOP: ${id} is not merged. git diff ${deliver ? TRACK_BASE : BASE}...${trackTip} failed, so its tests cannot be checked for focus markers. ` +
            `Nothing was done. Run ${CLI} merge ${id} again.`,
        );
      const focus = TW.focusHits(TW.assess(focusDiff, CONFIG.testWeakening));
      if (focus.length && !a.includes('--allow-focus'))
        ownerStop(
          id,
          `STOP: ${id} is not merged. It adds ${focus.length} focus marker(s), which make the runner skip the other tests: ` +
            `${focus.slice(0, 5).map((f) => `${f.path} (${f.line.trim().slice(0, 60)})`).join(', ')}. ` +
            `Remove them in a fix round: ${CLI} resume ${id} --reason fix. On the owner's word only: ${CLI} merge ${id} --allow-focus ` +
            '(logged as "focus-overridden"). Nothing was done.',
        );
      if (focus.length) {
        logTime(id, 'focus-overridden', `${focus.length} focus marker(s), tip ${String(trackTip).slice(0, 12)}`);
        console.log(`WARNING: --allow-focus: merging ${id} with ${focus.length} focus marker(s); logged as "focus-overridden".`);
      }
    }
    // A check rule in mode stop of a design choice the owner accepted (lib/catalogChecks.js, bolk B6): tried again here on
    // the merge's own diff, so commits after receive cannot slip past it. Only with catalog.checkStop on (off by default);
    // --allow-catalog is the owner's, logged.
    if (require('./lib/catalog.js').setupOf(CONFIG).checkStop) {
      const rules = catalogRulesFor(id, gitLarge(['diff', `${deliver ? TRACK_BASE : BASE}...${trackTip}`]) ?? '');
      for (const l of rules.lines) console.log(l);
      const catalogStop = require('./lib/catalogChecks.js').mergeStop(rules.result, { id, cli: CLI });
      if (catalogStop && !a.includes('--allow-catalog')) ownerStop(id, catalogStop);
      if (catalogStop) {
        const ids = rules.result.rules.filter((x) => x.level === 'stop').map((x) => x.id);
        logTime(id, 'catalog-overridden', `${ids.join(', ')}, tip ${String(trackTip).slice(0, 12)}`);
        console.log(`WARNING: --allow-catalog: merging ${id} past the stop rule(s) of ${ids.join(', ')}; logged as "catalog-overridden".`);
      }
    }
    // A fix without a proven red test (lib/fixTests.js): a stop only in the strict mode (gates.redOnBaseStrict, off by
    // default); the default is the warning receive printed. --allow-no-test is the owner's, logged.
    const noTest = require('./lib/fixTests.js').mergeStop(o, { config: CONFIG, cli: CLI });
    if (noTest && !a.includes('--allow-no-test')) die(noTest);
    if (noTest) {
      logTime(id, 'no-test-overridden', `tip ${String(trackTip).slice(0, 12)}, red on base ${o.red_on_base?.verdict ?? 'off'}`);
      console.log(`WARNING: --allow-no-test: merging ${id}, a fix without a proven red test; logged as "no-test-overridden".`);
    }
    if (stop) {
      logTime(id, 'gate-red-overridden', `tip ${String(trackTip).slice(0, 12)}, receive said red at ${String(o.gate_check.tip).slice(0, 12)}`);
      console.log(`WARNING: --force-red-gate: merging ${id} past a red quick gate; logged as "gate-red-overridden".`);
    }
    // The review (lib/reviewItems.js): every FINDING line becomes an item on the task (passive; done names them), and
    // the gate wants a FINDINGS report after the last receive from each reviewer receive chose, with no HIGH in the
    // newest one. Without it the choice of reviewers is only advice: a D+ task could be merged with no security review,
    // or with its HIGH still open. --allow-unreviewed is the owner's, logged.
    const reports = reviewReports(o);
    registerReviewItems(id, reports);
    // The reviewers' door and blast radius next to the track's (MS-1): display only, never part of the gate below.
    registerReviewerDanger(o);
    if (RI.requireOn(CONFIG)) {
      // REVIEW-SHA-1: the review must cover this tip and round (RI.mergeGate, the same check batch merge makes).
      const gate = RI.mergeGate(o, { tip: trackTip, reports });
      const softGate = require('./lib/mergeGuard.js').reviewGateSoft(gate, CONFIG); if (softGate) console.log(softGate); const lines = softGate ? null : RI.gateLines(id, gate, { cli: CLI });
      if (lines && !a.includes('--allow-unreviewed')) die(lines.join('\n'));
      if (lines) {
        const what = [
          ...(gate.stale ? [`review stale ${String(gate.stale.sha ?? '-').slice(0, 12)}..${String(gate.stale.tip ?? '-').slice(0, 12)}`] : []),
          ...gate.missing.map((t) => `${t} missing`),
          ...gate.high.map((h) => `${h.type} H=${h.H}`),
        ].join(', ');
        logTime(id, 'unreviewed-overridden', `tip ${String(trackTip).slice(0, 12)}: ${what}`);
        console.log(`WARNING: --allow-unreviewed: merging ${id} past the review gate (${what}); logged as "unreviewed-overridden".`);
      }
    }
    for (const l of typeReviewLines(id, reports)) console.log(l);
    registerRunning(id, reports); // before the stop below, which reads the items; a later check may still stop the merge
    // IN-10 #38/#41: the open review items stop the merge HERE, before any git step, instead of in the done step after
    // the merge. Friction: this is the stop done always had (reviewItems.stop, off in lite), moved earlier so the order
    // is fix or place, then merge; no new stop and no new setting. The list also goes into merge-<id>.log.
    if (RI.stopOn(CONFIG)) {
      const cur = read().tasks.find((x) => x.id === id) ?? o; const softItems = require('./lib/mergeGuard.js').reviewItemsSoft(cur, CONFIG); if (softItems) console.log(softItems); const lines = softItems ? null : RI.refusalLines(cur, { cli: CLI, elsewhere: unnamedFixes(cur) });
      if (lines) {
        const text = [...lines.slice(0, -1), `Nothing was merged: close them first (a fix commit on ${branch} counts), then ${CLI} merge ${id} again. ${lines.at(-1).replace(/^Then run the step again\. /, '')}`].join('\n');
        try {
          const folder = scratch ?? FOLDER;
          fs.mkdirSync(folder, { recursive: true });
          fs.writeFileSync(path.join(folder, `merge-${id}.log`), `===== review items open before the merge =====\n${text}\n`);
        } catch {
          // error-ignored: the log is an aid; the stop below says the same in the terminal
        }
        die(text);
      }
    }
  } else registerQuietly(o, { last: true }); // a resume: the merge is in, but done still needs the items
  // The base gate (lib/baseHealth.js) BEFORE anything else runs: a red base refuses the merge (exit 9) unless this is the
  // base fix task or --force-red-base (logged); an unknown verdict (the tip moved since the last check) is checked first.
  // `wasRed` is the red record the merge goes on despite, so the record after it keeps the merge that made it red.
  // A resume does not ask: the merge is in already, and the base gate on it is one of the steps that are left.
  // Nor does a pull request: nothing lands on the local base, and the team's own checks judge the remote one.
  const wasRed = resume || deliver ? null : guardBeforeMerge({ id, force: a.includes('--force-red-base'), folder: scratch ?? FOLDER });
  // gateEvidence.mode own and external with no evidence for the tip (mergeGateKnown above): the quick gates run now in
  // the track's worktree, before the merge. Red: a fix round, never a merge.
  // JAM-1: a run stopped only by the time budget again: the merge goes on unverified (mergeSteps prints the UNVERIFIED line
  // and writes the merged-unverified row once the merge commit exists). No owner ask: a slow suite is not broken code.
  let unverified = null;
  // MERGE-ONCE-1: with the merged-tree run (stagedGateOn) the tip run is dropped: that one run decides, before the base
  // moves. A red receive run on the same tip has already stopped above (mergeGateKnown, no run).
  // DEFER-MERGE-1: a deferred gate is not run in the staging copy either.
  const staged = resume || deferred || deliver ? false : await stagedGateOn(o, { tip: trackTip, branch });
  if (!resume && gateRunPending && staged)
    console.log(
      `No gate evidence for ${String(trackTip).slice(0, 12)} under this gate setup: the quick gates run once, on the ` +
        `merged tree in a staging copy, before ${BASE} moves.`,
    );
  if (!resume && gateRunPending && !staged) {
    const s = mergeGateRun(o, { branch, scratch });
    if (s.stop) dieGateRed(id, s.stop, trackTip);
    unverified = s.unverified ?? null;
    if (unverified)
      console.log(
        `The quick gates on ${String(trackTip).slice(0, 12)} stopped at the time budget again (${unverified.budgetSec} s) ` +
          `with no failed test: ${id} is ${deliver ? 'sent' : 'merged'} unverified${deliver ? ', and the pull request says so' : ''}.`,
      );
  }
  // The done command (lib/doneCheck.js) once more before the merge, unless the last run was green on this exact tip with
  // this command (receive ran it, and no fix round has added commits since). Red: a fix round, never a merge.
  // B2 follow-up: under gateEvidence.mode own and external the skip rests on ravenseat's own done entry in the evidence
  // store (runDoneCommand writes it), never on done_check in queue.json, which a track can write. Under off, done_check
  // decides as before.
  let doneRan = false;
  // A resume does not run it (RACE-1), as the base gate and the quick gates above: the merge is in already, and
  // merge-track may have removed the worktree the command must run in (runDoneCommand then stops for nothing).
  if (!resume && typeof o.done_when === 'string' && o.done_when.trim()) {
    const tipNow = git(['rev-parse', '--verify', `refs/heads/${branch}`]);
    const command = o.done_when.trim();
    let skip = null;
    if (GE_MODE === 'off') {
      const last = o.done_check;
      if (last?.ok && last.tip === tipNow && last.command === command) skip = `${last.step}, ${last.at}`;
    } else {
      const GE = require('./lib/gateEvidence.js');
      const known = mergeDoneEntry(GE.readStore(GE.storeFile(FOLDER)).entries, { tip: tipNow, command, task: id });
      if (known?.ok === true) skip = `${known.step}, ravenseat's own run at ${known.time}`;
    }
    doneRan = !!skip;
    if (skip) console.log(`Done command green at ${String(tipNow).slice(0, 12)} (${skip}); not run again.`);
    else {
      const check = runDoneCommand(o, { branch, scratch, step: 'merge' });
      // null: doneCheck.enabled is off (runDoneCommand said so); nothing ran, nothing to record.
      if (check) {
        if (check.record.tampered)
          die(GB.tamperedMessage({ what: 'the done command', reason: check.record.tamper_reason, ravenseat: CLI, again: `${CLI} merge ${id}` }));
        // BASE-SLOT (FR-73 class): a done command that ended NOT COMPLETED (exit 3: a gate queue wait ran out, with no
        // failed test) is NOT RUN, as the quick gates above: no gate-red blocker, no fix round, nothing merged; run again.
        const notRun = check.ok ? null : notCompletedWhy(check.run.exit, (check.run.tail ?? []).join('\n'));
        if (notRun)
          die(
            `DONE COMMAND NOT RUN: ${id} is not merged. Its done command did not complete: ${notRun}. That is neither ` +
              `green nor red, so no fix round; nothing was done. Run ${CLI} merge ${id} again when the gate slot is free.`,
            3,
          );
        edit((queue) => {
          const x = queue.tasks.find((y) => y.id === id);
          x.done_check = check.record;
          if (!check.ok) L.openBlock(x, 'gate-red', { note: `done command red before merge (exit ${check.run.exit ?? '?'})` });
          return null;
        });
        if (!check.ok) doneCommandRed(id, check, { scratch });
        doneRan = true;
      }
    }
  }
  const gate = gateForced ? 'red' : unverified ? 'unfinished' : tipGreen || gateRunPending ? 'green' : 'off';
  return {
    deliver, doneRan, gate,
    id, resume, allowGuard, lockCtl, o, branch, trackTip, state0, keepReview, restLine, withoutFill, scratch, resumeCommit,
    beforeMerge, wasRed, unverified, staged, tipGreen, deferred: resume ? null : deferred, resumedGate,
  };
}
