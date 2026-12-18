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
import { createRequire } from 'module';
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
  // ST-DATA-1: the cost section and the key figures, for the orchestrator part and the 5-hour line.
  costSectionOf: (d: unknown) => HTMLElement;
  topRow: (d: unknown) => HTMLElement;
  // UX-3: the Open in Settings links.
  SETTING_NAMES: Record<string, string>;
  settingButton: (key: string) => HTMLButtonElement | null;
};
let S: Stats;

beforeAll(() => {
  const src = [
    readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
    readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
    elSource,
    // core.js's store, as the board has it (no saved folds): statSection reads it.
    'const store = { getItem: () => null, setItem: () => {} };',
    statSource,
  ].join('\n');
  // A strict indirect eval keeps its top-level names to itself, so the trailer hands them out.
  (0, eval)(
    `${src}\n;globalThis.__stats = { HELP_TEXTS, graph, barGraph, lineGraph, horizontalGraph, axisMoney, costSectionOf, topRow, SETTING_NAMES, settingButton };`,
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
    // UX-3: the buttons carry the name Settings shows, never the raw key.
    expect([...advice.querySelectorAll('.graph-setting')].map((b) => b.textContent)).toEqual([
      'Daily quota (USD)',
      'Night run',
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

// UX-3: every "Open in Settings" link in Statistics (the help texts' more.settings and the advice lines' keys) names a
// setting the gear really shows: a public registry row (lib/settingsRegistry.js CORE) or one an own section of
// board/settings.js covers (OWN_PARTS covers). The button says the row's title, never the raw key; a hidden setting has
// no button at all.
describe('UX-3: the Open in Settings links lead somewhere', () => {
  const R = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
  const settingsSource = readFileSync(join(CLIENT, 'board', 'settings.js'), 'utf8');
  // The own sections' exact keys (covers: (k) => k === '<key>'), the ones a Statistics link may name besides CORE.
  const ownKeys = new Set([...settingsSource.matchAll(/covers: \(k\) => k === '([^']+)'/g)].map((m) => m[1]));
  const shown = (key: string) => R.isPublic(key) || ownKeys.has(key);
  const linked = () => {
    const fromHelp = Object.values(S.HELP_TEXTS).flatMap((e) => e.more?.settings ?? []);
    const fromAdvice = [...statSource.matchAll(/adviceLine\('(?:[^'\\]|\\.)*',\s*\[([^\]]*)\]\)/g)].flatMap((m) =>
      [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]),
    );
    return [...new Set([...fromHelp, ...fromAdvice])];
  };

  it('the own sections were found (the regex still reads settings.js)', () => {
    expect(ownKeys.has('helpers')).toBe(true);
  });

  it('every linked key is a setting Settings shows, with a name, and the name is the row title', () => {
    const keys = linked();
    expect(keys.length).toBeGreaterThanOrEqual(6);
    expect(keys).toEqual(expect.arrayContaining(['helpers', 'gates.quick', 'gates.full']));
    for (const key of keys) {
      expect(shown(key), `${key} is not shown in Settings`).toBe(true);
      expect(S.SETTING_NAMES, key).toHaveProperty([key]);
      expect(S.SETTING_NAMES[key], key).toBe(R.rowFor(key)?.title);
    }
  });

  it('every named setting is shown in Settings, and no name is a raw key', () => {
    for (const [key, name] of Object.entries(S.SETTING_NAMES)) {
      expect(shown(key), key).toBe(true);
      expect(name, key).not.toMatch(/^[A-Za-z]+(\.[A-Za-z0-9]+)+$/);
      expect(name, key).not.toBe(key);
    }
  });

  it('a button shows the name; a hidden setting such as loadGuard.allSlotsFreeMemoryPct gets no button', () => {
    const b = S.settingButton('limits.maxConcurrent')!;
    expect(b.textContent).toBe('Concurrent tracks');
    expect(b.getAttribute('aria-label')).toBe('Open Concurrent tracks in Settings');
    for (const hidden of ['loadGuard.allSlotsFreeMemoryPct', 'maxFixRounds', 'gates.flakyRerun', 'notify.afterMin', 'reviewers']) {
      expect(R.isPublic(hidden), hidden).toBe(false);
      expect(S.settingButton(hidden), hidden).toBeNull();
    }
  });

  it('the toggletip of a chart lists only shown settings, by name', () => {
    const button = S.graph('Machine', costBars([1, 2]), [], { help: 'stat.chart.machine' }).querySelector('button[data-toggletip-id]') as HTMLButtonElement;
    document.body.append(button);
    button.click();
    const popup = document.getElementById(button.getAttribute('aria-controls')!)!;
    expect([...popup.querySelectorAll('.graph-setting')].map((x) => x.textContent)).toEqual(['Concurrent tracks']);
    button.click();
    button.remove();
  });
});

// ST-DATA-1: the cost per day chart stacks the orchestrator's own part (s-review) with its legend entry, left out without
// a reading; the orchestrator note is visible text; "days over the daily quota" counts the bars' total; the 5-hour
// window line shows in the quota tile and the "no reading" tile, and not without a reading.
/* eslint-disable @typescript-eslint/no-explicit-any */
const costData = (orchestrator: (number | null)[], orchestratorDays: Record<string, unknown>, dailyBudget: number | null = null) => ({
  windowDays: 14,
  nightWindow: '23-06',
  keyFigures: { dailyBudget },
  costPerDay: orchestrator.map((o, i) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, usd: 3, night: 1, orchestrator: o })),
  orchestratorDays,
});
const costCard = (d: any) => S.costSectionOf(d).querySelector('figure.graph') as HTMLElement;
const legend = (card: HTMLElement) => [...card.querySelectorAll('.explanation li')].map((li) => li.textContent);

describe('ST-DATA-1: the cost per day chart with the orchestrator part', () => {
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

// ST-B: the tile is "Quota" (5h % and 7d % with the pace); with no reading at all it becomes "Focus done by".
describe('ST-DATA-1 / ST-B: the 5-hour window in the quota tile', () => {
  const tiles = (top: Record<string, unknown>, keyFigures: Record<string, unknown> = {}) =>
    [...S.topRow({ keyFigures, windowDays: 14, sections: { top } }).querySelectorAll('.tile')].map((t) => t.textContent ?? '');
  const quotaTile = (all: string[]) => all[4];
  const five = { state: 'ok', used_pct: 42, line: '5-hour window 42 %' };

  it('shows next to the weekly quota, with the pace', () => {
    const t = quotaTile(tiles({ quota: { used_pct: 30, elapsed_pct: 40, pace_pct: 75, warn: false }, fiveHour: five }));
    expect(t.startsWith('Quota')).toBe(true);
    expect(t).toContain('42 % 5h · 30 % 7d');
    expect(t).toContain('pace 75 %');
  });

  it('shows alone when there is no 7-day reading', () => {
    const t = quotaTile(tiles({ quota: null, fiveHour: five }));
    expect(t).toContain('42 % 5h');
    expect(t).toContain('no 7-day reading yet');
  });

  it('no reading at all: the tile becomes Focus done by, without a 5h figure', () => {
    const t = quotaTile(tiles({ quota: null, fiveHour: { state: 'empty', line: null } }));
    expect(t).toContain('done by');
    expect(t).not.toContain('5h');
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
