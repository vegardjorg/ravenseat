// =============================================================
// lib/rescuePulse.js: the rescue pulse (RESCUE-1): the loop lines for `ravenseat rescue on` and its marker.
//
// Why (owner 09.12): a 5-minute pulse the owner ran by hand (a checklist, scheduled with CronCreate) kept the queue
// moving when it stalled. This makes it a plugin option WITHOUT a timer of its own: the schedule is Claude Code's /loop
// or CronCreate, the check is `pulse-check --until` (the away loop's tick and end, lib/ownerWait.js), the safe fixes are
// the stuck sweep's (lib/stuckSweep.js), and the checklist is docs/pulse-checklist.md. What is here is only:
//   - the loop lines (loopLines): the /loop line and the CronCreate prompt; the prompt names the checklist and runs
//     pulse-check --until <ISO>, so ownerWait.isLoopPrompt knows it and the tick ends it (LOOP END).
//   - the marker (markOn/markOff, isRescueLoop): the rescue pulse runs while the owner is around, so the owner-back
//     rule of the away loop (hook-context.mjs) must not end it; the hook asks isRescueLoop first.
// GUARD-FOLD-B2 (owner answer GUARD-REGISTRY-2-RESCUE choice 1, 14.12): the stall offer that was here (guard B-2: "The
// queue looks stalled ... ravenseat rescue on" in pulse-check and after a compaction) is folded into the stuck sweep
// (guard B-1), which looked for the same stalls and warned a second time. The sweep's own STUCK lines say each stall
// once; the two it did not see (a delivery its receive does not finish, a gate slot holder with no progress) are its
// rows now. The setting rescue.offer went with it.
// Settings: rescue.everyMin (5), rescue.maxHours (10).
//
// The memory <dataFolder>/rescue-pulse.json: { loop: { on_at, until, every_min, off_at? } | null }. The keys `stall`
// and `offered` of the old offer are dropped on the next write.
//
// Used by: cli/rescuePulse.mjs, hook-after-compact.mjs (afterCompactOffer, now always null), hook-context.mjs (wiring).
// Tested in: lib/__tests__/rescuePulse.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const OW = require('./ownerWait.js');

const DEFAULTS = Object.freeze({ everyMin: 5, maxHours: 10 });
const MEMORY_FILE = 'rescue-pulse.json';
const MIN = 60_000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** rescue.* with the defaults: the numbers must be positive. */
function setupFrom(cfg = {}) {
  const own = isObject(cfg?.rescue) ? cfg.rescue : {};
  const pos = (k) => (typeof own[k] === 'number' && Number.isFinite(own[k]) && own[k] > 0 ? own[k] : DEFAULTS[k]);
  return { everyMin: pos('everyMin'), maxHours: pos('maxHours') };
}

// ---- Memory ---------------------------------------------------------------------------------------------------

/** The memory; missing or broken: empty. */
function readMemory(folder) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(folder, MEMORY_FILE), 'utf8'));
    return isObject(m) ? m : {};
  } catch {
    return {};
  }
}

