// =============================================================
// rateLimits.js: the subscription's quota as Claude Code reports it to the status line, saved for the queue.
//
// The status line's stdin JSON has `rate_limits.five_hour` and `rate_limits.seven_day`, each with `used_percentage` and
// `resets_at` (Unix seconds; only on Pro/Max, and only after the first API answer in the session). statusline.mjs saves
// the last reading in <dataFolder>/rate-limits.json, and `queue.mjs capacity --calibrate auto` uses the 7-day
// percentage as a calibration point for usd_per_100 (lib/queueCapacity.js), so the owner does not have to read the
// percentage off the usage page by hand. Manual calibration stays as the override.
//
// PER HOST (HN-6, plans/host-neutral-2026-12.md): the windows come from the client's adapter. An adapter may offer
// rateWindows(input) -> { five_hour, seven_day } | null; without it a client whose hooks run (capabilities.hooks) reads
// its status line payload (hooks.status(input).limits, Claude today); any other client has no reader. The saved reading
// names the client that wrote it, and readObserved gives it only to a host that has a reader and wrote it: a host
// without one (Codex, Antigravity today) reads null, "not measured", never the Claude numbers. A reading without a
// client field (written before HN-6) is the default client's.
//
// Kept apart from queueCapacity.js on purpose: the status line runs every few seconds and must not load queueLogic.js.
// Pure functions (no I/O beyond readObserved), tested in lib/__tests__/rateLimits.test.ts and hostUsageQuota.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The file name in the data folder. */
const FILE = 'rate-limits.json';
/** The start of every answer that has no reading for the host. */
const NOT_MEASURED = 'not measured';
/** A reading is written at most this often when the percentages have not changed. */
const WRITE_INTERVAL_MS = 15 * 60 * 1000;
/** A reading older than this is not used for calibration (the percentage keeps moving while tracks run). */
const MAX_AGE_MS = 60 * 60 * 1000;

const number = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** One window ({ used_percentage, resets_at }) cleaned, or null when the percentage is missing. */
function windowFrom(w) {
  const pct = number(w?.used_percentage);
  if (pct === null) return null;
  const at = number(w?.resets_at);
  return { used_percentage: pct, resets_at: at };
}

/**
 * The adapter's quota reader (input -> { five_hour, seven_day } | null), or null when the client has none: its own
 * rateWindows, else its status line payload when its hooks run (capabilities.hooks), else nothing ("not measured").
 * @param {object|null} adapter
 * @returns {((input: object) => object|null) | null}
 */
function windowsReader(adapter) {
  if (!adapter) return null;
  if (typeof adapter.rateWindows === 'function') return (input) => adapter.rateWindows(input);
  if (adapter.capabilities?.hooks !== true) return null;
  try {
    const hooks = adapter.hooks;
    return typeof hooks?.status === 'function' ? (input) => hooks.status(input)?.limits ?? null : null;
  } catch {
    return null; // error-ignored: a hooks part that cannot load is a client without a reader
  }
}

/**
 * The reading to save from the status line input, or null when it has no quota fields or the client has no reader.
 * @param {object} input the status line's stdin JSON
 * @param {number} [now]
 * @param {{ adapter?: object }} [opts] the client whose status line sent it (default: the hook surface's client,
 *   lib/clients/hookSurface.js; the status line is that client's)
 */
function fromStatusInput(input, now = Date.now(), { adapter = require('./clients/hookSurface.js').hookClient() } = {}) {
  const read = windowsReader(adapter);
  if (!read) return null;
  let limits = null;
  try {
    limits = read(input);
  } catch {
    limits = null; // error-ignored: an unreadable payload saves nothing
  }
  const fiveHour = windowFrom(limits?.five_hour);
  const sevenDay = windowFrom(limits?.seven_day);
  if (!fiveHour && !sevenDay) return null;
  return { time: new Date(now).toISOString(), five_hour: fiveHour, seven_day: sevenDay, client: adapter.id };
}

/** The client that wrote a reading: its client field, else the default client (readings from before HN-6). */
function writerOf(observed) {
  const c = typeof observed?.client === 'string' ? observed.client.trim().toLowerCase() : '';
  return c || require('./clients/index.js').clientIds()[0];
}

/**
 * The reading when it is the host's own, else null ("not measured"): the host (currentHost) must have a reader
 * (windowsReader) and must be the client that wrote it. Never throws.
 * @param {object|null} observed
 * @param {{ env?: object, cursor?: object|null, folder?: string }} [opts] currentHost's options
 */
function forHost(observed, opts) {
  if (!observed || typeof observed !== 'object') return null;
  try {
    const host = require('./hostSession.js').hostClient(opts);
    if (!host || !windowsReader(host)) return null;
    return writerOf(observed) === host.id ? observed : null;
  } catch {
    return null; // error-ignored: an unknown host reads nothing, never another client's numbers
  }
}

// ---- The bound orchestrator session's reading (LIMIT-MARK-MEASURED-1) ----------------------------------------------
// The reading above is the last one of ANY session, and its `time` is when it was saved. That is enough to calibrate, not
// to lift a usage limit pause (lib/usageLimit.js liftedBy). So the bound session has its own reading under `bound`:
//   { session, seen, five_hour, seven_day }, each window { used_percentage, resets_at, measured }.
// The status line says nothing about when a percentage was measured; it shows the last one again at every paint. Only a
// percentage that CHANGED in the same session proves a new API answer. `measured` is the earliest time that is certain:
//   - lower than before: now. Within a window it only grows, so the quota was reset (or the plan raised);
//   - higher: the last paint with the old one (`seen`), since the answer can be older than this paint;
//   - unchanged, or the session's first: not known to be new (kept, or null).

