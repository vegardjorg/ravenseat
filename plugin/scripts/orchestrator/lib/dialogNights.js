// =============================================================
// dialogNights.js: dialog minutes per night for the board's Statistics tab (AUTO-3b).
//
// Pure, no I/O. Reads the time log's dialog-wait rows (lib/dialogAlert.js endRow: { event: 'dialog-wait', kind, who,
// start, end, minutes, alerted[, capped] }) and sums, per night of limits.nightWindow (the same parse as the night
// guard, queueLogic.parseNightWindow), the minutes a dialog waited inside the window, the number of waits that touched
// the window and how many of them got an alert. A night is named by the local date it starts on, so "23-06" from
// 2026-12-09 23:00 to 2026-12-10 06:00 is the night 2026-12-09. A wait across the window's edge counts only its
// minutes inside it; a wait that spans two nights counts toward each, and its alert toward the night it started in.
// Tested in scripts/orchestrator/lib/__tests__/dialogNights.test.ts.
// =============================================================

const L = require('./queueLogic.js');
const TK = require('./timeCost.js');

const EVENT = 'dialog-wait';
/** The number of nights on the chart (the same window as the other Statistics charts). */
const NIGHTS = 14;
const DAY_MS = 86_400_000;
/** Time zone offsets are whole quarter hours, so the local hour is constant within a UTC quarter hour. */
const QUARTER_MS = 15 * 60_000;

const HOUR_FORMATS = new Map();
/** The local hour (0 to 23) of a point in time; one formatter per time zone (building one is slow). */
function hourIn(ms, tz) {
  let f = HOUR_FORMATS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' });
    HOUR_FORMATS.set(tz, f);
  }
  return Number(f.format(new Date(ms)).replace(/\D/g, '')) % 24;
}

const inWindow = (w, h) => (w.from < w.to ? h >= w.from && h < w.to : h >= w.from || h < w.to);

/** The date before a YYYY-MM-DD date. */
function dayBefore(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** The night (its start date) a point inside the window belongs to. */
function nightOf(w, ms, tz) {
  const day = TK.dayFor(new Date(ms).toISOString(), tz);
  return w.from > w.to && hourIn(ms, tz) < w.to ? dayBefore(day) : day;
}

/** The night that is running at `now`, or the last one that ended before it. */
function lastNight(w, now, tz) {
  const day = TK.dayFor(new Date(now).toISOString(), tz);
  const h = hourIn(now, tz);
  if (inWindow(w, h)) return nightOf(w, now, tz);
  return h < w.from ? dayBefore(day) : day;
}

/**
 * The minutes inside the window per night for one wait, as a Map night → ms. Walked in UTC quarter hours.
 */
function nightSpans(w, start, end, tz) {
  const out = new Map();
  let t = start;
  while (t < end) {
    const next = Math.min(end, (Math.floor(t / QUARTER_MS) + 1) * QUARTER_MS);
    if (inWindow(w, hourIn(t, tz))) {
      const n = nightOf(w, t, tz);
      out.set(n, (out.get(n) ?? 0) + (next - t));
    }
    t = next;
  }
  return out;
}

/**
 * @param {object[]} rows  time log rows (other events are skipped)
 * @param {{ nightWindow?: string, now?: number, tz?: string, nights?: number }} [option]
 * @returns {{ nightWindow: string, perNight: { night: string, minutes: number, waits: number, alerted: number }[],
 *   minutes: number, waits: number, alerted: number, capped: number, skipped: number }}
 *   skipped: dialog-wait rows without a valid start and end (not counted)
 */
function dialogNights(rows, { nightWindow, now = Date.now(), tz = TK.TZ, nights = NIGHTS } = {}) {
  const parsed = L.parseNightWindow(nightWindow);
  const used = parsed ? String(nightWindow).trim() : L.DEFAULT_LIMITS.nightWindow;
  const w = parsed ?? L.parseNightWindow(used);
  const labels = [lastNight(w, now, tz)];
  while (labels.length < nights) labels.unshift(dayBefore(labels[0]));
  const per = new Map(labels.map((n) => [n, { night: n, ms: 0, waits: 0, alerted: 0 }]));
  let capped = 0;
  let skipped = 0;
  for (const r of rows ?? []) {
    if (r?.event !== EVENT) continue;
    const start = Date.parse(r.start);
    const end = Date.parse(r.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      skipped += 1;
      continue;
    }
    const spans = nightSpans(w, start, end, tz);
    if (!spans.size) continue;
    let first = true;
    for (const [n, ms] of spans) {
      const p = per.get(n);
      if (!p) {
        first = false;
        continue;
      }
      p.ms += ms;
      p.waits += 1;
      if (first && r.alerted === true) p.alerted += 1;
      if (first && r.capped === true) capped += 1;
      first = false;
    }
  }
  const perNight = [...per.values()].map((p) => ({
    night: p.night,
    minutes: Math.round(p.ms / 60_000),
    waits: p.waits,
    alerted: p.alerted,
  }));
  return {
    nightWindow: used,
    perNight,
    minutes: perNight.reduce((s, p) => s + p.minutes, 0),
    waits: perNight.reduce((s, p) => s + p.waits, 0),
    alerted: perNight.reduce((s, p) => s + p.alerted, 0),
    capped,
    skipped,
  };
}

module.exports = { EVENT, NIGHTS, dialogNights, nightOf, lastNight };
