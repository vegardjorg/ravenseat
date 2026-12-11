// =============================================================
// lib/rescuePulse.js: the rescue pulse (RESCUE-1). An offer when the queue looks stalled, and the loop lines for
// `ravenseat rescue on`.
//
// Why (owner 09.12): a 5-minute pulse the owner ran by hand (a checklist, scheduled with CronCreate) kept the queue
// moving when it stalled. This makes it a plugin option WITHOUT a timer of its own: the schedule is Claude Code's /loop
// or CronCreate, the check is `pulse-check --until` (the away loop's tick and end, lib/ownerWait.js), the safe fixes are
// the stuck sweep's (lib/stuckSweep.js), and the checklist is docs/pulse-checklist.md. What is new here is only:
//   - the stall trigger (stallReasons), read from what exists:
//       the stuck sweep met the same instance a second time, or its fix failed (its own STUCK line, stuckSweep.act);
//       a gate slot holder alive with no progress (gateQueue.stuckReason, through gateQueueView.snapshot `stuck`);
//       a delivery not received for 2 x stuck.receiveAfterMin (the sweep's own receive had its turn by then).
//   - the offer: ONE line, once per stall per surface (pulse-check, the after-compact text):
//       "The queue looks stalled (<reason>). A rescue pulse checks it every 5 min: ravenseat rescue on"
//     never while a loop runs (an away loop or the rescue pulse: both are pulse-check --until) and never with
//     rescue.offer false. The orchestrator asks the owner once with a recommendation; nothing here starts a loop.
//   - the loop lines (loopLines): the /loop line and the CronCreate prompt; the prompt names the checklist and runs
//     pulse-check --until <ISO>, so ownerWait.isLoopPrompt knows it and the tick ends it (LOOP END).
//   - the marker (markOn/markOff, isRescueLoop): the rescue pulse runs while the owner is around, so the owner-back
//     rule of the away loop (hook-context.mjs) must not end it; the hook asks isRescueLoop first.
// Settings: rescue.offer (true: offering costs nothing), rescue.everyMin (5), rescue.maxHours (10).
//
// The memory <dataFolder>/rescue-pulse.json: { stall: { at, reasons: [{ key, text }] } | null, offered: { <key>:
// { pulse?, compact? } }, loop: { on_at, until, every_min, off_at? } | null }. Written only when it changes, so a
// pulse-check with no stall and no memory writes nothing. Offered keys older than 7 days are dropped.
// Friction: at most one extra line per stall in pulse-check and after a compaction; one small file.
//
// Used by: cli/rescuePulse.mjs, cli/pulseCheck.mjs and hook-after-compact.mjs (wiring), hook-context.mjs (wiring).
// Tested in: lib/__tests__/rescuePulse.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const OW = require('./ownerWait.js');
const SW = require('./stuckSweep.js');
const { renameWithRetry } = require('./stateFile.js');

const DEFAULTS = Object.freeze({ offer: true, everyMin: 5, maxHours: 10 });
const MEMORY_FILE = 'rescue-pulse.json';
const KEEP_MS = 7 * 86_400_000;
const MIN = 60_000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** rescue.* with the defaults: offer is on unless false, the numbers must be positive. */
function setupFrom(cfg = {}) {
  const own = isObject(cfg?.rescue) ? cfg.rescue : {};
  const pos = (k) => (typeof own[k] === 'number' && Number.isFinite(own[k]) && own[k] > 0 ? own[k] : DEFAULTS[k]);
  return { offer: own.offer !== false, everyMin: pos('everyMin'), maxHours: pos('maxHours') };
}

// ---- The stall trigger --------------------------------------------------------------------------------------

/** The sweep's own lines for an instance it met before (stuckSweep.act steps 'again' and a failed fix). */
const SWEEP_AGAIN = /^STUCK (\S+)(?: (\S+))?: .*\. The sweep (acted once already|tried and failed)\b/;

