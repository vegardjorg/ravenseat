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
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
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
  attentionStrip: (d: unknown) => HTMLElement;
  // UX-3: the Open in Settings links.
  SETTING_NAMES: Record<string, string>;
  settingButton: (key: string) => HTMLButtonElement | null;
};
let S: Stats;

beforeAll(() => {
  // jsdom has no CSS.escape (the same stand-in as boardClient.ts).
  (window as any).CSS = { escape: (s: unknown) => String(s).replace(/["\\]/g, '\\$&') };
  const src = [
    readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
    readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
    elSource,
    // core.js's store, as the board has it (no saved folds): statSection reads it.
    'const store = { getItem: () => null, setItem: () => {} };',
    // core.js's board state: the document toggle listener reads its view (ST-C's folds fire toggle events here).
    "const t = { view: 'board' };",
    statSource,
  ].join('\n');
  // A strict indirect eval keeps its top-level names to itself, so the trailer hands them out.
  (0, eval)(
    `${src}\n;globalThis.__stats = { HELP_TEXTS, graph, barGraph, lineGraph, horizontalGraph, axisMoney, costSectionOf, topRow, attentionStrip, SETTING_NAMES, settingButton };`,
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

// The same row with a stub `el` is in queueBoardStatsCompact.test.ts (a unit file); here the real button is pressed.
describe('Needs attention: "+N more" pressed', () => {
  it('a press shows the rest, a redraw keeps it, a second press folds it again', () => {
    const top = {
      costAllIn: { merged: 10, usd: 11.82, total_usd: 118.2, direct_median: 7.5, share_pct: 40, warn: true, warn_pct: 35, previous: 13 },
      waiting: { open: 2, oldest_min: 3000, median: 30, answered: 6, warn: false, oldest_warn: true, oldest_warn_min: 1440 },
      quota: { used_pct: 30, elapsed_pct: 40, pace_pct: 130, warn: true },
      fiveHour: { state: 'ok', used_pct: 42 },
      growing: true,
    };
    const draw = () => S.attentionStrip({ windowDays: 14, keyFigures: { inOut: { in: 1.5, out: 2, net: -0.5 } }, sections: { top } });
    const seen = (strip: HTMLElement) => [...strip.querySelectorAll<HTMLElement>('li:not(.stat-attention-rest)')].map((c) => !c.hidden);
    const strip = draw();
    const more = strip.querySelector<HTMLButtonElement>('.stat-attention-more')!;
    expect(seen(strip)).toEqual([true, true, true, false]);
    more.click();
    expect(seen(strip)).toEqual([true, true, true, true]);
    expect([more.getAttribute('aria-expanded'), more.textContent, strip.classList.contains('is-all')]).toEqual(['true', 'Show less', true]);
    // The row of the next poll is open too (it wraps: .is-all).
    expect(seen(draw())).toEqual([true, true, true, true]);
    expect(draw().classList.contains('is-all')).toBe(true);
    more.click();
    expect(seen(strip)).toEqual([true, true, true, false]);
    expect([more.getAttribute('aria-expanded'), more.textContent, strip.classList.contains('is-all')]).toEqual(['false', '+1 more', false]);
    expect(seen(draw())).toEqual([true, true, true, false]);
  });
});

// One page of "Earlier decisions" with core.js's own el(); the room around it is in queueBoardDecideRefresh.test.ts. It is
// here because queueBoardDecideTidy.test.ts is a unit file (no DOM).
describe('earlierBody (board/decide.js): the rows and the pager', () => {
  const decide = readFileSync(join(CLIENT, 'board', 'decide.js'), 'utf8');
  const fnOf = (src: string, name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(src)?.[0];
  type Row = { id: string; at: string | null; question: string | null; answer: string | null; by: string | null; said: string | null };
  // eslint-disable-next-line no-new-func
  const earlierBody = new Function(
    'document',
    [
      elSource,
      fnOf(statSource, 'guardPageOf'),
      fnOf(decide, 'earlierMatch'),
      /\r?\nconst earlierDate = .*/.exec(decide)![0],
      fnOf(decide, 'earlierBody'),
      'return earlierBody;',
    ].join('\n'),
  )(document) as (rows: Row[], query: string, page: number, go: (p: number) => void) => { page: number; nodes: HTMLElement[] };
  const row = (over: Partial<Row> = {}): Row => ({ id: 'Q-1', at: '2026-12-01T10:00:00Z', question: 'Which vendor?', answer: 'B', by: 'owner', said: null, ...over });
  const draw = (rows: Row[], page = 1, go: (p: number) => void = () => {}) => {
    const box = document.createElement('div');
    box.append(...earlierBody(rows, '', page, go).nodes);
    return box;
  };

  it('the hover text is the owner line, else who answered, else nothing', () => {
    const title = (over: Partial<Row>) => draw([row(over)]).querySelector('li')!.getAttribute('title');
    expect(title({ said: 'yes, B' })).toBe('Owner: yes, B');
    expect(title({})).toBe('By owner');
    expect(title({ by: null })).toBeNull();
  });

  it('an archived question and a row without a date say so', () => {
    const words = [...draw([row({ question: null, at: null })]).querySelectorAll('li span')].map((x) => x.textContent);
    expect(words).toEqual(['?', 'Q-1', '(question archived)', 'Answer: B']);
  });

  it('Previous is off on the first page and turns one page back on the second; one page has no pager', () => {
    const rows = Array.from({ length: 11 }, (_, i) => row({ id: `Q-${i}` }));
    const turned: number[] = [];
    const button = (box: HTMLElement, name: string) => box.querySelector<HTMLButtonElement>(`[data-focus="earlier-${name}"]`)!;
    const first = draw(rows);
    expect([button(first, 'prev').disabled, button(first, 'next').disabled]).toEqual([true, false]);
    const second = draw(rows, 2, (p) => turned.push(p));
    expect([button(second, 'prev').disabled, button(second, 'next').disabled]).toEqual([false, true]);
    button(second, 'prev').click();
    expect(turned).toEqual([1]);
    expect(button(draw(rows.slice(0, 10)), 'prev')).toBeNull();
  });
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
    // The whole list, so a chart that drops out unnoticed is red here; a new or removed chart changes it on purpose.
    expect([...new Set(keys)].filter((k) => k.startsWith('stat.chart.')).sort()).toEqual(
      ['concurrency', 'context', 'costDays', 'costPerMergedDay', 'costPhases', 'dialogNights', 'gateWait', 'machine', 'queue', 'taskTime', 'tokens'].map((k) => `stat.chart.${k}`),
    );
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

// ST-DATA-1: the cost per day chart stacks the orchestrator's own part (s-orchestrator) with its legend entry, left out
// without bars; the orchestrator note is visible text; "days over the daily quota" counts the bars' total; the 5-hour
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
  it('a day with orchestrator 2 stacks an s-orchestrator bar, with the "Orchestrator" legend entry', () => {
    const card = costCard(costData([2, null], { state: 'ok', days: 2, note: null }));
    expect(card.querySelectorAll('svg rect.s-orchestrator')).toHaveLength(1);
    // cicd-RV75 (design#2 L2): not the moss of "Review" in the phase chart of the same tab.
    expect(card.querySelector('svg rect.s-review')).toBeNull();
    expect(legend(card)).toContain('Orchestrator');
    expect(card.querySelector('svg')!.getAttribute('aria-label')).toContain('orchestrator $2.00');
  });

  it('no orchestrator reading (empty): no series and no legend entry; the note is visible text', () => {
    const note = 'Orchestrator cost: no session usage logged yet.';
    const card = costCard(costData([null, null], { state: 'empty', days: 0, note }));
    expect(card.querySelector('svg rect.s-orchestrator')).toBeNull();
    expect(legend(card)).not.toContain('Orchestrator');
    expect(card.querySelector('.graph-remark')!.textContent).toBe(`33 % at night. ${note}`);
    expect(card.querySelector('svg')!.getAttribute('aria-label')).toContain(note);
  });

  // cicd-RV75 (design#3 L1, tests#3 L2): a reading that failed draws no orchestrator bars, so no legend entry either;
  // the note says why.
  it('a failed orchestrator reading (error): no bars, no legend entry, the note is visible', () => {
    const note = 'Orchestrator cost: the session log could not be read.';
    const card = costCard(costData([null, null], { state: 'error', days: 0, note }));
    expect(card.querySelector('svg rect.s-orchestrator')).toBeNull();
    expect(legend(card)).not.toContain('Orchestrator');
    expect(card.querySelector('.graph-remark')!.textContent).toContain(note);
  });

  // cicd-RV75 (design#2 L1, gap#2 L1): tasks of a client that reports no token use are left out of the cost figures,
  // and the card says so in one visible line.
  it('the not-measured line shows under the cost per day chart, and nothing without one', () => {
    const line = 'Not measured: 2 task(s) ran in a client that reports no token use (codex 2).';
    const withLine = costCard({ ...costData([2, null], { state: 'ok', days: 2, note: null }), notMeasured: { count: 2, line } });
    expect(withLine.querySelector('.graph-remark')!.textContent).toContain(line);
    expect(withLine.querySelector('svg')!.getAttribute('aria-label')).toContain(line);
    const without = costCard({ ...costData([2, null], { state: 'ok', days: 2, note: null }), notMeasured: { count: 0, line: null } });
    expect(without.querySelector('.graph-remark')!.textContent).toBe('33 % at night.');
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

  // example-RV37: the chart of cost per merged task per day (BOARD-COST-PER-MERGE-DAY-1), drawn.
  it('cost per merged task per day comes right after it: a bar on a merge day, "no merge" on a day with only cost', () => {
    const d = {
      ...costData([null, null, null], { state: 'ok', days: 2, note: null }),
      costPerMergedDay: [
        { day: '2026-12-01', cost: 6, merged: 2, perTask: 3, noMerge: false },
        { day: '2026-12-02', cost: 4, merged: 0, perTask: null, noMerge: true },
        { day: '2026-12-03', cost: 0, merged: 0, perTask: null, noMerge: false },
      ],
    };
    const figures = [...S.costSectionOf(d).querySelectorAll('figure.graph')] as HTMLElement[];
    expect(figures.slice(0, 2).map((f) => f.getAttribute('data-help'))).toEqual(['stat.chart.costDays', 'stat.chart.costPerMergedDay']);
    const card = figures[1];
    expect(card.querySelectorAll('svg rect.s-day')).toHaveLength(1);
    expect([...card.querySelectorAll('svg text')].filter((x) => x.textContent === 'no merge')).toHaveLength(1);
    const tips = [...card.querySelectorAll('[data-tip]')].map((x) => x.getAttribute('data-tip')!);
    expect(tips.some((x) => x.endsWith('$3.00 per merged task (cost $6.00, 2 merged)'))).toBe(true);
    expect(tips.some((x) => x.endsWith(': no merge (cost $4.00)'))).toBe(true);
    expect(tips.some((x) => x.endsWith(': no cost, no merge'))).toBe(true);
    expect(card.querySelector('.graph-remark')!.textContent).toBe('1 day with cost and no merge.');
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

  // cicd-RV75 (ST-DATA-1 tests#3 L1): the old "Usage today" branch with withFive(null) is now quotaTile; a 7-day reading
  // with no 5-hour reading (null, or a failed one) shows the 7-day figure alone, with no 5h part.
  it('a 7-day reading with fiveHour null or failed: the weekly figure alone, no 5h part', () => {
    const quota = { used_pct: 30, elapsed_pct: 40, pace_pct: 75, warn: false };
    // A failed reading that still carries a number (review KS-S53 tests#3 L1): only state 'ok' shows the 5h part.
    for (const fiveHour of [null, { state: 'error', used_pct: null, line: null }, { state: 'error', used_pct: 42, line: null }]) {
      const t = quotaTile(tiles({ quota, fiveHour }));
      expect(t.startsWith('Quota')).toBe(true);
      expect(t).toContain('30 % 7d');
      expect(t).not.toContain('5h');
    }
  });
});

// =============================================================
// ST-C: the Statistics tab's layers 2 and 3 in the DOM (here, not in a file of its own, so the E2E file count holds;
// the pure parts are in the unit file queueBoardStatsUnit.test.ts):
//   - below the tiles four sub-tabs form a keyboard-usable tablist, Cost and tokens first; the chosen tab survives a
//     redraw (it is kept in the store), and a Needs attention link opens its tab,
//   - every deep-dive block is a closed fold, and no figure name shows twice on the page,
//   - a zero-denominator row is hidden and a rate over fewer than 5 says too few,
//   - the empty and error states.
// Its own evaluation: a store that keeps values, the board state t, and a11y.js as window.QueueA11y.
// =============================================================
describe('ST-C: the four sub-tabs, their folds and figures', () => {
  const saved = new Map<string, string>();
  let T: Record<string, any>;

  beforeAll(() => {
    (window as any).QueueA11y = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/queue-board/a11y.js');
    (globalThis as any).__stcStore = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) };
    const src = [
      readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
      readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
      elSource,
      'const store = globalThis.__stcStore;',
      "const t = { view: 'statistics', stat: { data: null, version: 'v1', error: null } };",
      // core.js's main (STATS-INSTANT-1: drawStatistics draws into it).
      "const main = document.createElement('main');",
      statSource,
    ].join('\n');
    (0, eval)(
      `${src}\n;globalThis.__stcTabs = { HELP_TEXTS, statTabList, lowerSections, topRow, openStatTab, chooseStatTab, refocusTab, qualitySectionOf, machineSectionOf, efficiencySectionOf, waitsBlock, deliveryCard, stepsTable, stopsCard, drawStatistics, attentionStrip, statFocusLine, costSectionOf, flowSectionOf, autonomyCard, canRunCell, fixesLinked, stageName, reviewerChart, t, main };`,
    );
    T =(globalThis as any).__stcTabs;
  });

  beforeEach(() => {
    saved.clear();
    document.body.innerHTML = '';
  });

  const items = ['costAllIn', 'costDirect', 'firstPass', 'rightFirstTime', 'leadTime', 'overhead', 'interventions', 'reviewerHit', 'split', 'unlinked'];
  const LABELS: Record<string, string> = {
    costAllIn: 'Cost per accepted task, all in',
    costDirect: 'Cost per accepted task, direct (median)',
    firstPass: 'First-pass acceptance',
    rightFirstTime: 'Right first time',
    leadTime: 'Lead time',
    overhead: 'Orchestration overhead',
    interventions: 'Owner interventions per task',
    reviewerHit: 'Reviewer hit rate',
    split: 'Build / review / fix',
    unlinked: 'Unlinked cost',
  };

  /** A full data set: every tab has its cards and every fold has something in it. */
  const data = (over: Record<string, any> = {}): any => ({
    windowDays: 14,
    nightWindow: '23-06',
    keyFigures: {
      dailyBudget: null,
      inOut: { in: 1.5, out: 2, net: -0.5 },
      cycleMedian: 17,
      cycleCount: 12,
      accuracy: 0.92,
      costPerMerged: { source: 'time-log', parts: { merged: 10, cancelled: 1, open: 2, unattributed: 3 } },
    },
    costPerDay: [
      { day: '2026-12-01', usd: 3, night: 1, orchestrator: 1 },
      { day: '2026-12-02', usd: 2, night: 0, orchestrator: null },
    ],
    orchestratorDays: { state: 'ok', days: 2, note: null },
    donePerDay: [
      { day: '2026-12-01', K: 1, D: 0, 'D+': 0, U: 0, sum: 1 },
      { day: '2026-12-02', K: 0, D: 1, 'D+': 0, U: 0, sum: 1 },
    ],
    inOutPerDay: [{ in: 1 }, { in: 2 }],
    perClass: [{ class: 'K', count: 3, work: { median: 10 }, review: { median: 5 }, estimateAverage: 20 }],
    excluded: { class: 0 },
    blockers: [{ code: 'WAIT', count: 2, open: 1, ms: 600_000 }],
    guards: { byTrack: [{ track: 'A', deny: 1, ask: 0, rules: ['r1'] }], overrides: [] },
    prompts: { days: 14, prompts: 0, work_hours: 3 },
    dialogNights: { perNight: [{ night: '2026-12-01', minutes: 0, waits: 0, alerted: 0 }], waits: 0, minutes: 0, alerted: 0, nightWindow: '23-06' },
    metrics: {
      agents: 3,
      perModel: [{ model: 'claude-new', family: 'opus-5-5', known: false, usd: 4, turns: 10, share: 100 }],
      tools: [{ name: 'Bash', calls: 10, errors: 2, errorRate: 20 }],
      apiErrors: { rate_limit: 1, overloaded: 0, other: 0 },
      killed: 1,
      time: { rowsWithActive: 0 },
    },
    stuckWeeks: { '2026-W49': { delivered: 2 } },
    flow: {
      rightFirstTime: { rate_pct: 80, right: 8, merged: 10, defects_per_10: 1, defects: 1, interventions_per_10: 2, interventions: 2, interventions_known: 10, reasons: { fix_round: 2 }, byClass: [{ class: 'K', merged: 10, right: 8, fix_rounds: 3 }] },
      firstPass: { rate_pct: 70, first_pass: 7, merged: 10 },
      fixRounds: { per_task: 0.3, started: 3, continuations: 0 },
      mergeConflicts: { per_week: 1, count: 1, files: 2 },
      baseGate: { red: 1, verdicts: 6, red_tips: 1 },
      triage: {},
      pushes: { per_week: 1, count: 2, tasks_per_push: 5 },
      autonomy: {
        verified: 8,
        verified_per_intervention: 4,
        longest_stretch_h: 6,
        corrected: { without_owner: 3, total: 4, fix_rounds: { without_owner: 2, total: 3 }, done_when: { without_owner: 1, total: 1 }, base_fix: { without_owner: 0, total: 0 } },
      },
      reviewers: { rows: [{ type: 'security', runs: 6, with_findings: 2, fixes: 1, dismissed: 0 }, { type: 'idle', runs: 0, with_findings: 0, fixes: 0, dismissed: 0 }], attributed: 1, fix_rounds: 3, hints: [] },
      gatesTwice: { merges: 4, ran_again: 1, text: 'One merge ran its gates again.', meaning: '' },
    },
    forecast: null,
    sections: {
      top: {
        costAllIn: { merged: 10, usd: 11.82, total_usd: 118.2, direct_median: 7.5, share_pct: 20, warn: false, warn_pct: 35, previous: 13 },
        waiting: { open: 2, oldest_min: 90, median: 30, warn: false, oldest_warn: false, oldest_warn_min: 1440 },
        quota: { used_pct: 30, elapsed_pct: 40, pace_pct: 75, warn: false },
        fiveHour: { state: 'ok', used_pct: 42 },
        growing: false,
      },
      cost: {
        phases: [{ class: 'K', tasks: 2, build: 1, review: 0.5, fix: 0.2 }],
        fixShare: 12,
        tokenMix: [{ day: '2026-12-01', input: 1, output: 1, cache_read: 0.2, cache_write: 0.3 }],
        cacheWriteShare: 12,
        cacheExpiry: [{ day: '2026-12-01', count: 2, usd: 0.5 }],
        context: { points: [{ track: 'A', end: 100_000 }], cap: 300_000, near: 0, source: 'default', compactions: 1 },
        expensive: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map((id, i) => ({ id, class: 'K', usd: 10 - i, fix_rounds: 0, context_max: 0 })),
      },
      quality: {
        findings: { sources: [{ source: 'review', H: 1, M: 0, L: 2 }], deferred: 2, deferredFixed: 1 },
        gates: {
          runs: 9,
          commands: [
            { command: 'npm test', runs: 6, red: 1, flaky: 0, p50: 10, p95: 20 },
            { command: 'npm run lint', runs: 3, red: 0, flaky: 0, p50: 4, p95: 5 },
            { command: 'npm run never', runs: 0, red: 0, flaky: 0, p50: null, p95: null },
          ],
          neverRed: [],
          minRuns: 10,
        },
      },
      machine: {
        load: [{ day: '2026-12-01', rows: 2, limited: 1, stopped: 0, min_free: 30 }],
        gateWait: [{ day: '2026-12-01', p50: 1, p95: 3, n: 4 }],
        waitAll: { p50: 1, p95: 3, n: 4 },
        gateAll: { p50: 30 },
        byConcurrency: [
          { tracks: '1', n: 3, p50: 20 },
          { tracks: '2', n: 6, p50: 30 },
        ],
        lowestGateFree: 25,
      },
      settings: {},
      efficiency: { days: 28, items: items.map((k) => ({ key: k, label: LABELS[k], text: `p50 ${k}`, help: 'how' })) },
      plans: {
        rows: [{ id: 'P1', size: 'M', estimate_tasks: 2, tasks: 2, fix_rounds: 0, estimate_min: 60, measured_min: 50, usd: 3, question: false }],
        accuracy: [],
        total: 1,
      },
    },
    ...over,
  });

  /** The page as drawStatistics puts it together: tiles, the tablist, the four panels. */
  const page = (d = data()) => {
    const root = document.createElement('main');
    root.append(T.topRow(d), T.statTabList(), ...T.lowerSections(d));
    document.body.append(root);
    return root;
  };
  const tabs = (root: Element) => [...root.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
  const panels = (root: Element) => [...root.querySelectorAll('[role="tabpanel"]')] as HTMLElement[];
  const shown = (root: Element) => panels(root).filter((p) => !p.hidden).map((p) => p.getAttribute('data-tab'));
  const key = (target: Element, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  describe('the tablist below the tiles', () => {
    it('right after the tiles, Cost and tokens first and chosen, each tab controlling its panel', () => {
      const root = page();
      const list = root.querySelector('[role="tablist"]')!;
      expect(list.previousElementSibling!.classList.contains('keyFigures')).toBe(true);
      expect(tabs(root).map((b) => b.textContent)).toEqual(['Cost and tokens', 'Flow and speed', 'Quality and autonomy', 'Machine and health']);
      expect(tabs(root).map((b) => b.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false']);
      expect(tabs(root).map((b) => b.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
      for (const b of tabs(root)) {
        const p = document.getElementById(b.getAttribute('aria-controls')!)!;
        expect(p.getAttribute('role')).toBe('tabpanel');
        expect(p.getAttribute('aria-labelledby')).toBe(b.id);
      }
      expect(shown(root)).toEqual(['cost']);
    });

    it('Left/Right (wrapping), Home and End move the focus; they do not select', () => {
      const root = page();
      const [cost, flow, quality, machine] = tabs(root);
      cost.focus();
      key(cost, 'ArrowRight');
      expect(document.activeElement).toBe(flow);
      key(flow, 'End');
      expect(document.activeElement).toBe(machine);
      key(machine, 'ArrowRight');
      expect(document.activeElement).toBe(cost);
      key(cost, 'ArrowLeft');
      expect(document.activeElement).toBe(machine);
      key(machine, 'Home');
      expect(document.activeElement).toBe(cost);
      key(cost, 'ArrowRight');
      key(flow, 'ArrowRight');
      expect(document.activeElement).toBe(quality);
      expect(shown(root)).toEqual(['cost']);
    });

    it('Enter or Space (the button click) selects: the panel shows, the tab is selected and focused, the choice is saved', () => {
      const root = page();
      tabs(root)[2].click();
      expect(shown(root)).toEqual(['quality']);
      expect(tabs(root).map((b) => b.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true', 'false']);
      expect(tabs(root).map((b) => b.getAttribute('tabindex'))).toEqual(['-1', '-1', '0', '-1']);
      expect(document.activeElement).toBe(tabs(root)[2]);
      expect(saved.get('queue-board-stat-tab')).toBe('quality');
    });

    it('the chosen tab survives a refresh (the page is built again); a bad saved value falls back to Cost and tokens', () => {
      page();
      T.chooseStatTab('machine', document.querySelector('.stat-tabs'));
      document.body.innerHTML = '';
      const again = page();
      expect(shown(again)).toEqual(['machine']);
      expect(tabs(again)[3].getAttribute('aria-selected')).toBe('true');
      saved.set('queue-board-stat-tab', 'efficiency');
      document.body.innerHTML = '';
      expect(shown(page())).toEqual(['cost']);
    });
  });

  describe('closed deep-dive folds, no figure twice', () => {
    it('each tab ends in its closed folds; every fold on the page is closed when it loads', () => {
      const root = page();
      const folds = (tab: string) =>
        [...root.querySelectorAll(`[data-tab="${tab}"].stat-panel > details.stat-deep`)].map((f) => f.querySelector('summary')!.textContent);
      expect(folds('cost')).toEqual(['Most expensive tasks', 'Context cap and compactions', 'Cost detail 28d']);
      expect(folds('flow')).toEqual(['Did the plans hold?']);
      expect(folds('quality')).toEqual([]);
      expect(folds('machine')).toEqual(['Tool errors, API errors and the per-turn watchdog', 'Stuck sweep fixes per week, last 8 weeks']);
      const all = [...root.querySelectorAll('details')] as HTMLDetailsElement[];
      expect(all.length).toBeGreaterThan(6);
      expect(all.filter((f) => f.open)).toEqual([]);
      // The top 5 only.
      expect(root.querySelectorAll('#stat-section-expensive tbody tr')).toHaveLength(5);
    });

    it('no card, fold, tile or figure name shows twice across the four tabs', () => {
      const root = page();
      const first = (n: Element) => (n.firstChild?.textContent ?? '').trim();
      const names = [
        ...[...root.querySelectorAll('.tile-name, .graph-title')].map((n) => n.textContent!.trim()),
        ...[...root.querySelectorAll('.stat-card-title, details.stat-deep > summary')].map(first),
        ...[...root.querySelectorAll('.eff-row th')].map(first),
      ].filter(Boolean);
      expect(names.length).toBeGreaterThan(25);
      expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
      const text = root.textContent ?? '';
      // A tile's figure is never a row lower down; the build/review/fix split, your edits and the reviewer hit rate are
      // cards, so Cost detail keeps lead time, overhead and the unlinked cost only.
      for (const gone of ['First pass', 'First-pass acceptance', 'Cost per accepted task', 'Owner interventions per task', 'Reviewer hit rate', 'Build / review / fix', 'Inflow', 'batch queue'])
        expect(text, gone).not.toContain(gone);
      // The tile, and the column header of the per-class table (STATS-QA-UI-1), which is no figure for all classes.
      expect(text.split('Right first time')).toHaveLength(3);
      // Unlinked cost: one figure row (Cost detail); its advice line names it once more, which is no figure.
      expect(text.split('Unlinked cost')).toHaveLength(3);
      expect(root.querySelectorAll('.eff-unlinked')).toHaveLength(1);
      // The page window (14 days here) titles the card, never a fixed 7 days (ST-C-WINDOW-1).
      expect(text.split('Guard decisions last 14 days')).toHaveLength(2);
      expect(text).not.toContain('Guard decisions last 7 days');
      expect(text.split('2 cache expiries')).toHaveLength(2);
      expect([...root.querySelectorAll('.eff-row')].map((r) => r.getAttribute('data-key'))).toEqual(['leadTime', 'overhead', 'unlinked']);
    });

    it('ST-C-WINDOW-1: a 28-day page titles Blockers and Guard decisions in the Flow tab with 28 days', () => {
      const flow = page(data({ windowDays: 28 })).querySelector('[data-tab="flow"].stat-panel')!.textContent ?? '';
      expect(flow).toContain('Blockers last 28 days');
      expect(flow).toContain('Guard decisions last 28 days');
      expect(flow).not.toContain('Blockers last 14 days');
      expect(flow).not.toContain('Guard decisions last 14 days');
    });

    it('plain words: no "(s)", no p50 or p95 in the tables and lines, the model is priced as the data says', () => {
      const text = page().textContent ?? '';
      expect(text).not.toMatch(/\(s\)|\(es\)/);
      expect(text).not.toMatch(/\bp(50|95)\b/);
      expect(text).toContain('Median 17 min over 12 tasks · 8 % under estimate');
      expect(text).toContain('claude-new (priced as opus-5-5)');
      expect(text).toContain('The per-turn watchdog stopped 1 agent.');
    });
  });

  describe('zero rows hidden, too few under 5', () => {
    it('no check on main says no checks, never 0; a rate over fewer than 5 says too few', () => {
      const f = data().flow;
      const card = T.deliveryCard({ ...f, firstPass: { ...f.firstPass, merged: 3 }, baseGate: { red: 0, verdicts: 0, red_tips: 0 } });
      const rows = [...card.querySelectorAll('.tile')].map((r: Element) => [...r.children].map((c) => c.textContent));
      expect(rows.find((r) => r[0] === 'Main red after merge')![1]).toBe('no checks');
      expect(rows.find((r) => r[0] === 'Fix rounds per task')![1]).toBe('too few');
      expect(rows.find((r) => r[0] === 'Fix rounds per task')![2]).toBe('3 so far, a rate needs 5');
    });

    it('a check command under 5 runs, a reviewer and a command with no run, and a track count under 5 runs', () => {
      const root = page();
      const gate = [...root.querySelectorAll('[aria-labelledby="gates-stat-title"] tbody tr')].map((r) => [...r.children].map((c) => c.textContent));
      expect(gate).toEqual([
        ['npm test', '6', '1', '0', '10 s', '20 s', '-', ''],
        ['npm run lint', '3', '0', '0', 'too few', 'too few', '-', ''],
      ]);
      expect(root.querySelector('[aria-labelledby="findings-stat-title"]')!.textContent).not.toContain('idle');
      expect(root.querySelector('[data-help="stat.chart.concurrency"]')!.textContent).toContain('too few');
    });
  });

  describe('empty and error states', () => {
    it('both waits zero: one green line; a prompt or a night wait: its card', () => {
      expect(T.waitsBlock(data()).textContent).toBe('No permission prompts in the main session and no dialog waits at night in the last 14 days.');
      const busy = T.waitsBlock(data({ prompts: { days: 14, prompts: 4, work_hours: 2, per_hour: 2 } }));
      expect(busy.querySelector('.prompt-stat')).not.toBeNull();
      expect(busy.querySelector('.stat-ok')!.textContent).toContain('No dialog waited');
    });

    it('no figures: the quality and machine tabs say so; the cost detail says why it is missing', () => {
      const bare = { windowDays: 14 };
      expect(T.qualitySectionOf(bare).textContent).toContain('No flow figures, findings or gate runs yet.');
      expect(T.machineSectionOf(bare).textContent).toContain('No machine readings in the window yet.');
      expect(T.efficiencySectionOf(null, 'boom').textContent).toContain('Could not build the cost detail: boom');
      expect(T.efficiencySectionOf({ sections: { efficiency: { error: 'x' } } }).textContent).toContain('Could not build the cost detail: x');
      expect(T.efficiencySectionOf({ sections: { efficiency: { empty: true, days: 28 } } }).textContent).toContain('No task accepted');
    });

    it('every card "?" names a help text that exists', () => {
      const keys = [...statSource.matchAll(/'(stat\.(?:card|qa)\.[A-Za-z]+)'/g)].map((m) => m[1]);
      // Both ways: a key without a text, and a text no card uses any more.
      const texts = Object.keys(T.HELP_TEXTS).filter((k) => /^stat\.(card|qa)\./.test(k));
      expect([...new Set(keys)].sort()).toEqual(texts.sort());
    });
  });

  // ST-INSIGHT-AUTONOMY: the two tables through the real metricsTableOf and el() (queueBoardStatsUnit.test.ts
  // checks the content with a stub el), so aria-labelledby is read on the DOM and names the h5 above the table.
  describe('autonomy tables', () => {
    it('each table carries aria-labelledby, and the id names the heading with the table title', () => {
      const box = document.createElement('div');
      document.body.append(box);
      box.append(
        ...T.stepsTable({ state: 'ok', rows: [{ step: 'receive', completed: 2, failed: 1, manualFirst: 1 }] }),
        T.stopsCard({ state: 'ok', min: 5, rows: [{ category: 'dependency', title: 'New libraries', answered: 10, followed: 9, pct: 90, median_answer_min: 30 }] }, 14),
      );
      const tables = [...box.querySelectorAll('table')];
      expect(tables.map((x) => x.getAttribute('aria-labelledby'))).toEqual(['autonomy-steps-title', 'autonomy-agreement-title']);
      const titles = ['Automatic steps', 'Where does it stop on you?'];
      tables.forEach((x, i) => {
        const h = document.getElementById(x.getAttribute('aria-labelledby')!);
        expect(h?.tagName).toMatch(/^H[45]$/);
        expect(h!.textContent).toContain(titles[i]);
      });
      // STATS-QA-UI-1: a header with a help text is a term that takes focus, so the tip is there for the keyboard too.
      const term = [...box.querySelectorAll('th .stat-term')].find((x) => x.textContent === 'Can run without you')!;
      expect(term.getAttribute('tabindex')).toBe('0');
      expect(T.HELP_TEXTS).toHaveProperty([term.getAttribute('data-tip-id')!]);
      expect(tables[1].querySelector('tbody tr')!.lastElementChild!.textContent).toBe('yes');
    });
  });

  // example-RV37: the small cases of the "runs without you" and fault views.
  describe('the edges of the QA views', () => {
    const KEPT = { text: 'kept manual', tipId: 'stat.qa.keptManual' };
    it('a category that is hard to undo is kept manual, and each one is a key of the question catalog', () => {
      const keys = JSON.parse(readFileSync(join(CLIENT, '..', 'ask-catalog', 'categories.json'), 'utf8')).map((c: { key: string }) => c.key);
      const all = { answered: 10, followed: 10 };
      const kept = keys.filter((category: string) => typeof T.canRunCell({ ...all, category }) === 'object');
      expect(kept.sort()).toEqual(['database', 'delete', 'legal', 'security']);
      for (const k of kept) expect(T.canRunCell({ ...all, category: k })).toEqual(KEPT);
      // No category at all may be any of them.
      expect(T.canRunCell(all)).toEqual(KEPT);
      expect(T.canRunCell({ ...all, category: null })).toEqual(KEPT);
    });

    it('nothing fixed yet (a new project): no "Fixed without you" row', () => {
      const names = (total: number) => {
        const part = { without_owner: total, total };
        const card = T.autonomyCard({ autonomy: { longest_stretch_h: 2, corrected: { ...part, fix_rounds: part, done_when: part, base_fix: part } } });
        return card.textContent.includes('Fixed without you');
      };
      expect(names(3)).toBe(true);
      expect(names(0)).toBe(false);
    });

    it('a reviewer is stamped "no fix" from exactly 10 runs', () => {
      const words = (runs: number) => T.reviewerChart([{ type: 'reviewer-gap', runs, with_findings: 0, fixes: 0, dismissed: 0 }]).textContent;
      expect(words(10)).toContain('10 runs (no fix in 10 runs)');
      expect(words(9)).not.toContain('no fix in');
    });

    it('a stage it does not know keeps its own name, a name every object has too', () => {
      expect(T.stageName('ci').label).toBe('CI');
      for (const s of ['new-stage', 'constructor']) expect(T.stageName(s)).toEqual({ label: s, tip: null });
    });

    it('without the flow figures the linked fix rounds are read from the findings', () => {
      const q = { catches: { numbers: { attribution: { fix_rounds: 8, attributed: 2 } } } };
      expect(T.fixesLinked(q, null)).toEqual({ n: 2, of: 8, ok: true });
      expect(T.fixesLinked(q, { reviewers: { review_rounds: 9, attributed: 2 } })).toEqual({ n: 2, of: 9, ok: false });
      expect(T.fixesLinked(null, null)).toEqual({ n: 0, of: 0, ok: false });
    });
  });

  // Review fix round 1 (M1, M2): the state that lives through the poll redraw (the page is built again every refresh).
  describe('through a redraw', () => {
    it('a focused tab gets the focus back after the rebuild (refocusTab)', () => {
      const root = page();
      tabs(root)[1].focus();
      expect(document.activeElement).toBe(tabs(root)[1]);
      document.body.innerHTML = '';
      expect(document.activeElement).toBe(document.body);
      const again = page();
      T.refocusTab(again);
      expect(document.activeElement).toBe(tabs(again)[1]);
    });

    it('a name with a quote, a bracket or a backslash is still found (WEEKEND-LOW-2)', () => {
      const name = 'a"]b\\c';
      const root = document.createElement('div');
      root.innerHTML = '<div class="stat-tabs"><button type="button">x</button></div>';
      const button = root.querySelector('button')!;
      button.setAttribute('data-tab', name);
      document.body.append(root);
      const fn = /\r?\nfunction refocusTab\([\s\S]*?\r?\n}\r?\n/.exec(statSource)![0];
      // eslint-disable-next-line no-new-func
      new Function('statFocusTab', `${fn}\nreturn refocusTab;`)(name)(root);
      expect(document.activeElement).toBe(button);
    });

    // The other CSS.escape sites a name reaches through a variable. guardTable and rolesModelsCard only look up the
    // fixed words in their own source (prev, next, role, model, effort), so no other name can get there.
    it('choosing a tab and refocusing the window picker also find a name with a quote, a bracket or a backslash', () => {
      const name = 'a"]b\\c';
      const fnText = (fn: string) => new RegExp(`\\r?\\nfunction ${fn}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(statSource)![0];
      const root = document.createElement('div');
      root.innerHTML =
        '<div class="stat-tabs"><button type="button" role="tab">x</button></div><div class="stat-panel" hidden></div><div class="stat-window"><button type="button">7d</button></div>';
      const [tab, days] = [...root.querySelectorAll('button')];
      const panel = root.querySelector('.stat-panel') as HTMLElement;
      tab.setAttribute('data-tab', name);
      panel.setAttribute('data-tab', name);
      days.setAttribute('data-days', name);
      document.body.append(root);

      const fitted: unknown[] = [];
      // eslint-disable-next-line no-new-func
      new Function('STAT_TABS', 'STAT_TAB_KEY', 'keptInStore', 'fitCharts', 'statTabMem', `${fnText('chooseStatTab')}\nreturn chooseStatTab;`)(
        [{ key: name }], 'k', () => true, (p: unknown) => fitted.push(p), null,
      )(name, tab);
      expect(document.activeElement).toBe(tab);
      expect(fitted).toEqual([panel]);
      expect(panel.hidden).toBe(false);

      tab.blur();
      // eslint-disable-next-line no-new-func
      new Function('STAT_TABS', 'statFocusDays', `${fnText('refocusWindow')}\nreturn refocusWindow;`)([], name)(root);
      expect(document.activeElement).toBe(days);
    });

    it('focus moved on to something else (a blur with a relatedTarget) is not pulled back to the tab', () => {
      const root = page();
      const other = document.createElement('button');
      document.body.append(other);
      tabs(root)[2].focus();
      other.focus();
      expect(document.activeElement).toBe(other);
      document.body.innerHTML = '';
      const again = page();
      T.refocusTab(again);
      expect(document.activeElement).toBe(document.body);
    });

    it('a fold opened by hand stays open over a redraw; closed again, it is closed after the next one', () => {
      const fold = () => document.getElementById('stat-section-context') as HTMLDetailsElement;
      page();
      expect(fold().open).toBe(false);
      fold().open = true;
      fold().dispatchEvent(new Event('toggle'));
      document.body.innerHTML = '';
      page();
      expect(fold().open).toBe(true);
      fold().open = false;
      fold().dispatchEvent(new Event('toggle'));
      document.body.innerHTML = '';
      page();
      expect(fold().open).toBe(false);
    });
  });

  // STATS-INSTANT-1: the frame before any data, each part filled as it arrives, and a panel from its part the same as
  // from the whole answer (the parts are cut by data/statistics.mjs statPart).
  describe('STATS-INSTANT-1: the frame first, then the parts', () => {
    let statPart: (data: unknown, name: string) => any;
    beforeAll(async () => {
      ({ statPart } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs'));
    });
    const draw = (stat: Record<string, unknown>) => {
      T.t.stat = { data: null, version: null, error: null, ...stat };
      T.main.textContent = '';
      T.drawStatistics();
      return T.main as HTMLElement;
    };
    const panel = (root: Element, tab: string) => root.querySelector(`[role="tabpanel"][data-tab="${tab}"]`) as HTMLElement;
    const part = (name: string, d = data()) => ({ days: 14, version: `${name}-v`, data: statPart(d, name), updating: false });

    it('before the first answer: the header, the window choice, the tabs, five tile frames and a skeleton per panel', () => {
      const root = draw({});
      expect(root.querySelector('h2')!.textContent).toBe('Statistics');
      expect(root.querySelectorAll('.stat-window button')).toHaveLength(3);
      expect(tabs(root).map((b) => b.textContent)).toEqual(['Cost and tokens', 'Flow and speed', 'Quality and autonomy', 'Machine and health']);
      expect(panels(root)).toHaveLength(4);
      for (const p of panels(root)) {
        expect(p.getAttribute('aria-busy')).toBe('true');
        expect(p.querySelector('.checks-skeleton')).not.toBeNull();
        expect(p.querySelector('[role="status"]')!.textContent).toContain('Fetching');
      }
      expect(shown(root)).toEqual(['cost']);
      const tiles = root.querySelector('.keyFigures')!;
      expect(tiles.getAttribute('aria-busy')).toBe('true');
      expect([...tiles.querySelectorAll('.tile-name')].map((x) => x.textContent)).toEqual([
        'Cost per merged task',
        'Done vs added per day',
        'Right first time',
        'Open questions',
        'Quota',
      ]);
      // STATS-THINKING-BOX-1: one loading indicator, right after the header with the window buttons.
      const loading = root.querySelectorAll('.stat-loading');
      expect(loading).toHaveLength(1);
      expect(loading[0].previousElementSibling?.classList.contains('stat-head')).toBe(true);
      expect(loading[0].textContent).toBe('Fetching the 14-day figures …');
      expect(root.textContent).not.toContain('Fetching the statistics …');
      expect(root.textContent).not.toContain('Could not');
    });

    it('each panel fills as its part arrives; the others keep their skeleton and never take its data', () => {
      let root = draw({ parts: { machine: part('machine') } });
      expect(panel(root, 'machine').getAttribute('aria-busy')).toBeNull();
      expect(panel(root, 'machine').querySelector('.checks-skeleton')).toBeNull();
      for (const tab of ['cost', 'flow', 'quality']) expect(panel(root, tab).getAttribute('aria-busy')).toBe('true');
      expect(root.querySelector('.keyFigures')!.getAttribute('aria-busy')).toBe('true');
      // The summary arrives: the tiles are drawn, the tabs without a part still wait.
      root = draw({ parts: { machine: part('machine'), summary: part('summary') }, data: statPart(data(), 'summary'), version: 'summary-v' });
      expect(root.querySelector('.keyFigures')!.getAttribute('aria-busy')).toBeNull();
      expect(root.querySelectorAll('.keyFigures .tile')).toHaveLength(5);
      expect(panel(root, 'cost').getAttribute('aria-busy')).toBe('true');
    });

    it('never: a figure goes missing; each panel and the summary show from their part what they show from the whole answer', () => {
      const d = data();
      d.sections.top.quota.warn = true;
      const whole = T.lowerSections(d);
      for (const [i, tab] of ['cost', 'flow', 'quality', 'machine'].entries()) {
        const fromPart = draw({ parts: { [tab]: part(tab, d) } });
        expect(panel(fromPart, tab).textContent, tab).toBe(whole[i].textContent);
        expect(panel(fromPart, tab).querySelectorAll('svg, table, .stat-card').length, tab).toBe(whole[i].querySelectorAll('svg, table, .stat-card').length);
      }
      const s = statPart(d, 'summary');
      expect(T.topRow(s).textContent).toBe(T.topRow(d).textContent);
      expect(T.attentionStrip(s)!.textContent).toBe(T.attentionStrip(d)!.textContent);
      expect(T.statFocusLine(s)?.textContent).toBe(T.statFocusLine(d)?.textContent);
    });

    // STATS-THINKING-BOX-1: a rebuild is the one bar under the window buttons (a status), no second "Updating" line.
    it('an answer that is being rebuilt shows the one loading bar (a status, not an alert) over the last figures', () => {
      const p = { ...part('summary'), updating: true };
      const root = draw({ parts: { summary: p }, data: p.data, version: p.version });
      const lines = root.querySelectorAll('.stat-loading');
      expect(lines).toHaveLength(1);
      expect(lines[0].getAttribute('role')).toBe('status');
      expect(root.textContent).not.toContain('Updating');
      expect(root.querySelectorAll('.keyFigures .tile')).toHaveLength(5);
    });

    it('the part for the chosen window arrives: the bar is gone in the same render, and no panel carries its own bar', () => {
      const root = draw({ parts: { summary: part('summary'), cost: part('cost') }, data: statPart(data(), 'summary'), version: 'summary-v' });
      expect(root.querySelector('.stat-loading')).toBeNull();
      expect(root.querySelector('.lazy-pending')).toBeNull();
    });

    it('the page order: header, strip, tiles, tabs, panels; the strip links only to a target that is there', () => {
      const d = data();
      d.sections.top.quota.warn = true;
      d.sections.top.waiting.oldest_warn = true;
      const opens = (root: Element) => [...root.querySelectorAll('.stat-attention-open')].map((b) => b.getAttribute('aria-label'));
      const root = draw({ data: d, version: 'v' });
      expect([...root.children].map((x) => x.className.split(' ')[0])).toEqual(['stat-head', 'stat-attention', 'keyFigures', 'toggles', ...Array(4).fill('stat-section')]);
      // No Decisions opener on this page: its chip stays, without a link.
      expect(root.querySelectorAll('.stat-attention-label')).toHaveLength(2);
      expect(opens(root)).toEqual(['Open Cost and tokens']);
      (globalThis as any).openDecisions = () => {};
      try {
        expect(opens(draw({ data: d, version: 'v' }))).toEqual(['Open Cost and tokens', 'Open Decisions']);
      } finally {
        delete (globalThis as any).openDecisions;
      }
    });

    it('a panel is a Tab stop only while nothing in it takes focus (a skeleton, an error line)', () => {
      const root = draw({ parts: { cost: part('cost') }, partErrors: { flow: { days: 14, error: 'down' } } });
      const focusable = (p: Element) => p.querySelectorAll('button, summary, [tabindex="0"]').length > 0;
      expect(panels(root).map((p) => [p.getAttribute('data-tab'), p.getAttribute('tabindex'), focusable(p)])).toEqual([
        ['cost', null, true],
        ['flow', '0', false],
        ['quality', '0', false],
        ['machine', '0', false],
      ]);
      for (const p of panels(draw({ data: data(), version: 'v' }))) expect([p.getAttribute('tabindex'), focusable(p)]).toEqual([null, true]);
    });

    it('a failure before any part arrived: the header and one alert line, no skeletons that never fill', () => {
      const root = draw({ error: 'HTTP 503' });
      expect(root.querySelector('h2')!.textContent).toBe('Statistics');
      expect(root.querySelector('[role="alert"]')!.textContent).toBe('Could not build the statistics: HTTP 503');
      expect(root.querySelector('.checks-skeleton')).toBeNull();
    });
  });

  // Last: a fold opened stays open for the rest of the session (on purpose), so this runs after the closed-fold checks.
  describe('a Needs attention link', () => {
    it('opens its tab; a fold id opens the fold in its tab, and it stays open over a redraw', () => {
      const root = page();
      T.openStatTab('flow');
      expect(shown(root)).toEqual(['flow']);
      expect(document.activeElement).toBe(tabs(root)[1]);
      T.openStatTab('efficiency');
      expect(shown(root)).toEqual(['cost']);
      expect((document.getElementById('stat-section-efficiency') as HTMLDetailsElement).open).toBe(true);
      document.body.innerHTML = '';
      page();
      expect((document.getElementById('stat-section-efficiency') as HTMLDetailsElement).open).toBe(true);
    });
  });
});

// =============================================================
// FIX-STATS-INSIGHTS-2 (external review 18.12, plans/ext-review-1812-verify.md H1, M12, M13):
//   - the 1 h cache verdict counts only subagent roles that wrote at 1 h, never the orchestrator row,
//   - a role's fix rate says too few from its finished tasks, not its agents,
//   - a window where every CI run timed out (none judged) shows the CI row as its own state, not no row.
// =============================================================
describe('FIX-STATS-INSIGHTS-2: the 1 h cache verdict, the fix rate basis and the all-timeout CI row', () => {
  let B: Record<string, any>;
  let D: Record<string, any>;
  const DAY = 86_400_000;
  const now = Date.now();
  const ago = (d: number) => new Date(now - d * DAY).toISOString();

  beforeAll(async () => {
    const src = [
      readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
      readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
      elSource,
      'const store = { getItem: () => null, setItem: () => {} };',
      "const t = { view: 'board' };",
      statSource,
    ].join('\n');
    (0, eval)(`${src}\n;globalThis.__insights2 = { ciPassRow, deliveryCard, rolesModelsCard, rolesRowCells, cache1hAttention };`);
    B = (globalThis as any).__insights2;
    D = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs');
  });

  // Six track agents over three finished tasks; each agent wrote 300k at 1 h and read half its cache after 5 min.
  const events = [1, 2, 3, 4, 5, 6].map((i) => ({
    time: ago(1),
    type: 'track',
    agent: `a${i}`,
    usd: 2,
    tokens: { output: 1000, cache_read: 10_000, cache_written_1h: 300_000 },
    cache_read_after_5m: 5_000,
  }));
  // The main session: a large cache read, none after 5 min (it is never governed by subagentPromptCacheTtl).
  const orchestrator = {
    state: 'ok',
    sessions: 3,
    usd: 4,
    by_kind: { input: 1, cache_read: 1, cache_write: 1, cache_expiry: 0, output: 1 },
    tokens: { input: 1, output: 1, cache_read: 50_000_000, cache_written_5m: 0, cache_written_1h: 2_000_000, cache_read_after_5m: 0 },
  };
  const task = (id: string) => ({
    id,
    status: 'done',
    class: 'K',
    started: ago(1),
    cost: { usd: 3, agents: [{ agent: `${id}-a`, type: 'track', usd: 3 }], phases: { fix_rounds: 1 } },
  });
  const input = () => ({
    events,
    rows: [],
    queue: { tasks: [task('A'), task('B'), task('C')] },
    orchestrator,
    from: now - 14 * DAY,
    to: now + 1,
    isReviewer: () => false,
  });

  it('H1: an orchestrator row with no read after 5 min never turns the subagents\' 1 h verdict into a 5m advice', () => {
    const { roles } = D.rolesAndModels(input());
    expect(roles.cache1h).toMatchObject({ written: 1_800_000, read_after_5m_pct: 50, verdict: '1h', attention: false });
    expect(B.cache1hAttention(roles.cache1h)).toBeNull();
    // A role that wrote nothing at 1 h ran with the 5 min cache: its reads do not count either.
    const five = { name: 'security', tokens: { cache_written_1h: 0, cache_read: 1_000_000, cache_read_after_5m: 0 } };
    const sub = { name: 'track', tokens: { cache_written_1h: 2e6, cache_read: 1000, cache_read_after_5m: 500 } };
    expect(D.cache1hLine([sub, five])).toMatchObject({ read_after_5m_pct: 50, verdict: '1h', attention: false });
    // The subagents themselves under 10 % still give the advice.
    const low = { name: 'track', tokens: { cache_written_1h: 2e6, cache_read: 1000, cache_read_after_5m: 50 } };
    expect(D.cache1hLine([low, { name: 'orchestrator', tokens: orchestrator.tokens }])).toMatchObject({ written: 2e6, verdict: '5m', attention: true });
  });

  it('M13: the role row carries its finished tasks, and too few is read from them, not from the agents', () => {
    const { roles } = D.rolesAndModels(input());
    const track = roles.rows.find((r: any) => r.name === 'track');
    expect(track).toMatchObject({ runs: 6, tasks: 3, fix_rate: 1 });
    expect(roles.rows.find((r: any) => r.name === 'orchestrator').tasks).toBeNull();
    // Six agents, three tasks: too few, never a percent from three tasks.
    expect(B.rolesRowCells(track)).toEqual(['track', '6', '$12.00', 'too few']);
    expect(B.rolesRowCells({ name: 'x', runs: 2, tasks: 5, usd: 1, fix_rate: 0.2 })[3]).toBe('20 %');
    // A Model or Effort row (no tasks field: its runs are tasks) keeps its runs as the basis.
    expect(B.rolesRowCells({ name: 'opus', runs: 5, usd: 1, fix_rate: 0.2 })[3]).toBe('20 %');
    const card = B.rolesModelsCard({ roles }, 14, 'role');
    expect(card.textContent).toContain('Under 5 finished tasks: too few for a fix rate.');
    // Never: a figure goes missing; the Agents column still shows the agents.
    const cells = [...card.querySelectorAll('tbody tr')].map((r: Element) => [...r.children].map((c) => c.textContent));
    expect(cells.find((r) => r[0] === 'track')).toEqual(['track', '6', '$12.00', 'too few']);
    expect(cells.find((r) => r[0] === 'Orchestrator')![1]).toBe('3');
  });

  it('M12: a window where every CI run timed out shows the CI row as none judged, not as no row', () => {
    const allOut = D.ciPassRate(
      ['timeout', 'timeout', 'timeout', 'infra'].map((verdict) => ({ time: ago(1), event: 'ciWatch', verdict })),
      { from: now - 14 * DAY, to: now + 1 },
    );
    expect(allOut).toMatchObject({ state: 'ok', judged: 0, timeout: 3, infra: 1, rate_pct: null });
    expect(B.ciPassRow(allOut)).toMatchObject({ value: 'none judged', detail: 'no run ended green or red; 3 timed out, 1 infrastructure', of: null });
    const flow = { fixRounds: { per_task: null, started: 0 }, firstPass: { merged: 0 }, baseGate: { verdicts: 0 }, mergeConflicts: { per_week: 0, count: 0, files: 0 } };
    const rows = [...B.deliveryCard(flow, allOut).querySelectorAll('.tile')].map((r: Element) => [...r.children].map((c) => c.textContent).slice(0, 3));
    expect(rows.find((r) => r[0] === 'CI green after push')).toEqual(['CI green after push', 'none judged', 'no run ended green or red; 3 timed out, 1 infrastructure']);
    // A window with judged pushes keeps its rate; one with nothing at all keeps no row.
    expect(B.ciPassRow({ state: 'ok', green: 4, red: 1, timeout: 2, judged: 5, rate_pct: 80 })).toMatchObject({ value: '80 %', of: 5 });
    expect(B.ciPassRow({ state: 'empty', green: 0, red: 0, none: 0, timeout: 0, infra: 0, judged: 0, rate_pct: null }).of).toBe(0);
  });
});

// STATS-PRINT-1 (board/statsPrint.js): the report's document and the button. The loader, the page style and the empty
// window rule need no DOM: queueBoardStatsPrint.test.ts.
describe('STATS-PRINT-1: Print report', () => {
  let P: Record<string, any>;
  const env = { api: vi.fn(), message: vi.fn(), draw: vi.fn() };

  beforeAll(() => {
    (globalThis as any).__printEnv = env;
    const src = [
      readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
      readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
      elSource,
      'const store = { getItem: () => null, setItem: () => {} };',
      "const t = { view: 'statistics', stat: { data: null, version: 'v1', error: null } };",
      "const main = document.createElement('main');",
      'const api = (...a) => globalThis.__printEnv.api(...a);',
      'const message = (...a) => globalThis.__printEnv.message(...a);',
      'const draw = () => globalThis.__printEnv.draw();',
      readFileSync(join(CLIENT, 'board', 'lazyParts.js'), 'utf8'),
      statSource,
      readFileSync(join(CLIENT, 'board', 'statsPrint.js'), 'utf8'),
    ].join('\n');
    (0, eval)(
      `${src}\n;globalThis.__print = { printReportHtml, statHead, statPrintLoading, page: () => ({ GW, guardPage }), setGuardPage: (n) => { guardPage = n; } };`,
    );
    P = (globalThis as any).__print;
  });

  const NAMES = ['summary', 'cost', 'flow', 'quality', 'machine'];
  const LABELS = ['Key figures', 'Cost and tokens', 'Flow and speed', 'Quality and autonomy', 'Machine and health'];
  /** The whole answer: each part's builder reads only its own keys. */
  const data = (): any => ({
    windowDays: 14,
    nightWindow: '23-06',
    keyFigures: { dailyBudget: 5, cycleMedian: 17, cycleCount: 12, accuracy: 0.92, costPerMerged: null },
    costPerDay: [
      { day: '2026-12-01', usd: 3, night: 1, orchestrator: 1 },
      { day: '2026-12-02', usd: 2, night: 0, orchestrator: null },
    ],
    costPerMergedDay: [{ day: '2026-12-01', cost: 4, merged: 2, perTask: 2, noMerge: false }],
    donePerDay: [{ day: '2026-12-01', K: 1, D: 1, 'D+': 0, U: 0, sum: 2 }],
    inOutPerDay: [{ in: 1 }],
    perClass: [{ class: 'K', count: 3, work: { median: 10 }, review: { median: 5 }, estimateAverage: 20 }],
    blockers: [{ code: 'WAIT', count: 2, open: 1, ms: 600_000 }],
    guards: { byTrack: Array.from({ length: 23 }, (_, i) => ({ track: `TRACK-${i + 1}`, deny: 1, ask: 0, rules: ['r1'] })), overrides: [] },
    forecast: null,
    sections: {
      top: {},
      cost: {
        phases: [{ class: 'K', tasks: 2, build: 1, review: 0.5, fix: 0.2 }],
        fixShare: 12,
        tokenMix: [{ day: '2026-12-01', input: 1, output: 1, cache_read: 0.2, cache_write: 0.3 }],
        cacheWriteShare: 12,
        roles: { state: 'ok', rows: [{ name: 'track', runs: 7, tasks: 7, usd: 4, fix_rate: 0.2, thinking_pct: 62, model: 'claude-opus-4-1' }] },
        models: { state: 'ok', model: [{ name: 'opus-row', tasks: 6, usd: 3, fix_rate: 0.1 }], effort: [{ name: 'high-row', tasks: 6, usd: 3, fix_rate: 0.1 }] },
        context: { points: [{ track: 'A', end: 100_000 }, { track: 'B', end: 280_000 }], cap: 300_000, near: 1, source: 'default' },
        expensive: [{ id: 'T1', class: 'K', usd: 9, fix_rounds: 0, context_max: 0 }],
      },
      quality: { gates: { runs: 6, commands: [{ command: 'npm test', runs: 6, red: 1, flaky: 0, p50: 10, p95: 20 }], neverRed: [], minRuns: 10 } },
      machine: {
        load: [{ day: '2026-12-01', rows: 2, limited: 1, stopped: 0, min_free: 30 }],
        gateWait: [{ day: '2026-12-01', p50: 1, p95: 3, n: 4 }],
        waitAll: { p50: 1, p95: 3, n: 4 },
        gateAll: { p50: 30 },
        byConcurrency: [{ tracks: '2', n: 6, p50: 30 }],
      },
      settings: {},
      efficiency: { days: 28, items: [{ key: 'leadTime', label: 'Lead time', text: '3 h', help: 'how' }] },
    },
  });
  const partsOf = (over: Record<string, any> = {}): any => ({ ...Object.fromEntries(NAMES.map((n) => [n, { data: data() }])), ...over });
  const parse = (text: string) => new DOMParser().parseFromString(text, 'text/html');
  const report = (parts = partsOf()) => parse(P.printReportHtml({ project: 'Shop <b>', days: 14, made: new Date(2026, 11, 22, 9, 30), parts }));
  const heads = (doc: Document) => [...doc.querySelectorAll('h2')].map((h) => h.textContent);

  describe('printReportHtml: the whole report as one document', () => {
    it('has every section in order, with the project, the window and the time on top', () => {
      const doc = report();
      expect(heads(doc)).toEqual(LABELS);
      expect(doc.title).toBe('Shop <b>: Statistics, last 14 days');
      expect(doc.querySelector('h1')!.textContent).toBe(doc.title);
      expect(doc.body.textContent).toContain('Made 22 Dec 2026, 09:30');
      expect(doc.body.textContent).not.toContain('not available');
      const titles = [...doc.querySelectorAll('figcaption, h3, h4')].map((x) => x.textContent!.trim());
      const order = ['Cost per day', 'Cost per merged task per day', 'Tokens and cache efficiency', 'Thinking share of output', 'Roles and models, by role', 'Done and added per day', 'Are the checks worth their time?', 'Wait for a check slot'];
      expect(titles.filter((x) => order.includes(x))).toEqual(order);
    });

    it('opens every fold and prints every role view and every guard row', () => {
      const doc = report();
      expect(doc.querySelector('details, summary, [hidden]')).toBeNull();
      const text = doc.body.textContent!;
      for (const want of ['Values per day', 'Most expensive tasks', 'Tracks near the context cap', 'Lead time', 'opus-row', 'high-row', 'TRACK-1', 'TRACK-23']) expect(text, want).toContain(want);
    });

    it('has no control, script, inline style or repeated id, and leaves the page as it was', () => {
      P.setGuardPage(2);
      const before = P.page();
      const doc = report();
      expect(P.page()).toEqual(before);
      expect(doc.querySelector('button, input, script, style, [style], [data-tip], [tabindex]')).toBeNull();
      expect([...doc.querySelectorAll('[id]')].map((x) => x.id)).toEqual(['print-diagonal', 'print-dots', 'print-bars']);
    });

    it('tells the series apart without colour, and the legend has the same marks', () => {
      const doc = report();
      const figure = (title: string) => [...doc.querySelectorAll('figure')].find((f) => f.querySelector('figcaption')!.textContent!.trim() === title)!;
      const tokens = figure('Tokens and cache efficiency');
      const fills = [...tokens.querySelectorAll('.explanation rect')].map((r) => r.getAttribute('fill'));
      expect(new Set(fills).size).toBe(4);
      expect([...tokens.querySelectorAll('.graph-svg rect:not(.match)')].map((r) => r.getAttribute('fill'))).toEqual(fills);
      expect([...figure('Wait for a check slot').querySelectorAll('polyline')].map((p) => p.getAttribute('stroke-dasharray'))).toEqual([null, '6 3']);
      expect([...figure('Tracks near the context cap').querySelectorAll('.graph-svg circle')].map((c) => c.getAttribute('fill'))).toEqual(['white', 'black']);
    });

    it('a part that failed says why in its section, one that cannot be built too, and the rest prints', () => {
      const doc = report(partsOf({ flow: { data: null, error: 'boom <i>' }, machine: { data: { sections: { machine: {} } } } }));
      expect(heads(doc)).toEqual(LABELS);
      expect(doc.body.textContent).toContain('Flow and speed not available: boom <i>');
      expect(doc.body.textContent).toContain('Machine and health not available: ');
      expect(doc.body.textContent).toContain('Are the checks worth their time?');
    });

    it('OUTSIDE-FIX-1: without roles and models (an older server) the older card prints, and a short time is under 1 min', () => {
      const old = data();
      delete old.sections.cost.roles;
      delete old.sections.cost.models;
      old.metrics = { agents: 2, perModel: [{ model: 'claude-opus-5-6', known: true, turns: 4, usd: 3, share: 100 }] };
      old.blockers = [{ code: 'WAIT', count: 1, open: 0, ms: 12_000 }];
      const doc = report(partsOf({ cost: { data: old }, flow: { data: old } }));
      const text = doc.body.textContent!;
      expect(text).not.toContain('not available');
      expect(text.split('Roles and models')).toHaveLength(2);
      expect(text).toContain('claude-opus-5-6');
      expect([...doc.querySelector('.blocker-stat')!.querySelectorAll('td')].map((x) => x.textContent)).toEqual(['1', 'under 1 min']);
    });

    it('says when a section shows the last figures', () => {
      const text = report(partsOf({ cost: { data: data(), stale: { error: 'EBUSY' } }, flow: { data: data(), updating: true } })).body.textContent;
      expect(text).toContain('Could not refresh (EBUSY): these are the last figures.');
      expect(text).toContain('A newer count was still being built');
    });

    it('an empty window is one line and no section', () => {
      const none = { windowDays: 14, keyFigures: {}, costPerDay: [{ day: '2026-12-01', usd: 0, night: 0 }], donePerDay: [], sections: {} };
      const doc = report(Object.fromEntries(NAMES.map((n) => [n, { data: none }])));
      expect(doc.body.textContent).toContain('No data in the last 14 days');
      expect(heads(doc)).toEqual([]);
    });
  });

  describe('the button', () => {
    /** jsdom has no print: the frame gets a stand-in window, and its load event is sent when it is put on the page. */
    let frameWin: any;
    let loading: HTMLElement;
    const windowOf = (print?: () => void) => {
      const win: any = {
        document: document.implementation.createHTMLDocument(''),
        print,
        focus: () => {},
        heard: {} as Record<string, () => void>,
        CSSStyleSheet: class {
          text = '';
          replaceSync(css: string) {
            this.text = css;
          }
        },
        addEventListener: (type: string, fn: () => void) => (win.heard[type] = fn),
      };
      return win;
    };
    const press = async () => {
      (P.statHead().querySelector('.stat-print') as HTMLButtonElement).click();
      loading = P.statPrintLoading();
      await vi.waitFor(() => expect(P.statPrintLoading()).toBeNull());
    };

    beforeEach(() => {
      document.body.innerHTML = '<h1 class="title">Shop</h1>';
      for (const f of Object.values(env)) f.mockReset();
      env.api.mockImplementation(async () => ({ version: 'v', data: data() }));
      vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockImplementation(() => frameWin);
      const append = document.body.append.bind(document.body);
      vi.spyOn(document.body, 'append').mockImplementation((...nodes) => {
        append(...nodes);
        for (const n of nodes) if (n instanceof HTMLIFrameElement) queueMicrotask(() => n.dispatchEvent(new Event('load')));
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('prints every section of the chosen window from a hidden iframe, once, with the bar while it loads', async () => {
      let printed = '';
      const print = vi.fn(() => void (printed = document.querySelector('iframe')!.srcdoc));
      frameWin = windowOf(print);
      await press();
      expect(loading.textContent).toContain('Preparing the report');
      expect(print).toHaveBeenCalledTimes(1);
      expect(heads(parse(printed))).toEqual(LABELS);
      expect(parse(printed).title).toBe('Shop: Statistics, last 14 days');
      expect(env.api.mock.calls.every(([url]) => url.startsWith('/api/statistics?days=14&part='))).toBe(true);
      expect(frameWin.document.adoptedStyleSheets[0].text).toContain('A4 portrait');
      expect(env.message).not.toHaveBeenCalled();
      frameWin.heard.afterprint();
      expect(document.querySelector('iframe')).toBeNull();
    });

    it('without a print in the iframe the report opens in a new tab with the Ctrl+P note', async () => {
      frameWin = windowOf(undefined);
      const tab = windowOf();
      vi.spyOn(window, 'open').mockReturnValue(tab);
      await press();
      expect(tab.document.querySelector('.print-note').textContent).toContain('Press Ctrl+P');
      expect(heads(tab.document)).toEqual(LABELS);
      expect(document.querySelector('iframe')).toBeNull();
      expect(env.message.mock.calls[0][0]).toContain('new tab');
    });

    it('says so when the browser blocks the new tab too', async () => {
      frameWin = windowOf(undefined);
      vi.spyOn(window, 'open').mockReturnValue(null);
      await press();
      expect(env.message).toHaveBeenCalledWith(expect.stringContaining('Allow pop-ups'), true);
    });

    it('prints nothing and says why when no part could be loaded', async () => {
      const print = vi.fn();
      frameWin = windowOf(print);
      env.api.mockRejectedValue(new Error('the server is down'));
      await press();
      expect(print).not.toHaveBeenCalled();
      expect(env.message).toHaveBeenCalledWith('Could not build the report: the server is down', true);
    });
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
