// =============================================================
// cli/pulseCheck.mjs: `ravenseat pulse-check`, the orchestrator's pulse in one read-only call.
//
//   ravenseat pulse-check [--session "<name>"] [--scratchpad <dir>] [--include-owner] [--agent] [--full] [--until <HH:MM|ISO> [--max-ticks <n>]]
//
// The away loop (FL-5): a recurring check the orchestrator sets up while the owner is away passes --until (and maybe
// --max-ticks). Each tick is counted in <dataFolder>/away-loop.json (lib/ownerWait.js); when the time has passed, the
// tick count is passed or the owner came back (hook-context.mjs ends the loop on their next message), the command
// prints exactly `LOOP END: <why>. Stop the recurring check.` and nothing else (exit 0), and the session deletes the loop.
//
//   ravenseat pulse-check --hold <id> --reason "<why>"     |     ravenseat pulse-check --unhold <id>
//
// PULSE-HOLD-1: a task the owner said to leave alone is held (`hold: { reason, from }` on the task, lib/logic/base.js
// holdOf). A held task gets no RECEIVE, STUCK, SILENT, GONE, SPINNING or NO AGENT item and the stuck sweep and the auto
// batch leave it alone; with ACTION (or --include-owner) one display line `HELD: <id> (<reason>), ...` names them all.
// So a pulse whose only news is held tasks is SILENT. Starting and merging by hand are unchanged.
//
// Why: a repeated pulse (a scheduled or looped prompt, for example overnight) used to run `orchestrator pulse`, `state`
// and maybe `next` on every tick, each a turn with the whole context, also when nothing needed doing. This command
// gathers what needs the orchestrator into one answer:
//   SILENT                       (one line, exit 0): nothing to do; the session stops and never shows the word.
//   ACTION: <n>                  (exit 13), then one line per item: what, and the exact next command.
// The items, each from the same check the other commands use (nothing is measured a second way here):
//   RECEIVE <id>   a track delivered (track-result.md with a RESULT line, not received yet; cli/tracks.mjs findDeliveries);
//                  while a live receive run names it, a display line `RECEIVING <id> (run <runId>, N min)` instead (PULSE-INFLIGHT-1)
//   NO AGENT <id>  a track marked running (or a round prepared) that no agent took (findWithoutAgent, limits.noAgentMin grace, 15 min);
//                 a prepared round names fill --only-rounds (FR-46), which prints its agent line and starts nothing new
//   GONE <id>      a running attempt whose agent is gone: quiet for limits.silentMin and its session ended or another
//                  session took over (findGone, IN-16); replaces that task's SILENT line; resume --reason context recovers it
//   SILENT <id>    a running track with no sign of life for limits.silentMin minutes (findSilent; 0 = off);
//                  one that waits for the owner to approve a call names it, and the sweep does not resume it
//   START <n>      free slots and tasks that can start now (selectNext, after the start guards: budget, night pause,
//                  wind-down, load, usage limit; tasks waiting on an intake triage verdict count when its step is due)
//   JAMMED <id>    PULSE-IDLE-1 (lib/pulseJammed.js): more free slots than tasks that can start (PULSE-JAMMED-2), and a
//                  review or picked task with no agent holds the files or dependencies waiting tasks need (the show --full blockers); its next command by state. A
//                  plain `JAMMED:` line names the root dependency when 5 or more tasks wait only on dependencies
//   REENTRY CONFLICT <id>  HF-FLOW-A (lib/reviewIdle.js): back from a park with a conflict and no agent; resume --reason
//                  fix. Said once per state (lib/pulseSaid.js). While merges are held (MERGE-HOLD-1) an IDLE or JAMMED
//                  line whose next step is a merge is a display line, and so is an IDLE, JAMMED or REVIEW IN line of a
//                  task held with pause --merges --task, with the reason and no merge command; `HELD <id> blocks <n> ...` (display, once per
//                  state) names a held task that blocks waiting work.
//   START REENTRY FIX <id>  REENTRY-AUTO-RESUME-1 (lib/reentryAutoResume.js): under autonomy.transitions safe or full,
//                  a REENTRY CONFLICT with fix-round budget left, a free slot and no hard conflict gets its resume --reason
//                  fix from the pulse (once per conflict) and this item; a round no agent took within
//                  attempts.reservationTtlMin is closed (abandoned) and the task waits with its REENTRY CONFLICT line again.
//   AUTO PACK      BATCH-AUTO-PACK-1 (cli/batch.mjs autoPack): under autonomy.transitions safe or full, a batch queue
//                  group that was packed on this tick (display, never the exit code; START names the packed task)
//   TRIGGER <type> TYPE-TRIGGER-1 (lib/typeTriggers.js): a task type made its own task after a merge or on its schedule, or why
//                  none was made (display, never the exit code); START names one that was approved at once
//   RUN <id>       a wait-mode run (lib/waitMode.js) that finished while nobody waited for it; said on one tick only
//                  (FR-57: <dataFolder>/pulse-check-said.json remembers it), so old runs do not fill every ACTION list
//   STALL <n> min  STALL-WAKE-1 (lib/stallFingerprint.js): the queue's fingerprint has not changed for stall.minutes
//                  (default 20, floor 10, off) while work could run; `idle-ok --reason` silences it until it changes
// A track whose agent waits in the gate queue or holds a slot there gets `WAITING <id>` (display) instead of its GONE,
// SILENT or SPINNING item (FR-58): following GONE then would start a second agent on the same branch.
//   PROCESS <pid>  a process Ravenseat started that outlived its starter or its time budget (lib/processGuard.js,
//                  processGuard.sweep), with the command that stops it and what it started
//   WIRING <id>    open wiring items on a task whose merge ran (done, or a merge state with the merge step done)
//   REVIEW HELD <id>, REVIEW IN <id>  REPORT-JOIN-1 (lib/reportJoin.js pulseItems): a reviewer report held for 15 min
//                  while another reviewer has not answered, or every report in, and nobody has acted; with the FINDINGS
//                  line and the path of each report. Said once, again after an hour (lib/pulseSaid.js)
//   REVIEWER DONE <id> <type>, REVIEWER NOT DONE, TRIAGE DONE, TRIAGE NOT DONE  CDX-STATUS-1 (endedHelpers): a run
//                  Ravenseat started for a host with no agents of its own has ended. Once per session; wait then leaves it out
//   MERGE CUT OFF <id>  RESUME-NAMES-1 (lib/cutOff.js): a merge that was killed or interrupted, with the command that goes
//                  on (merge <id> --resume once the branch is in the base). Said on every pulse; one that stopped by itself is not
//   REVIEW MISSING <id>  the reviewer that has not reported, by name, when none runs and the review has been quiet for
//                  15 min. Said once, again after an hour (lib/pulseSaid.js)
//   XREVIEW START <id>, XREVIEW IN <id>  ADV-REVIEW-1 (lib/advReview.js; adversarialReview.enabled, off by default): the
//                  start line of this session's agent for an adversarial review of the base branch, and its one joint
//                  list when every agent has answered or is named as missing. Each is said once. A plain `XREVIEW ...`
//                  display line says why a review did not start or gave nothing
//   XREVIEW RUN <id> <agent>, PUSH <base>  AGY-WAIT-REST-1: only on a host that ends a run with its command: a review agent
//                  nothing runs yet, and a per-merge push that is due, each with the one command that runs it, on every pulse;
//                  each wakes `wait --pulse` once
//   SCHEDULED CI RED  CI-SCHEDULED-1 (scheduledCi; push.ciWatch): the newest scheduled CI run of a workflow on the base branch is
//                  red, with its failing tests. Once per run, here or in the event pulse; it stops no merge and no push
//   DRAINED        the queue is drained (pause --drain, IN-18) and nothing runs any more; said once (drain.idle_said).
//                  While drained, the line "Queue drained since ..." follows the first line (display only).
// And what only `orchestrator pulse` acts on, so a loop that runs only this command loses none of it:
//   CLOUD <id>     a cloud track that finished (collect auto or off), stopped, or has a tip this repo has not read
//                  (cloudParts.mjs cloudPulseItems: one ls-remote, no fetch, no cloud-check.json)
//   CONFLICTS      a predicted conflict the pulse has not reported (conflicts.mjs; the cache is left to the pulse)
//   AUTO-ACCEPT    proposals the owner's auto-accept rules would take (tried on a copy of the queue)
// Those name `orchestrator pulse` (or the cloud command) as Next, which does the step and records it, so the next tick
// is silent. report_seen needs no item: RECEIVE lists every delivery not received, seen or not.
// What waits on the owner is never ACTION (at night nobody answers): with --include-owner a last line
// `FOR THE OWNER: <n> open question(s), <m> finished cloud track(s) to collect on your yes (...)` gives the counts for
// the morning. It does not change the exit code.
// The machine queue (lib/gateQueueView.js, roadmap 0s V12): with ACTION, or with --include-owner, one more line
// `GATE QUEUE: <who holds>; <n> waiting (...)` when a slot is held or a run waits, so a track waiting for a slot is not
// read as hung. Display only: never an item, never the exit code, and a plain SILENT stays exactly one line.
// The same way (QUOTA-LABEL-1) `QUOTA: <n> % (<measured, N min old | estimated>; 5-hour window <m> %)` with a calibrated
// quota or Claude's own reading (quotaLine), so a measured percent reads apart from an estimate.
// The same way (QA-OFFER-1) the QA line: what `qa auto --run` can check, and what it could not verify.
//
// The same way (CI-PROOF-CADENCE-1, lib/pushCheck.js) `PROOF NOTE: <n> unpushed commits ...` above push.proofNoteCommits
// (100; 0 = off) unpushed commits with no green full run or CI proof. It never pushes, asks or blocks.
//
// The stuck sweep (JAM-9, lib/stuckSweep.js): after the items above, the sweep looks for the states that hang and takes
// the SAFE fix by itself, once per instance, each a `stuck-fixed` time log row:
//   FIXED <state> <id>   what the sweep did (display; a resume is an item, since its agent line must be started)
//   STUCK <state> <id>   a stuck state it may not fix (or fixed once already, or its switch stuck.<state> is off)
//   WAITING <id>         a silent track that waits in the gate queue with a live ticket (1e): its place, not SILENT
// A receive or gate rerun it starts is a wait-mode run (lib/waitMode.js), so the next tick's RUN line collects its
// output; the RECEIVE line's own command attaches to that run. A silent track is resumed only with a scratchpad.
// Its memory <dataFolder>/stuck-sweep.json (the heartbeat of the last full sweep, the once-keys) is written when the
// sweep acted, when the file exists already, or with --until (the away loop): a single manual pulse-check that finds
// nothing writes nothing. stuckPiggyback (below) is the throttled detect run other commands call (lib/stuckPiggyback.js).
//
// The auto batch (AUTO-BATCH, owner 10.12; lib/batchMerge.js autoBatchDecision): with more than merge.autoBatch
// (0 = off, the default for now) tasks ready to merge (received, a green quick gate on the tip, no open block), the pulse starts
// one detached run (`merge --auto-batch-run <ids>`, a queueWork command; under <dataFolder>/auto-batch.lock, once per set of tasks on
// one base head: <dataFolder>/auto-batch.json): merge --batch --plan, the batch on a BATCH verdict, then the cost-solo
// merges in delivery order, each the CLI's own command. Display lines, never an item:
//   AUTO BATCH started for <ids> ...; log <file>      the run was started (an auto-batch time log row)
//   AUTO BATCH running: ...                         a run holds the lock (the MERGE BATCH item is left out meanwhile)
//   AUTO BATCH <ids>: ... started once already       the same set on the same base: the plan command for what is left
//   AUTO BATCH waits for merge <id> (pid ...): ...   a merge holds the merge lock (mergeLock.js heldBy): nothing started,
//                                                   no memory written; the next pulse after it starts the batch
// AUTO-MERGE-ONE-1 (autoOneStep; lib/batchMerge.js autoOneDecision): at or below the threshold, under autonomy.transitions
// safe or full, the same run merges one clean task (a green proof on its tip, no open review or wiring item, no merge
// hold; once per task on one base head) with `merge <id> --without-fill`; its READY TO MERGE item is left out then:
//   AUTO MERGE started for <id> ...                  display; a refused task keeps its wake and gets one AUTO SKIP line
//   AUTO MERGE <id>: ... did not land ...            an item: the run was started once on this base head, merge by hand
//
// Auto-receive (GATE-AUTO-RECV, lib/autonomy.js; autonomy.transitions off by default): with safe or full, a DONE
// or PARTIAL delivery whose RESULT line has head= equal to its branch tip and gates TARGETED or OK is received by the
// pulse itself, with any number of owner questions (a wait-mode run of the same receive; one per pulse; once per task, head and kind, kept in
// <dataFolder>/auto-transitions.json). Its RECEIVE item is left out while that receive runs. Display only:
//   AUTO RECEIVE <id>: receive started ...      NOOP AUTO RECEIVE <id>: already handled ... (the second wake-up)
// Everything else (RED, a head mismatch, an old line without head=) keeps its RECEIVE line. Nothing merges by itself while
// the delivery is PARTIAL or an owner question of the task has no answer.
// AUTONOMY-FINISH-1 (autoReceiveEndStep): once that run ends, its entry gets a final state (completed, failed, lost) and
// one item replaces its RUN line: on exit 0 with the task in review and no open block, `AUTO RECEIVE <id>: ... start the
// reviewers:` with receive's own reviewer lines, or `READY TO MERGE <id>: ... Merge (...)`; the output is marked read
// (.shown.json) only after the pulse is printed. A failed or lost run, or any doubt, is one item naming --wait.
//
// The cleanup sweep (CLEANUP-1, cli/cleanupSweep.mjs pulseSweep): at most every 15 min (<dataFolder>/cleanup-sweep.json)
// the one registry of cleanup rules runs: merged, clean worktrees (links unlinked first; never an active task's),
// finished runs, stale run-key pointers, old gate logs and tmp files go, one cleanup-log.jsonl row each. Display only:
//   CLEANUP: removed <kind> <n>, ...    what it removed (nothing said when it removed nothing)
// Off with QUEUE_CLEANUP_SWEEP=off, and under the test runner unless QUEUE_CLEANUP_SWEEP=on.
//
// Auto-unblock (AUTO-UNBLOCK-1, lib/autoUnblock.js; owner 15.12 "waiting never holds a slot"): before START and JAMMED,
// a review task with no agent that waits on the owner (a question, a merge hold, an away stop) and whose claim blocks a
// waiting task is parked by the queue (parked.by auto-unblock, its files released; the decide card stays), and one it
// parked whose wait is over is continued (the `continue` logic; on a file another task now holds it stays parked with a
// WAITS line). It also marks a review task's attempt gone (`gone`, from the GONE facts of this pulse, never for a track
// waiting in or running its gate) so a crashed agent no longer holds the full claim. A queue write and an
// auto-parked / auto-continued time log row only when it acts. Display only:
//   AUTO-PARK <id>: ...      AUTO-CONTINUE <id>: ...      AUTO-CONTINUE WAITS <id>: ...
//
// PARK-MERGE-1B: auto-unblock is the one park engine. It also turns a park whose `to` comes while another task holds
// one of its files into parked.reclaim (PARK END WAITS <id>), skips a task whose reviewer still runs (the time log
// rows), and writes one auto-transition event per edit.
//
// Auto hold (GATE-AUTO-HOLD, lib/autonomyHold.js; only with autonomy.transitions safe or full), just after
// auto-unblock: an idle merged partial with a free slot and free files gets `resume --reason context` (an AUTO RESUME
// item: start its agent). Once per key (auto-transitions.json). It edits no park (PARK-MERGE-1B).
//
// The decision log (AUTONOMY-LOG-1, lib/autonomyLog.js): every decision of the steps above (act, noop and skip) is one
// line in <dataFolder>/auto-transitions.log.jsonl (a decline once per task, head, step, kind and reason); a new skip
// prints `AUTO SKIP <id> (<step>): <reason>` once (display). `ravenseat autonomy` reads it. A log error is one line.
//
// Writes, apart from the sweep's fixes and auto-unblock: the orchestrator marker (the same update `orchestrator pulse` makes, so the
// session counts as active), the drain's idle_said mark (once, when DRAINED is said) and, on SILENT with no running track,
// one queue-idle time log row when a queue session is open (AW-5, cli/events.mjs logQueueSession), and the said-runs
// memory pulse-check-said.json when a RUN line is said or a said run's files are gone (FR-57), and the time log's
// offset sidecar <time log>.pulse.idx when an active task made the pulse read the log (PULSE-PARSE, pulseLog). Outside the sweep, the auto batch and
// auto-receive (its auto-transitions.json) it never starts, receives, merges, accepts, collects, deletes or marks anything (the cleanup sweep's removals aside), and writes no cache the pulse keeps.
// Runs in-process through ravenseat.mjs like every queue command.
// Said once (TOKEN-5, lib/pulseSaid.js): a CONFLICTS or STUCK line is shown in full the first time and on
// change (a stable signature per conflict set and stuck state with its level, not the raw text); after
// that it is left out and one display line `Unchanged: N conflicts[, K stuck] ...` says it is still open
// (never an item: a pulse with only unchanged lines is SILENT plus that line). Shown is not handled: it comes back in full
// on any change, after 60 min, in a new session and with --full; RECEIVE, blocks, RUN and every other line are never
// filtered. Memory: <dataFolder>/pulse-check-shown.json (written only when it changed; never on a run --once tick).
// WAKE-ONCE-1: an OWNER CALL, WIRING or JAMMED line whose owner question is registered and open (cli/pulse/collect.mjs
// ownerOnlyLines) is said once and again only on change, with no 60 min reminder; the Unchanged line counts it and names
// the ids (`N waiting on the owner (T-1: Q4)`). With no question registered yet it is said on every pulse.
// FLOW-SHOW-1: `STAGED FILES: ...` (display) names files staged in the main checkout while a task waits to merge, since
// they stop every merge. Once per set of files (sayStaged, the same memory), with no reminder.
// Exit codes: 0 SILENT, 13 ACTION, 2 usage error (nothing is written then). --agent (TOKEN-5, for a model's pulse
// prompt): ACTION exits 0 too, the status is the first line; 2 stays the usage error. Scripts keep 13.
//
// Used by: queue.mjs (dispatch).
// =============================================================

