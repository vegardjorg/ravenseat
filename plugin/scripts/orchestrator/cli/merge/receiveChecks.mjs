// =============================================================
// cli/merge/receiveChecks.mjs: the checks receive runs on a delivery: the gate and done command step (receiveEvidence, with
// its red paths: a fix round or an owner question), red on base, the regression check of changed test files (RG-1,
// lib/testRegression.js), the secret scan of the track's commits (opt-in,
// secretScan.atReceive, off by default), the reuse and
// scope notes, the design choices' check rules, and the control file and outside-the-CLI config warnings.
//
// Why a module: the receive flow in steps (SPLIT-1, see cli/merge.mjs). Moved as it was: same output, exit codes and
// files. receiveEvidence is the part of cmdReceive between the intake and the package, cut at that seam with no change.
// RCV-1 (plans/reports/stops-2026-12-09.md, R2 and R3): a gate stopped only by its time budget with no failing test is
// the state `timeout`, not red (no fix round; the package and reviewers go on); a quick gate the wide probe calls wide
// is deferred to the batch gate; and receive gates run through the receive lane of the gate queue,
// gateQueue.slots at a time (RCV-LOCK; a lane wait that runs out exits 1 with NOT RECEIVED).
// RCV-DEDUP-1 (FR-87): one receive per track at a time (claimReceive, before anything runs; a second one stops with
// ALREADY RECEIVING and the live run's --wait line), and ravenseat's own red quick run on an unchanged tip is reused,
// not run again (redGateReused; `--rerun-gates` runs it anew).
// RUN-STOP-1: the claim records the tip it gates; a receive on a moved tip stops the live claim's wait-mode run
// (lib/waitMode.js stopRun, the STOPPED stale run line) and takes the claim over; on the same tip it still refuses.
// FIXUSER-5: a deferred quick gate still runs its register checks (FR-114, registerChecksOf: every command but the wide
// test pick), and a fresh red on a tip whose previous red failed on other test files only is load (FR-112, loadRed: the
// files rerun once; green defers to the batch gate, never a fix round).
//
// Used by: cli/merge.mjs (cmdReceive), cli/merge/receive.mjs, cli/merge/receiveRecord.mjs, cli/merge/mergeChecks.mjs.
// Tested in: __tests__/redteam/redOnBase-cli.test.ts, __tests__/redteam/secretAtReceive-cli.test.ts,
//   __tests__/catalogChecksFlow.test.ts, __tests__/redteam/controlFiles-cli.test.ts, __tests__/queueDoneCheck.test.ts,
//   __tests__/queueGateBroken.test.ts, __tests__/queueAttempt.test.ts, lib/__tests__/scopeNotes.test.ts,
//   __tests__/redteam/fixPlateau-cli.test.ts (RCV-1), lib/__tests__/receiveDedup.test.ts (RCV-DEDUP-1),
//   lib/__tests__/testRegression.test.ts (RG-1).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  a, BASE, CLI, CONFIG, die, edit, FOLDER, git, GIT_ROOT, L, MAIN_TREE, pulseCursor, read, require, TIME_LOG,
} from '../context.mjs';
import { controlWhere, gitLarge, gitShowAt, logTime, readTimeLog, syncAttempts } from '../tracks.mjs';
import { catalogRules, stackChoicesNow } from '../catalog.mjs';
import {
  brokenGate, doneCommandRed, ensureTrackWorktree, GE_MODE, receiveGates, runDoneCommand, stopOnMovedPin, tipFor, trackCwd, trackEvidenceQuery, trackGates,
  trackPlan, trackWordGates,
} from './evidence.mjs';

const AT = require('./lib/logic/attempt.js');
const DS = require('./lib/logic/pick.js'); // DELIVERY-STATE-1: markReceived
const GB = require('./lib/gitSurfaceBaseline.js');

/**
 * The commits receive counted on the branch, set by every path that records a delivery (also the red ones), so merge
 * never reads the count of an earlier round. Not known: none is kept, and merge falls back to the RESULT line's.
 */
export function recordCommits(o, gi) {
  if (Number.isInteger(gi?.commits)) o.received_commits = gi.commits;
  else delete o.received_commits;
}

/**
 * The gate and done command step of receive (cmdReceive, after the intake): the quick gates bound to the delivered tip,
 * then the done command. A red one does not return (a fix round, exit 1 or 8; an owner question, exit 8; tampered: the
 * owner's stop). Returns { gateCheck, recordAttempt, doneCheck } for the package and the record.
 */
export function receiveEvidence({ id, o0, scratch, branch, folder, attemptLog, trackFound, result, asked = null, reportText = '', trackReply = '', gi = null, pin = null, freshPackage = null, reportOnly = false }) {
  // RECEIVE-SNAPSHOT-1 (lib/receivePin.js): every check reads the tip receive pinned at its start, never the branch again.
  const tip = tipFor(branch, pin?.tip);
  // The quick gates bound to the delivered tip (receiveGates), BEFORE the done command and any reviewer: the track's own
  // claim is informational only. A PARTIAL track is known to be unfinished, so no gate runs for it.
  // gateEvidence.mode off (owner decision B2): a track that says gates=OK is taken at its word, nothing runs; without
  // that claim receive runs them as in own.
  // LOG-10: --rerun-gates runs the gates also where the track's word would be taken.
  const trackSaidGreen = GE_MODE === 'off' && !rerunGates() && /^ok$/i.test(String(result?.gates ?? '').trim()) && result?.status !== 'PARTIAL';
  // RCV-DEDUP-1: one receive per track at a time, claimed before anything runs (no worktree set-up, probe or gate), so a
  // second receive of the same id stops at once and names the live run to wait for.
  claimReceive(id);
  // The worktree list this step has read (evidence.mjs trackCwd), forgotten at each probe, wait and gate.
  const seen = { list: null };
  // FR-29: a branch no worktree holds gets one (git worktree add, prepare-track --continue) before anything runs on it.
  // CLW-2 (receive.mjs reportDelivery): a report delivery has no commits, so its tip is the base and no quick gate has
  // anything to check; the done command, the task's own definition of done, still runs below.
  if (result?.status !== 'PARTIAL' && ((!reportOnly && quickCommands(o0, branch, tip).length) || String(o0.done_when ?? '').trim()))
    ensureTrackWorktree(o0, { branch, scratch, tip, seen });
  if (reportOnly) console.log(`No quick gate for ${id}: a report delivery (no commits) has no code to check.`);
  else if (result?.gates != null && result.status !== 'PARTIAL' && !trackSaidGreen)
    console.log(`The track's RESULT gates=${result.gates} is self-reported (informational only; receive checks the tip itself).`);
  // RCV-1 (plans/reports/stops-2026-12-09.md, R3): a quick gate that would be wide (receiveChecks.wideProbe) is not run
  // here; the batch gate decides. Otherwise the gate runs in the receive lane: gateQueue.slots receive gates at a time.
  const partialGates = require('./lib/stuckSweep.js').partialGatesReceive({ result, reportText, trackReply, asked, trackFound, gi, tip: tip /* EX-S10: the pinned delivered tip */ });
  let gateCheck =
    reportOnly || (result?.status === 'PARTIAL' && !partialGates.run)
      ? { status: 'off' }
      : trackSaidGreen
        ? trackWordGates(branch, tip)
        : (redGateReused(o0, { branch, scratch, tip }) ?? wideGateDeferred(o0, { branch, tip, scratch, seen }) ?? receiveGatesLoadAware(o0, { branch, scratch, pin, tip, seen }));
  // A run that changed what runs at the next git command (or the evidence store) is the owner's decision: no red path,
  // no blocker, no fix round, no attempt closed. The rerun hits the drift stop while the hook is there, else runs again.
  if (gateCheck.tampered)
    die(GB.tamperedMessage({ what: 'the check run at receive', reason: gateCheck.tampered, ravenseat: CLI, again: `${CLI} receive ${id}` }));
  // RECEIVE-SNAPSHOT-1: a commit (or a new attempt or report) during the gate: nothing below is recorded for it.
  stopOnMovedPin(id, pin);
  // RCV-1 (R2): stopped only by its time budget (or its wait for a slot ran out) with no failing test: not red. The
  // package and the reviewers go on, no fix round is written, and the batch gate decides (receiveRecord says so).
  if (gateCheck.status === 'red') gateCheck = budgetStop(id, gateCheck) ?? gateCheck;
  const upgrade = partialGates.run ? partialGates.after(gateCheck) : null;
  if (upgrade?.upgrade) { result = upgrade.result; logTime(id, 'partial-gates-upgraded', upgrade.why); console.log(`UPGRADED ${id}: PARTIAL -> DONE (${upgrade.why}).`); } else if (upgrade) console.log(`${id} stays PARTIAL: ${upgrade.why}.`);
  const recordAttempt = (o, { gateRed = false, doneRed = false } = {}) => {
    if (!o.attempts?.length) return;
    syncAttempts(o, attemptLog);
    o.attempts = AT.recordReceive(o.attempts, {
      sha: gateCheck.record?.tip ?? tip,
      outcome: AT.receiveOutcome({ status: result?.status ?? null, gateRed, doneRed }),
      evidenceId: gateCheck.record?.evidence_id ?? null,
      now: new Date().toISOString(),
      report: trackFound.report?.path ?? null,
      handover: trackFound.handover?.path ?? null,
      usage: result?.client_usage ?? null,
    });
  };
  if (gateCheck.status === 'red') {
    // The gate cannot run (lib/gateBroken.js): a missing program on this machine is the owner's, not a fix round.
    const broken = brokenGate(o0, gateCheck);
    const { resolved: brokenResolved = false, ...brokenVerdict } = broken ?? {};
    freshPackage?.(); // AUD-B6-5: the package folder is replaced only by a step that records the delivery
    edit((queue) => {
      const o = queue.tasks.find((x) => x.id === id);
      stopOnMovedPin(id, pin, { task: o }); // RECEIVE-SNAPSHOT-1: again under the lock, before the first field is set
      if (o.status !== 'review') {
        const s = L.setStatus(o, 'review', new Date().toISOString());
        if (s.error) die(s.error);
      }
      if (result) o.result = result;
      recordCommits(o, gi);
      o.review_package = folder;
      DS.markReceived(o); // DELIVERY-STATE-1: a delivery from `deliver` is received now (red, but received)
      o.gate_check = gateCheck.record;
      if (trackFound.report) {
        o.report_received = trackFound.report.mtimeMs;
        o.report_seen = Math.max(Number(o.report_seen ?? 0), trackFound.report.mtimeMs);
      }
      o.t_receive ??= new Date().toISOString();
      L.openBlock(o, 'gate-red', { note: `quick gates red at receive (exit ${gateCheck.record.exit ?? '?'})` });
      if (broken) o.gate_broken = brokenVerdict;
      else delete o.gate_broken;
      if (broken && !brokenResolved) {
        // The same setup asks once: the question id carries the setup hash, so a second receive finds it registered.
        if (!queue.question?.[broken.question]) {
          const s = L.setQuestion(queue, require('./lib/gateBroken.js').question(o, brokenVerdict, { cli: CLI }));
          if (s.error.length) die(`Could not register the owner question: ${s.error.join('; ')}`);
        }
        if (!(o.waiting_on ?? []).includes(broken.question)) o.waiting_on = [...(o.waiting_on ?? []), broken.question];
        const ob = L.openBlock(o, 'owner-question', {
          note: broken.setup
            ? `the gate cannot run: the clean copy could not be set up (${broken.question})`
            : `the gate cannot run: ${broken.program} not found (${broken.question})`,
        });
        // registered: resolve closes the block when the owner answers (U2, audit P0-4.1). Only this setup's question: an
        // older one is forgotten with its setup, so it must not keep the block open.
        if (ob?.block) ob.block.registered = [broken.question];
      }
      recordAttempt(o, { gateRed: true });
      return o;
    });
    if (!o0.picked_by) pulseCursor(`receive ${id} gates red`);
    if (broken && !brokenResolved && broken.setup) {
      // The clean copy could not be set up (lib/gateClean.js): no gate command ran.
      console.log(
        `GATE CANNOT RUN: ${id}'s gate could not start in a clean copy of the commit (gates.runner clean): ${broken.setup}. ` +
          'A setup problem, so no fix round was started.\n' +
          `Owner question ${broken.question} registered (ravenseat question; blocker owner-question). Fix the setup (or list ` +
          `the file in gates.clean.include, or set gates.runner worktree), then ${CLI} receive ${id} again. A fix round ` +
          `anyway: ${CLI} resolve ${broken.question} --answer "…", then ${CLI} receive ${id}.`,
      );
      process.exit(8);
    }
    if (broken && !brokenResolved) {
      console.log(
        `GATE CANNOT RUN: ${id}'s quick gate ${broken.commands.map((c) => `\`${c}\``).join(', ')} needs \`${broken.program}\`, ` +
          'which is not found here, on the delivered tip and on the base. A setup problem, so no fix round was started.\n' +
          `Owner question ${broken.question} registered (ravenseat question; blocker owner-question). Install the tool or fix ` +
          `gates.quick, then ${CLI} receive ${id} again (a changed gates setup forgets this verdict). A fix round anyway: ` +
          `${CLI} resolve ${broken.question} --answer "…", then ${CLI} receive ${id}.`,
      );
      process.exit(8);
    }
    doneCommandRed(id, gateCheck.check, { scratch, what: 'quick gate run (ravenseat receive, on the delivered tip)' });
  }
  // The done command (lib/doneCheck.js), BEFORE any reviewer is started: a red one is not a delivery but a fix round.
  // A PARTIAL track is known to be unfinished (a context continuation), so the command is not run for it.
  const doneCheck = result?.status === 'PARTIAL' ? null : runDoneCommand(o0, { branch, scratch, step: 'receive', tip });
  if (doneCheck?.record.tampered)
    die(GB.tamperedMessage({ what: 'the done command', reason: doneCheck.record.tamper_reason, ravenseat: CLI, again: `${CLI} receive ${id}` }));
  // RECEIVE-SNAPSHOT-1: the done command ran on the pinned tip; a commit during it is a superseded receive.
  if (doneCheck) stopOnMovedPin(id, pin);
  if (doneCheck && !doneCheck.ok) {
    freshPackage?.(); // AUD-B6-5: as above
    edit((queue) => {
      const o = queue.tasks.find((x) => x.id === id);
      stopOnMovedPin(id, pin, { task: o }); // RECEIVE-SNAPSHOT-1: again under the lock
      if (o.status !== 'review') {
        const s = L.setStatus(o, 'review', new Date().toISOString());
        if (s.error) die(s.error);
      }
      if (result) o.result = result;
      recordCommits(o, gi);
      o.review_package = folder;
      DS.markReceived(o); // DELIVERY-STATE-1
      if (gateCheck.record) o.gate_check = gateCheck.record;
      o.done_check = doneCheck.record;
      // The report has been read: it is no longer a new delivery (the fix round's report is the next one).
      if (trackFound.report) {
        o.report_received = trackFound.report.mtimeMs;
        o.report_seen = Math.max(Number(o.report_seen ?? 0), trackFound.report.mtimeMs);
      }
      o.t_receive ??= new Date().toISOString();
      L.openBlock(o, 'gate-red', { note: `done command red at receive (exit ${doneCheck.run.exit ?? '?'})` });
      recordAttempt(o, { doneRed: true });
      return o;
    });
    if (!o0.picked_by) pulseCursor(`receive ${id} done command red`);
    doneCommandRed(id, doneCheck, { scratch });
  }
  unregisteredQuestionStop({ id, o0, gi, scratch, folder, trackFound, result, asked, recordAttempt, gateCheck, doneCheck, pin, freshPackage });
  return { gateCheck, recordAttempt, doneCheck, ...(upgrade?.upgrade ? { result } : {}) };
}