/**
 * Why the queue looks stalled, as [{ key, text }] (empty: not stalled). Each key names one instance, so the same stall
 * is offered once.
 * @param {{ sweepItems?: string[], gate?: { holders?: object[] }, deliveries?: { id: string, mtimeMs: number }[],
 *   now?: number, receiveAfterMin?: number }} facts
 */
function stallReasons({ sweepItems = [], gate = {}, deliveries = [], now = Date.now(), receiveAfterMin = SW.DEFAULTS.receiveAfterMin } = {}) {
  const out = [];
  for (const line of sweepItems ?? []) {
    const m = SWEEP_AGAIN.exec(String(line));
    if (!m) continue;
    const label = m[2] ? `${m[1]} ${m[2]}` : m[1];
    out.push({ key: `again:${m[1]}:${m[2] ?? '-'}`, text: `the stuck sweep found ${label} again` });
  }
  for (const h of gate?.holders ?? []) {
    if (!h?.stuck) continue;
    const who = h.track ?? h.kind ?? `pid ${h.pid ?? '?'}`;
    out.push({ key: `gate:${h.slot ?? '?'}:${h.pid ?? '?'}`, text: `gate slot ${h.slot ?? '?'} held by ${who} with no progress` });
  }
  const limit = 2 * receiveAfterMin * MIN;
  for (const d of deliveries ?? []) {
    const age = now - Number(d?.mtimeMs ?? now);
    if (!(age >= limit)) continue;
    out.push({ key: `receive:${d.id}:${d.mtimeMs}`, text: `${d.id} delivered ${Math.round(age / MIN)} min ago, not received` });
  }
  return out;
}

/** The one offer line. */
function offerLine(reasons, { everyMin = DEFAULTS.everyMin, cli = 'ravenseat' } = {}) {
  const more = reasons.length > 1 ? `; and ${reasons.length - 1} more` : '';
  return `The queue looks stalled (${reasons[0].text}${more}). A rescue pulse checks it every ${everyMin} min: ${cli} rescue on`;
}

/**
 * The once-per-stall rule (pure). A line when the setting is on, no loop runs and some reason is new for this surface;
 * every current reason is then marked offered for the surface. Returns { line, memory, changed }.
 */
