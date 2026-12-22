// =============================================================
// lib/stuckPiggyback.js: the stuck sweep's DETECT run on the back of other commands (JAM-9 part 1b).
//
// Why (owner 07.12): the sweep must never depend on one runner that can hang. The pulse runs the full sweep
// (cli/pulseCheck.mjs); every ravenseat command that touches the queue (show, fill, receive, merge, add, edit, wait) and
// the main-session hooks run this throttled check as well:
//   - at most once per stuck.everyMin (default 5) minutes, through piggyback_at in <dataFolder>/stuck-sweep.json;
//   - cheap safe actions run here (start a receive run, the CI watch again, a queue edit); heavy ones (a gate rerun, a
//     resume) are left for the pulse, UNLESS the pulse's heartbeat is stale: then this run takes them too;
//   - the watchdog on the watcher: a heartbeat older than 2 x stuck.pulseEveryMin gives the line "the pulse has not
//     run for N min" with the command that starts it again;
//   - never blocking and never failing the command: everything is in a try, an error is one line.
// QUEUE_STUCK_PIGGYBACK=off turns it off (the tests of other commands, a person who wants silence).
//
// Friction: one small file read per command, and a write and the cheap detectors at most every 5 minutes; at most two
// lines of output, only when something is stuck or the pulse has stopped, and one more after the machine slept
// (SLEEP-GAP-1, lib/sleepGap.js).
//
// Used by: cli/pulseCheck.mjs (stuckPiggyback, which gathers the cheap facts). Tested in:
// lib/__tests__/stuckPiggyback.test.ts.
// =============================================================
'use strict';

const SW = require('./stuckSweep.js');
const SG = require('./sleepGap.js');

/** Is the run due (not throttled)? */
function due(memory, { now = Date.now(), setup = SW.setupFrom({}) } = {}) {
  if (!(setup.everyMin > 0)) return true;
  const last = Date.parse(memory?.piggyback_at ?? '');
  return !Number.isFinite(last) || now - last >= setup.everyMin * 60_000 || last > now;
}

/**
 * One piggyback run. `gather()` gives the cheap facts (lib/stuckSweep.js detect); `deps` act (stuckSweep act).
 * Returns the lines to print (zero to two) and what it did; never throws.
 * @param {{ folder: string, gather: () => object, deps?: object, cfg?: object, cli?: string, now?: number,
 *   env?: object, read?: Function, write?: Function }} o
 */
function run(o) {
  const env = o.env ?? process.env;
  if (String(env.QUEUE_STUCK_PIGGYBACK ?? '').toLowerCase() === 'off') return { lines: [], ran: false };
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
    // The watchdog is the PULSE STOPPED line below, so the detector's pulseStale row is not asked for here.
    // SLEEP-GAP-1: a stretch the machine slept through gets its own line, and does not make the pulse look stopped.
    // Written before gather, which takes that time off the quiet runs (lib/pulseRuns.js runFacts).
    const slept = sleepCheck({ folder: o.folder, memory: marked, now, cfg: o.cfg, env }, o.sleep);
    if (slept.memory !== marked) write(o.folder, (marked = slept.memory), { now, setup });
    const gathered = o.gather?.() ?? {};
    // JAM-9d (FR-62): the live receive claims, when gather does not give them (a foreground receive counts as received).
    const receiveClaims = Array.isArray(gathered.receiveClaims) ? gathered.receiveClaims : SW.receiveClaimIds(o.folder);
    const facts = { ...gathered, receiveClaims, now, checkHeartbeat: false };
    const stale = pulseStale(marked, { now, setup, cli });
    let planned = SW.plan(SW.detect(facts, { cli, setup }), { setup, memory: marked, mode: 'piggyback', pulseStale: !!stale });
    if (o.readOnly) planned = planned.map((f) => (f.step === 'act' || f.step === 'queued' ? { ...f, step: 'line' } : f));
    const r = SW.act(planned, { deps: o.readOnly ? {} : (o.deps ?? {}), memory: marked, now, cli, liveReceives: SW.liveReceiveCount(facts.runs, facts.receiveClaims) });
    if (r.acted.length) write(o.folder, r.memory, { now, setup });
    const sleepLine = slept.line ?? SG.quietLine(slept.quiet, { tasks: gathered.tasks, everyMin: setup.pulseEveryMin });
    return { lines: [...(sleepLine ? [sleepLine] : []), ...summary(r, { stale: o.readOnly ? null : stale, cli })], ran: true, acted: r.acted };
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
function pulseStale(memory, { now, setup, cli }) {
  const slept = SG.sleptIn(memory, Date.parse(memory?.heartbeat ?? ''), now); // node-safety-ok: no heartbeat (NaN) gives 0
  return SW.heartbeatStale(memory?.heartbeat, { now: now - slept, setup, cli });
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

/** At most two lines: the pulse watchdog, and what was fixed and what needs a look. */
function summary(r, { stale = null, cli = 'ravenseat' } = {}) {
  const lines = [];
  if (stale) lines.push(`PULSE STOPPED: ${stale.text}; this command ran the safe fixes itself. Next: ${stale.next}`);
  const parts = [];
  if (r.acted.length) parts.push(`fixed ${r.acted.length} (${r.acted.map((x) => `${x.state}${x.task ? ` ${x.task}` : ''}`).join(', ')})`);
  const open = r.items.filter((l) => !l.startsWith('FIXED ')).length + r.lines.filter((l) => l.startsWith('STUCK ')).length;
  if (open) parts.push(`${open} stuck state(s) need a look (${cli} pulse-check)`);
  if (parts.length) lines.push(`STUCK SWEEP: ${parts.join('; ')}.`);
  return lines;
}

/**
 * The board's line: the pulse watchdog only (display), or null. Never throws. The board's status line shows it
 * (queue-board/data/state.mjs stuckPulse, board/api.js stuckPulseText):
 * "Pulse stopped: the pulse has not run for 2 h; start the recurring check again (ravenseat pulse-check)".
 */
function boardLine(folder, { cfg = {}, now = Date.now(), cli = 'ravenseat', read = SW.readMemory } = {}) {
  try {
    const stale = pulseStale(read(folder), { now, setup: SW.setupFrom(cfg), cli });
    return stale ? `Pulse stopped: ${stale.text}; ${stale.next}` : null;
  } catch {
    return null;
  }
}

module.exports = { due, run, summary, boardLine, lockFor, noteSleep };