// ---- RCV-1: a gate stop that is not red, a wide gate deferred, receive gates in a lane ---------------------------------
// plans/reports/stops-2026-12-09.md, R2 and R3: on 09.12 five receive gates escalated to almost the whole suite, ran in
// parallel next to the tracks' own tests, and stopped on the 1800 s budget with no failing test. Receive called each one
// red: no review package, no reviewers, and a fix round at once (which never ran, and the plateau then counted).

/** The quick gate commands for this track, as receiveGates reads them (GL-6: evidence.mjs trackGates). */
function quickCommands(o, branch, tip = null) {
  return trackGates(o, { tip: tipFor(branch, tip) }).commands;
}

/**
 * LOG-10 (logic review 13.12): `receive --rerun-gates` has one meaning on every path: no earlier result is reused (not
 * ravenseat's own red run, redGateReused; not its green run, greenKnown and receiveGates reuse; not the track's word with
 * gateEvidence.mode off) and no automatic deferral (wideGateDeferred). The normal gate queue, lane and budget still
 * apply, and the new run records its result as any run does.
 */
const rerunGates = () => a.includes('--rerun-gates');

/** Does ravenseat's own green run on this tip and gate setup exist? Then receiveGates reuses it and runs nothing. */
function greenKnown(o, branch, pinned = null) {
  if (rerunGates()) return false;
  const GE = require('./lib/gateEvidence.js');
  const tip = tipFor(branch, pinned);
  if (!tip) return false;
  const trust = { setupHash: GE.setupHash(CONFIG.gates), legacy: false };
  return GE.latest(GE.readStore(GE.storeFile(FOLDER)).entries, { sha: tip, kinds: ['quick', 'full'], ...quickQuery(o, tip), ...trust })?.ok === true;
}

/**
 * GATE-PATHS-WIRE-1 (review 18.12 H3): the evidence query for this track's quick gates at `tip`: the pick's { cmd, paths }
 * rows and the track's changed files (evidence.mjs trackEvidenceQuery; null when unknown), so a row a --quick run skipped
 * for its paths counts only when the track touched none of them.
 */
function quickQuery(o, tip) {
  return trackEvidenceQuery(trackGates(o, { tip }), tip);
}

/**
 * R2: a red receive gate that was stopped only by its time budget, with no failing test (lib/baseHealth.js timeoutOnly
 * on this run's own evidence entry and its log, as merge reads it), or that never started because its wait for a gate
 * queue slot or the evidence lock ran out (gates.mjs NOT COMPLETED, exit 3, no evidence). Returns the gate check with
 * state `timeout` (record ok null: neither green nor red), or null when the run is a real red.
 */
function budgetStop(id, gateCheck) {
  // gateEvidence.mode off: merge reads only gate_check (mergeStop stops on ok === false) and runs no gate of its own, so
  // a record with ok null would merge with no gate verdict at all. There the old rule stays: a budget stop is red.
  if (!budgetStopApplies({ tampered: gateCheck.tampered, mode: GE_MODE })) return null;
  const BH = require('./lib/baseHealth.js');
  const rec = gateCheck.record ?? {};
  const log = String(gateCheck.log ?? '');
  let why = null;
  if (rec.evidence_id) {
    const GE = require('./lib/gateEvidence.js');
    const entry = GE.readStore(GE.storeFile(FOLDER)).entries.find((e) => e.id === rec.evidence_id) ?? null;
    const t = entry ? BH.timeoutOnly({ entry, log }) : null;
    if (t?.only) why = `${t.reason}${t.budgetSec ? ` (the time budget of ${t.budgetSec} s)` : ''}`;
  } else {
    why = waitGaveUp(gateCheck);
    // GATE-WAIT-1: no evidence entry exists for a wait that gave up, so receive writes its own (batch merge reads it).
    if (why) recordWaitGaveUp(id, gateCheck, why);
  }
  if (!why) return null;
  console.log(
    `GATE TIMEOUT: ${id}'s quick gates ${rec.evidence_id ? 'stopped at the time budget' : 'gave no verdict'} with no failing test: ${why}. That is neither green ` +
      'nor red, so no fix round is written; the review package and the reviewers go on.',
  );
  // LOG-10: the owner asked for a new run; say plainly that the gate queue or the budget gave none.
  if (rerunGates()) console.log(noNewGateLine(id, { ran: Boolean(rec.evidence_id), why }));
  return { ...gateCheck, status: 'timeout', record: { ...rec, ok: null, timed_out: true, state: 'timeout', reason: why } };
}

/** LOG-10: the line for a --rerun-gates that gave no verdict. `ran`: the gate ran into its budget; else `why` it never ran. Pure. */
export function noNewGateLine(id, { ran, why }) {
  return (
    `NO NEW GATE RESULT: --rerun-gates asked for a fresh run of ${id}'s quick gates, but ${ran ? 'the run stopped at its time budget' : why}, ` +
    `so no new verdict was recorded. Run ${CLI} receive ${id} --rerun-gates again when the machine is quieter.`
  );
}

/**
 * May budgetStop turn a red run into the state `timeout` at all? Not for a run that changed what runs (tampered), and
 * not with gateEvidence.mode off: merge reads only gate_check there, so a budget stop stays red (RCV-UNIT-1: the pure
 * core of the mode-off rule, unit tested).
 */
export function budgetStopApplies({ tampered = null, mode = null } = {}) {
  return !tampered && mode !== 'off';
}

/**
 * May wideGateDeferred defer at all? Only with a wideProbe command, outside gateEvidence.mode off (no batch gate or merge
 * run would decide there) and without --rerun-gates (RCV-UNIT-1: the pure core, unit tested).
 */
export function wideDeferAllowed({ wide = '', mode = null, rerun = false } = {}) {
  return !!wide && mode !== 'off' && !rerun;
}

/**
 * A gate run with no verdict: gates.mjs gave up its wait for a gate queue slot or the evidence lock, lost its hold, or a
 * command stopped itself on an overloaded machine (NOT COMPLETED, exit 3, no evidence, no failing test in the log). Returns the reason, or null for any
 * other run. Shared by receive (budgetStop) and merge (GQ-PRIO: NOT RUN there, never a fix round).
 */
export function waitGaveUp(gateCheck) {
  const rec = gateCheck?.record ?? {};
  const log = String(gateCheck?.log ?? '');
  if (rec.evidence_id || rec.exit !== 3 || !/^NOT COMPLETED:/m.test(log)) return null;
  if (require('./lib/baseHealth.js').failedTestSeen(log.split(/\r?\n/))) return null;
  // A command that stopped itself on an overloaded machine (cli/gates/overload.mjs overloadClosing) was no wait: its own words.
  const overload = /^NOT COMPLETED: (.* stopped itself on an overloaded machine .*?)(?:, \d+ not started after it)?; neither green nor red/m.exec(log);
  if (overload) return overload[1].slice(0, 400);
  return 'the run did not complete (its wait for a gate queue slot or the evidence lock ran out, or it lost its hold)';
}

/** The line a wide probe prints: `FULL` first, after an optional `name:` prefix (scripts/test-changed.mjs: `test:changed: FULL: <why>`). */
const WIDE_LINE = /^(?:[\w.-]+:\s*)*FULL\b/;
/**
 * The pick line, after the same optional prefixes: `<n> of <total> test files` (scripts/test-changed.mjs prints
 * `test:changed: 412 of 431 test files (...)`). Fix round 1 (M1): `--gate` picks with maxShare 1, so a change that
 * reaches a core file gives almost the whole suite as a pick and never a FULL line (the 09.12 case).
 */
const PICK_LINE = /^(?:[\w.-]+:\s*)*(\d+) of (\d+) test files\b/;
/** The share of the test files from which a pick counts as wide (receiveChecks.wideShare), as test-changed's FULL_SHARE. */
const WIDE_SHARE = 0.6;
/** The probe's time budget (seconds): it only plans, it runs no tests. */
const WIDE_PROBE_SEC = 120;
/** Lines of the probe's output kept: a --list prints one line per picked file AFTER the pick line, so 50 lost it. */
const WIDE_PROBE_LINES = 20_000;

/**
 * The line that makes the probe's answer wide, or null: a FULL line, or a pick line whose share of the test files is at
 * or above `share` (receiveChecks.wideShare, a number over 0 and at most 1; otherwise WIDE_SHARE). The first such line
 * counts; a narrow pick line, or no line at all, is not wide.
 */
export function wideLine(lines, share) {
  const min = typeof share === 'number' && share > 0 && share <= 1 ? share : WIDE_SHARE;
  for (const raw of lines ?? []) {
    const l = String(raw).trim();
    if (WIDE_LINE.test(l)) return l;
    const m = PICK_LINE.exec(l);
    if (m && Number(m[2]) > 0 && Number(m[1]) / Number(m[2]) >= min) return l;
  }
  return null;
}

