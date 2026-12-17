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
//   SILENT                       (one line, exit 0): nothing to do; the session answers one line and stops.
//   ACTION: <n>                  (exit 13), then one line per item: what, and the exact next command.
// The items, each from the same check the other commands use (nothing is measured a second way here):
//   RECEIVE <id>   a track delivered (track-result.md with a RESULT line, not received yet; cli/tracks.mjs findDeliveries);
//                  while a live receive run names it, a display line `RECEIVING <id> (run <runId>, N min)` instead (PULSE-INFLIGHT-1)
//   NO AGENT <id>  a track marked running (or a round prepared) that no agent took (findWithoutAgent, limits.noAgentMin grace, 15 min);
//                 a prepared round names fill --only-rounds (FR-46), which prints its agent line and starts nothing new
//   GONE <id>      a running attempt whose agent is gone: quiet for limits.silentMin and its session ended or another
//                  session took over (findGone, IN-16); replaces that task's SILENT line; resume --reason context recovers it
//   SILENT <id>    a running track with no sign of life for limits.silentMin minutes (findSilent; 0 = off)
//   START <n>      free slots and tasks that can start now (selectNext, after the start guards: budget, night pause,
//                  wind-down, load, usage limit; tasks waiting on an intake triage verdict count when its step is due)
//   JAMMED <id>    PULSE-IDLE-1 (lib/pulseJammed.js): more free slots than tasks that can start (PULSE-JAMMED-2), and a
//                  review or picked task with no agent holds the files or dependencies waiting tasks need (the show --full blockers); its next command by state. A
//                  plain `JAMMED:` line names the root dependency when 5 or more tasks wait only on dependencies
//   REENTRY CONFLICT <id>  HF-FLOW-A (lib/reviewIdle.js): back from a park with a conflict and no agent; resume --reason
//                  fix. Said once per state (lib/pulseSaid.js). While merges are held (MERGE-HOLD-1) an IDLE or JAMMED
//                  line whose next step is a merge is a display line; `HELD <id> blocks <n> ...` (display, once per
//                  state) names a held task that blocks waiting work.
//   START REENTRY FIX <id>  REENTRY-AUTO-RESUME-1 (lib/reentryAutoResume.js): under autonomy.transitions safe or full,
//                  a REENTRY CONFLICT with fix-round budget left, a free slot and no hard conflict gets its resume --reason
//                  fix from the pulse (once per conflict) and this item; a round no agent took within
//                  attempts.reservationTtlMin is closed (abandoned) and the task waits with its REENTRY CONFLICT line again.
//   RUN <id>       a wait-mode run (lib/waitMode.js) that finished while nobody waited for it; said on one tick only
//                  (FR-57: <dataFolder>/pulse-check-said.json remembers it), so old runs do not fill every ACTION list
//   STALL <n> min  STALL-WAKE-1 (lib/stallFingerprint.js): the queue's fingerprint has not changed for stall.minutes
//                  (default 20, floor 10, off) while work could run; `idle-ok --reason` silences it until it changes
// A track whose agent waits in the gate queue or holds a slot there gets `WAITING <id>` (display) instead of its GONE,
// SILENT or SPINNING item (FR-58): following GONE then would start a second agent on the same branch.
//   PROCESS <pid>  a process Ravenseat started that outlived its starter or its time budget (lib/processGuard.js,
//                  processGuard.sweep), with the command that stops it and what it started
//   WIRING <id>    open wiring items on a task whose merge ran (done, or a merge state with the merge step done)
//   DRAINED        the queue is drained (pause --drain, IN-18) and nothing runs any more; said once (drain.idle_said).
//                  While drained, the line "Queue drained since ..." follows the first line (display only).
// And what only `orchestrator pulse` acts on, so a loop that runs only this command loses none of it:
//   CLOUD <id>     a cloud track that finished (collect auto or off), stopped, or has a tip this repo has not read
//                  (cloudParts.mjs cloudPulseItems: one ls-remote, no fetch, no cloud-check.json)
//   CONFLICTS      a predicted conflict the pulse has not reported (conflicts.mjs; the cache is left to the pulse)
//   AUTO-ACCEPT    proposals the owner's auto-accept rules would take (tried on a copy of the queue)
//   INSPECTION     recurring failures the pulse's hourly scan would propose (the pure scan, nothing saved)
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
// delivery whose RESULT line has head= equal to its branch tip, gates TARGETED or OK and ownerQuestions=0 is received by
// the pulse itself (a wait-mode run of the same receive; one per pulse; once per task, head and kind, kept in
// <dataFolder>/auto-transitions.json). Its RECEIVE item is left out while that receive runs. Display only:
//   AUTO RECEIVE <id>: receive started ...      NOOP AUTO RECEIVE <id>: already handled ... (the second wake-up)
// Everything else (PARTIAL, RED, owner questions, a head mismatch, an old line without head=) keeps its RECEIVE line.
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
// Said once (TOKEN-5, lib/pulseSaid.js): a CONFLICTS, INSPECTION or STUCK line is shown in full the first time and on
// change (a stable signature per conflict set, inspection set and stuck state with its level, not the raw text); after
// that it is left out and one display line `Unchanged: N conflicts, M inspections[, K stuck] ...` says it is still open
// (never an item: a pulse with only unchanged lines is SILENT plus that line). Shown is not handled: it comes back in full
// on any change, after 60 min, in a new session and with --full; RECEIVE, blocks, RUN and every other line are never
// filtered. Memory: <dataFolder>/pulse-check-shown.json (written only when it changed; never on a run --once tick).
// Exit codes: 0 SILENT, 13 ACTION, 2 usage error (nothing is written then). --agent (TOKEN-5, for a model's pulse
// prompt): ACTION exits 0 too, the status is the first line; 2 stays the usage error. Scripts keep 13.
//
// Used by: queue.mjs (dispatch). Tested in: __tests__/pulseCheckFlow.test.ts.
// =============================================================

