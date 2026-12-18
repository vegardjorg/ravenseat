// =============================================================
// queueBoardStatsTop.test.ts: layer 1 of the Statistics tab (ST-B, queue-board/board/statistics.js).
//   - the header has one 7d | 14d | 28d window choice (14d by default, kept in the store) and the price note,
//   - exactly five top tiles in a fixed order, and none of their figures shows again lower on the page,
//   - the Needs attention strip draws nothing when no item fires, one line per item otherwise,
//   - the quota tile without a reading becomes "Focus done by", and the line under the row is then left out,
//   - the tab's one duration form (statDuration).
// A unit test: statistics.js runs alone with a plain-object stand-in for the board's el() (no DOM, no jsdom), and small
// stand-ins for the store, the state, toggletip, the Decisions opener and the fetch.
// =============================================================
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const source = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'statistics.js'), 'utf8');

/* eslint-disable @typescript-eslint/no-explicit-any */
type Node = { tag: string; attr: Record<string, any>; children: (Node | string)[]; append: (...c: unknown[]) => void; addEventListener: () => void };
const flat = (children: unknown[]) => (children.flat(Infinity) as (Node | string)[]).filter((c) => c != null && (c as unknown) !== false);
// The board's el() builds DOM elements; this one builds plain objects with the same tag, attributes and children.
const el = (tag: string, attr: Record<string, any> | null, ...children: unknown[]): Node => {
  const n: Node = {
    tag,
    attr: attr ?? {},
    children: flat(children),
    append: (...c: unknown[]) => n.children.push(...flat(c)),
    addEventListener: () => {},
  };
  return n;
};
const text = (n: Node | string): string => (typeof n === 'string' ? n : String(n.attr.text ?? '') + n.children.map(text).join(''));
const all = (n: Node | string, ok: (x: Node) => boolean): Node[] =>
  typeof n === 'string' ? [] : [...(ok(n) ? [n] : []), ...n.children.flatMap((c) => all(c, ok))];
const byClass = (n: Node, cls: string) => all(n, (x) => String(x.attr.class ?? '').split(' ').includes(cls));
const click = (n: Node) => n.attr.onclick();

const saved = new Map<string, string>();
const calls: string[] = [];
const t = { stat: { data: { x: 1 } as unknown, version: 'v1' as string | null, error: null } };
const body = { tag: 'body' };
const doc: { addEventListener: () => void; body: unknown; activeElement: unknown } = { addEventListener: () => {}, body, activeElement: body };
const S = new Function(
  'el',
  'toggletip',
  'store',
  't',
  'openDecisions',
  'getStatistics',
  'window',
  'document',
  `${source}\nreturn { topRow, focusLine, attentionStrip, attentionItems, statHead, statDays, setStatDays, refocusWindow, efficiencySectionOf, qualitySectionOf, statDuration, ATTENTION_ITEMS };`,
)(
  el,
  (id: string) => el('button', { class: 'room-help', 'data-toggletip-id': id }),
  { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) },
  t,
  () => calls.push('decisions'),
  () => calls.push('fetch'),
  { addEventListener: () => {} },
  doc,
) as Record<string, any>;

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
const tiles = (d: any) => byClass(S.topRow(d), 'tile');
const tileNames = (d: any) => tiles(d).map((x) => text(byClass(x, 'tile-name')[0]));
const tileText = (d: any, i: number) => text(tiles(d)[i]);
const withTop = (top: Record<string, any>) => data({ sections: { top: { ...data().sections.top, ...top } } });

