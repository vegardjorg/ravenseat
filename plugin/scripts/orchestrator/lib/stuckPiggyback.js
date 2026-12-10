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
// lines of output, only when something is stuck or the pulse has stopped.
//
// Used by: cli/pulseCheck.mjs (stuckPiggyback, which gathers the cheap facts). Tested in:
// lib/__tests__/stuckPiggyback.test.ts.
// =============================================================
'use strict';

const SW = require('./stuckSweep.js');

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
  try {
    const setup = SW.setupFrom(o.cfg ?? {});
    const memory = read(o.folder);
    if (!due(memory, { now, setup })) return { lines: [], ran: false };
    // The throttle mark first, so a run that throws is not tried again on the next command.
    const marked = { ...memory, piggyback_at: new Date(now).toISOString() };
    write(o.folder, marked, { now, setup });
    // The watchdog is the PULSE STOPPED line below, so the detector's pulseStale row is not asked for here.
    const facts = { ...(o.gather?.() ?? {}), now, checkHeartbeat: false };
    const stale = SW.heartbeatStale(memory.heartbeat, { now, setup, cli });
    const planned = SW.plan(SW.detect(facts, { cli, setup }), { setup, memory: marked, mode: 'piggyback', pulseStale: !!stale });
    const r = SW.act(planned, { deps: o.deps ?? {}, memory: marked, now, cli });
    if (r.acted.length) write(o.folder, r.memory, { now, setup });
    return { lines: summary(r, { stale, cli }), ran: true, acted: r.acted };
  } catch (e) {
    return { lines: [`(stuck sweep: ${String(e?.message ?? e).split('\n')[0]})`], ran: false };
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
    const stale = SW.heartbeatStale(read(folder)?.heartbeat, { now, setup: SW.setupFrom(cfg), cli });
    return stale ? `Pulse stopped: ${stale.text}; ${stale.next}` : null;
  } catch {
    return null;
  }
}

module.exports = { due, run, summary, boardLine };