// SPLIT-PULSE-1: this file is the command and its wiring. What the pulse reads is in cli/pulse/collect.mjs (read only),
// what it changes in cli/pulse/act.mjs, its text in cli/pulse/format.mjs. The five autonomy executors below (receive,
// defer, fix, hold, re-entry) stay here while tests/guards/pulseTrackWorktreeGuard.test.mjs reads their source here.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { pulseSweep } from './cleanupSweep.mjs';
import { sweepPulseLines } from './sweep.mjs';
import { cloudPulseItems } from './cloudParts.mjs';
import { logEvent, logQueueSession } from './events.mjs';
import { conflictPulseItems } from './conflicts.mjs';
import { a, BASE, CLI, CONFIG, FOLDER, gitRead, HERE, L, MAIN_TREE, PREFIX, pulseCursor, read, readCursor, require } from './context.mjs';
import { evidenceReader } from './merge.mjs';
import { findDeliveries, findGone, findSilent, findWithoutAgent, taskAgents } from './tracks.mjs';
import {
  baseFact, baseHead, batchItems, busyIds, deliveryItems, endedItems, fixRouteItems, fromTrackWorktree, gateQueueLine, gateSnapshot, gateWaiting,
  grantStartItems, hungItems, inspectionItems, jammedFor, notDeliveredReports, autoAcceptItems, pulseLog, quotaLine, redOutput, scratchText,
  slotsNow, startItems, wiringItems,
} from './pulse/collect.mjs';
import {
  autoBatchStep, autoEnv, autonomyLogLines, autoReceiveEndStep, autoUnblockStep, awayLoopEnd, drainedItems, hungBlockLines, note, processItems,
  runItems, setHold, stallItems, stuckSweep, sweepDeps,
} from './pulse/act.mjs';
import { EXIT_ACTION, EXIT_USAGE, heldLine, ownerLine, withoutHeld } from './pulse/format.mjs';

const SW = require('./lib/stuckSweep.js');
const AT = require('./lib/logic/attempt.js');
const PR = require('./lib/pulseRuns.js');
const PS = require('./lib/pulseSaid.js');
const AU = require('./lib/autonomy.js');

// The exports other modules and the tests take from here (each lives in its cli/pulse/ module).
export { EXIT_ACTION, EXIT_USAGE, goneLines, heldLine, sweepDrop, withoutHeld } from './pulse/format.mjs';
export { autonomyLogLines, autoUnblockStep, cmdAutoBatchRun, stuckPiggyback, stuckPiggybackReport } from './pulse/act.mjs';
export { LABEL_HEAD_BYTES, labelFromHead, pulseLog, timeLogRowsFrom } from './pulse/collect.mjs';

const OW = require('./lib/ownerWait.js');

const USE =
  'Use: ravenseat pulse-check [--session "<name>"] [--scratchpad <dir>] [--include-owner] [--agent] [--full] [--until <HH:MM|ISO> [--max-ticks <n>]]' +
  ' | pulse-check --hold <id> --reason "<why>" | pulse-check --unhold <id>';
const WITH_VALUE = {
  '--session': 'session',
  '--scratchpad': 'scratchpad',
  '--until': 'until',
  '--max-ticks': 'maxTicks',
  '--hold': 'hold',
  '--unhold': 'unhold',
  '--reason': 'reason',
};
// TOKEN-5: --agent (ACTION exits 0, for a model's pulse prompt) and --full (every line in full, no Unchanged line).
const FLAGS = { '--include-owner': 'includeOwner', '--agent': 'agent', '--full': 'full' };
const B = require('./lib/logic/base.js');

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
  // PULSE-HOLD-1: --hold needs a reason; --hold and --unhold stand alone.
  if (out.hold != null && out.unhold != null) return { error: '--hold and --unhold are two commands: give one' };
  if (out.hold != null && !String(out.reason ?? '').trim()) return { error: '--hold needs --reason "<why the owner holds it>"' };
  if (out.reason != null && out.hold == null) return { error: '--reason goes with --hold' };
  return out;
}

// ---- Auto-receive (GATE-AUTO-RECV, PL-AUTONOMY-1 step 2; lib/autonomy.js) --------------------------------------

/**
 * The executor of lib/autonomy.js decide for transition #1: with autonomy.transitions safe or full, a DONE delivery
 * whose RESULT head= is its branch tip is received by the pulse itself, as a wait-mode run of the same `receive` the
 * RECEIVE line names (sweepDeps startRun: the orchestrator's own `receive <id>` attaches to it). The key is written to
 * <dataFolder>/auto-transitions.json before the start, so a key gets one attempt; a failed start keeps its RECEIVE line.
 * Returns { lines, hide }: `hide` is the ids whose RECEIVE item a started or still running auto receive replaces. With
 * the switch off it reads and writes nothing. Never throws.
 */