/**
 * R3: would the quick gate be wide (escalated to most of the suite)? `receiveChecks.wideProbe` (a command, default
 * none = off) is asked in the track's worktree with the environment a quick gate command gets (QUEUE_GATE_BASE, the
 * fork point; QUEUE_GATE_RUN=evidence), through the same scrubbed spawn and git surface watch as the done command. A line
 * that starts with FULL, or a pick of `<n> of <total> test files` at or above receiveChecks.wideShare (wideLine), means
 * wide: receive skips the gate, records `deferred to batch gate`, and goes on to the package. Anything else (a narrow
 * pick, a probe that fails or times out) runs the gate as before. gateEvidence.mode off: never deferred (no batch gate or
 * merge run decides there). Returns the gate check, or null.
 * TEST-EFF-2 (Codex review 12.12): the probe and the base come from the track's plan (evidence.mjs trackPlan), the one the
 * gate run reads: with gates.byClass the probe is the class's own test command plus wideProbe's flags (K: --unit-only
 * --list), a class list with no such command (U: lint only) runs no probe, and QUEUE_GATE_BASE is the fix round's
 * reviewed base when the gate will use it. A narrow pick whose `estimate <n> s` line is over the class's budget
 * (receiveChecks.planBudgetSec, lib/gateClass.js planBudget) is deferred too: to the batch/pre-push gate, marked
 * `unverified: true`. Without gates.byClass the fixed wideProbe runs as before (the fallback).
 */
function wideGateDeferred(o, { branch, tip: pinned = null, scratch = null, seen = null }) {
  const wide = typeof CONFIG.receiveChecks?.wideProbe === 'string' ? CONFIG.receiveChecks.wideProbe.trim() : '';
  // gateEvidence.mode off: no batch gate or merge run would decide (merge reads only gate_check), so the gate runs here.
  // LOG-10: --rerun-gates asks for a run now, so nothing is deferred.
  if (!wideDeferAllowed({ wide, mode: GE_MODE, rerun: rerunGates() })) return null;
  const tip = tipFor(branch, pinned);
  const commands = quickCommands(o, branch, tip);
  if (!commands.length || greenKnown(o, branch, tip)) return null;
  const cwd = trackCwd(branch, tip, seen);
  // No worktree with the branch: receiveGates says so and stops.
  if (!tip || !cwd || !fs.existsSync(cwd)) return null;
  // TEST-EFF-2: the track's one plan (evidence.mjs trackPlan): the class's own probe, the gate's base and its budget.
  const plan = trackPlan(o, { tip, cwd });
  const probe = plan.probe.command;
  if (!probe) {
    console.log(`No test probe for ${o.id}: ${plan.probe.why}; the quick gate runs as usual.`);
    return null;
  }
  const base = plan.base;
  if (seen) seen.list = null; // the probe is a project command: the worktrees are read again after it
  const run = runInTrack(o, { command: probe, cwd, base, timeoutSec: WIDE_PROBE_SEC, tailLines: WIDE_PROBE_LINES, what: 'the wide gate probe run at receive' });
  if (!run.ok) {
    console.log(
      `NOTE wide gate probe (${o.id}): \`${probe}\` ${run.timedOut ? `took over ${WIDE_PROBE_SEC} s` : `exited ${run.exit ?? '?'}`}, ` +
        'so receive cannot tell; the quick gate runs as usual.',
    );
    return null;
  }
  const GC = require('./lib/gateClass.js');
  const estimate = GC.planEstimate(run.tail);
  const picked = (run.tail ?? []).map((l) => PICK_LINE.exec(String(l).trim())).find(Boolean);
  // OPT-3: the pick's makeup (unit, e2e, heavy) when the picker names it, so the lane choice reads real counts.
  if (estimate) plan.estimate = { ...estimate, files: picked ? Number(picked[1]) : null };
  const line = wideLine(run.tail, CONFIG.receiveChecks?.wideShare);
  if (line) {
    console.log(
      `GATE DEFERRED: ${o.id}'s quick gate would be wide (${line}), so receive does not run it: deferred to batch gate. ` +
        'The review package and the reviewers go on.',
    );
    const record = {
      ok: null, kind: 'quick', tip, at: new Date().toISOString(), ran: false, state: 'deferred', deferred: 'batch gate', reason: line,
      ...deferredSetup(commands),
    };
    return deferWithRegisterChecks(o, record, { commands, probe, cwd, base, tip, scratch });
  }
  // TEST-EFF-2: a narrow pick whose estimate is over the class's budget (receiveChecks.planBudgetSec; 298 of 654 files
  // ran 37 min yet passed as narrow) is not run here either: deferred to the batch/pre-push gate and marked UNVERIFIED.
  const over = GC.overBudget(plan.estimate, plan.budgetSec, plan.cls);
  if (!over) return null;
  console.log(
    `GATE DEFERRED (UNVERIFIED): ${o.id}'s quick gate plan is over its time budget (${over}; probe \`${probe}\`), so ` +
      'receive does not run it: deferred to the batch/pre-push gate, and the tip stays unverified until that gate runs. ' +
      'The review package and the reviewers go on.',
  );
  const record = {
    ok: null, kind: 'quick', tip, at: new Date().toISOString(), ran: false, state: 'deferred', deferred: 'batch/pre-push gate',
    unverified: true, reason: over, estimate_s: plan.estimate.seconds, budget_s: plan.budgetSec, class: plan.cls,
    ...deferredSetup(commands),
  };
  return deferWithRegisterChecks(o, record, { commands, probe, cwd, base, tip, scratch });
}

/**
 * Runs `command` in the track's worktree as receive's probe does: the scrubbed environment of track code (lib/gateEnv.js
 * drops every QUEUE_ name) plus the two a gate command gets, set here as gates.mjs sets them (never the caller's
 * values), the process guard and the git surface watch. A run that changed the git surface stops receive for the owner.
 * @returns {{ ok: boolean, exit: number|null, timedOut: boolean, durationSec: number, tail: string[] }}
 */
function runInTrack(o, { command, cwd, base = null, timeoutSec, tailLines, what }) {
  const DC = require('./lib/doneCheck.js');
  const GV = require('./lib/gateEnv.js');
  const TD = require('./lib/trackDiff.js');
  const env = {
    ...GV.trackCodeEnv(process.env, { storeFile: require('./lib/gateEvidence.js').storeFile(FOLDER), root: CONFIG.root }).env,
    [TD.GATE_RUN_ENV]: 'evidence',
    ...(base ? { QUEUE_GATE_BASE: base } : {}),
  };
  const spawn = (file, argsOrOptions, maybeOptions) =>
    Array.isArray(argsOrOptions) ? spawnSync(file, argsOrOptions, { ...maybeOptions, env }) : spawnSync(file, { ...argsOrOptions, env });
  const watch = GB.watch(FOLDER, cwd);
  const run = DC.runDoneWhen({ command, cwd, timeoutSec, tailLines, spawn, processGuard: { cfg: CONFIG, folder: FOLDER, kind: 'done', track: o.id } });
  const tampered = watch.finish();
  if (tampered) die(GB.tamperedMessage({ what, reason: tampered, ravenseat: CLI, again: `${CLI} receive ${o.id}` }));
  return run;
}

/** FIXUSER-5 (FR-114): the time budget of one register check run on a deferral (seconds). */
const REGISTER_CHECK_SEC = 300;

/**
 * FIXUSER-5 (FR-114): the quick gate commands a deferral still runs: every command of the track's list but the test pick
 * the probe judged wide (its program words, lib/gateClass.js programOf, as probeFor matched it); none when no command is
 * that pick (a fixed wideProbe without gates.byClass may plan something else). These are the cheap
 * register and lint checks (`npm run test:guards`): a missing sink register entry was caught only at merge, after the
 * reviewers. Pure.
 * @param {string[]} commands the track's quick gate commands
 * @param {string} probe the probe command that ran (plan.probe.command)
 */
export function registerChecksOf(commands, probe) {
  const GC = require('./lib/gateClass.js');
  const prog = GC.programOf(probe);
  const isPick = (c) => {
    const w = GC.words(c);
    return prog.length > 0 && w.length >= prog.length && prog.every((x, i) => w[i] === x);
  };
  const list = commandsOrEmpty(commands);
  // No command is the probed test pick (a fixed wideProbe apart from the gate list): which one is wide is not known, so
  // nothing runs here and the whole gate is deferred, as before.
  if (!list.some(isPick)) return [];
  return list.filter((c) => !isPick(c));
}

const commandsOrEmpty = (v) => (Array.isArray(v) ? v.filter((c) => typeof c === 'string' && c.trim()) : []);

/**
 * FIXUSER-5 (FR-114): a deferral still runs the register checks (registerChecksOf) in the track's worktree, one at a
 * time. The first red one is a red gate (the same fix round as any red quick gate, with its output in gates-<id>.md);
 * one stopped at its budget is said and left to the batch gate. All green, or none to run: the deferral is recorded
 * (recordDeferral) with `register_checks`, and the review package goes on.
 */
function deferWithRegisterChecks(o, record, { commands, probe, cwd, base, tip, scratch }) {
  const checks = registerChecksOf(commands, probe);
  const passed = [];
  for (const command of checks) {
    const run = runInTrack(o, {
      command, cwd, base, timeoutSec: REGISTER_CHECK_SEC, tailLines: require('./lib/doneCheck.js').doneCheckSetup(CONFIG).tailLines,
      what: 'a register check run at receive',
    });
    if (run.timedOut) {
      console.log(`NOTE register check (${o.id}): \`${command}\` took over ${REGISTER_CHECK_SEC} s; the batch gate runs it.`);
      continue;
    }
    if (run.ok) {
      passed.push(command);
      continue;
    }
    return registerCheckRed(o, { command, run, tip, scratch, record });
  }
  if (checks.length)
    console.log(`REGISTER CHECKS green for ${o.id} at ${String(tip).slice(0, 12)}: ${passed.map((c) => `\`${c}\``).join(', ') || 'none finished'}; the rest of the quick gate is deferred.`);
  const out = { ...record, ...(checks.length ? { register_checks: { commands: passed, ok: true } } : {}) };
  recordDeferral(o, out);
  return { status: 'deferred', record: out };
}

/** The red gate check of a register check that failed on a deferral (the shape receiveGates gives a red run). */
function registerCheckRed(o, { command, run, tip, scratch, record }) {
  const file = path.join(scratch ?? FOLDER, `gates-${o.id}.md`);
  const tail = run.tail ?? [];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    [
      `# Quick gates for ${o.id} at ${String(tip).slice(0, 12)}: RED (exit ${run.exit ?? '?'})`,
      '',
      `- Commands: \`${command}\``,
      `- A register check run at receive; the rest of the quick gate was deferred (${record.deferred}: ${record.reason})`,
      '',
      `The last ${tail.length} line(s) of the output:`,
      '',
      '~~~~',
      ...tail,
      '~~~~',
      '',
    ].join('\n'),
  );
  console.log(
    `REGISTER CHECK RED: ${o.id}'s \`${command}\` failed (exit ${run.exit ?? '?'}) at ${String(tip).slice(0, 12)}. The wide ` +
      'test pick is deferred, but a register check is cheap and red here, so this is a red gate.',
  );
  return {
    status: 'red',
    record: {
      ok: false, kind: 'quick', tip, at: new Date().toISOString(), ran: true, exit: run.exit ?? null, file,
      register_checks: { commands: [command], ok: false }, deferred_rest: record.deferred,
    },
    check: { run: { tail, exit: run.exit ?? null }, file },
    log: tail.join('\n'),
    commands: [command],
  };
}

/**
 * DEFER-MERGE-1: the gate setup a deferral was made under (the gate setup hash and the track's command list), so
 * `ravenseat merge` honours it only for the same tip and the same setup (mergeChecks.mjs mergeDeferred).
 */
function deferredSetup(commands) {
  return { setup_hash: require('./lib/gateEvidence.js').setupHash(CONFIG.gates), commands: [...commands] };
}

/**
 * DEFER-MERGE-1 r1 (security review M1): the deferral also goes into ravenseat's own evidence store, because merge
 * must not trust gate_check in queue.json (a file a track can write). Kind "deferred" is in no gate kind list, and the
 * entry has no `setup_hash` (the setup is in `gate_setup`) and no `track`, so latest, verdict, trusted readers and the
 * tamper check never see it, as with a done entry. Not written: merge finds no record and runs the gate (safe side).
 */
