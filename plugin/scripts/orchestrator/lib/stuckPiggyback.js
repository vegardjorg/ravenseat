// =============================================================
// lib/stuckPiggyback.js: the runs of the stuck sweep (lib/stuckSweep.js): the pulse's full one and the throttled DETECT
// run on the back of other commands (JAM-9 part 1b).
//
// Why (owner 07.12): the sweep must never depend on one runner that can hang. `orchestrator pulse` and `pulse-check` run
// the full sweep (full); every ravenseat command that touches the queue (show, fill, receive, merge, add, edit, wait)
// and the main-session hooks run this throttled check as well (run):
//   - at most once per stuck.everyMin (default 5) minutes, through piggyback_at in <dataFolder>/stuck-sweep.json;
//   - cheap safe actions run here (start a receive run, the CI watch again, a queue edit); heavy ones (a gate rerun, a
//     resume) are left for the pulse, UNLESS the pulse's heartbeat is stale: then this run takes them too;
//   - never blocking and never failing the command: everything is in a try, an error is one line.
// QUEUE_STUCK_PIGGYBACK=off turns it off (the tests of other commands, a person who wants silence).
//
// PULSE-SELF-1 (owner 26.12): no command says that the pulse has stopped. That line asked for a recurring check that
// nobody had started. Only the board says it (boardLine), and only for a rescue or away loop that was started.
//
// Friction: one small file read per command, and a write and the cheap detectors at most every 5 minutes; at most one
// line of output, only when something is stuck, and one more after the machine slept (SLEEP-GAP-1, lib/sleepGap.js).
//
// Used by: cli/pulse/act.mjs (stuckSweep and pulseSweep: full; stuckPiggyback: run, with the cheap facts),
// cli/pulseCheck.mjs and cli/wait.mjs (noteSleep), queue-board/data/state.mjs (boardLine). Tested in:
// lib/__tests__/stuckPiggyback.test.ts, queueBoardStuckSweep.test.ts, sleepGap.test.ts.
// =============================================================
'use strict';

const SW = require('./stuckSweep.js');
const SG = require('./sleepGap.js');

/** QUEUE_STUCK_PIGGYBACK=off: no sweep on the back of a command, and none in `orchestrator pulse`. */
const isOff = (env = process.env) => String(env.QUEUE_STUCK_PIGGYBACK ?? '').toLowerCase() === 'off';

/**
 * PULSE-SELF-1: this long after its reads a full sweep starts no more fixes. One fix can take 60 s (cli/pulse/act.mjs
 * runSync), so with reads of up to 15 s the sweep ends, and writes its heartbeat and what it did, inside the 2 minutes a
 * shell call often has.
 */
const SWEEP_BUDGET_MS = 45_000;

/** The planned steps, where one that comes after the budget is only a line (not marked done: the next pulse takes it). */
function* inTime(planned, { clock, end }) {
  for (const f of planned)
    yield f.step === 'act' && clock() >= end ? { ...f, step: 'line', why: 'not done: the sweep ran out of time, the next pulse does it' } : f;
}

/**
 * One full sweep under the lock: gather the facts, take each safe fix once, write the heartbeat. The memory and `gather`
 * are read after the lock is held. For `orchestrator pulse` that is everything, so a pulse that waited for another one
 * sees what that one fixed; pulse-check read its queue and its silent and gone tracks before the lock. `beat` writes the heartbeat
 * after every sweep that succeeded; without it only when the sweep acted or the file is there. A sweep that failed
 * writes nothing: the heartbeat is the last success, so the other commands take the heavy fixes once it is stale.
 * Returns { items, lines, acted }; never throws.
 * @param {{ folder: string, gather: () => object, deps?: object, cfg?: object, cli?: string, beat?: boolean, now?: number,
 *   clock?: () => number, lock?: object|null, read?: Function, write?: Function }} o
 */
