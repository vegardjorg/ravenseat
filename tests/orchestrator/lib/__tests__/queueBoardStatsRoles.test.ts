// =============================================================
// queueBoardStatsRoles.test.ts: the Roles and models card and the 1 h cache line (ST-INSIGHT-ROLES).
//   - data/statistics.mjs rolesAndModels: per agent role (the orchestrator as its own row), per model and per effort
//     the runs, cost and fix rate from fixture rows; the 1 h cache line and its attention threshold; the error state,
//   - board/statistics.js: the table rows, too few under 5 runs, the empty and error lines, the 1 h cache text, the
//     thinking share in the "?" extras and the Needs attention item.
// A unit file: the board functions run alone with a stub `el` (a plain tree), no DOM and no process.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const source = readFileSync(join(root, 'board', 'statistics.js'), 'utf8');
const helpSource = readFileSync(join(root, 'board', 'helptexts.js'), 'utf8');
const fnNamed = (name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];

type Node = { tag: string; attrs: Record<string, unknown> | null; kids: unknown[] };
const stubEl = (tag: string, attrs: Record<string, unknown> | null, ...kids: unknown[]): Node => ({
  tag,
  attrs,
  kids: kids.flat().filter((k) => k != null && k !== false),
});
const textOf = (n: unknown): string =>
  n && typeof n === 'object' ? [String((n as Node).attrs?.text ?? ''), ...(n as Node).kids.map(textOf)].join(' ') : n == null ? '' : String(n);
const find = (n: unknown, pred: (x: Node) => boolean): Node[] => {
  if (!n || typeof n !== 'object') return [];
  const x = n as Node;
  return [...(pred(x) ? [x] : []), ...x.kids.flatMap((k) => find(k, pred))];
};

// eslint-disable-next-line no-new-func
const HELP_TEXTS = new Function(`${helpSource}; return HELP_TEXTS;`)() as Record<string, { tip: string }>;
const counts = (x: number, d = 0) => Number(x).toFixed(d);
const usd = (x: number) => `$${Number(x).toFixed(2)}`;
const thousand = (x: number) => `${counts(Number(x) / 1000)}k`;
// The table builder records its head and rows, so the cells are read without a DOM.
const metricsTableOf = (head: string[], rows: string[][]) => stubEl('table', { head, rows });
const scrollBox = (x: unknown) => stubEl('div', { class: 'scroll' }, x);
const cardTitle = (id: string, text: string, help: string) => stubEl('h4', { id, help }, text);

// The "?" a remark line carries, recorded with its key (tips.js shows and announces the key's tip).
const toggletip = (id: string, o: { label?: string } = {}) => stubEl('button', { 'data-toggletip-id': id, label: o.label });
const NAMES = ['rolesRowCells', 'rolesModelsCard', 'cache1hText', 'thinkingText', 'tokenCardLines', 'remarkLine', 'cache1hAttention', 'graph', 'costSectionOf'];

let B: {
  rolesRowCells: (r: unknown, min?: number) => string[];
  rolesModelsCard: (c: unknown, days?: number, view?: string) => Node | null;
  cache1hText: (x: unknown) => string | null;
  thinkingText: (roles: unknown) => string | null;
  tokenCardLines: (roles: unknown) => { text: string; help: string }[];
  remarkLine: (x: unknown) => Node;
  cache1hAttention: (x: unknown) => { text: string; tab: string } | null;
  graph: (title: string, content: unknown, explanation: unknown[], o?: Record<string, unknown>) => Node;
  costSectionOf: (d: unknown) => Node;
};
let modelsCardCalls = 0;
let D: Record<string, any>;