export function recordDeferral(o, record, io = {}) {
  const GE = require('./lib/gateEvidence.js');
  // RCV-UNIT-1: the store write and the time log row can be handed in, so a unit test drives both outcomes.
  const append = io.append ?? ((entry) => GE.append(GE.storeFile(FOLDER), entry, { waitMs: GE.lockWaitMs(CONFIG) }));
  const logRow = io.logRow ?? ((row) => require('./lib/timeLogRows.js').logLayer(TIME_LOG, row));
  const say = io.say ?? console.log;
  const e = {
    id: `def-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 10)}`,
    time: record.at, by: 'receive', writer: GE.WRITER, sha: record.tip, kind: 'deferred', state: 'deferred', ok: null,
    ran: false, task: String(o.id), gate_setup: record.setup_hash, commands: [...record.commands],
    deferred: record.deferred, reason: String(record.reason ?? ''),
    // FIXUSER-5 fix round 3 (L1): a load deferral names the one red entry it answers (the run just before it), so batch
    // and solo merge can let it stand over exactly that red and no other (lib/batchMerge.js receiveWaived, WIRE).
    ...(record.supersedes ? { supersedes: String(record.supersedes), load_files: [...(record.load_files ?? [])] } : {}),
  };
  if (!append(e)) {
    say(`NOTE: the deferral of ${o.id}'s quick gate could not be recorded in the evidence store; merge will run the gate.`);
    return false;
  }
  // GATE-COUNT-2: the deferral layer acted with no gates.mjs run, so it gets its own time log row (measurement only).
  // Only once the store holds the deferral (review L1): a failed append means merge runs the gate, so nothing was deferred.
  logRow({
    layer: 'deferral', source: 'receive', track: String(o.id), sha: record.tip, reason: `deferred to ${record.deferred}`,
  });
  return true;
}

/** The longest recordWaitGaveUp waits for the evidence lock (GATE-WAIT-1 light review L1). */
const WAIT_GAVE_UP_APPEND_MS = 5_000;

/**
 * GATE-WAIT-1: a receive gate whose wait for a gate queue slot or the evidence lock gave up (waitGaveUp) leaves no
 * evidence entry, and batch merge reads waivers only from the store (lib/batchMerge.js receiveWaived, B2). So receive
 * writes one, as recordDeferral does: kind "wait-gave-up" is in no gate kind list and the entry has no `setup_hash` and
 * no `track`, so latest, verdict and the trusted readers never see it; lib/batchMerge.js standingWaitGaveUp reads it
 * (this task, tip, gate setup and command list, while no newer trusted run on the tip decides). Not written (no tip, no
 * commands, the store locked): the batch finds no waiver and the task merges solo, where the gate runs (safe side).
 */
export function recordWaitGaveUp(id, gateCheck, why, io = {}) {
  const tip = gateCheck?.record?.tip;
  const commands = Array.isArray(gateCheck?.commands) ? gateCheck.commands : [];
  if (!tip || !commands.length) return null;
  const GE = require('./lib/gateEvidence.js');
  const BM = require('./lib/batchMerge.js');
  const e = {
    id: `wgu-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 10)}`,
    time: new Date().toISOString(), by: 'receive', writer: GE.WRITER, sha: tip, kind: BM.WAIT_GAVE_UP_KIND, state: 'timeout',
    ok: null, ran: false, task: String(id), gate_setup: GE.setupHash(CONFIG.gates), commands: [...commands], reason: String(why),
  };
  // GATE-WAIT-1 light review L1: the wait that gave up may have been for this same evidence lock, so a second full
  // lockWaitMs would stall receive again for a write that likely fails too. A short wait; missing, merge runs the gate.
  const waitMs = Math.min(GE.lockWaitMs(CONFIG), WAIT_GAVE_UP_APPEND_MS);
  // RCV-UNIT-1: the store write can be handed in (a unit test reads the entry and drives a refused write).
  const append = io.append ?? ((entry, opts) => GE.append(GE.storeFile(FOLDER), entry, opts));
  if (!append(e, { waitMs })) {
    (io.say ?? console.log)(`NOTE: ${id}'s gate wait that gave up could not be recorded in the evidence store; merge will run the gate.`);
    return null;
  }
  return e;
}

/** The receive lane: a folder of its own in the gate queue's root, so it never meets the slots gates.mjs takes. */
const RECEIVE_LANE = 'receive';
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));

/**
 * R3 (and R7): gateQueue.slots receive gates at a time on the machine (1 by default). A heavy gate waits for a gate
 * queue slot inside gates.mjs only when the LAST run of its kind was slow (lib/gateQueue.js needsSlot), and the tracks'
 * own quick runs are fast, so on 09.12 five receive gates ran at once. Receive now takes a place in the receive lane
 * before its gate runs (and not when ravenseat's own green run on the tip is reused), waits in line while every place
 * is held, and gives it back when the gate is done (or the process ends). The wait counts against no gate budget: the
 * gate starts after it.
 * FR-81 / FR-66 (RCV-LOCK): the lane has gateQueue.slots places (1 by default), read again on every try, so raising it
 * lets receives run side by side; the gate queue itself still decides who runs a heavy gate.
 * Every wait ends (gateQueue.maxWaitMin, default 30): then nothing ran, no status changed, and receive exits 1 with one
 * NOT RECEIVED line (FR-66: it once ended with exit 0, which read as success), so the delivery stays unreceived and the
 * pulse lists it again. gateQueue.enabled false (or QUEUE_GATE_QUEUE=off): no lane. A lane folder that cannot be used:
 * one NOTE, and the gate runs without it.
 */
/**
 * HF-8 (RCV-DEDUP-1): one receive per track at a time. A claim file `<lane>/claims/<project>--<id>.json` is created
 * exclusively (pid, time) before the lane wait; a second receive of the same id while the first one's process lives
 * stops at once with one line naming it, instead of queueing a duplicate gate behind it (FR-87: the stuck sweep and the
 * orchestrator both started one). A claim whose process is gone is taken over. Removed when the process ends.
 * HF-8b: the claim lives in the data folder (also with the gate queue off, and also when a green run is reused), and
 * the holder is judged by lib/pidIdentity.js holderAlive with its start time, so a pid Windows reuses after a restart
 * never holds the claim. A dead claim is removed only while it is still the one that was read.
 * LOG-6 (logic review 13.12): receiveIntake takes the claim before its first write to the package folder (rev-<id> is
 * removed and made again there), so a refused second receive leaves the live receive's package untouched. A second call
 * in the same process (receiveEvidence) keeps the claim it already holds.
 */
const claimedHere = new Set();
const refusedNoted = new Set();

/**
 * The one NOTE of a receive that goes on without its claim, whatever kept it from one: the claim could not be `read` (the
 * default), `written`, `made` (its folder) or `taken` (every try was used up).
 */
export const unclaimedNote = (id, { file, code, what = 'read' }) =>
  `NOTE: ${id}'s receive claim could not be ${what} (${code}): ${file}. This receive goes on without a claim, so ` +
  `another receive of ${id} may be running at the same time.`;

export function claimReceive(id, { tip: pinned = null } = {}) {
  if (claimedHere.has(String(id))) return;
  const dir = path.join(FOLDER, 'receive-claims');
  const project = String(CONFIG.projectName ?? path.basename(GIT_ROOT)).replace(/[^\w.-]+/g, '_');
  const file = path.join(dir, `${project}--${String(id).replace(/[^\w.-]+/g, '_')}.json`);
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  // RUN-STOP-1: the tip this receive gates, so a later receive on a moved tip can tell the claim is stale.
  const tip = pinned ?? claimTip(id);
  const body = JSON.stringify({ pid: process.pid, id, started, at: new Date().toISOString(), tip });
  const alive = (held) => require('./lib/pidIdentity.js').holderAlive({ pid: held.pid, started: held.started ?? null });
  // Once per receive: receiveEvidence claims again, and may get the claim then.
  const onRefused = (why) => {
    if (refusedNoted.has(String(id))) return;
    refusedNoted.add(String(id));
    console.log(unclaimedNote(id, why));
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    onRefused({ file: dir, code: e?.code ?? 'unknown', what: 'made' });
    return; // the receive goes on as before
  }
  claimFile(file, body, {
    alive,
    onClaimed: () => {
      claimedHere.add(String(id));
      process.on('exit', () => {
        try {
          if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.rmSync(file, { force: true });
        } catch {
          // error-ignored: the claim is gone already
        }
      });
    },
    // RUN-STOP-1: the live holder gates another tip than the branch has now: its wait-mode run is stopped (the STOPPED
    // line), and once the holder is gone its claim is taken over. The same tip, an older claim without a tip, or a
    // foreground holder with no run to stop: refused as before.
    onLive: (held) => {
      if (staleClaimStopped(id, held, tip, alive)) return true;
      return alreadyReceiving(id, held);
    },
    onRefused,
  });
}

/** The number of times claimFile tries to take a claim before the receive goes on unclaimed. */
export const CLAIM_TRIES = 3;
/** The number of reads of a claim the disk refuses to read before the receive goes on unclaimed, with one NOTE. */
export const REFUSED_TRIES = 10;
/** An unreadable claim older than this (ms) was left by a receive that died before it wrote it: it is taken over. */
export const UNREADABLE_STALE_MS = 30_000;

/**
 * The claim loop of claimReceive (AUD-B6-5, verify-B 3.4), with its effects passed in so it is tested without a
 * process. Up to CLAIM_TRIES times: create `file` exclusively with `body` (claimed: onClaimed, 'claimed'); else read the
 * claim there. A live holder of another pid: onLive(held), which refuses the receive (die), or returns true once it
 * stopped a stale run and the holder is gone (its claim is then taken over as a dead one's). A dead holder: the claim is removed, only while the file is still the one read (another
 * taker may have won), and taken on the next try. An unreadable claim (empty, half written, not JSON, no pid) younger
 * than UNREADABLE_STALE_MS is never removed: a receive that has just created its claim may not have written it yet, so
 * deleting it let two receives run. It is read again after a short wait (`wait(ms)`). An older one (`age(file)` in ms)
 * was left by a receive killed before its write: it is removed and taken over like a dead holder's. One the disk refuses to
 * read (EBUSY, EPERM, EMFILE) may be a live receive's, so it is retried (REFUSED_TRIES, not counted in `tries`) and never
 * removed at any age; still refused: onRefused({ file, code }), so the caller names it (merge's receiveRunningStop does
 * too). So does a claim that cannot be written, and one still not taken after the last try (`what`: unclaimedNote): the
 * receive goes on unclaimed, as before.
 * @returns {'claimed'|'unclaimed'}
 */
export function claimFile(file, body, { alive, onClaimed = () => {}, onLive = () => false, onRefused = () => {}, read = (f) => fs.readFileSync(f, 'utf8'), wait = sleepSync, tries = CLAIM_TRIES, age = (f) => Date.now() - fs.statSync(f).mtimeMs, lockAge = (f) => Date.now() - fs.statSync(f).mtimeMs, lockWrite = (f, text) => fs.writeFileSync(f, text, { flag: 'wx' }) } = {}) {
  const takeover = { lockAge, lockWrite };
  let refusals = 0;
  for (let i = 0; i < tries; i++) {
    try {
      fs.writeFileSync(file, body, { flag: 'wx' });
      onClaimed();
      return 'claimed';
    } catch (e) {
      if (e?.code !== 'EEXIST') {
        onRefused({ file, code: e?.code ?? 'unknown', what: 'written' });
        return 'unclaimed'; // a claim that cannot be written does not stop the receive
      }
    }
    let raw = null;
    let held = null;
    try {
      raw = read(file);
      held = JSON.parse(raw);
    } catch (e) {
      // A claim removed since the write failed: the next exclusive write decides.
      if (e?.code === 'ENOENT') continue;
      if (raw === null) {
        // The disk refused the read (EBUSY, EPERM, EMFILE): the claim may be a live one, so its age is not asked. It has
        // its own, longer count (about 1.1 s in all), so a short lock on the file does not let a second receive run.
        refusals++;
        if (refusals >= REFUSED_TRIES) {
          onRefused({ file, code: e?.code ?? 'unknown' });
          return 'unclaimed';
        }
        wait(Math.min(25 * refusals, 200));
        i--;
        continue;
      }
      held = null;
    }
    if (!held || typeof held !== 'object' || !Number.isInteger(held.pid)) {
      // Unreadable and older than UNREADABLE_STALE_MS (autonomi-RV6, review security L2): a receive killed between the
      // exclusive open and the write left it, and nothing else removes it, so it would turn the one-receive rule off for
      // this id for good. A live receive writes its claim in the same call that creates it, so it is never this old. It
      // is removed only while it is still the one read, and taken on the next try. A younger one: retried, never deleted.
      let old = false;
      try {
        old = age(file) > UNREADABLE_STALE_MS;
      } catch {
        old = false; // error-ignored: gone or unreadable stat; the next try decides
      }
      if (old) {
        if (takeOverIfSame(file, raw, read, takeover) === 'busy' && i < tries - 1) wait(25 * (i + 1));
        continue;
      }
      if (i < tries - 1) wait(25 * (i + 1));
      continue;
    }
    // onLive true: the holder is gone now (its stale run was stopped), so its claim is taken over below.
    if (held.pid !== process.pid && alive(held) && !onLive(held)) continue;
    // A dead holder: take the claim over, but only while the file is still the one read (another taker may have won).
    if (takeOverIfSame(file, raw, read, takeover) === 'busy' && i < tries - 1) wait(25 * (i + 1));
  }
  onRefused({ file, code: `${tries} tries`, what: 'taken' });
  return 'unclaimed';
}