function full({ folder, gather, deps = {}, cfg = {}, cli = 'ravenseat', beat = false, now = Date.now(), clock = Date.now, lock = lockFor(folder), read = SW.readMemory, write = SW.writeMemory }) {
  // The same lock as the piggyback run (JAM-9d, audit P0-11): two commands never act on one state. Busy: skipped.
  const held = lock ? lock.take() : true;
  if (!held) return { items: [], lines: ['(stuck sweep: another command holds stuck-sweep.json; skipped this pulse)'], acted: [] };
  const setup = SW.setupFrom(cfg);
  const heartbeat = new Date(now).toISOString();
  try {
    const memory = read(folder);
    const facts = gather();
    const end = clock() + SWEEP_BUDGET_MS; // after the reads: slow ones would else leave no time for any fix, every pulse
    const planned = SW.plan(SW.detect(facts, { cli, setup }), { setup, memory, mode: 'pulse' });
    const r = SW.act(inTime(planned, { clock, end }), { deps, memory, now, cli, liveReceives: SW.liveReceiveCount(facts.runs, facts.receiveClaims) });
    const changed = JSON.stringify(r.memory.done ?? {}) !== JSON.stringify(memory.done ?? {});
    const lines = [...r.lines];
    if ((changed || beat || SW.hasMemory(folder)) && write(folder, { ...r.memory, heartbeat }, { now, setup }) === false)
      lines.push('(stuck sweep: stuck-sweep.json could not be written; the next pulse may repeat a fix)');
    return { items: r.items, lines, acted: r.acted };
  } catch (e) {
    return { items: [], lines: [`(stuck sweep: ${String(e?.message ?? e).split('\n')[0]}; the stuck states were not checked or fixed this pulse)`], acted: [] };
  } finally {
    if (lock) lock.give();
  }
}

/** Is the run due (not throttled)? */
function due(memory, { now = Date.now(), setup = SW.setupFrom({}) } = {}) {
  if (!(setup.everyMin > 0)) return true;
  const last = Date.parse(memory?.piggyback_at ?? '');
  return !Number.isFinite(last) || now - last >= setup.everyMin * 60_000 || last > now;
}

/**
 * One piggyback run. `gather()` gives the cheap facts (lib/stuckSweep.js detect); `deps` act (stuckSweep act).
 * Returns the lines to print (at most the sleep line and one more) and what it did; never throws.
 * @param {{ folder: string, gather: () => object, deps?: object, cfg?: object, cli?: string, now?: number,
 *   env?: object, read?: Function, write?: Function }} o
 */
function run(o) {
  const env = o.env ?? process.env;
  if (isOff(env)) return { lines: [], ran: false };
  const cli = o.cli ?? 'ravenseat';
  const now = o.now ?? Date.now();
  const read = o.read ?? SW.readMemory;
  const write = o.write ?? SW.writeMemory;
  // JAM-9d: a read-only command (show, merge --plan) only reports; it never acts, and it has its own throttle mark,
  // so a show does not use up the acting run of the next fill or receive.
  const mark = o.readOnly ? 'report_at' : 'piggyback_at';
  // JAM-9d: the read-modify-write of stuck-sweep.json under a lock, so two commands at once do not both act on the
  // same state. Busy: this run is skipped (the other one does the work). Tests pass lock: null.
  const lock = o.lock === undefined ? lockFor(o.folder) : o.lock;
  const held = lock ? lock.take() : true;
  if (!held) return { lines: [], ran: false };
  try {
    const setup = SW.setupFrom(o.cfg ?? {});
    const memory = read(o.folder);
    if (!due({ piggyback_at: memory[mark] }, { now, setup })) return { lines: [], ran: false };
    // The throttle mark first, so a run that throws is not tried again on the next command.
    let marked = { ...memory, [mark]: new Date(now).toISOString() };
    write(o.folder, marked, { now, setup });
    // A stale heartbeat only decides who takes the heavy fixes here; it is no line (PULSE-SELF-1: the board's boardLine).
    // SLEEP-GAP-1: a stretch the machine slept through gets its own line, and does not make the pulse look stopped.
    // Written before gather, which takes that time off the quiet runs (lib/pulseRuns.js runFacts).
    const slept = sleepCheck({ folder: o.folder, memory: marked, now, cfg: o.cfg, env }, o.sleep);
    if (slept.memory !== marked) write(o.folder, (marked = slept.memory), { now, setup });
    const gathered = o.gather?.() ?? {};
    // JAM-9d (FR-62): the live receive claims, when gather does not give them (a foreground receive counts as received).
    const receiveClaims = Array.isArray(gathered.receiveClaims) ? gathered.receiveClaims : SW.receiveClaimIds(o.folder);
    const facts = { ...gathered, receiveClaims, now };
    const stale = pulseStale(marked, { now, setup });
    let planned = SW.plan(SW.detect(facts, { cli, setup }), { setup, memory: marked, mode: 'piggyback', pulseStale: !!stale });
    if (o.readOnly) planned = planned.map((f) => (f.step === 'act' || f.step === 'queued' ? { ...f, step: 'line' } : f));
    const r = SW.act(planned, { deps: o.readOnly ? {} : (o.deps ?? {}), memory: marked, now, cli, liveReceives: SW.liveReceiveCount(facts.runs, facts.receiveClaims) });
    if (r.acted.length) write(o.folder, r.memory, { now, setup });
    const sleepLine = slept.line ?? SG.quietLine(slept.quiet, { tasks: gathered.tasks, everyMin: setup.pulseEveryMin });
    return { lines: [...(sleepLine ? [sleepLine] : []), ...summary(r, { cli, planned })], ran: true, acted: r.acted };
  } catch (e) {
    return { lines: [`(stuck sweep: ${String(e?.message ?? e).split('\n')[0]})`], ran: false };
  } finally {
    if (lock && held) lock.give();
  }
}

