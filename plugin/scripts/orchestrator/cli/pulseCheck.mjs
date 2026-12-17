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

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { pulseSweep } from './cleanupSweep.mjs';
import { sweepPulseLines } from './sweep.mjs';
import { cloudPulseItems } from './cloudParts.mjs';
import { logEvent, logQueueSession } from './events.mjs';
import { conflictPulseItems } from './conflicts.mjs';
import { a, autoAcceptIn, BASE, branchFor, CLI, CONFIG, edit, FOLDER, gitRead, HERE, L, MAIN_TREE, PREFIX, pulseCursor, read, readCursor, require, TIME_LOG, TK, uncommittedPaths } from './context.mjs';
import { readStallState, writeStallState } from './idleOk.mjs';
import { inspectionDue } from './inspection.mjs';
import { batchPulseItem, evidenceGate, evidenceReader } from './merge.mjs';
import { autoThreshold, batchDecision } from './merge/batchSlotLine.mjs';
import { roundQuestions } from './merge/receive.mjs';
import { trackBranchHere } from './taskEdit.mjs';
import { activeFrom, dailyUsageFor, findDeliveries, findGone, findSilent, findSpinning, findTranscript, findWithoutAgent, logTime, measureLoad, readTimeLog, taskAgents, trackReport } from './tracks.mjs';

const SW = require('./lib/stuckSweep.js');
import { triageState } from './triage.mjs';

const AT = require('./lib/logic/attempt.js');
const PR = require('./lib/pulseRuns.js');
const PS = require('./lib/pulseSaid.js');

/** The exit code when something needs the orchestrator (0-7, 10-12 and 75 are taken; see the usage in queue.mjs). */
export const EXIT_ACTION = 13;
/** The exit code of a usage error. */
export const EXIT_USAGE = 2;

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

/**
 * PULSE-HOLD-1: the items without the ones that name a held task. An item names its task in its head, the words before
 * the first ": " (`RECEIVE <id>`, `STUCK <state> <id>`, `SILENT <id>` ...). Returns { items, hidden }.
 */
export function withoutHeld(items, heldIds) {
  if (!heldIds || !heldIds.size) return { items, hidden: [] };
  const kept = [];
  const hidden = [];
  for (const line of items) {
    // Hotfix 13.12 (P1-8b): a head can list ids with commas (`HUNG A, B:`).
    const head = String(line).split(': ')[0].split(/[\s,]+/);
    if (head.some((w) => heldIds.has(w))) hidden.push(line);
    else kept.push(line);
  }
  return { items: kept, hidden };
}

/** The one HELD display line for the held tasks ([{ id, reason }]), or null. */
export function heldLine(held) {
  if (!held || !held.length) return null;
  const cut = (s) => (s.length > 80 ? `${s.slice(0, 77)}...` : s);
  return `HELD: ${held.map((h) => `${h.id} (${cut(h.reason)})`).join(', ')}. Not reported until ${CLI} pulse-check --unhold <id>.`;
}

/** `--hold <id> --reason` / `--unhold <id>`: sets or clears the task's hold under the queue lock; the line to print. */
function setHold(args) {
  const id = args.hold ?? args.unhold;
  let line = null;
  edit((q) => {
    const o = (q.tasks ?? []).find((x) => x.id === id);
    if (!o) {
      line = `ravenseat pulse-check: no task ${id}`;
      return;
    }
    if (args.hold != null) {
      if (o.status === 'done' || o.status === 'cancelled') {
        line = `ravenseat pulse-check: ${id} is ${o.status}; there is nothing to hold`;
        return;
      }
      o.hold = { reason: String(args.reason).replace(/\s+/g, ' ').trim().slice(0, 300), from: new Date().toISOString() };
      line = `HELD ${id}: ${o.hold.reason}. pulse-check and its sweep leave it alone until ${CLI} pulse-check --unhold ${id}.`;
    } else {
      if (!o.hold) {
        line = `${id} is not held.`;
        return;
      }
      delete o.hold;
      line = `UNHELD ${id}: pulse-check reports it again.`;
    }
  });
  return line;
}

/**
 * The away loop's tick (FL-5, lib/ownerWait.js awayLoopTick): counts the tick in <dataFolder>/away-loop.json and
 * returns the LOOP END line when the time has passed, the tick count is reached or the owner came back (the hook ended
 * it), else null. Friction: one small file write per tick; only with --until, which the loop's own prompt passes.
 */
function awayLoopEnd(args) {
  if (args.until == null) return null;
  const r = OW.awayLoopTick(OW.readAwayLoop(FOLDER), { until: args.until, maxTicks: args.maxTicks });
  OW.writeAwayLoop(FOLDER, r.state);
  return r.end ? OW.loopEndLine(r.end) : null;
}

/** The scratchpad to name in the commands: --scratchpad, QUEUE_SCRATCHPAD, or a placeholder. */
function scratchText(given) {
  const s = given ?? process.env.QUEUE_SCRATCHPAD;
  return s ? path.resolve(s) : '<scratchpad>';
}

/** The delivered tracks (not received yet), as action lines. */
function deliveryItems(queue, scratch, found = findDeliveries(queue)) {
  const now = Date.now();
  return found.map(
    (d) =>
      `RECEIVE ${d.id}: track-result.md ${d.status}, written ${L.ageText(now - d.mtimeMs)} ago. ` +
      `Next: ${CLI} receive ${d.id}${scratch === '<scratchpad>' ? '' : ` --scratchpad ${scratch}`}`,
  );
}

/**
 * HF2-PULSE (B1b): the tasks among `ids` whose track-result.md since the start is not a delivery (lib/logic/monitor.js
 * reportNotDelivery: a heading first, status=BLOCKED, a draft), as a Map id -> { path, first, status }. Such a report
 * gets no RECEIVE line, so the SILENT and ENDED lines name it instead. Never throws.
 */
function notDeliveredReports(queue, ids) {
  const out = new Map();
  for (const id of ids ?? []) {
    try {
      const o = (queue.tasks ?? []).find((t) => t.id === id);
      const r = o ? require('./lib/logic/monitor.js').reportNotDelivery(o, trackReport(o).report) : null;
      if (r) out.set(id, r);
    } catch {
      // error-ignored: that task keeps its plain line
    }
  }
  return out;
}

/** The words for a report that is not a delivery (notDeliveredReports). */
function notDeliveryText(r) {
  return (
    `its track-result.md is not a delivery (first line "${r.first}"${r.status ? `, status=${r.status}` : ''}; a delivery ` +
    'starts with RESULT status=DONE or PARTIAL), so no RECEIVE line comes and it holds its slot and files'
  );
}

/** The next step for such a track: read the report, then receive it as written or start a new round. */
function notDeliveryNext(id, r) {
  return (
    `read ${r.path ?? 'its track-result.md'}; if the track has ended, ${CLI} receive ${id} (it reads the report as written), ` +
    `else ${CLI} resume ${id} --reason context (or ${CLI} set ${id} waiting)`
  );
}

/**
 * AUD-B5-1: the GONE lines, without a track that waits in the gate queue or that the sweep acted on this pulse (its
 * FIXED line says what was done), so one task never prints both GONE and FIXED.
 */
export function goneLines(goneList, { waiting = new Set(), drop = new Set() } = {}) {
  return (goneList ?? []).filter((x) => !waiting.has(x.id) && !drop.has(x.id)).map((x) => AT.goneLine(x.id, x, CLI, L.ageText));
}

/**
 * AUD-B5-1: the silent tracks whose SILENT (and GONE) line the sweep replaced: those waiting in the gate queue and those
 * it acted on with success (SW.act's `acted`). A planned resume that failed stays visible.
 */
export function sweepDrop(waitingIds, acted) {
  return new Set([...(waitingIds ?? []), ...(acted ?? []).filter((a) => a?.state === 'silent' && a.task).map((a) => a.task)]);
}

/** Tracks no agent took and silent tracks, with the next command each. */
function hungItems(queue, scratch, { silentAll = findSilent(queue), goneList = findGone(queue), drop = new Set(), waiting = new Set(), rows = null, badReports = new Map() } = {}) {
  const none = findWithoutAgent(queue).map((x) =>
    x.prepared
      ? `NO AGENT ${x.id}: round ${x.round} prepared ${L.ageText(x.age_ms)} ago, no agent started it. ` +
        `Next: ${CLI} fill --only-rounds --scratchpad ${scratch}, then start the agent lines it prints ` +
        `(a round without a prompt file: ${CLI} resume ${x.id} --reason ${x.reason})`
      : `NO AGENT ${x.id}: marked running for ${L.ageText(x.age_ms)}, no agent started. ` +
        `Next: ${CLI} set ${x.id} waiting, then ${CLI} fill --ids ${x.id} --scratchpad ${scratch}`,
  );
  const limit = L.silentMinFor(queue);
  // GONE (IN-16, lib/logic/attempt.js goneAgent): a running attempt quiet for the SILENT limit whose session is over.
  // More precise than SILENT, so it replaces that task's SILENT and SPINNING lines. Read only, never a stop.
  // FR-58: a track whose agent waits in the gate queue (a live ticket, or a slot it holds) is alive whatever its session
  // says: its WAITING line (gateWaiting) replaces GONE, SILENT and SPINNING, so nobody starts a second agent on its branch.
  const goneIds = new Set(goneList.map((x) => x.id));
  const gone = goneLines(goneList, { waiting, drop });
  const silentList = silentAll.filter((x) => !goneIds.has(x.id));
  // JAM-9: a silent track the sweep resumed, or that waits in the gate queue (1e), has its own line instead.
  const silent = silentList.filter((x) => !drop.has(x.id) && !waiting.has(x.id)).map(
    (x) =>
      `SILENT ${x.id}: no sign of life for ${L.ageText(x.silent_ms)} (limit ${limit} min)` +
      (badReports.has(x.id)
        ? `, and ${notDeliveryText(badReports.get(x.id))}. Next: ${notDeliveryNext(x.id, badReports.get(x.id))}`
        : `. Next: ${CLI} explain ${x.id}, then ${CLI} resume ${x.id} --reason context (or ${CLI} set ${x.id} waiting)`) +
      (x.snapshot ? `. Evidence: ${x.snapshot}` : ''),
  );
  // SPINNING (lib/trackSpin.js): busy without real work for limits.spinMin minutes. A line to look at, never a stop.
  const spinning = findSpinning(queue, { silent: silentList, rows }).filter((x) => !goneIds.has(x.id) && !waiting.has(x.id)).map(
    (x) =>
      `SPINNING ${x.id}: no real work for ${L.ageText(x.spinning_ms)} (${x.empty_calls} calls of bookkeeping, waiting or repeated reads). ` +
      `Next: ${CLI} explain ${x.id}; if it is stuck, ${CLI} resume ${x.id} --reason context`,
  );
  return [...none, ...gone, ...silent, ...spinning];
}

