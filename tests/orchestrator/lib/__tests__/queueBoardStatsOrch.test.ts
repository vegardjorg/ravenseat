/* e2e-ok: builds the Statistics cost card and key figures in jsdom (statistics.js, tips.js and the registry evaluated together) */
/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardStatsOrch.test.ts: the board's rendering of the ST-DATA-1 figures (queue-board/board/statistics.js).
//
// Locks: the cost per day chart stacks the orchestrator's own part as a third series (s-review) with its legend entry,
// and leaves the entry out when there is no orchestrator reading; the orchestrator note (too few days, error) is
// visible text, not only the chart's aria-label; "days over the daily quota" counts the same total as the bars; the
// 5-hour window line shows in the quota tile, in the "no reading" tile, and not at all without a reading.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT } from './boardClient';

const core = readFileSync(join(CLIENT, 'board', 'core.js'), 'utf8');
const elSource = /\r?\nfunction el\([\s\S]*?\r?\n}\r?\n/.exec(core)?.[0];

/* eslint-disable @typescript-eslint/no-explicit-any */
let S: { costSectionOf: (d: any) => HTMLElement; topRow: (d: any) => HTMLElement };

beforeAll(() => {
  const src = [
    readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
    readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
    elSource,
    // core.js's store, as the board has it (no saved folds).
    'const store = { getItem: () => null, setItem: () => {} };',
    readFileSync(join(CLIENT, 'board', 'statistics.js'), 'utf8'),
  ].join('\n');
  (0, eval)(`${src}\n;globalThis.__statsOrch = { costSectionOf, topRow };`);
  S = (globalThis as any).__statsOrch;
});

const costData = (orchestrator: (number | null)[], orchestratorDays: Record<string, unknown>, dailyBudget: number | null = null) => ({
  windowDays: 14,
  nightWindow: '23-06',
  keyFigures: { dailyBudget },
  costPerDay: orchestrator.map((o, i) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, usd: 3, night: 1, orchestrator: o })),
  orchestratorDays,
});
const costCard = (d: any) => S.costSectionOf(d).querySelector('figure.graph') as HTMLElement;
const legend = (card: HTMLElement) => [...card.querySelectorAll('.explanation li')].map((li) => li.textContent);

describe('the cost per day chart with the orchestrator part', () => {
  it('a day with orchestrator 2 stacks an s-review bar, with the "Orchestrator" legend entry', () => {
    const card = costCard(costData([2, null], { state: 'ok', days: 2, note: null }));
    expect(card.querySelectorAll('svg rect.s-review')).toHaveLength(1);
    expect(legend(card)).toContain('Orchestrator');
    expect(card.querySelector('svg')!.getAttribute('aria-label')).toContain('orchestrator $2.00');
  });

  it('no orchestrator reading (empty): no series and no legend entry; the note is visible text', () => {
    const note = 'Orchestrator cost: no session usage logged yet.';
    const card = costCard(costData([null, null], { state: 'empty', days: 0, note }));
    expect(card.querySelector('svg rect.s-review')).toBeNull();
    expect(legend(card)).not.toContain('Orchestrator');
    expect(card.querySelector('.graph-remark')!.textContent).toBe(`33 % at night. ${note}`);
  });

  it('too few days: the note shows next to the night share, not only in the aria-label', () => {
    const note = 'Orchestrator cost: measured on 1 day(s) only.';
    const card = costCard(costData([2, null], { state: 'too-few', days: 1, note }));
    expect(card.querySelector('.graph-remark')!.textContent).toContain(note);
    expect(legend(card)).toContain('Orchestrator');
  });

  it('"days over the daily quota" counts the bars: subagents 3 + orchestrator 2 is over a quota of 4', () => {
    const card = costCard(costData([2, null], { state: 'ok', days: 2, note: null }, 4));
    expect(card.querySelector('.graph-advice')!.textContent).toContain('1 day over the daily quota.');
  });
});

describe('the 5-hour window in the quota tile', () => {
  const tiles = (top: Record<string, unknown>, keyFigures: Record<string, unknown> = {}) =>
    [...S.topRow({ keyFigures, windowDays: 14, sections: { top } }).querySelectorAll('.tile')].map((t) => t.textContent ?? '');
  const quotaTile = (all: string[]) => all.find((t) => t.includes('Weekly quota') || t.includes('Usage today'))!;
  const five = { state: 'ok', line: '5-hour window 42 %' };

  it('shows next to the weekly quota', () => {
    const t = quotaTile(tiles({ quota: { used_pct: 30, elapsed_pct: 40, pace_pct: 75, warn: false }, fiveHour: five }));
    expect(t).toContain('30 % used');
    expect(t).toContain('5-hour window 42 %');
  });

  it('shows in the "no reading" tile when there is no 7-day reading', () => {
    const t = quotaTile(tiles({ quota: null, fiveHour: five }));
    expect(t).toContain('no reading');
    expect(t).toContain('5-hour window 42 %');
  });

  it('no 5-hour reading: no line', () => {
    const t = quotaTile(tiles({ quota: null, fiveHour: { state: 'empty', line: null } }));
    expect(t).not.toContain('5-hour');
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