/** Writes the memory atomically (only the loop marker; the old offer's keys are left out). False when it could not be written. */
function writeMemory(folder, memory) {
  try {
    const { stall: _stall, offered: _offered, ...rest } = isObject(memory) ? memory : {};
    const file = path.join(folder, MEMORY_FILE);
    require('./store/fileBackend.js').writeText(file, JSON.stringify(rest, null, 2) + '\n', { mkdir: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * The after-compact text's stall offer, folded into the stuck sweep (GUARD-FOLD-B2): always null. Kept only so
 * hook-after-compact.mjs keeps working until its WIRE line removes the call.
 */
function afterCompactOffer() {
  return null;
}

// ---- The loop (rescue on|off|status) ---------------------------------------------------------------------------

/** --every: 5, 5m, 5min (1 to 59 minutes) or 1h to 24h. Minutes, or null. */
function parseEvery(text) {
  const m = /^(\d+)\s*(m|min|h)?$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (m[2] === 'h') return n >= 1 && n <= 24 ? n * 60 : null;
  return n >= 1 && n <= 59 ? n : null;
}

/** The checklist doc in the plugin (docs/pulse-checklist.md), with forward slashes. */
const CHECKLIST = path.resolve(__dirname, '..', '..', '..', 'docs', 'pulse-checklist.md').split(path.sep).join('/');

/**
 * The lines `rescue on` prints: the end (ISO to the minute, UTC: an HH:MM end would roll to the next day once passed),
 * the prompt, the /loop line, the cron expression for CronCreate.
 */
function loopLines({ everyMin = DEFAULTS.everyMin, hours = DEFAULTS.maxHours, now = Date.now(), cli = 'ravenseat', checklist = CHECKLIST, scratch = null }) {
  const end = Math.floor((now + hours * 3600_000) / MIN) * MIN;
  const until = `${new Date(end).toISOString().slice(0, 16)}Z`;
  const scratchPart = scratch ? ` --scratchpad ${scratch}` : '';
  const prompt =
    `Rescue pulse: go through ${checklist} in order. Run \`${cli} pulse-check --agent --include-owner --until ${until}${scratchPart}\` ` +
    `and act on its lines as the checklist says. Answer one line "Pulse HH:MM: OK", else only the FOUND items and ` +
    `"N waiting on you". On LOOP END: stop this loop (CronDelete, or end the /loop).`;
  const hourly = everyMin >= 60;
  const interval = hourly ? `${Math.round(everyMin / 60)}h` : `${everyMin}m`;
  const cron = hourly ? `0 */${Math.round(everyMin / 60)} * * *` : `*/${everyMin} * * * *`;
  return { until, endMs: end, prompt, loop: `/loop ${interval} ${prompt}`, cron };
}

/** Records the rescue loop (the marker): its end, so the owner-back rule leaves it running. */
function markOn(folder, { until, everyMin, now = Date.now() }) {
  const memory = readMemory(folder);
  const iso = new Date(Date.parse(until)).toISOString();
  return writeMemory(folder, { ...memory, loop: { on_at: new Date(now).toISOString(), until: iso, every_min: everyMin } });
}

/** Records the rescue loop as off, and ends its away-loop tick state, so the next tick prints LOOP END. */
function markOff(folder, { now = Date.now() } = {}) {
  const memory = readMemory(folder);
  const loop = memory.loop;
  if (!loop) return false;
  const state = OW.readAwayLoop(folder);
  const ended = { at: new Date(now).toISOString(), why: 'rescue off' };
  // No tick yet: the state the first tick would continue (same until, no max ticks), already ended.
  // A live away loop with another end is left alone: only the loop with this marker's end is ended (RV-SMALL).
  if (!state || (state.until !== loop.until && !OW.awayLoopRunning(state)))
    OW.writeAwayLoop(folder, { started: loop.on_at, until: loop.until, max_ticks: null, ticks: 0, ended });
  else if (state.until === loop.until && !state.ended) OW.writeAwayLoop(folder, { ...state, ended });
  return writeMemory(folder, { ...memory, loop: { ...loop, off_at: new Date(now).toISOString() } });
}

/** Is this away-loop state the rescue pulse (its end is the marker's, not turned off, not ended)? */
function isRescueLoop(state, folder) {
  if (!OW.awayLoopRunning(state)) return false;
  const loop = readMemory(folder).loop;
  return !!(loop && !loop.off_at && loop.until === state.until);
}

/** The status: the marker and the tick state. */
function status(folder, { now = Date.now(), cfg = {} } = {}) {
  const memory = readMemory(folder);
  const state = OW.readAwayLoop(folder);
  const loop = memory.loop ?? null;
  const on = !!(loop && !loop.off_at && Date.parse(loop.until) > now && !(state && state.until === loop.until && state.ended));
  return { on, loop, ticks: state && loop && state.until === loop.until ? Number(state.ticks) || 0 : 0, setup: setupFrom(cfg) };
}

module.exports = {
  DEFAULTS,
  MEMORY_FILE,
  CHECKLIST,
  setupFrom,
  readMemory,
  writeMemory,
  afterCompactOffer,
  parseEvery,
  loopLines,
  markOn,
  markOff,
  isRescueLoop,
  status,
};
