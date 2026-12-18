// =============================================================
// queueBoardStatsTop.test.ts: layer 1 of the Statistics tab (ST-B, queue-board/board/statistics.js).
//   - the header has one 7d | 14d | 28d window choice (14d by default, kept in the store) and the price note,
//   - exactly five top tiles in a fixed order, and none of their figures shows again lower on the page,
//   - the Needs attention strip draws nothing when no item fires, one line per item otherwise, and its links use the
//     same stat-section-<tab> ids the section folds are built with,
//   - the state line: "updating" after a window pick until the new answer, and a failed fetch over older figures,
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
type Node = { tag: string; id?: string; attr: Record<string, any>; children: (Node | string)[]; append: (...c: unknown[]) => void; addEventListener: () => void };
const flat = (children: unknown[]) => (children.flat(Infinity) as (Node | string)[]).filter((c) => c != null && (c as unknown) !== false);
// The board's el() builds DOM elements; this one builds plain objects with the same tag, attributes and children.
const el = (tag: string, attr: Record<string, any> | null, ...children: unknown[]): Node => {
  const n: Node = {
    tag,
    id: attr?.id,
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
const t = { stat: { data: { x: 1 } as unknown, version: 'v1' as string | null, error: null as string | null } };
const body = { tag: 'body' };
const asked: string[] = [];
const doc: { addEventListener: () => void; body: unknown; activeElement: unknown; getElementById: (id: string) => null } = {
  addEventListener: () => {},
  body,
  activeElement: body,
  getElementById: (id: string) => {
    asked.push(id);
    return null;
  },
};
const S = new Function(
  'el',
  'toggletip',
  'store',
  't',
  'openDecisions',
  'getStatistics',
  'window',
  'document',
  `${source}\nreturn { topRow, focusLine: statFocusLine,attentionStrip, attentionItems, statHead, statDays, setStatDays, refocusWindow, efficiencySectionOf, qualitySectionOf, statDuration, ATTENTION_ITEMS, sectionTargets, statSectionId, statSectionTab, openStatTab, statState, statUpdating, statTabList, refocusTab, concurrencyTooFew };`,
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
    expect(S.ATTENTION_ITEMS).toHaveLength(6);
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

describe('the Needs attention links find their sections', () => {
  it('every section tab an item links to is a drawn section with the id stat-section-<tab>', () => {
    const top = data().sections.top;
    const d = withTop({
      quota: { ...top.quota, pace_pct: 130, warn: true },
      growing: true,
      waiting: { ...top.waiting, oldest_min: 3000, oldest_warn: true },
      costAllIn: { ...top.costAllIn, share_pct: 40, warn: true },
    });
    const tabs = [...new Set<string>(S.attentionItems(d).map((x: { tab: string }) => x.tab))].filter((tab) => tab !== 'decisions');
    expect(tabs).toEqual(['cost', 'flow']);
    // The section ids statistics.js builds (statSection('<tab>', ...) for every lower section).
    const built = [...source.matchAll(/statSection\(\s*'([a-z]+)'/g)].map((m) => m[1]);
    for (const tab of tabs) {
      expect(built, tab).toContain(tab);
      expect(S.statSectionId(tab)).toBe(`stat-section-${tab}`);
      expect(S.statSectionTab({ id: S.statSectionId(tab) })).toBe(tab);
    }
    // A real fold carries the id, and the strip's targets read it back.
    const folds = [S.efficiencySectionOf(d), S.qualitySectionOf(d)];
    expect(folds.map((f: Node) => f.id)).toEqual(['stat-section-efficiency', 'stat-section-quality']);
    expect([...S.sectionTargets(folds)]).toEqual(['efficiency', 'quality']);
    // The link looks the fold up by the same id.
    asked.length = 0;
    S.openStatTab('flow');
    expect(asked).toEqual(['stat-section-flow']);
    // With the cost and flow sections drawn, every line of the strip has its link.
    const targets = S.sectionTargets(['cost', 'flow', 'quality', 'machine', 'efficiency'].map((tab) => ({ id: S.statSectionId(tab) })));
    for (const li of all(S.attentionStrip(d, targets), (x) => x.tag === 'li')) expect(all(li, (x) => x.tag === 'button')).toHaveLength(1);
  });
});

describe('the state line: updating after a pick, and a failed fetch over old figures', () => {
  it('nothing while the figures are current, and nothing before the first answer (the empty text says it)', () => {
    t.stat = { data: data(), version: 'v1', error: null };
    expect(S.statState(data())).toBeNull();
    expect(S.statState(null)).toBeNull();
  });

  it('after a pick: updating, with the old window named, until the new version arrives', () => {
    saved.set('queue-board-stat-days', '14');
    t.stat = { data: data(), version: 'v1', error: null };
    click(all(S.statHead(), (x) => x.attr['data-days'] === '7')[0]);
    const line = S.statState(t.stat.data);
    expect(line.attr.role).toBe('status');
    expect(line.attr['aria-busy']).toBe('true');
    expect(text(line)).toBe('Updating to the 7-day window … the figures below are the 14-day ones until then.');
    t.stat.version = 'v7';
    expect(S.statState({ ...data(), windowDays: 7 })).toBeNull();
  });

  it('a failed fetch shows even with older figures on the page', () => {
    t.stat = { data: data(), version: 'v1', error: 'HTTP 500' };
    const line = S.statState(t.stat.data);
    expect(line.attr.role).toBe('alert');
    expect(text(line)).toBe('Could not update the statistics: HTTP 500. The figures below are from the last answer (14 days).');
    // Also when the failure came after a pick (no version yet): the error wins over "updating".
    t.stat.version = null;
    expect(S.statState(t.stat.data).attr.role).toBe('alert');
    t.stat = { data: { x: 1 }, version: 'v1', error: null };
  });

  // STATS-INSTANT-1 fix round 1 (reviewer-tests#1:M1): a failed server refresh is named, never "Updating …" forever.
  it('a stale part (the refresh failed on the server) says why and from when; "updating" alone says Updating', () => {
    t.stat = { data: data(), version: 'v1', error: null, parts: { summary: { updating: true } } };
    expect(text(S.statUpdating())).toBe('Updating … the figures below are the last ones until the new ones are in.');
    t.stat.parts.cost = { updating: false, stale: { error: 'Unexpected token', since: 'not a date' } };
    const line = S.statUpdating();
    expect(line.attr.role).toBe('alert');
    expect(text(line)).toBe('Could not refresh: Unexpected token; showing data from the last answer.');
    t.stat = { data: { x: 1 }, version: 'v1', error: null };
  });

  // Fix round 2 (reviewer-tests#2:L1): a valid time, a fetch error wins, and no mark at all.
  it('statUpdating: a valid since is shown as a local time; a fetch error leaves it to statState; nothing marked gives null', () => {
    const since = '2026-12-18T10:00:00.000Z';
    t.stat = { data: data(), version: 'v1', error: null, parts: { cost: { updating: false, stale: { error: 'bad JSON', since } } } };
    expect(text(S.statUpdating())).toBe(`Could not refresh: bad JSON; showing data from ${new Date(since).toLocaleString()}.`);
    t.stat.error = 'HTTP 500';
    expect(S.statUpdating()).toBeNull();
    t.stat = { data: data(), version: 'v1', error: null, parts: { cost: { updating: false, stale: null } } };
    expect(S.statUpdating()).toBeNull();
    t.stat = { data: { x: 1 }, version: 'v1', error: null };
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

// FIX-STATS-RACE-1 (H7): getStatistics (board/top.js) runs alone with a stand-in api() whose answers the test releases
// one by one, so a window pick and a poll can land while a fetch runs.
const topSource = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'top.js'), 'utf8');
const fetchBlock = /let fetchingStat = false;[\s\S]*?\r?\nasync function getStatistics\(\) \{[\s\S]*?\r?\n\}/.exec(topSource)?.[0] ?? '';
const flush = () => new Promise((r) => setTimeout(r, 0));
// STATS-INSTANT-1: the fetch is in parts (?part=), so each request is answered by its URL: `answer('summary', …)`
// releases the open request for that part.
function fetcher(days = 14, tab = 'cost') {
  const st = { key: 'k', view: 'statistics', stat: { data: null as any, version: null as string | null, error: null as string | null, parts: undefined as any } };
  let now = days;
  let draws = 0;
  const asked: string[] = [];
  const open: { url: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  const api = (url: string) => {
    asked.push(url);
    return new Promise((resolve, reject) => open.push({ url, resolve, reject }));
  };
  // eslint-disable-next-line no-new-func
  const get = new Function('t', 'api', 'statDays', 'draw', 'statTabNow', `${fetchBlock}\nreturn getStatistics;`)(
    st,
    api,
    () => now,
    () => {
      draws++;
    },
    () => tab,
  ) as () => Promise<void>;
  // As setStatDays: the window saved, the version dropped, a fetch asked for.
  const pick = (n: number) => {
    now = n;
    st.stat.version = null;
    get();
  };
  /** Releases the open request for `part` (the first one asked), with an answer or (an Error) a failure. */
  const answer = async (part: string, value: unknown) => {
    const i = open.findIndex((o) => o.url.includes(`&part=${part}`));
    if (i < 0) throw new Error(`no open request for ${part}: ${open.map((o) => o.url).join(', ')}`);
    const [o] = open.splice(i, 1);
    if (value instanceof Error) o.reject(value);
    else o.resolve(value);
    await flush();
  };
  /** Answers every open request with its part's figures for `win` (or "unchanged"). */
  const answerAll = async (win: number, unchanged = false) => {
    while (open.length) {
      const part = /&part=(\w+)/.exec(open[0].url)![1];
      await answer(part, unchanged ? { unchanged: true } : { part, data: { windowDays: win, part }, version: `${part}-${win}` });
    }
  };
  const parts = (s: string) => s.split(',').map((p) => `/api/statistics?days=${now}&part=${p}`);
  return { st, get, pick, asked, open, answer, answerAll, parts, draws: () => draws };
}

describe('H7: a window pick during a running fetch', () => {
  it('the function is found in top.js', () => {
    expect(fetchBlock).toContain('statRefetch');
  });

  // STATS-INSTANT-1 (acceptance 3): the chosen tab's part first, the others after, each drawn as it arrives.
  it('the summary and the chosen tab are asked first; the other tabs as soon as the chosen tab answers', async () => {
    const f = fetcher(14, 'machine');
    f.get();
    expect(f.asked).toEqual(f.parts('summary,machine'));
    await f.answer('machine', { data: { windowDays: 14, part: 'machine' }, version: 'm1' });
    // The chosen tab fills at once (a draw), before the summary is in; the other tabs are asked then, without waiting
    // for the summary (reviewer-gap#1:L2).
    expect(f.draws()).toBe(1);
    expect(f.st.stat.parts.machine).toMatchObject({ days: 14, version: 'm1', data: { part: 'machine' } });
    expect(f.asked.slice(2)).toEqual(f.parts('cost,flow,quality'));
    // A ready tab draws while the summary is still out.
    await f.answer('flow', { data: { windowDays: 14, part: 'flow' }, version: 'f1' });
    expect(f.draws()).toBe(2);
    expect(f.st.stat.data).toBeNull();
    await f.answer('summary', { data: { windowDays: 14, part: 'summary' }, version: 's1' });
    expect(f.st.stat).toMatchObject({ data: { part: 'summary' }, version: 's1' });
    await f.answerAll(14);
    // One draw per part, each kept with its own version; nothing asked twice.
    expect(f.draws()).toBe(5);
    expect(Object.keys(f.st.stat.parts).sort()).toEqual(['cost', 'flow', 'machine', 'quality', 'summary']);
    expect(f.asked).toHaveLength(5);
  });

  it('a poll sends each part\'s version, and an "updating" mark that changes redraws once', async () => {
    const f = fetcher(14);
    f.get();
    await f.answerAll(14);
    const drawn = f.draws();
    f.get();
    expect(f.asked.slice(5, 7)).toEqual([
      '/api/statistics?days=14&part=summary&version=summary-14',
      '/api/statistics?days=14&part=cost&version=cost-14',
    ]);
    await f.answer('summary', { unchanged: true, updating: true });
    expect(f.st.stat.parts.summary.updating).toBe(true);
    expect(f.draws()).toBe(drawn + 1);
    await f.answerAll(14, true);
    expect(f.draws()).toBe(drawn + 1);
    // A failed server refresh on an "unchanged" answer: kept on the part and drawn once (the stale line).
    f.get();
    await f.answer('summary', { unchanged: true, updating: false, stale: { error: 'bad JSON', since: '2026-12-18T10:00:00Z' } });
    expect(f.st.stat.parts.summary).toMatchObject({ updating: false, stale: { error: 'bad JSON' } });
    expect(f.draws()).toBe(drawn + 2);
    await f.answerAll(14, true);
    // The refresh works again: an "unchanged" answer without the mark clears it and redraws once.
    f.get();
    await f.answer('summary', { unchanged: true, updating: false });
    expect(f.st.stat.parts.summary.stale).toBeNull();
    expect(f.draws()).toBe(drawn + 3);
    await f.answerAll(14, true);
    expect(f.draws()).toBe(drawn + 3);
  });

  it('a pick while a fetch runs is kept, the old window\'s answer is dropped, and the page ends on the chosen window', async () => {
    const f = fetcher(14);
    f.get();
    f.pick(28);
    // No new request while the first wave runs.
    expect(f.asked).toEqual(['/api/statistics?days=14&part=summary', '/api/statistics?days=14&part=cost']);
    await f.answer('summary', { data: { windowDays: 14 }, version: 's14' });
    await f.answer('cost', { data: { windowDays: 14 }, version: 'c14' });
    // The 14-day answers never reach the page, the rest of the 14-day parts is never asked; the fetch runs for 28.
    expect(f.st.stat).toMatchObject({ data: null, version: null });
    expect(f.st.stat.parts).toEqual({});
    expect(f.draws()).toBe(0);
    expect(f.asked.slice(2)).toEqual(f.parts('summary,cost'));
    await f.answerAll(28);
    expect(f.st.stat).toMatchObject({ data: { windowDays: 28, part: 'summary' }, version: 'summary-28', error: null });
    expect(f.draws()).toBe(5);
    expect(f.asked).toHaveLength(7);
  });

  it('never: an older answer overwrites a newer pick, also with two picks in a row (7 then 28 while 14 runs)', async () => {
    const f = fetcher(14);
    f.st.stat = { data: { windowDays: 14 }, version: 'v14', error: null, parts: undefined };
    f.get();
    f.pick(7);
    f.pick(28);
    await f.answer('summary', { data: { windowDays: 14 }, version: 'v14b' });
    await f.answer('cost', { data: { windowDays: 14 }, version: 'c14b' });
    expect(f.st.stat.data).toEqual({ windowDays: 14 });
    expect(f.st.stat.version).toBeNull();
    expect(f.asked.slice(2)).toEqual(f.parts('summary,cost'));
    await f.answerAll(28);
    expect(f.st.stat.data).toEqual({ windowDays: 28, part: 'summary' });
    expect(Object.values(f.st.stat.parts).map((p: any) => p.days)).toEqual([28, 28, 28, 28, 28]);
    expect(f.asked).toHaveLength(7);
  });

  it('an old window\'s failure is dropped too: no red banner for a window no longer shown', async () => {
    const f = fetcher(14);
    f.get();
    f.pick(7);
    await f.answer('summary', new Error('HTTP 500'));
    await f.answer('cost', new Error('HTTP 500'));
    expect(f.st.stat.error).toBeNull();
    expect(f.asked[2]).toBe('/api/statistics?days=7&part=summary');
  });

  it('a failed part shows the error once the round is over; the parts that came are kept', async () => {
    const f = fetcher(14);
    f.get();
    await f.answer('summary', { data: { windowDays: 14 }, version: 's' });
    await f.answer('cost', new Error('HTTP 503'));
    await f.answerAll(14);
    expect(f.st.stat.error).toBe('HTTP 503');
    expect(f.st.stat.parts.cost).toBeUndefined();
    expect(f.st.stat.parts.machine.version).toBe('machine-14');
  });

  it('a poll while a fetch runs is kept and runs after it', async () => {
    const f = fetcher(14);
    f.st.stat.version = 'v1';
    f.get();
    f.get();
    expect(f.asked).toHaveLength(2);
    // The first round's five parts, then the kept poll's five, and nothing more.
    await f.answerAll(14, true);
    expect(f.asked).toHaveLength(10);
    expect(f.asked.slice(5, 7)).toEqual(f.asked.slice(0, 2));
    expect(f.open).toHaveLength(0);
  });

  it('recovery: an "unchanged" answer after a failure clears the error and redraws, so the red banner goes', async () => {
    const f = fetcher(14);
    f.st.stat = { data: { windowDays: 14 }, version: 'v1', error: 'HTTP 500', parts: undefined };
    f.get();
    await f.answerAll(14, true);
    expect(f.st.stat.error).toBeNull();
    expect(f.draws()).toBe(1);
    // Unchanged without an earlier failure: no redraw.
    f.get();
    await f.answerAll(14, true);
    expect(f.draws()).toBe(1);
  });
});

describe('M20: check time by parallel tracks with only a few runs', () => {
  it('buckets under five runs are named with their counts, not "No timed check runs"', () => {
    expect(S.concurrencyTooFew([{ tracks: '1', n: 3 }, { tracks: '2', n: 0 }, { tracks: '3', n: 1 }])).toBe(
      'Too few timed check runs for a typical time (it needs 5 per row): 1 track: 3 runs, 3 tracks: 1 run.',
    );
    expect(S.concurrencyTooFew([{ tracks: '1', n: 0 }])).toBe('No timed check runs in the window yet.');
    expect(S.concurrencyTooFew(undefined)).toBe('No timed check runs in the window yet.');
  });
});

describe('M21: a focused stat tab is pulled back after a redraw only when the redraw took the focus', () => {
  const tabButton = (key: string) => all(S.statTabList('cost'), (x) => x.attr['data-tab'] === key && x.tag === 'button')[0];
  const focused: string[] = [];
  const root = { querySelector: (sel: string) => ({ focus: () => focused.push(sel) }) };

  it('a click on a spot that takes no focus (blur without relatedTarget, the tab still on the page) lets go', async () => {
    focused.length = 0;
    const tab = { isConnected: true };
    tabButton('flow').attr.onfocus();
    tabButton('flow').attr.onblur({ relatedTarget: null, currentTarget: tab });
    doc.activeElement = body;
    await Promise.resolve();
    S.refocusTab(root);
    expect(focused).toEqual([]);
  });

  it('a blur from the redraw removing the tab keeps it: the new tab gets the focus', async () => {
    focused.length = 0;
    tabButton('quality').attr.onfocus();
    tabButton('quality').attr.onblur({ relatedTarget: null, currentTarget: { isConnected: false } });
    doc.activeElement = body;
    await Promise.resolve();
    S.refocusTab(root);
    expect(focused).toEqual(['.stat-tabs [data-tab="quality"]']);
  });

  it('the browser window losing focus (the tab stays the active element) keeps it', async () => {
    focused.length = 0;
    const tab = { isConnected: true };
    tabButton('machine').attr.onfocus();
    doc.activeElement = tab;
    tabButton('machine').attr.onblur({ relatedTarget: null, currentTarget: tab });
    await Promise.resolve();
    doc.activeElement = body;
    S.refocusTab(root);
    expect(focused).toEqual(['.stat-tabs [data-tab="machine"]']);
  });
});

describe('M22: the window and tab choice work when the browser blocks storage', () => {
  // The board's store wrapper with blocked storage: reads give null, writes are lost.
  const blockedDoc = { ...doc, querySelectorAll: () => [], querySelector: () => null };
  const fetches: string[] = [];
  // eslint-disable-next-line no-new-func
  const B = new Function('el', 'toggletip', 'store', 't', 'openDecisions', 'getStatistics', 'window', 'document', `${source}\nreturn { statDays, setStatDays, statTabNow, chooseStatTab };`)(
    el,
    () => null,
    { getItem: () => null, setItem: () => {} },
    { stat: { data: null, version: 'v1', error: null } },
    () => {},
    () => fetches.push('fetch'),
    { addEventListener: () => {} },
    blockedDoc,
  ) as Record<string, any>;

  it('a window pick holds while the page is open, and fetches', () => {
    expect(B.statDays()).toBe(14);
    B.setStatDays(28);
    expect(B.statDays()).toBe(28);
    expect(fetches).toEqual(['fetch']);
    B.setStatDays(7);
    expect(B.statDays()).toBe(7);
  });

  it('a tab choice holds through a redraw', () => {
    expect(B.statTabNow()).toBe('cost');
    B.chooseStatTab('machine');
    expect(B.statTabNow()).toBe('machine');
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