/** A takeover lock (`<claim>.takeover`) older than this (ms) was left by a taker killed inside it: it is removed. */
export const TAKEOVER_LOCK_STALE_MS = 30_000;

/**
 * Removes the claim `file` only when it is still the claim `raw` that was read (autonomi-RV8 and RV9, review security
 * L1/L2). A read-then-delete let a second taker delete the fresh claim the first one wrote between that read and the
 * delete, so two receives ran; moving the claim aside to compare it hid a live claim for a moment, and a lost put-back
 * then let two receives run as well. Here every taker first takes the takeover lock `<file>.takeover` (an exclusive
 * write, so one taker at a time), then reads the claim again and deletes it only when it is still the one read. The
 * claim itself is never moved, so a live claim is never hidden and never needs putting back. Only a taker deletes a
 * claim of another pid, and a new claim is only written with an exclusive write while no claim exists, so the claim
 * cannot change between that read and the delete. A lock older than TAKEOVER_LOCK_STALE_MS (a taker killed inside it)
 * is removed, and the next try takes it. A claim the disk refuses to read under the lock is kept: it may be a live one.
 * @returns {'done'|'busy'} busy: another taker holds the lock, so the caller waits before its next try. Never throws.
 */
function takeOverIfSame(file, raw, read, { lockAge, lockWrite }) {
  const lock = `${file}.takeover`;
  try {
    lockWrite(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  } catch (e) {
    if (e?.code !== 'EEXIST') return 'done'; // error-ignored: no lock can be written, so nothing is deleted; the next try decides
    try {
      if (lockAge(lock) > TAKEOVER_LOCK_STALE_MS) fs.rmSync(lock, { force: true });
    } catch {
      // error-ignored: the lock is gone already or its age cannot be read; the next try decides
    }
    return 'busy';
  }
  try {
    if (read(file) === raw) fs.rmSync(file, { force: true });
  } catch {
    // error-ignored: the claim is gone, or could not be read or removed; the next exclusive write decides
  } finally {
    try {
      fs.rmSync(lock, { force: true });
    } catch {
      // error-ignored: a leftover lock is removed once it is older than TAKEOVER_LOCK_STALE_MS
    }
  }
  return 'done';
}

/** RCV-DEDUP-1: a live receive of the same id holds the claim, so this one stops with the line that names it. */
function alreadyReceiving(id, held) {
  // The live run's own --wait line (the oldest wait-mode receive run of this id that is not this process's own runner);
  // a receive in another session's foreground has no run to attach to.
  const run = liveReceiveRun(id);
  die(
    `ALREADY RECEIVING: ${id} is being received by pid ${held.pid} since ${held.at ?? '?'}` +
      (run
        ? ` (run ${run.id}, started ${run.started}); this second receive starts no gate, so the same gate does not ` +
          `run twice. Next: ${CLI} receive --wait ${run.id}`
        : '; that receive runs in the foreground of another session (no wait-mode run to attach to), and this ' +
          `second receive starts no gate, so the same gate does not run twice. Run ${CLI} receive ${id} again ` +
          'once it has ended.') +
      ' Nothing changed.',
    1,
  );
}

/** RUN-STOP-1: the tip of the task's branch now (the task's branch, else <branchPrefix><id>), or null. Never throws. */
function claimTip(id) {
  try {
    const task = read().tasks.find((x) => x.id === id);
    const branch = task?.branch ?? `${CONFIG.branchPrefix ?? 'queue/'}${id}`;
    return git(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]) || null;
  } catch {
    return null; // error-ignored: no tip, the claim is judged as before
  }
}

/** How long a receive waits for the holder of a stale claim to be gone after its run was stopped. */
const STALE_HOLDER_GONE_MS = 10_000;

/**
 * RUN-STOP-1: is the live claim `held` stale (it gates another tip than `tip`), and is it gone now? Stops the holder's
 * live wait-mode receive run (lib/waitMode.js stopRun, with the STOPPED stale run line) and waits for the holder's pid
 * to end. False (the refusal stays) on the same tip, a claim without a tip, no tip now, no run to stop, or a holder
 * that is still alive after STALE_HOLDER_GONE_MS.
 */
function staleClaimStopped(id, held, tip, alive) {
  if (!held?.tip || !tip || held.tip === tip) return false;
  const W = require('./lib/waitMode.js');
  // KS-S26 (review security#2 L1): only the stale holder's own run, the one whose recorded tips hold the tip the claim
  // gates. Another live receive run of the same id (another tip, or one from before RUN-STOP-1 with no tips) is never
  // stopped here; the refusal stays.
  const gatesHeldTip = (runId) => {
    const tips = W.runState(W.runsFolder(FOLDER), runId).meta?.tips;
    return Array.isArray(tips) && tips.includes(held.tip);
  };
  const run = liveReceiveRun(id, { match: gatesHeldTip });
  if (!run) return false;
  const r = W.stopRun({ folder: W.runsFolder(FOLDER), id: run.id, reason: `superseded: tip is now ${tip.slice(0, 12)}` });
  if (r.survived) console.log(W.survivedLine(r, run.id));
  if (!r.stopped && r.already !== 'stopped') return false;
  if (r.stopped) console.log(W.staleLine({ id: run.id, old: String(held.tip).slice(0, 12), now: tip.slice(0, 12) }));
  const until = Date.now() + STALE_HOLDER_GONE_MS;
  while (alive(held) && Date.now() < until) sleepSync(100);
  return !alive(held);
}

/**
 * RCV-DEDUP-1: the live wait-mode receive run of `id` (lib/pulseRuns.js runFacts: a running `receive` run whose
 * arguments name the id), the oldest first, leaving out this process's own run. GEMINI-P2-1: its own run is the id the
 * runner hands down (lib/waitMode.js RUN_ENV); the parent pid (the pid in `<run>.pid`) is only the fallback for a run
 * started by an older version, since an extra process between runner and receive (a shell on Windows, the tree guard)
 * breaks that match. { id, started } or null (none, or the runs folder cannot be read). `match(runId)`, when given,
 * keeps only the runs it says yes to (staleClaimStopped: the stale holder's own run).
 */
function liveReceiveRun(id, { match = null } = {}) {
  try {
    const W = require('./lib/waitMode.js');
    const folder = W.runsFolder(FOLDER);
    const ownRun = String(process.env[W.RUN_ENV] ?? '').trim() || null;
    const isOwn = (runId) => (ownRun ? runId === ownRun : runnerPid(runId) === process.ppid);
    const now = Date.now();
    const runnerPid = (runId) => {
      try {
        return Number(fs.readFileSync(path.join(folder, `${runId}.pid`), 'utf8').trim());
      } catch {
        return NaN;
      }
    };
    const runs = require('./lib/pulseRuns.js')
      .runFacts(FOLDER, now)
      .filter((r) => r.command === 'receive' && (r.args ?? []).map(String).includes(String(id)) && !isOwn(r.id) && (!match || match(r.id)))
      .sort((x, y) => (y.ageMs ?? 0) - (x.ageMs ?? 0));
    if (!runs.length) return null;
    const r = runs[0];
    const started = Number.isFinite(r.ageMs) ? `${new Date(now - r.ageMs).toISOString().slice(0, 19).replace('T', ' ')} UTC` : 'at an unknown time';
    return { id: r.id, started };
  } catch {
    return null; // error-ignored: no run to name; the stop line says so
  }
}

/** RCV-DEDUP-1: how much older than its evidence entry a receive gate log may be (a gate run is capped well under it). */
const RED_LOG_BEFORE_MS = 4 * 3600_000;
/** RCV-DEDUP-1: how much newer: the log is written during the run, the entry when it ends; a later run rewrites it. */
const RED_LOG_AFTER_MS = 2 * 60_000;

/**
 * RCV-DEDUP-1 (FR-87): ravenseat's own RED quick run on exactly this tip and gate setup is not run again. Receive gives
 * the stored result as if it had just run: the same red gate check (record, tail, log), so the same NOT DONE text, the
 * same "gate cannot run" verdict and the same fix round follow, with one line naming the reused run (sha, time).
 * `--rerun-gates` runs the gates anyway (a flaky suspicion). Reused only when the stored run is a real red (not
 * tampered, not stopped by its time budget: those run again as before) and this task's receive gate log of that run is
 * still there (gates-receive-<id>.log in the scratchpad, written within the run's window), since the fix brief and the
 * broken-gate verdict read it. Returns the gate check, or null (the gates run as before).
 */
function redGateReused(o, { branch, scratch, tip: pinned = null }) {
  if (rerunGates()) return null;
  const tip = tipFor(branch, pinned);
  const commands = quickCommands(o, branch, tip);
  if (!commands.length) return null;
  if (!tip) return null;
  const GE = require('./lib/gateEvidence.js');
  const trust = { setupHash: GE.setupHash(CONFIG.gates), legacy: false };
  const known = GE.latest(GE.readStore(GE.storeFile(FOLDER)).entries, { sha: tip, kinds: ['quick', 'full'], ...quickQuery(o, tip), ...trust });
  if (!known || known.ok !== false || known.kind !== 'quick' || known.tampered || known.timed_out) return null;
  const folder = scratch ?? FOLDER;
  const text = redRunLog(o, known, folder);
  if (text == null) {
    console.log(
      `Gates red at ${String(tip).slice(0, 12)} before (ravenseat's own run at ${known.time}), but that run's log is gone, ` +
        'so receive runs the quick gates again.',
    );
    return null;
  }
  const DC = require('./lib/doneCheck.js');
  const tail = DC.tailOf(text, DC.doneCheckSetup(CONFIG).tailLines);
  const file = path.join(folder, `gates-${o.id}.md`);
  fs.writeFileSync(
    file,
    [
      `# Quick gates for ${o.id} at ${String(tip).slice(0, 12)}: RED (exit ${known.exit ?? '?'})`,
      '',
      `- Commands: ${commands.map((c) => `\`${c}\``).join(', ')}`,
      `- Reused: ravenseat's own run at ${known.time} on this commit (not run again; ${CLI} receive ${o.id} --rerun-gates runs it anew)`,
      '',
      `The last ${tail.length} line(s) of the output:`,
      '',
      '~~~~',
      ...tail,
      '~~~~',
      '',
    ].join('\n'),
  );
  console.log(
    `Gates RED at ${String(tip).slice(0, 12)} (exit ${known.exit ?? '?'}): reused ravenseat's own red run at ${known.time} on ` +
      `this commit and gate setup; not run again (${CLI} receive ${o.id} --rerun-gates runs it anew).`,
  );
  return {
    status: 'red',
    record: {
      ok: false, kind: 'quick', tip, at: new Date().toISOString(), ran: false, reused: true, exit: known.exit ?? null, file,
      evidence_at: known.time, evidence_id: known.id,
    },
    check: { run: { tail, exit: known.exit ?? null }, file },
    log: text,
    commands,
  };
}

/**
 * The receive gate log of ravenseat's own red run `known` (gates-receive-<id>.log, written within the run's window), or
 * null. GEMINI-P2-1: the red run may have written its log in another scratchpad (a receive without --scratchpad, then one
 * with another): this receive's scratchpad first, then the task's saved one, then the queue folder (as merge.mjs
 * receivePick looks).
 */
function redRunLog(o, known, folder) {
  const roots = [...new Set([folder, o.scratchpad ? path.resolve(o.scratchpad) : null, FOLDER].filter(Boolean).map((d) => path.resolve(d)))];
  const at = Date.parse(known.time);
  for (const root of roots) {
    try {
      const logFile = path.join(root, `gates-receive-${o.id}.log`);
      const mtime = fs.statSync(logFile).mtimeMs;
      if (Number.isFinite(at) && mtime >= at - RED_LOG_BEFORE_MS && mtime <= at + RED_LOG_AFTER_MS) return fs.readFileSync(logFile, 'utf8');
    } catch {
      // error-ignored: no log in this folder, the next one is looked at
    }
  }
  return null;
}