/**
 * TRACK-ENDQ-1: running tasks whose attempts have all ended while their branch has no commits ahead of the base, so
 * `receive` would refuse them ("nothing to receive") and the board would show them running for ever (PERM-12 and
 * SETTINGS-CUT-C, 14.12). One ENDED line each with the command that moves it. A task whose track asked the owner only in
 * free text already waits on the owner in decide (an open track-question block), so it gets no line. One git rev-list
 * per candidate only; a branch git cannot read gets no line.
 * @returns {{ id: string, line: string }[]}
 */
function endedItems(queue) {
  const out = [];
  for (const o of queue.tasks ?? []) {
    if (o.status !== 'running' || L.isExternalRow(o)) continue;
    const attempts = Array.isArray(o.attempts) ? o.attempts : [];
    if (!attempts.length || AT.hasOpen(attempts)) continue;
    const block = L.openBlockOf(o);
    const asked = block?.code === 'track-question';
    const all = asked && Array.isArray(block.registered) ? block.registered : [];
    // Fix round 2 (M1): only this round's questions count (merge/receive.mjs roundQuestions, shared with receive). An
    // earlier round's answered question beside a new free-text one is free text: decide already lists it, no line.
    const { mine: registered, open } = roundQuestions(queue, o, all);
    const total = all.length + (Number(block?.unfilled) || 0);
    // Fix round 1 (M1): every registered question answered while the block stayed open (the 14.12 order) is a line too.
    const answered = asked && registered.length > 0 && !open.length;
    if (asked && (registered.length < total || !registered.length)) continue;
    const branch = o.branch ?? branchFor(o.id);
    const count = String(gitRead(['rev-list', '--count', `${BASE}..refs/heads/${branch}`]) ?? '').trim();
    if (!/^\d+$/.test(count)) continue;
    const outcome = AT.current(o)?.outcome ?? 'ended';
    if (Number(count) > 0) {
      // HF2-PULSE (B1b): commits, but a report that is not a delivery: no RECEIVE line comes, so this one names it.
      const bad = notDeliveredReports(queue, [o.id]).get(o.id);
      if (bad)
        out.push({
          id: o.id,
          line: `ENDED ${o.id}: running, but every attempt has ended (${outcome}) and ${notDeliveryText(bad)}. Next: ${notDeliveryNext(o.id, bad)}`,
        });
      continue;
    }
    out.push({
      id: o.id,
      line: `ENDED ${o.id}: running, but every attempt has ended (${outcome}) and ${branch} has no commits ahead of ${BASE}, so receive refuses it. ` +
        (answered
          ? `The owner has answered its question(s) (${registered.join(', ')}). Next: ${CLI} receive ${o.id} (closes the question and puts it back in the queue for fill)`
          : open.length
          ? `Its track asked the owner (${open.join(', ')}). Next: ${CLI} receive ${o.id} (moves it to waiting on you)`
          : `Next: ${CLI} receive ${o.id} (a registered owner question moves it to waiting on you), else ${CLI} resume ${o.id} --reason context or ${CLI} set ${o.id} waiting`),
    });
  }
  return out;
}

/**
 * Free slots with tasks that can start, as at most one line. Nothing while a start guard stops new starts.
 * PULSE-IDLE-1: `state` (when given) gets { slotsFree, startable }: the free agent slots after the start guards (0 while
 * a guard stops starts) and how many can start, for the JAMMED items (lib/pulseJammed.js).
 */
function startItems(queue, scratch, state = {}) {
  state.slotsFree = 0;
  state.startable = 0;
  state.startIds = [];
  const load = measureLoad();
  const usage = dailyUsageFor(queue);
  const guard = L.startGuard(queue, usage, { cursor: readCursor(), load });
  const uncommitted = uncommittedPaths();
  // U2 (audit P0-4.4): a soft stop (budget, night, wind-down) still starts a red base's fix task.
  if (guard) {
    const pass = L.baseFixPass(queue, usage, guard, { cursor: readCursor(), load, uncommitted });
    return pass ? [`START ${pass.line} Next: ${CLI} fill --scratchpad ${scratch}`] : [];
  }
  const now = Date.now();
  // AUD-B1-5 (13c): the slots first. With none free (read, not unknown) nothing can start, so the triage state and its
  // git spawns (rev-list per candidate) are skipped; selectNext would give no task anyway, except a fix or unblock task
  // (it may start past full slots, lib/logic/select.js take), so one waiting keeps the full path.
  let slotsRead = false;
  try {
    const available = L.spaceUse(queue, { now }).available;
    state.slotsFree = Math.max(0, load ? Math.min(available, L.loadSlotsFor(queue, load).newSlots) : available);
    slotsRead = true;
  } catch {
    state.slotsFree = 0; // error-ignored: no slot reading, no JAMMED item
  }
  if (slotsRead && state.slotsFree === 0) {
    const G = require('./lib/logic/guards.js');
    if (!queue.tasks.some((o) => o.status === 'waiting' && (G.unblocks(o) || G.isFixTask(o)))) return [];
  }
  const triage = triageState(queue, { uncommitted });
  const startable = L.selectNext(queue, now, { uncommitted, load, skip: triage.skip }).map((v) => v.id);
  // A task waiting on a triage verdict: fill prints its step, unless the step was given recently (an agent may run).
  const slotted = new Set(L.selectNext(queue, now, { uncommitted, load }).map((v) => v.id));
  const triageDue = triage.list.filter((x) => !x.asked && slotted.has(x.id)).map((x) => x.id);
  state.startable = startable.length + triageDue.length;
  state.startIds = [...startable, ...triageDue]; // STALL-WAKE-1: the waiting tasks that could start, for the fingerprint
  if (!startable.length && !triageDue.length) return [];
  const parts = [];
  if (startable.length) parts.push(`${startable.length} task(s) can start (${startable.join(', ')})`);
  if (triageDue.length) parts.push(`${triageDue.length} need an intake triage first (${triageDue.join(', ')})`);
  return [`START ${parts.join(', ')}. Next: ${CLI} fill --scratchpad ${scratch}`];
}

/**
 * PULSE-IDLE-1 (lib/pulseJammed.js): with free slots and nothing to start, a JAMMED line per review or picked task with
 * no agent whose files block the waiting tasks (and one when many wait only on dependencies). `busy`: the tasks a
 * receive or merge run works on now (a running wait-mode run, a live receive claim), which are never named.
 * Returns { items, ids }. Never throws: an error gives no JAMMED line.
 */
/** The tasks a receive or merge run works on now (a running wait-mode run, a live receive claim). May throw. */
function busyIds() {
  return require('./lib/pulseWake.js').busyFrom(runFacts(Date.now()), SW.receiveClaimIds(FOLDER));
}

/** AUTO-PARK-3: the tasks a running merge run works on now (busyFrom on the merge runs only, no receive claims). */
function mergingIds() {
  const runs = runFacts(Date.now());
  return require('./lib/pulseWake.js').busyFrom((Array.isArray(runs) ? runs : []).filter((r) => r?.command === 'merge'), []);
}

/** AUTO-PARK-3: the START GRANT items (lib/autoUnblock.js grantStartLines); never throws. */
function grantStartItems(queue, scratch) {
  try {
    return require('./lib/autoUnblock.js').grantStartLines(queue, { cli: CLI, scratch: scratch === '<scratchpad>' ? null : scratch });
  } catch {
    return []; // error-ignored: the rest of the pulse
  }
}

/**
 * AUTO-UNBLOCK-1 (lib/autoUnblock.js): under the queue lock, continue the review tasks the queue parked whose owner
 * wait is over, then park the review tasks with no agent that wait on the owner (a question, a merge hold, an away
 * stop) while their claim blocks a waiting task, so their files are released. Each park and continue is a time log row
 * and an AUTO-PARK / AUTO-CONTINUE display line. First the gone marks (item 4): the GONE facts of this pulse (`gone`,
 * findGone: goneAttempts with limits.silentMin) less the tracks waiting for or running their gate (`gateWaiting`).
 * The busy runs are read again under the lock (fix round 1), so a receive or merge that started after the dry run is
 * never parked. Fix round 2: `gone` null (the facts could not be read) changes no mark, and the held tasks (left out of
 * the facts) keep theirs; a mark kept on a conflict gives a GONE MARK KEPT line, unread facts a GONE FACTS UNREADABLE
 * line, and a parked task whose agent came back a GONE MARK CLEARED line (from the dry run when nothing changed).
 * Returns { lines, changed }; never throws (an error changes nothing). `deps` ({ lib, busy(), merging() }) replaces
 * lib/autoUnblock.js and the run readers for a test double (PULSE-WIRING-TEST-1).
 */
export function autoUnblockStep(queue, { heldIds, gone = null, gateWaiting = [], reviewRows: rowsIn = null, deps = null }) {
  try {
    const AU = deps?.lib ?? require('./lib/autoUnblock.js');
    const busy = deps?.busy ?? busyIds;
    const merging = deps?.merging ?? mergingIds;
    // PARK-MERGE-1B: the time log rows, so a reviewer of the round that still runs keeps the task from the park.
    let reviewRows = null;
    try {
      reviewRows = typeof rowsIn === 'function' ? rowsIn() : rowsIn;
    } catch {
      reviewRows = null; // error-ignored: no reviewer known to run; a live attempt or round still keeps the task
    }
    // AUTO-PARK-3 (AUTO-PARK-2 review L2): only a merge run keeps an idle task from the park; a receive run does not.
    const facts = { now: Date.now(), heldIds, busy: busy(), merging: merging(), cli: CLI, gone, gateWaiting, unknown: heldIds, unmerged: unmergedFiles, reviewRows };
    // A dry run on a copy first: most pulses change nothing, and then the queue is neither locked nor written.
    // PERF-SMALL-1: with nothing in review or parked (AU.idle) there is no copy at all (1.65 MB a pulse).
    const dry = AU.dryStep(queue, facts, { clone: L.cloneJson });
    if (!dry.changed) return { lines: dry.lines, items: [], changed: false };
    const r = edit((q) => AU.step(q, { ...facts, busy, merging }));
    const iso = new Date().toISOString();
    for (const row of r?.rows ?? []) {
      logTime(row.id, row.event, row.remark);
      note('unblock', { task: row.id, kind: row.event, outcome: row.remark });
      // PARK-MERGE-1B: one audit event per edit (no changelog entry: `undo` stays the owner's own last step).
      logEvent([{ schema_v: 1, time: iso, event: 'auto-transition', action: 'done', kind: `auto-unblock-${row.event}`, task: row.id }]);
    }
    // PARK-MERGE-1B: the ACTION LATE START lines are items (they wake wait --pulse and are said once, under the lock).
    return { lines: r?.lines ?? [], items: r?.items ?? [], changed: !!r?.changed };
  } catch {
    return { lines: [], items: [], changed: false }; // error-ignored: the rest of the pulse; the next pulse tries again
  }
}