// SPLIT-PULSE-1: this file is the command and its wiring. What the pulse reads is in cli/pulse/collect.mjs (read only),
// what it changes in cli/pulse/act.mjs (SPLIT-PULSE-2: the five autonomy executors too), its text in cli/pulse/format.mjs.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { advReviewStep } from './advReview.mjs';
import { pulseSweep } from './cleanupSweep.mjs';
import { sweepPulseLines } from './sweep.mjs';
import { cloudPulseItems } from './cloudParts.mjs';
import { logQueueSession } from './events.mjs';
import { conflictPulseItems } from './conflicts.mjs';
import { a, BASE, CLI, CONFIG, edit, FOLDER, gitRead, HERE, L, MAIN_TREE, pulseCursor, read, readCursor, readMission, readPlans, REMOTE, require, TIME_LOG } from './context.mjs';
import { containsCommit, evidenceReader, ML, stillFinishing } from './merge.mjs';
import { taskMergeHold } from './projects.mjs';
import { pulseRetry } from './autoPush.mjs';
import { prFollowStep, SAID_KEY as PR_SAID_KEY } from './prFollow.mjs';
import { pulseAutoSync } from './sync.mjs';
import { findDeliveries, findGone, findSilent, readTimeLog, reviewReportsFor } from './tracks.mjs';
import { noteEnded } from './wait.mjs';
import {
  batchItems, beginPulseRound, busyIds, deliveryItems, endPulseRound, refreshPulseRound, endedItems, fixRouteItems, gateQueueLine, gateSnapshot, gateWaiting,
  grantStartItems, hungItems, jammedFor, notDeliveredReports, autoAcceptItems, ownerOnlyLines, pulseLog, quotaLine, scratchText,
  fromTrackWorktree, scheduledCi, stagedFiles, startItems, taskTip, wiringItems,
} from './pulse/collect.mjs';
import {
  autoBatchStep, autoDeferStep, autoFixStep, autoHoldStep, autonomyLogLines, autoPackStep, autoReceiveEndStep, autoReceiveStep, autoReentryStep,
  autoUnblockStep, awayLoopEnd, drainedItems, hungBlockLines, processItems, projectsGlanceStep, runItems, setHold, stallItems, stuckSweep, unheld,
} from './pulse/act.mjs';
import { EXIT_ACTION, EXIT_USAGE, heldLine, ownerLine, withoutHeld } from './pulse/format.mjs';

