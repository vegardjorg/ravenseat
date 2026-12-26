// =============================================================
// scheduleUncertainty.test.ts: the uncertainty band per focus step and the backtest (lib/scheduleUncertainty.js,
// roadmap TIDSLINJE T-C; plans: gantt investigation 2026-11-18, bolk C and owner question 6).
//
// The band is a Monte Carlo over the measured actual/estimate ratios, played through the real schedule simulation
// (queueSchedule.schedule with a drawn length per task), so the rules are asserted here with a seeded generator and a
// fixed clock: the same seed gives the same band, P50 and P85 come from the drawn ends with the nearest rank, a constant
// ratio gives a band of zero width at the plan's own end, too few measured tasks give no band and one line why, and the
// end of the whole focus agrees with queueForecast.js on a steady history. The backtest replays past days from what
// queue.json records (added, started, done) and counts how often the real finish was inside the band or earlier. A day
// with a task that is still open is late or left out, never inside, so stuck work cannot make the rate look better.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const U = require('../../../../plugin/scripts/orchestrator/lib/scheduleUncertainty.js') as any;
const SC = require('../../../../plugin/scripts/orchestrator/lib/queueSchedule.js') as any;
const F = require('../../../../plugin/scripts/orchestrator/lib/queueForecast.js') as any;
const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js') as any;
const TK = require('../../../../plugin/scripts/orchestrator/lib/timeCost.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-11-02T10:00:00.000Z');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const at = (min: number) => iso(NOW + min * MIN);
const ago = (min: number) => iso(NOW - min * MIN);
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: id,
  class: 'K',
  status: 'waiting',
  content_min: 30, // estimateWall 16
  value: 5,
  added_at: ago(60),
  ...extra,
});
// A done K task (estimateWall 16) that took `cycle` minutes and finished `daysAgo` days back.
const doneK = (id: string, cycle: number, daysAgo = 1) => ({
  id,
  title: id,
  class: 'K',
  status: 'done',
  content_min: 30,
  added_at: ago(daysAgo * 24 * 60 + cycle + 5),
  started: ago(daysAgo * 24 * 60 + cycle),
  done: ago(daysAgo * 24 * 60),
});
const queueOf = (tasks: unknown[], extra: Record<string, unknown> = {}) => ({
  limits: { maxConcurrent: 1 },
  resolved: [],
  projects: {},
  tasks,
  ...extra,
});
const band = (queue: unknown, option: Record<string, unknown> = {}) => U.uncertainty(queue, { now: NOW, tz: 'UTC', ...option });

