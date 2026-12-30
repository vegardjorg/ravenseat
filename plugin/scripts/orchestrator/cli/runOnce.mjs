// =============================================================
// cli/runOnce.mjs: `ravenseat run --once` stateless headless orchestrator tick (HL-0 & SEAM-5).
//
// Runs one bounded round: deliveries -> receive them -> optional --auto-merge -> fill (invoking tracks.launch). No
// pulse-check step (HF2-PULSE): its automatic steps assume a reader of its output, and a tick has none.
// Holds a single-tick lock (.lockRunOnce, the queue lock's token protocol; released on exit, SIGINT and SIGTERM), bounds
// every step with a limit derived from the gate budget and ends the step's whole tree at it (lib/supervisor.js
// runStepBounded, lib/treeRun.js), and never passes --force, --allow-partial or --by owner. merge.autoAgreed
// (lib/autoAgreed.js) does not change that: a PARTIAL delivery is skipped here (lib/supervisor.js findReadyToMerge) and
// waits for an attended merge (partial-auto) or a finished delivery.
// STALL-1: refused (exit 18, "another orchestrator is active") while the orchestrator marker shows a bound session that
// pulsed within --live-min minutes (default 30; lib/stallWatch.js liveOrchestrator), so a scheduled tick never works the
// queue beside a live orchestrator. A drained queue (pause --drain) gets no fill step: a stopped queue stays stopped.
// The steps run with QUEUE_TICK=run-once, so cli/context.mjs pulseCursor can leave the marker alone for them: a tick
// is not the orchestrator's pulse (that line in pulseCursor is STALL-1's wiring item).
// Exit codes: 0 work left, 3 idle, 14 waiting on owner, 18 another orchestrator is active, 1 error.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

import { a, branchFor, CLI, CONFIG, die, FOLDER, git, HERE, L, MAIN_TREE, read, readCursor, require, val } from './context.mjs';
import { logEvent } from './events.mjs';
import { taskMergeHold } from './projects.mjs';
import { busyTask } from './pulse/act.mjs';

const { cutText, holdOf, openBlockOf, openQuestion, utcText } = require('./lib/logic/base.js');
const { mergeWaits, mergeWaitText } = require('./lib/logic/conflicts.js');
const SUP = require('./lib/supervisor.js');
const RH = require('./lib/logic/reviewHold.js');
const SW = require('./lib/stallWatch.js');
const QUEUE_MJS = path.join(HERE, 'queue.mjs');

// RACE-2: the limits follow the gate budget (a receive runs the quick gates for up to baseGate.timeoutSec and may wait for
// a gate slot), never a fixed 300 s below it; and a step over its limit is ended with its whole tree (runStepBounded).
let TIMEOUTS = null;

function runStep(args, timeoutMs) {
  return SUP.runStepBounded({
    script: QUEUE_MJS,
    args,
    cwd: MAIN_TREE,
    timeoutMs,
    env: { ...process.env, QUEUE_WAIT: 'off', QUEUE_TICK: 'run-once' },
  });
}

const LET_MERGE = `To let a tick merge launched tracks anyway: ${CLI} settings set tracks.autoMerge on --i-understand --by owner.`;

/**
 * The STOP text when `run --once --auto-merge` is refused, or null when the tick may merge (AM-1). Refused while
 * tracks.launch starts tracks, or a plugin is picked for it (PLUGIN-DECIDE-2: also one that is paused, off or gone, since
 * the tracks it started before are still there), and tracks.autoMerge is not exactly true (off is the default).
 */
export function autoMergeRefusal(config, autoMerge) {
  if (!autoMerge || config?.tracks?.autoMerge === true) return null;
  const by = require('./lib/pluginDecide.js').pickOf(config, 'launch');
  if (by === null && !require('./lib/trackLauncher.js').isEnabled(config, 'track')) return null;
  const why = by === null ? 'tracks.launch is on' : `the plugin ${require('./lib/pluginManifest.js').clean(by)} is picked to start tracks (pluginDecides.launch)`;
  return (
    `STOP: ${CLI} run --once --auto-merge is refused while ${why}: launched tracks run without the agent ` +
    `guards. Run ${CLI} run --once without --auto-merge, and ${CLI} merge <id> by hand after a look. ${LET_MERGE}`
  );
}