function jammedFor(queue, state, { heldIds, found, reviewRows = null }) {
  try {
    const busy = busyIds();
    return require('./lib/pulseJammed.js').jammedItems(queue, {
      slotsFree: state.slotsFree,
      startable: state.startable,
      heldIds,
      busy,
      unreceived: new Set((found ?? []).map((d) => d.id)), reviewRows,
      cli: CLI,
      // HF-FLOW-A: a holder whose next step is a merge is a display line while merges are held (no wake for an exit 15).
      mergeHeld: !!L.mergeHoldOf(queue),
      config: CONFIG,
    });
  } catch {
    return { items: [], ids: new Set(), display: [] }; // error-ignored: the rest of the pulse
  }
}

/**
 * The drain (IN-18): when the queue is drained and the last running track is merged or parked (nothing running, in
 * review or picked), one DRAINED item, said once. `drain.idle_said` in the queue file records that it was said (the only
 * queue write pulse-check makes), so the next tick is silent again; `pause --drain` again or `resume` clears it.
 */
function drainedItems(queue) {
  const d = L.drainOf(queue);
  if (!d || d.idle_said) return [];
  const busy = (queue.tasks ?? []).some((o) => ['running', 'review', 'picked'].includes(o.status) && !L.isExternalRow(o));
  if (busy) return [];
  edit((q) => {
    if (L.drainOf(q)) q.drain.idle_said = new Date().toISOString();
  });
  return [`DRAINED: nothing running. Next: tell the owner the queue has drained (${CLI} resume starts new tracks).`];
}

/**
 * FR-57: the runs pulse-check has said once, in <dataFolder>/pulse-check-said.json ({ runs: { <id>: <iso> } }). A
 * finished or lost run gets its RUN line on one tick and never again (its output stays readable with `--wait <id>`), so
 * old runs nobody waited on no longer fill every ACTION list. Kept out of the runs folder, whose housekeeping
 * (waitMode.sweep) reads every `<word>-<id>.json` there as a run.
 */
/**
 * Finished wait-mode runs whose output nobody has collected (lib/waitMode.js): the next command is `--wait <id>`. Each
 * is said on one tick only (FR-57); the memory forgets runs whose files are gone. Shared with `wait --pulse`
 * (lib/pulseRuns.js, WAIT-PULSE).
 */
function runItems() {
  // HF2-PULSE (B2e): a pulse-check run from a track worktree is not the orchestrator's: it shows the lines but marks
  // nothing said, so the orchestrator's own pulse still gets each RUN line once.
  if (fromTrackWorktree()) return PR.finishedRuns(FOLDER, { said: PR.readSaid(FOLDER), cli: CLI }).items.map((x) => x.line);
  return PR.runItems(FOLDER, { cli: CLI });
}

/**
 * Processes Ravenseat started that outlived their starter or their time budget (lib/processGuard.js, processGuard.sweep):
 * one PROCESS line each with the stop command. Removes register files of dead pids; stops nothing unless
 * processGuard.autoKill is on. An error never hides the other items.
 */
function processItems() {
  try {
    return require('./lib/processGuard.js').pulseFor({ folder: FOLDER, cfg: CONFIG });
  } catch {
    return []; // error-ignored: the rest of the pulse
  }
}

/** Open wiring items on tasks whose merge ran: one line per task with the commands that close them. */
function wiringItems(queue) {
  const WI = require('./lib/wiringItems.js');
  const ML = require('./lib/mergeLock.js');
  const out = [];
  for (const o of queue.tasks ?? []) {
    if (o.status === 'cancelled') continue;
    const open = WI.openItems(o);
    if (!open.length) continue;
    const merged = o.status === 'done' || (ML.readState(FOLDER, o.id)?.steps_done ?? []).includes('merge');
    if (!merged) continue;
    const list = open.map((x) => `${x.id} ${x.file ?? '(no file)'}`).join(', ');
    const close = WI.closeCommands(o.id, open[0], CLI).join(' or ');
    out.push(
      `WIRING ${o.id}: ${open.length} open item(s) (${list}). Apply each on the base branch and commit it. ` +
        `Next: ${close}` +
        (o.status === 'done' ? '' : `, then ${CLI} merge ${o.id} --resume`),
    );
  }
  return out;
}

/**
 * ERR-ROUTE-1 (lib/errorRoute.js deliveryRoute): a review task with no open blocker whose open fix-round findings are
 * all code or CI kinds gets the ready `resume <id> --reason fix` line (no owner question); an architecture,
 * security-design or unknown finding gets one OWNER CALL line with a recommendation. An error never hides the rest.
 */
function fixRouteItems(queue) {
  const out = [];
  try {
    const ER = require('./lib/errorRoute.js');
    for (const o of queue.tasks ?? []) {
      if (o.status !== 'review' || L.openBlockOf(o)) continue;
      const r = ER.deliveryRoute(o, { cfg: CONFIG, cli: CLI });
      if (!r) continue;
      out.push(
        r.route === 'fix-round'
          ? `FIX ROUTE ${o.id}: the open findings are ${r.classes.join(', ')} (errorRoute auto): a fix round, no owner question. Next: ${r.action}`
          : `OWNER CALL ${o.id}: an open finding needs the owner's call (${r.classes.join(', ')}). Recommend: read it and answer; ` +
              `${CLI} resume ${o.id} --reason fix registers the owner question and starts no round.`,
      );
    }
  } catch {
    return out; // error-ignored: the rest of the pulse
  }
  return out;
}

/** Proposals the pulse's auto-accept would take now, tried on a copy so nothing is accepted here. */
function autoAcceptItems(queue) {
  // PERF (11.12): the copy of a 5 MB queue took about 57 ms on every pulse; without a proposal there is nothing to try.
  if (!(queue.tasks ?? []).some((t) => t.status === 'proposed')) return [];
  try {
    const took = autoAcceptIn(structuredClone(queue));
    return took.length
      ? [`AUTO-ACCEPT ${took.length} proposal(s) fit the owner's rules (${took.map((x) => x.id).join(', ')}). Next: ${CLI} orchestrator pulse`]
      : [];
  } catch {
    return [];
  }
}

/**
 * MB-1: review tasks that pay to merge as one batch (cli/merge.mjs batchPulseItem, lib/batchMerge.js batchTrigger):
 * one MERGE BATCH item while the rule holds, with the read-only plan as the next command. Nothing is merged here.
 */
function batchItems(queue, { entries = null } = {}) {
  if (L.mergeHoldOf(queue)) return []; // MERGE-HOLD-1: no merge to point at while merges are held
  const b = batchPulseItem(queue, { entries });
  return b ? [b.line] : [];
}

/** Inspection proposals the pulse's next hourly scan would add (`queue`: the pulse's one read, BM-AUDIT-2). */
function inspectionItems(queue) {
  const due = inspectionDue({ queue });
  return due.length
    ? [`INSPECTION ${due.length} recurring failure(s) due for a proposal (${due.map((e) => e.id).join(', ')}). Next: ${CLI} orchestrator pulse`]
    : [];
}

/**
 * What waits on the owner, as counts for the morning: open questions, and finished cloud tracks that are collected
 * only on the owner's yes (cloud.collect ask).
 */
function ownerLine(queue, cloudOwner) {
  const resolved = new Set(queue.resolved ?? []);
  const open = Object.keys(queue.question ?? {}).filter((id) => !resolved.has(id));
  const parts = [];
  if (open.length) parts.push(`${open.length} open question(s)`);
  if (cloudOwner.length) parts.push(`${cloudOwner.length} finished cloud track(s) to collect on your yes (${cloudOwner.join(', ')})`);
  return parts.length ? `FOR THE OWNER: ${parts.join(', ')}. Next (in the morning): ${CLI} decide` : null;
}

/**
 * QUOTA-LABEL-1: the weekly quota line, `QUOTA: 42 % (measured, 12 min old; 5-hour window 30 %)`, with the forecast's
 * pctLabel so a measured percent reads apart from an estimate (lib/queueMascot.js quotaText, the board's {pq} wording).
 * Only with a calibrated quota or Claude's own reading, as on the board. Display only, never an item; null on any error.
 */
function quotaLine(queue) {
  try {
    const CH = require('./lib/queueCapacity.js');
    const M = require('./lib/queueMascot.js');
    // LOG-USAGE-IDX-1: the usage sidecar (times.jsonl.usage.idx) reads only the bytes appended since the last call.
    const events = require('./lib/store/logBackend.js').usageEventsOf(TIME_LOG);
    const calibrated = queue.capacity?.usd_per_100 != null || !!queue.capacity?.calibrations?.length;
    const q = M.quotaFromForecast(CH.forecast({ queue, events, observed: CH.readObserved(FOLDER) }), { calibrated });
    const text = M.quotaText({ pct: q.quotaPct, label: q.quotaLabel, fiveHour: q.fiveHourPct });
    return text ? `QUOTA: ${text}` : null;
  } catch {
    return null; // error-ignored: a display line; the pulse goes on without it
  }
}

/** The machine queue's one line (lib/gateQueueView.js), or null. Never throws: display only. */
function gateQueueLine() {
  try {
    const { config } = require('./lib/queueConfig.js');
    const GQ = require('./lib/gateQueue.js');
    const setup = GQ.setupFrom(config());
    if (!setup.enabled) return null;
    const V = require('./lib/gateQueueView.js');
    // GATE-FASTLANE-1 item 3: every lane (gate slots, receive lane, fast lane), so a receive waiting for the receive
    // lane is counted; the gate slots alone said "0 waiting" while two receives waited.
    return V.pulseLine(GQ.machineSnapshot(setup, V.snapshot, { evidenceLock: PR.evidenceLockRoot() }), { slots: setup.slots });
  } catch {
    return null; // error-ignored: a line that cannot be read is no line
  }
}

