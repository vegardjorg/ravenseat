/* e2e-ok: builds the Statistics header, tiles and strip in jsdom (statistics.js, tips.js and the registry evaluated together) */
/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardStatsTop.test.ts: layer 1 of the Statistics tab (ST-B, queue-board/board/statistics.js).
//   - the header has one 7d | 14d | 28d window choice (14d by default, kept in the store) and the price note,
//   - exactly five top tiles in a fixed order, and none of their figures shows again lower on the page,
//   - the Needs attention strip draws nothing when no item fires, one line per item otherwise,
//   - the quota tile without a reading becomes "Focus done by", and the line under the row is then left out,
//   - the tab's one duration form (statDuration).
// The board's scripts are not mounted: helptexts.js, tips.js, core.js's el() and statistics.js run alone in jsdom.
// =============================================================
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT } from './boardClient';

const statSource = readFileSync(join(CLIENT, 'board', 'statistics.js'), 'utf8');
const core = readFileSync(join(CLIENT, 'board', 'core.js'), 'utf8');
const elSource = /\r?\nfunction el\([\s\S]*?\r?\n}\r?\n/.exec(core)?.[0];

/* eslint-disable @typescript-eslint/no-explicit-any */
type Stats = {
  topRow: (d: any) => HTMLElement;
  focusLine: (d: any) => HTMLElement | null;
  attentionStrip: (d: any) => HTMLElement | null;
  attentionItems: (d: any) => { text: string; tab: string }[];
  statHead: () => HTMLElement;
  statDays: () => number;
  setStatDays: (n: number) => void;
  efficiencySectionOf: (d: any) => HTMLElement;
  qualitySectionOf: (d: any) => HTMLElement;
  statDuration: (min: number | null) => string;
  ATTENTION_ITEMS: unknown[];
};
let S: Stats;
const saved = new Map<string, string>();
const calls: string[] = [];

beforeAll(() => {
  const src = [
    readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
    readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
    elSource,
    // core.js's store and state, the Decisions opener and the fetch, as small stand-ins.
    'const store = { getItem: (k) => globalThis.__saved.get(k) ?? null, setItem: (k, v) => globalThis.__saved.set(k, v) };',
    'const t = { stat: { data: { x: 1 }, version: "v1", error: null } };',
    'function openDecisions() { globalThis.__calls.push("decisions"); }',
    'function getStatistics() { globalThis.__calls.push("fetch"); }',
    statSource,
  ].join('\n');
  (globalThis as any).__saved = saved;
  (globalThis as any).__calls = calls;
  (0, eval)(
    `${src}\n;globalThis.__top = { topRow, focusLine, attentionStrip, attentionItems, statHead, statDays, setStatDays, efficiencySectionOf, qualitySectionOf, statDuration, ATTENTION_ITEMS, t };`,
  );
  S = (globalThis as any).__top;
});

beforeEach(() => {
  saved.clear();
  calls.length = 0;
});

const NAMES = ['Cost per merged task', 'Done vs added per day', 'Right first time', 'Open questions', 'Quota'];

/** A full data set: every tile has a figure, nothing fires in the strip. */
const data = (over: Record<string, any> = {}) => ({
  windowDays: 14,
  keyFigures: { inOut: { in: 1.5, out: 2, net: -0.5 } },
  flow: {
    rightFirstTime: { rate_pct: 80, right: 8, merged: 10 },
    firstPass: { rate_pct: 70, first_pass: 7, merged: 10 },
    fixRounds: { per_task: 0.3, started: 3, continuations: 0 },
    mergeConflicts: { per_week: 0, count: 0, files: 0 },
    baseGate: { red: 0, verdicts: 0, red_tips: 0 },
    triage: {},
    pushes: { per_week: 1, count: 2, tasks_per_push: 5 },
  },
  forecast: { enough: true, remaining: 14, expectedCost: 42, p50: { date: '2026-12-22' }, p85: { date: '2026-12-24' }, focus: { name: 'F' } },
  sections: {
    top: {
      costAllIn: { merged: 10, usd: 11.82, total_usd: 118.2, direct_median: 7.5, share_pct: 20, warn: false, warn_pct: 35, previous: 13 },
      waiting: { open: 2, oldest_min: 90, median: 30, answered: 6, warn: false, oldest_warn: false, oldest_warn_min: 1440 },
      quota: { used_pct: 30, elapsed_pct: 40, pace_pct: 75, warn: false },
      fiveHour: { state: 'ok', used_pct: 42 },
      growing: false,
    },
    efficiency: {
      days: 28,
      items: ['costAllIn', 'costDirect', 'firstPass', 'rightFirstTime', 'leadTime', 'overhead'].map((key) => ({
        key,
        label: `Label ${key}`,
        text: `text ${key}`,
        help: 'help',
      })),
    },
    ...over.sections,
  },
  ...over,
});
const tileNames = (d: any) => [...S.topRow(d).querySelectorAll('.tile .tile-name')].map((p) => p.textContent);
const tileText = (d: any, i: number) => (S.topRow(d).querySelectorAll('.tile')[i] as HTMLElement).textContent ?? '';