function decideOffer({ setup, reasons, memory, surface, loopRunning = false, now = Date.now(), cli = 'ravenseat' }) {
  const offered = isObject(memory?.offered) ? memory.offered : {};
  if (!setup.offer || loopRunning || !reasons.length) return { line: null, memory, changed: false };
  const fresh = reasons.filter((r) => !offered[r.key]?.[surface]);
  if (!fresh.length) return { line: null, memory, changed: false };
  const at = new Date(now).toISOString();
  const next = { ...offered };
  for (const r of reasons) next[r.key] = { ...(next[r.key] ?? {}), [surface]: at };
  return { line: offerLine(fresh, { everyMin: setup.everyMin, cli }), memory: { ...memory, offered: next }, changed: true };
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

/** Writes the memory atomically, offered keys older than 7 days left out. False when it could not be written. */
function writeMemory(folder, memory, { now = Date.now() } = {}) {
  try {
    const offered = {};
    for (const [k, v] of Object.entries(isObject(memory.offered) ? memory.offered : {})) {
      const last = Math.max(...Object.values(isObject(v) ? v : {}).map((x) => Date.parse(x)).filter(Number.isFinite), -Infinity);
      if (now - last < KEEP_MS) offered[k] = v;
    }
    const file = path.join(folder, MEMORY_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...memory, offered }, null, 2) + '\n');
    renameWithRetry(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** Is a pulse-check --until loop running now (an away loop or the rescue pulse)? */
function loopRunning(folder, now = Date.now()) {
  const s = OW.readAwayLoop(folder);
  return OW.awayLoopRunning(s) && Date.parse(s.until) > now;
}

const sameStall = (a, b) => JSON.stringify((a?.reasons ?? []).map((r) => r.key)) === JSON.stringify((b?.reasons ?? []).map((r) => r.key));

// ---- The two surfaces -------------------------------------------------------------------------------------------

/**
 * pulse-check's offer: [] or one line. Records the stall it saw (for the after-compact text) and what it offered.
 * Never throws.
 * @param {{ folder: string, cfg: object, sweepItems?: string[], found?: object[], gate?: object, cli?: string, now?: number }} o
 */
function pulseOffer({ folder, cfg, sweepItems = [], found = [], gate = {}, cli = 'ravenseat', now = Date.now() }) {
  try {
    const setup = setupFrom(cfg);
    const reasons = stallReasons({ sweepItems, gate, deliveries: found, now, receiveAfterMin: SW.setupFrom(cfg).receiveAfterMin });
    const memory = readMemory(folder);
    const stall = reasons.length ? { at: new Date(now).toISOString(), reasons } : null;
    const stallChanged = !sameStall(memory.stall, stall) || (!!memory.stall !== !!stall);
    const base = stallChanged ? { ...memory, stall } : memory;
    const r = decideOffer({ setup, reasons, memory: base, surface: 'pulse', loopRunning: loopRunning(folder, now), now, cli });
    if (stallChanged || r.changed) writeMemory(folder, r.memory, { now });
    return r.line ? [r.line] : [];
  } catch {
    return []; // error-ignored: an offer is advice; the pulse goes on
  }
}

/**
 * The after-compact text's offer: the stall the last pulse-check recorded (not older than 2 x stuck.pulseEveryMin),
 * once per stall. A string or null. Never throws.
 */
function afterCompactOffer({ folder, cfg, cli = 'ravenseat', now = Date.now() }) {
  try {
    const memory = readMemory(folder);
    const stall = memory.stall;
    const at = Date.parse(stall?.at ?? '');
    if (!Number.isFinite(at) || now - at > 2 * SW.setupFrom(cfg).pulseEveryMin * MIN) return null;
    const reasons = Array.isArray(stall.reasons) ? stall.reasons.filter((r) => r?.key && r?.text) : [];
    const r = decideOffer({ setup: setupFrom(cfg), reasons, memory, surface: 'compact', loopRunning: loopRunning(folder, now), now, cli });
    if (r.changed) writeMemory(folder, r.memory, { now });
    return r.line;
  } catch {
    return null; // error-ignored: advice only
  }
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
    `Rescue pulse: go through ${checklist} in order. Run \`${cli} pulse-check --include-owner --until ${until}${scratchPart}\` ` +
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
  return writeMemory(folder, { ...memory, loop: { on_at: new Date(now).toISOString(), until: iso, every_min: everyMin } }, { now });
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
  return writeMemory(folder, { ...memory, loop: { ...loop, off_at: new Date(now).toISOString() } }, { now });
}

/** Is this away-loop state the rescue pulse (its end is the marker's, not turned off, not ended)? */
function isRescueLoop(state, folder) {
  if (!OW.awayLoopRunning(state)) return false;
  const loop = readMemory(folder).loop;
  return !!(loop && !loop.off_at && loop.until === state.until);
}

/** The status: the marker, the tick state and the last stall. */
function status(folder, { now = Date.now(), cfg = {} } = {}) {
  const memory = readMemory(folder);
  const state = OW.readAwayLoop(folder);
  const loop = memory.loop ?? null;
  const on = !!(loop && !loop.off_at && Date.parse(loop.until) > now && !(state && state.until === loop.until && state.ended));
  return { on, loop, ticks: state && loop && state.until === loop.until ? Number(state.ticks) || 0 : 0, stall: memory.stall ?? null, setup: setupFrom(cfg) };
}

module.exports = {
  DEFAULTS,
  MEMORY_FILE,
  CHECKLIST,
  setupFrom,
  stallReasons,
  offerLine,
  decideOffer,
  readMemory,
  writeMemory,
  pulseOffer,
  afterCompactOffer,
  parseEvery,
  loopLines,
  markOn,
  markOff,
  isRescueLoop,
  status,
};
