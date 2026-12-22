// =============================================================
// queueBoardStatsAxis.test.ts: the y-axis ticks of the Statistics charts (queue-board/board/statistics.js axisTop).
//
// Why: the "Do the tracks wait on a gate slot?" chart read "1 s, 1 s, 0 s" for a small range: the axis top was 1 and
// the middle tick 0.5 was shown in whole seconds. The three ticks (0, top/2, top) must be distinct and say their value.
// axisTop is self-contained, so this test runs the function alone (read out of the client script), without a board.
// The same for chartCrossed (ST-A): whether a chart's advice threshold is crossed.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const source = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'statistics.js'), 'utf8');
const fn = /\r?\nfunction axisTop\([\s\S]*?\r?\n}\r?\n/.exec(source)?.[0];
// eslint-disable-next-line no-new-func
const axisTop = new Function(`${fn}; return axisTop;`)() as (max: number, format: (v: number) => string) => number;

const counts = (x: number, d = 0) => Number(x ?? 0).toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
const seconds = (v: number) => `${counts(v)} s`;
const oneDecimal = (v: number) => counts(v, v % 1 ? 1 : 0);
const labels = (max: number, format: (v: number) => string) => {
  const top = axisTop(max, format);
  return [top, top / 2, 0].map(format);
};

describe('axisTop: three distinct ticks that say their value', () => {
  it('the function is found in the client script', () => expect(fn).toBeTruthy());

  it('whole seconds over a small range: no "1 s, 1 s, 0 s" any more', () => {
    expect(labels(1, seconds)).toEqual(['2 s', '1 s', '0 s']);
    expect(labels(0.4, seconds)).toEqual(['2 s', '1 s', '0 s']);
    expect(labels(0, seconds)).toEqual(['2 s', '1 s', '0 s']);
    // 5 would put "3 s" at 2.5: the next top that reads well.
    expect(labels(4, seconds)).toEqual(['4 s', '2 s', '0 s']);
    expect(labels(5, seconds)).toEqual(['6 s', '3 s', '0 s']);
  });

  it('every small max gives distinct labels that say their value', () => {
    for (let max = 0; max <= 60; max += 0.5) {
      const l = labels(max, seconds);
      expect(new Set(l).size, `max ${max}`).toBe(3);
      const top = axisTop(max, seconds);
      expect(top).toBeGreaterThanOrEqual(max);
      expect(l.map((x) => Number(x.split(' ')[0].replace(/,/g, '')))).toEqual([top, top / 2, 0]);
    }
  });

  it('a range that read well before keeps its top', () => {
    expect(axisTop(10, seconds)).toBe(10);
    expect(axisTop(80, seconds)).toBe(100);
    expect(axisTop(160, seconds)).toBe(200);
    // A format with a decimal shows 2.5 as it is, so 5 stays.
    expect(axisTop(4, oneDecimal)).toBe(5);
    expect(labels(4, oneDecimal)).toEqual(['5', '2.5', '0']);
  });

  it('a money label ("$2.5") is read as its value (ST-A: the money axes say "$")', () => {
    const money = (v: number) => `$${counts(v, Number.isInteger(v) ? 0 : Number.isInteger(v * 10) ? 1 : 2)}`;
    expect(labels(20, money)).toEqual(['$20', '$10', '$0']);
    expect(labels(4, money)).toEqual(['$5', '$2.5', '$0']);
    expect(labels(0.3, money)).toEqual(['$0.5', '$0.25', '$0']);
    // A "$1" for 0.5 would not say its value: the axis picks another top.
    const round = (v: number) => `$${counts(v)}`;
    expect(labels(1, round)).toEqual(['$2', '$1', '$0']);
  });

  it('a label that is no plain number is checked for distinctness only', () => {
    const k = (v: number) => `${counts(v / 1000)}k`;
    expect(axisTop(1800, k)).toBe(2000);
  });
});

// ST-A: the advice line under a chart shows only when its threshold is crossed (chartCrossed, also self-contained).
const crossedFn = /\r?\nfunction chartCrossed\([\s\S]*?\r?\n}\r?\n/.exec(source)?.[0];
// eslint-disable-next-line no-new-func
const chartCrossed = new Function(`${crossedFn}; return chartCrossed;`)() as (kind: string, x: Record<string, unknown>) => string | null;

describe('chartCrossed: the advice threshold of each chart', () => {
  it('the function is found in the client script', () => expect(crossedFn).toBeTruthy());

  it('daily quota: crossed when a day is over it, never without a quota', () => {
    expect(chartCrossed('quota', { days: [1, 2, 3], quota: 5 })).toBeNull();
    expect(chartCrossed('quota', { days: [1, 6, 3], quota: 5 })).toBe('1 day over the daily quota.');
    expect(chartCrossed('quota', { days: [6, 7], quota: 5 })).toBe('2 days over the daily quota.');
    expect(chartCrossed('quota', { days: [6, 7], quota: null })).toBeNull();
  });

  it('shares: fix rounds over 25 %, cache write over 30 %, no share is not crossed', () => {
    expect(chartCrossed('fixShare', { share: 25 })).toBeNull();
    expect(chartCrossed('fixShare', { share: 26 })).toBe('Fix rounds are 26 % of the cost.');
    expect(chartCrossed('fixShare', { share: null })).toBeNull();
    expect(chartCrossed('cacheWrite', { share: 30 })).toBeNull();
    expect(chartCrossed('cacheWrite', { share: 31 })).toBe('Cache write is 31 % of the token cost.');
  });

  it('near the cap: more than 1 in 5 tracks', () => {
    expect(chartCrossed('nearCap', { near: 1, total: 5 })).toBeNull();
    expect(chartCrossed('nearCap', { near: 2, total: 5 })).toBe('2 of 5 tracks near the cap.');
    expect(chartCrossed('nearCap', { near: 0, total: 0 })).toBeNull();
  });

  it('gate wait: the slow wait longer than a typical check (ST-C: plain words, no p50/p95)', () => {
    expect(chartCrossed('gateWait', { waitP95: 40, gateP50: 48 })).toBeNull();
    expect(chartCrossed('gateWait', { waitP95: 50, gateP50: 48 })).toBe('The slow wait (50 s) is longer than a typical check (48 s).');
    expect(chartCrossed('gateWait', { waitP95: 50, gateP50: null })).toBeNull();
  });

  it('queue grows: more added than done in each of the last two weeks', () => {
    const fourteen = (v: number) => Array(14).fill(v);
    expect(chartCrossed('queueGrows', { added: fourteen(2), done: fourteen(1) })).toMatch(/last two weeks/);
    // Only the last week grew: not crossed.
    const added = [...Array(7).fill(0), ...Array(7).fill(3)];
    expect(chartCrossed('queueGrows', { added, done: fourteen(1) })).toBeNull();
    // Too few days to say.
    expect(chartCrossed('queueGrows', { added: [5], done: [0] })).toBeNull();
  });

  it('a kind it does not know is never crossed', () => expect(chartCrossed('other', {})).toBeNull());
});