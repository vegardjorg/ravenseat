// @vitest-environment jsdom
// =============================================================
// queueBoardStatsDays.test.ts: the per-day values of the Statistics bar and line charts without hover
// (queue-board/board/statistics.js dayValueRows and dayValuesFold, STATS-DAY-A11Y-1).
//
// Why: each day's value sat in data-tip on a non-focusable <g>, shown by tips.js on hover only, so a keyboard or
// screen-reader user got the chart summary but no per-day value (WCAG 2.1.1, 1.4.13). Every bar and line chart card now
// has a closed "Values per day" fold (a native <details>, reachable by Tab) with the same texts in a table. The functions
// run alone here (read out of the client scripts), without a board. The money format is checked too: the tips and
// summaries say "$11.82" like the axes ("$25"), no longer "11.82 USD".
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const boardDir = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = readFileSync(join(boardDir, 'statistics.js'), 'utf8');
const core = readFileSync(join(boardDir, 'core.js'), 'utf8');
const fnOf = (text: string, name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(text)?.[0];
const constOf = (name: string) => new RegExp(`\\r?\\nconst ${name} = [\\s\\S]*?;\\r?\\n(?=[^\\s}])`).exec(source)?.[0];

const parts = [
  fnOf(core, 'el'),
  fnOf(source, 'metricsTableOf'),
  fnOf(source, 'dayValueRows'),
  fnOf(source, 'dayValuesFold'),
  fnOf(source, 'fitted'),
  constOf('counts'),
  constOf('usd'),
];
// eslint-disable-next-line no-new-func
const lib = new Function(`let GW = 560;\n${parts.join('\n')}\nreturn { dayValueRows, dayValuesFold, fitted, usd };`)() as {
  dayValueRows: (rows: unknown[], tipsFor: (r: any) => string) => string[][];
  dayValuesFold: (content: unknown) => HTMLDetailsElement | null;
  fitted: (build: (o: any) => any) => (o: any) => any;
  usd: (x: number) => string;
};

const rows = [
  { day: '2026-12-14', usd: 4.1, night: 1 },
  { day: '2026-12-15', usd: 0, night: 0 },
];
const tipsFor = (r: { day: string; usd: number; night: number }) =>
  `${r.day.slice(8, 10)}.${r.day.slice(5, 7)}: ${lib.usd(r.usd)}, of which night ${lib.usd(r.night)}`;

describe('per-day chart values reachable without hover', () => {
  it('the functions are found in the client scripts', () => {
    for (const p of parts) expect(p).toBeTruthy();
  });

  it('dayValueRows splits each tip into the day and its values, an empty day included', () => {
    expect(lib.dayValueRows(rows, tipsFor)).toEqual([
      ['14.12', '$4.10, of which night $1.00'],
      ['15.12', '$0.00, of which night $0.00'],
    ]);
    expect(lib.dayValueRows([{ day: '2026-12-14' }], () => 'Night of 14.12: 30 min waiting')).toEqual([['Night of 14.12', '30 min waiting']]);
    expect(lib.dayValueRows([{ day: '2026-12-14' }], () => 'no colon')).toEqual([['2026-12-14', 'no colon']]);
    expect(lib.dayValueRows(null as unknown as unknown[], tipsFor)).toEqual([]);
  });

  it('a bar or line chart gets a closed "Values per day" fold whose table holds each day value', () => {
    const build = lib.fitted(() => document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    const svg = build({ rows, tipsFor });
    const fold = lib.dayValuesFold(svg)!;
    expect(fold.tagName).toBe('DETAILS');
    expect(fold.open).toBe(false);
    const summary = fold.querySelector('summary')!;
    expect(summary.textContent).toBe('Values per day');
    // A <summary> is the first child of its <details>: the browser puts it in the Tab order and Enter opens it.
    expect(fold.firstElementChild).toBe(summary);
    const cells = [...fold.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
    expect(cells).toEqual([
      ['14.12', '$4.10, of which night $1.00'],
      ['15.12', '$0.00, of which night $0.00'],
    ]);
    expect(fold.querySelector('tbody th')?.getAttribute('scope')).toBe('row');
  });

  it('a redraw at another width (fitCharts) keeps the arguments the fold reads', () => {
    const build = lib.fitted(() => document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    const svg = build({ rows, tipsFor });
    const again = svg._fit.make(svg._fit.o);
    expect(again._fit.o.tipsFor).toBe(tipsFor);
    expect(lib.dayValuesFold(again)?.querySelectorAll('tbody tr').length).toBe(2);
  });

  it('no fold for a chart without day tips or without days', () => {
    expect(lib.dayValuesFold(null)).toBeNull();
    expect(lib.dayValuesFold({ _fit: { o: { groups: [] } } })).toBeNull();
    expect(lib.dayValuesFold({ _fit: { o: { rows: [], tipsFor } } })).toBeNull();
  });

  it('graph() puts the fold under every chart card that is not empty', () => {
    expect(fnOf(source, 'graph')).toMatch(/empty \? null : dayValuesFold\(content\)/);
  });

  it('money reads like the axes: "$11.82", "$250", "-$3.00"', () => {
    expect(lib.usd(11.82)).toBe('$11.82');
    expect(lib.usd(250)).toBe('$250');
    expect(lib.usd(-3)).toBe('-$3.00');
    expect(lib.usd(undefined as unknown as number)).toBe('$0.00');
  });
});
