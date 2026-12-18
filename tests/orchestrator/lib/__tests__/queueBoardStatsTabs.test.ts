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

// TEST-PROD-BUGS-1 (audit 18.12 2A.4): the tablist's arrow keys move the roving tabindex with the focus, so Tab out
// and back lands on the tab the user moved to, and exactly one tab is in the Tab order. statTabList runs with stub tabs.
describe('statTabList keyboard: roving tabindex', () => {
  type Tab = { key: string; attrs: Record<string, string>; setAttribute: (n: string, v: string) => void; focus: () => void };
  const doc = { activeElement: null as Tab | null };
  const makeTabs = (now: string) =>
    ['cost', 'flow', 'quality', 'machine'].map((key) => {
      const t: Tab = {
        key,
        attrs: { tabindex: key === now ? '0' : '-1' },
        setAttribute: (n, v) => {
          t.attrs[n] = v;
        },
        focus: () => {
          doc.activeElement = t;
        },
      };
      return t;
    });
  const moves: Record<string, (n: number, i: number) => number | null> = {
    ArrowRight: (n, i) => (i + 1) % n,
    ArrowLeft: (n, i) => (i - 1 + n) % n,
    Home: () => 0,
    End: (n) => n - 1,
  };
  const win = { QueueA11y: { tabMeasure: (n: number, i: number, key: string) => moves[key]?.(n, i) ?? null } };
  const tabsBlock = /const STAT_TABS = Object\.freeze\(\[[\s\S]*?\]\);/.exec(source)?.[0] ?? '';
  // eslint-disable-next-line no-new-func
  const statTabList = new Function(
    'el',
    'document',
    'window',
    'statTabId',
    'statSectionId',
    'chooseStatTab',
    `${tabsBlock}\nlet statFocusTab = null;\n${fnNamed('statTabList')}; return statTabList;`,
  )(stubEl, doc, win, String, String, () => {}) as (now?: string) => Node;

  const press = (list: Node, tabs: Tab[], key: string) => {
    let prevented = false;
    (list.attrs?.onkeydown as (e: unknown) => void)({
      key,
      currentTarget: { querySelectorAll: () => tabs },
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };
  const inTabOrder = (tabs: Tab[]) => tabs.filter((t) => t.attrs.tabindex === '0').map((t) => t.key);

  it('ArrowRight, End, Home and ArrowLeft move the focus and the one tabindex 0 together', () => {
    const list = statTabList('cost');
    const tabs = makeTabs('cost');
    doc.activeElement = tabs[0];
    expect(press(list, tabs, 'ArrowRight')).toBe(true);
    expect(doc.activeElement?.key).toBe('flow');
    expect(inTabOrder(tabs)).toEqual(['flow']);
    press(list, tabs, 'End');
    expect(doc.activeElement?.key).toBe('machine');
    expect(inTabOrder(tabs)).toEqual(['machine']);
    press(list, tabs, 'Home');
    expect(inTabOrder(tabs)).toEqual(['cost']);
    press(list, tabs, 'ArrowLeft');
    expect(doc.activeElement?.key).toBe('machine');
    expect(inTabOrder(tabs)).toEqual(['machine']);
  });

  // KS-S61 (review of TEST-PROD-BUGS-1, reviewer-tests L2): a redraw while a tab holds the focus. The rebuilt list puts
  // tabindex 0 back on the SELECTED tab (not the focused one), and refocusTab puts the focus back on the tab it was on.
  it('a redraw while statFocusTab holds the focus: tabindex 0 on the selected tab, the focus back on the focused one', () => {
    const focusDoc = { activeElement: null as unknown, body: { body: true } };
    const found: string[] = [];
    // eslint-disable-next-line no-new-func
    const make = new Function(
      'el',
      'document',
      'window',
      'statTabId',
      'statSectionId',
      'chooseStatTab',
      `${tabsBlock}\nlet statFocusTab = null;\n${fnNamed('statTabList')}\n${fnNamed('refocusTab')}; return { statTabList, refocusTab };`,
    )(stubEl, focusDoc, win, String, String, () => {}) as { statTabList: (now?: string) => Node; refocusTab: (root: unknown) => void };
    const buttons = (list: Node) => (list.kids ?? []) as Node[];
    const first = make.statTabList('cost');
    // The user arrows to Machine: its onfocus records it; the redraw then drops the focus (on the body, no relatedTarget).
    const machine = buttons(first).find((b) => b.attrs?.['data-tab'] === 'machine')!;
    (machine.attrs?.onfocus as () => void)();
    (machine.attrs?.onblur as (e: unknown) => void)({ relatedTarget: null });
    const again = make.statTabList('cost');
    expect(buttons(again).filter((b) => b.attrs?.tabindex === '0').map((b) => b.attrs?.['data-tab'])).toEqual(['cost']);
    expect(buttons(again).find((b) => b.attrs?.['data-tab'] === 'machine')?.attrs?.tabindex).toBe('-1');
    focusDoc.activeElement = focusDoc.body;
    make.refocusTab({ querySelector: (sel: string) => (found.push(sel), { focus: () => found.push('focused') }) });
    expect(found).toEqual(['.stat-tabs [data-tab="machine"]', 'focused']);
    // A focus that moved elsewhere (relatedTarget set) is forgotten: no refocus after the next redraw.
    (machine.attrs?.onblur as (e: unknown) => void)({ relatedTarget: { other: true } });
    found.length = 0;
    make.refocusTab({ querySelector: () => (found.push('asked'), null) });
    expect(found).toEqual([]);
  });

  it('another key, or a focus outside the tabs, changes nothing', () => {
    const list = statTabList('flow');
    const tabs = makeTabs('flow');
    doc.activeElement = tabs[1];
    expect(press(list, tabs, 'a')).toBe(false);
    doc.activeElement = null;
    expect(press(list, tabs, 'ArrowRight')).toBe(false);
    expect(inTabOrder(tabs)).toEqual(['flow']);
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

  // TEST-PROD-BUGS-1 (audit 18.12 2A.4): the link names cover the four tabs and the non-tab targets an item can name
  // (decisions, errors); the dead 'efficiency' name (no item links there) is gone.
  it('the strip link names are the tabs plus decisions and errors, nothing else', () => {
    const tabsBlock = /const STAT_TABS = Object\.freeze\(\[[\s\S]*?\]\);/.exec(source)?.[0] ?? '';
    const namesBlock = /const STAT_TAB_NAMES = Object\.freeze\(\{[\s\S]*?\}\);/.exec(source)?.[0] ?? '';
    // eslint-disable-next-line no-new-func
    const names = new Function(`${tabsBlock}\n${namesBlock}\nreturn STAT_TAB_NAMES;`)() as Record<string, string>;
    expect(Object.keys(names).sort()).toEqual(['cost', 'decisions', 'errors', 'flow', 'machine', 'quality']);
  });

  it('every card "?" names a help text in helptexts.js; the removed cache expiry chart left no key behind', () => {
    const keys = [...new Set([...source.matchAll(/'(stat\.card\.[A-Za-z]+)'/g)].map((m) => m[1]))];
    expect(keys.sort()).toEqual(['stat.card.autonomy', 'stat.card.delivery', 'stat.card.gates', 'stat.card.models', 'stat.card.reviewers']);
    for (const k of keys) expect(helpSource, k).toContain(`'${k}': {`);
    expect(helpSource).not.toContain('stat.chart.cacheExpiry');
  });
});