const PR = require('./lib/pulseRuns.js');
const PS = require('./lib/pulseSaid.js');
const AU = require('./lib/autonomy.js');

// The exports other modules and the tests take from here (each lives in its cli/pulse/ module).
export { EXIT_ACTION, EXIT_USAGE, goneLines, heldLine, sweepDrop, withoutHeld } from './pulse/format.mjs';
export { autonomyLogLines, autoReentryStep, autoUnblockStep, cmdAutoBatchRun, stuckPiggyback, stuckPiggybackReport } from './pulse/act.mjs';
export { LABEL_HEAD_BYTES, labelFromHead, pulseLog, timeLogRowsFrom } from './pulse/collect.mjs';

const OW = require('./lib/ownerWait.js');

const USE =
  'Use: ravenseat pulse-check [--session "<name>"] [--scratchpad <dir>] [--include-owner] [--agent] [--full] [--until <HH:MM|ISO> [--max-ticks <n>] [--max-merged <n>] [--max-spend <usd>]]' +
  ' | pulse-check --hold <id> --reason "<why>" | pulse-check --unhold <id>';
const WITH_VALUE = {
  '--session': 'session',
  '--scratchpad': 'scratchpad',
  '--until': 'until',
  '--max-ticks': 'maxTicks',
  '--max-merged': 'maxMerged', '--max-spend': 'maxSpend',
  '--hold': 'hold',
  '--unhold': 'unhold',
  '--reason': 'reason',
};
// TOKEN-5: --agent (ACTION exits 0, for a model's pulse prompt) and --full (every line in full, no Unchanged line).
const FLAGS = { '--include-owner': 'includeOwner', '--agent': 'agent', '--full': 'full' };