describe('the header: one 7d | 14d | 28d window choice', () => {
  it('three buttons, 14d pressed by default, and the price note with its own "?"', () => {
    const head = S.statHead();
    const buttons = [...head.querySelectorAll('.stat-window button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['7d', '14d', '28d']);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    expect(head.querySelector('.stat-window')!.getAttribute('role')).toBe('group');
    expect(head.querySelector('.stat-price')!.textContent).toBe('API list price, not your bill');
    expect([...head.querySelectorAll('button[data-toggletip-id]')].map((b) => b.getAttribute('data-toggletip-id'))).toEqual([
      'stat.window',
      'stat.price',
    ]);
  });

  it('a pick is kept in the store, drops the other window\'s figures and fetches again; a bad saved value is 14', () => {
    S.statHead().querySelector<HTMLButtonElement>('button[data-days="7"]')!.click();
    expect(saved.get('queue-board-stat-days')).toBe('7');
    expect(S.statDays()).toBe(7);
    expect((globalThis as any).__top.t.stat).toMatchObject({ data: null, version: null });
    expect(calls).toContain('fetch');
    expect(S.statHead().querySelector('button[aria-pressed="true"]')!.textContent).toBe('7d');
    saved.set('queue-board-stat-days', '30');
    expect(S.statDays()).toBe(14);
  });
});

describe('five top tiles, no figure twice', () => {
  it('exactly five tiles, in the fixed order', () => {
    expect(tileNames(data())).toEqual(NAMES);
  });

  it('five tiles also with no figures at all (an empty queue)', () => {
    expect(tileNames({ windowDays: 14, keyFigures: {}, sections: { top: {} } })).toHaveLength(5);
  });

  it('cost all in with the direct median, the orchestrator share and the trend against the window before', () => {
    const t = tileText(data(), 0);
    expect(t).toContain('$11.82');
    expect(t).toContain('direct median $7.50');
    expect(t).toContain('orchestrator 20 %');
    expect(t).toContain('↓ $13.00 the 14 days before');
  });

  it('done vs added with the arrow; right first time says too few under 5 merged', () => {
    expect(tileText(data(), 1)).toContain('↓ shrinking by 0.5 a day');
    const few = data({ flow: { ...data().flow, rightFirstTime: { rate_pct: 100, right: 3, merged: 3 } } });
    expect(tileText(few, 2)).toContain('too few');
    expect(tileText(few, 2)).not.toContain('100 %');
  });

  it('open questions: count, oldest wait, median answer, and a button to Decisions', () => {
    const tile = S.topRow(data()).querySelectorAll('.tile')[3] as HTMLElement;
    expect(tile.textContent).toContain('oldest waits 1.5 h');
    expect(tile.textContent).toContain('median answer 30 min');
    tile.querySelector<HTMLButtonElement>('.tile-link')!.click();
    expect(calls).toEqual(['decisions']);
  });

  it('the lower sections leave out the rows a tile shows (cost per task, first pass, right first time)', () => {
    const d = data();
    const lower = [S.efficiencySectionOf(d), S.qualitySectionOf(d)].map((x) => x.textContent ?? '').join('\n');
    for (const gone of ['Label costAllIn', 'Label costDirect', 'Label firstPass', 'Label rightFirstTime', 'First pass', 'Right first time'])
      expect(lower, gone).not.toContain(gone);
    // The rows that are not a tile stay.
    expect(lower).toContain('Label leadTime');
    expect(lower).toContain('Fix rounds per task');
    // Efficiency keeps its own window, as a visible chip.
    expect(S.efficiencySectionOf(d).querySelector('.stat-chip')!.textContent).toBe('28d');
  });
});

describe('the Needs attention strip', () => {
  it('renders nothing when no item fires', () => {
    expect(S.attentionItems(data())).toEqual([]);
    expect(S.attentionStrip(data())).toBeNull();
  });

  it('one line per item that fires, each with a link to its sub-tab', () => {
    const top = data().sections.top;
    const d = data({
      sections: {
        top: {
          ...top,
          quota: { ...top.quota, pace_pct: 130, warn: true },
          growing: true,
          waiting: { ...top.waiting, oldest_min: 3000, oldest_warn: true },
          costAllIn: { ...top.costAllIn, share_pct: 40, warn: true },
        },
      },
    });
    const strip = S.attentionStrip(d)!;
    const lines = [...strip.querySelectorAll('li')];
    expect(lines).toHaveLength(4);
    expect(S.ATTENTION_ITEMS).toHaveLength(4);
    expect(lines[0].textContent).toContain('Quota pace 130 %');
    expect(lines[1].textContent).toContain('two weeks running');
    expect(lines[2].textContent).toContain('2.1 d');
    expect(lines[3].textContent).toContain('40 %');
    expect(S.attentionItems(d).map((x) => x.tab)).toEqual(['cost', 'flow', 'decisions', 'cost']);
    lines[2].querySelector('button')!.click();
    expect(calls).toEqual(['decisions']);
  });

  it('only the item that fires', () => {
    const d = data({ sections: { top: { ...data().sections.top, growing: true } } });
    expect(S.attentionStrip(d)!.querySelectorAll('li')).toHaveLength(1);
  });
});

describe('the quota tile without a reading, and the Focus line', () => {
  it('with a reading: the Focus line sits under the row', () => {
    expect(S.focusLine(data())!.textContent).toBe('Focus done by: ~Tue 22 Dec (likely; safe by Thu 24 Dec · 14 tasks · ~$42.00)');
  });

  it('no reading: the fifth tile is Focus done by, and the line is left out (no figure twice)', () => {
    const d = data({ sections: { top: { ...data().sections.top, quota: null, fiveHour: { state: 'empty', line: null } } } });
    expect(tileNames(d)[4]).toBe('Focus done by');
    expect(tileText(d, 4)).toContain('~Tue 22 Dec');
    expect(S.focusLine(d)).toBeNull();
  });
});

describe('one duration form', () => {
  it('under 60 min in minutes, under 48 h in hours, else days', () => {
    expect(S.statDuration(38)).toBe('38 min');
    expect(S.statDuration(96)).toBe('1.6 h');
    expect(S.statDuration(3024)).toBe('2.1 d');
    expect(S.statDuration(null)).toBe('no data');
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
