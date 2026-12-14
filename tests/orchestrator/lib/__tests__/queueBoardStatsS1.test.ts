/* e2e-ok: builds the Statistics chart cards in jsdom (statistics.js, tips.js and the registry evaluated together) */
/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardStatsS1.test.ts: the Statistics chart cards (ST-A, queue-board/board/statistics.js graph() and the builders).
//   - every chart card has one "?" toggletip next to its title, keyed in HELP_TEXTS with the "what to do" text,
//   - the advice line shows only when the card's own threshold is crossed, never on an empty card (the thresholds
//     themselves, chartCrossed, are pure: queueBoardStatsAxis.test.ts),
//   - a chart with no value above zero draws its empty line instead of axes, and the card hides legend and figure,
//   - chart values are a data-tip (tips.js), never a native SVG <title>,
//   - the money axes say "$".
// The board's scripts are not mounted: helptexts.js, tips.js, core.js's el() and statistics.js run alone in jsdom.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT } from './boardClient';

const statSource = readFileSync(join(CLIENT, 'board', 'statistics.js'), 'utf8');
const core = readFileSync(join(CLIENT, 'board', 'core.js'), 'utf8');
const elSource = /\r?\nfunction el\([\s\S]*?\r?\n}\r?\n/.exec(core)?.[0];

type Stats = {
  HELP_TEXTS: Record<string, { tip: string; more?: { text?: string; settings?: string[] } }>;
  graph: (title: string, content: Element, explanation: unknown[], o?: Record<string, unknown>) => HTMLElement;
  barGraph: (o: Record<string, unknown>) => Element;
  lineGraph: (o: Record<string, unknown>) => Element;
  horizontalGraph: (o: Record<string, unknown>) => Element;
  axisMoney: (v: number) => string;
};
let S: Stats;

beforeAll(() => {
  const src = [
    readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
    readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
    elSource,
    statSource,
  ].join('\n');
  // A strict indirect eval keeps its top-level names to itself, so the trailer hands them out.
  (0, eval)(
    `${src}\n;globalThis.__stats = { HELP_TEXTS, graph, barGraph, lineGraph, horizontalGraph, axisMoney };`,
  );
  S = (globalThis as any).__stats;
});

const days = (values: number[]) =>
  values.map((v, i) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, usd: v }));
const costBars = (values: number[]) =>
  S.barGraph({
    rows: days(values),
    series: [{ key: 'usd', css: 's-day' }],
    format: S.axisMoney,
    tipsFor: (r: { day: string; usd: number }) => `${r.day}: ${r.usd}`,
    summary: 'Cost per day',
    empty: 'No cost logged in the last 14 days.',
  });

describe('graph(): one "?" per card, advice only when crossed', () => {
  it('the title carries one toggletip for the card, and the registry holds its advice', () => {
    const card = S.graph('What do the days cost?', costBars([1, 2]), [['s-day', 'Day']], { help: 'stat.chart.costDays' });
    const buttons = card.querySelectorAll('figcaption button[data-toggletip-id]');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('data-toggletip-id')).toBe('stat.chart.costDays');
    expect(buttons[0].getAttribute('aria-label')).toBe('? About What do the days cost?');
    expect(card.querySelector('figcaption .graph-title')!.textContent).toBe('What do the days cost?');
  });

  it('no advice line while the threshold is not crossed; the reason, the advice and its settings when it is', () => {
    const quiet = S.graph('Cost', costBars([1, 2]), [['s-day', 'Day']], { help: 'stat.chart.costDays', crossed: null });
    expect(quiet.querySelector('.graph-advice')).toBeNull();
    expect(quiet.textContent).not.toContain('Does this look bad?');
    const loud = S.graph('Cost', costBars([1, 9]), [['s-day', 'Day']], {
      help: 'stat.chart.costDays',
      crossed: '1 day over the daily quota.',
    });
    const advice = loud.querySelector('.graph-advice')!;
    expect(advice.textContent).toContain('1 day over the daily quota.');
    expect(advice.textContent).toContain(S.HELP_TEXTS['stat.chart.costDays'].more!.text);
    expect([...advice.querySelectorAll('.graph-setting')].map((b) => b.textContent)).toEqual([
      'limits.dailyBudget',
      'limits.nightRun',
    ]);
  });

  it('an empty chart: its line under the title, no axes, legend, figure or advice', () => {
    const content = costBars([0, 0, 0]);
    expect(content.tagName).toBe('P');
    expect(content.textContent).toBe('No cost logged in the last 14 days.');
    const card = S.graph('Cost', content, [['s-day', 'Day']], {
      help: 'stat.chart.costDays',
      inline: '0 % at night.',
      crossed: 'anything',
    });
    expect(card.querySelector('svg')).toBeNull();
    expect(card.querySelector('.explanation')).toBeNull();
    expect(card.querySelector('.graph-remark')).toBeNull();
    expect(card.querySelector('.graph-advice')).toBeNull();
    expect(card.querySelector('figcaption button[data-toggletip-id]')).not.toBeNull();
  });

  it('the line chart and the horizontal bars are empty without a value above zero too', () => {
    const line = S.lineGraph({
      rows: days([0, 0]).map((r) => ({ ...r, p50: 0, p95: 0 })),
      series: [{ key: 'p50', css: 's-p50' }],
      format: (v: number) => `${v} s`,
      tipsFor: () => '',
      summary: '',
      empty: 'No wait.',
    });
    expect(line.textContent).toBe('No wait.');
    const bars = S.horizontalGraph({
      groups: [{ rows: [{ label: '1 track', parts: [{ val: 0, css: 's-gate' }], text: 'no runs', tips: '' }] }],
      max: 1,
      format: (v: number) => `${v} s`,
      summary: '',
    });
    expect(bars.classList.contains('empty')).toBe(true);
  });

  it('chart values are data-tip, never a native <title>', () => {
    const svg = costBars([1, 2]);
    expect(svg.querySelector('title')).toBeNull();
    expect([...svg.querySelectorAll('g[data-tip]')].map((g) => g.getAttribute('data-tip'))).toEqual([
      '2026-12-01: 1',
      '2026-12-02: 2',
    ]);
    expect(statSource).not.toMatch(/s\('title'/);
  });

  it('the money axis says "$"', () => {
    const labels = [...costBars([1, 20]).querySelectorAll('text')].map((t) => t.textContent);
    expect(labels).toEqual(expect.arrayContaining(['$0', '$10', '$20']));
  });
});

describe('the registry holds every chart card', () => {
  it('every help key in statistics.js exists, with a tip and a "what to do" text', () => {
    const keys = [...statSource.matchAll(/help: '(stat\.[A-Za-z.]+)'/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThanOrEqual(11);
    for (const key of keys) {
      expect(S.HELP_TEXTS, key).toHaveProperty([key]);
      expect(S.HELP_TEXTS[key].more?.text, key).toBeTruthy();
    }
  });
});