/** lib/sleepGap.js checkFiles; an error leaves the memory as it was, with no line. */
function sleepCheck(x, checkFiles = SG.checkFiles) {
  try {
    return checkFiles(x);
  } catch {
    return { memory: x.memory, line: null }; // error-ignored: the sweep goes on without the sleep line
  }
}

/** The pulse watchdog (stuckSweep heartbeatStale) with the time the machine slept taken off the age. */
function pulseStale(memory, { now, setup }) {
  const slept = SG.sleptIn(memory, Date.parse(memory?.heartbeat ?? ''), now); // node-safety-ok: no heartbeat (NaN) gives 0
  return SW.heartbeatStale(memory?.heartbeat, { now: now - slept, setup });
}

/**
 * SLEEP-GAP-1: the sleep check alone, for the pulse and the background wait, which run no piggyback: call it before
 * the silence is measured. Under the same lock. `say: false` only notes the stretch; the next command says it.
 * Only when stuck-sweep.json exists: writing it is what arms the pulse watchdog. Returns the line or null; never throws.
 */
function noteSleep({ folder, cfg = {}, now = Date.now(), env = process.env, tasks = null, say = true, lock = lockFor(folder), checkFiles = SG.checkFiles }) {
  if (!SW.hasMemory(folder)) return null;
  const held = lock ? lock.take() : true;
  if (!held) return null;
  try {
    const setup = SW.setupFrom(cfg);
    const r = sleepCheck({ folder, memory: SW.readMemory(folder), now, cfg, env, say }, checkFiles);
    SW.writeMemory(folder, r.memory, { now, setup });
    return r.line ?? SG.quietLine(r.quiet, { tasks, everyMin: setup.pulseEveryMin });
  } catch {
    return null; // error-ignored: the pulse goes on without the sleep line
  } finally {
    if (lock) lock.give();
  }
}

/** The lock next to stuck-sweep.json (lib/queueLock.js), with a short wait. null when it cannot be set up. */
function lockFor(folder) {
  try {
    const QL = require('./queueLock.js');
    const dir = require('node:path').join(folder, 'stuck-sweep.json.lock');
    let me = null;
    return {
      // Fails open: no data folder or a lock error runs without the lock; only a lock another run holds skips.
      take: () => {
        try {
          if (!require('node:fs').existsSync(folder)) return true;
          const got = QL.acquire(dir, { waitMs: 1500 });
          me = got.ok ? got.me : null;
          return got.ok;
        } catch {
          return true;
        }
      },
      give: () => {
        try {
          if (me) QL.release(dir, me);
        } catch {
          // error-ignored: a stale lock is taken over after its age limit
        }
      },
    };
  } catch {
    return null;
  }
}

/**
 * At most one line: what was fixed, what is checked again and what needs a look. A spawned action (`planned`, kind spawn:
 * only the CI watch) has just started and may still end red, so it is "rechecking", never "fixed" (SWEEP-WORD-1).
 */
function summary(r, { cli = 'ravenseat', planned = [] } = {}) {
  const parts = [];
  const spawned = new Set(planned.filter((f) => f.action?.kind === 'spawn').map((f) => f.state));
  const fixed = r.acted.filter((x) => !spawned.has(x.state));
  const started = r.acted.filter((x) => spawned.has(x.state));
  if (fixed.length) parts.push(`fixed ${fixed.length} (${fixed.map((x) => `${x.state}${x.task ? ` ${x.task}` : ''}`).join(', ')})`);
  if (started.length) parts.push(`rechecking ${started.map((x) => x.task ?? 'CI').join(', ')}`);
  const open = r.items.filter((l) => !l.startsWith('FIXED ')).length + r.lines.filter((l) => l.startsWith('STUCK ')).length;
  if (open) parts.push(`${open} stuck state(s) need a look (${cli} pulse-check)`);
  return parts.length ? [`STUCK SWEEP: ${parts.join('; ')}.`] : [];
}

/**
 * What `orchestrator pulse` prints after its full sweep: the fixes, and one STUCK SWEEP line that names each state left
 * and its next command (the run itself was the full sweep, so it points to no other command). One line however many
 * states, and nothing when nothing needs a look: a state that settled by itself is left out.
 */