describe('the header: one 7d | 14d | 28d window choice', () => {
  it('three buttons, 14d pressed by default, and the price note with its own "?"', () => {
    const head = S.statHead();
    const group = byClass(head, 'stat-window')[0];
    expect(group.attr.role).toBe('group');
    const buttons = all(group, (x) => x.tag === 'button');
    expect(buttons.map(text)).toEqual(['7d', '14d', '28d']);
    expect(buttons.map((b) => b.attr['aria-pressed'])).toEqual(['false', 'true', 'false']);
    expect(text(byClass(head, 'stat-price')[0])).toBe('API list price, not your bill');
    expect(all(head, (x) => x.attr['data-toggletip-id'] != null).map((b) => b.attr['data-toggletip-id'])).toEqual(['stat.window', 'stat.price']);
  });

  it('a pick is kept in the store and fetches again; the old figures stay until the new ones arrive; a bad saved value is 14', () => {
    t.stat.data = { x: 1 };
    t.stat.version = 'v1';
    click(all(S.statHead(), (x) => x.attr['data-days'] === '7')[0]);
    expect(saved.get('queue-board-stat-days')).toBe('7');
    expect(S.statDays()).toBe(7);
    // The figures stay on the page; the version goes, so the answer is the new window's and never "unchanged".
    expect(t.stat).toMatchObject({ data: { x: 1 }, version: null });
    expect(calls).toEqual(['fetch']);
    expect(text(all(S.statHead(), (x) => x.attr['aria-pressed'] === 'true')[0])).toBe('7d');
    saved.set('queue-board-stat-days', '30');
    expect(S.statDays()).toBe(14);
  });

  it('the pressed button gets the focus back after each redraw until the new figures arrive', () => {
    t.stat.data = { x: 1 };
    t.stat.version = 'v1';
    saved.set('queue-board-stat-days', '14');
    click(all(S.statHead(), (x) => x.attr['data-days'] === '28')[0]);
    const focused: string[] = [];
    const root = { querySelector: (sel: string) => ({ focus: () => focused.push(sel) }) };
    // The redraw dropped the focus on the body: it goes back to the 28d button.
    doc.activeElement = body;
    S.refocusWindow(root);
    expect(focused).toEqual(['.stat-window [data-days="28"]']);
    // The focus is elsewhere (the owner moved on): left alone.
    doc.activeElement = { tag: 'a' };
    S.refocusWindow(root);
    expect(focused).toHaveLength(1);
    // The new figures arrive (a version again): the focus goes back once more, then the pick is let go.
    doc.activeElement = body;
    t.stat.version = 'v28';
    S.refocusWindow(root);
    S.refocusWindow(root);
    expect(focused).toHaveLength(2);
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
    const x = tileText(data(), 0);
    expect(x).toContain('$11.82');
    expect(x).toContain('direct median $7.50');
    expect(x).toContain('orchestrator 20 %');
    expect(x).toContain('↓ $13.00 the 14 days before');
  });

  it('done vs added with the arrow; right first time says too few under 5 merged', () => {
    expect(tileText(data(), 1)).toContain('↓ shrinking by 0.5 a day');
    const few = data({ flow: { ...data().flow, rightFirstTime: { rate_pct: 100, right: 3, merged: 3 } } });
    expect(tileText(few, 2)).toContain('too few');
    expect(tileText(few, 2)).not.toContain('100 %');
  });

  it('open questions: count, oldest wait, median answer, and a button to Decisions', () => {
    const tile = tiles(data())[3];
    expect(text(tile)).toContain('oldest waits 1.5 h');
    expect(text(tile)).toContain('median answer 30 min');
    click(byClass(tile, 'tile-link')[0]);
    expect(calls).toEqual(['decisions']);
  });

  it('the lower sections leave out the rows a tile shows (cost per task, first pass, right first time)', () => {
    const d = data();
    const lower = [S.efficiencySectionOf(d), S.qualitySectionOf(d)].map(text).join('\n');
    for (const gone of ['Label costAllIn', 'Label costDirect', 'Label firstPass', 'Label rightFirstTime', 'First pass', 'Right first time'])
      expect(lower, gone).not.toContain(gone);
    // The rows that are not a tile stay.
    expect(lower).toContain('Label leadTime');
    expect(lower).toContain('Fix rounds per task');
    // Efficiency keeps its own window, as a visible chip.
    expect(text(byClass(S.efficiencySectionOf(d), 'stat-chip')[0])).toBe('28d');
  });
});

describe('the Needs attention strip', () => {
  it('renders nothing when no item fires', () => {
    expect(S.attentionItems(data())).toEqual([]);
    expect(S.attentionStrip(data())).toBeNull();
  });

  it('one line per item that fires, each with a link to its sub-tab', () => {
    const top = data().sections.top;
    const d = withTop({
      quota: { ...top.quota, pace_pct: 130, warn: true },
      growing: true,
      waiting: { ...top.waiting, oldest_min: 3000, oldest_warn: true },
      costAllIn: { ...top.costAllIn, share_pct: 40, warn: true },
    });
    const lines = all(S.attentionStrip(d), (x) => x.tag === 'li');
    expect(lines).toHaveLength(4);
    expect(S.ATTENTION_ITEMS).toHaveLength(4);
    expect(text(lines[0])).toContain('Quota pace 130 %');
    expect(text(lines[1])).toContain('two weeks running');
    expect(text(lines[2])).toContain('2.1 d');
    expect(text(lines[3])).toContain('40 %');
    expect(S.attentionItems(d).map((x: { tab: string }) => x.tab)).toEqual(['cost', 'flow', 'decisions', 'cost']);
    click(all(lines[2], (x) => x.tag === 'button')[0]);
    expect(calls).toEqual(['decisions']);
  });

  it('only the item that fires', () => {
    expect(all(S.attentionStrip(withTop({ growing: true })), (x) => x.tag === 'li')).toHaveLength(1);
  });

  it('a line whose section is not on the page keeps its text but has no link', () => {
    const d = withTop({ growing: true, quota: { ...data().sections.top.quota, pace_pct: 130, warn: true } });
    // Only the cost section is drawn: the Flow line has no button, the Quota line opens Cost and tokens.
    const lines = all(S.attentionStrip(d, new Set(['cost', 'quality'])), (x) => x.tag === 'li');
    expect(lines).toHaveLength(2);
    expect(all(lines[0], (x) => x.tag === 'button').map(text)).toEqual(['Open Cost and tokens']);
    expect(text(lines[1])).toContain('two weeks running');
    expect(all(lines[1], (x) => x.tag === 'button')).toEqual([]);
  });
});

describe('the quota tile without a reading, and the Focus line', () => {
  it('with a reading: the Focus line sits under the row', () => {
    expect(text(S.focusLine(data()))).toBe('Focus done by: ~Tue 22 Dec (likely; safe by Thu 24 Dec · 14 tasks · ~$42.00)');
  });

  it('no reading: the fifth tile is Focus done by, and the line is left out (no figure twice)', () => {
    const d = withTop({ quota: null, fiveHour: { state: 'empty', line: null } });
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
