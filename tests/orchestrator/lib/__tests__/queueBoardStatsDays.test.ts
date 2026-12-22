// =============================================================
// queueBoardStatsDays.test.ts: the per-day values of the Statistics bar and line charts without hover
// (queue-board/board/statistics.js dayValueRows and dayValuesFold, STATS-DAY-A11Y-1).
//
// Why: each day's value sat in data-tip on a non-focusable <g>, shown by tips.js on hover only, so a keyboard or
// screen-reader user got the chart summary but no per-day value (WCAG 2.1.1, 1.4.13). Every bar and line chart card now
// has a closed "Values per day" fold (a native <details>, its <summary> reachable by Tab) with the same texts in a table.
// The functions run alone here (read out of the client script), with a plain-object stand-in for the board's el(), so no
// DOM is needed. The money format is checked too: tips and summaries say "$11.82" like the axes ("$25"), not "11.82 USD".
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const source = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'statistics.js'), 'utf8');
const fnOf = (name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
const constOf = (name: string) => new RegExp(`\\r?\\nconst ${name} = [\\s\\S]*?;\\r?\\n(?=[^\\s}])`).exec(source)?.[0];

type Node = { tag: string; attr: Record<string, unknown>; children: Node[] };
// The board's el() builds DOM elements; this one builds plain objects with the same tag, attributes and children.
const el = (tag: string, attr: Record<string, unknown> | null, ...children: unknown[]): Node => ({
  tag,
  attr: attr ?? {},
  children: (children.flat(Infinity) as Node[]).filter((c) => c != null && (c as unknown) !== false),
});

const parts = [fnOf('metricsTableOf'), fnOf('dayValueRows'), fnOf('dayValuesFold'), fnOf('fitted'), constOf('counts'), constOf('usd')];
// eslint-disable-next-line no-new-func
const lib = new Function('el', `let GW = 560;\n${parts.join('\n')}\nreturn { dayValueRows, dayValuesFold, fitted, usd };`)(el) as {
  dayValueRows: (rows: unknown, tipsFor: (r: any) => string) => string[][];
  dayValuesFold: (content: unknown) => Node | null;
  fitted: (build: (o: any) => any) => (o: any) => any;
  usd: (x: number) => string;
};

const all = (n: Node, tag: string): Node[] => [...(n.tag === tag ? [n] : []), ...n.children.flatMap((c) => all(c, tag))];
const text = (n: Node): string => String(n.attr.text ?? '') + n.children.map(text).join('');

const rows = [
  { day: '2026-12-14', usd: 4.1, night: 1 },
  { day: '2026-12-15', usd: 0, night: 0 },
];
const tipsFor = (r: { day: string; usd: number; night: number }) =>
  `${r.day.slice(8, 10)}.${r.day.slice(5, 7)}: ${lib.usd(r.usd)}, of which night ${lib.usd(r.night)}`;
const chart = () => lib.fitted(() => ({ tag: 'svg' }))({ rows, tipsFor });

describe('per-day chart values reachable without hover', () => {
  it('the functions are found in the client script', () => {
    for (const p of parts) expect(p).toBeTruthy();
  });

  it('dayValueRows splits each tip into the day and its values, an empty day included', () => {
    expect(lib.dayValueRows(rows, tipsFor)).toEqual([
      ['14.12', '$4.10, of which night $1.00'],
      ['15.12', '$0.00, of which night $0.00'],
    ]);
    expect(lib.dayValueRows([{ day: '2026-12-14' }], () => 'Night of 14.12: 30 min waiting')).toEqual([['Night of 14.12', '30 min waiting']]);
    expect(lib.dayValueRows([{ day: '2026-12-14' }], () => 'no colon')).toEqual([['2026-12-14', 'no colon']]);
    expect(lib.dayValueRows(null, tipsFor)).toEqual([]);
  });

  it('a bar or line chart gets a closed "Values per day" fold whose table holds each day value', () => {
    const fold = lib.dayValuesFold(chart())!;
    expect(fold.tag).toBe('details');
    expect(fold.attr.open).toBeUndefined();
    // The <summary> is the first child of its <details>: the browser puts it in the Tab order and Enter opens it.
    expect(fold.children[0].tag).toBe('summary');
    expect(fold.children[0].attr.text).toBe('Values per day');
    const body = all(fold, 'tbody')[0];
    expect(body.children.map((tr) => tr.children.map(text))).toEqual([
      ['14.12', '$4.10, of which night $1.00'],
      ['15.12', '$0.00, of which night $0.00'],
    ]);
    expect(body.children[0].children[0]).toMatchObject({ tag: 'th', attr: { scope: 'row' } });
  });

  it('a redraw at another width (fitCharts) keeps the arguments the fold reads', () => {
    const svg = chart();
    const again = svg._fit.make(svg._fit.o);
    expect(again._fit.o.tipsFor).toBe(tipsFor);
    expect(all(lib.dayValuesFold(again)!, 'tbody')[0].children).toHaveLength(2);
  });

  // The resize handler alone, with stand-ins for the timer, the tab data and the two redraws.
  it('a resize redraws the tab or refits its charts at most once per 150 ms, also when only a tab part is in', () => {
    const handler = /\r?\nlet statResizeTimer = 0;\r?\nwindow\.addEventListener\('resize', [\s\S]*?\r?\n}\);\r?\n/.exec(source)?.[0];
    expect(handler).toBeTruthy();
    const resize = (o: { view?: string; summary?: boolean; part?: boolean; width?: number; events?: number }) => {
      const did: string[] = [];
      const timers: { f: () => void; ms: number }[] = [];
      let fire = () => {};
      const t = { view: o.view ?? 'statistics', stat: o.summary ? { data: {} } : null };
      // eslint-disable-next-line no-new-func
      new Function('window', 'setTimeout', 't', 'STAT_TABS', 'statPartData', 'graphWidth', 'GW', 'draw', 'fitCharts', 'main', handler!)(
        { addEventListener: (_e: string, f: () => void) => (fire = f) },
        (f: () => void, ms: number) => timers.push({ f, ms }),
        t, [{ key: 'cost' }], () => (o.part ? {} : null), () => o.width ?? 560, 560, () => did.push('draw'), () => did.push('fit'), {},
      );
      for (let i = 0; i < (o.events ?? 1); i++) fire();
      const waits = timers.map((x) => x.ms);
      for (const x of timers.splice(0)) x.f();
      return { did, waits };
    };
    expect(resize({ part: true, events: 3 })).toEqual({ did: ['fit'], waits: [150] });
    expect(resize({ summary: true, width: 400 }).did).toEqual(['draw']);
    expect(resize({}).did).toEqual([]);
    expect(resize({ part: true, view: 'queue' }).did).toEqual([]);
  });

  it('no fold for a chart without day tips or without days', () => {
    expect(lib.dayValuesFold(null)).toBeNull();
    expect(lib.dayValuesFold({ _fit: { o: { groups: [] } } })).toBeNull();
    expect(lib.dayValuesFold({ _fit: { o: { rows: [], tipsFor } } })).toBeNull();
  });

  it('graph() puts the fold under every chart card that is not empty', () => {
    expect(fnOf('graph')).toMatch(/empty \? null : dayValuesFold\(content\)/);
  });

  it('ST-B: a 28-day window gives one table row per day', () => {
    const many = Array.from({ length: 28 }, (_, i) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, usd: i, night: 0 }));
    expect(lib.dayValueRows(many, tipsFor)).toHaveLength(28);
  });

  it('money reads like the axes: "$11.82", "$250", "-$3.00"', () => {
    expect(lib.usd(11.82)).toBe('$11.82');
    expect(lib.usd(250)).toBe('$250');
    expect(lib.usd(-3)).toBe('-$3.00');
    expect(lib.usd(undefined as unknown as number)).toBe('$0.00');
  });
});