/** The arguments after the command word, or the reason they are wrong. */
export function parseArgs(args) {
  const out = { session: null, scratchpad: null, includeOwner: false, agent: false, full: false, until: null, maxTicks: null, hold: null, unhold: null, reason: null };
  for (let i = 0; i < args.length; i += 1) {
    const x = args[i];
    if (Object.hasOwn(WITH_VALUE, x)) {
      const v = args[i + 1];
      if (v == null || v.startsWith('--')) return { error: `${x} needs a value` };
      out[WITH_VALUE[x]] = v;
      i += 1;
    } else if (Object.hasOwn(FLAGS, x)) out[FLAGS[x]] = true;
    else return { error: x.startsWith('-') ? `unknown flag ${x}` : `unexpected argument "${x}"` };
  }
  // FL-5: the away loop's end. --until is HH:MM (the next such local time) or an ISO time; --max-ticks needs --until.
  if (out.until != null) {
    const t = OW.parseUntil(out.until);
    if (t == null) return { error: '--until is HH:MM or an ISO time (2026-12-05T07:00)' };
    out.until = t;
  }
  if (out.maxTicks != null) {
    if (out.until == null) return { error: '--max-ticks needs --until' };
    if (!/^[1-9]\d*$/.test(out.maxTicks)) return { error: '--max-ticks is a whole number from 1' };
    out.maxTicks = Number(out.maxTicks);
  }
  Object.assign(out, require('./lib/awayStop.js').limitArgs(out)); // DX-3: --max-merged, --max-spend (need --until)
  // PULSE-HOLD-1: --hold needs a reason; --hold and --unhold stand alone.
  if (out.hold != null && out.unhold != null) return { error: '--hold and --unhold are two commands: give one' };
  if (out.hold != null && !String(out.reason ?? '').trim()) return { error: '--hold needs --reason "<why the owner holds it>"' };
  if (out.reason != null && out.hold == null) return { error: '--reason goes with --hold' };
  return out;
}

/** `ravenseat pulse-check` (the usage is at the top of queue.mjs and of this file). */
export function cmdPulseCheck() {
  const args = parseArgs(a.slice(1));
  if (args.error) {
    console.error(`ravenseat pulse-check: ${args.error}. ${USE}`);
    process.exit(EXIT_USAGE);
  }
  if (args.hold != null || args.unhold != null) {
    const line = setHold(args);
    const bad = line.startsWith('ravenseat pulse-check:');
    (bad ? console.error : console.log)(line);
    process.exitCode = bad ? EXIT_USAGE : 0;
    return;
  }
  // The away loop has ended: one line and nothing else (no marker, no items), so the session stops the loop.
  const end = awayLoopEnd(args);
  if (end) {
    console.log(end);
    process.exitCode = 0;
    return;
  }
  args.awayStop = require('./lib/awayStop.js').pulseStep(args, { folder: FOLDER, read, edit, rows: readTimeLog }); // DX-3: the away run's count and spend limits set the drain once
  // The CI recheck runs after the away-loop end (whose contract is one line and nothing else) and its output is
  // piped: it printed straight into the pulse before (audit 11.12). Its last line is carried as a pulse line.
  let ciRecheckLine = null;
  if (require('./lib/baseHealth.js').ciRedOpenIn(FOLDER)) {
    const r = spawnSync(process.execPath, [path.join(HERE, 'push-check.mjs'), '--ci-recheck'], { encoding: 'utf8', stdio: 'pipe', timeout: 30_000 });
    // Not started or timed out (r.error): no line, rather than a cut-off one. Its exit code is part of the recheck's answer.
    const last = r.error ? null : String(r.stdout ?? '').trim().split('\n').filter(Boolean).pop();
    if (last) ciRecheckLine = last.trim();
  }
  // WINHIDE-2: one git read of the branch heads and ahead counts for the whole pulse (cli/pulse/collect.mjs), not
  // one spawn per task and site; closed in the finally, so nothing after the pulse reads a stale head.
  beginPulseRound();
  try {
    pulseRound(args, ciRecheckLine);
  } finally {
    endPulseRound();
  }
}

/**
 * What lib/typeTriggers.js may have to read besides the queue, each only when a task needs it: the config as the file is now, the
 * plans and a mission. One that cannot be read says nothing about where a task comes from; its own commands say what is wrong.
 */
function triggerReads() {
  const orElse = (fn, other) => {
    try {
      return fn() ?? other;
    } catch {
      return other;
    }
  };
  let plans = null;
  return {
    cfgNow: () => require('./lib/queueConfig.js').config({ root: CONFIG.root }),
    plans: () => (plans ??= orElse(() => readPlans().entries, [])),
    missionOf: (o) => orElse(() => readMission(o).text, ''),
  };
}

/**
 * WAKE-ONCE-1: the reads and the automatic steps every pulse runs, pulse-check and the event pulse (wakeRound) alike, in
 * one place so neither lacks a step: the end of an automatic receive (its reviewer lines or READY TO MERGE), auto
 * receive, the stuck sweep, auto defer, auto fix, the auto batch and merge of one, the HUNG blocks, auto unblock, auto
 * hold, the reentry fix round, the batch queue's packing and the adversarial review. Returns what each step gave and the queue as it is after them (`live`).
 */