function autoReceiveStep(queue, { found = [], scratch = '<scratchpad>', now = Date.now(), deps = null } = {}) {
  const none = { lines: [], hide: new Set() };
  const mode = AU.modeOf(CONFIG);
  if (mode === 'off' || !found.length) return none;
  if (fromTrackWorktree()) return { ...none, lines: ['(auto receive: pulse-check runs in a track worktree; the RECEIVE lines stay)'] };
  try {
    if (!AU.takeLock(FOLDER, { now })) return { ...none, lines: ['(auto receive: another pulse holds auto-transitions.lock; the RECEIVE lines stay)'] };
    try {
      const memory = AU.readState(FOLDER);
      if (memory == null) return { ...none, lines: [`(auto receive: ${AU.STATE_FILE} in ${FOLDER} does not parse, so nothing is received by itself; the RECEIVE lines stay)`] };
      const deliveries = found.map((d) => {
        const t = (queue.tasks ?? []).find((o) => o.id === d.id);
        const branch = t?.branch ?? `${PREFIX}${d.id}`;
        const tip = String(gitRead(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) ?? '').trim() || null;
        return { ...d, branch, tip };
      });
      const receiving = AU.receivingIds(PR.runFacts(FOLDER, now), SW.receiveClaimIds(FOLDER));
      const actions = AU.decide(queue, { mode, deliveries, memory, receiving });
      const lines = [];
      const hide = new Set();
      let entries = memory;
      const withScratch = scratch === '<scratchpad>' ? [] : ['--scratchpad', scratch];
      const tipOf = (id) => deliveries.find((x) => x.id === id)?.tip ?? null;
      for (const act of actions) {
        const short = String(act.headSha ?? '').slice(0, 12);
        if (act.kind === 'skip' || act.kind === 'noop')
          note('receive', { task: act.taskId, head: act.headSha ?? tipOf(act.taskId), kind: act.kind, reason: act.reason ?? `already handled (${act.entry?.status ?? 'started'})` });
        if (act.kind === 'noop') {
          // The second wake-up for one delivery: one short line. While its receive runs the RECEIVE item is left out; a
          // receive that ended without receiving keeps it (the orchestrator's turn, as before).
          if (act.live) hide.add(act.taskId);
          lines.push(`NOOP AUTO RECEIVE ${act.taskId}: already handled at head ${short} (${act.entry?.status ?? 'started'}${act.entry?.run ? `, run ${act.entry.run}` : ''}${act.live ? ', still running' : ''}).`);
          continue;
        }
        if (act.kind !== 'receive') continue; // skip: never automatic, the RECEIVE line stays as today
        // The key goes to the state before the start (AU.attemptOnce): one attempt, a failed start is not tried again.
        let run = null;
        const res = AU.attemptOnce(
          entries,
          AU.entryFor(act, { now, base: baseHead() }),
          () => {
            run = (deps ?? sweepDeps()).startRun('receive', [act.taskId, ...withScratch]);
            return { run: run?.id ?? null };
          },
          (s) => AU.writeState(FOLDER, s),
        );
        entries = res.entries;
        note('receive', { task: act.taskId, head: act.headSha, kind: 'receive', run: run?.id ?? null, outcome: res.ok ? 'started' : `failed: ${res.error}` });
        if (res.ok) {
          hide.add(act.taskId);
          lines.push(`AUTO RECEIVE ${act.taskId}: receive started at head ${short} (run ${run?.id ?? '?'}, autonomy.transitions ${mode}); its RUN line brings the result.`);
          logEvent([{ schema_v: 1, time: new Date(now).toISOString(), event: 'auto-transition', action: 'started', kind: 'auto-receive', task: act.taskId, head: act.headSha, run: run?.id ?? null }]);
        } else {
          lines.push(`AUTO RECEIVE ${act.taskId}: the receive could not be started (${res.error}); not tried again on this head, its RECEIVE line stays.`);
        }
      }
      return { lines, hide };
    } finally {
      AU.releaseLock(FOLDER);
    }
  } catch (e) {
    return { ...none, lines: [`(auto receive: ${String(e?.message ?? e).split('\n')[0]}; the RECEIVE lines stay)`] };
  }
}

// ---- Auto-defer (GATE-AUTO-DEFER, PL-AUTONOMY-1 step 3; lib/autonomy.js decideDefer) ---------------------------

/** How long the one `review-item <id> --defer-all-L` call may take (it edits the queue under its lock, no gate). */
const AUTO_DEFER_MS = 2 * 60 * 1000;

/**
 * The executor of lib/autonomy.js decideDefer: with autonomy.transitions safe or full, a review task whose open review
 * items (after the registration review-item makes) are only deferrable LOWs, with every chosen reviewer answered for the
 * reviewed commit and a DONE delivery, gets the same `ravenseat review-item <id> --defer-all-L` the orchestrator ran by
 * hand (the command keeps every check of its own: restAllowed, the changed-line skip, the batch task). The key
 * (defer:<id>:<tip>) is written to auto-transitions.json before the call, so a key gets one attempt. A second pulse on
 * the same tip is a NOOP (a `quiet` line, shown with items or --include-owner). With the switch off it reads and writes
 * nothing. `deps` ({ tip(o), reports(o), run(args) }) is for a test double. Returns { lines, quiet, acted, changed }
 * (changed: a review-item call ran, so queue.json may have changed). Never throws.
 */