describe('scheduleUncertainty: the band per step', () => {
  it('a constant measured ratio gives a band of zero width at the plan end', () => {
    const history = [1, 2, 3, 4, 5].map((i) => doneK(`D${i}`, 32)); // ratio 2
    const q = queueOf([...history, task('A'), task('B')]);
    const u = band(q);
    const plan = SC.schedule(q, { now: NOW, tz: 'UTC' });
    expect(u.enough).toBe(true);
    expect(u.reason).toBeNull();
    expect(u.steps).toHaveLength(1);
    expect(u.steps[0]).toMatchObject({ step: null, title: 'the whole queue', p50_end: plan.steps[0].p50_end, p85_end: plan.steps[0].p50_end });
    expect(u.steps[0].p50_end).toBe(at(64));
  });

  it('draws each length from the measured ratios with a seeded generator: P50 and P85 by the nearest rank', () => {
    // Ratios 1, 1, 1, 2, 3 for K/S: one task of wall 16 takes 16 (3 in 5), 32 or 48 minutes.
    const history = [16, 16, 16, 32, 48].map((c, i) => doneK(`D${i}`, c));
    const q = queueOf([...history, task('A')]);
    const u = band(q, { runs: 200 });
    expect(u.runs).toBe(200);
    expect(u.steps[0].p50_end).toBe(at(16));
    expect(u.steps[0].p85_end).toBe(at(48));
    // The same seed gives the same band; another seed may differ but stays inside the measured lengths.
    expect(band(q, { runs: 200 })).toEqual(u);
    const other = band(q, { runs: 200, seed: 7 });
    expect([at(16), at(32), at(48)]).toContain(other.steps[0].p85_end);
  });

  it('gives one band per focus step (no band per task) and the end of the whole focus', () => {
    const history = [16, 16, 16, 32, 48].map((c, i) => doneK(`D${i}`, c));
    const q = queueOf([...history, task('A1', { project: 'a' }), task('B1', { project: 'b' })], {
      projects: { a: { title: 'Alpha' }, b: { title: 'Beta' } },
      focus: { order: ['project:a', 'project:b'], rest: 'fill' },
    });
    const u = band(q);
    expect(u.steps.map((s: any) => [s.step, s.title])).toEqual([
      [0, 'Alpha'],
      [1, 'Beta'],
    ]);
    for (const s of u.steps) expect(Date.parse(s.p85_end)).toBeGreaterThanOrEqual(Date.parse(s.p50_end));
    expect(Date.parse(u.steps[1].p50_end)).toBeGreaterThan(Date.parse(u.steps[0].p50_end));
    expect(u.whole.p85_end).toBe(u.steps[1].p85_end);
    expect(u).not.toHaveProperty('tasks');
  });

  it('too few measured tasks: no band, and one line that says why', () => {
    const q = queueOf([...[1, 2, 3, 4].map((i) => doneK(`D${i}`, 32)), task('A')]);
    const u = band(q);
    expect(u.enough).toBe(false);
    expect(u.steps).toEqual([]);
    expect(u.reason).toBe('No band yet: 4 finished tasks with a measured time in the last 28 days, needs at least 5.');
  });

  it('caps the runs by the work (runs x open tasks) and never goes below the floor', () => {
    expect(U.runsFor(10)).toBe(U.RUNS);
    expect(U.runsFor(10_000)).toBe(U.MIN_RUNS);
    expect(U.runsFor(100)).toBe(Math.max(U.MIN_RUNS, Math.min(U.RUNS, Math.floor(U.WORK_CAP / 100))));
  });

  it('shares the window, the sample floor, the generator and the percentile with queueForecast and costEstimate', () => {
    expect(U.WINDOW_DAYS).toBe(F.WINDOW_DAYS);
    expect(U.MIN_SAMPLE).toBe(F.MIN_DONE);
    expect(U.SEED).toBe(F.BOARD_SEED);
    expect(U.percentile).toBe(S.percentile);
  });

  it('a finished task is left out of the runs only when nothing open names it: the same schedule either way', () => {
    const history = [1, 2, 3, 4, 5].map((i) => doneK(`D${i}`, 32));
    const q = queueOf([...history, { ...doneK('QA', 20), qa_status: 'waiting' }, task('A', { depends_on: ['D3'] }), task('B', { project: 'p' })], {
      projects: { p: { title: 'P' } },
      focus: { order: ['task:D5', 'project:p'], rest: 'fill' },
    });
    const played = U.playQueue(q);
    expect(played.tasks.map((o: any) => o.id)).toEqual(['D3', 'D5', 'QA', 'A', 'B']);
    const model = SC.ratioModel(q, { now: NOW });
    expect(SC.schedule(played, { now: NOW, tz: 'UTC', model })).toEqual(SC.schedule(q, { now: NOW, tz: 'UTC', model }));
  });

  it('agrees with queueForecast on a steady history (the end of the whole queue, by the day)', () => {
    // 27 days with 8 done a day, each a K task that took 32 minutes (ratio 2). 8 left on one slot: 8 x 32 min = 4.3 h
    // played forward (today), and one day's throughput for the forecast (tomorrow's date): within a day.
    const history: unknown[] = [];
    for (let d = 1; d <= 27; d++) for (let i = 0; i < 8; i++) history.push(doneK(`H${d}-${i}`, 32, d));
    const left = Array.from({ length: 8 }, (_, i) => task(`T${i}`));
    const q = queueOf([...history, ...left]);
    const u = band(q);
    const f = F.queueForecast(q, { rng: F.seededRandom(F.BOARD_SEED), now: NOW, tz: 'UTC' });
    expect(u.forecast).toMatchObject({ enough: true, p85: f.p85.date });
    const bandDay = TK.dayFor(u.whole.p85_end, 'UTC');
    const diff = (Date.parse(`${f.p85.date}T00:00:00Z`) - Date.parse(`${bandDay}T00:00:00Z`)) / DAY;
    expect(Math.abs(diff)).toBeLessThanOrEqual(1);
    expect(u.agree).toMatchObject({ ok: true, text: null });
  });

  it('says both, with why, when the forecast and the band are more than a day apart', () => {
    // One done task a day for the throughput (slow), but each took only 16 minutes: the band says hours, the
    // throughput says days.
    const history: unknown[] = [];
    for (let d = 1; d <= 6; d++) history.push(doneK(`H${d}`, 16, d));
    const q = queueOf([...history, ...Array.from({ length: 6 }, (_, i) => task(`T${i}`))]);
    const u = band(q);
    expect(u.agree.ok).toBe(false);
    expect(u.agree.text).toMatch(/^The Focus forecast \(finished tasks per day\) says 85 %: by /);
    expect(u.agree.text).toMatch(/The forecast counts quiet days; the band plays the queue as it is now\. Neither counts new work\.$/);
  });
});