function automaticSteps(queue, args, scratch) {
  // PULSE-HOLD-1: the tracks the owner holds are out of the delivery, hung, sweep and auto-batch reads (one HELD line).
  const { held, heldIds, queue: seen } = unheld(queue);
  const found = findDeliveries(seen);
  // PULSE-PARSE: the time log is read once (from its saved offset) and handed to the silence, spin and gone checks.
  const log = pulseLog(queue);
  // SLEEP-GAP-1: before the silence is measured, so the time the machine slept is no silence in this pulse either.
  const sleepLine = require('./lib/stuckPiggyback.js').noteSleep({ folder: FOLDER, cfg: CONFIG, tasks: seen.tasks });
  const silentAll = findSilent(seen, { rows: log.rows });
  // AUTO-UNBLOCK-1 fix round 2: null when the facts could not be read, so the gone marks stay (goneList is [] then).
  const goneFacts = findGone(seen, seen.tasks ?? [], log.goneRows(), { failed: null });
  const goneList = goneFacts ?? [];
  // FR-58: one gate queue read for the sweep and for GONE/SILENT; a track waiting there gets WAITING instead.
  const gate = gateSnapshot();
  const waiting = gateWaiting([...silentAll, ...goneList].map((x) => x.id), gate);
  // AUTONOMY-FINISH-1: an automatic receive whose run ended gets its final state, and its reviewer lines or READY TO
  // MERGE become items (its output is marked read only after the pulse is printed, below).
  const recvEnd = autoReceiveEndStep(seen, { heldIds });
  // GATE-AUTO-RECV: before the sweep, so the sweep sees the receive run it started (and starts no second one).
  const autoRecv = autoReceiveStep(seen, { found, scratch });
  // HF2-PULSE (B1b): a silent or gone track whose report is not a delivery gets its line naming the report; the sweep
  // does not resume it by itself (the report may say why it stopped).
  const badReports = notDeliveredReports(seen, [...silentAll, ...goneList].map((x) => x.id));
  const sweep = stuckSweep(seen, {
    scratch: scratch === '<scratchpad>' ? null : scratch,
    found,
    silentAll: silentAll.filter((x) => !badReports.has(x.id)),
    goneList: goneList.filter((x) => !badReports.has(x.id)),
    gate,
    args,
  });
  // BM-AUDIT-2 (P1-1): one reader of the evidence store for the auto batch's count and the MERGE BATCH item (read once,
  // and only when one of them needs it); both get this pulse's queue, so neither reads queue.json again.
  const entries = evidenceReader();
  // GATE-AUTO-DEFER: the deferrable LOWs into the batch task before the auto batch counts what is ready to merge.
  // WINHIDE-2 (review L1): the defer's precheck compares against heads read just before the step, not at pulse start.
  refreshPulseRound();
  const autoDefer = autoDeferStep(seen);
  if (autoDefer.changed) refreshPulseRound(); // a review-item call ran: read the heads again if asked
  // AUTONOMY-FINISH-1: a defer that ran may have edited queue.json; every automatic step after it (fix, batch, hold)
  // reads the queue again, once (held tasks left out as above where `seen` was used), and the deliveries from it.
  // null (the read failed): nothing more automatic this pulse.
  // cicd-RV53: which queue each later step reads is lib/autonomy.js afterDefer (pinned by its unit test).
  const steps = AU.afterDefer({ changed: autoDefer.changed, queue, seen, found, heldIds, read, deliveries: findDeliveries });
  const { fresh, found: freshFound } = steps;
  // GATE-AUTO-FIXPREP: fix round 1 that receive prepared, sent by itself only on a red proven the track's own.
  const autoFix = fresh ? autoFixStep(fresh, { entries }) : { items: [], quiet: [] };
  const auto = fresh
    ? autoBatchStep(fresh, { found: freshFound, entries })
    : { started: false, active: false, lines: ['(auto fix and auto batch: queue.json could not be read again after the auto defer; nothing more automatic this pulse)'], quiet: [] };
  if (auto.started) refreshPulseRound(); // an inline batch run (test seam) may have moved the base
  const hungLines = hungBlockLines(queue, heldIds); // SLOT-FREE-2 A4: a hung receive or merge run gets an open block and is named
  // AUTO-UNBLOCK-1: a review task that waits on the owner and blocks waiting work is parked (its files released) and
  // continued once answered; START and JAMMED then read the queue as it is after that step.
  // GATE-AUTO-HOLD (autonomy.transitions safe or full): resume idle merged partials, after AUTO-UNBLOCK-1.
  // AUTONOMY-FINISH-1 (review H1): both steps read the queue as it is after the auto defer.
  // PARK-MERGE-1B: auto-unblock is the one park engine and runs first (always on); the hold step then only resumes an
  // idle merged partial, on the queue as the unblock step left it.
  const unblock = autoUnblockStep(steps.unblock, { heldIds, gone: goneFacts, gateWaiting: waiting.ids, reviewRows: log.rows });
  const afterUnblock = unblock.changed ? read() : steps.unblock;
  const hold = steps.hold
    ? autoHoldStep(afterUnblock, { heldIds, scratch, rows: log.rows })
    : { items: [], lines: ['(auto hold: queue.json could not be read again after the auto defer; nothing is resumed this pulse)'], quiet: [], changed: false };
  const afterHold = hold.changed ? read() : afterUnblock;
  // REENTRY-AUTO-RESUME-1: a REENTRY CONFLICT's fix round prepared (one START REENTRY FIX item), or a round of it no
  // agent took given back after its TTL; START, JAMMED and the REENTRY CONFLICT lines read the queue after it.
  const reentryAuto = steps.hold ? autoReentryStep(afterHold, { heldIds, scratch }) : { items: [], lines: [], changed: false };
  const afterReentry = reentryAuto.changed ? read() : afterHold;
  // BATCH-AUTO-PACK-1: the batch queue is packed last, so START names the packed task in this same pulse.
  const pack = steps.hold ? autoPackStep(afterReentry) : { lines: [], changed: false };
  const afterPack = pack.changed ? read() : afterReentry;
  // TYPE-TRIGGER-1: a task type's own task after a merge or on its schedule, before START so that an approved one is named.
  const typeTriggers = fromTrackWorktree() ? { lines: [], made: false } : require('./lib/typeTriggers.js').tick({ folder: FOLDER, cfg: CONFIG, queue: afterPack, edit, ...triggerReads() });
  const live = typeTriggers.made ? read() : afterPack;
  if (unblock.changed || hold.changed || reentryAuto.changed || pack.changed) refreshPulseRound(); // the queue moved: read the heads again if asked
  // AUTO-MERGE-ONE-1: a READY TO MERGE wake whose task the auto merge took this pulse is left out (its AUTO MERGE line says it).
  const recvItems = recvEnd.items.filter((l) => !auto.merging?.has(String(l).match(/^READY TO MERGE (\S+):/)?.[1]));
  // ADV-REVIEW-1: the adversarial review of the base branch, last: it reads nothing of the steps above and never throws.
  const advReview = advReviewStep();
  projectsGlanceStep(live); // PROJECTS-GLANCE-1: this project's own summary for the boards of your other projects, silent
  return {
    held, heldIds, seen, found, log, sleepLine, silentAll, goneList, waiting, badReports, entries, recvEnd, recvItems, autoRecv, sweep,
    autoDefer, autoFix, auto, hungLines, unblock, hold, reentryAuto, pack, typeTriggers, live, advReview,
  };
}

/**
 * WAKE-ONCE-1: `wait --pulse-step`, the event pulse's half that acts (cli/wait.mjs starts it, not for people; under wait,
 * not a flag here, because pulse-check is a read-only command in the permission rules): the same automaticSteps, then
 * only what is new. Nothing new: exit 0, and only what a step did by itself is printed. Something
 * new: PULSE ACTION: <n>, the items, exit EXIT_ACTION. An item a step made by acting is new by nature; a STUCK, HUNG or
 * auto batch line is new until a pulse has said it (lib/pulseSaid.js). It writes no orchestrator marker and marks no
 * run said, and it prints straight to the waiter's own output, so what it says is not lost if the waiter dies.
 */
export function cmdWakeStep(args = {}) {
  beginPulseRound();
  try {
    wakeRound(args);
  } finally {
    endPulseRound();
  }
}

/**
 * REPORT-JOIN-1: the reviews with a held report nobody has acted on, or with every report in and nobody acting, as
 * { items, held }, each { id, line, once } (lib/reportJoin.js pulseItems). `once` is the pulseSaid entry: said again when it changes
 * or after an hour. `held`: the clean rounds of tasks held back from merge (pause --merges --task), display lines and no items.
 */
export function reviewJoinItems(queue, { heldIds = new Set(), folder = FOLDER, now = Date.now() } = {}) {
  try {
    const RJ = require('./lib/reportJoin.js');
    const all = RJ.pulseItems(RJ.liveOf(folder, queue), { now, cli: CLI, holdOf: (o) => taskMergeHold(queue, o) }).filter((x) => !heldIds.has(x.id));
    const pick = (held) => all.filter((x) => x.held === held).map((x) => ({ id: x.id, line: x.line, once: { key: `review-join ${x.id}`, sig: x.sig, kind: 'stuck' } }));
    return { items: pick(false), held: pick(true) };
  } catch {
    return { items: [], held: [] }; // error-ignored: the rest of the pulse
  }
}

/** The key prefix endedHelpers keeps its memory under (lib/pulseSaid.js); the event pulse's own keys start with `wake ` too. */
const HELPER_KEY = 'wake helper ';

/**
 * CDX-STATUS-1: the reviewers and triage helpers Ravenseat started that have ended, as wait says them (lib/reviewerStart.js
 * helperItems), each once per session, also when wait said it: a client that is not woken never read that. mark(), called
 * once the lines are printed, notes them for both kinds of waiter, so wait does not name them again.
 * @returns {{ items: { id: string, key: string, line: string }[], lines: string[], mark: () => void }} lines: display only
 */
export function endedHelpers(queue, { folder = FOLDER, scratch = null, heldIds = new Set(), cursor = null, full = false, skip = false, runs } = {}) {
  try {
    const RVS = require('./lib/reviewerStart.js');
    const at = { cli: CLI, scratch };
    const all = RVS.helperItems((runs ?? RVS.helperRuns)(queue, at), at).filter((x) => !heldIds.has(x.id));
    const said = PS.apply(folder, all.map((x) => x.line), {
      cursor, full, skip, cli: CLI, remindMin: Infinity, keep: (key) => !key.startsWith(HELPER_KEY),
      once: new Map(all.map((x) => [x.line, { key: `wake ${x.key}`, sig: x.key, kind: 'wake' }])),
    });
    const items = all.filter((x) => !said.hidden.has(x.line));
    return { items, lines: [], mark: () => (skip ? [] : [true, false]).forEach((pulse) => noteEnded(items, { pulse, folder })) };
  } catch (e) {
    return { items: [], lines: [`(the reviewer runs could not be read: ${e?.message ?? e})`], mark: () => {} };
  }
}