beforeAll(async () => {
  // The named functions run as written; every other board name they reach (the chart builders, folds, the cost detail)
  // is a stub node, so costSectionOf runs whole without a DOM. Built-ins (Math, Number, ...) stay the real ones.
  const own: Record<string, unknown> = {
    el: stubEl,
    counts,
    usd,
    thousand,
    metricsTableOf,
    scrollBox,
    cardTitle,
    toggletip,
    HELP_TEXTS,
    helpText: (id: string) => HELP_TEXTS[id] ?? null,
    plural: (n: number, w: string) => `${n} ${w}`,
    chartCrossed: () => null,
    dayValuesFold: () => null,
    modelsCard: () => {
      modelsCardCalls += 1;
      return stubEl('section', { 'data-card': 'models-fallback' });
    },
    rolesView: 'role',
  };
  const env = new Proxy(own, {
    has: (o, k) => typeof k === 'string' && (k in o || !(k in globalThis)),
    get: (o, k) => (k in o ? o[k as string] : k === Symbol.unscopables ? undefined : (...a: unknown[]) => stubEl(`stub:${String(k)}`, null, ...a.filter((x) => (x as Node)?.kids))),
    set: (o, k, v) => ((o[k as string] = v), true),
  });
  // eslint-disable-next-line no-new-func
  B = new Function('env', `with (env) { ${NAMES.map(fnNamed).join('\n')}; return { ${NAMES.join(', ')} }; }`)(env);
  D = await import(join(root, 'data', 'statistics.mjs'));
});

const DAY = 86_400_000;
const now = Date.parse('2026-12-18T12:00:00Z');
const ago = (d: number) => new Date(now - d * DAY).toISOString();

/** Usage events: 6 track agents and 2 reviewer agents in the window, one track event before it. */
const events = [
  ...[1, 2, 3, 4, 5, 6].map((i) => ({
    time: ago(1),
    type: 'track',
    agent: `t${i}`,
    usd: 2,
    tokens: { output: 1000, cache_read: 10_000, cache_written_1h: 300_000 },
    cache_read_after_5m: 500,
    output_split: { thinking: 400, text: 300, tool_args: 300 },
  })),
  ...[1, 2].map((i) => ({ time: ago(2), type: 'security', agent: `r${i}`, usd: 1, tokens: { output: 100 } })),
  { time: ago(30), type: 'track', agent: 'old', usd: 50, tokens: { output: 1 } },
];
const orchestrator = {
  state: 'ok',
  sessions: 3,
  usd: 4,
  by_kind: { input: 1, cache_read: 1, cache_write: 1, cache_expiry: 0, output: 1 },
  tokens: { input: 1, output: 1, cache_read: 0, cache_written_5m: 0, cache_written_1h: 0, cache_read_after_5m: null },
};
const task = (id: string, model: string, fixRounds: number) => ({
  id,
  status: 'done',
  class: 'K',
  started: ago(1),
  cost: { usd: 3, agents: [{ agent: `${id}-a`, type: 'track', usd: 3 }], phases: { fix_rounds: fixRounds } },
});
const queue = { tasks: [task('A', 'opus', 1), task('B', 'opus', 0), task('C', 'sonnet', 2)] };
const rows = [
  { agent_id: 'A-a', model: 'opus', effort: 'high' },
  { agent_id: 'B-a', model: 'opus', effort: 'high' },
  { agent_id: 'C-a', model: 'sonnet', effort: 'low' },
];
const input = (over: Record<string, unknown> = {}) => ({
  events,
  rows,
  queue,
  orchestrator,
  from: now - 14 * DAY,
  to: now + 1,
  isReviewer: (t: string) => t === 'security',
  ...over,
});

describe('rolesAndModels: the payload from fixture rows', () => {
  it('per role runs, cost and fix rate, the orchestrator its own row, the thinking share, window only', () => {
    const { roles } = D.rolesAndModels(input());
    expect(roles.state).toBe('ok');
    const by = Object.fromEntries(roles.rows.map((r: any) => [r.name, r]));
    expect(by.track).toMatchObject({ runs: 6, usd: 12, fix_rate: 1, thinking_pct: 40 });
    expect(by.security).toMatchObject({ runs: 2, usd: 2, fix_rate: null, thinking_pct: null });
    expect(by.orchestrator).toMatchObject({ runs: 3, usd: 4, fix_rate: null });
    // Numbers only: no token detail in the rows.
    expect(by.track.tokens).toBeUndefined();
  });

  it('per model and per effort: tasks, cost and fix rounds per task', () => {
    const { models } = D.rolesAndModels(input());
    expect(models.state).toBe('ok');
    expect(models.model).toEqual([
      { name: 'opus', runs: 2, usd: 6, fix_rounds: 1, fix_rate: 0.5 },
      { name: 'sonnet', runs: 1, usd: 3, fix_rounds: 2, fix_rate: 2 },
    ]);
    expect(models.effort.map((r: any) => r.name)).toEqual(['high', 'low']);
  });

  it('no orchestrator reading: no orchestrator row; nothing in the window: empty', () => {
    expect(D.rolesAndModels(input({ orchestrator: { state: 'empty' } })).roles.rows.map((r: any) => r.name)).not.toContain('orchestrator');
    const empty = D.rolesAndModels(input({ events: [], queue: { tasks: [] }, orchestrator: null }));
    expect(empty.roles.state).toBe('empty');
    expect(empty.models.state).toBe('empty');
  });

  it('a broken input gives the error state, not a throw', () => {
    const out = D.rolesAndModels(input({ isReviewer: () => { throw new Error('boom'); } }));
    expect(out.models).toEqual({ state: 'error', error: 'boom' });
    expect(out.roles.state).toBe('ok');
  });
});

