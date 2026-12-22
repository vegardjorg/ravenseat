// =============================================================
// queueBoardGuardPage.test.ts: the Statistics card "Guard decisions last N days" shows 10 rows a page with Previous
// and Next (queue-board/board/statistics.js guardPageOf, guardPager, guardTable; BOARD-GUARD-PAGE-1).
//
// Why: the card listed every track of the window, many screens long. The functions run alone here (read out of the
// client script), with a plain-object stand-in for the board's el(), so no DOM is needed.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const source = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'statistics.js'), 'utf8');
const fnOf = (name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
const constOf = (name: string) => new RegExp(`\\r?\\nconst ${name} = [\\s\\S]*?;\\r?\\n(?=[^\\s}])`).exec(source)?.[0];

type Node = { tag: string; attr: Record<string, any>; children: Node[] };
const el = (tag: string, attr: Record<string, unknown> | null, ...children: unknown[]): Node => ({
  tag,
  attr: attr ?? {},
  children: (children.flat(Infinity) as Node[]).filter((c) => c != null && (c as unknown) !== false),
});

const parts = [
  fnOf('guardPageOf'),
  fnOf('guardPager'),
  fnOf('guardTable'),
  fnOf('metricsTableOf'),
  fnOf('windowDaysOf'),
  constOf('counts'),
  constOf('plural'),
];
// eslint-disable-next-line no-new-func
const lib = new Function(
  'el',
  `let guardPage = 1;\n${parts.join('\n')}\nreturn { guardPageOf, guardTable: (g, d) => guardTable(g, d, guardPage, (p) => (guardPage = p)), page: () => guardPage, setPage: (p) => { guardPage = p; } };`,
)(el) as {
  guardPageOf: (total: number, page: number, size?: number) => { page: number; pages: number; start: number; end: number; total: number };
  guardTable: (g: unknown, days: number) => Node;
  page: () => number;
  setPage: (p: number) => void;
};

const all = (n: Node, tag: string): Node[] => [...(n.tag === tag ? [n] : []), ...n.children.flatMap((c) => all(c, tag))];
const text = (n: Node): string => String(n.attr.text ?? '') + n.children.map(text).join('');
const tracks = (n: number) => ({
  byTrack: Array.from({ length: n }, (_, i) => ({ track: `T${i + 1}`, deny: n - i, ask: 0, rules: ['r'] })),
  overrides: [{ event: 'allow-guard', count: 2 }],
});
const rowNames = (card: Node) => all(card, 'tbody').flatMap((b) => b.children.map((tr) => text(tr.children[0])));
const buttons = (card: Node) => all(card, 'button');

describe('Guard decisions card: 10 entries a page', () => {
  it('the functions are found in the client script, and the Flow tab passes the kept page', () => {
    for (const p of parts) expect(p).toBeTruthy();
    expect(source).toContain('guardTable(d.guards, d.windowDays, guardPage, (p) => (guardPage = p))');
  });

  it('guardPageOf clamps the page and slices 10 a page', () => {
    expect(lib.guardPageOf(0, 1)).toEqual({ page: 1, pages: 1, start: 0, end: 0, total: 0 });
    expect(lib.guardPageOf(10, 1)).toMatchObject({ page: 1, pages: 1, start: 0, end: 10 });
    expect(lib.guardPageOf(11, 2)).toMatchObject({ page: 2, pages: 2, start: 10, end: 11 });
    expect(lib.guardPageOf(11, 9)).toMatchObject({ page: 2, pages: 2 });
    expect(lib.guardPageOf(11, 0)).toMatchObject({ page: 1 });
  });

  it('0 entries: the empty text and no pager; the kept page resets to 1', () => {
    lib.setPage(4);
    const card = lib.guardTable({ byTrack: [], overrides: [] }, 7);
    expect(text(card)).toContain('No guard decisions logged in the last 7 days');
    expect(buttons(card)).toHaveLength(0);
    expect(lib.page()).toBe(1);
  });

  it('exactly 10 entries: one page, all rows, no pager', () => {
    lib.setPage(1);
    const card = lib.guardTable(tracks(10), 7);
    expect(rowNames(card)).toHaveLength(10);
    expect(buttons(card)).toHaveLength(0);
  });

  it('11 entries: two pages, the 11th on page 2; buttons disabled at the ends, labelled, counts all entries', () => {
    lib.setPage(1);
    const g = tracks(11);
    const first = lib.guardTable(g, 7);
    expect(rowNames(first)).toEqual(Array.from({ length: 10 }, (_, i) => `T${i + 1}`));
    const [prev, next] = buttons(first);
    expect(prev.attr.type).toBe('button');
    expect(prev.attr.disabled).toBe(true);
    expect(next.attr.disabled).toBe(false);
    expect(prev.attr['aria-label']).toMatch(/Previous page/);
    expect(next.attr['aria-label']).toMatch(/Next page/);
    expect(text(first)).toContain('Page 1 of 2 (11 entries)');
    expect(text(first)).toContain('Overrides: allow-guard 2');

    next.attr.onclick();
    expect(lib.page()).toBe(2);
    const second = lib.guardTable(g, 7);
    expect(rowNames(second)).toEqual(['T11']);
    expect(text(second)).toContain('Page 2 of 2 (11 entries)');
    expect(buttons(second)[0].attr.disabled).toBe(false);
    expect(buttons(second)[1].attr.disabled).toBe(true);
  });

  it('a refresh that shrinks the list below the page clamps to the last page', () => {
    lib.setPage(3);
    const card = lib.guardTable(tracks(15), 7);
    expect(lib.page()).toBe(2);
    expect(rowNames(card)).toEqual(['T11', 'T12', 'T13', 'T14', 'T15']);
    const small = lib.guardTable(tracks(4), 7);
    expect(lib.page()).toBe(1);
    expect(rowNames(small)).toHaveLength(4);
    expect(buttons(small)).toHaveLength(0);
  });
});
