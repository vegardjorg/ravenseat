// =============================================================
// rateLimits.test.ts: Claude's own quota reading as the status line saves it (plugin/scripts/orchestrator/lib/rateLimits.js).
//
// Proves: a reading is used only while it is fresh and its window has not reset, for the 7-day and the 5-hour window
// alike (observedWindow); observedPercent keeps its 7-day contract; shouldWrite writes on change or after the interval.
// Pure functions, no files and no process.
// =============================================================
import { describe, it, expect } from 'vitest';

type Window = { used_percentage: number; resets_at: number | null } | null;
type Reading = { time: string; five_hour: Window; seven_day: Window; bound?: { seven_day: { measured: string | null } | null } };
type Seen = { percent: number; age_min: number; resets_at: number | null } | { error: string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RL = require('../../../../plugin/scripts/orchestrator/lib/rateLimits') as {
  MAX_AGE_MS: number;
  observedPercent: (o: unknown, opts?: { now?: number; maxAgeMs?: number }) => Seen;
  observedWindow: (o: unknown, key: string, opts?: { now?: number; maxAgeMs?: number }) => Seen;
  shouldWrite: (prev: Reading | null, next: Reading | null, now?: number) => boolean;
  withBound: (prev: unknown, next: Reading, who: { session?: string | null; boundSession?: string | null }) => Reading;
};

const NOW = Date.parse('2026-12-14T00:32:00Z');
const reading = (minutesAgo: number, seven: Window, five: Window = null): Reading => ({
  time: new Date(NOW - minutesAgo * 60_000).toISOString(),
  five_hour: five,
  seven_day: seven,
});
const future = (h: number) => (NOW + h * 3_600_000) / 1000;

describe('observedWindow and observedPercent', () => {
  it('a fresh 7-day reading gives its percent and age', () => {
    const r = reading(15, { used_percentage: 74, resets_at: future(40) });
    expect(RL.observedPercent(r, { now: NOW })).toEqual({ percent: 74, age_min: 15, resets_at: future(40) });
    expect(RL.observedWindow(r, 'seven_day', { now: NOW })).toEqual({ percent: 74, age_min: 15, resets_at: future(40) });
  });

  it('the 5-hour window is read the same way, and missing means an error, not zero', () => {
    const r = reading(5, { used_percentage: 74, resets_at: future(40) }, { used_percentage: 31, resets_at: future(2) });
    expect(RL.observedWindow(r, 'five_hour', { now: NOW })).toEqual({ percent: 31, age_min: 5, resets_at: future(2) });
    const none = reading(5, { used_percentage: 74, resets_at: future(40) });
    expect('error' in RL.observedWindow(none, 'five_hour', { now: NOW })).toBe(true);
  });

  it('refuses a stale reading, one whose window has reset, and one without a valid time', () => {
    const w = { used_percentage: 74, resets_at: future(40) };
    expect(RL.observedPercent(reading(61, w), { now: NOW })).toEqual({ error: 'the saved reading is 61 min old' });
    expect('error' in RL.observedPercent(reading(1, { used_percentage: 74, resets_at: future(-1) }), { now: NOW })).toBe(true);
    expect('error' in RL.observedPercent({ time: 'x', seven_day: w }, { now: NOW })).toBe(true);
    expect('error' in RL.observedPercent(null, { now: NOW })).toBe(true);
    expect(RL.observedPercent(reading(61, w), { now: NOW, maxAgeMs: 6 * 3_600_000 })).toMatchObject({ percent: 74 });
  });
});

describe('withBound: when the bound session\'s quota was measured', () => {
  const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
  const paint = (previous: unknown, min: number, percent: number, session: string | null = 's1') =>
    RL.withBound(previous, { ...reading(-min, { used_percentage: percent, resets_at: future(40) }) }, { session, boundSession: 's1' });
  const measured = (r: Reading) => r.bound?.seven_day?.measured;

  it('a first paint has no time, a repaint keeps it, a drop is measured now, a rise after the last paint', () => {
    const first = paint(null, 0, 97);
    expect(measured(first)).toBeNull();
    expect(measured(paint(first, 20, 97))).toBeNull();
    const drop = paint(first, 30, 1);
    expect(measured(drop)).toBe(at(30));
    const again = paint(drop, 50, 1);
    expect(measured(again)).toBe(at(30));
    expect(measured(paint(again, 60, 2))).toBe(at(50));
  });

  it('another session keeps the bound reading as it was; no bound session, no bound reading', () => {
    const drop = paint(paint(null, 0, 97), 30, 1);
    expect(paint(drop, 40, 50, 's2')).toMatchObject({ seven_day: { used_percentage: 50 }, bound: drop.bound });
    expect(paint(drop, 40, 50, null).bound).toEqual(drop.bound);
    expect(RL.withBound(null, reading(0, null), { session: undefined, boundSession: undefined }).bound).toBeUndefined();
  });

  it('a change in the bound reading is written although the top reading is the same', () => {
    const a = paint(null, 0, 97);
    const other = paint(a, 1, 1, 's2');
    expect(RL.shouldWrite(other, paint(other, 2, 1), NOW + 2 * 60_000)).toBe(true);
  });
});

describe('shouldWrite', () => {
  const w = { used_percentage: 74, resets_at: future(40) };
  it('writes the first reading, a changed one, and the same one after the interval', () => {
    expect(RL.shouldWrite(null, reading(0, w), NOW)).toBe(true);
    expect(RL.shouldWrite(reading(1, w), reading(0, { ...w, used_percentage: 75 }), NOW)).toBe(true);
    expect(RL.shouldWrite(reading(1, w), reading(0, w), NOW)).toBe(false);
    expect(RL.shouldWrite(reading(16, w), reading(0, w), NOW)).toBe(true);
    expect(RL.shouldWrite(reading(1, w), null, NOW)).toBe(false);
  });
});