describe('cache1hLine: the 1 h vs 5 min verdict and the attention threshold', () => {
  const role = (written: number, read: number, after: number | null) => ({ tokens: { cache_written_1h: written, cache_read: read, cache_read_after_5m: after } });

  it('under 10 % read after 5 min: 5m likely cheaper; 10 % or more: 1h pays off', () => {
    expect(D.cache1hLine([role(2e6, 1000, 50)])).toEqual({ written: 2e6, read_after_5m_pct: 5, verdict: '5m', attention: true });
    expect(D.cache1hLine([role(2e6, 1000, 100)])).toMatchObject({ read_after_5m_pct: 10, verdict: '1h', attention: false });
  });

  it('attention only with at least 1M tokens written at 1 h', () => {
    expect(D.cache1hLine([role(999_999, 1000, 0)]).attention).toBe(false);
    expect(D.cache1hLine([role(1_000_000, 1000, 0)]).attention).toBe(true);
    expect(D.CACHE_1H_MIN_PCT).toBe(10);
    expect(D.CACHE_1H_ATTENTION_TOKENS).toBe(1_000_000);
  });

  it('no verdict without a 1 h write or without a recorded read gap', () => {
    expect(D.cache1hLine([role(0, 1000, 10)]).verdict).toBeNull();
    expect(D.cache1hLine([role(2e6, 1000, null)])).toMatchObject({ read_after_5m_pct: null, verdict: null, attention: false });
    expect(D.cache1hLine(null)).toMatchObject({ written: 0, verdict: null });
  });
});

