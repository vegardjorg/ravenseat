// =============================================================
// cli/pulse/act.mjs: what the pulse changes (SPLIT-PULSE-1): the hold and the away loop, the auto-unblock park, the
// drain mark, the said runs and the process sweep, the stuck sweep and its piggyback, the auto batch and its run, the
// end of an automatic receive, the autonomy log, the HUNG blocks, the stall counter and (SPLIT-PULSE-2) the five
// autonomy executors autoReceiveStep, autoDeferStep, autoFixStep, autoHoldStep and autoReentryStep. Each reads what it
// needs from cli/pulse/collect.mjs and builds its words with cli/pulse/format.mjs. tests/guards/
// pulseTrackWorktreeGuard.test.mjs reads the executors' source here (each asks fromTrackWorktree() before its lock and spawn).
//
// Why a module: cli/pulseCheck.mjs mixed reading state, changing it (autonomy) and printing; its parts live in
// cli/pulse/*.mjs (collect: read only, act: every write, format: text), as cli/merge/ and cli/gates/ did. Moved as it
// was: same lines, same order of checks.
//
// Used by: cli/pulseCheck.mjs.
// =============================================================

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { a, BASE, branchFor, CLI, CONFIG, edit, FOLDER, gitRead, HERE, L, MAIN_TREE, PREFIX, read, require } from '../context.mjs';
import { autoPack } from '../batch.mjs';
import { logEvent } from '../events.mjs';
import { readStallState, writeStallState } from '../idleOk.mjs';
import { evidenceReader } from '../merge.mjs';
import { autoThreshold, batchDecision } from '../merge/batchSlotLine.mjs';
import { taskMergeHold } from '../projects.mjs';
import { findDeliveries, findGone, findSilent, findWithoutAgent, logTime, reviewReportsFor, timeLogOnce } from '../tracks.mjs';
import {
  autoReady, autoReadyFacts, baseFact, baseHead, beginPulseRound, branchTip, busyIds, endPulseRound, taskTip, fromTrackWorktree, gateSnapshot, gateWaiting, mergeLockWait, mergingIds,
  notDeliveredReports, pulseLog, redOutput, resumableGone, runFacts, runTips, scratchText, slotsNow, stuckFacts, unmergedFiles,
} from './collect.mjs';
import { EXIT_USAGE, sweepDrop } from './format.mjs';

const SW = require('./lib/stuckSweep.js');
const AT = require('./lib/logic/attempt.js');
const PR = require('./lib/pulseRuns.js');
const OW = require('./lib/ownerWait.js');
const BM = require('./lib/batchMerge.js');
const RH = require('./lib/logic/reviewHold.js');
const HW = require('./lib/hideWindows.cjs');
const LB = require('./lib/logic/base.js');

/**
 * AGY-WAIT-FOREGROUND-1: why the steps in this file start nothing detached, or null. On a host that ends a run with its
 * command (lib/waitMode.js endsWithCommand) the run would die with the pulse, so each step names the command to run instead.
 */
function notDetached() {
  const W = require('./lib/waitMode.js');
  return W.endsWithCommand(FOLDER) ? W.NOT_DETACHED : null;
}
/**
 * The same for a start the stuck sweep asks for: thrown, so its STUCK item says why and names the command. `notStarted`
 * tells the sweep that nothing was tried (lib/stuckSweep.js act), so the next pulse names the command again.
 */
function refuseDetached() {
  const why = notDetached();
  if (why) throw Object.assign(new Error(`${why}, so nothing was started`), { notStarted: true });
}

