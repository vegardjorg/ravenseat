// =============================================================
// rateLimits.test.ts: Claude's own quota reading as the status line saves it (plugin/scripts/orchestrator/lib/rateLimits.js).
//
// Proves: a reading is used only while it is fresh and its window has not reset, for the 7-day and the 5-hour window
// alike (observedWindow); observedPercent keeps its 7-day contract; shouldWrite writes on change or after the interval.
// Pure functions, no files and no process.
// =============================================================
import { describe, it, expect } from 'vitest';

type Window = { used_percentage: number; resets_at: number | null } | null;
type Reading = { time: string; five_hour: Window; seven_day: Window };
type Seen = { percent: number; age_min: number; resets_at: number | null } | { error: string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RL = require('../../../../plugin/scripts/orchestrator/lib/rateLimits') as {
  MAX_AGE_MS: number;
  observedPercent: (o: unknown, opts?: { now?: number; maxAgeMs?: number }) => Seen;
  observedWindow: (o: unknown, key: string, opts?: { now?: number; maxAgeMs?: number }) => Seen;
  shouldWrite: (prev: Reading | null, next: Reading | null, now?: number) => boolean;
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