describe('the Roles and models card', () => {
  const c = (over: Record<string, unknown> = {}) => ({
    roles: {
      state: 'ok',
      rows: [
        { name: 'track', runs: 6, usd: 12, fix_rate: 0.4, thinking_pct: 40 },
        { name: 'orchestrator', runs: 3, usd: 4, fix_rate: null, thinking_pct: null },
      ],
      cache1h: { written: 2e6, read_after_5m_pct: 5, verdict: '5m', attention: true },
    },
    models: { state: 'ok', model: [{ name: 'opus', runs: 8, usd: 9, fix_rate: 0.25 }], effort: [{ name: 'high', runs: 2, usd: 1, fix_rate: 1 }] },
    ...over,
  });
  const table = (n: Node | null) => find(n, (x) => x.tag === 'table')[0]?.attrs as { head: string[]; rows: string[][] } | undefined;

  it('table rows per role, the orchestrator as its own row with a dash; a fix rate under 5 runs says too few', () => {
    const card = B.rolesModelsCard(c(), 14, 'role')!;
    const t = table(card)!;
    expect(t.head).toEqual(['Role', 'Agents', 'Cost', 'Fix rate']);
    expect(t.rows).toEqual([
      ['track', '6', '$12.00', '40 %'],
      ['Orchestrator', '3', '$4.00', '-'],
    ]);
    // The orchestrator under 5 sessions is no reason for the too-few line.
    expect(textOf(card)).not.toContain('too few for a fix rate');
    expect(B.rolesRowCells({ name: 'orchestrator', runs: 9, usd: 1, fix_rate: 0.5 })[3]).toBe('-');
    expect(B.rolesRowCells({ name: 'x', runs: 5, usd: 1, fix_rate: null })[3]).toBe('-');
    expect(B.rolesRowCells({ name: 'x', runs: 4, usd: 1, fix_rate: 0.1 })[3]).toBe('too few');
    expect(B.rolesRowCells({ name: 'x', runs: 5, usd: 1, fix_rate: 0.1 })[3]).toBe('10 %');
  });

  it('the model and effort views, and three view buttons with the current one pressed', () => {
    const card = B.rolesModelsCard(c(), 14, 'model')!;
    expect(table(card)!.head).toEqual(['Model', 'Tasks', 'Cost', 'Fix rate']);
    expect(table(card)!.rows).toEqual([['opus', '8', '$9.00', '25 %']]);
    const buttons = find(card, (x) => x.tag === 'button');
    expect(buttons.map((b) => [b.attrs!.text, b.attrs!['aria-pressed']])).toEqual([
      ['Role', 'false'],
      ['Model', 'true'],
      ['Effort', 'false'],
    ]);
    const effort = B.rolesModelsCard(c(), 14, 'effort')!;
    expect(table(effort)!.rows).toEqual([['high', '2', '$1.00', 'too few']]);
    expect(textOf(effort)).toContain('Under 5 tasks: too few for a fix rate.');
    expect(find(card, (x) => x.tag === 'h4')[0].attrs!.help).toBe('stat.roles.card');
  });

  it('empty and error states in place of the table; no data at all: no card', () => {
    const empty = B.rolesModelsCard(c({ roles: { state: 'empty', rows: [] } }), 7, 'role')!;
    expect(table(empty)).toBeUndefined();
    expect(textOf(empty)).toContain('No agent runs in the last 7 days.');
    const error = B.rolesModelsCard(c({ models: { state: 'error', error: 'boom' } }), 14, 'model')!;
    expect(table(error)).toBeUndefined();
    expect(textOf(error)).toContain('Could not build this view; reload the board.');
    expect(textOf(error)).not.toContain('boom');
    expect(B.rolesModelsCard({ phases: [] }, 14, 'role')).toBeNull();
    expect(B.rolesModelsCard(null, 14, 'role')).toBeNull();
  });
});