function pulseLines(r) {
  const all = [...r.items, ...r.lines];
  const open = all.filter((l) => l.startsWith('STUCK ') && l.includes('. Next: '));
  const rest = all.filter((l) => !open.includes(l) && !(l.startsWith('STUCK ') && l.endsWith(': settled before the sweep acted.')));
  const named = open.map((l, i) => `(${i + 1}) ${l.slice('STUCK '.length)}`).join('; ');
  return open.length ? [...rest, `STUCK SWEEP: ${open.length} stuck state(s) need a look: ${named}`] : rest;
}

/**
 * The recurring checks that were started and have not been ended: the rescue loop (`rescue on`, lib/rescuePulse.js) and
 * the away loop (`pulse-check --until`, lib/ownerWait.js), as { name, started, ticked, until, everyMin }: `ticked` its own
 * last tick (none yet: undefined), everyMin 0 when its interval is not known.
 */
function startedLoops(folder) {
  const OW = require('./ownerWait.js');
  const state = OW.readAwayLoop(folder);
  const rescue = require('./rescuePulse.js').readMemory(folder).loop ?? null;
  const out = [];
  // The rescue loop's ticks are kept in the away loop's file, with the same end.
  const ownTicks = !!rescue && state?.until === rescue.until;
  if (rescue && !rescue.off_at && !(ownTicks && state.ended))
    out.push({ name: 'rescue', started: rescue.on_at, ticked: ownTicks ? state.last_tick : undefined, until: rescue.until, everyMin: Number(rescue.every_min) || 0 });
  if (OW.awayLoopRunning(state) && !ownTicks) out.push({ name: 'away', started: state.started, ticked: state.last_tick, until: state.until, everyMin: 0 });
  return out;
}

/**
 * What the board says of a loop that stopped before its end, or null. The loop is judged by its own last tick (or its
 * start), never by the heartbeat: every `orchestrator pulse` writes that one, and would hide a dead loop. A loop that
 * ticks while no full sweep succeeds is named too, by the heartbeat (the last sweep that succeeded).
 */
function loopStopped(loop, memory, { now, setup, cli }) {
  const own = { ...setup, pulseEveryMin: Math.max(setup.pulseEveryMin, loop.everyMin) };
  const until = Date.parse(loop.until ?? '');
  // A loop that ran to its end is not late afterwards.
  const atEnd = Number.isFinite(until) ? Math.min(now, until) : now;
  // No tick of its own is known (it never ticked, or the other loop took over the tick file): after its end it can have
  // ended as planned, so it is named only while the end is ahead.
  if (!loop.ticked && until <= now) return null;
  /** pulseStale's text when the loop's start and `at` are both too old, else null. */
  const late = (at) => {
    const times = [Date.parse(at ?? ''), Date.parse(loop.started ?? '')].filter(Number.isFinite);
    if (!times.length) return null;
    const seen = { ...memory, heartbeat: new Date(Math.max(...times)).toISOString() };
    return pulseStale(seen, { now: atEnd, setup: own }) && pulseStale(seen, { now, setup: own }).text;
  };
  const dead = late(loop.ticked);
  const clears = loop.name === 'rescue' ? `${cli} rescue off` : 'your next chat message';
  if (dead) return `${dead.replace('the pulse', `the ${loop.name} loop`)}; ${cli} orchestrator pulse does its check, and ${clears} clears this line`;
  const failing = late(memory?.heartbeat);
  return failing && `${failing.replace('the pulse has not run', `the full sweep of the ${loop.name} loop has not succeeded`)}; ${cli} orchestrator pulse prints why`;
}

/**
 * The board's line: a started loop that has stopped (display), or null. No loop was started: never a line
 * (PULSE-SELF-1). It asks for no restart: the orchestrator's own pulse does the check. Never throws.
 * The board's status line shows it (queue-board/data/state.mjs stuckPulse, board/api.js stuckPulseText): "Pulse stopped:
 * the rescue loop has not run for 2 h; ravenseat orchestrator pulse does its check, and ravenseat rescue off clears this line".
 */
function boardLine(folder, { cfg = {}, now = Date.now(), cli = 'ravenseat', read = SW.readMemory, loops = startedLoops } = {}) {
  try {
    const setup = SW.setupFrom(cfg);
    if (!setup.on.pulseStale) return null;
    const started = loops(folder);
    const memory = started.length ? read(folder) : null;
    const stopped = started.map((loop) => loopStopped(loop, memory, { now, setup, cli })).find(Boolean);
    return stopped ? `Pulse stopped: ${stopped}` : null;
  } catch {
    return null;
  }
}

module.exports = { isOff, due, full, run, summary, pulseLines, boardLine, lockFor, noteSleep };