/** `--hold <id> --reason` / `--unhold <id>`: sets or clears the task's hold under the queue lock; the line to print. */
export function setHold(args) {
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
export function awayLoopEnd(args) {
  if (args.until == null) return null;
  const r = OW.awayLoopTick(OW.readAwayLoop(FOLDER), { until: args.until, maxTicks: args.maxTicks });
  OW.writeAwayLoop(FOLDER, r.state);
  return r.end ? OW.loopEndLine(r.end) : null;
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
 * Returns { lines, items, changed }; never throws. AUDIT-QUEUE-1: an error before the edit changes nothing; one in the
 * logging after it never hides that the queue changed; and an edit that failed once it had begun may have been written,
 * so it says changed=true and the pulse reads the queue again. Each failure is one AUTO SKIP line, once per cause
 * (unblockFailed). `deps` ({ lib, busy(), merging(), edit, logTime, logEvent }) replaces lib/autoUnblock.js, the run
 * readers, the queue edit and the log writers for a test double (PULSE-WIRING-TEST-1).
 */
export function autoUnblockStep(queue, { heldIds, gone = null, gateWaiting = [], reviewRows: rowsIn = null, deps = null }) {
  let begun = false;
  let r = null;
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
    const facts = { now: Date.now(), heldIds, busy: busy(), merging: merging(), cli: CLI, gone, gateWaiting, unknown: heldIds, unmerged: unmergedFiles, reviewRows, mergeHoldOf: taskMergeHold };
    // A dry run on a copy first: most pulses change nothing, and then the queue is neither locked nor written.
    // PERF-SMALL-1: with nothing in review or parked (AU.idle) there is no copy at all (1.65 MB a pulse).
    const dry = AU.dryStep(queue, facts, { clone: L.cloneJson });
    if (!dry.changed) return { lines: dry.lines, items: [], changed: false };
    r = (deps?.edit ?? edit)((q) => {
      begun = true;
      return AU.step(q, { ...facts, busy, merging });
    });
  } catch (e) {
    unblockFailed(begun ? 'the auto park step failed while it changed the queue, which is read again' : 'the auto park step failed and changed nothing', e);
    return { lines: [], items: [], changed: begun }; // the rest of the pulse goes on; the next pulse tries again
  }
  const iso = new Date().toISOString();
  for (const row of r?.rows ?? []) {
    note('unblock', { task: row.id, kind: row.event, outcome: row.remark });
    try {
      (deps?.logTime ?? logTime)(row.id, row.event, row.remark);
      // PARK-MERGE-1B: one audit event per edit (no changelog entry: `undo` stays the owner's own last step).
      // logTime and logEvent swallow their own errors; logEvent answers false, on the same file logTime writes.
      const logged = (deps?.logEvent ?? logEvent)([{ schema_v: 1, time: iso, event: 'auto-transition', action: 'done', kind: `auto-unblock-${row.event}`, task: row.id }]);
      if (logged === false) throw new Error('logEvent answered false');
    } catch (e) {
      unblockFailed('the queue was changed, but its time log row or event could not be written', e);
    }
  }
  // PARK-MERGE-1B: the ACTION LATE START lines are items (they wake wait --pulse and are said once, under the lock).
  return { lines: r?.lines ?? [], items: r?.items ?? [], changed: !!r?.changed };
}

/**
 * AUDIT-QUEUE-1: a failure of autoUnblockStep as a skip in the decision log, which prints one AUTO SKIP line and stays
 * quiet while the same cause repeats (lib/autonomyLog.js declineKey). The cause is the error's code, else its message
 * with the numbers taken out, so a pid or a temporary file name does not make every pulse a new cause.
 */
function unblockFailed(what, e) {
  const cause = e?.code ? [e.code, e.syscall].filter(Boolean).join(' ') : AL.reasonClass(String(e?.message ?? e).split(/\r?\n/)[0].slice(0, 160));
  note('unblock', { task: 'auto-park', kind: 'skip', reason: `${what} (${cause})` });
}

/**
 * The drain (IN-18): when the queue is drained and the last running track is merged or parked (nothing running, in
 * review or picked), one DRAINED item, said once. `drain.idle_said` in the queue file records that it was said (the only
 * queue write pulse-check makes), so the next tick is silent again; `pause --drain` again or `resume` clears it.
 */
export function drainedItems(queue) {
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
export function runItems() {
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
export function processItems() {
  try {
    return require('./lib/processGuard.js').pulseFor({ folder: FOLDER, cfg: CONFIG });
  } catch {
    return []; // error-ignored: the rest of the pulse
  }
}

/**
 * Stops the superseded runs (waitMode staleRuns), and says each one that outlived its stop: it still holds its key. On
 * stderr, since a command's piggyback sweep gets here too and its own output (or --json) must not change.
 */
export function stopStaleRuns(runs, { folder, W, say = (l) => console.error(l) }) {
  for (const x of runs) {
    const line = W.survivedLine(W.stopRun({ folder, id: x.id, reason: `superseded: tip is now ${x.now}` }), x.id);
    if (line) say(line);
  }
}

/** What the sweep acts with: wait-mode runs, a detached command, a short command, the queue lock and the time log. */
export function sweepDeps() {
  const W = require('./lib/waitMode.js');
  const entry = path.join(HERE, 'ravenseat.mjs');
  // The commands the sweep starts never run the piggyback sweep themselves (no nesting).
  // WINHIDE-1: with the preload in NODE_OPTIONS, so nothing below a detached start opens a console window.
  const env = HW.hiddenWindowsEnv({ ...process.env, QUEUE_STUCK_PIGGYBACK: 'off' });
  return {
    startRun(command, args) {
      refuseDetached();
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
      const folder = W.runsFolder(FOLDER);
      stopStaleRuns(W.staleRuns({ folder, command, args, keyCwd: MAIN_TREE, tips, sha }), { folder, W });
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
      refuseDetached();
      const folder = W.runsFolder(FOLDER);
      fs.mkdirSync(folder, { recursive: true });
      const log = fs.openSync(path.join(folder, `stuck-${args[0]}-${Date.now()}.log`), 'a');
      try {
        // FIX-DETACHED-ERROR-1: a failed start (ENOENT) is no uncaught throw in the pulse; the stuck action is retried next pulse.
        spawn(process.execPath, [entry, ...args], HW.hiddenStart({ cwd: MAIN_TREE, detached: true, stdio: ['ignore', log, log], env, windowsHide: true }))
          .on('error', () => {})
          .unref();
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
export function stuckSweep(queue, { scratch = null, found = null, silentAll = [], goneList = [], gate = gateSnapshot(), args = {}, deps = null, now = Date.now() } = {}) {
  return sweepUnderLock(() => ({ queue, scratch, found, silentAll, goneList, gate }), { beat: args.until != null, deps, now });
}

/** The held tasks (PULSE-HOLD-1), their ids, and the queue without them: what each pulse and the piggyback run look at. */
export function unheld(all) {
  const held = LB.heldTasks(all);
  const heldIds = new Set(held.map((h) => h.id));
  return { held, heldIds, queue: heldIds.size ? { ...all, tasks: (all.tasks ?? []).filter((o) => !heldIds.has(o.id)) } : all };
}

/**
 * PULSE-SELF-1: the full sweep of `orchestrator pulse`, with the same facts as pulse-check's (cli/pulseCheck.mjs
 * automaticSteps): no held task, and no resume of a track whose report says why it stopped. The queue and the tracks are
 * read under the lock, so a second pulse sees what the first one fixed. A sweep that succeeds writes the heartbeat.
 * Returns { lines, drop }: the lines to print (lib/stuckPiggyback.js pulseLines) and stuckSweep's drop. pulse-check's
 * receive results and queue sweep (AUTO RECEIVE, SWEEP) are not part of it. QUEUE_STUCK_PIGGYBACK=off: nothing; from a
 * track worktree: one line, no fix and no heartbeat. Never throws. The arguments are its reads and the sweep itself, for
 * the tests.
 */
export function pulseSweep({
  inTrack,
  env = process.env, readQueue = read, silent = findSilent, gone = findGone, gateNow = gateSnapshot, reports = notDeliveredReports, deliveries = findDeliveries, run = sweepUnderLock,
  sleepLine = (tasks) => require('./lib/stuckPiggyback.js').noteSleep({ folder: FOLDER, cfg: CONFIG, tasks }),
} = {}) {
  const PB = require('./lib/stuckPiggyback.js');
  if (PB.isOff(env)) return { lines: [], drop: new Set() };
  if (inTrack ?? fromTrackWorktree()) return { lines: ['(stuck sweep: orchestrator pulse runs in a track worktree; nothing is fixed from there)'], drop: new Set() };
  const before = [];
  const after = [];
  beginPulseRound(); // WINHIDE-2: one git read of the branch heads for the whole sweep
  try {
    // SLEEP-GAP-1: before the silence is measured, so the time the machine slept is no silence here either.
    const slept = sleepLine(readQueue().tasks);
    if (slept) before.push(slept);
    const facts = () => {
      const { queue } = unheld(readQueue());
      const log = pulseLog(queue);
      const silentAll = silent(queue, { rows: log.rows });
      const goneList = gone(queue, queue.tasks ?? [], log.goneRows());
      const ids = [...silentAll, ...goneList].map((x) => x.id);
      const gate = gateNow();
      after.push(...gateWaiting(ids, gate).lines);
      const bad = reports(queue, ids);
      const scratch = scratchText(null);
      return {
        queue, gate, found: deliveries(queue), scratch: scratch === '<scratchpad>' ? null : scratch,
        silentAll: silentAll.filter((x) => !bad.has(x.id)), goneList: goneList.filter((x) => !bad.has(x.id)),
      };
    };
    const r = run(facts, { beat: true });
    return { lines: [...before, ...PB.pulseLines(r), ...after], drop: r.drop };
  } catch (e) {
    return { lines: [`(stuck sweep: ${String(e?.message ?? e).split('\n')[0]}; not done this pulse)`], drop: new Set() };
  } finally {
    endPulseRound();
  }
}

/** The sweep itself (lib/stuckPiggyback.js full); `readFacts` gives what the caller found, and is called with the lock held. */
function sweepUnderLock(readFacts, { beat, deps = null, now = Date.now() }) {
  let waitingIds = [];
  const gather = () => {
    const { queue, scratch, found, silentAll, goneList, gate } = readFacts();
    const hasScratch = (id) => {
      if (scratch) return true;
      const o = (queue.tasks ?? []).find((t) => t.id === id);
      return typeof o?.scratchpad === 'string' && o.scratchpad.length > 0;
    };
    // The WAITING lines themselves come from gateWaiting in cmdPulseCheck (FR-58), which also covers a GONE track.
    waitingIds = [...silentAll, ...goneList].filter((s) => SW.waitingForGate(s.id, gate)).map((s) => s.id);
    // WEEKEND-REVIEW-1: only a GONE track findSilent's filters allow too; one held back is not resumed as silent either.
    const resumable = resumableGone(queue, goneList, { found: found ?? findDeliveries(queue) });
    const heldBack = new Set(goneList.filter((g) => !resumable.includes(g)).map((g) => g.id));
    return stuckFacts(queue, {
      scratch,
      found,
      silent: silentAll.filter((s) => hasScratch(s.id) && !heldBack.has(s.id)),
      gone: resumable.filter((g) => hasScratch(g.id)),
      gate,
      now,
    });
  };
  const r = require('./lib/stuckPiggyback.js').full({ folder: FOLDER, cfg: CONFIG, cli: CLI, gather, deps: deps ?? sweepDeps(), beat, now });
  return { items: r.items, lines: r.lines, drop: sweepDrop(waitingIds, r.acted) };
}

/**
 * The piggyback run (JAM-9 1b, lib/stuckPiggyback.js): the cheap detectors and safe fixes, at most once per
 * stuck.everyMin, for the commands that touch the queue and the main-session hooks. Prints its lines on stderr,
 * so no command's own output (or --json) changes. Never throws, never sets the exit code.
 */
/**
 * JAM-9d: the piggyback for show and merge --plan: report only, never a receive or a queue edit. It writes nothing to the
 * time log, so show goes on with its `log` (timeLogOnce, for the whole queue); null when no sweep ran.
 */
export function stuckPiggybackReport() {
  return stuckPiggyback({ readOnly: true });
}

export function stuckPiggyback({ readOnly = false, readQueue = read, facts = stuckFacts, run = require('./lib/stuckPiggyback.js').run, logOf = timeLogOnce } = {}) {
  let log = null;
  try {
    const scratch = scratchText(null);
    const r = run({
      readOnly,
      folder: FOLDER,
      cfg: CONFIG,
      cli: CLI,
      gather: () => {
        const all = readQueue();
        log = logOf(all); // with the held tasks, which the sweep leaves out and show does not
        return facts(unheld(all).queue, { scratch: scratch === '<scratchpad>' ? null : scratch, rows: log.rows });
      },
      deps: sweepDeps(),
    });
    for (const l of r.lines) console.error(l);
    return { ...r, log };
  } catch {
    return { lines: [], ran: false, log }; // error-ignored: the command it rides on goes on
  }
}

// ---- The auto batch (AUTO-BATCH, lib/batchMerge.js autoBatchDecision) ------------------------------------------------

/**
 * One merge step of a run may take this long; the lock is refreshed per step. A batch step is up to maxRounds gates
 * plus a culprit search, so 3 h killed it part-way (audit 11.12): lib/batchMerge.js autoStepMs derives it.
 */
export const AUTO_STEP_MS = BM.autoStepMs(CONFIG);
export const AUTO_PLAN_MS = 10 * 60 * 1000;

/** The environment of the run and its commands: no piggyback sweep, no wait mode (the run itself waits). */
// WINHIDE-1: with the preload in NODE_OPTIONS, so a detached batch's merges and checks open no console windows.
export const autoEnv = () => HW.hiddenWindowsEnv({ ...process.env, QUEUE_STUCK_PIGGYBACK: 'off', QUEUE_WAIT: 'off' });

/**
 * The run itself (`merge --auto-batch-run <ids>`, started detached by autoBatchStep; cmdAutoBatchRun): under the lock,
 * and only when merge.autoBatch is on, the ids are exactly the set the pulse started (auto-batch.json) on the current
 * base head and each is still ready to merge (lib/batchMerge.js autoRunRefusal). Then the plan (merge --batch --plan),
 * the batch on a BATCH verdict and the cost-solo merges in delivery order (autoSteps), each the CLI's own command with
 * all its checks. What the plan leaves (another SOLO reason, NEXT BATCH) is said and left to the orchestrator. A run
 * that lost its lock stops before the next step. One auto-batch time log row. Returns { ran, steps, left, refused? }.
 */
export function runAutoBatch(ids, { say = (l) => console.log(l) } = {}) {
  const base = baseHead();
  const lock = BM.takeAutoLock(FOLDER, { key: BM.autoKey(ids, base) });
  if (!lock.ok) {
    say(`AUTO BATCH: another run holds the lock${lock.held?.pid ? ` (pid ${lock.held.pid})` : ''}${lock.error ? ` (${lock.error})` : ''}; nothing was done.`);
    return { ran: false, steps: [], left: [], refused: 'the lock is held' };
  }
  try {
    // A merge holds the merge lock: every step would be refused. The memory for this set is given back (an empty one;
    // writeAutoMemory keeps the batches tried before), so the next pulse retries.
    const waits = mergeLockWait(ids);
    if (waits) {
      const given = BM.writeAutoMemory(FOLDER, {}, { takesBack: BM.autoKey(ids, base) });
      say(`${waits} Nothing was done; ${BM.againText(given, 'the next pulse tries again')}.`);
      return { ran: false, steps: [], left: [], refused: 'the merge lock is held' };
    }
    const queue = read();
    // MERGE-HOLD-1: the hold came on after the pulse started this run: nothing merges, and the memory is given back so
    // the pulse after the hold starts the batch again.
    const hold = L.mergeHoldLine(queue, CLI);
    if (hold) {
      const given = BM.writeAutoMemory(FOLDER, {}, { takesBack: BM.autoKey(ids, base) });
      say(`${hold} Nothing was done; ${BM.againText(given, 'the pulse after the hold tries again')}.`);
      return { ran: false, steps: [], left: [], refused: 'merges are held' };
    }
    // MERGE-HOLD-TASK-1: the same for a hold on one of them; the next pulse starts the others without it.
    // MERGE-BUSY-TREE-1: and for a run that started in a task's worktree since the pulse.
    // And for one that became PARTIAL or asked the owner something since.
    const one = heldTask(queue, ids) ?? busyTask(queue, ids) ?? ownerTask(queue, ids);
    if (one) {
      const given = BM.writeAutoMemory(FOLDER, {}, { takesBack: BM.autoKey(ids, base) });
      say(`AUTO BATCH: ${one.id} ${one.reason}. Nothing was done; ${BM.againText(given, 'the next pulse tries the others')}.`);
      return { ran: false, steps: [], left: [], refused: `${one.id} is held` };
    }
    const memory = BM.readAutoMemory(FOLDER);
    const refused = BM.autoRunRefusal({
      ids,
      threshold: autoThreshold(),
      known: (queue.tasks ?? []).map((o) => o.id),
      ...BM.autoRunFacts(readyFacts(queue, findDeliveries(queue)), AU.modeOf(CONFIG)),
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
export function autoRunSteps(ids, { say, key = null, memory = null }) {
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
  let skipped = false;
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
  // BATCH-RETRY-GIVEBACK-1: nothing was merged, so the next pulse tries again, at most PLAN_RETRIES times for these tasks
  // on this base head: a plan that fails every time must not start on every pulse.
  if (!parsed) {
    const n = BM.planFails(BM.readAutoMemory(FOLDER), key) + 1;
    const next = n > BM.PLAN_RETRIES
      ? `after ${BM.PLAN_RETRIES} retries this start counts as made, so the pulse starts these tasks again only when the set or the base changes`
      : BM.againText(!key || BM.writeAutoMemory(FOLDER, {}, { takesBack: key, planFailed: true }), 'the next pulse tries again');
    const why = plan.code === 0 ? 'the plan gave no JSON line' : `the plan failed (exit ${plan.code})`;
    say(`AUTO BATCH: ${why}; nothing was merged. Failed plan ${n} for these tasks on this base head; ${next}.`);
  } else {
    const s = BM.autoSteps(parsed, ids);
    left = s.left;
    for (const step of s.steps) {
      // The lock is still ours (a stale takeover elsewhere would show here): else stop before the next merge. A lock
      // file that could not be written but is ours and not stale keeps the run going (BATCH-LOCK-REFRESH-1).
      const lock = BM.renewAutoLock(FOLDER);
      const next = `${CLI} ${step.args.join(' ')}`;
      const code = lock.code ?? 'no error code';
      if (lock.state === 'kept') say(`AUTO BATCH: the lock could not be refreshed (${code}), but it is still this run's; going on with ${next}.`);
      else if (lock.state !== 'renewed') {
        lost = true;
        const why = {
          stale: `the lock is so old that another run may take it, and it could not be refreshed (${code})`,
          unreadable: `the lock cannot be read (${code})`,
        }[lock.state] ?? "the lock is no longer this run's";
        say(`AUTO BATCH: ${why}; stopped before ${next}.`);
        break;
      }
      // The steps take the merge lock themselves and give it back, so a holder seen here is another merge: stop
      // instead of a merge that would exit 1 (FR-105).
      const waits = mergeLockWait(ids);
      if (waits) {
        // BATCH-RETRY-GIVEBACK-1: before the first merge the start is given back, as runAutoBatch does; after one it counts.
        const again = steps.length
          ? ''
          : ` Nothing was merged; ${BM.againText(!key || BM.writeAutoMemory(FOLDER, {}, { takesBack: key }), 'the next pulse tries again')}.`;
        say(`${waits} Stopped before ${CLI} ${step.args.join(' ')}.${again}`);
        break;
      }
      // MERGE-HOLD-TASK-1: a hold on one task set while the run goes: its step is left out, the others go on.
      // MERGE-BUSY-TREE-1: the same for a run in its worktree, asked right before the merge that would remove it.
      const now = read();
      // `merge` itself takes a PARTIAL delivery in on agreed work (merge.autoAgreed), so it is asked here too.
      const one = heldTask(now, step.args) ?? busyTask(now, step.args) ?? ownerTask(now, step.args);
      if (one) {
        left.push(one);
        skipped = true;
        continue;
      }
      const r = run(step.args, AUTO_STEP_MS);
      say(`AUTO BATCH ${CLI} ${step.args.join(' ')}: exit ${r.code}`);
      if (r.out) say(r.out);
      steps.push({ command: step.args.join(' '), code: r.code });
      // HF-FLOW-A: a merge hold set while the run goes (exit 15): stop before the next merge and give the memory back,
      // as runAutoBatch does for a hold seen at the start, so the pulse after the hold starts the batch again. Not after
      // an earlier merge of this run (BATCH-RETRY-GIVEBACK-1): a red one would start again on the same base head.
      if (r.code === L.EXIT_DRAIN) {
        held = true;
        if (steps.length > 1) {
          say('AUTO BATCH: merges are held now; stopped. A merge of this run has run, so the start counts: the pulse starts these tasks again only when the set or the base changes.');
          break;
        }
        const given = !key || BM.writeAutoMemory(FOLDER, {}, { takesBack: key });
        say(`AUTO BATCH: merges are held now; stopped. ${given ? 'The pulse after the hold tries again' : `But ${BM.againText(false)}`}.`);
        break;
      }
    }
    for (const l of left) say(`AUTO BATCH left ${l.id}: ${l.reason}`);
    if (skipped && !steps.length && !lost)
      say(`AUTO BATCH: nothing was merged; ${BM.againText(!key || BM.writeAutoMemory(FOLDER, {}, { takesBack: key }), 'the next pulse tries the others')}.`);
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
export function spawnAutoBatch(ids, { onError = null } = {}) {
  const folder = require('./lib/waitMode.js').runsFolder(FOLDER);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `auto-batch-${Date.now()}.log`);
  const fd = fs.openSync(file, 'a');
  try {
    const child = spawn(process.execPath, [path.join(HERE, 'ravenseat.mjs'), 'merge', '--auto-batch-run', ids.join(',')], HW.hiddenStart({
      cwd: MAIN_TREE, detached: true, stdio: ['ignore', fd, fd], env: autoEnv(), windowsHide: true,
    }));
    // A start that fails after spawn returned (U2, audit P0-5.4): the caller takes its memory back.
    child.on('error', () => onError?.());
    child.unref();
  } finally {
    fs.closeSync(fd);
  }
  return file;
}

/**
 * AUTO-MERGE-REVIEW-1: the ready tasks' facts with the reviewer reports of each task that has chosen reviewers
 * (`reports`), for the automatic merges' check (lib/autonomy.js mergeDoubt). Null when they could not be read: no
 * automatic merge of that task (fail closed). A task whose recorded review is not of its tip needs no transcript read.
 * `launched`: why a task a launcher started waits for a merge by hand, or null (PLUGIN-DECIDE-2, lib/trackLauncher.js
 * launcherHold); set here because all three automatic paths take their facts through this function.
 * A hold on the task (`hold`, readyFacts) goes in the same field: it too waits for a person. So does a run in its worktree
 * (`busy`), which waits for the run. `reader` and `config` are for a test double. `machine` (MACH-MERGE-1) is there only
 * for a task built on another machine without the owner's yes in `queue` (lib/machineHold.js): a merge by hand stops too.
 * `asked`: the owner questions of the task with no answer, as a reason, or null.
 */
export function withReports(facts, reader = reviewReportsFor, config = CONFIG, queue = null) {
  const { launcherHold } = require('./lib/trackLauncher.js');
  const { mergeStop } = require('./lib/machineHold.js');
  const { unansweredQuestions } = require('./lib/supervisor.js');
  return facts.map((fact) => {
    const machine = mergeStop(fact.task, queue, { cli: CLI });
    const open = unansweredQuestions(fact.task, queue);
    const asked = open.length ? `it waits for the owner's answer to ${open.join(', ')}` : null;
    const c = { ...fact, ...(machine ? { machine } : {}), asked, launched: fact.hold ?? fact.busy ?? machine ?? launcherHold(config, fact.task, queue) };
    if (!c.task.review_reviewers?.length || c.task.review_sha !== c.tip) return { ...c, reports: null };
    try {
      return { ...c, reports: reader(c.task) };
    } catch {
      return { ...c, reports: null }; // error-ignored: null is "could not be read", which the check refuses and names
    }
  });
}

/**
 * MERGE-BUSY-TREE-1: why each of these tasks waits with its automatic merge, by id: a live run still uses its worktree,
 * which the merge removes. The rule is the cleanup's own (lib/tidy.js busyRun), asked twice: for each live run file
 * (lib/waitMode.js liveRuns), which has the run's id, and for the rows of the gate queue, which know a run by its task and
 * by every worktree its whole command names (a run file's command is cut at 120 characters), but only by pid. A run
 * whose process is gone, or whose file cannot be read, is no live run. With a live run file and no answer from git every
 * task waits: the next pulse asks again. With no run file they do not: the cleanup keeps a folder a gate queue row uses.
 * MERGE-BUSY-REST-1: a cut name that fits two worktrees holds neither; the gate queue's row has the whole path. With the
 * gate queue off there is no such row, so the cut name holds both. `by` is who asks again, for the reason. `rows` (the
 * gate queue's live rows) and `gateQueue` (is it on) are for the tests.
 * @param {{ id: string, branch?: string|null }[]} tasks
 */
export function busyTrees(tasks, { folder = FOLDER, worktrees = () => gitRead(['worktree', 'list', '--porcelain']), tipOf = taskTip, rows = null, by = 'pulse', gateQueue = require('./lib/gateQueue.js').setupFrom(CONFIG).enabled } = {}) {
  const out = new Map();
  if (!tasks.length) return out;
  const W = require('./lib/waitMode.js');
  const { busyRun, parseWorktrees } = require('./lib/tidy.js');
  // pid -1: liveRuns has checked the process, and busyRun leaves out only a row with no pid or the caller's own.
  const runs = W.liveRuns(W.runsFolder(folder)).map(({ id, meta }) => ({
    id, rows: [meta?.keyCwd, meta?.cwd].map((cwd) => ({ pid: -1, cwd, command: (meta?.args ?? []).join(' ') })),
  }));
  const list = worktrees();
  const main = /^worktree (.*)$/m.exec(list ?? '')?.[1]; // the first one: a merge never removes it
  const others = gateQueue ? parseWorktrees(list ?? '').map((w) => w.path) : [];
  for (const o of tasks) {
    if (list == null) {
      if (runs.length) out.set(o.id, `git could not list the worktrees while run ${runs[0].id} is live; the next ${by} asks again`);
      continue;
    }
    const branch = o.branch ?? branchFor(o.id);
    const tree = require('./lib/doneCheck.js').trackWorktree(list, branch, tipOf(o))?.path;
    if (!tree || tree === main) continue;
    const run = runs.find((r) => busyRun(tree, { cfg: CONFIG, rows: r.rows, others }));
    const who = run ? `run ${run.id}` : busyRun(tree, { branch, cfg: CONFIG, rows, others })?.replace(/ still uses it;.*$/, '');
    if (who) out.set(o.id, `${who} still uses its worktree; merged by a ${by} after the run has ended`);
  }
  return out;
}

/** The first of `ids` that busyTrees holds back now, as { id, reason }, or null. */
export function busyTask(queue, ids, o = {}) {
  const [first] = busyTrees((queue.tasks ?? []).filter((x) => ids.includes(x.id)), o);
  return first ? { id: first[0], reason: first[1] } : null;
}

/**
 * The ready tasks' facts for the automatic merges, with the hold on each one (MERGE-HOLD-TASK-1, `hold`) and the live run
 * in its worktree (MERGE-BUSY-TREE-1, `busy`).
 */
const readyFacts = (queue, found, x) => {
  const ready = autoReadyFacts(queue, found, x);
  const busy = busyTrees(ready.map((c) => c.task));
  return withReports(ready.map((c) => ({ ...c, hold: taskMergeHold(queue, c.task), busy: busy.get(c.id) ?? null })), undefined, undefined, queue);
};

/** The first of `ids` that `pause --merges --task` holds back now, as { id, reason }, or null (MERGE-HOLD-TASK-1). */
function heldTask(queue, ids) {
  for (const o of queue.tasks ?? []) {
    const reason = ids.includes(o.id) ? taskMergeHold(queue, o) : null;
    if (reason) return { id: o.id, reason };
  }
  return null;
}

/**
 * The first of `ids` that no automatic merge may take now, as { id, reason }, or null: its last delivery was PARTIAL, or
 * an owner question of it has no answer (lib/supervisor.js unansweredQuestions). `merge` by hand is not asked. Pure.
 */
export function ownerTask(queue, ids) {
  const { unansweredQuestions } = require('./lib/supervisor.js');
  for (const o of queue.tasks ?? []) {
    if (!ids.includes(o.id)) continue;
    if (o.delivered_partial) return { id: o.id, reason: 'has a PARTIAL delivery' };
    const open = unansweredQuestions(o, queue);
    if (open.length) return { id: o.id, reason: `waits for the owner's answer to ${open.join(', ')}` };
  }
  return null;
}

/** The ids that only a launcher's hold keeps out of the automatic merges: a person may merge them now. Pure. */
export function launchedOnly(facts) {
  const held = new Set(facts.filter((c) => c.launched && !c.hold && !c.busy && !c.machine).map((c) => c.id));
  return BM.autoReviewed(facts.map((c) => ({ ...c, launched: null }))).facts.map((c) => c.id).filter((id) => held.has(id));
}

/** The NO NEW BATCH item: the single merges (ids), then the ones a launcher started (byHand). One of the two has an id. */
export function singlesText({ ids, byHand = [], why }) {
  const look = `A launcher started ${byHand.join(' ')}: merge by hand after a look, one at a time: ${CLI} merge ${byHand[0]} --wait.`;
  if (!ids.length) return `NO NEW BATCH: ${why}. ${look}`;
  const line = BM.singleMergesLine({ ready: ids, why, cli: CLI });
  return byHand.length ? `${line} ${look}` : line;
}

/**
 * The pulse's auto batch: with more than merge.autoBatch tasks ready to merge, no run holding the lock and no start for
 * this set on this base head yet, it starts one run (detached; RAVENSEAT_AUTO_BATCH=inline runs it in this process, only
 * under the test runner: lib/batchMerge.js autoInline). Returns { started, active, lines, quiet }: active (a run started or going) drops the MERGE BATCH item, which
 * would only point at the same merge; `quiet` lines are shown like GATE QUEUE (with items or --include-owner). Never throws.
 * BATCH-CLOG-1, also with merge.autoBatch 0, since `merge --batch` by hand clogs the same way: a running batch says how
 * long it has gone against its estimate, and is an ACTION item when it is late (lib/batchMerge.js batchProgress); on a
 * base head where a batch hit the time limit or was stopped, the item names the single merges and nothing is batched.
 */
export function autoBatchStep(queue, { found = [], now = Date.now(), entries = evidenceReader() } = {}) {
  const none = { started: false, active: false, lines: [], quiet: [] };
  try {
    // MERGE-HOLD-TASK-1: a held task in review is named once with its reason (the log keeps it), whatever the settings.
    if (queue.merge_hold != null && !fromTrackWorktree())
      for (const o of queue.tasks ?? []) {
        const reason = o.status === 'review' ? taskMergeHold(queue, o) : null;
        if (reason) note('merge', { task: o.id, head: null, kind: 'skip', reason });
      }
    // merge.deliver pull-request: nothing goes to GitHub from the pulse; ravenseat merge <id> delivers each task.
    const threshold = require('./lib/pullRequest.js').isOn(CONFIG) ? 0 : autoThreshold();
    const memory = BM.readAutoMemory(FOLDER);
    const batch = BM.readAutoLock(FOLDER, { now, name: BM.BATCH_RUN_LOCK });
    const progress = BM.batchProgress({ lock: batch, memory, now, cli: CLI });
    const late = progress?.action ? [progress.action] : [];
    const going = () => ({ ...none, active: true, quiet: [`BATCH running: ${progress?.text ?? 'it is being packed'} (pid ${batch.pid ?? '?'}).`], items: late });
    // The single merges, one item; while another merge runs they would only be refused, so its wait line stands instead.
    // byHand: the ones only a launcher's hold keeps back (launchedOnly), named since nothing else names them on this base head.
    const singles = (ids, why, quiet = [], byHand = []) => {
      const waits = mergeLockWait([...ids, ...byHand]);
      return waits ? { ...none, quiet: [waits, ...quiet] } : { ...none, quiet, items: [singlesText({ ids, byHand, why })] };
    };
    // MERGE-HOLD-1: while a push is tested no auto batch starts (the pulse shows the one MERGE HOLD line itself).
    const held = L.mergeHoldOf(queue, now);
    if (batch && (!threshold || held)) return going();
    if (held) return none;
    if (!threshold) {
      const why = BM.batchHold(memory, baseHead()).all;
      const all = why ? readyFacts(queue, found, { entries }) : [];
      const ids = BM.autoReviewed(all).facts.map((c) => c.id);
      const byHand = launchedOnly(all);
      return ids.length || byHand.length ? singles(ids, why, [], byHand) : none;
    }
    const all = readyFacts(queue, found, { entries });
    // AUTO-MERGE-REVIEW-1: a task whose chosen reviewers have not all reported, or a launcher started, is in neither the count nor a run. It is
    // named when that kept it out of something: a merge of one (autonomy on) or a count over the threshold.
    const { facts, left } = BM.autoReviewed(all);
    if ((AU.modeOf(CONFIG) !== 'off' || all.length > threshold) && !fromTrackWorktree())
      for (const x of left.filter((l) => !all.find((c) => c.id === l.id)?.hold)) note('merge', { task: x.id, head: x.tip, kind: 'skip', reason: x.reason });
    const lock = BM.readAutoLock(FOLDER, { now });
    const base = baseHead();
    const d = batchDecision({ queue, ready: facts.map((c) => c.id), lock, memory, base });
    const ready = d.ids;
    const slots = [...(d.line ? [d.line] : []), ...RH.heldLines(queue.tasks ?? [], { cli: CLI, what: 'auto-batch' })];
    if (batch && d.state !== 'running') return going(); // one started by hand: a merge now would move the base under it
    // Where batchPulseItem (cli/merge.mjs) is silent too: no new batch at all on this base head.
    const noBatch = lock ? null : BM.batchHold(memory, base).all;
    const byHand = noBatch ? launchedOnly(all) : [];
    if (d.state === 'single') {
      const one = autoOneStep({ facts, lock, memory, base, now, slots, batch: d.state });
      return one?.started ? one : singles(d.ids, d.why, slots, byHand);
    }
    if (byHand.length && !facts.length) return singles([], noBatch, slots, byHand);
    if (d.state === 'below') {
      // AUTO-MERGE-ONE-1: at or below merge.autoBatch, one clean task is merged by the same run under autonomy safe/full.
      const one = autoOneStep({ facts, lock, memory, base, now, slots });
      if (one) return one;
      return slots.length ? { ...none, quiet: slots } : none;
    }
    const list = ready.join(' ');
    if (d.state === 'running')
      return {
        ...none, active: true, items: late,
        quiet: [`AUTO BATCH running: ${d.why}; ${ready.length} task(s) ready to merge (${list}).${progress ? ` In it, ${progress.text}.` : ''}`, ...slots],
      };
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
export function startAutoRun(ids, { key, head, now, none, extra = {} }) {
  // PL-FINDING-211 (SPLIT-PULSE-2 security L1): the batch path reached this with no track check; asked here, so every
  // caller (the batch and autoOneStep) writes no memory and starts no run from a track worktree.
  if (fromTrackWorktree()) return { ...none, quiet: ['(auto batch: pulse-check runs in a track worktree; nothing is started from there)'] };
  // No memory is written either: the item stands until the merge is done. `active` drops the MERGE BATCH item for the same merge.
  // Several: the plan first, as the run itself does (autoRunSteps). It says one batch or one at a time, and names the merges.
  const why = notDetached();
  if (why) {
    const merge = extra.one ? `merge ${ids[0]} --without-fill` : `merge --batch --plan ${ids.join(' ')}`;
    return { ...none, active: true, items: [`${extra.one ? 'AUTO MERGE' : 'AUTO BATCH'} ${ids.join(' ')}: ready, but ${why}, so the pulse started nothing. Next: ${CLI} ${merge}`] };
  }
  const before = BM.readAutoMemory(FOLDER) ?? {};
  if (!BM.startMemory(FOLDER, { key, at: new Date(now).toISOString(), ids, ...extra }))
    return { ...none, lines: [`(auto batch: its memory could not be written and read back in ${FOLDER}, so nothing was started)`] };
  const forget = () => BM.writeAutoMemory(FOLDER, before, { takesBack: key });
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
    const again = BM.againText(forget(), 'the next pulse tries again');
    return { ...none, lines: [`(auto batch: the run could not be started (${String(e?.message ?? e).split('\n')[0]}); ${again})`] };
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
 * `batch`: the batch decision's state ('single' too: no new batch on this base head, so its tasks go one at a time).
 */
export function autoOneStep({ facts, lock, memory, base, now, slots, batch = 'below' }) {
  const mode = AU.modeOf(CONFIG);
  if (mode === 'off' || fromTrackWorktree()) return null;
  const maxTracks = require('./lib/batchSlots.js').maxTracksOf(CONFIG);
  const o = BM.autoOneDecision({ mode, batch, maxTracks, candidates: facts, lock, memory, base });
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
  } else if (r.items.length) r.merging = new Set([o.id]); // its item names the merge, so no READY TO MERGE item beside it
  return r;
}

// ---- The autonomy log and the end of an automatic receive (lib/autonomy.js, lib/autonomyLog.js) -----------------

const AU = require('./lib/autonomy.js');
const AL = require('./lib/autonomyLog.js');

/**
 * AUTONOMY-LOG-1 (lib/autonomyLog.js): every decision of this pulse's automatic steps (act, noop and skip alike), noted
 * by the executors (all in this file) and written once at the end by autonomyLogLines (a decline already in the log is not written
 * again). Noting never throws and never changes what a step does.
 */
export const DECISIONS = [];
export function note(step, d) {
  DECISIONS.push({ step, ...d });
}

/** Writes the noted decisions; the lines to print (AUTO SKIP per new skip, one line on a log error). Never throws. */
export function autonomyLogLines({ folder = FOLDER, now = Date.now(), session = null, mode = AU.modeOf(CONFIG), io } = {}) {
  const list = DECISIONS.splice(0);
  if (!list.length) return [];
  return AL.recordDecisions(folder, list, { now, session, mode, ...(io ? { io } : {}) }).lines;
}

/**
 * The end of an automatic receive whose branch has moved since: lib/autonomy.js receiveFinish compares only recorded
 * shas, so it is asked again with the live head as the recorded one, which gives its own doubt line (no reviewers, no
 * READY TO MERGE, the output stays unread). null when the head stands or cannot be read: the first answer holds.
 * @param {(branch: string) => string|null} tipOf the live branch head
 */
function movedHeadFinish(e, run, facts, tipOf) {
  let tip = '';
  try {
    tip = String(tipOf(facts.task.branch ?? branchFor(facts.task.id)) ?? '').trim().toLowerCase();
  } catch {
    return null; // error-ignored: the head cannot be read, so the recorded shas decide as before
  }
  if (!/^[0-9a-f]{40,64}$/.test(tip) || tip === String(e.head_sha ?? '').toLowerCase()) return null;
  const fin = AU.receiveFinish(e, run, { ...facts, task: { ...facts.task, result: { ...facts.task.result, head: tip } } });
  fin.line = fin.line.replace(/but the recorded delivery is of head (\S+), not (\S+) \(received again, or the branch moved\)/, 'but the head moved: the branch is now at $1, not $2');
  return fin;
}

/**
 * AUTONOMY-FINISH-1: the end of an automatic receive. Each auto-receive entry still 'started' in auto-transitions.json
 * whose run has ended gets its final state (lib/autonomy.js receiveFinish: completed, failed or lost), written under
 * the lock before anything is printed, so a run is ended once and never looped. A completed run's reviewer lines, or a
 * READY TO MERGE line, are pulse items; `show` holds the calls that mark that output read (<id>.shown.json), which the
 * caller runs only after the pulse is printed. Every other end (failed, lost, any doubt) is one item in place of the
 * RUN line that names `receive --wait` (the output stays unread). `runIds` is the runs whose RUN line an item here replaces. `deps` ({ state(run),
 * output(run), mark(run, sizes), mode, folder, ... }) is for a test double. With the switch off it reads and writes nothing.
 * SMALL11-REST-1: a task held back from merge (`pause --merges --task`) gets no READY TO MERGE item: its line, with the hold in
 * place of the merge command, is in `held`, which the caller only shows. Never throws.
 */
export function autoReceiveEndStep(queue, { heldIds = new Set(), now = Date.now(), deps = null } = {}) {
  const none = { items: [], held: [], lines: [], show: [], runIds: new Set() };
  const folder = deps?.folder ?? FOLDER;
  if ((deps?.mode ?? AU.modeOf(CONFIG)) === 'off') return none;
  // cicd-RV38: a track worktree writes no state. The real check stays written out, as in autoReentryStep; a test double may
  // answer in its place, but only for a data folder of its own.
  if (typeof deps?.fromTrack === 'function' && deps.folder) {
    if (deps.fromTrack()) return none;
  } else if (fromTrackWorktree()) return none;
  const W = require('./lib/waitMode.js');
  const d = {
    note,
    logEvent,
    state: (run) => W.runState(W.runsFolder(FOLDER), run, { now }),
    queue: () => read(),
    output: (run) => PR.runOutput(FOLDER, run),
    mark: (run, sizes) => PR.markShown(FOLDER, run, sizes),
    // Read now, not from the pulse round's snapshot (branchTip): the head may have moved since the round began.
    tip: (branch) => gitRead(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]),
    ...(deps ?? {}),
  };
  const open = (list) => (list ?? []).filter((e) => e?.kind === 'auto-receive' && e.status === 'started');
  try {
    // A cheap look first: no started entry, no lock taken (the usual pulse).
    if (!open(AU.readState(folder)).length) return none;
    if (!AU.takeLock(folder, { now })) return none; // another pulse holds it: the next pulse ends the run
    const ended = [];
    try {
      let state = AU.readState(folder);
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
        const facts = { text: out?.text ?? null, read: Boolean(out?.read), task, cli: CLI, now };
        let fin = AU.receiveFinish(e, run, facts);
        if (!fin) continue;
        if (fin.show || fin.lift.length) fin = movedHeadFinish(e, run, facts, d.tip) ?? fin;
        state = AU.withEntry(state, { ...e, ...fin.patch });
        const hold = fin.line.startsWith('READY TO MERGE ') ? taskMergeHold(live, task) : null;
        if (hold) fin.line = fin.line.replace(/^READY TO MERGE (.*? no reviewer to start\.).*$/s, (_, told) => `AUTO RECEIVE ${told} ${require('./lib/reviewIdle.js').holdSentence(hold)}`);
        ended.push({ e, fin, out, hold });
      }
      if (!ended.length) return none;
      AU.writeState(folder, state); // the final states first: a throw here prints nothing and marks nothing
    } finally {
      AU.releaseLock(folder);
    }
    const res = { ...none, runIds: new Set() };
    for (const { e, fin, out, hold } of ended) {
      // One item: the reviewer lines belong to their task's line. Output read already: nothing to say (WAKE-ONCE-1).
      if (!fin.display) (hold ? res.held : res.items).push([fin.line, ...fin.lift].join('\n'));
      if (e.run) res.runIds.add(e.run);
      if (fin.show && e.run && out) res.show.push(() => d.mark(e.run, { out: out.out, err: out.err }));
      d.note('receive', { task: e.task_id, head: e.head_sha, kind: fin.kind, run: e.run ?? null, outcome: fin.line });
      d.logEvent([{ schema_v: 1, time: new Date(now).toISOString(), event: 'auto-transition', action: fin.kind, kind: 'auto-receive', task: e.task_id, head: e.head_sha, run: e.run ?? null }]);
    }
    return res;
  } catch (e) {
    return { ...none, held: [], lines: [`(auto receive end: ${String(e?.message ?? e).split('\n')[0]}; the RUN lines stay)`] };
  }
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
export function hungBlockLines(queue, heldIds = new Set()) {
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
export function stallItems(live, seen, { startState, found, keep, goneList, waitingIds, entries, now = Date.now() }) {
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
    const noAgent = [...findWithoutAgent(seen).map((x) => x.id), ...goneList.filter((x) => !waitingIds.has(x.id)).map((x) => x.id)];
    const fp = SF.fingerprintOf({
      active,
      runs: runFacts(now).map((r) => r.id),
      slotsFree: startState.slotsFree,
      startable: startState.startIds ?? [],
      ownerCalls: require('./lib/queueDiff.js').openQuestionIds(live),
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
      ready: L.mergeHoldOf(live, now) ? [] : autoReady(seen, found, { entries }).filter((id) => !heldTask(live, [id]) && !ownerTask(live, [id])),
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

// ---- Auto-receive (GATE-AUTO-RECV, PL-AUTONOMY-1 step 2; lib/autonomy.js) --------------------------------------

/**
 * The executor of lib/autonomy.js decide for transition #1: with autonomy.transitions safe or full, a DONE or PARTIAL
 * delivery whose RESULT head= is its branch tip is received by the pulse itself, as a wait-mode run of the same `receive` the
 * RECEIVE line names (sweepDeps startRun: the orchestrator's own `receive <id>` attaches to it). The key is written to
 * <dataFolder>/auto-transitions.json before the start, so a key gets one attempt; a failed start keeps its RECEIVE line.
 * Returns { lines, hide }: `hide` is the ids whose RECEIVE item a started or still running auto receive replaces. With
 * the switch off it reads and writes nothing. Never throws.
 */
export function autoReceiveStep(queue, { found = [], scratch = '<scratchpad>', now = Date.now(), deps = null } = {}) {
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
        const tip = branchTip(branch); // WINHIDE-2: the pulse round's one for-each-ref (per branch outside a round)
        return { ...d, branch, tip };
      });
      const receiving = AU.receivingIds(PR.runFacts(FOLDER, now), SW.receiveClaimIds(FOLDER));
      // RECEIVE-RACE-1: the queue read again, after the claims. A receive saves its record before its claim goes, so a hand
      // receive that ended since the pulse's own read is seen here, and the same report is not received a second time.
      const live = read();
      const actions = AU.decide(live, { mode, deliveries, memory, receiving });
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
        if (act.reason === AU.RECEIVE_DONE) hide.add(act.taskId); // nothing left to receive, by hand either
        if (act.kind !== 'receive') continue; // skip: never automatic, the RECEIVE line stays as today
        const why = notDetached();
        if (why) {
          // The key is not written: nothing was tried, and the RECEIVE line names the one command until it is received.
          note('receive', { task: act.taskId, head: act.headSha, kind: 'skip', reason: `${why}; run the command on its RECEIVE line` });
          continue;
        }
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
          () => AU.readState(FOLDER), // BATCH-S26 r3 (gap M1): the second write keeps an entry another step wrote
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
export function autoDeferStep(queue, { now = Date.now(), deps = null } = {}) {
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
    tip: taskTip, // WINHIDE-2: the pulse round's one for-each-ref (per branch outside a round)
    reports: (o) => reviewReportsFor(o),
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
          () => AU.readState(FOLDER), // BATCH-S26 r3 (gap M1): the second write keeps an entry another step wrote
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
export function autoFixStep(queue, { entries = () => [], now = Date.now(), deps = null } = {}) {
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
    tip: taskTip, // WINHIDE-2: the pulse round's one for-each-ref (per branch outside a round)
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
export function autoHoldStep(queue, { heldIds = new Set(), scratch = '<scratchpad>', rows = null, now = Date.now(), deps = null } = {}) {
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
          () => AU.readState(FOLDER), // BATCH-S26 r3 (gap M1): the second write keeps an entry another step wrote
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
        read: () => AU.readState(folder), // BATCH-S26 r3 (gap M1): the second write reads the state again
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

// ---- Auto pack of the batch queue (BATCH-AUTO-PACK-1; cli/batch.mjs autoPack) ------------------------------------

/**
 * Packs the groups of the batch queue that are ready, or whose oldest task has waited over 24 hours, so START can name
 * the packed task in this same pulse. Off, or from a track worktree: nothing. A refused group is noted as a skip, which
 * the autonomy log prints once. Returns { lines, changed }. Never throws.
 */
export function autoPackStep(queue) {
  if (AU.modeOf(CONFIG) === 'off') return { lines: [], changed: false };
  if (fromTrackWorktree()) return { lines: [], changed: false };
  try {
    const r = autoPack(queue);
    for (const s of r.skips) note('pack', s);
    return { lines: r.lines, changed: r.changed };
  } catch (e) {
    // `changed`: a package before the error may be written, so the pulse reads the queue again.
    return { lines: [`(auto pack: ${String(e?.message ?? e).split('\n')[0]}; the batch queue waits for the next pulse)`], changed: true };
  }
}

// ---- This project's summary for your other projects (PROJECTS-GLANCE-1; lib/projectsGlance.js) ----------------------

/**
 * Writes this project's own small summary file in the machine folder, when it changed or is 10 minutes old. It never
 * touches another project's file, prints nothing and never throws. From a track worktree: nothing.
 */
export function projectsGlanceStep(queue) {
  if (fromTrackWorktree()) return 'off';
  try {
    const PG = require('./lib/projectsGlance.js');
    const dir = require('./lib/sleepGap.js').machineDir();
    return PG.writeOwn({ dir, folder: CONFIG.root, queue, config: CONFIG, port: PG.portNow(FOLDER) });
  } catch {
    return 'failed'; // error-ignored: the pulse goes on, and the next one writes it
  }
}