/**
 * The tasks a tick must not merge by itself, of the ones that are ready: a launcher started one of their rounds
 * (lib/trackLauncher.js launcherHold, the rule the pulse's automatic merges use too). The refusal above reads only the
 * config, so it says nothing once the launcher is unpicked.
 * @param {{ id: string }[]} tasks @param {string[]} ids @param {object|null} [queue] the queue with the owner's answers
 * @returns {string[]}
 */
export function launchedHeld(config, tasks, ids, queue = null) {
  const { launcherHold } = require('./lib/trackLauncher.js');
  return (tasks ?? []).filter((o) => ids.includes(o.id) && launcherHold(config, o, queue)).map((o) => o.id);
}

/**
 * The command that ends an open blocker: the answer for an owner block (its first open question; free text the track
 * wrote has no question id, so the answer goes with a new round), a fix round for a possible secret, else unblock. An
 * owner-question block without an open question (set by hand) is unblocked too: resume closes only a track's own.
 */
function blockStep(queue, o, block, open) {
  if (block.code === 'secret-found') return `${CLI} resume ${o.id} --reason fix`;
  if (!['track-question', 'owner-question'].includes(block.code)) return `${CLI} unblock ${o.id}`;
  const asked = [...(Array.isArray(block.registered) ? block.registered : []), ...open].find((id) => !(queue.resolved ?? []).includes(id));
  if (asked) return `${CLI} resolve ${asked} --answer "..."`;
  return block.code === 'track-question' ? `${CLI} resume ${o.id} --reason context --answer "..."` : `${CLI} unblock ${o.id}`;
}

/**
 * Why a tick leaves one task alone, or null: the owner's hold (pulse-check --hold), a park, also one the queue made itself
 * (FAULT-HOLD-1), `pause --merges --task` (MERGE-HOLD-TASK-1, cli/projects.mjs taskMergeHold), a partial delivery, an open
 * blocker, work from another machine without the owner's yes (MACH-MERGE-1), an open owner question or an answer that
 * is no clear yes (HOLD-ANSWER-1). The first that applies. Every task lib/supervisor.js findReadyToMerge leaves out
 * has a reason here (tested), so none is skipped without a line.
 */
function holdReason(queue, o) {
  const h = holdOf(o);
  if (h) return `held by the owner${h.from ? ` since ${utcText(h.from)}` : ''}: ${h.reason}; skipped by auto-merge until ${CLI} pulse-check --unhold ${o.id}`;
  if (RH.heldInReview(o)) return `${RH.holdText(o)}; skipped by auto-merge until ${CLI} continue ${o.id}`;
  const asked = taskMergeHold(queue, o);
  if (asked) return asked;
  if (o.delivered_partial) return `delivered PARTIAL; skipped by auto-merge until ${CLI} resume ${o.id} has brought the rest`;
  const block = openBlockOf(o);
  const waits = mergeWaits(o, queue);
  const open = [...new Set([...openQuestion(o, queue.resolved), ...waits.filter((w) => w.why === 'open').map((w) => w.id)])];
  if (block) return `open blocker ${block.code}${block.note ? ` (${cutText(block.note, 120)})` : ''}; skipped by auto-merge until ${blockStep(queue, o, block, open)}`;
  const machine = require('./lib/machineHold.js').mergeStop(o, queue, { cli: CLI });
  if (machine) return `${machine}; skipped by auto-merge`;
  if (open.length) return `waits for the owner's answer to ${open.join(', ')}; skipped by auto-merge until ${CLI} resolve ${open[0]} --answer "..."`;
  if (waits.length) return `${waits.map((w) => mergeWaitText(w, o, queue, { cli: CLI })).join('; ')}; skipped by auto-merge`;
  return null;
}

