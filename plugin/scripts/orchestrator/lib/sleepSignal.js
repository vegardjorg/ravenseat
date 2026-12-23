// =============================================================
// sleepSignal.js: the sleep rows of the time log, so a sleep with an agent open leaves the task times (SLEEP-SIGNAL-1).
//
//   { time, event: "sleep", from, to }   the machine slept from..to; lib/timeGaps.js findGaps takes exactly that out
//
// A process that is on for long (the board server, `ravenseat wait`) calls the returned function on a timer. A late timer
// alone proves nothing: a busy machine delays timers too. It only says when to ask the operating system's own record of
// sleep (lib/sleepGap.js osSleeps), and only the part of the late stretch that record names is written. No record to
// read (Linux has no reader), or no sleep in it: no row, and the time stays in.
// Two processes that see the same sleep write a row each; findGaps counts them once.
// Tested in tests/orchestrator/lib/__tests__/sleepSignal.test.ts.
// =============================================================
'use strict';

const SG = require('./sleepGap.js');
const { EVENT_SCHEMA_VERSION, appendRows } = require('./timeLogRows.js');

/** How often the caller calls it. */
const EVERY_MS = 30_000;

/**
 * The function to call every EVERY_MS. The system can log the wake a moment later, so it is asked at up to three beats
 * after a late one (SG.lookAfter), and not again once every sleep it names has an end and one is written.
 * @param {{ file?: () => string|null, append?: (row: object) => void, sleeps?: Function, now?: () => number }} o
 *   file: the time log now (the board can change it)
 */
function sleepSignal({ file = () => null, append = (row) => appendRows(file(), row), sleeps = SG.osSleeps, now = Date.now } = {}) {
  let late = null; // the late stretch that is not settled yet
  let written = new Set(); // the starts of the sleeps written for it
  const look = () => {
    if (!late) return;
    const found = sleeps({ from: late.start }) ?? [];
    for (const s of found.filter((x) => !x.open)) {
      const from = Math.max(s.start, late.start);
      const to = Math.min(s.end, late.end, from + (s.maxMs ?? Infinity));
      if (!(to > from) || written.has(s.start)) continue; // also a maxMs that is NaN: no proof
      written.add(s.start);
      append({ schema_v: EVENT_SCHEMA_VERSION, time: new Date(now()).toISOString(), event: 'sleep', from: new Date(from).toISOString(), to: new Date(to).toISOString() });
    }
    if (written.size && !found.some((s) => s.open)) late = null;
  };
  const onGap = (gap) => {
    late = gap;
    written = new Set();
  };
  return SG.lookAfter({ watch: SG.watcher({ now, everyMs: EVERY_MS, onGap }), look, everyMs: EVERY_MS, now });
}

module.exports = { EVERY_MS, sleepSignal };