/** The RESUME, STUCK and IDLE items (lib/reviewIdle.js); an IDLE line whose merge waits for a hold goes to `display`. */
export function idleFor(queue, display) {
  return require('./lib/reviewIdle.js').reviewIdleItems(queue, {
    idleMin: CONFIG.stuck?.reviewIdleMin ?? 60, cli: CLI, mergeHeld: !!L.mergeHoldOf(queue), holdOf: (o) => taskMergeHold(queue, o), display,
  });
}

/**
 * SMALL11-REST-1: a cut-off merge (lib/cutOff.js cutOffMerge, or null) of a task held back from merge gives the hold's reason in
 * place of the merge command, and `held: true`. Not once its commit is in the base: that merge is only finished.
 */
export function heldCutOff(queue, task, cut) {
  const hold = cut && !cut.merged ? taskMergeHold(queue, task) : null;
  return hold ? { ...cut, held: true, line: cut.line.replace(/Next: .*$/s, () => require('./lib/reviewIdle.js').holdSentence(hold)) } : cut;
}

/**
 * RESUME-NAMES-1: the merges that were cut off and the reviewers nobody waits for any more, as { id, line, once }
 * (lib/cutOff.js cutOffItems). `skip`: the ids another line of this pulse names already (a cut-off merge is said anyway).
 * `held: true` on a merge that waits for a hold (heldCutOff): the caller shows the line, and it is no item.
 */
export function cutOffItems(queue, { skip = new Set(), folder = FOLDER, rows = () => [], reportsOf = reviewReportsFor, now = Date.now() } = {}) {
  try {
    const CO = require('./lib/cutOff.js');
    let holder;
    const running = (o, state) => {
      if (holder === undefined) holder = ML.heldBy(folder);
      return holder?.task === o.id || Boolean(stillFinishing(state));
    };
    const waits = new Set();
    const mergeOf = (o) => {
      const state = ML.readState(folder, o.id);
      const cut = state && heldCutOff(queue, o, CO.cutOffMerge(o, { state, running: running(o, state), branchTip: taskTip(o), inBase: (sha) => containsCommit(sha, BASE), cli: CLI }));
      if (cut?.held && !cut.stopped) waits.add(o.id); // a stopped one gives no line of its own
      return cut;
    };
    return CO.cutOffItems(queue, { mergeOf, reportsOf, rows, tipOf: taskTip, exists: fs.existsSync, skip, now, cli: CLI }).map((x) => (waits.has(x.id) ? { ...x, held: true } : x));
  } catch {
    return []; // error-ignored: the rest of the pulse
  }
}

/**
 * The usage limit pause as `orchestrator pulse` says it (lib/usageLimit.js pauseLines): { look: items, lines: display only }.
 * A run --once tick is not the orchestrator reading, so it leaves the end of the pause for the next pulse.
 */
export function usageLimitSaid(queue, { folder = FOLDER, cfg = CONFIG, stopNow = L.usageLimitGuard, skip = false } = {}) {
  if (skip) return { look: [], lines: [stopNow()?.message].filter(Boolean) };
  try {
    return require('./lib/usageLimit.js').pauseLines(folder, { tasks: queue.tasks, cfg, stopNow, cli: CLI });
  } catch (e) {
    return { look: [], lines: [`(the usage limit pause could not be read: ${e?.message ?? e})`] };
  }
}

/** The key sayStaged keeps its memory under (lib/pulseSaid.js); the event pulse and the pulse's other lines only keep it. */
const STAGED_KEY = 'staged files';

/**
 * FLOW-SHOW-1: the STAGED FILES line (cli/pulse/collect.mjs stagedFiles) as a list of one line or none: once per set of
 * files, with no reminder, and again when that set was cleared in between. null (not known, or no task waits) keeps what was said.
 */
export function sayStaged(staged, { folder = FOLDER, cursor = null, full = false, skip = false } = {}) {
  if (!staged) return [];
  const lines = staged.line ? [staged.line] : [];
  const said = PS.apply(folder, lines, {
    cursor, full, skip, cli: CLI, remindMin: Infinity,
    once: new Map(lines.map((l) => [l, { key: STAGED_KEY, sig: staged.files.join('\n'), kind: 'staged' }])),
    keep: (key) => key !== STAGED_KEY,
  });
  return lines.filter((l) => !said.hidden.has(l));
}

/** The round of cmdWakeStep. */
function wakeRound(args) {
  const s = automaticSteps(read(), args, scratchText(args.scratchpad));
  const PW = require('./lib/pulseWake.js');
  const repeated = [...s.hungLines, ...(s.auto.items ?? []), ...(s.advReview.runs ?? [])];
  const once = new Map(repeated.map((l) => [l, PW.wakeKey(l)]));
  // AGY-WAIT-REST-1: a push that is due wakes the session where the pulse may not start it. Elsewhere pulse-check starts it.
  const push = require('./lib/waitMode.js').endsWithCommand(FOLDER) ? pulseRetry({ cfg: CONFIG, folder: FOLDER, root: process.env.QUEUE_GIT ?? MAIN_TREE }).item : null;
  if (push) once.set(push, PW.wakeKey(push));
  for (const x of reviewJoinItems(s.live, { heldIds: s.heldIds }).items) {
    repeated.push(x.line);
    once.set(x.line, { key: `wake ${x.once.key}`, sig: x.once.sig, kind: 'wake' });
  }
  // This caller's own keys; a STUCK display line of the sweep is not printed here, so its memory is only kept.
  const display = new Set(s.sweep.lines.map((l) => PS.describe(l)?.key));
  const prs = prFollowStep(s.live, { heldIds: s.heldIds, cursor: readCursor(), offline: false, remindMin: Infinity });
  const keep = (key) => display.has(key) || key.startsWith(HELPER_KEY) || key.startsWith(PR_SAID_KEY) || !(key.startsWith('wake ') || key.startsWith('stuck '));
  const scheduled = scheduledCi();
  const all = [
    ...scheduled.items,
    ...withoutHeld([...s.recvItems, ...s.sweep.items, ...repeated, ...s.autoFix.items, ...s.hold.items, ...s.reentryAuto.items], s.heldIds).items,
    ...(s.unblock.items ?? []),
    ...s.advReview.items,
    ...(push ? [push] : []),
    ...prs.items.map((x) => x.line),
  ];
  const said = PS.apply(FOLDER, all, { cursor: readCursor(), cli: CLI, once, keep, remindMin: Infinity }); // the hourly reminder is pulse-check's
  const items = all.filter((l) => !said.hidden.has(l));
  const did = PW.actedLines([
    ...s.autoRecv.lines, ...s.autoDefer.lines, ...s.sweep.lines, ...s.auto.lines, ...s.hold.lines, ...s.unblock.lines, ...s.reentryAuto.lines,
    ...autonomyLogLines({ session: 'wait-pulse' }),
  ]);
  const lines = [...(items.length ? [`PULSE ACTION: ${items.length}`, ...items] : []), ...s.recvEnd.held, ...did, ...s.pack.lines, ...(s.typeTriggers.fault ? [] : s.typeTriggers.lines), ...s.advReview.lines];
  if (lines.length) console.log(lines.join('\n'));
  for (const mark of s.recvEnd.show) mark(); // printed: only now is the receive's output marked read
  for (const mark of s.advReview.marks) mark();
  scheduled.mark();
  process.exitCode = items.length ? EXIT_ACTION : 0;
}

