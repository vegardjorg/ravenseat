// =============================================================
// dialogNights.test.ts: dialog minutes per night from the dialog-wait rows (AUTO-3b).
//
// Locks: (1) a wait inside the night window counts its minutes, one wait and its alert toward the night it started
// on; (2) a wait across the window's edge counts only the minutes inside; (3) a daytime wait counts nothing; (4) after
// midnight belongs to the night before; (5) other events and broken rows are skipped (broken ones counted as skipped);
// (6) the night list ends at the running or last night and has `nights` entries; (7) a bad nightWindow falls back to
// the default; (8) a local time zone with daylight saving is followed.
// Pure: made-up rows (through dialogAlert.endRow, the real row shape), a fixed clock, never the real time log.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DN = require('../../../../plugin/scripts/orchestrator/lib/dialogNights.js');
const DA = require('../../../../plugin/scripts/orchestrator/lib/dialogAlert.js');

const MIN = 60_000;
const UTC = 'UTC';
/** A dialog-wait row as AUTO-3 writes it. */
function row(startIso: string, minutes: number, { alerted = false, capped = false, who = 'main' } = {}) {
  const start = Date.parse(startIso);
  return DA.endRow({ start, kind: 'permission_prompt', who }, start + minutes * MIN, { alerted, capped });
}
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const night = (out: { perNight: { night: string }[] }, n: string) => out.perNight.find((p) => p.night === n);

describe('dialogNights', () => {
  it('counts minutes, waits and alerts inside the night window', () => {
    const rows = [row('2026-12-09T23:30:00.000Z', 20, { alerted: true }), row('2026-12-10T02:00:00.000Z', 10)];
    const out = DN.dialogNights(rows, { nightWindow: '23-06', now: NOW, tz: UTC });
    expect(night(out, '2026-12-09')).toEqual({ night: '2026-12-09', minutes: 30, waits: 2, alerted: 1 });
    expect(out).toMatchObject({ minutes: 30, waits: 2, alerted: 1, nightWindow: '23-06', skipped: 0 });
  });

  it('counts only the minutes inside the window for a wait across its edge', () => {
    const rows = [row('2026-12-09T22:30:00.000Z', 45), row('2026-12-10T05:50:00.000Z', 30)];
    const out = DN.dialogNights(rows, { nightWindow: '23-06', now: NOW, tz: UTC });
    expect(night(out, '2026-12-09')).toMatchObject({ minutes: 25, waits: 2 });
  });

  it('counts nothing for a daytime wait', () => {
    const out = DN.dialogNights([row('2026-12-09T10:00:00.000Z', 60, { alerted: true })], { nightWindow: '23-06', now: NOW, tz: UTC });
    expect(out).toMatchObject({ minutes: 0, waits: 0, alerted: 0 });
  });

  it('skips other events and broken rows', () => {
    const rows = [
      { event: 'done', time: '2026-12-10T01:00:00.000Z' },
      { event: 'dialog-wait', start: 'not a time', end: '2026-12-10T01:00:00.000Z' },
      { event: 'dialog-wait', start: '2026-12-10T02:00:00.000Z', end: '2026-12-10T01:00:00.000Z' },
      null,
    ];
    const out = DN.dialogNights(rows, { nightWindow: '23-06', now: NOW, tz: UTC });
    expect(out).toMatchObject({ minutes: 0, waits: 0, skipped: 2 });
  });

  it('lists the nights oldest first, ending at the last night', () => {
    const day = DN.dialogNights([], { nightWindow: '23-06', now: NOW, tz: UTC, nights: 3 });
    expect(day.perNight.map((p: { night: string }) => p.night)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);
    const late = DN.dialogNights([], { nightWindow: '23-06', now: Date.parse('2026-12-10T23:10:00.000Z'), tz: UTC, nights: 1 });
    expect(late.perNight[0].night).toBe('2026-12-10');
    const early = DN.dialogNights([], { nightWindow: '01-05', now: Date.parse('2026-12-10T00:30:00.000Z'), tz: UTC, nights: 1 });
    expect(early.perNight[0].night).toBe('2026-12-09');
    expect(DN.dialogNights([], { now: NOW, tz: UTC }).perNight).toHaveLength(DN.NIGHTS);
  });

  it('splits a wait that spans two nights and gives the alert to the first', () => {
    const rows = [row('2026-12-08T05:00:00.000Z', 24 * 60, { alerted: true, capped: true })];
    const out = DN.dialogNights(rows, { nightWindow: '23-06', now: NOW, tz: UTC });
    expect(night(out, '2026-12-07')).toMatchObject({ minutes: 60, waits: 1, alerted: 1 });
    expect(night(out, '2026-12-08')).toMatchObject({ minutes: 360, waits: 1, alerted: 0 });
    expect(out.capped).toBe(1);
  });

  it('falls back to the default window on a bad nightWindow', () => {
    const out = DN.dialogNights([row('2026-12-10T00:00:00.000Z', 10)], { nightWindow: '25-99', now: NOW, tz: UTC });
    expect(out.nightWindow).toBe('23-06');
    expect(out.minutes).toBe(10);
  });

  it('follows a local time zone', () => {
    // 22:30 UTC is 23:30 in Oslo (winter time): inside "23-06" there, outside it in UTC.
    const rows = [row('2026-12-09T22:30:00.000Z', 15)];
    expect(DN.dialogNights(rows, { nightWindow: '23-06', now: NOW, tz: 'Europe/Oslo' }).minutes).toBe(15);
    expect(DN.dialogNights(rows, { nightWindow: '23-06', now: NOW, tz: UTC }).minutes).toBe(0);
  });
});