// ST-B: GET /api/statistics?days= picks the window (7, 14 or 28); anything else falls back to 14. The route reads the
// query and hands the window to the statistics builder, which keeps one cached result per window.
describe('the statistics API answers per window', () => {
  const route = async (query: string) => {
    const views = await import('../../../../plugin/scripts/orchestrator/queue-board/api/views.mjs');
    const asked: number[] = [];
    let answer: { status: number; body: any } | null = null;
    const ctx = {
      json: (_res: unknown, status: number, body: unknown) => (answer = { status, body }),
      statistics: (days: number) => {
        asked.push(days);
        return { version: `v${days}`, data: { windowDays: days } };
      },
    };
    views.viewRoutes(ctx).getStatistics({}, {}, new URL(`http://x/api/statistics${query}`));
    return { asked, answer: answer! };
  };

  it('?days=7 and ?days=28 build that window; the version is per window', async () => {
    for (const d of [7, 28]) {
      const r = await route(`?days=${d}`);
      expect(r.asked).toEqual([d]);
      expect(r.answer.body).toEqual({ version: `v${d}`, data: { windowDays: d } });
    }
  });

  it('no days, or a value that is not 7, 14 or 28, is 14', async () => {
    for (const q of ['', '?days=30', '?days=abc', '?days=', '?days=14']) expect((await route(q)).asked, q).toEqual([14]);
  });

  it('"unchanged" only for the same window\'s version', async () => {
    expect((await route('?days=7&version=v7')).answer.body).toEqual({ version: 'v7', unchanged: true });
    expect((await route('?days=28&version=v7')).answer.body.unchanged).toBeUndefined();
  });
});