/** The pulse itself, inside the round cmdPulseCheck opened. */
function pulseRound(args, ciRecheckLine) {
  const queue = read();
  // The marker, as orchestrator pulse writes it (--session, otherwise QUEUE_SESSION, otherwise the previous name).
  pulseCursor('pulse-check');
  const scratch = scratchText(args.scratchpad);
  const cloud = cloudPulseItems(queue);
  const {
    held, heldIds, seen, found, log, sleepLine, silentAll, goneList, waiting, badReports, entries, recvEnd, recvItems, autoRecv, sweep,
    autoDefer, autoFix, auto, hungLines, unblock, hold, reentryAuto, pack, typeTriggers, live, advReview,
  } = automaticSteps(queue, args, scratch);
  // TRACK-ENDQ-1: an ENDED line replaces the task's RECEIVE line (receive alone would refuse it); a task a hung or sweep
  // line already names keeps that line only.
  const hung = hungItems(seen, scratch, { silentAll, goneList, drop: sweep.drop, waiting: waiting.ids, rows: log.rows, badReports });
  const earlier = new Set([...hung, ...sweep.items].flatMap((l) => String(l).split(': ')[0].split(/[\s,]+/)));
  const ended = endedItems(seen).filter((x) => !earlier.has(x.id));
  const endedIds = new Set(ended.map((x) => x.id));
  // PULSE-INFLIGHT-1: a delivery whose receive run is live (the run registry `receive --wait` reads; a dead run does
  // not count) gets one RECEIVING display line instead of its RECEIVE action, so it alone gives no exit 13.
  const inflight = require('./lib/pulseWake.js').inflightReceives(
    found.filter((d) => !endedIds.has(d.id) && !autoRecv.hide.has(d.id)),
    PR.runFacts(FOLDER, Date.now()),
  );
  const { items: joined, held: joinedClean } = reviewJoinItems(live, { heldIds });
  const helpers = endedHelpers(live, {
    heldIds, full: args.full, scratch: scratch === '<scratchpad>' ? null : scratch, cursor: readCursor(), skip: process.env.QUEUE_TICK === 'run-once',
  });
  // The open pull requests (cli/prFollow.mjs): a task whose work waits for people on GitHub gets no IDLE or JAMMED line.
  const prs = prFollowStep(live, { heldIds, cursor: readCursor(), full: args.full, skip: process.env.QUEUE_TICK === 'run-once' });
  const head = [
    ...deliveryItems(seen, scratch, inflight.keep),
    ...prs.items.map((x) => x.line),
    ...helpers.items.map((x) => x.line),
    ...joined.map((x) => x.line),
    ...hung,
    ...ended.map((x) => x.line),
    ...sweep.items,
    ...hungLines,
    ...cloud.action,
    ...recvItems,
    ...(auto.items ?? []),
    ...runItems().filter((l) => !recvEnd.runIds.has(String(l).split(' ')[1])),
    ...processItems(),
    ...wiringItems(queue),
    ...fixRouteItems(queue),
    ...autoFix.items,
  ];
  // REVIEW-PILE: a review task with no other line gets RESUME/STUCK/IDLE (lib/reviewIdle.js); one already named above
  // (open wiring, a delivery) is not listed twice.
  const named = (id) => head.some((l) => new RegExp(`(^|\\s)${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[:\\s]`).test(l));
  // RESUME-NAMES-1: before IDLE and JAMMED, so a task named here keeps this line only.
  const cutAll = cutOffItems(live, { skip: new Set(live.tasks.filter((o) => o.status === 'review' && named(o.id)).map((o) => o.id)), rows: log.rows });
  const cutOff = cutAll.filter((x) => !x.held);
  head.push(...cutOff.map((x) => x.line));
  // PULSE-IDLE-1: start first (its slot reading feeds JAMMED); a JAMMED holder line replaces that task's IDLE line.
  const startState = {};
  const starts = startItems(live, scratch, startState);
  require('./lib/lifecycle.js').pulse(live, startState); // HOOKS-1 owner.needed and queue.idle, fail-open
  const jammed = jammedFor(live, startState, { heldIds, found, reviewRows: log.rows });
  // HF-FLOW-A: while merges are held an IDLE line (its next step a merge that exits 15) is a display line, no wake.
  const RI = require('./lib/reviewIdle.js');
  const idleShown = [];
  const notNamed = (l) => {
    const id = l.split(' ')[1].replace(/:$/, '');
    return !named(id) && !jammed.ids.has(id) && !prs.waits.has(id);
  };
  // HF2-PULSE (B2e): the queue as it is after this tick's hold and unblock steps, as START and JAMMED read it: a task
  // the tick parked or continued got an IDLE line for its old state before.
  const idleItems = idleFor(live, idleShown).filter(notNamed);
  // MERGE-HOLD-TASK-1: one display line per task held back from merge: JAMMED, else its cut-off merge, else REVIEW IN, else IDLE.
  const cutHeld = cutAll.filter((x) => x.held && !heldIds.has(x.id) && !jammed.ids.has(x.id));
  const cutIds = new Set(cutHeld.map((x) => x.id));
  const joinedHeld = [...cutHeld, ...joinedClean.filter((x) => !named(x.id) && !jammed.ids.has(x.id) && !cutIds.has(x.id))];
  const joinedIds = new Set(joinedHeld.map((x) => x.id));
  // HF-FLOW-A: a held task that blocks waiting tasks, said once per state as a display line (lib/pulseSaid.js).
  let heldBlocks = [];
  try {
    heldBlocks = require('./lib/pulseJammed.js').heldBlockLines(live, { heldIds, cli: CLI });
  } catch {
    heldBlocks = []; // error-ignored: the rest of the pulse
  }
  let reentry = [];
  try {
    reentry = RI.reentryConflictItems(live, { cli: CLI, busy: busyIds() }).filter((l) => {
      const id = l.split(' ')[2].replace(/:$/, '');
      return !named(id) && !jammed.ids.has(id); // a JAMMED line for it names the same fix round
    });
  } catch {
    reentry = []; // error-ignored: the rest of the pulse
  }
  const rawItems = [
    ...head,
    ...hold.items,
    ...reentryAuto.items,
    ...idleItems,
    ...reentry,
    ...jammed.items.filter((l) => {
      const id = String(l).split(': ')[0].split(' ')[1];
      return !id || (!named(id) && !prs.waits.has(id)); // a holder another line names already (RECEIVE, WIRING ...) keeps that line only
    }),
    ...(auto.active ? [] : batchItems(live, { entries })),
    ...conflictPulseItems({ queue }),
    ...autoAcceptItems(queue),
    ...require('./lib/quarantine.js').pulseItems({ config: CONFIG, folder: FOLDER }),
    ...starts,
    ...grantStartItems(live, scratch),
    ...drainedItems(queue),
    // STALL-WAKE-1: nothing moved for stall.minutes while work could run (idle-ok silences it until the state changes).
    ...stallItems(live, seen, { startState, found, keep: inflight.keep, goneList, waitingIds: waiting.ids, entries }),
  ];
  // Any other item that names a held task (a conflict, a wiring item ...) is left out too.
  const { items: keptItems } = withoutHeld(rawItems, heldIds);
  // PARK-MERGE-1B: an ACTION LATE START item is shown once (the reclaim mark keeps the next pulse from asking again), so
  // it is never left out for a held task and pulseSaid never hides it (no CONFLICTS or STUCK head).
  // PPM-2: push mode per-merge: a failed background push is retried once its backoff is due (a pending tip is taken
  // along); one display line only on a failure or a pause, never the exit code. AGY-WAIT-REST-1: on a host where the pulse
  // may start nothing, a push that is due is an item with its command.
  const push = pulseRetry({ cfg: CONFIG, folder: FOLDER, root: process.env.QUEUE_GIT ?? MAIN_TREE });
  const limit = usageLimitSaid(live, { skip: process.env.QUEUE_TICK === 'run-once' });
  const scheduled = scheduledCi();
  const allItems = [...limit.look, ...scheduled.items,...keptItems, ...(unblock.items ?? []), ...advReview.items, ...(advReview.runs ?? []), ...(push.item ? [push.item] : [])];
  // TOKEN-5 (lib/pulseSaid.js): a CONFLICTS or STUCK line shown in full before and unchanged since is left
  // out (items and the sweep's display lines alike) and named on one Unchanged line; --full shows every line. A run
  // --once tick (QUEUE_TICK) neither filters nor marks: it is not the orchestrator reading the lines.
  const said = PS.apply(FOLDER, [...allItems, ...sweep.lines, ...heldBlocks], {
    cursor: readCursor(),
    full: args.full,
    skip: process.env.QUEUE_TICK === 'run-once',
    cli: CLI,
    keep: (key) => key.startsWith('wake ') || key === STAGED_KEY,
    once: new Map([...ownerOnlyLines(live, allItems), ...[...joined, ...cutOff].filter((x) => x.once).map((x) => [x.line, x.once])]), // WAKE-ONCE-1: what only waits on the owner is said once, until it changes
  });
  const items = allItems.filter((l) => !said.hidden.has(l));
  const lines = items.length ? [`ACTION: ${items.length}`, ...items] : ['SILENT'];
  lines.push(...limit.lines); // CODEX-QUOTA-PAUSE-1: display only, as the hold and drain lines
  if (sleepLine) lines.push(sleepLine); // SLEEP-GAP-1: display only, never an item or the exit code
  if (said.line) lines.push(said.line);
  lines.push(...helpers.lines);
  // IN-18: while the queue is drained, one display line after the first (never an item, never the exit code), so a
  // pulse after a compaction still knows not to start new tracks. A plain SILENT is two lines only while drained.
  const drain = L.drainLine(queue, CLI);
  if (drain) lines.push(drain);
  if (args.awayStop?.line) lines.push(args.awayStop.line); // DX-3: AWAY RUN LIMIT, a display line on the tick that set the drain
  // MERGE-HOLD-1: one HOLD line while merges wait for a push proof (display only, never an item or the exit code).
  const mergeHold = L.mergeHoldLine(queue, CLI);
  if (mergeHold) lines.push(mergeHold);
  lines.push(...sayStaged(stagedFiles(live, { found, heldIds }), { cursor: readCursor(), full: args.full, skip: process.env.QUEUE_TICK === 'run-once' }));
  // HF-FLOW-A: what waits for the hold (IDLE, JAMMED with a merge next) and the held tasks that block waiting work.
  lines.push(...joinedHeld.map((x) => x.line), ...idleShown.filter((l) => notNamed(l) && !joinedIds.has(l.split(' ')[1].replace(/:$/, ''))), ...(jammed.display ?? []), ...heldBlocks.filter((l) => !said.hidden.has(l)));
  if (ciRecheckLine) lines.push(`CI recheck: ${ciRecheckLine}`);
  if (push.line) lines.push(push.line);
  lines.push(...prs.lines);
  const autoSyncLine = pulseAutoSync(); if (autoSyncLine) lines.push(autoSyncLine);
  // JAM-9: what the sweep fixed, and the stuck states that wait on the owner (display, never the exit code).
  // FR-58: first the tracks waiting in the gate queue, whose WAITING line replaced their GONE or SILENT line.
  lines.push(...inflight.receiving.map((x) => x.line), ...recvEnd.lines, ...recvEnd.held, ...autoRecv.lines, ...autoDefer.lines, ...waiting.lines, ...sweep.lines.filter((l) => !said.hidden.has(l)), ...auto.lines);
  // AUTO-UNBLOCK-1: what the queue parked or continued by itself on this tick (display, never the exit code).
  lines.push(...hold.lines, ...unblock.lines, ...reentryAuto.lines, ...pack.lines, ...typeTriggers.lines, ...advReview.lines);
  // HF2-GATE: the state of a cut-off or running batch run (lib/tidy.js batchStateLine; display, never the exit code).
  try {
    const tasksWithArchive = [...(live?.tasks ?? []), ...Object.entries(live?.archived ?? {}).map(([k, v]) => ({ id: k, status: typeof v === 'string' ? v : v?.status }))];
    const batchLine = require('./lib/tidy.js').batchStateLine(FOLDER, tasksWithArchive, { cli: CLI });
    if (batchLine) lines.push(batchLine);
  } catch {
    // error-ignored: a display line only; the batch run's own commands report its state
  }
  // AUTONOMY-LOG-1: every automatic decision of this tick into auto-transitions.log.jsonl; a new skip says AUTO SKIP once.
  lines.push(...autonomyLogLines({ session: args.session ?? process.env.QUEUE_SESSION ?? readCursor()?.session ?? null }));
  // CLEANUP-1: the one cleanup sweep (cli/cleanupSweep.mjs), at most every 15 min; a line only when it removed something.
  lines.push(...pulseSweep({ main: MAIN_TREE }));
  lines.push(...withoutHeld(sweepPulseLines(live, { slotsFree: startState.slotsFree, starting: starts.length }), heldIds).items);
  if (items.length || args.includeOwner) lines.push(...autoDefer.quiet, ...autoFix.quiet, ...hold.quiet, ...auto.quiet);
  if (items.length || args.includeOwner) {
    const gq = gateQueueLine();
    if (gq) lines.push(gq);
    const ql = quotaLine(queue);
    if (ql) lines.push(ql);
    const qaLine = require('./lib/logic/evidence.js').qaPulseLine(live ?? queue, undefined, CLI); // QA-OFFER-1: the offer + the unverified count
    if (qaLine) lines.push(qaLine);
    const hl = heldLine(held);
    if (hl) lines.push(hl);
    // CI-PROOF-CADENCE-1 (lib/pushCheck.js): many unpushed commits with no full run or CI proof; display only.
    const proof = require('./lib/pushCheck.js').proofNote({
      git: gitRead, folder: FOLDER, cfg: CONFIG, from: `refs/remotes/${REMOTE}/${BASE}`, to: `refs/heads/${BASE}`, branch: BASE,
      readLog: (from) => require('./lib/timeLogArchive.js').readText(TIME_LOG, { from }), cli: CLI,
    });
    if (proof) lines.push(proof.line);
  }
  if (args.includeOwner) {
    const owner = ownerLine(queue, cloud.owner);
    if (owner) lines.push(owner);
  }
  console.log(lines.join('\n'));
  // AUTONOMY-FINISH-1: the lifted receive output is in the pulse now; only then is it marked read (.shown.json). A line
  // TOKEN-5 hid was printed in full before, so it counts as shown too.
  for (const mark of recvEnd.show) mark();
  helpers.mark();
  scheduled.mark();
  // ADV-REVIEW-1: said now. A run --once tick is not the orchestrator reading, so its lines come again.
  if (process.env.QUEUE_TICK !== 'run-once') for (const mark of advReview.marks) mark();
  // AW-5: SILENT with no running track closes an open queue session (one queue-idle row; nothing when none is open).
  if (!items.length) logQueueSession({ kind: 'quiet', queue });
  // exitCode, not process.exit: output to a pipe is written in full before the process ends.
  // TOKEN-5: --agent exits 0 on ACTION too (the status is the first line), so a model's pulse is no failed call; a
  // script without --agent keeps 13.
  process.exitCode = items.length && !args.agent ? EXIT_ACTION : 0;
}