// ---- FIXUSER-5 (FR-112, FR-55): load is not code ---------------------------------------------------------------------
// Under load a receive gate failed on one test file, and its rerun on the same commit on another, each passing alone; each
// red wrote a fix round, and the unmoved tip then raised a plateau question. A fresh red run on a tip whose previous red
// run of ravenseat's own failed on other test files only (lib/trackFlaky.js loadRedVerdict) reruns those files once
// (fileRerunCommand, fileOutcome, bound to the same clean commit). Green: load, not code. The verdict goes to the batch
// gate as a deferral (recordDeferral), so no fix round is written and no plateau counts it. A file red in both runs, a
// red rerun, unknown files or no file rerun command: the red stands as before.

/** The time budget of the load rerun of the failing files (seconds). */
const LOAD_RERUN_SEC = 300;

/** The failing test files of ravenseat's own previous red quick run on `tip`, read before a new run replaces its log. */
function priorRedFiles(o, { branch, scratch, tip }) {
  if (!tip || GE_MODE === 'off') return null;
  const commands = quickCommands(o, branch, tip);
  if (!commands.length) return null;
  const GE = require('./lib/gateEvidence.js');
  const trust = { setupHash: GE.setupHash(CONFIG.gates), legacy: false };
  const known = GE.latest(GE.readStore(GE.storeFile(FOLDER)).entries, { sha: tip, kinds: ['quick'], ...quickQuery(o, tip), ...trust });
  if (!known || known.ok !== false || known.tampered || known.timed_out) return null;
  const text = redRunLog(o, known, scratch ?? FOLDER);
  // GATE-LOWS-S24-1: the run's gate commands, so a forged header for a command the run does not have reads as unknown.
  return text == null ? null : require('./lib/trackFlaky.js').logFailingFiles(text, { commands });
}

/** receiveGatesInLane, with the load check on a red run (see the block above). */
function receiveGatesLoadAware(o, { branch, scratch, pin = null, tip, seen = null }) {
  const before = priorRedFiles(o, { branch, scratch, tip });
  const check = receiveGatesInLane(o, { branch, scratch, pin, seen });
  if (check?.status !== 'red' || check.tampered || !before) return check;
  return loadRed(o, check, before, { branch, tip }) ?? check;
}

