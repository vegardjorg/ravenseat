// =============================================================
// queueBoardStatsTabs.test.ts: the pure parts of the Statistics sub-tabs (ST-C, queue-board/board/statistics.js).
//   - figureRowsShown: a row resting on a zero denominator is hidden, a rate over fewer than 5 says too few,
//   - estimateWords: actual against estimate in plain words (no ratio jargon),
//   - the four tabs in their order (Cost and tokens first) and the saved key, read from the source,
//   - every card help key exists in helptexts.js.
// A unit file: the functions are self-contained and run alone. The tablist, the folds and the figures in the DOM
// (keyboard, a chosen tab over a refresh, closed folds, no figure twice) are in queueBoardStatsS1.test.ts, which
// already runs in jsdom.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const board = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = readFileSync(join(board, 'statistics.js'), 'utf8');
const helpSource = readFileSync(join(board, 'helptexts.js'), 'utf8');
const fnNamed = (name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
// eslint-disable-next-line no-new-func
const figureRowsShown = new Function(`${fnNamed('figureRowsShown')}; return figureRowsShown;`)() as (rows: unknown, min?: number) => Record<string, unknown>[];
// eslint-disable-next-line no-new-func
const estimateWords = new Function(`${fnNamed('estimateWords')}; return estimateWords;`)() as (ratio: unknown) => string | null;

describe('figureRowsShown: zero denominators hidden, too few under 5', () => {
  it('a row resting on 0 is left out; one without a denominator stays', () => {
    const rows = figureRowsShown([
      { name: 'a', value: '1', of: 0 },
      { name: 'b', value: '2' },
      { name: 'c', value: '3', of: 7, rate: true },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['b', 'c']);
    expect(rows[1].value).toBe('3');
  });

  it('a rate over 1 to 4 says too few with the count; 5 shows the rate; a count (no rate) keeps its number', () => {
    for (const of of [1, 4]) {
      const [r] = figureRowsShown([{ name: 'rate', value: '50 %', of, rate: true }]);
      expect(r.value).toBe('too few');
      expect(r.detail).toBe(`${of} so far, a rate needs 5`);
    }
    expect(figureRowsShown([{ name: 'rate', value: '50 %', of: 5, rate: true }])[0].value).toBe('50 %');
    expect(figureRowsShown([{ name: 'count', value: '2', of: 3 }])[0].value).toBe('2');
    expect(figureRowsShown(null)).toEqual([]);
  });
});

describe('estimateWords: actual against estimate in plain words', () => {
  it('under, over, as estimated, and nothing without a ratio', () => {
    expect(estimateWords(0.92)).toBe('8 % under estimate');
    expect(estimateWords(1.1)).toBe('10 % over estimate');
    expect(estimateWords(1.001)).toBe('as estimated');
    expect(estimateWords(null)).toBeNull();
    expect(estimateWords('x')).toBeNull();
  });
});

// ST-C-WINDOW-1: blockerTable and guardTable with a stub `el` (a plain tree), so their titles are read without a DOM.
type Node = { tag: string; attrs: Record<string, unknown> | null; kids: unknown[] };
const stubEl = (tag: string, attrs: Record<string, unknown> | null, ...kids: unknown[]): Node => ({ tag, attrs, kids: kids.flat() });
const textOf = (n: unknown): string =>
  n && typeof n === 'object' ? [String((n as Node).attrs?.text ?? ''), ...(n as Node).kids.map(textOf)].join(' ') : '';
const titleOf = (n: Node) => textOf((n.kids as Node[]).find((k) => k?.tag === 'h4')).trim();
// eslint-disable-next-line no-new-func
const tables = new Function(
  'el',
  'counts',
  'statDuration',
  'metricsTableOf',
  `${fnNamed('windowDaysOf')}; ${fnNamed('blockerTable')}; ${fnNamed('guardTable')}; return { blockerTable, guardTable };`,
)(stubEl, String, String, () => stubEl('table', null)) as {
  blockerTable: (rows: unknown, days?: unknown) => Node;
  guardTable: (g: unknown, days?: unknown) => Node;
};

describe('Blockers and Guard decisions follow the page window (ST-C-WINDOW-1)', () => {
  const DAY = 86_400_000;
  const now = Date.parse('2026-12-18T12:00:00Z');
  const ago = (d: number) => new Date(now - d * DAY).toISOString();
  const queue = {
    tasks: [
      { id: 'A', status: 'running', blocks: [{ code: 'owner', from: ago(2), to: ago(1) }] },
      { id: 'B', status: 'running', blocks: [{ code: 'owner', from: ago(20), to: ago(19) }] },
    ],
  };
  const guardRows = [
    { time: ago(1), event: 'guard-deny', track: 'T1', rule: 'r1' },
    { time: ago(20), event: 'guard-ask', track: 'T1', rule: 'r2' },
  ];

  it('the data side counts over the window it is given: 30 days counts more than 7 on the same data', async () => {
    const { windowedBlockersAndGuards } = await import(
      join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'data', 'statistics.mjs')
    );
    const week = windowedBlockersAndGuards(queue, guardRows, { now, windowDays: 7 });
    const month = windowedBlockersAndGuards(queue, guardRows, { now, windowDays: 30 });
    expect(week.blockers.map((r: { code: string; count: number }) => `${r.code}=${r.count}`)).toEqual(['owner=1']);
    expect(month.blockers.map((r: { code: string; count: number }) => `${r.code}=${r.count}`)).toEqual(['owner=2']);
    expect(week.guards.total).toEqual({ deny: 1, ask: 0 });
    expect(month.guards.total).toEqual({ deny: 1, ask: 1 });
    // The shapes the board reads are unchanged.
    expect(Array.isArray(month.guards.byTrack)).toBe(true);
    expect(Array.isArray(month.guards.overrides)).toBe(true);
  });

  it('both card titles and empty lines name the chosen window, never a fixed 7 days', () => {
    for (const days of [14, 28, 30]) {
      const b = tables.blockerTable([], days);
      const g = tables.guardTable({ byTrack: [], overrides: [] }, days);
      expect(titleOf(b)).toBe(`Blockers last ${days} days`);
      expect(titleOf(g)).toBe(`Guard decisions last ${days} days`);
      expect(textOf(b) + textOf(g)).not.toContain('7 days');
    }
    expect(titleOf(tables.blockerTable([{ code: 'owner', count: 1, ms: 60_000, open: 0 }], 7))).toBe('Blockers last 7 days');
    expect(titleOf(tables.guardTable(null, undefined))).toBe('Guard decisions last 14 days');
  });
});

describe('the four tabs and their help', () => {
  it('Cost and tokens first, then Flow, Quality, Machine; the choice is saved under one store key', () => {
    const block = /const STAT_TABS = Object\.freeze\(\[([\s\S]*?)\]\);/.exec(source)?.[1] ?? '';
    expect([...block.matchAll(/\{\s*key: '([a-z]+)', label: '([^']+)'/g)].map((m) => `${m[1]}=${m[2]}`)).toEqual([
      'cost=Cost and tokens',
      'flow=Flow and speed',
      'quality=Quality and autonomy',
      'machine=Machine and health',
    ]);
    expect(source).toContain("const STAT_TAB_KEY = 'queue-board-stat-tab';");
  });

  it('every card "?" names a help text in helptexts.js; the removed cache expiry chart left no key behind', () => {
    const keys = [...new Set([...source.matchAll(/'(stat\.card\.[A-Za-z]+)'/g)].map((m) => m[1]))];
    expect(keys.sort()).toEqual(['stat.card.autonomy', 'stat.card.delivery', 'stat.card.gates', 'stat.card.models', 'stat.card.reviewers']);
    for (const k of keys) expect(helpSource, k).toContain(`'${k}': {`);
    expect(helpSource).not.toContain('stat.chart.cacheExpiry');
  });
});