/** The held ones of `ids`, each { id, reason }: one per task (holdReason). */
export function taskHolds(queue, ids) {
  return (queue.tasks ?? []).filter((o) => ids.includes(o.id)).map((o) => ({ id: o.id, reason: holdReason(queue, o) })).filter((x) => x.reason);
}

/**
 * With merge.deliver pull-request (lib/pullRequest.js): the HELD lines of the tasks in `ids` whose newest commit is in
 * their pull request already. Without this each tick would run them again, and count an error once the team has merged it.
 * @param {object} config @param {object[]} tasks @param {string[]} ids @param {(o: object) => string|null} tipOf
 * @returns {{ id: string, reason: string }[]}
 */
export function sentHolds(config, tasks, ids, tipOf) {
  const PRF = require('./lib/pullRequest.js');
  if (!PRF.isOn(config)) return [];
  return (tasks ?? [])
    .filter((o) => ids.includes(o.id) && PRF.isSent(o, tipOf(o)))
    .map((o) => ({ id: o.id, reason: `its newest commit is already in its pull request ${o.pr.url}, for your team to review and merge on GitHub; skipped by auto-merge until ${CLI} resume ${o.id} --reason fix has brought a new one` }));
}

/**
 * Merges the ready tasks one by one. The queue is read again before each (taskHolds), since the merges before it took
 * minutes and a hold may have come on. MERGE-BUSY-REST-1: `busy` is asked then too: a live run in the task's worktree holds
 * the merge (cli/pulse/act.mjs busyTask, the check of the pulse's automatic merges), and a later tick merges it.
 * @param {string[]} ids
 * @param {{ readQueue: () => object, merge: (id: string) => { code: number|null }, busy?: (queue: object, id: string) => { reason: string }|null }} io
 * @returns {{ merged: { id: string, ok: true }[], held: string[], errors: string[] }}
 */
export function mergeEach(ids, { readQueue, merge, busy = () => null }) {
  const out = { merged: [], held: [], errors: [] };
  for (const id of ids) {
    const queue = readQueue();
    const late = taskHolds(queue, [id])[0] ?? busy(queue, id);
    if (late) {
      out.held.push(`HELD ${id}: ${late.reason}`);
      continue;
    }
    const r = merge(id);
    if (r.code === 0) out.merged.push({ id, ok: true });
    else if (r.code !== 2) out.errors.push(`merge ${id} exited ${r.code}`);
  }
  return out;
}