/** The deferral of a load red (the files passed on their rerun), or null: the red stands. */
function loadRed(o, check, before, { branch, tip }) {
  const TF = require('./lib/trackFlaky.js');
  const commands = quickCommands(o, branch, tip);
  const now = TF.logFailingFiles(String(check.log ?? ''), { commands });
  // L1: the red entry this run wrote; the deferral names it, and only a deferral that names it stands over it.
  const redId = check.record?.evidence_id ?? null;
  if (!redId) return null;
  const v = TF.loadRedVerdict({ before: { sha: tip, files: before }, now: { sha: tip, files: now } });
  if (!v.load) {
    if (now) console.log(`Not load: ${v.reason}; the red stands.`);
    return null;
  }
  const cwd = trackCwd(branch, tip);
  if (!cwd || !fs.existsSync(cwd)) return null;
  const readFile = (rel) => {
    try {
      return fs.readFileSync(path.join(cwd, rel), 'utf8');
    } catch {
      return null; // error-ignored: no such file, so no declared wrapper
    }
  };
  let scripts = null;
  try {
    scripts = JSON.parse(readFile('package.json') ?? 'null')?.scripts ?? null;
  } catch {
    scripts = null; // error-ignored: no package scripts, so only a plain vitest command qualifies
  }
  const fileCfg = TF.fileSetup(CONFIG);
  const command = commands.find((c) => TF.fileRerunCommand(c, v.files, scripts, readFile));
  if (!fileCfg.enabled || !command || v.files.length > fileCfg.maxFiles) {
    console.log(`Maybe load (${v.reason}), but the failing files cannot be rerun alone here; the red stands.`);
    return null;
  }
  const rerun = TF.fileRerunCommand(command, v.files, scripts, readFile);
  const plan = trackPlan(o, { tip, cwd });
  const run = runInTrack(o, { command: rerun, cwd, base: plan.base, timeoutSec: LOAD_RERUN_SEC, tailLines: WIDE_PROBE_LINES, what: 'the load rerun at receive' });
  const g = (...args) => spawnSync('git', ['-c', 'core.quotepath=off', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  const head = g('rev-parse', 'HEAD');
  const status = g('status', '--porcelain', '--untracked-files=no');
  const after = { sha: head.status === 0 ? head.stdout.trim() : null, clean: status.status === 0 ? !status.stdout.trim() : false };
  const out = TF.fileOutcome({
    runs: [{ command, files: v.files, rerun }],
    results: [{ status: run.exit, out: (run.tail ?? []).join('\n'), timedOut: run.timedOut }],
    startSha: tip,
    after,
  });
  if (!out.ok) {
    console.log(`Not load: ${v.reason}, but the rerun of only those files was not green (${out.reason}); the red stands.`);
    return null;
  }
  console.log(TF.loadLine(o.id, v, tip));
  const record = {
    ok: null, kind: 'quick', tip, at: new Date().toISOString(), ran: false, state: 'deferred', deferred: 'batch gate',
    reason: `load: ${v.reason}`, load_files: v.files, supersedes: redId, ...deferredSetup(commands),
  };
  console.log(`(The deferral names the red run ${redId} it answers; merge honours it over that run only.)`);
  recordDeferral(o, record);
  return { status: 'deferred', record };
}

function takeReceiveLane(id) {
  const GQ = require('./lib/gateQueue.js');
  const setup = GQ.setupFrom(CONFIG);
  if (!setup.enabled) return null;
  const root = path.join(setup.root, RECEIVE_LANE);
  // No heartbeat fields: the holder is judged by the old rule (its process gone, or older than 3 hours), since a sync
  // receive cannot beat while its gate runs.
  const who = { project: CONFIG.projectName ?? path.basename(GIT_ROOT), kind: 'receive', track: id };
  const waitMin = setup.maxWaitMin > 0 ? setup.maxWaitMin : GQ.DEFAULTS.maxWaitMin;
  const t0 = Date.now();
  const end = t0 + waitMin * 60_000;
  let said = -Infinity;
  // FR-81 (GQ-PRIO): the lane has gateQueue.slots places, read again on every try (slotsReader, as gates.mjs), so
  // receives run side by side once the owner raises the count, also for a receive that already waits.
  let slotsNow = () => setup.slots;
  try {
    slotsNow = GQ.slotsReader(require('./lib/queueConfig.js').configFile(), setup.slots);
  } catch {
    // error-ignored: no config file to read again; the count at the start stays
  }
  // GATE-FASTLANE-1 item 3: a ticket in the lane's line while this receive waits (display only), so the pulse's GATE
  // QUEUE line counts it; touched on every poll, taken out when the wait ends.
  let ticket = null;
  const leave = () => {
    GQ.leaveLine(ticket);
    ticket = null;
  };
  process.on('exit', leave);
  for (;;) {
    const r = GQ.tryAcquire({ root, slots: slotsNow(), who });
    if (r.ok) {
      leave();
      process.on('exit', () => GQ.release(r.slot));
      if (Date.now() - t0 >= 1000) console.log(`RECEIVE GATE QUEUE: ${id} has the lane after ${Math.round((Date.now() - t0) / 1000)} s; its gates start now.`);
      r.slot.waitSec = Math.round((Date.now() - t0) / 100) / 10;
      r.slot.waited = said !== -Infinity; // another receive held the lane on the first try
      return r.slot;
    }
    if (r.failed && !r.holders.length) {
      leave();
      console.log(`NOTE: the receive lane ${root} cannot be used, so ${id}'s gates run without it.`);
      return null;
    }
    if (!ticket) ticket = GQ.receiveTicket(root, who);
    else GQ.heartbeat(ticket);
    const held = r.holders.map((h) => `${h.track ?? '?'} of ${h.project ?? '?'}, pid ${h.pid ?? '?'}`).join('; ') || 'a receive that is starting';
    const now = Date.now();
    if (now >= end)
      die(
        `NOT RECEIVED: ${id} waited ${Math.round((now - t0) / 60_000)} min for the receive lane (held by ${held}); its ` +
          `gates did not run and nothing was received. No status changed; run ${CLI} receive ${id} again when a ` +
          'receive is done.',
        1,
      );
    if (now - said >= 60_000) {
      const n = slotsNow();
      console.log(
        `RECEIVE GATE QUEUE: ${id} waits; another receive runs its gates now (${held}). ` +
          `${n === 1 ? 'One receive gate' : `${n} receive gates`} at a time on this machine (gateQueue.slots); ` +
          `the wait ends after ${waitMin} min (gateQueue.maxWaitMin).`,
      );
      said = now;
    }
    sleepSync(Math.min(GQ.POLL_MS, end - now));
  }
}

/**
 * receiveGates in the receive lane (takeReceiveLane), unless nothing will run (no quick gates, or a green run to reuse).
 * GATE-FASTLANE-1 (13.12: two class K gates of about 6 s waited 12 min each behind a merge's full run): a small plan
 * (lib/gateQueue.js receiveLane: the probe's estimate under gateQueue.fastMaxMin, at most fastReceiveMaxFiles test files
 * or unit tests only) skips the receive lane and runs its gates.mjs in the fast lane (QUEUE_GATE_LANE=fast): the fast
 * lane's own slots, a budget capped at fastMaxMin. Afterwards one GATE TIME line gives the run time apart from the waits.
 * The fast lane skips gate slots, not the project's evidence lock: a same-project run that records evidence (a merge's
 * full run holds the lock for its whole run) still holds a fast-lane receive up, and GATE TIME names that wait.
 */
function receiveGatesInLane(o, { branch, scratch, pin = null, seen = null }) {
  const GQ = require('./lib/gateQueue.js');
  const tip = tipFor(branch, pin?.tip);
  const commands = quickCommands(o, branch, tip);
  const runs = commands.length && !greenKnown(o, branch, tip);
  const fast = runs ? fastLaneFor(o, { branch, commands, tip, seen }) : null;
  if (fast?.line) console.log(fast.line);
  const lane = runs && !fast?.fast ? takeReceiveLane(o.id) : null;
  if (seen && lane?.waited) seen.list = null; // the worktrees can have changed during the wait
  const laneWaitSec = lane?.waitSec ?? 0;
  const before = process.env[GQ.LANE_ENV];
  if (fast?.fast) process.env[GQ.LANE_ENV] = 'fast';
  const t0 = new Date().toISOString();
  const rerun = rerunGates();
  if (rerun && commands.length)
    console.log(`--rerun-gates: ${o.id}'s quick gates run anew on this tip; no earlier result is reused and nothing is deferred.`);
  try {
    return receiveGates(o, { branch, scratch, reuse: !rerun, pin, seen });
  } finally {
    if (fast?.fast) {
      if (before === undefined) delete process.env[GQ.LANE_ENV];
      else process.env[GQ.LANE_ENV] = before;
    }
    if (lane) GQ.release(lane);
    if (runs) gateTimeSay(o.id, { from: t0, laneWaitSec, fast: !!fast?.fast });
  }
}

/** The fast-lane decision for a track's receive gate (lib/gateQueue.js receiveLane), from its plan. Never throws. */
function fastLaneFor(o, { branch, commands, tip: pinned = null, seen = null }) {
  try {
    const GQ = require('./lib/gateQueue.js');
    const tip = tipFor(branch, pinned);
    const cwd = trackCwd(branch, tip, seen);
    const plan = tip ? trackPlan(o, { tip, cwd }) : null;
    const unitOnly = [plan?.probe?.command, ...commands].some((c) => /(^|\s)--unit-only(\s|$)/.test(String(c ?? '')));
    return GQ.receiveLane({ estimate: plan?.estimate ?? null, unitOnly, setup: GQ.setupFrom(CONFIG), id: o.id });
  } catch {
    return null; // error-ignored: no plan, so the normal lane
  }
}

/** GATE-FASTLANE-1 item 2: the GATE TIME line from this run's gate row (time log: duration_s, wait_sec). Never throws. */
function gateTimeSay(id, { from, laneWaitSec = 0, fast = false }) {
  try {
    const row = readTimeLog({ from })
      .filter((r) => r?.event === 'gate' && r.track === id && r.kind === 'quick' && String(r.time ?? '') >= from)
      .at(-1);
    if (!row) return;
    // Hotfix 13.12 (P0-2): the whole time since the lane too, so a wait outside the gate queue (the evidence lock a
    // same-project run holds, which the fast lane does not skip) is named, not hidden behind "no wait".
    const wallSec = (Date.now() - Date.parse(from)) / 1000;
    console.log(require('./lib/gateQueue.js').gateTimeLine({ id, ranSec: row.duration_s, slotWaitSec: row.wait_sec ?? 0, laneWaitSec, fast, wallSec }));
  } catch {
    // error-ignored: display only
  }
}

/**
 * Audit gap 1 (plans/owner-questions-audit-2026-12-05.md): the track's RESULT says ownerQuestions=<n>, and fewer than n
 * questions from this track are registered with `ravenseat question`. The rest were free text, which would reach the
 * owner as a card with no context, consequence or recommendation. So receive stops before review with one STOP line
 * (the exact command with every card field) and sends the delivery back the way a red done command does: blocker
 * gate-red and a fix round through doneCommandRed (`resume --reason fix`, the line and the free-text questions as the
 * findings file, the fix-round cap applies). After the gates and the done command, so a red one keeps its own round.
 * A PARTIAL delivery is unfinished and keeps the NOTE and the marked card.
 * Friction: one more round of agent work when a track skipped the command (the round only registers questions, a
 * few minutes). On by default although it can stop a merge: without it the owner gets an unanswerable card, which is
 * what the audit found, and the cost falls on the track that broke its own rule, not the owner.
 * receiveChecks.unregisteredQuestions false: the NOTE and the marked card, as before.
 */
function unregisteredQuestionStop({ id, o0, gi, scratch, folder, trackFound, result, asked, recordAttempt, gateCheck, doneCheck, pin = null, freshPackage = null }) {
  if (!asked || result?.status === 'PARTIAL' || CONFIG.receiveChecks?.unregisteredQuestions === false) return;
  const reg = L.registeredQuestions(read(), id, asked.count);
  const line = L.registeredQuestionNote(id, reg, CLI, { stop: true });
  if (!line) return;
  console.log(line);
  const questions = String(asked.text ?? '').split(/\r?\n/).filter((l) => l.trim());
  const file = path.join(scratch, `questions-${id}.md`);
  fs.writeFileSync(
    file,
    `# Owner questions not registered (${id})\n\n${line}\n\nWhat the report asked in free text:\n\n~~~~\n${questions.join('\n') || asked.note}\n~~~~\n`,
  );
  freshPackage?.(); // AUD-B6-5: the package folder is replaced only by a step that records the delivery
  edit((queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    stopOnMovedPin(id, pin, { task: o }); // AUD-B6-5 (verify-B 3.5): again under the lock, before the first field is set
    if (o.status !== 'review') {
      const s = L.setStatus(o, 'review', new Date().toISOString());
      if (s.error) die(s.error);
    }
    if (result) o.result = result;
    recordCommits(o, gi);
    o.review_package = folder;
    DS.markReceived(o); // DELIVERY-STATE-1
    if (gateCheck.record) o.gate_check = gateCheck.record;
    if (doneCheck) o.done_check = doneCheck.record;
    if (trackFound.report) {
      o.report_received = trackFound.report.mtimeMs;
      o.report_seen = Math.max(Number(o.report_seen ?? 0), trackFound.report.mtimeMs);
    }
    o.t_receive ??= new Date().toISOString();
    L.openBlock(o, 'gate-red', { note: `owner questions not registered at receive (${reg.unfilled} missing)` });
    recordAttempt(o);
    return o;
  });
  if (!o0.picked_by) pulseCursor(`receive ${id} owner questions not registered`);
  doneCommandRed(id, { run: { tail: questions.length ? questions : [asked.note] }, file }, { scratch, what: 'owner question check' });
}

/**
 * Red on base (lib/redOnBase.js, gates.redOnBase): the track's new or changed test files must pass on the tip and at
 * least one must fail with the track's code change taken away. Runs in the track's worktree and puts it back. Returns
 * null when the setting is off, else the record for the task (red_on_base). Never stops receive.
 */
export function redOnBaseCheck(o, { branch, pin = null }) {
  const RB = require('./lib/redOnBase.js');
  const DC = require('./lib/doneCheck.js');
  const set = RB.setup(CONFIG.gates);
  if (!set) return null;
  const at = new Date().toISOString();
  // RECEIVE-SNAPSHOT-1: the pinned tip and merge base, never the branch read again.
  const tip = tipFor(branch, pin?.tip);
  const fail = (reason) => ({ verdict: 'error', reason, command: set.command, tip, at, files: [], skipped: [] });
  const cwd = trackCwd(branch, tip);
  if (!cwd || !fs.existsSync(cwd)) return fail(`no worktree has ${branch} checked out`);
  const g = (args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if ((g(['rev-parse', 'HEAD']).stdout ?? '').trim() !== tip) return fail(`${cwd} is not at the tip of ${branch}`);
  // The check below ends in reset --hard, so a status that failed is never read as clean (FAULT-MERGE-1).
  const status = g(['status', '--porcelain', '--untracked-files=no']);
  if (status.status !== 0) return fail(`git status --porcelain --untracked-files=no failed in ${cwd}, so nothing was run or reset there`);
  if ((status.stdout ?? '').trim()) return fail(`${cwd} has uncommitted changes`);
  const mb = (pin?.mergeBase ?? git(['merge-base', BASE, tip]) ?? '').trim();
  if (!mb) return fail(`no merge base between ${BASE} and ${branch}`);
  const { tests, code, unsafe } = RB.split(gitLarge(['diff', '--name-status', '--no-renames', `${mb}..${tip}`]), CONFIG.testWeakening?.testPaths ?? []);
  // The track's own test code runs here, as in the done command (evidence.mjs runDoneCommand): with the scrubbed
  // environment and the git-surface watch. Before, it got the full process.env and nothing watched (audit 11.12).
  const spawn = require('./lib/gateEnv.js').trackCodeSpawn(process.env, {
    storeFile: require('./lib/gateEvidence.js').storeFile(FOLDER),
    root: CONFIG.root,
  });
  const run = (files) => {
    const watch = GB.watch(FOLDER, cwd);
    const r = DC.runDoneWhen({
      command: RB.commandFor(set.command, files),
      cwd,
      timeoutSec: set.timeoutSec,
      tailLines: 1,
      spawn,
      processGuard: { cfg: CONFIG, folder: FOLDER, kind: 'done', track: o.id }, // register, track tag, priority (lib/processGuard.js)
    });
    const tamper = watch.finish();
    if (tamper) {
      console.log(`WARNING: the red-on-base check of ${o.id} changed the git surface: ${tamper}`);
      return { ...r, ok: false };
    }
    return r;
  };
  const record = (extra) => ({ command: set.command, tip, at, ...extra });
  if (!tests.length) return record({ verdict: 'no-tests', codeChanged: code.length > 0, files: [], skipped: unsafe });
  const tipRun = run(tests);
  if (!tipRun.ok) return record({ verdict: 'tip-red', files: tests.map((p) => ({ path: p, base: 'not run' })), skipped: unsafe });
  if (!code.length) return record({ verdict: 'tests-only', files: tests.map((p) => ({ path: p, base: 'not run' })), skipped: unsafe });
  const picked = tests.slice(0, set.maxFiles);
  const base = [];
  let reason = null;
  try {
    // The change taken away: what the track changed or deleted gets its merge-base version, what it added goes.
    const back = code.filter((c) => c.status !== 'A').map((c) => c.path);
    for (let i = 0; i < back.length; i += 50) {
      const r = g(['checkout', mb, '--', ...back.slice(i, i + 50)]);
      if (r.status !== 0) throw new Error(`git checkout of the base version failed: ${(r.stderr ?? '').trim().split('\n')[0]}`);
    }
    for (const c of code.filter((x) => x.status === 'A')) fs.rmSync(path.join(cwd, ...c.path.split('/')), { force: true });
    for (const p of picked) base.push({ path: p, ok: run([p]).ok });
  } catch (e) {
    reason = e.message;
  } finally {
    // Back to the tip: receive checked the worktree was clean there, so this undoes only the check's own changes.
    g(['reset', '-q', '--hard', 'HEAD']);
    // A checkout ran here (paths only, but the rule is simple): the path answers kept for this process go (lib/gitFacts.js).
    require('./lib/gitFacts.js').invalidate();
  }
  const head = (g(['rev-parse', 'HEAD']).stdout ?? '').trim();
  const dirty = (g(['status', '--porcelain', '--untracked-files=no']).stdout ?? '').trim();
  if (head !== tip || dirty) return fail(`${cwd} could not be put back to ${String(tip).slice(0, 12)}: look at it before anything else (git status)`);
  if (reason) return fail(reason);
  const verdict = RB.verdict({ tests, code, tip: tipRun, base });
  return record({
    verdict,
    files: base.map((b) => ({ path: b.path, base: b.ok ? 'green' : 'red' })),
    skipped: [...tests.slice(set.maxFiles), ...unsafe],
  });
}

/**
 * The regression check (RG-1, lib/testRegression.js): the merge-base version of each existing test file the branch
 * modified runs against the delivered tip, in a temporary copy (never the track's worktree), with the project's test
 * command inside the check's own total limit (60 s); a file measured slower than that is not started. Prints its lines; a
 * red old file writes a finding log row (once per delivery) and, with no "Test changes" line in the report, adds
 * reviewer-tests to `reviewerList` and `reviewers` (the caller's lists, so the package and the prompts get it). Always
 * on, a warning only, never a stop. Returns { record, section } or null when no existing test file was modified;
 * `section` is the "Regression" part of 00-package.md: the red files and the ones not run ([] when there are neither).
 */
export function regressionCheck(o, { branch, pin = null, report = null, reviewerList = null, reviewers = null }) {
  const TR = require('./lib/testRegression.js');
  const tip = tipFor(branch, pin?.tip);
  const mb = (pin?.mergeBase ?? git(['merge-base', BASE, tip]) ?? '').trim();
  if (!tip || !mb) return null;
  const { files, unsafe } = TR.pickModified(gitLarge(['diff', '--name-status', '--no-renames', `${mb}..${tip}`]), CONFIG.testWeakening?.testPaths ?? []);
  if (!files.length && !unsafe.length) return null;
  const GC = require('./lib/gateClean.js');
  const DC = require('./lib/doneCheck.js');
  // The old test runs the track's code: the scrubbed environment, the process guard and the git-surface watch, as in
  // red on base above.
  const spawn = require('./lib/gateEnv.js').trackCodeSpawn(process.env, { storeFile: require('./lib/gateEvidence.js').storeFile(FOLDER), root: CONFIG.root });
  const run = (command, { cwd, timeoutMs }) => {
    const watch = GB.watch(FOLDER, cwd);
    const r = DC.runDoneWhen({
      command,
      cwd,
      timeoutSec: Math.max(1, Math.ceil(timeoutMs / 1000)),
      tailLines: TR.TAIL_LINES,
      spawn,
      processGuard: { cfg: CONFIG, folder: FOLDER, kind: 'done', track: o.id },
    });
    const tamper = watch.finish();
    if (tamper) console.log(`WARNING: the regression check of ${o.id} changed the git surface: ${tamper}`);
    return { status: r.exit, timedOut: r.timedOut, error: null, output: (r.tail ?? []).join('\n') };
  };
  // The times come from the main tree, as the E2E-GROWTH line's do: a track cannot mark its own test file as slow.
  const measured = TR.measuredTimes({ root: MAIN_TREE, files });
  if (measured.error) console.log(`INFO regression ${o.id}: the measured test file times could not be read (${measured.error}); the total limit alone decides.`);
  const record = TR.check({
    root: GIT_ROOT,
    base: path.join(FOLDER, GC.FOLDER),
    mergeBase: mb,
    tip,
    files,
    command: TR.commandOf(CONFIG),
    budgetSec: TR.budgetSecOf(CONFIG),
    measured: measured.times,
    warm: TR.warmCopy,
    links: require('./lib/orchestratorHelp.js').trackLinks(CONFIG.sharedLinks),
    linkFrom: [GIT_ROOT, CONFIG.root].filter(Boolean),
    report,
    run,
  });
  record.skipped.push(...unsafe.map((p) => ({ path: p, reason: 'a path the shell could misread', explained: TR.explained(p, report) })));
  for (const l of TR.receiveLines(o.id, record)) console.log(l);
  if (TR.needsReviewer(record) && Array.isArray(reviewerList) && !reviewerList.some((x) => x.type === 'reviewer-tests')) {
    reviewerList.push({ type: 'reviewer-tests', fixed: false, reasons: ['an old test file fails on the new code with no Test changes line (regression check)'] });
    if (Array.isArray(reviewers) && !reviewers.includes('reviewer-tests')) reviewers.push('reviewer-tests');
  }
  require('./lib/findingSources.js').record(() => [TR.findingRow({ id: o.id, rec: record })], { once: true });
  return { record, section: TR.packageSection(record) };
}

// ---- The secret scan at receive (H5, lib/secretScan.js scanRange) ---------------------------------------------------

/**
 * The track's own commits (<baseBranch>..<branch>, every commit, so a key added and deleted again still counts), with
 * the push check's patterns, exceptions and time limit. WHY here and not only at push: once merged, a key is in the base
 * branch's history; caught now, the track can take it out of its own branch and the base stays clean.
 * Returns null unless secretScan.atReceive is true (off by default, lib/optInChecks.js), else { hits, scanner, incomplete? } (never the matched text).
 */
export function receiveSecretScan(branch, pin = null) {
  if (CONFIG.secretScan?.atReceive !== true) return null;
  const SS = require('./lib/secretScan.js');
  // testPrefix (IN-11, default "fake-", "" = off): the test fakes come back apart (testFakes) and stop nothing.
  const testPrefix = typeof CONFIG.secretScan?.testPrefix === 'string' ? CONFIG.secretScan.testPrefix : '';
  // RECEIVE-SNAPSHOT-1: the pinned base and tip (commit ids), so the scan covers exactly the packaged commits.
  const from = pin?.base ?? `refs/heads/${BASE}`;
  const to = pin?.tip ?? `refs/heads/${branch}`;
  return SS.scanRange({ cwd: GIT_ROOT, from, to, setup: CONFIG.secretScan, testPrefix });
}

/**
 * The test fakes the scan let through (IN-11): one time log row each (`secret-test-fake`, file:line and the rule,
 * never the value), like `--allow-secret`'s `secret-overridden`. A pass is never silent: receive prints them too
 * (secretScanLines).
 */
export function logSecretTestFakes(id, scan) {
  for (const h of scan?.testFakes ?? []) logTime(id, 'secret-test-fake', secretWhere(h));
}

/** One hit as file:line (rule) in <commit>: never the value. */
export const secretWhere = (h) => `${h.file}:${h.line} (${h.rule})${h.commit ? ` in ${h.commit}` : ''}`;

/** The receive lines for the scan: a warning when it did not finish, the SECRET line on hits, nothing when clean or off. */
export function secretScanLines(id, scan) {
  if (!scan) return [];
  const out = [];
  if (scan.incomplete)
    out.push(
      `WARNING: the secret scan at receive did not finish (${scan.incomplete}), so nothing is blocked on it. ` +
        `Look at ${id}'s diff for keys yourself; the push check scans again before the push.`,
    );
  if (scan.hits?.length) {
    const shown = scan.hits.slice(0, 5).map(secretWhere).join(', ');
    out.push(
      `SECRET: possible secret(s) in ${id}'s commits (${scan.scanner} scan): ${shown}${scan.hits.length > 5 ? ` and ${scan.hits.length - 5} more` : ''}. ` +
        `The merge stops on it (block secret-found). Every commit counts, so a fix round takes it out of the branch's history ` +
        `(rewrite the commits that added it), and a real key must be changed. A false alarm: ${CLI} merge ${id} --allow-secret (owner only, logged).`,
    );
  }
  // The test fakes (IN-11): each named, never the value, then the count for the summary.
  const fakes = scan.testFakes ?? [];
  for (const h of fakes) out.push(`SECRET (test fake, allowed): ${secretWhere(h)}`);
  if (fakes.length)
    out.push(
      `${fakes.length} test fake(s) allowed: values with the prefix secretScan.testPrefix in test paths stop nothing; ` +
        'logged as secret-test-fake. A real key there must still be changed.',
    );
  return out;
}

/** The code files V1 looks up on the base (lib/scopeNotes.js reads JS/TS only). */
const SCOPE_CODE = ['*.js', '*.cjs', '*.mjs', '*.jsx', '*.ts', '*.cts', '*.mts', '*.tsx'];

/**
 * The reuse and scope facts for a delivery (lib/scopeNotes.js): { lines, section }. The look-ups run here against the
 * merge base (`base`) and the branch: `git grep -n -w` for a name, `git ls-tree -d` for the folders, `git show` for a
 * manifest. Everything is read, nothing runs from the track. A failure gives one NOTE line and no section; receive
 * goes on.
 */
export function scopeNotesFor(o, { branch, tip = null, base, diff, changedNames, all = false }) {
  const SN = require('./lib/scopeNotes.js');
  const setup = SN.setupOf(CONFIG);
  try {
    let dirs = null;
    const io = {
      // One git grep for all names (an -e per name): a process per name took seconds on Windows.
      findDefinitions: (names) => {
        if (!base || !names.length) return [];
        const out = gitLarge(['grep', '-n', '-w', '-I', '-F', ...names.flatMap((n) => ['-e', n]), base, '--', ...SCOPE_CODE]);
        const rows = [];
        for (const l of String(out ?? '').split(/\r?\n/)) {
          const m = (l.startsWith(`${base}:`) ? l.slice(base.length + 1) : l).match(/^(.*?):(\d+):(.*)$/);
          if (m) rows.push({ file: m[1], line: Number(m[2]), text: m[3] });
        }
        return rows;
      },
      dirExists: (d) => {
        if (!base) return true;
        dirs ??= new Set(String(gitLarge(['ls-tree', '-r', '-d', '--name-only', base]) ?? '').split(/\r?\n/).filter(Boolean));
        return dirs.has(d);
      },
      readFile: (side, p) => {
        // RECEIVE-SNAPSHOT-1: the pinned tip when receive passes it.
        const rev = side === 'base' ? base : (tip ?? branch);
        if (!rev) return null;
        // null only when the path is not in the commit; a git failure throws (lib/gitShow.js), and scopeNotes skips
        // that part with a line in its errors instead of reading the file as missing.
        const t = gitShowAt(rev, p);
        return t == null ? null : String(t);
      },
    };
    // The catalog's stack entries (roadmap 0å KD-2): a dependency note names the one an added package goes against, and
    // an accepted one gives a CATALOG line. A catalog that cannot be read gives the notes as before.
    let choices = [];
    try {
      choices = setup.dependencies ? stackChoicesNow() : [];
    } catch {
      choices = []; // error-ignored: the notes are facts for the reviewer; without the catalog they are as before
    }
    const r = SN.assess({ diff, changedPaths: changedNames, task: o, setup, io, migrations: CONFIG.migrations ?? null, choices });
    return { lines: SN.receiveLines(r, { id: o.id, cli: CLI, all }), section: SN.packageSection(r) };
  } catch (e) {
    return { lines: [`NOTE scope notes (${o.id}): could not be made (${e?.message ?? e}); nothing is blocked on it.`], section: null };
  }
}

/**
 * The check rules of the design choices on a diff (lib/catalogChecks.js through cli/catalog.mjs catalogRules), or null
 * when there is nothing to try. A read error gives one NOTE line in `lines` and no result: receive and merge go on.
 */
export function catalogRulesFor(id, diff) {
  try {
    return { result: catalogRules(diff), lines: [] };
  } catch (e) {
    return { result: null, lines: [`NOTE catalog rules (${id}): could not be tried (${e?.message ?? e}); nothing is blocked on it.`] };
  }
}

/** The names the delivery's added lines define (lib/scopeNotes.js newNames), for the near names (V1b); [] on any error. */
export function reviewNewNames(diff) {
  try {
    const SN = require('./lib/scopeNotes.js');
    return SN.newNames(SN.parseDiff(diff), { ignoreNames: SN.setupOf(CONFIG).ignoreNames });
  } catch {
    return []; // error-ignored: the near names are context for the reviewer, nothing waits on them
  }
}

/**
 * The receive lines for the main tree's control files that changed since the fingerprint `before` (lib/controlFiles.js),
 * leaving out a file that is tracked and clean now: it came in through a commit (another track's merge), which git log
 * shows. Never throws: the check is a warning.
 */
export function controlFileLines(id, before, others = []) {
  try {
    const CF = require('./lib/controlFiles.js');
    const where = controlWhere();
    const changes = CF.compare(before, CF.fingerprint(where));
    if (!changes.length) return [];
    // The names git can know: relative to the main tree, not in .git, and the scripts folder when it lies in the tree.
    const rel = path.relative(where.mainTree, where.scriptsDir).replace(/\\/g, '/');
    const scriptsRel = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null;
    const asGit = (name) => (name === CF.SCRIPTS_KEY ? scriptsRel : name.startsWith('.git/') ? null : name);
    const names = changes.map((c) => asGit(c.name)).filter(Boolean);
    const committed = new Set();
    if (names.length) {
      const tracked = new Set(String(git(['ls-files', '--', ...names]) ?? '').split(/\r?\n/).filter(Boolean));
      // Bare names, never `status --porcelain`: git() trims, and its first line " M CLAUDE.md" then loses a letter.
      const lists = [
        git(['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', ...names]),
        git(['ls-files', '--others', '--exclude-standard', '-z', '--', ...names]),
      ];
      const dirty = lists.flatMap((l) => String(l ?? '').split('\0').filter(Boolean));
      // A git that failed says nothing about what is clean, so every change stays in the warning.
      for (const c of lists.includes(null) ? [] : changes) {
        const g = asGit(c.name);
        if (!g) continue;
        const isTracked = g === scriptsRel ? [...tracked].some((t) => t.startsWith(`${g}/`)) : tracked.has(g);
        const isDirty = dirty.some((d) => d === g || d.startsWith(`${g}/`));
        if (isTracked && !isDirty && c.change !== 'removed') committed.add(c.name);
      }
    }
    const kept = CF.unexplained(changes, { committed });
    if (kept.length) logTime(id, 'control-files-changed', `${kept.length} file(s)`);
    return [...CF.warningLines(id, kept, { root: where.mainTree, others }), ...require('./lib/controlCopy.js').diffLines(kept, before, where, FOLDER)];
  } catch {
    return []; // error-ignored: the fingerprint is a warning; receive goes on
  }
}

/**
 * The weakened settings no setting-weakened row explains (lib/guardLog.js outsideCli), each logged once as
 * config-changed-outside-cli, as lines. `where` names the command that found it. Never throws.
 */
export function outsideCliLines(where) {
  let GL;
  try {
    GL = require('./lib/guardLog.js');
  } catch (e) {
    // A check, never a stop; but a failed check is named, not silent (B7-SETTINGS-PRUNE-PERMS review M1).
    return [`Note: the check for config changed outside the CLI did not run (${e?.message ?? e}).`];
  }
  // KS-S42: the flow (findings, one row each, the line, the Note on a failure) is GL.outsideCliReport, unit tested in
  // tests/orchestrator/lib/__tests__/guardLog.test.ts; here only the inputs are read.
  const load = () => {
    const SV = require('./lib/settingsView.js');
    const queue = fs.existsSync(path.join(FOLDER, 'queue.json')) ? read() : { tasks: [] };
    // The six always-on guards are never weakened, whatever the file says (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js); doctor
    // names a key still set off in one INFO line.
    const config = require('./lib/alwaysOn.js').inForce(CONFIG);
    const view = SV.settingsView({ config, queue, migrations: !!CONFIG.migrations?.folder });
    const weakened = view.categories.flatMap((c) => c.rows).filter((r) => r.weakened).map((r) => ({ key: r.key, value: r.value }));
    // B7-SETTINGS-PRUNE-PERMS (audit 2.4): the command keys (tracks.launch, merge.hooks.*) too, as doctor checks them, and
    // protectedPaths as the file writes it, so a new default path in a plugin update is no change outside the CLI.
    let own;
    try {
      const KK = require('./lib/queueConfig.js');
      own = KK.readConfigFile(KK.configFile()).own;
    } catch {
      own = undefined; // error-ignored: without the file's own text the resolved values are compared, as before
    }
    return { weakened, cfg: CONFIG, own, rows: readTimeLog() };
  };
  const append = (row) => require('./lib/timeLogArchive.js').appendText(TIME_LOG, `${JSON.stringify(row)}\n`);
  return GL.outsideCliReport({ load, append, where, cli: CLI });
}