/** One window of the bound session's reading, with `measured` as above. */
function boundWindow(before, w, seen, now) {
  if (!w) return before ?? null;
  if (!before) return { ...w, measured: null };
  if (w.used_percentage === before.used_percentage) return { ...w, measured: before.measured ?? null };
  return { ...w, measured: w.used_percentage < before.used_percentage ? now : (seen ?? null) };
}

/**
 * `next` with the bound session's reading: updated when the bound session sent it, else carried over from `previous`.
 * @param {object|null} previous the saved reading
 * @param {object} next fromStatusInput's reading
 * @param {{ session?: string|null, boundSession?: string|null }} who the sender, and the cursor's session_id
 */
function withBound(previous, next, { session, boundSession }) {
  const old = previous?.bound ?? null;
  if (!session || session !== boundSession) return old ? { ...next, bound: old } : next;
  const before = old?.session === session ? old : null;
  const window = (key) => boundWindow(before?.[key], next[key], before?.seen, next.time);
  return { ...next, bound: { session, seen: next.time, five_hour: window('five_hour'), seven_day: window('seven_day') } };
}

/** Is the bound session's reading new enough to write: another session, a changed percentage, or `seen` past the interval? */
function boundChanged(a, b, now) {
  if (!b) return false;
  if (a?.session !== b.session) return true;
  const pct = (x, key) => x[key]?.used_percentage ?? null;
  if (['five_hour', 'seven_day'].some((key) => pct(a, key) !== pct(b, key))) return true;
  const seen = Date.parse(a.seen);
  return b.seen !== a.seen && (!Number.isFinite(seen) || now - seen >= WRITE_INTERVAL_MS);
}

/** Should `next` be written over `previous`? When the percentages changed, or the previous one is older than the interval. */
function shouldWrite(previous, next, now = Date.now()) {
  if (!next) return false;
  if (!previous || boundChanged(previous.bound, next.bound, now)) return true;
  const same = (a, b) => (a?.used_percentage ?? null) === (b?.used_percentage ?? null);
  if (!same(previous.five_hour, next.five_hour) || !same(previous.seven_day, next.seven_day)) return true;
  const t = Date.parse(previous.time);
  return !Number.isFinite(t) || now - t >= WRITE_INTERVAL_MS;
}

/**
 * The saved reading in `folder` when it is the running host's (forHost), else null ("not measured").
 * @param {string} folder the data folder (also where the orchestrator cursor names the host)
 * @param {{ anyClient?: boolean, env?: object, cursor?: object|null }} [opts] anyClient: the file as it is, whoever wrote
 *   it (the status line's own compare before a write; the usage limit hook, which matches the client itself)
 */
function readObserved(folder, { anyClient = false, env, cursor } = {}) {
  let raw;
  try {
    raw = require('./stateFile.js').parseJson(fs.readFileSync(path.join(folder, FILE), 'utf8'));
  } catch {
    return null;
  }
  if (anyClient) return raw;
  return forHost(raw, { folder, ...(env !== undefined ? { env } : {}), ...(cursor !== undefined ? { cursor } : {}) });
}

const WINDOW_NAME = { seven_day: ['7-day', 'quota week'], five_hour: ['5-hour', '5-hour window'] };

/**
 * One window's percentage from the saved reading (`key` is 'seven_day' or 'five_hour'), or { error }. Refused when the
 * window is missing, when the reading is older than `maxAgeMs`, or when the window has already reset (resets_at in
 * the past). QUOTA-READ-1: the 5-hour window follows the same rule as the 7-day one.
 * @returns {{ percent: number, age_min: number, resets_at: number|null } | { error: string }}
 */
function observedWindow(observed, key, { now = Date.now(), maxAgeMs = MAX_AGE_MS } = {}) {
  const [name, span] = WINDOW_NAME[key] ?? [key, key];
  if (!observed || typeof observed !== 'object')
    return { error: `${NOT_MEASURED}: no ${name} percentage for this host (none saved yet, or the host has no quota reader)` };
  const w = observed[key];
  if (!w || number(w.used_percentage) === null) return { error: `the status line has saved no ${name} percentage yet` };
  const t = Date.parse(observed.time);
  if (!Number.isFinite(t)) return { error: 'the saved reading has no valid time' };
  if (now - t > maxAgeMs) return { error: `the saved reading is ${Math.round((now - t) / 60000)} min old` };
  if (number(w.resets_at) !== null && w.resets_at * 1000 <= now)
    return { error: `the saved reading is from a ${span} that has already reset` };
  return { percent: w.used_percentage, age_min: Math.round((now - t) / 60000), resets_at: number(w.resets_at) };
}

/** The 7-day percentage to calibrate with, or { error } (observedWindow on seven_day). */
function observedPercent(observed, opts = {}) {
  return observedWindow(observed, 'seven_day', opts);
}

module.exports = {
  FILE,
  NOT_MEASURED,
  WRITE_INTERVAL_MS,
  MAX_AGE_MS,
  windowsReader,
  writerOf,
  forHost,
  fromStatusInput,
  withBound,
  shouldWrite,
  readObserved,
  observedWindow,
  observedPercent,
};
