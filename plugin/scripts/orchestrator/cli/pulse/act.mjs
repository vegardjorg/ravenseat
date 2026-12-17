// =============================================================
// cli/pulse/act.mjs: what the pulse changes (SPLIT-PULSE-1): the hold and the away loop, the auto-unblock park, the
// drain mark, the said runs and the process sweep, the stuck sweep and its piggyback, the auto batch and its run, the
// end of an automatic receive, the autonomy log, the HUNG blocks and the stall counter. Each reads what it needs from
// cli/pulse/collect.mjs and builds its words with cli/pulse/format.mjs.
// The five autonomy executors autoReceiveStep, autoDeferStep, autoFixStep, autoHoldStep and autoReentryStep stay in
// cli/pulseCheck.mjs for now: tests/guards/pulseTrackWorktreeGuard.test.mjs reads their source there.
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

import { a, branchFor, CLI, CONFIG, edit, FOLDER, gitRead, HERE, L, MAIN_TREE, read, require } from '../context.mjs';
import { logEvent } from '../events.mjs';
import { readStallState, writeStallState } from '../idleOk.mjs';
import { evidenceReader } from '../merge.mjs';
import { autoThreshold, batchDecision } from '../merge/batchSlotLine.mjs';
import { findDeliveries, findWithoutAgent, logTime } from '../tracks.mjs';
import { autoReady, autoReadyFacts, baseHead, busyIds, fromTrackWorktree, gateSnapshot, mergeLockWait, mergingIds, runFacts, runTips, scratchText, stuckFacts, unmergedFiles } from './collect.mjs';
import { EXIT_USAGE, sweepDrop } from './format.mjs';

const SW = require('./lib/stuckSweep.js');
const PR = require('./lib/pulseRuns.js');
const OW = require('./lib/ownerWait.js');
const BM = require('./lib/batchMerge.js');
const RH = require('./lib/logic/reviewHold.js');
const HW = require('./lib/hideWindows.cjs');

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

/** What the sweep acts with: wait-mode runs, a detached command, a short command, the queue lock and the time log. */
export function sweepDeps() {
  const W = require('./lib/waitMode.js');
  const entry = path.join(HERE, 'ravenseat.mjs');
  // The commands the sweep starts never run the piggyback sweep themselves (no nesting).
  // WINHIDE-1: with the preload in NODE_OPTIONS, so nothing below a detached start opens a console window.
  const env = HW.hiddenWindowsEnv({ ...process.env, QUEUE_STUCK_PIGGYBACK: 'off' });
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
        spawn(process.execPath, [entry, ...args], HW.hiddenStart({ cwd: MAIN_TREE, detached: true, stdio: ['ignore', log, log], env, windowsHide: true })).unref();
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
export function stuckSweep(queue, { scratch = null, found = null, silentAll = [], gate = gateSnapshot(), args = {}, deps = null, now = Date.now() } = {}) {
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
 * The pulse's auto batch: with more than merge.autoBatch tasks ready to merge, no run holding the lock and no start for
 * this set on this base head yet, it starts one run (detached; RAVENSEAT_AUTO_BATCH=inline runs it in this process, only
 * under the test runner: lib/batchMerge.js autoInline). Returns { started, active, lines, quiet }: active (a run started or going) drops the MERGE BATCH item, which
 * would only point at the same merge; `quiet` lines are shown like GATE QUEUE (with items or --include-owner). Never throws.
 */
export function autoBatchStep(queue, { found = [], now = Date.now(), entries = evidenceReader() } = {}) {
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
export function startAutoRun(ids, { key, head, now, none, extra = {} }) {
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
export function autoOneStep({ facts, lock, memory, base, now, slots }) {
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

// ---- The autonomy log and the end of an automatic receive (lib/autonomy.js, lib/autonomyLog.js) -----------------

const AU = require('./lib/autonomy.js');
const AL = require('./lib/autonomyLog.js');

/**
 * AUTONOMY-LOG-1 (lib/autonomyLog.js): every decision of this pulse's automatic steps (act, noop and skip alike), noted
 * by the executors (here and in cli/pulseCheck.mjs) and written once at the end by autonomyLogLines (a decline already in the log is not written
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
 * AUTONOMY-FINISH-1: the end of an automatic receive. Each auto-receive entry still 'started' in auto-transitions.json
 * whose run has ended gets its final state (lib/autonomy.js receiveFinish: completed, failed or lost), written under
 * the lock before anything is printed, so a run is ended once and never looped. A completed run's reviewer lines, or a
 * READY TO MERGE line, are pulse items; `show` holds the calls that mark that output read (<id>.shown.json), which the
 * caller runs only after the pulse is printed. Every other end (failed, lost, any doubt) is one item in place of the
 * RUN line that names `receive --wait` (the output stays unread). `runIds` is the runs whose RUN line an item here replaces. `deps` ({ state(run),
 * output(run), mark(run, sizes) }) is for a test double. With the switch off it reads and writes nothing. Never throws.
 */
export function autoReceiveEndStep(queue, { heldIds = new Set(), now = Date.now(), deps = null } = {}) {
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