export function cmdRunOnce() {
  if (!a.includes('--once')) {
    die(`Use: ${CLI} run --once [--auto-merge] [--dry-run] [--no-launch] [--live-min <min>] [--scratchpad <dir>] [--json]`, 1);
  }
  const asJson = a.includes('--json');
  // STALL-1: another orchestrator that pulsed within --live-min minutes works the queue; this tick stays out of its way.
  const liveMin = a.includes('--live-min') ? SW.parseMinutes(val('--live-min')) : SW.DEFAULT_LIVE_MIN;
  if (liveMin == null) die('run --once: --live-min takes minutes above 0, at most a week.', 1);
  const live = SW.liveOrchestrator(readCursor(), { now: Date.now(), liveMin });
  if (live) {
    const stop = SW.refusalText(live, { cli: CLI, liveMin });
    if (asJson) console.log(JSON.stringify({ schema: 'ravenseat.runOnce.v1', ok: false, error: stop, exit_code: SW.EXIT_OTHER_ORCHESTRATOR }));
    else console.error(stop);
    process.exitCode = SW.EXIT_OTHER_ORCHESTRATOR;
    return;
  }
  const autoMerge = a.includes('--auto-merge');
  // Tracks started through tracks.launch run outside Claude Code's agent guards (agentGuard.js knows an agent by its
  // agent_type), so nothing stops such a track from editing the main tree's control files. By default an unattended tick
  // never merges while tracks.launch is on, nor a task a launcher started (launchedHeld below): merge by hand after a look. AM-1 (owner decision 08.12): tracks.autoMerge is
  // the user's plain on/off for that refusal, a weakened guard set with --i-understand --by owner; on, launched tracks
  // are auto-merged exactly like in-chat tracks, with no class limit and no extra condition.
  const refusal = autoMergeRefusal(CONFIG, autoMerge);
  if (refusal) die(refusal, 1);
  const dryRun = a.includes('--dry-run');
  const noLaunch = a.includes('--no-launch');
  // RUNONCE-FOLDER-1: the steps get a scratchpad only when this command was given one: a named one wins over the folder saved
  // on each task, so a default passed on here moved every task the tick received or started (tests/guards/gate-42.test.mjs).
  const scratch = val('--scratchpad') ?? process.env.QUEUE_SCRATCHPAD ?? null;
  if (scratch != null) fs.mkdirSync(scratch, { recursive: true });
  const named = scratch != null ? ['--scratchpad', scratch] : [];

  const lock = SUP.acquireTickLock(FOLDER);
  if (!lock.ok) {
    if (asJson) console.log(JSON.stringify({ schema: 'ravenseat.runOnce.v1', ok: false, error: lock.reason, exit_code: SUP.EXIT_ERROR }));
    else console.error(`STOP: ${lock.reason}`);
    process.exitCode = SUP.EXIT_ERROR;
    return;
  }
  // The lock goes with the tick, also when it is ended from outside (RACE-2). A step's tree is ended by its own
  // supervisor (lib/treeRun.js: Ctrl-C reaches it; a dead tick is seen by its guard). release() acts once, own token only.
  process.once('exit', () => lock.release());
  for (const [sig, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ]) {
    process.once(sig, () => {
      lock.release();
      process.exit(code);
    });
  }
  TIMEOUTS = SUP.stepTimeoutsMs(CONFIG);

  const summary = {
    schema: 'ravenseat.runOnce.v1',
    received: [],
    merged: [],
    filled: 0,
    errors: [],
    controlChanged: [],
    waiting_on_owner: [],
    exit_code: SUP.EXIT_WORK_LEFT,
  };

  try {
    // 1. No pulse-check step (HF2-PULSE, B2d): its output was never read, yet it acted as if an orchestrator read it. Its
    // auto receive held the claim the foreground receive below then hit (ALREADY RECEIVING), its RUN and auto-receive
    // lines were marked said and lost, and its auto fix and auto batch ran past --auto-merge and tracks.autoMerge. The
    // deliveries step finds what to receive; receive and fill run the stuck piggyback sweep themselves.

    // 2. Receive finished deliveries (running tasks whose branch has commits & a report)
    const deliv = runStep(['deliveries', '--json'], TIMEOUTS.pulse);
    let readyReceive = [];
    if (deliv.code === 0) {
      try {
        // `deliveries --json` prints a list of deliveries; only tasks still running are received (review ones were).
        const parsed = JSON.parse(deliv.out);
        readyReceive = (Array.isArray(parsed) ? parsed : [])
          .filter((x) => x && x.taskStatus === 'running')
          .map((x) => x.id)
          .filter(Boolean);
      } catch {
        readyReceive = [];
      }
    }
    for (const id of readyReceive) {
      if (dryRun) {
        summary.received.push({ id, dryRun: true });
        continue;
      }
      const r = runStep(['receive', id, ...named], TIMEOUTS.receive);
      // A control file changed outside git while the track ran (lib/controlFiles.js): an unattended tick merges and
      // starts nothing more; the owner looks first.
      if (/CONTROL FILES CHANGED/.test(`${r.out} ${r.err}`)) summary.controlChanged.push(id);
      if (r.code === 0) summary.received.push({ id, ok: true });
      else summary.errors.push(`receive ${id} exited ${r.code}`);
    }

    // 3. Optional --auto-merge (strict night-run rules: never --force, --allow-partial or --by owner; a PARTIAL delivery
    // is skipped even with merge.autoAgreed on, so an unattended tick never merges unfinished work)
    const stopForOwner = summary.controlChanged.length > 0;
    // MERGE-HOLD-1: while a push is tested (pause --merges) the tick merges nothing; receive and fill go on.
    summary.mergeHold = autoMerge ? L.mergeHoldLine(read(), CLI) : null;
    if (autoMerge && !stopForOwner && !summary.mergeHold) {
      const now = read();
      const candidates = SUP.findReadyToMerge(now);
      const launched = launchedHeld(CONFIG, now.tasks, candidates, now);
      // Every review task, not only the candidates: a held one is no candidate, and it gets its one line all the same.
      const one = taskHolds(now, (now.tasks ?? []).filter((o) => o.status === 'review').map((o) => o.id));
      const tipOf = (o) => git(['rev-parse', '-q', '--verify', `refs/heads/${o.branch ?? branchFor(o.id)}`]);
      one.push(...sentHolds(CONFIG, now.tasks, candidates.filter((x) => !one.some((h) => h.id === x)), tipOf));
      summary.held = [
        ...one.map((x) => `HELD ${x.id}: ${x.reason}`),
        ...launched.filter((id) => !one.some((h) => h.id === id)).map((id) => `HELD ${id}: a launcher started it, so it ran without the agent guards; skipped by auto-merge. Run ${CLI} merge ${id} after a look. ${LET_MERGE}`),
      ];
      const go = candidates.filter((x) => !launched.includes(x) && !one.some((h) => h.id === x));
      const r = mergeEach(go, {
        readQueue: read,
        merge: (id) => (dryRun ? { code: 0 } : runStep(['merge', id, '--without-fill'], TIMEOUTS.merge)),
        busy: (queue, id) => busyTask(queue, [id], { by: 'later tick' }),
      });
      summary.merged.push(...(dryRun ? r.merged.map(({ id }) => ({ id, dryRun: true })) : r.merged));
      summary.held.push(...r.held);
      summary.errors.push(...r.errors);
    }

    // 4. Fill (invokes tracks.launch when configured unless --no-launch). A drained queue (pause --drain, IN-18) gets
    // no fill step at all (STALL-1): fill would refuse with exit 15 anyway, and a stopped queue stays stopped.
    summary.drained = Boolean(L.drainOf(read()));
    if (!dryRun && !stopForOwner && !summary.drained) {
      const fillArgs = ['fill', ...named, ...(noLaunch ? ['--no-launch'] : [])];
      const f = runStep(fillArgs, TIMEOUTS.fill);
      const m = /FILLED (\d+) track/.exec(f.out);
      if (m) summary.filled = Number(m[1]);
      if (f.timedOut) summary.errors.push('fill timed out');
    }

    const finalQueue = read();
    summary.waiting_on_owner = SUP.findOwnerWaiting(finalQueue);
    const advanced = summary.received.length + summary.merged.length + summary.filled;
    summary.exit_code = stopForOwner
      ? SUP.EXIT_WAITING_OWNER
      : SUP.decideTickExit({ queue: finalQueue, advanced, errors: summary.errors.length });
    logEvent(
      SUP.runTickRow({
        received: summary.received.length,
        merged: summary.merged.length,
        filled: summary.filled,
        waitingOnOwner: summary.waiting_on_owner.length,
        exitCode: summary.exit_code,
      }),
    );

    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(
        `RUN --once: received ${summary.received.length}, merged ${summary.merged.length}, filled ${summary.filled}, ` +
          `waiting_on_owner ${summary.waiting_on_owner.length}, exit ${summary.exit_code}.`,
      );
      for (const e of summary.errors) console.error(`  error: ${e}`);
      for (const l of summary.held ?? []) console.log(`  ${l}`);
      if (summary.mergeHold) console.log(`  ${summary.mergeHold} No merge this tick.`);
      if (summary.drained) console.log(`  ${L.drainLine(read(), CLI) ?? 'The queue is drained.'} No fill this tick.`);
      if (stopForOwner)
        console.log(`  CONTROL FILES CHANGED in ${summary.controlChanged.join(', ')}: no merge and no fill this tick; look first.`);
    }
    // exitCode, not process.exit: the finally below must run, or the tick lock stays behind.
    process.exitCode = summary.exit_code;
  } finally {
    lock.release();
  }
}