describe('the tokens card: the 1 h cache line, the thinking share and the attention item', () => {
  it('one line: written, share read after 5 min and the verdict', () => {
    expect(B.cache1hText({ written: 2.5e6, read_after_5m_pct: 5, verdict: '5m' })).toBe('1h cache: 2.5M tokens written, 5 % read after 5 min: 5m likely cheaper.');
    expect(B.cache1hText({ written: 300_000, read_after_5m_pct: 12.5, verdict: '1h' })).toBe('1h cache: 300k tokens written, 12.5 % read after 5 min: 1h pays off.');
    expect(B.cache1hText({ written: 1e6, read_after_5m_pct: null, verdict: null })).toContain('not recorded yet');
    expect(B.cache1hText({ written: 0 })).toBeNull();
    expect(B.cache1hText(undefined)).toBeNull();
  });

  it('the thinking share per role is visible text with its own "?" (its tip is the registry text tips.js announces)', () => {
    const roles = {
      state: 'ok',
      rows: [
        { name: 'track', thinking_pct: 40 },
        { name: 'security', thinking_pct: null },
      ],
      cache1h: { written: 2e6, read_after_5m_pct: 5, verdict: '5m' },
    };
    const lines = B.tokenCardLines(roles);
    expect(lines.map((x) => [x.text, x.help])).toEqual([
      ['1h cache: 2.0M tokens written, 5 % read after 5 min: 5m likely cheaper.', 'stat.roles.cache1h'],
      ['Thinking share of output: track 40 %.', 'stat.roles.thinking'],
    ]);
    const line = B.remarkLine(lines[1]);
    expect(line.attrs!.class).toBe('graph-remark');
    expect(line.kids[0]).toBe('Thinking share of output: track 40 %.');
    expect(find(line, (x) => x.tag === 'button')[0].attrs!['data-toggletip-id']).toBe('stat.roles.thinking');
    expect(B.thinkingText({ state: 'error' })).toBeNull();
    expect(B.tokenCardLines({ state: 'ok', rows: [{ name: 'x', thinking_pct: null }] })).toEqual([]);
  });

  it('graph() draws the lines as visible remarks, none on an empty chart', () => {
    const lines = [{ text: 'Thinking share of output: track 40 %.', help: 'stat.roles.thinking', label: 'Thinking share' }];
    const card = B.graph('Tokens', stubEl('svg', null), [], { help: 'stat.chart.tokens', lines });
    const remarks = find(card, (x) => x.attrs?.class === 'graph-remark');
    expect(remarks.map((r) => r.kids[0])).toEqual(['Thinking share of output: track 40 %.']);
    const empty = { tag: 'p', attrs: null, kids: [], classList: { contains: (k: string) => k === 'empty' } };
    expect(find(B.graph('Tokens', empty, [], { help: 'stat.chart.tokens', lines }), (x) => x.attrs?.class === 'graph-remark')).toEqual([]);
  });

  it('the attention item only when the data flags it (under 10 % and at least 1M written)', () => {
    expect(B.cache1hAttention({ attention: true, read_after_5m_pct: 4 })).toEqual({
      text: 'The 1h cache: only 4 % of reads come after 5 min, so the 5m cache is likely cheaper.',
      tab: 'cost',
    });
    expect(B.cache1hAttention({ attention: false, read_after_5m_pct: 4 })).toBeNull();
    expect(B.cache1hAttention(null)).toBeNull();
    expect(source).toContain('(d) => cache1hAttention(d.sections?.cost?.roles?.cache1h),');
  });

  it('costSectionOf: the Cost tab carries the Roles and models card and the token lines; older data falls back to the model card', () => {
    const d = (cost: Record<string, unknown>) => ({
      windowDays: 14,
      nightWindow: '23-06',
      keyFigures: { dailyBudget: null },
      costPerDay: [{ day: '2026-12-01', usd: 2, night: 1, orchestrator: 1 }],
      orchestratorDays: { state: 'ok' },
      metrics: { agents: 1, perModel: [{ model: 'opus', known: true, usd: 1, turns: 1, share: 100 }] },
      sections: {
        cost: {
          phases: [],
          fixShare: null,
          tokenMix: [],
          cacheWriteShare: null,
          cacheExpiry: [],
          context: { points: [], cap: 300_000, near: 0, source: 'default', compactions: 0 },
          ...cost,
        },
      },
    });
    const roles = {
      state: 'ok',
      rows: [{ name: 'track', runs: 6, usd: 12, fix_rate: 0.4, thinking_pct: 40 }],
      cache1h: { written: 2e6, read_after_5m_pct: 5, verdict: '5m', attention: true },
    };
    const before = modelsCardCalls;
    const tab = B.costSectionOf(d({ roles, models: { state: 'ok', model: [], effort: [] } }));
    expect(find(tab, (x) => x.attrs?.['data-card'] === 'roles-models')).toHaveLength(1);
    expect(modelsCardCalls).toBe(before);
    const tokens = find(tab, (x) => x.tag === 'figure' && x.attrs?.['data-help'] === 'stat.chart.tokens');
    expect(tokens).toHaveLength(1);
    // The token chart is a stub node (no .empty), so both lines are drawn under it.
    expect(find(tokens[0], (x) => x.attrs?.class === 'graph-remark').map((r) => r.kids[0])).toEqual([
      '1h cache: 2.0M tokens written, 5 % read after 5 min: 5m likely cheaper.',
      'Thinking share of output: track 40 %.',
    ]);
    const old = B.costSectionOf(d({}));
    expect(find(old, (x) => x.attrs?.['data-card'] === 'roles-models')).toHaveLength(0);
    expect(find(old, (x) => x.attrs?.['data-card'] === 'models-fallback')).toHaveLength(1);
    expect(modelsCardCalls).toBe(before + 1);
  });

  it('the help texts are plain and under 200 characters', () => {
    for (const k of ['stat.roles.card', 'stat.roles.cache1h', 'stat.roles.thinking']) {
      expect(HELP_TEXTS[k]?.tip, k).toBeTruthy();
      expect(HELP_TEXTS[k].tip.length, k).toBeLessThan(200);
    }
  });
});