// ST-B: the real builder (queue-board/data/statistics.mjs statisticsData) on a temporary data folder: one cached result
// per window, so switching back and forth never rebuilds and never hands one window's figures to another.
describe('the statistics builder keeps one cached result per window', () => {
  // Every temporary data folder is removed after the block (TEST-LEAKS-1).
  const made: string[] = [];
  afterAll(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const build = async (tasks: unknown[] = []) => {
    const { statisticsData } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'stat-days-'));
    made.push(dir);
    const file = join(dir, 'queue.json');
    writeFileSync(file, JSON.stringify({ tasks }));
    writeFileSync(join(dir, 'times.jsonl'), '');
    const ctx = { ROOT: dir, MAIN_TREE: dir, FOLDER: dir, REAL: { FOLDER: dir }, FILE: file, PLAN_FILE: join(dir, 'plans.json'), TIME_LOG: join(dir, 'times.jsonl'), revertedNow: () => [] };
    return statisticsData(ctx);
  };

  it('each window builds its own figures, and asking again gives the cached result', async () => {
    const st = await build();
    const w7 = st.statistics(7);
    const w28 = st.statistics(28);
    expect(w7.data.windowDays).toBe(7);
    expect(w7.data.sections.windowDays).toBe(7);
    expect(w7.data.inOutPerDay).toHaveLength(7);
    expect(w28.data.windowDays).toBe(28);
    expect(w28.data.sections.windowDays).toBe(28);
    expect(w28.data.inOutPerDay).toHaveLength(28);
    expect(w7.version).not.toBe(w28.version);
    // Back to 7 after 28: the same cached entry, not a rebuild and not the 28-day one.
    expect(st.statistics(7)).toBe(w7);
    expect(st.statistics(28)).toBe(w28);
  });

  it('no window or one that is not 7, 14 or 28 shares the 14-day entry; a reset empties every window', async () => {
    const st = await build();
    const w14 = st.statistics();
    expect(w14.data.windowDays).toBe(14);
    expect(st.statistics(14)).toBe(w14);
    expect(st.statistics(30)).toBe(w14);
    const w7 = st.statistics(7);
    st.resetStatistics();
    expect(st.statistics(7)).not.toBe(w7);
    expect(st.statistics(14)).not.toBe(w14);
  });

  // ST-C-WINDOW-1: the builder hands its window to the Blockers figures. A block 20 days old is outside 7 (and outside
  // the 14-day default the helper falls back to), inside 28: without the wiring the 28-day build would miss it.
  it('Blockers follow the window the builder is asked for: a block 20 days old shows at 28 days, not at 7', async () => {
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const st = await build([{ id: 'OLD-1', status: 'running', blocks: [{ code: 'owner', from: ago(20), to: ago(19) }] }]);
    expect(st.statistics(7).data.blockers).toEqual([]);
    expect(st.statistics(28).data.blockers.map((r: { code: string; count: number }) => `${r.code}=${r.count}`)).toEqual(['owner=1']);
  });

  // FIX-STATS-RACE-1 (M19): the night dialog waits had a fixed 14 nights, so a 28-day window gave a green line for
  // half its nights. Each window now has one night per day.
  it('Dialog waits at night follow the window: 7, 14 or 28 nights', async () => {
    const st = await build();
    expect(st.statistics(7).data.dialogNights.perNight).toHaveLength(7);
    expect(st.statistics(14).data.dialogNights.perNight).toHaveLength(14);
    expect(st.statistics(28).data.dialogNights.perNight).toHaveLength(28);
  });
});