describe('scheduleUncertainty: the backtest', () => {
  // Day k back (cut at 12:00 UTC): three K tasks added just before, run one after the other from the cut, 32 minutes
  // each (ratio 2). On the late days the queue stood still for 3 hours first, so the real finish is after the band.
  const cut = (k: number) => Math.floor(NOW / DAY) * DAY + 12 * 60 * MIN - k * DAY;
  const history = (late: number[]) => {
    const out: unknown[] = [];
    for (let k = 1; k <= 10; k++) {
      const t = cut(k);
      const delay = late.includes(k) ? 180 : 0;
      for (let i = 0; i < 3; i++)
        out.push({
          id: `B${k}-${i}`,
          title: 'x',
          class: 'K',
          status: 'done',
          content_min: 30,
          value: 5,
          added_at: iso(t - 10 * MIN),
          started: iso(t + (delay + i * 32) * MIN),
          done: iso(t + (delay + (i + 1) * 32) * MIN),
        });
    }
    return out;
  };

  it('replays past days and counts how often the real finish was inside the band or earlier', () => {
    const q = queueOf(history([2, 4, 6]));
    const b = U.backtest(q, { now: NOW, tz: 'UTC', days: 10 });
    // Days 10 and 9 have fewer than 5 measured tasks before them: skipped. Days 8 to 1 are checked; 2, 4 and 6 are late.
    expect(b).toMatchObject({ enough: true, checked: 8, byEnd: 5, late: 3, skipped: 2, days: 10 });
    expect(b.tenths).toBe(6);
    expect(b.text).toBe('Backtest: about 6 of 10 steps were done by the end of their band (8 past days checked, played with today\'s limits).');
  });

  // Tasks added before every day checked that never finish.
  const stuck = (n: number, extra: Record<string, unknown> = {}) =>
    Array.from({ length: n }, (_, i) => task(`STUCK-${i}`, { added_at: iso(cut(10) - 60 * MIN), ...extra }));

  it('adding tasks that never finish never raises the rate: those days are late, not dropped', () => {
    for (const late of [[], [2, 4, 6], [1], [1, 2, 3, 4, 5, 6, 7, 8]]) {
      const before = U.backtest(queueOf(history(late)), { now: NOW, tz: 'UTC', days: 10 });
      for (const n of [1, 3, 20, 60]) {
        const after = U.backtest(queueOf([...history(late), ...stuck(n)]), { now: NOW, tz: 'UTC', days: 10 });
        expect(after.rate ?? 0, `late ${late}, ${n} stuck`).toBeLessThanOrEqual(before.rate);
        expect(after.byEnd).toBe(0);
        expect(after.late).toBeGreaterThan(0);
      }
    }
  });

  it('a late day stays late when a task added that day is still open and pushes the band past now', () => {
    // Day 1 is late. A long task added on day 1 is still open, and the band for it ends after now.
    const long = task('LONG', { content_min: 6000, added_at: iso(cut(1) - 5 * MIN) });
    const before = U.backtest(queueOf(history([1])), { now: NOW, tz: 'UTC', days: 10 });
    const after = U.backtest(queueOf([...history([1]), long]), { now: NOW, tz: 'UTC', days: 10 });
    expect(before).toMatchObject({ checked: 8, byEnd: 7, late: 1 });
    expect(after).toMatchObject({ checked: 8, byEnd: 7, late: 1, leftOut: 0 });
  });

  it('on a day that already has an open task, one more that never finishes never raises the rate or drops a late day', () => {
    const day1 = { added_at: iso(cut(1) - 5 * MIN) };
    const old = { added_at: iso(cut(10) - 60 * MIN) };
    const running = (o: Record<string, unknown>, k: number) => ({ ...o, status: 'running', started: iso(cut(k) - 5 * MIN) });
    const had = {
      none: [],
      'short, day 1': [task('X', day1)],
      'long, day 1': [task('X', { content_min: 6000, ...day1 })],
      'short, running': [running(task('X', day1), 1)],
      'short, every day': [task('X', old)],
    };
    const added = {
      'long, day 1': task('Y', { content_min: 6000, ...day1 }),
      'very long, day 1': task('Y', { content_min: 60_000, ...day1 }),
      'long, running': running(task('Y', { content_min: 6000, ...day1 }), 1),
      'short, day 1': task('Y', day1),
      'long, every day': task('Y', { content_min: 6000, ...old }),
      blocked: task('Y', { depends_on: ['NO-SUCH'], ...old }),
      'blocked by X': task('Y', { depends_on: ['X'], ...day1 }),
    };
    // Also with only two finished tasks a day, where the added one makes the third.
    const few = history([]).filter((_, i) => i % 3 < 2 || i > 24);
    for (const [dName, days] of Object.entries({ 'none late': history([]), 'some late': history([1, 4]), 'two a day': few }))
      for (const [xName, xs] of Object.entries(had)) {
        // Every length here has the same ratio, so a few runs give the same band as many.
        const before = U.backtest(queueOf([...days, ...xs]), { now: NOW, tz: 'UTC', days: 10, runs: 3 });
        for (const [yName, y] of Object.entries(added)) {
          const after = U.backtest(queueOf([...days, ...xs, y]), { now: NOW, tz: 'UTC', days: 10, runs: 3 });
          const name = `${dName}; has: ${xName}; added: ${yName}`;
          expect(after.late, name).toBeGreaterThanOrEqual(before.late);
          expect(after.byEnd, name).toBeLessThanOrEqual(before.byEnd);
          expect(after.rate ?? 0, name).toBeLessThanOrEqual(before.rate ?? 0);
        }
      }
    // The case itself: X is overdue on day 1, and the band of X and Y together ends after now.
    const both = U.backtest(queueOf([...history([]), ...had['short, day 1'], added['long, day 1']]), { now: NOW, tz: 'UTC', days: 10 });
    expect(both).toMatchObject({ checked: 8, byEnd: 7, late: 1, leftOut: 0 });
  });

  it('a day whose open task still has time is left out, and the line says how many', () => {
    const long = task('LONG', { content_min: 6000, added_at: iso(cut(1) - 5 * MIN) });
    const b = U.backtest(queueOf([...history([]), long]), { now: NOW, tz: 'UTC', days: 10 });
    expect(b).toMatchObject({ checked: 7, byEnd: 7, late: 0, leftOut: 1 });
    expect(b.text).toBe(
      "Backtest: about 10 of 10 steps were done by the end of their band (7 past days checked, played with today's limits; " +
        '1 day left out: a task is still open and still has time).',
    );
  });

  it('an open task the play never starts (a blocked one) has no end, so it does not make a day late', () => {
    const blocked = task('BLOCKED', { depends_on: ['NO-SUCH'], added_at: iso(cut(10) - 60 * MIN) });
    expect(U.backtest(queueOf([...history([]), blocked]), { now: NOW, tz: 'UTC', days: 10 })).toMatchObject({ checked: 8, byEnd: 8, late: 0, leftOut: 0 });
  });

  it('a day with many open tasks is played fewer times, never under the floor', () => {
    expect(U.backtestRuns(3)).toBe(U.BACKTEST.runs);
    expect(U.backtestRuns(50)).toBe(20);
    expect(U.backtestRuns(5000)).toBe(U.BACKTEST.minRuns);
  });

  it('is pure reading: the queue is not changed', () => {
    const q = queueOf(history([]));
    const before = JSON.stringify(q);
    const b = U.backtest(q, { now: NOW, tz: 'UTC', days: 10 });
    expect(b).toMatchObject({ checked: 8, byEnd: 8, late: 0 });
    expect(JSON.stringify(q)).toBe(before);
  });

  it('too few past days to check: no precision number, one line why', () => {
    const q = queueOf(history([]).slice(0, 9)); // days 1 to 3 only
    const b = U.backtest(q, { now: NOW, tz: 'UTC', days: 10 });
    expect(b.enough).toBe(false);
    expect(b.tenths).toBeNull();
    expect(b.text).toBe(`No backtest yet: ${b.checked} past days could be checked, needs at least ${U.BACKTEST.minDays}.`);
  });

  it('asOf preserves content_min on historical done tasks so size buckets and estimateWall stay calibrated', () => {
    const t = NOW - 60 * MIN;
    const q = queueOf([
      {
        id: 'BIG-1',
        title: 'large task',
        class: 'D+',
        status: 'done',
        content_min: 120,
        added_at: iso(t - 180 * MIN),
        started: iso(t - 150 * MIN),
        done: iso(t - 10 * MIN),
      },
    ]);
    const snap = U.asOf(q, t);
    const doneTask = snap.copy.tasks.find((x: { id: string }) => x.id === 'BIG-1');
    expect(doneTask?.content_min).toBe(120);
  });
});

// REVIEW-2612-REST-1: the note is shown on the board, so it names the damaged file but not where the project lies.
describe('scheduleUncertainty: the note about an archive that cannot be read', () => {
  it.each([
    ['queue-archive.json', ['queue-archive.json']],
    ['a month file', ['queue-archive', '2026-10.json']],
  ])('names %s without the local path', (_name, parts) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-note-'));
    try {
      const file = path.join(folder, ...parts);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '{ damaged');
      const live = queueOf([task('A')]);
      const { queue, note } = U.withHistory(live, folder);
      expect(queue).toBe(live);
      expect(note).toContain(`(${path.join(...parts)} does not parse`);
      expect(note).not.toContain(path.basename(folder));
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});