function autoDeferStep(queue, { now = Date.now(), deps = null } = {}) {
  const none = { lines: [], quiet: [], acted: [], changed: false };
  const mode = AU.modeOf(CONFIG);
  if (mode === 'off') return none;
  const candidates = (queue.tasks ?? []).filter((o) => o.status === 'review' && Array.isArray(o.review_reviewers) && o.review_reviewers.length);
  if (!candidates.length) return none;
  // cicd-RV30 (security L1): the spawned review-item runs in MAIN_TREE, so its own "not from a track worktree" guard
  // never sees the caller; a pulse-check run from a track worktree closes no item by itself.
  if (fromTrackWorktree()) return { ...none, lines: ['(auto defer: pulse-check runs in a track worktree; nothing is deferred from there)'] };
  const entry = path.join(HERE, 'ravenseat.mjs');
  const d = {
    tip: (o) => String(gitRead(['rev-parse', '-q', '--verify', `refs/heads/${o.branch ?? `${PREFIX}${o.id}`}`]) ?? '').trim() || null,
    reports: (o) => require('./lib/reviewItems.js').reportsOf(taskAgents(o), o.review_reviewers, L),
    run: (args) => {
      const r = spawnSync(process.execPath, [entry, ...args], { cwd: MAIN_TREE, encoding: 'utf8', env: autoEnv(), timeout: AUTO_DEFER_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n(${r.error.message})` : ''}`.trimEnd() };
    },
    ...(deps ?? {}),
  };
  try {
    if (!AU.takeLock(FOLDER, { now })) return { ...none, lines: ['(auto defer: another pulse holds auto-transitions.lock; nothing was deferred)'] };
    try {
      const memory = AU.readState(FOLDER);
      if (memory == null) return { ...none, lines: [`(auto defer: ${AU.STATE_FILE} in ${FOLDER} does not parse, so nothing is deferred by itself)`] };
      const done = new Set(memory.map((e) => e?.idempotency_key));
      // The tip first: a handled key needs no transcript read (the NOOP of every later pulse on that tip is cheap), and
      // neither does a task the cheap checks skip anyway (cicd-RV30: AU.deferPrecheck, the same reason decideDefer gives).
      const reviews = candidates.map((o) => {
        const tip = d.tip(o);
        const handled = tip && done.has(AU.keyOf(o.id, String(tip).toLowerCase(), 'defer'));
        return { id: o.id, tip, reports: handled || AU.deferPrecheck(o, tip) ? [] : d.reports(o) };
      });
      const actions = AU.decideDefer(queue, { mode, reviews, memory, cfg: CONFIG });
      const lines = [];
      const quiet = [];
      const acted = [];
      let entries = memory;
      for (const act of actions) {
        const short = String(act.headSha ?? '').slice(0, 12);
        if (act.kind === 'skip' || act.kind === 'noop')
          note('defer', { task: act.taskId, head: act.headSha ?? reviews.find((x) => x.id === act.taskId)?.tip, kind: act.kind, reason: act.reason ?? `already handled (${act.entry?.status ?? 'started'})` });
        if (act.kind === 'noop') {
          quiet.push(`NOOP AUTO DEFER ${act.taskId}: already handled at head ${short} (${act.entry?.status ?? 'started'}).`);
          continue;
        }
        if (act.kind !== 'defer') continue; // skip: never automatic; the review items stay for the orchestrator
        // The key goes to the state before the call (AU.attemptOnce): one attempt per key.
        let r;
        const res = AU.attemptOnce(
          entries,
          { ...AU.entryFor(act, { now, base: baseHead() }), items: act.keys },
          () => {
            r = d.run(['review-item', act.taskId, '--defer-all-L']);
            return AU.deferOutcome(r).patch;
          },
          (s) => AU.writeState(FOLDER, s),
        );
        entries = res.entries;
        const said = AU.deferOutcome(r ?? { code: 1, out: res.error ?? '' }).said;
        note('defer', { task: act.taskId, head: act.headSha, kind: 'defer', outcome: `${res.ok ? 'done' : 'failed'}${said ? `: ${said}` : ''}` });
        acted.push(act.taskId);
        lines.push(
          res.ok
            ? `AUTO DEFER ${act.taskId}: ${CLI} review-item ${act.taskId} --defer-all-L at head ${short} (autonomy.transitions ${mode}): ${said || 'done'}`
            : `AUTO DEFER ${act.taskId}: review-item --defer-all-L ${r?.code === 0 ? 'moved nothing' : `failed (exit ${r?.code ?? 1})`}: ${said}; not tried again on this head, the items stay open.`,
        );
        logEvent([{ schema_v: 1, time: new Date(now).toISOString(), event: 'auto-transition', action: res.ok ? 'done' : 'failed', kind: 'auto-defer-l', task: act.taskId, head: act.headSha, items: act.keys }]);
      }
      // AUTONOMY-FINISH-1: any review-item call may have edited queue.json (a failed one too), so the steps after this
      // one read the queue again (AU.freshQueue).
      return { lines, quiet, acted, changed: acted.length > 0 };
    } finally {
      AU.releaseLock(FOLDER);
    }
  } catch (e) {
    return { ...none, lines: [`(auto defer: ${String(e?.message ?? e).split('\n')[0]}; nothing was deferred)`] };
  }
}

// ---- Auto fix round 1 (GATE-AUTO-FIXPREP, PL-AUTONOMY-1 step 6; lib/autonomy.js decideFix) -----------------------


/**
 * The executor of lib/autonomy.js decideFix: with autonomy.transitions safe or full, a review task whose quick gate was
 * red at receive, and whose fix round 1 receive prepared (the same prompt-<id>-r1.md or fix-<id>-r1.md resume writes),
 * gets a START FIX item naming that file, so the orchestrator only starts (or continues) the agent. Only when gate
 * evidence shows the failing test files green on the current base tip; otherwise nothing here (the orchestrator decides,
 * as before). The key (fix:<id>:<tip>) is written to auto-transitions.json, so a key is sent once; the next pulse on the
 * same tip is a NOOP (a quiet line). Round 2 and later are never touched. `deps` ({ tip(o), base(), output(o, command), exists(file),
 * baseHealth() }) is for a test double. Returns { items, quiet }. Never throws.
 */
function autoFixStep(queue, { entries = () => [], now = Date.now(), deps = null } = {}) {
  const none = { items: [], quiet: [] };
  const mode = AU.modeOf(CONFIG);
  if (mode === 'off') return none;
  const candidates = (queue.tasks ?? []).filter((o) => {
    const last = (o.resumed ?? []).at(-1);
    return o.status === 'review' && L.openBlockOf(o)?.code === 'gate-red' && last?.reason === 'fix' && last.round === 1;
  });
  if (!candidates.length) return none;
  // cicd-RV38: a pulse from a track worktree writes no fix key (the orchestrator's next pulse would see it as sent).
  if (fromTrackWorktree()) return none;
  const d = {
    tip: (o) => String(gitRead(['rev-parse', '-q', '--verify', `refs/heads/${o.branch ?? `${PREFIX}${o.id}`}`]) ?? '').trim() || null,
    base: baseHead,
    output: redOutput,
    exists: (f) => fs.existsSync(f),
    baseHealth: baseFact,
    ...(deps ?? {}),
  };
  try {
    if (!AU.takeLock(FOLDER, { now })) return none;
    try {
      const memory = AU.readState(FOLDER);
      if (memory == null) return none; // a state file that does not parse: nothing automatic (fail closed)
      const all = entries() ?? [];
      const base = d.base();
      const DCL = require('./lib/deltaClass.js');
      const reds = candidates.map((o) => {
        const g = o.gate_check ?? {};
        const entry = g.evidence_id ? (all.find((e) => e?.id === g.evidence_id) ?? null) : null;
        // Only one red command is ever acted on (decideFix); its own section of the log, never the other commands'.
        const failed = Array.isArray(entry?.failed) && entry.failed.length === 1 ? entry.failed[0] : null;
        const text = failed ? d.output(o, failed) : null;
        const scratch = o.scratchpad ? path.resolve(o.scratchpad) : null;
        const file = scratch ? path.join(scratch, AU.fixRoundFile(o)) : null;
        return {
          id: o.id,
          tip: d.tip(o),
          base,
          failing: text ? DCL.failingTestFiles(text) : null,
          entry,
          prepared: file && d.exists(file) ? file : null,
        };
      });
      const actions = AU.decideFix(queue, { mode, reds, memory, entries: all, cfg: CONFIG, baseHealth: d.baseHealth() });
      const items = [];
      const quiet = [];
      let state = memory;
      for (const act of actions) {
        const short = String(act.headSha ?? '').slice(0, 12);
        if (act.kind === 'skip' || act.kind === 'noop')
          note('fix', { task: act.taskId, head: act.headSha ?? reds.find((x) => x.id === act.taskId)?.tip, kind: act.kind, reason: act.reason ?? 'round 1 already sent' });
        if (act.kind === 'noop') {
          quiet.push(`NOOP AUTO FIX ${act.taskId}: round 1 already sent at head ${short}.`);
          continue;
        }
        if (act.kind !== 'fix') continue; // skip: the orchestrator decides, as before
        state = AU.withEntry(state, { ...AU.entryFor(act, { now, base: act.base }), status: 'done', files: act.files, prepared: act.prepared });
        AU.writeState(FOLDER, state);
        note('fix', { task: act.taskId, head: act.headSha, kind: 'fix', outcome: `round 1 sent (${act.files.join(', ')})` });
        const how = (queue.tasks ?? []).find((o) => o.id === act.taskId)?.resumed?.at(-1)?.mode === 'continue' ? 'continue the agent with the brief' : 'start its agent with the prompt';
        items.push(
          `START FIX ${act.taskId}: the red quick gate at ${short} is the track's own (${act.files.join(', ')} green on ${BASE}: ${act.proof}); ` +
            `fix round 1 is prepared, ${how} ${act.prepared} (autonomy.transitions ${mode}).`,
        );
        logEvent([{ schema_v: 1, time: new Date(now).toISOString(), event: 'auto-transition', action: 'done', kind: 'auto-fix-prep', task: act.taskId, head: act.headSha, files: act.files }]);
      }
      return { items, quiet };
    } finally {
      AU.releaseLock(FOLDER);
    }
  } catch {
    return none; // error-ignored: nothing automatic, the orchestrator decides as before
  }
}

// ---- Auto hold (GATE-AUTO-HOLD, PL-AUTONOMY-1 step 7; lib/autonomyHold.js decideHold) ----------------------------

const AH = require('./lib/autonomyHold.js');
/** How long the one `resume <id> --reason context` call may take (it writes the round files under the queue lock). */
const AUTO_RESUME_MS = 2 * 60 * 1000;

/**
 * The executor of lib/autonomyHold.js decideHold: with autonomy.transitions safe or full, run
 * `ravenseat resume <id> --reason context` for an idle merged partial with a free slot and free files (resume checks
 * the claim again itself and never steals). It edits no park (PARK-MERGE-1B: lib/autoUnblock.js owns them). Every key
 * is written to auto-transitions.json, so it acts once. `deps` ({ busy(), slots(q), run(args) }) is for a test double.
 * Returns { items, lines, quiet, changed }: `items` the prepared rounds the orchestrator starts. Never throws.
 */
function autoHoldStep(queue, { heldIds = new Set(), scratch = '<scratchpad>', rows = null, now = Date.now(), deps = null } = {}) {
  const none = { items: [], lines: [], quiet: [], changed: false };
  const mode = AU.modeOf(CONFIG);
  if (mode === 'off') return none;
  if (fromTrackWorktree()) return { ...none, lines: ['(auto hold: pulse-check runs in a track worktree; nothing is resumed from there)'] };
  // The time log rows (for a reviewer that still runs, reviewHold.js reviewersRun), read only with the switch on.
  let reviewRows = null;
  try {
    reviewRows = typeof rows === 'function' ? rows() : rows;
  } catch {
    reviewRows = null; // error-ignored: no reviewer known to run; a live attempt or round still keeps the task
  }
  const entry = path.join(HERE, 'ravenseat.mjs');
  const d = {
    busy: busyIds,
    slots: slotsNow,
    run: (args) => {
      const r = spawnSync(process.execPath, [entry, ...args], { cwd: MAIN_TREE, encoding: 'utf8', env: autoEnv(), timeout: AUTO_RESUME_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n(${r.error.message})` : ''}`.trimEnd() };
    },
    ...(deps ?? {}),
  };
  try {
    if (!AU.takeLock(FOLDER, { now })) return none;
    try {
      const memory = AU.readState(FOLDER);
      if (memory == null) return none; // a state file that does not parse: nothing automatic (fail closed)
      const CF = require('./lib/logic/conflicts.js');
      const anyPartial = (queue.tasks ?? []).some((o) => CF.idlePartial(o, now));
      const facts = { mode, now, memory, heldIds, busy: d.busy(), slotsFree: anyPartial ? d.slots(queue) : 0, spinMin: queue.limits?.spinMin, reviewRows };
      const plan = AH.decideHold(queue, facts);
      const items = [];
      const lines = [];
      const quiet = [];
      let state = memory;
      let changed = false;
      const iso = new Date(now).toISOString();
      const withScratch = scratch === '<scratchpad>' ? [] : ['--scratchpad', scratch];
      for (const act of plan) {
        if (act.kind !== 'resume') {
          note('hold', { task: act.taskId, head: act.headSha ?? null, kind: act.kind, reason: act.reason ?? (act.kind === 'noop' ? `already handled (${act.rule ?? 'hold'})` : null) });
          const l = AH.holdLine(act, { cli: CLI });
          if (l) quiet.push(l);
          continue;
        }
        // The key goes to the state before the run (AU.attemptOnce): one attempt per key.
        let said = '';
        const r = { code: 1 };
        const res = AU.attemptOnce(
          state,
          AU.entryFor(act, { now, base: baseHead() }),
          () => {
            const out = d.run(['resume', act.taskId, '--reason', 'context', ...withScratch]);
            r.code = Number.isInteger(out?.code) ? out.code : 1;
            said = String(out?.out ?? '').split(/\r?\n/).filter(Boolean).at(-1) ?? '';
            return r.code === 0 ? { status: 'done' } : { status: 'failed', error: said.slice(0, 300) || `exit ${r.code}` };
          },
          (s) => AU.writeState(FOLDER, s),
        );
        state = res.entries;
        const ok = res.ok;
        if (!said) said = res.error ?? '';
        changed = changed || ok;
        note('hold', { task: act.taskId, head: act.headSha, kind: 'resume', outcome: `${ok ? 'done' : `failed (exit ${r.code})`}${said ? `: ${said}` : ''}` });
        if (ok) items.push(`${AH.holdLine(act, { cli: CLI })} ran (autonomy.transitions ${mode}): ${said}`);
        else lines.push(`AUTO RESUME ${act.taskId}: ${CLI} resume ${act.taskId} --reason context failed (exit ${r.code}): ${said}; not tried again for this merge, its claims stay released.`);
        logEvent([{ schema_v: 1, time: iso, event: 'auto-transition', action: ok ? 'done' : 'failed', kind: 'auto-resume-partial', task: act.taskId, head: act.headSha }]);
      }
      return { items, lines, quiet, changed };
    } finally {
      AU.releaseLock(FOLDER);
    }
  } catch (e) {
    return { ...none, lines: [`(auto hold: ${String(e?.message ?? e).split('\n')[0]}; nothing was resumed)`] };
  }
}

// ---- Auto re-entry fix round (REENTRY-AUTO-RESUME-1; lib/reentryAutoResume.js) -----------------------------------

/**
 * The executor of lib/reentryAutoResume.js runStep: with autonomy.transitions safe or full, a REENTRY CONFLICT task with
 * fix-round budget left, a free slot and a conflict that is not hard gets `resume <id> --reason fix` (a START REENTRY
 * FIX item: start its agent), once per conflict; a round prepared here that no agent took within
 * attempts.reservationTtlMin gets `attempt close <id> --outcome abandoned` (back to waiting). Off, from a track worktree,
 * the lock held or a state file that does not parse: nothing, and the REENTRY CONFLICT line stays. `deps` overrides
 * the real ones for a test double (PULSE-WIRING-TEST-1 adds mode, folder, fromTrack and logEvent, so a unit test runs
 * it on a temporary data folder with no process start). Returns { items, lines, changed }. Never throws.
 */
export function autoReentryStep(queue, { heldIds = new Set(), scratch = '<scratchpad>', now = Date.now(), deps = null } = {}) {
  const none = { items: [], lines: [], changed: false };
  const mode = deps?.mode ?? AU.modeOf(CONFIG);
  if (mode === 'off') return none;
  const folder = deps?.folder ?? FOLDER;
  const RAR = require('./lib/reentryAutoResume.js');
  const hasConflict = (queue.tasks ?? []).some((o) => o.merge_conflict?.source === 'reentry');
  if (!hasConflict) {
    // A prepared round of ours may still wait for its agent: only then is the state read.
    const st = AU.readState(folder);
    if (!(st ?? []).some((e) => e?.kind === RAR.KIND && e.status === 'done' && e.attempt)) return none;
  }
  // cicd-RV38: a track worktree writes no state. The real check stays written out (tests/guards/
  // pulseTrackWorktreeGuard.test.mjs reads this step's source for it); a test double may answer in its place.
  if (typeof deps?.fromTrack === 'function') {
    if (deps.fromTrack()) return none;
  } else if (fromTrackWorktree()) return none;
  const entry = path.join(HERE, 'ravenseat.mjs');
  const d = {
    busy: busyIds,
    slots: slotsNow,
    noAgent: () => findWithoutAgent(queue),
    attemptOf: (id) => AT.current(read().tasks.find((o) => o.id === id)),
    run: (args) => {
      const r = spawnSync(process.execPath, [entry, ...args], { cwd: MAIN_TREE, encoding: 'utf8', env: autoEnv(), timeout: AUTO_RESUME_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n(${r.error.message})` : ''}`.trimEnd() };
    },
    logEvent,
    ...(deps ?? {}),
  };
  try {
    if (!AU.takeLock(folder, { now })) return none;
    try {
      const memory = AU.readState(folder);
      if (memory == null) return none; // a state file that does not parse: nothing automatic (fail closed)
      const res = RAR.runStep(queue, {
        mode,
        memory,
        write: (s) => AU.writeState(folder, s),
        run: d.run,
        attemptOf: d.attemptOf,
        noAgent: d.noAgent,
        ttlMin: AT.reservationTtlMin(CONFIG),
        slotsFree: hasConflict ? d.slots(queue) : 0,
        busy: d.busy(),
        heldIds,
        cfg: CONFIG,
        now,
        cli: CLI,
        scratchArgs: scratch === '<scratchpad>' ? [] : ['--scratchpad', scratch],
      });
      for (const x of res.decisions) note('reentry', x);
      if (res.changed)
        d.logEvent([{ schema_v: 1, time: new Date(now).toISOString(), event: 'auto-transition', action: 'done', kind: RAR.KIND, tasks: res.decisions.filter((x) => x.outcome).map((x) => x.task) }]);
      return { items: res.items, lines: res.lines, changed: res.changed };
    } finally {
      AU.releaseLock(folder);
    }
  } catch (e) {
    return { ...none, lines: [`(auto re-entry: ${String(e?.message ?? e).split('\n')[0]}; nothing was prepared)`] };
  }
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
  // The CI recheck runs after the away-loop end (whose contract is one line and nothing else) and its output is
  // piped: it printed straight into the pulse before (audit 11.12). Its last line is carried as a pulse line.
  let ciRecheckLine = null;
  if (require('./lib/baseHealth.js').ciRedOpenIn(FOLDER)) {
    const r = spawnSync(process.execPath, [path.join(HERE, 'push-check.mjs'), '--ci-recheck'], { encoding: 'utf8', stdio: 'pipe', timeout: 30_000 });
    // Not started or timed out (r.error): no line, rather than a cut-off one. Its exit code is part of the recheck's answer.
    const last = r.error ? null : String(r.stdout ?? '').trim().split('\n').filter(Boolean).pop();
    if (last) ciRecheckLine = last.trim();
  }
  const queue = read();
  // The marker, as orchestrator pulse writes it (--session, otherwise QUEUE_SESSION, otherwise the previous name).
  pulseCursor('pulse-check');
  const scratch = scratchText(args.scratchpad);
  const cloud = cloudPulseItems(queue);
  // PULSE-HOLD-1: the tracks the owner holds are out of the delivery, hung, sweep and auto-batch reads (one HELD line).
  const held = B.heldTasks(queue);
  const heldIds = new Set(held.map((h) => h.id));
  const seen = heldIds.size ? { ...queue, tasks: (queue.tasks ?? []).filter((o) => !heldIds.has(o.id)) } : queue;
  const found = findDeliveries(seen);
  // PULSE-PARSE: the time log is read once (from its saved offset) and handed to the silence, spin and gone checks.
  const log = pulseLog(queue);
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
  // HF2-PULSE (B1b): a silent track whose report is not a delivery gets a SILENT line that names the report; the sweep
  // does not resume it by itself (the report may say why it stopped).
  const badReports = notDeliveredReports(seen, silentAll.map((x) => x.id));
  const sweep = stuckSweep(seen, { scratch: scratch === '<scratchpad>' ? null : scratch, found, silentAll: silentAll.filter((x) => !badReports.has(x.id)), gate, args });
  // BM-AUDIT-2 (P1-1): one reader of the evidence store for the auto batch's count and the MERGE BATCH item (read once,
  // and only when one of them needs it); both get this pulse's queue, so neither reads queue.json again.
  const entries = evidenceReader();
  // GATE-AUTO-DEFER: the deferrable LOWs into the batch task before the auto batch counts what is ready to merge.
  const autoDefer = autoDeferStep(seen);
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
  const hungLines = hungBlockLines(queue, heldIds); // SLOT-FREE-2 A4: a hung receive or merge run gets an open block and is named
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
  const head = [
    ...deliveryItems(seen, scratch, inflight.keep),
    ...hung,
    ...ended.map((x) => x.line),
    ...sweep.items,
    ...hungLines,
    ...cloud.action,
    // AUTO-MERGE-ONE-1: a READY TO MERGE wake whose task the auto merge took this pulse is left out (its AUTO MERGE line says it).
    ...recvEnd.items.filter((l) => !auto.merging?.has(String(l).match(/^READY TO MERGE (\S+):/)?.[1])),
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
  // PULSE-IDLE-1: start first (its slot reading feeds JAMMED); a JAMMED holder line replaces that task's IDLE line.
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
  const live = reentryAuto.changed ? read() : afterHold;
  const startState = {};
  const starts = startItems(live, scratch, startState);
  require('./lib/lifecycle.js').pulse(live, startState); // HOOKS-1 owner.needed and queue.idle, fail-open
  const jammed = jammedFor(live, startState, { heldIds, found, reviewRows: log.rows });
  // HF-FLOW-A: while merges are held an IDLE line (its next step a merge that exits 15) is a display line, no wake.
  const RI = require('./lib/reviewIdle.js');
  const idleShown = [];
  const notNamed = (l) => !named(l.split(' ')[1].replace(/:$/, '')) && !jammed.ids.has(l.split(' ')[1].replace(/:$/, ''));
  // HF2-PULSE (B2e): the queue as it is after this tick's hold and unblock steps, as START and JAMMED read it: a task
  // the tick parked or continued got an IDLE line for its old state before.
  const idleItems = RI.reviewIdleItems(live, { idleMin: CONFIG.stuck?.reviewIdleMin ?? 60, cli: CLI, mergeHeld: !!L.mergeHoldOf(live), display: idleShown }).filter(notNamed);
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
      return !id || !named(id); // a holder another line names already (RECEIVE, WIRING ...) keeps that line only
    }),
    ...(auto.active ? [] : batchItems(live, { entries })),
    ...conflictPulseItems({ queue }),
    ...autoAcceptItems(queue),
    ...inspectionItems(queue),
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
  // it is never left out for a held task and pulseSaid never hides it (no CONFLICTS, INSPECTION or STUCK head).
  const allItems = [...keptItems, ...(unblock.items ?? [])];
  // TOKEN-5 (lib/pulseSaid.js): a CONFLICTS, INSPECTION or STUCK line shown in full before and unchanged since is left
  // out (items and the sweep's display lines alike) and named on one Unchanged line; --full shows every line. A run
  // --once tick (QUEUE_TICK) neither filters nor marks: it is not the orchestrator reading the lines.
  const said = PS.apply(FOLDER, [...allItems, ...sweep.lines, ...heldBlocks], {
    cursor: readCursor(),
    full: args.full,
    skip: process.env.QUEUE_TICK === 'run-once',
    cli: CLI,
  });
  const items = allItems.filter((l) => !said.hidden.has(l));
  const lines = items.length ? [`ACTION: ${items.length}`, ...items] : ['SILENT'];
  if (said.line) lines.push(said.line);
  // IN-18: while the queue is drained, one display line after the first (never an item, never the exit code), so a
  // pulse after a compaction still knows not to start new tracks. A plain SILENT is two lines only while drained.
  const drain = L.drainLine(queue, CLI);
  if (drain) lines.push(drain);
  // MERGE-HOLD-1: one HOLD line while merges wait for a push proof (display only, never an item or the exit code).
  const mergeHold = L.mergeHoldLine(queue, CLI);
  if (mergeHold) lines.push(mergeHold);
  // HF-FLOW-A: what waits for the hold (IDLE, JAMMED with a merge next) and the held tasks that block waiting work.
  lines.push(...idleShown.filter(notNamed), ...(jammed.display ?? []), ...heldBlocks.filter((l) => !said.hidden.has(l)));
  if (ciRecheckLine) lines.push(`CI recheck: ${ciRecheckLine}`);
  // JAM-9: what the sweep fixed, and the stuck states that wait on the owner (display, never the exit code).
  // FR-58: first the tracks waiting in the gate queue, whose WAITING line replaced their GONE or SILENT line.
  lines.push(...inflight.receiving.map((x) => x.line), ...recvEnd.lines, ...autoRecv.lines, ...autoDefer.lines, ...waiting.lines, ...sweep.lines.filter((l) => !said.hidden.has(l)), ...auto.lines);
  // AUTO-UNBLOCK-1: what the queue parked or continued by itself on this tick (display, never the exit code).
  lines.push(...hold.lines, ...unblock.lines, ...reentryAuto.lines);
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
    const hl = heldLine(held);
    if (hl) lines.push(hl);
  }
  if (args.includeOwner) {
    const owner = ownerLine(queue, cloud.owner);
    if (owner) lines.push(owner);
  }
  console.log(lines.join('\n'));
  // AUTONOMY-FINISH-1: the lifted receive output is in the pulse now; only then is it marked read (.shown.json). A line
  // TOKEN-5 hid was printed in full before, so it counts as shown too.
  for (const mark of recvEnd.show) mark();
  // AW-5: SILENT with no running track closes an open queue session (one queue-idle row; nothing when none is open).
  if (!items.length) logQueueSession({ kind: 'quiet', queue });
  // exitCode, not process.exit: output to a pipe is written in full before the process ends.
  // TOKEN-5: --agent exits 0 on ACTION too (the status is the first line), so a model's pulse is no failed call; a
  // script without --agent keeps 13.
  process.exitCode = items.length && !args.agent ? EXIT_ACTION : 0;
}