// ---- The stuck sweep (JAM-9) ----------------------------------------------------------------------------------

/** The gate queue's holders and waiters ({} when it is off or cannot be read). */
function gateSnapshot() {
  return PR.gateSnapshot();
}

/**
 * FR-58: the tracks (of `ids`) whose agent waits in the gate queue or holds a slot there (JAM-9's
 * stuckSweep.waitingForGate on the snapshot), as { ids, lines }: one WAITING line each. Read only, never throws.
 */
function gateWaiting(ids, gate) {
  const out = { ids: new Set(), lines: [] };
  for (const id of new Set(ids)) {
    try {
      const g = SW.waitingForGate(id, gate);
      if (!g) continue;
      out.ids.add(id);
      out.lines.push(SW.gateWaitText(id, g));
    } catch {
      // error-ignored: no gate fact for this track, its own line stays
    }
  }
  return out;
}

/** The running wait-mode runs, with how long each has been quiet (no new output; the newest of its files). */
function runFacts(now) {
  return PR.runFacts(FOLDER, now);
}

/** The background waiter's heartbeat (cli/wait.mjs; removed on a clean exit): alive false = killed. Null when none. */
function waiterFact(now) {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(FOLDER, 'wait-heartbeat.json'), 'utf8'));
    const beat = Date.parse(h?.beatAt ?? '');
    if (Number.isFinite(beat) && now - beat < 5 * 60_000) return { pid: h.pid ?? null, alive: true };
    const alive = h?.pid ? require('./lib/pidIdentity.js').holderAlive({ pid: Number(h.pid), started: h.startedAt }) : false;
    return { pid: h?.pid ?? null, startedAt: h?.startedAt ?? null, beatAt: h?.beatAt ?? null, alive };
  } catch {
    return null; // no waiter file: nobody waited, or it ended cleanly
  }
}

/** The base health entry (cli/baseHealth.mjs HEALTH_FILE), or null. */
function baseFact() {
  try {
    return require('./lib/baseHealth.js').readState(path.join(FOLDER, 'base-health.json')).current;
  } catch {
    return null;
  }
}

/** What the sweep looks at (lib/stuckSweep.js detect). `silent` only from the full pulse (it reads git). */
function stuckFacts(queue, { scratch = null, found = null, silent = [], gate = {}, now = Date.now() } = {}) {
  const deliveries = [];
  const reports = {};
  for (const d of found ?? findDeliveries(queue)) {
    // JAM-9d: commits the branch has over the base (0: the work is already on main, so no receive). null: not known.
    const t = queue.tasks.find((o) => o.id === d.id);
    const n = gitRead(['rev-list', '--count', `refs/heads/${BASE}..refs/heads/${t?.branch ?? `${PREFIX}${d.id}`}`]);
    const ahead = n == null || String(n).trim() === '' ? null : Number(String(n).trim());
    deliveries.push({ id: d.id, status: d.status, mtimeMs: d.mtimeMs, ahead: Number.isFinite(ahead) ? ahead : null });
    if (d.status !== 'PARTIAL') continue;
    try {
      reports[d.id] = trackReport(queue.tasks.find((o) => o.id === d.id)).report?.text ?? '';
    } catch {
      reports[d.id] = '';
    }
  }
  let ciWatchOn = false;
  try {
    ciWatchOn = require('./lib/ciWatch.js').ciWatchSetup(CONFIG).enabled === true;
  } catch {
    ciWatchOn = false;
  }
  return {
    now,
    scratch,
    tasks: queue.tasks ?? [],
    deliveries,
    reports,
    base: baseFact(),
    ciWatchOn,
    // The CI file's own red (ci-health.json): with push.ciRedBlocksMerge off the base file never says it (audit 11.12).
    ciRed: (() => {
      try {
        const BH = require('./lib/baseHealth.js');
        return BH.ciRedOpen(BH.readCiState(FOLDER));
      } catch {
        return null;
      }
    })(),
    // HF-FLOW-B: the noAgent row's facts (commits ahead, the holding worktree and its dirt) for the NO AGENT list.
    noAgent: (() => {
      try {
        return SW.noAgentFacts(findWithoutAgent(queue), { base: BASE, git: gitRead });
      } catch {
        return []; // error-ignored: the rest of the sweep
      }
    })(),
    silent,
    gate,
    runs: runFacts(now),
    receiveClaims: SW.receiveClaimIds(FOLDER),
    waiter: waiterFact(now),
  };
}

/**
 * HF2-PULSE (B2a): the track tips a receive or merge run gates, read as lib/waitMode.js trackTipsOf reads them (each
 * positional word of keyArgs that can be a task id, `<branchPrefix><id>`, null when git has no such branch). [] for
 * any other command, so its key stays as it was.
 */
function runTips(command, args) {
  if (command !== 'receive' && command !== 'merge') return [];
  return require('./lib/waitMode.js')
    .keyArgs(command, args)
    .filter((w) => typeof w === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(w))
    .map((id) => String(gitRead(['rev-parse', '--verify', '-q', `refs/heads/${PREFIX}${id}^{commit}`]) ?? '').trim() || null);
}

/** What the sweep acts with: wait-mode runs, a detached command, a short command, the queue lock and the time log. */
function sweepDeps() {
  const W = require('./lib/waitMode.js');
  const entry = path.join(HERE, 'ravenseat.mjs');
  // The commands the sweep starts never run the piggyback sweep themselves (no nesting).
  const env = { ...process.env, QUEUE_STUCK_PIGGYBACK: 'off' };
  return {
    startRun(command, args) {
      const head = spawnSync('git', ['-C', MAIN_TREE, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
      const sha = head.status === 0 ? String(head.stdout).trim() : null;
      // HF2-PULSE (B2a): the track tips read once, as the manual path (lib/waitMode.js main) reads them, for the key and
      // for the run's meta. Without keyCwd and tips in the meta a later receive on a moved tip could not find this run
      // as stale (staleRuns, cli/merge/receiveChecks.mjs staleClaimStopped) and stopped on ALREADY RECEIVING instead.
      const tips = runTips(command, args);
      // The same key the orchestrator's own call gets (command, arguments, folder, commit, tips), so it attaches to this run.
      const key = W.runKey({ command, args, cwd: MAIN_TREE, sha, trackTips: tips });
      const extra = { keyCwd: MAIN_TREE, sha, tips, linked: false };
      // As the manual path: a live run of the same receive on a tip that has moved since is stopped first.
      for (const x of W.staleRuns({ folder: W.runsFolder(FOLDER), command, args, keyCwd: MAIN_TREE, tips, sha })) {
        W.stopRun({ folder: W.runsFolder(FOLDER), id: x.id, reason: `superseded: tip is now ${x.now}` });
      }
      const run = W.startOrAttach({
        extra,
        folder: W.runsFolder(FOLDER),
        command,
        args,
        key,
        what: `${CLI} ${command} ${args.join(' ')}`,
        childArgv: [entry, command, ...args],
        cwd: MAIN_TREE,
        hardSec: W.setupFrom(CONFIG, process.env).hardSec,
        env: { ...env, QUEUE_WAIT: 'off' },
      });
      return { id: run.id };
    },
    spawn(args) {
      const folder = W.runsFolder(FOLDER);
      fs.mkdirSync(folder, { recursive: true });
      const log = fs.openSync(path.join(folder, `stuck-${args[0]}-${Date.now()}.log`), 'a');
      try {
        spawn(process.execPath, [entry, ...args], { cwd: MAIN_TREE, detached: true, stdio: ['ignore', log, log], env, windowsHide: true }).unref();
      } finally {
        fs.closeSync(log);
      }
    },
    runSync(args) {
      const r = spawnSync(process.execPath, [entry, ...args], { cwd: MAIN_TREE, encoding: 'utf8', timeout: 60_000, env, windowsHide: true });
      if (r.error) throw r.error;
      return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    },
    editQueue: (fn) => edit(fn),
    log: (row) => logEvent([row]),
  };
}

/**
 * The full sweep of the pulse: detect, act on the safe states once, and the lines. Returns { items, lines, drop }:
 * `drop` is the silent tracks whose SILENT and GONE lines the sweep replaced (resumed with success, or waiting in the
 * gate queue; sweepDrop). Never throws.
 */
function stuckSweep(queue, { scratch = null, found = null, silentAll = [], gate = gateSnapshot(), args = {}, deps = null, now = Date.now() } = {}) {
  // The same lock as the piggyback run (JAM-9d): before, the pulse read and wrote stuck-sweep.json without it, so a
  // fill's piggyback and the pulse could both act on one state (audit P0-11, 11.12). Busy: this pulse skips the sweep.
  const lock = require('./lib/stuckPiggyback.js').lockFor(FOLDER);
  const held = lock ? lock.take() : true;
  if (!held) return { items: [], lines: ['(stuck sweep: another command holds stuck-sweep.json; skipped this pulse)'], drop: new Set() };
  try {
    const setup = SW.setupFrom(CONFIG);
    const memory = SW.readMemory(FOLDER);
    // The WAITING lines themselves come from gateWaiting in cmdPulseCheck (FR-58), which also covers a GONE track.
    const waitingIds = silentAll.filter((s) => SW.waitingForGate(s.id, gate)).map((s) => s.id);
    const facts = stuckFacts(queue, { scratch, found, silent: scratch ? silentAll : [], gate, now });
    const planned = SW.plan(SW.detect(facts, { cli: CLI, setup }), { setup, memory, mode: 'pulse' });
    const r = SW.act(planned, { deps: deps ?? sweepDeps(), memory, now, cli: CLI, liveReceives: SW.liveReceiveCount(facts.runs, facts.receiveClaims) });
    const changed = JSON.stringify(r.memory.done ?? {}) !== JSON.stringify(memory.done ?? {});
    if (changed || args.until != null || SW.hasMemory(FOLDER))
      SW.writeMemory(FOLDER, { ...r.memory, heartbeat: new Date(now).toISOString() }, { now, setup });
    const drop = sweepDrop(waitingIds, r.acted);
    return { items: r.items, lines: r.lines, drop };
  } catch (e) {
    return { items: [], lines: [`(stuck sweep: ${String(e?.message ?? e).split('\n')[0]})`], drop: new Set() };
  } finally {
    if (lock && held) lock.give();
  }
}

/**
 * The piggyback run (JAM-9 1b, lib/stuckPiggyback.js): the cheap detectors and safe fixes, at most once per
 * stuck.everyMin, for the commands that touch the queue and the main-session hooks. Prints at most two lines on stderr,
 * so no command's own output (or --json) changes. Never throws, never sets the exit code.
 */
/** JAM-9d: the piggyback for show and merge --plan: report only, never a receive or a queue edit. */
export function stuckPiggybackReport() {
  return stuckPiggyback({ readOnly: true });
}

export function stuckPiggyback({ readOnly = false } = {}) {
  try {
    const scratch = scratchText(null);
    const r = require('./lib/stuckPiggyback.js').run({
      readOnly,
      folder: FOLDER,
      cfg: CONFIG,
      cli: CLI,
      gather: () => stuckFacts(read(), { scratch: scratch === '<scratchpad>' ? null : scratch }),
      deps: sweepDeps(),
    });
    for (const l of r.lines) console.error(l);
    return r;
  } catch {
    return { lines: [], ran: false }; // error-ignored: the command it rides on goes on
  }
}

// ---- The auto batch (AUTO-BATCH, lib/batchMerge.js autoBatchDecision) ------------------------------------------------

const BM = require('./lib/batchMerge.js');
const RH = require('./lib/logic/reviewHold.js');
const MLK = require('./lib/mergeLock.js');

/**
 * BATCH-LOCK-1 (FR-105): the line when a merge holds the merge lock, or null when none does. Every merge of an auto
 * batch would exit 1 on a held lock ("another merge is running"), so the batch waits for the next pulse instead.
 */
function mergeLockWait(ids) {
  const h = MLK.heldBy(FOLDER);
  if (!h) return null;
  return `AUTO BATCH waits for ${h.command ?? 'merge'} ${h.task ?? '?'} (pid ${h.pid ?? '?'}): the merge lock is held; ${ids.length} task(s) ready to merge (${ids.join(' ')}).`;
}
/**
 * One merge step of a run may take this long; the lock is refreshed per step. A batch step is up to maxRounds gates
 * plus a culprit search, so 3 h killed it part-way (audit 11.12): lib/batchMerge.js autoStepMs derives it.
 */
const AUTO_STEP_MS = BM.autoStepMs(CONFIG);
const AUTO_PLAN_MS = 10 * 60 * 1000;

/** The environment of the run and its commands: no piggyback sweep, no wait mode (the run itself waits). */
const autoEnv = () => ({ ...process.env, QUEUE_STUCK_PIGGYBACK: 'off', QUEUE_WAIT: 'off' });
const baseHead = () => String(gitRead(['rev-parse', '-q', '--verify', `refs/heads/${BASE}`]) ?? '').trim() || null;

/**
 * The tasks ready to merge (lib/batchMerge.js mergeReady), oldest delivery first. Read only. BM-AUDIT-2 (P1-4.1): a
 * task ready on receive's record is checked against the evidence store too (cli/merge.mjs evidenceGate; `entries` is
 * the pulse's one reader), so a red entry on its tip keeps it out of the count.
 */
function autoReady(queue, found, { entries = evidenceReader() } = {}) {
  return autoReadyFacts(queue, found, { entries }).map((c) => c.id);
}

/**
 * autoReady's tasks with the facts read for them ({ id, task, tip, gate, blockCode }), oldest delivery first: the auto
 * merge of one (AUTO-MERGE-ONE-1, lib/batchMerge.js autoOneDecision) checks its guards on them with no second git read.
 */
function autoReadyFacts(queue, found, { entries = evidenceReader() } = {}) {
  const pending = new Map((found ?? []).map((d) => [d.id, d.status ?? 'a report']));
  const out = [];
  const review = (queue.tasks ?? [])
    .filter((o) => o.status === 'review')
    .sort((x, y) => String(x.delivered ?? '').localeCompare(String(y.delivered ?? '')));
  for (const o of review) {
    const tip = String(gitRead(['rev-parse', '-q', '--verify', `refs/heads/${o.branch ?? `${PREFIX}${o.id}`}`]) ?? '').trim() || null;
    const f = { tip, unreceived: pending.get(o.id) ?? null, blockCode: L.openBlockOf(o)?.code ?? null };
    if (!BM.mergeReady(o, f).ok) continue;
    const gate = evidenceGate(o, tip, entries);
    if (!BM.mergeReady(o, { ...f, gate }).ok) continue;
    out.push({ id: o.id, task: o, tip, gate, blockCode: f.blockCode });
  }
  return out;
}

/**
 * The run itself (`merge --auto-batch-run <ids>`, started detached by autoBatchStep; cmdAutoBatchRun): under the lock,
 * and only when merge.autoBatch is on, the ids are exactly the set the pulse started (auto-batch.json) on the current
 * base head and each is still ready to merge (lib/batchMerge.js autoRunRefusal). Then the plan (merge --batch --plan),
 * the batch on a BATCH verdict and the cost-solo merges in delivery order (autoSteps), each the CLI's own command with
 * all its checks. What the plan leaves (another SOLO reason, NEXT BATCH) is said and left to the orchestrator. A run
 * that lost its lock stops before the next step. One auto-batch time log row. Returns { ran, steps, left, refused? }.
 */
function runAutoBatch(ids, { say = (l) => console.log(l) } = {}) {
  const base = baseHead();
  const lock = BM.takeAutoLock(FOLDER, { key: BM.autoKey(ids, base) });
  if (!lock.ok) {
    say(`AUTO BATCH: another run holds the lock${lock.held?.pid ? ` (pid ${lock.held.pid})` : ''}${lock.error ? ` (${lock.error})` : ''}; nothing was done.`);
    return { ran: false, steps: [], left: [], refused: 'the lock is held' };
  }
  try {
    // A merge holds the merge lock: every step would be refused. The memory for this set is given back (an empty one,
    // as autoBatchStep's forget does with no earlier memory), so the next pulse retries.
    const waits = mergeLockWait(ids);
    if (waits) {
      if (BM.readAutoMemory(FOLDER)?.key === BM.autoKey(ids, base)) BM.writeAutoMemory(FOLDER, {});
      say(`${waits} Nothing was done; the next pulse tries again.`);
      return { ran: false, steps: [], left: [], refused: 'the merge lock is held' };
    }
    const queue = read();
    // MERGE-HOLD-1: the hold came on after the pulse started this run: nothing merges, and the memory is given back so
    // the pulse after the hold starts the batch again.
    const hold = L.mergeHoldLine(queue, CLI);
    if (hold) {
      if (BM.readAutoMemory(FOLDER)?.key === BM.autoKey(ids, base)) BM.writeAutoMemory(FOLDER, {});
      say(`${hold} Nothing was done; the pulse after the hold tries again.`);
      return { ran: false, steps: [], left: [], refused: 'merges are held' };
    }
    const memory = BM.readAutoMemory(FOLDER);
    const refused = BM.autoRunRefusal({
      ids,
      threshold: autoThreshold(),
      known: (queue.tasks ?? []).map((o) => o.id),
      ...BM.autoRunFacts(autoReadyFacts(queue, findDeliveries(queue)), AU.modeOf(CONFIG)),
      memory,
      base,
    });
    if (refused) {
      say(`AUTO BATCH: refused, ${refused}; nothing was done.`);
      return { ran: false, steps: [], left: [], refused };
    }
    return autoRunSteps(ids, { say, key: BM.autoKey(ids, base), memory });
  } finally {
    BM.releaseAutoLock(FOLDER);
  }
}

/** The steps of a run that holds the lock and passed autoRunRefusal (runAutoBatch). */
function autoRunSteps(ids, { say, key = null, memory = null }) {
  const entry = path.join(HERE, 'ravenseat.mjs');
  const run = (args, timeout) => {
    const r = spawnSync(process.execPath, [entry, ...args], {
      cwd: MAIN_TREE, encoding: 'utf8', env: autoEnv(), timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
    });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n(${r.error.message})` : ''}`;
    return { code: r.status ?? 1, out: out.trimEnd() };
  };
  const steps = [];
  let left = [];
  let lost = false;
  let held = false;
  // BM-AUDIT-2 (P1-4.2): the plan as JSON (merge --batch --plan --json, lib/batchMerge.js planFromJson), never a regex on
  // its text: a NOTE or WARN line, or a new wording, cannot be read as a task id. Its text lines go to the run's log.
  const plan = run(['merge', '--batch', '--plan', '--json', ...ids], AUTO_PLAN_MS);
  const parsed = plan.code === 0 ? BM.planFromJson(plan.out) : null;
  say(`AUTO BATCH plan for ${ids.join(' ')} (exit ${plan.code}):`);
  // The log keeps the plan as people read it: any other output, then the plan's own text lines from the JSON.
  const shown = parsed
    ? [...plan.out.split(/\r?\n/).filter((l) => !l.trim().startsWith('{')), ...parsed.lines].join('\n').trim()
    : plan.out;
  if (shown) say(shown);
  if (plan.code === 0 && !parsed) say('AUTO BATCH: the plan gave no JSON line; nothing was merged.');
  if (parsed) {
    const s = BM.autoSteps(parsed, ids);
    left = s.left;
    for (const step of s.steps) {
      // The lock is still ours (a stale takeover elsewhere would show here): else stop before the next merge.
      if (!BM.refreshAutoLock(FOLDER)) {
        lost = true;
        say(`AUTO BATCH: the lock is no longer this run's; stopped before ${CLI} ${step.args.join(' ')}.`);
        break;
      }
      // The steps take the merge lock themselves and give it back, so a holder seen here is another merge: stop
      // instead of a merge that would exit 1 (FR-105).
      const waits = mergeLockWait(ids);
      if (waits) {
        say(`${waits} Stopped before ${CLI} ${step.args.join(' ')}.`);
        break;
      }
      const r = run(step.args, AUTO_STEP_MS);
      say(`AUTO BATCH ${CLI} ${step.args.join(' ')}: exit ${r.code}`);
      if (r.out) say(r.out);
      steps.push({ command: step.args.join(' '), code: r.code });
      // HF-FLOW-A: a merge hold set while the run goes (exit 15): stop before the next merge and give the memory back,
      // as runAutoBatch does for a hold seen at the start, so the pulse after the hold starts the batch again.
      if (r.code === L.EXIT_DRAIN) {
        held = true;
        if (key && BM.readAutoMemory(FOLDER)?.key === key) BM.writeAutoMemory(FOLDER, {});
        say('AUTO BATCH: merges are held now; stopped. The pulse after the hold tries again.');
        break;
      }
    }
    for (const l of left) say(`AUTO BATCH left ${l.id}: ${l.reason}`);
  }
  logEvent([{
    schema_v: 1, time: new Date().toISOString(), event: 'auto-batch', action: 'ran', ids,
    plan: plan.code, steps, left: left.map((l) => l.id), ...(lost ? { lost_lock: true } : {}), ...(held ? { merge_hold: true } : {}),
  }]);
  // AUTO-MERGE-ONE-1: the end of a merge of one is a row of the autonomy log (step merge), so the counters see it.
  const endRow = BM.autoOneEndRow(memory, { steps, left });
  if (endRow) for (const l of AL.recordDecisions(FOLDER, [endRow], { mode: AU.modeOf(CONFIG) }).lines) say(l);
  return { ran: true, steps, left, lost, held };
}

/**
 * `ravenseat merge --auto-batch-run <id,id,...>`: the auto batch's own run, under the queueWork command merge (the
 * pulse-check that starts it only reads). cli/merge.mjs cmdMerge hands the flag here. Not for people: it refuses unless
 * the pulse started exactly this set (runAutoBatch). Exit 0 when every step was green, 1 otherwise, 2 on a usage error.
 */
export function cmdAutoBatchRun() {
  const i = a.indexOf('--auto-batch-run');
  const ids = BM.autoRunIds(i >= 0 ? a[i + 1] : null);
  if (!ids) {
    console.error('ravenseat merge --auto-batch-run takes task ids separated by commas (the pulse starts it; not for people).');
    process.exitCode = EXIT_USAGE;
    return;
  }
  const r = runAutoBatch(ids);
  process.exitCode = r.ran && !r.lost && r.steps.every((s) => s.code === 0) ? 0 : 1;
}

/** Starts the run detached, its output in a log file in the runs folder (like the stuck sweep's commands). */
function spawnAutoBatch(ids, { onError = null } = {}) {
  const folder = require('./lib/waitMode.js').runsFolder(FOLDER);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `auto-batch-${Date.now()}.log`);
  const fd = fs.openSync(file, 'a');
  try {
    const child = spawn(process.execPath, [path.join(HERE, 'ravenseat.mjs'), 'merge', '--auto-batch-run', ids.join(',')], {
      cwd: MAIN_TREE, detached: true, stdio: ['ignore', fd, fd], env: autoEnv(), windowsHide: true,
    });
    // A start that fails after spawn returned (U2, audit P0-5.4): the caller takes its memory back.
    child.on('error', () => onError?.());
    child.unref();
  } finally {
    fs.closeSync(fd);
  }
  return file;
}

/**
 * The pulse's auto batch: with more than merge.autoBatch tasks ready to merge, no run holding the lock and no start for
 * this set on this base head yet, it starts one run (detached; RAVENSEAT_AUTO_BATCH=inline runs it in this process, only
 * under the test runner: lib/batchMerge.js autoInline). Returns { started, active, lines, quiet }: active (a run started or going) drops the MERGE BATCH item, which
 * would only point at the same merge; `quiet` lines are shown like GATE QUEUE (with items or --include-owner). Never throws.
 */
function autoBatchStep(queue, { found = [], now = Date.now(), entries = evidenceReader() } = {}) {
  const none = { started: false, active: false, lines: [], quiet: [] };
  try {
    const threshold = autoThreshold();
    if (!threshold) return none;
    // MERGE-HOLD-1: while a push is tested no auto batch starts (the pulse shows the one MERGE HOLD line itself).
    if (L.mergeHoldOf(queue, now)) return none;
    const facts = autoReadyFacts(queue, found, { entries });
    const lock = BM.readAutoLock(FOLDER, { now });
    const memory = BM.readAutoMemory(FOLDER);
    const base = baseHead();
    const d = batchDecision({ queue, ready: facts.map((c) => c.id), lock, memory, base });
    const ready = d.ids;
    const slots = [...(d.line ? [d.line] : []), ...RH.heldLines(queue.tasks ?? [], { cli: CLI, what: 'auto-batch' })];
    if (d.state === 'below') {
      // AUTO-MERGE-ONE-1: at or below merge.autoBatch, one clean task is merged by the same run under autonomy safe/full.
      const one = autoOneStep({ facts, lock, memory, base, now, slots });
      if (one) return one;
      return slots.length ? { ...none, quiet: slots } : none;
    }
    const list = ready.join(' ');
    if (d.state === 'running') return { ...none, active: true, quiet: [`AUTO BATCH running: ${d.why}; ${ready.length} task(s) ready to merge (${list}).`, ...slots] };
    if (d.state === 'once') return { ...none, quiet: [`AUTO BATCH ${list}: ${d.why}. What is left: ${CLI} merge --batch --plan ${list}`, ...slots] };
    // A merge holds the merge lock (FR-105): start nothing and write no memory; the next pulse after it starts the batch.
    const waits = mergeLockWait(ready);
    if (waits) return { ...none, quiet: [waits, ...slots] };
    const head = `AUTO BATCH started for ${list} (${d.why}): the plan, the batch, then the cost-solo merges in delivery order`;
    return startAutoRun(ready, { key: d.key, head, now, none });
  } catch (e) {
    return { ...none, lines: [`(auto batch: ${String(e?.message ?? e).split('\n')[0]})`] };
  }
}

/**
 * Starts the auto batch's run for `ids` (inline under the test seam, else detached) after writing its memory. The memory
 * is the run's permission (autoRunRefusal reads it), so it is written before the start. U2 (audit P0-5.4): a start that
 * fails takes it back, or the same set was never tried again on that base. `extra` goes in the memory (the merge of one
 * marks itself there, so the run counts its end). Returns autoBatchStep's shape.
 */
function startAutoRun(ids, { key, head, now, none, extra = {} }) {
  const before = BM.readAutoMemory(FOLDER) ?? {};
  if (!BM.writeAutoMemory(FOLDER, { key, at: new Date(now).toISOString(), ids, ...extra }))
    return { ...none, lines: [`(auto batch: its memory could not be written in ${FOLDER}, so nothing was started)`] };
  const forget = () => BM.writeAutoMemory(FOLDER, before);
  if (BM.autoInline(process.env)) {
    const out = [];
    try {
      runAutoBatch(ids, { say: (l) => out.push(l) });
    } catch (e) {
      forget();
      throw e;
    }
    return { ...none, started: true, active: true, lines: [`${head}.`, ...out], quiet: [] };
  }
  let file;
  try {
    file = spawnAutoBatch(ids, { onError: forget });
  } catch (e) {
    forget();
    return { ...none, lines: [`(auto batch: the run could not be started (${String(e?.message ?? e).split('\n')[0]}); the next pulse tries again)`] };
  }
  logEvent([{ schema_v: 1, time: new Date(now).toISOString(), event: 'auto-batch', action: 'started', ids }]);
  return { ...none, started: true, active: true, lines: [`${head}; log ${file}`], quiet: [] };
}

/**
 * AUTO-MERGE-ONE-1 (owner review 16.12): under autonomy.transitions safe or full, with the auto batch below its
 * threshold, one task ready to merge that passes lib/batchMerge.js autoOneDecision's guards (a green proof on its tip, no
 * open review or wiring item, no merge hold, not started once on this base head) is merged by the auto batch's own run:
 * the plan, then `merge <id> --without-fill`, with every check of a merge. Its READY TO MERGE wake is left out of this
 * pulse (`merging`). A refused task keeps today's wake and gets one AUTO SKIP line (autonomy log, step merge); the start
 * and the end are counted there (AUTONOMY-FINISH-1 counters). null when nothing starts. Never throws past autoBatchStep.
 */
function autoOneStep({ facts, lock, memory, base, now, slots }) {
  const mode = AU.modeOf(CONFIG);
  if (mode === 'off' || fromTrackWorktree()) return null;
  const maxTracks = require('./lib/batchSlots.js').maxTracksOf(CONFIG);
  const o = BM.autoOneDecision({ mode, batch: 'below', maxTracks, candidates: facts, lock, memory, base });
  for (const s of o.skips) note('merge', { task: s.id, head: s.tip, kind: 'skip', reason: s.reason });
  const none = { started: false, active: false, lines: [], quiet: [], merging: new Set(), items: [] };
  // Started once on this base head and still ready: the run did not land it, so a person merges it (one item, a wake).
  if (o.state === 'once' && o.id)
    return { ...none, items: [`AUTO MERGE ${o.id}: ${o.why}; its run log is in the runs folder. Merge by hand: ${CLI} merge ${o.id} --wait`], quiet: slots };
  if (!o.start) return null;
  // A merge holds the merge lock (FR-105): the merge would exit 1, so nothing starts and the wake stays.
  const waits = mergeLockWait([o.id]);
  if (waits) return { ...none, quiet: [waits, ...slots] };
  const head = `AUTO MERGE started for ${o.id} (${o.why}): the plan, then ${CLI} merge ${o.id} --without-fill`;
  const r = startAutoRun([o.id], { key: o.key, head, now, none, extra: { one: true, tip: o.tip } });
  if (r.started) {
    note('merge', { task: o.id, head: o.tip, kind: 'merge', outcome: 'started' });
    r.merging = new Set([o.id]);
  }
  return r;
}

// ---- Auto-receive (GATE-AUTO-RECV, PL-AUTONOMY-1 step 2; lib/autonomy.js) --------------------------------------

const AU = require('./lib/autonomy.js');
const AL = require('./lib/autonomyLog.js');

/**
 * AUTONOMY-LOG-1 (lib/autonomyLog.js): every decision of this pulse's automatic steps (act, noop and skip alike), noted
 * by the executors below and written once at the end by autonomyLogLines (a decline already in the log is not written
 * again). Noting never throws and never changes what a step does.
 */
const DECISIONS = [];
function note(step, d) {
  DECISIONS.push({ step, ...d });
}

/** Writes the noted decisions; the lines to print (AUTO SKIP per new skip, one line on a log error). Never throws. */
export function autonomyLogLines({ folder = FOLDER, now = Date.now(), session = null, mode = AU.modeOf(CONFIG), io } = {}) {
  const list = DECISIONS.splice(0);
  if (!list.length) return [];
  return AL.recordDecisions(folder, list, { now, session, mode, ...(io ? { io } : {}) }).lines;
}

/**
 * Whether this pulse-check runs from a track worktree (its cwd is on `<branchPrefix><id>`). The autonomy steps that
 * write the queue through a spawned command (cwd MAIN_TREE: the command's own track check never sees the caller) do
 * nothing then (cicd-RV30). cicd-RV38: a detached HEAD in a linked worktree counts too (a track agent detaches its
 * branch at handover, and then no branch name says "track"); AU.trackWorktreeVerdict holds the rule. Asked once per
 * pulse. Never throws: a cwd git cannot read is no track worktree.
 */
let trackWorktreeCache;
function fromTrackWorktree() {
  if (trackWorktreeCache !== undefined) return trackWorktreeCache;
  try {
    const trackBranch = trackBranchHere();
    const git = (args) => {
      if (trackBranch) return '';
      const r = spawnSync('git', ['-C', process.cwd(), ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
      return r.status === 0 ? String(r.stdout ?? '').trim() : '';
    };
    const head = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    const dirs = head === 'HEAD' ? git(['rev-parse', '--git-dir', '--git-common-dir']).split(/\r?\n/) : [];
    trackWorktreeCache = AU.trackWorktreeVerdict({ trackBranch, head, gitDir: dirs[0], commonDir: dirs[1], cwd: process.cwd() });
  } catch {
    trackWorktreeCache = false; // error-ignored: not a git tree, so not a track worktree
  }
  return trackWorktreeCache;
}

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

/**
 * AUTONOMY-FINISH-1: the end of an automatic receive. Each auto-receive entry still 'started' in auto-transitions.json
 * whose run has ended gets its final state (lib/autonomy.js receiveFinish: completed, failed or lost), written under
 * the lock before anything is printed, so a run is ended once and never looped. A completed run's reviewer lines, or a
 * READY TO MERGE line, are pulse items; `show` holds the calls that mark that output read (<id>.shown.json), which the
 * caller runs only after the pulse is printed. Every other end (failed, lost, any doubt) is one item in place of the
 * RUN line that names `receive --wait` (the output stays unread). `runIds` is the runs whose RUN line an item here replaces. `deps` ({ state(run),
 * output(run), mark(run, sizes) }) is for a test double. With the switch off it reads and writes nothing. Never throws.
 */
function autoReceiveEndStep(queue, { heldIds = new Set(), now = Date.now(), deps = null } = {}) {
  const none = { items: [], lines: [], show: [], runIds: new Set() };
  if (AU.modeOf(CONFIG) === 'off') return none;
  if (fromTrackWorktree()) return none; // cicd-RV38: a track worktree writes no state
  const W = require('./lib/waitMode.js');
  const d = {
    state: (run) => W.runState(W.runsFolder(FOLDER), run, { now }),
    queue: () => read(),
    output: (run) => PR.runOutput(FOLDER, run),
    mark: (run, sizes) => PR.markShown(FOLDER, run, sizes),
    ...(deps ?? {}),
  };
  const open = (list) => (list ?? []).filter((e) => e?.kind === 'auto-receive' && e.status === 'started');
  try {
    // A cheap look first: no started entry, no lock taken (the usual pulse).
    if (!open(AU.readState(FOLDER)).length) return none;
    if (!AU.takeLock(FOLDER, { now })) return none; // another pulse holds it: the next pulse ends the run
    const ended = [];
    try {
      let state = AU.readState(FOLDER);
      if (state == null) return none; // does not parse: autoReceiveStep says so, nothing is ended here (fail closed)
      // HF2-PULSE (B2e): the task as queue.json has it now, read once under the lock and after the run has ended. The
      // pulse's own read is from before: a receive that ended after it had the task still running there, so a clean
      // receive was ended as "not in review" for good.
      let live = null;
      for (const e of open(state)) {
        if (heldIds.has(e.task_id)) continue; // PULSE-HOLD-1: a held task's run is ended once the hold is lifted
        const run = e.run ? d.state(e.run) : { missing: true };
        if (run?.running) continue;
        const out = e.run && run?.done && run.exit === 0 ? d.output(e.run) : null;
        live ??= d.queue() ?? queue;
        const task = (live.tasks ?? []).find((o) => o.id === e.task_id) ?? null;
        const fin = AU.receiveFinish(e, run, { text: out?.text ?? null, read: Boolean(out?.read), task, cli: CLI, now });
        if (!fin) continue;
        state = AU.withEntry(state, { ...e, ...fin.patch });
        ended.push({ e, fin, out });
      }
      if (!ended.length) return none;
      AU.writeState(FOLDER, state); // the final states first: a throw here prints nothing and marks nothing
    } finally {
      AU.releaseLock(FOLDER);
    }
    const res = { ...none, runIds: new Set() };
    for (const { e, fin, out } of ended) {
      // One item: the reviewer lines belong to their task's line. Output read already: a display line only.
      if (fin.display) res.lines.push(fin.line);
      else res.items.push([fin.line, ...fin.lift].join('\n'));
      if (e.run) res.runIds.add(e.run);
      if (fin.show && e.run && out) res.show.push(() => d.mark(e.run, { out: out.out, err: out.err }));
      note('receive', { task: e.task_id, head: e.head_sha, kind: fin.kind, run: e.run ?? null, outcome: fin.line });
      logEvent([{ schema_v: 1, time: new Date(now).toISOString(), event: 'auto-transition', action: fin.kind, kind: 'auto-receive', task: e.task_id, head: e.head_sha, run: e.run ?? null }]);
    }
    return res;
  } catch (e) {
    return { ...none, lines: [`(auto receive end: ${String(e?.message ?? e).split('\n')[0]}; the RUN lines stay)`] };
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
 * The red command's own output from the red receive's gates.mjs log (gates-receive-<id>.log beside gates-<id>.md, the
 * file receive wrote), or null: no log, a log from another run (its time outside the red run's window), or no section
 * for the command. The brief's 40-line tail is never used: it rarely holds vitest's whole failure list.
 */
function redOutput(o, command) {
  const g = o.gate_check ?? {};
  if (!g.file || !command) return null;
  try {
    const file = path.join(path.dirname(g.file), `gates-receive-${o.id}.log`);
    if (!AU.logInWindow(fs.statSync(file).mtimeMs, g)) return null; // a log from another run
    return AU.commandSection(fs.readFileSync(file, 'utf8'), command);
  } catch {
    return null; // error-ignored: no output, so the failing files are not known (no automatic round)
  }
}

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
const SAFE_BRANCH = /^(?![-/])(?!.*\.\.)[A-Za-z0-9._/-]+$/;

/**
 * The files the task's branch changes since its merge base that still differ from the base tip (autoUnblock.js
 * parkGuard's "unmerged changes"):`git diff --name-only <base>...<branch>` less the files equal on both tips. null when git cannot tell.
 */
function unmergedFiles(o) {
  const branch = String(o?.branch ?? `${PREFIX}${o?.id}`);
  if (!SAFE_BRANCH.test(branch) || !SAFE_BRANCH.test(BASE)) return null;
  const list = (args) => {
    const out = gitRead(args);
    return out == null ? null : String(out).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  };
  const ours = list(['diff', '--name-only', `${BASE}...${branch}`, '--']);
  if (ours == null) return null;
  const differ = list(['diff', '--name-only', BASE, branch, '--']);
  if (differ == null) return null;
  const set = new Set(differ);
  return ours.filter((f) => set.has(f));
}

/** The free run slots now, as startItems reads them (0 while a start guard stops starts or on any error). */
function slotsNow(queue) {
  try {
    const load = measureLoad();
    if (L.startGuard(queue, dailyUsageFor(queue), { cursor: readCursor(), load })) return 0;
    const available = L.spaceUse(queue, { now: Date.now() }).available;
    return Math.max(0, load ? Math.min(available, L.loadSlotsFor(queue, load).newSlots) : available);
  } catch {
    return 0; // error-ignored: no slot reading, no automatic resume
  }
}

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

// ---- The time log, parsed once per pulse (PULSE-PARSE; plans/token-and-load-review-2026-12-10.md section 6.1) ----
// findSilent, findSpinning and findGone (through attemptRows) each read and parsed the time log on every pulse (2.1 MB,
// about 1,100 rows a day), and attemptRows' label lookup read whole transcripts. pulseLog reads the log once, lazily,
// from the earliest window any of them needs, and hands the same rows to each (`rows` is a function, so a pulse with
// no active task reads nothing). The current file is read from a saved byte offset: the sidecar <time log>.pulse.idx
// (family 'log-index', lib/store/families.js) holds { version, headLen, head, offset, before }: every row in bytes
// [0, offset) is older than `before` (ms). It is trusted only while the log still starts with the hashed head (no
// rotation or rewrite), is at least `offset` long and the window starts at or after `before`; anything else reads the
// whole current file, as before. A window that reaches into a monthly archive (the 7-day margin of
// lib/timeLogArchive.js readText) reads through readTimeLog, as before. The sidecar is written only when it moves.
// Friction: rows older than the window are no longer handed out; every caller windows by time already. A row without a
// time before the offset is skipped (only a torn or foreign line has none).

const PULSE_IDX_VERSION = 1;
/** How much of the log's start the sidecar's head hash covers. */
const PULSE_IDX_HEAD = 512;
/** How far before the window the next offset is put, so rows written a little out of order stay on the safe side. */
const PULSE_IDX_SLACK_MS = 15 * 60_000;
/** lib/timeLogArchive.js MARGIN_MS: an archive that ended less than this before the window is still read. */
const ARCHIVE_MARGIN_MS = 7 * 86_400_000;
/** How much of a transcript the label lookup reads: the label is in the first user message, the mission. */
export const LABEL_HEAD_BYTES = 64 * 1024;

const hashHead = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32);

/** Bytes [from, to) of a file (fewer when it is shorter). Throws as openSync does. */
function readBytes(file, from, to) {
  const len = Math.max(0, to - from);
  if (!len) return Buffer.alloc(0);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    return buf.subarray(0, fs.readSync(fd, buf, 0, len, from));
  } finally {
    fs.closeSync(fd);
  }
}

/** The rows of a buffer of JSON lines with the byte where each line starts; bad lines skipped (as TK.readRows). */
function rowsWithStarts(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    const end = nl < 0 ? buf.length : nl;
    const line = buf.toString('utf8', pos, end).trim();
    if (line) {
      try {
        // end: the byte after the row's newline (null for a last line with no newline yet, which may still grow).
        out.push({ row: JSON.parse(line), start: pos, end: nl < 0 ? null : nl + 1 });
      } catch {
        /* half line from a concurrent writer */
      }
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  return out;
}

/**
 * The time log rows a window starting at `fromMs` needs, read from the saved offset (see above). `fallback(from)` is the
 * old full read (readTimeLog), used for no window, a window that reaches into an archive, and any read error.
 * @returns {object[]}
 */
export function timeLogRowsFrom(log, fromMs, { fallback = (from) => readTimeLog({ from }), archives = (f) => require('./lib/timeLogArchive.js').archives(f) } = {}) {
  if (!Number.isFinite(fromMs)) return fallback(null);
  try {
    if (archives(log).some((x) => x.endMs + ARCHIVE_MARGIN_MS >= fromMs)) return fallback(fromMs);
    const size = fs.statSync(log).size;
    const idx = `${log}.pulse.idx`;
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(idx, 'utf8'));
    } catch {
      saved = null; // no sidecar yet, or a broken one: read the whole file
    }
    const trusted =
      saved?.version === PULSE_IDX_VERSION &&
      Number.isInteger(saved.offset) &&
      Number.isInteger(saved.headLen) &&
      Number.isFinite(saved.before) &&
      saved.offset >= 0 &&
      saved.offset <= size &&
      // The head hash covers the log's first bytes as the writer saw them; an empty head proves nothing about a file
      // the offset points into (review L1).
      saved.headLen === Math.min(PULSE_IDX_HEAD, size) &&
      (saved.offset === 0 || saved.headLen > 0) &&
      fromMs >= saved.before &&
      hashHead(readBytes(log, 0, saved.headLen)) === saved.head;
    const start = trusted ? saved.offset : 0;
    const list = rowsWithStarts(readBytes(log, start, size));
    // The next offset: the first row at or after the window (less the slack); every row before it is older than `before`.
    let before = trusted ? saved.before : 0;
    let offset = start;
    const cut = fromMs - PULSE_IDX_SLACK_MS;
    let hit = false;
    let pastOld = null; // the end of the last complete row read so far, when no row in the window came yet
    for (const x of list) {
      const t = Date.parse(x.row?.time ?? '');
      if (Number.isFinite(t) && t >= cut) {
        offset = start + x.start;
        hit = true;
        break;
      }
      if (Number.isFinite(t)) before = Math.max(before, t + 1);
      if (x.end != null) pastOld = x.end;
    }
    // Every row older than the window: the offset moves past them, or the same chunk was read again each pulse (audit
    // 11.12). A last line without a newline is left for the next read.
    if (!hit && pastOld != null) offset = start + pastOld;
    if (!trusted || offset !== start) {
      const headLen = Math.min(PULSE_IDX_HEAD, size);
      try {
        const text = `${JSON.stringify({ version: PULSE_IDX_VERSION, headLen, head: hashHead(readBytes(log, 0, headLen)), offset, before })}\n`;
        require('./lib/store/fileBackend.js').writeText(idx, text, { json: true });
      } catch {
        // error-ignored: the sidecar is a shortcut; the next pulse reads the whole file
      }
    }
    return list.map((x) => x.row);
  } catch {
    return fallback(fromMs);
  }
}

/**
 * The track label an agent's mission gives it, from the first LABEL_HEAD_BYTES of its transcript (the mission is the
 * first user message; a whole transcript can be tens of MB). null when there is no transcript, no mission in the head,
 * or no label in it, as attemptRows' lookup gives.
 */
export function labelFromHead(file, bytes = LABEL_HEAD_BYTES) {
  if (!file) return null;
  let buf;
  try {
    buf = readBytes(file, 0, bytes);
  } catch {
    return null;
  }
  // Only complete lines, unless the whole file fit: a cut JSON line would not parse.
  const text = (buf.length < bytes ? buf : buf.subarray(0, buf.lastIndexOf(0x0a) + 1)).toString('utf8');
  const first = text ? L.firstUserMessage(text) : null;
  return first ? TK.trackFromText(first) : null;
}

/**
 * The pulse's time log: `rows()` reads it once (timeLogRowsFrom, from the earliest window of the active tasks and the
 * open attempts) and keeps the rows; `goneRows()` gives findGone what attemptRows would (labels from the transcript
 * heads), or null when no attempt is open or the GONE check is off, so findGone reads nothing either.
 * Exported for __tests__/fixtures/pulseParseMeasure.mjs (the before/after timing).
 */
export function pulseLog(queue) {
  const tasks = queue?.tasks ?? [];
  // As findGone and attemptRows: running or reviewed tasks with an open attempt, from the oldest open reservation.
  const open = tasks.filter((o) => ['running', 'review'].includes(o?.status) && AT.hasOpen(o.attempts));
  const attemptFrom = open.length
    ? Math.min(...open.flatMap((o) => o.attempts.filter((x) => x.state !== 'ended').map((x) => Date.parse(x.reserved))))
    : null;
  // activeFrom is null both for no active task and for one without a start time (then: read everything).
  const anyActive = tasks.some((o) => ['running', 'review', 'picked'].includes(o?.status));
  const active = anyActive ? (activeFrom(tasks) ?? Number.NaN) : null;
  const windows = [active, attemptFrom].filter((x) => x != null);
  const from = windows.length && windows.every((x) => Number.isFinite(x)) ? Math.min(...windows) : Number.NaN;
  let cache = null;
  const rows = () => (cache ??= timeLogRowsFrom(TIME_LOG, from));
  const goneRows = () => {
    if (!open.length || !(L.silentMinFor(queue) > 0)) return null;
    const label = (agentId) => labelFromHead(findTranscript(agentId));
    return AT.relabelRows(rows(), label, { from: attemptFrom });
  };
  return { rows, goneRows };
}

/**
 * SLOT-FREE-2 A4 (wiring W1/W2, hotfix 13.12): the HUNG lines of the pulse. One fresh busy reading with the queue's task
 * ids (so a flag value is never named); a queue write only when a run hangs or a block the pulse opened is still open
 * (so it can be closed). The reading's errors go to openHungBlocks, so a failed reading never closes a block.
 * Hotfix 13.12 (P1-8b): the reading knows every task id, and the held ones (PULSE-HOLD-1) are taken out of each hung
 * run afterwards: a held task is never named or blocked, a run that names only held tasks gives no line (it was "HUNG -",
 * which withoutHeld let through), and its run still counts as hung, so a block on it is not closed.
 * @param {object} queue the whole queue
 * @param {Set<string>} [heldIds] the tasks the owner holds
 * @returns {string[]}
 */
function hungBlockLines(queue, heldIds = new Set()) {
  const GU = require('./lib/logic/guards.js');
  const all = GU.hungRuns({ folder: FOLDER, fresh: true, known: (queue?.tasks ?? []).map((o) => o.id) });
  const errors = GU.busyErrors();
  if (!all.length && !GU.hasOpenHungBlock(queue)) return [];
  const hung = all.map((h) => ({ ...h, ids: h.ids.filter((id) => !heldIds.has(id)) }));
  const onlyHeld = all.map((h) => h.ids.length > 0 && h.ids.every((id) => heldIds.has(id)));
  const lines = edit((q) => GU.openHungBlocks(q, { cli: CLI, hung, errors }));
  return lines.filter((_, i) => !onlyHeld[i]);
}

/**
 * STALL-WAKE-1 (lib/stallFingerprint.js): the stall counter. The fingerprint of this pulse (active tasks with status
 * and branch head, running background runs, free slots, startable ids, open owner questions) is kept with its first-seen
 * time in <dataFolder>/stall-fingerprint.json; once it has stood for stall.minutes and work could run, one STALL item.
 * The work and blocker reads (git, worktrees) run only when the counter is due. Never throws: an error gives no line.
 * @returns {string[]} zero or one item
 */
function stallItems(live, seen, { startState, found, keep, goneList, waitingIds, entries, now = Date.now() }) {
  try {
    const SF = require('./lib/stallFingerprint.js');
    const heads = new Map();
    const refs = String(gitRead(['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/']) ?? '');
    for (const row of refs.split(/\r?\n/)) {
      const [name, sha] = row.trim().split(' ');
      if (name && sha) heads.set(name, sha);
    }
    const active = (live.tasks ?? [])
      .filter((o) => ['running', 'review', 'picked'].includes(o.status) && !L.isExternalRow(o))
      .map((o) => ({ id: o.id, status: o.status, head: heads.get(o.branch ?? branchFor(o.id)) ?? null }));
    const resolved = new Set(live.resolved ?? []);
    const noAgent = [...findWithoutAgent(seen).map((x) => x.id), ...goneList.filter((x) => !waitingIds.has(x.id)).map((x) => x.id)];
    const fp = SF.fingerprintOf({
      active,
      runs: runFacts(now).map((r) => r.id),
      slotsFree: startState.slotsFree,
      startable: startState.startIds ?? [],
      ownerCalls: Object.keys(live.question ?? {}).filter((id) => !resolved.has(id)),
      noAgent,
    });
    const r = SF.stallDue({ fp, state: readStallState(), now, minutes: SF.stallMinutes(CONFIG) });
    if (r.changed) writeStallState(r.state);
    if (!r.due) return [];
    const work = SF.workFrom({
      slotsFree: startState.slotsFree,
      startable: startState.startIds ?? [],
      unreceived: (keep ?? []).map((d) => d.id),
      // MERGE-HOLD-1: a task that waits only on the merge hold is not work that could run, so it never makes a STALL.
      ready: L.mergeHoldOf(live, now) ? [] : autoReady(seen, found, { entries }),
      noAgent,
    });
    if (!work.length) return [];
    const rk = L.rankingContext(live);
    const blockers = [];
    for (const o of live.tasks ?? []) {
      if (blockers.length >= 5) break;
      if (o.status !== 'waiting') continue;
      const h = L.blockersWithPause(o, live, rk);
      if (h.length) blockers.push(`${o.id}: ${h.join(', ')}`);
    }
    const line = SF.stallLine({ ageMin: r.ageMin, work, blockers, cli: CLI });
    return line ? [line] : [];
  } catch {
    return []; // error-ignored: no stall reading this pulse; the next pulse tries again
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
