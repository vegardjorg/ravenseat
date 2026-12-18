// =============================================================
// queueBoardStatsUnit.test.ts: the Statistics tab's insight cards, one shared statistics.js and helptexts.js load.
// TEST-CONSOLIDATE-1 (test audit 18.12) merged queueBoardStatsRoles.test.ts and queueBoardStatsAutonomy.test.ts here
// and TEST-CONSOLIDATE-2 the Statistics sub-tabs (at the end). The header, tiles and fetch tests (the Top file) stay in
// their own file for now (see TEST-CONSOLIDATE-2's report).
//
// Roles and models (ST-INSIGHT-ROLES): the Roles and models card and the 1 h cache line.
//   - data/statistics.mjs rolesAndModels: per agent role (the orchestrator as its own row), per model and per effort
//     the runs, cost and fix rate from fixture rows; the 1 h cache line and its attention threshold; the error state,
//   - board/statistics.js: the table rows, too few under 5 runs, the empty and error lines, the 1 h cache text, the
//     thinking share in the "?" extras and the Needs attention item.
// Autonomy (ST-INSIGHT-AUTONOMY): the Automatic steps and Agreement with recommendations tables under Autonomy and your
// time.
//   - data/statistics.mjs autonomySection: per step completed, failed and done by hand first from autonomy log rows
//     (lib/autonomyLog.js usageCounters, window only), per category the agreement (lib/decisionRows.js agreement), and
//     the error state of each part on its own,
//   - board/statistics.js: the two tables, the empty, too-few and error lines, and the "?" keys in helptexts.js.
// A unit file: the board functions run alone with a stub `el` (a plain tree), no DOM and no process.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const source = readFileSync(join(root, 'board', 'statistics.js'), 'utf8');
const helpSource = readFileSync(join(root, 'board', 'helptexts.js'), 'utf8');
const fnNamed = (name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
// eslint-disable-next-line no-new-func
const HELP_TEXTS = new Function(`${helpSource}; return HELP_TEXTS;`)() as Record<string, { tip: string }>;
const loadData = () => import(join(root, 'data', 'statistics.mjs'));

type Node = { tag: string; attrs: Record<string, unknown> | null; kids: unknown[] };
const stubEl = (tag: string, attrs: Record<string, unknown> | null, ...kids: unknown[]): Node => ({
  tag,
  attrs,
  kids: kids.flat().filter((k) => k != null && k !== false),
});
const textOf = (n: unknown): string =>
  Array.isArray(n)
    ? n.map(textOf).join(' ')
    : n && typeof n === 'object' ? [String((n as Node).attrs?.text ?? ''), ...(n as Node).kids.map(textOf)].join(' ') : n == null ? '' : String(n);
const find = (n: unknown, pred: (x: Node) => boolean): Node[] => {
  if (!n || typeof n !== 'object') return [];
  if (Array.isArray(n)) return n.flatMap((k) => find(k, pred));
  const x = n as Node;
  return [...(pred(x) ? [x] : []), ...x.kids.flatMap((k) => find(k, pred))];
};
// The "?" a remark line carries, recorded with its key (tips.js shows and announces the key's tip).
const toggletip = (id: string, o: { label?: string } = {}) => stubEl('button', { 'data-toggletip-id': id, label: o.label });
const scrollBox = (x: unknown) => stubEl('div', { class: 'scroll' }, x);
const cardTitle = (id: string, text: string, help: string) => stubEl('h4', { id, help }, text);

/** The named board functions, run as written inside `with (env)` over these own names. */
const boardFns = (names: string[], env: object) =>
  // eslint-disable-next-line no-new-func
  new Function('env', `with (env) { ${names.map(fnNamed).join('\n')}; return { ${names.join(', ')} }; }`)(env);

const DAY = 86_400_000;
const now = Date.parse('2026-12-18T12:00:00Z');
const ago = (d: number) => new Date(now - d * DAY).toISOString();

// =====================================================================================================================
// Roles and models (ST-INSIGHT-ROLES)
// =====================================================================================================================

describe('Roles and models (ST-INSIGHT-ROLES)', () => {
  const counts = (x: number, d = 0) => Number(x).toFixed(d);
  const usd = (x: number) => `$${Number(x).toFixed(2)}`;
  const thousand = (x: number) => `${counts(Number(x) / 1000)}k`;
  // The table builder records its head and rows, so the cells are read without a DOM.
  const metricsTableOf = (head: string[], rows: string[][]) => stubEl('table', { head, rows });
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
    B = boardFns(NAMES, env);
    D = await loadData();
  });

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
});

// =====================================================================================================================
// Autonomy (ST-INSIGHT-AUTONOMY)
// =====================================================================================================================

describe('Autonomy (ST-INSIGHT-AUTONOMY)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js') as any;
  const tables = (n: unknown) => find(n, (x) => x.tag === 'table').map((t) => t.attrs as { head: string[]; rows: string[][] });
  const NAMES = ['answerTime', 'stepName', 'autonomyTables', 'autonomyCard', 'figureRowsShown', 'figureCard'];

  let B: {
    answerTime: (m: unknown) => string;
    autonomyTables: (a: unknown, days?: number) => Node[];
    autonomyCard: (f: unknown, a?: unknown, days?: number) => Node;
  };
  let D: Record<string, any>;

  beforeAll(async () => {
    const own: Record<string, unknown> = {
      el: stubEl,
      counts: (x: number, d = 0) => Number(x).toFixed(d),
      plural: (n: number, w: string) => `${n} ${w}`,
      figureValue: (x: unknown) => (x == null ? '-' : String(x)),
      metricsTableOf: (head: string[], rows: string[][], o: { labelledBy?: string } = {}) => stubEl('table', { head, rows, 'aria-labelledby': o.labelledBy }),
      scrollBox,
      cardTitle,
      toggletip,
    };
    const env = new Proxy(own, {
      has: (o, k) => typeof k === 'string' && (k in o || !(k in globalThis)),
      get: (o, k) => (k in o ? o[k as string] : k === Symbol.unscopables ? undefined : (...a: unknown[]) => stubEl(`stub:${String(k)}`, null, ...a)),
    });
    B = boardFns(NAMES, env);
    D = await loadData();
  });

  const log = (o: Record<string, unknown>) => ({ schema: 'ravenseat.autonomy-log.v1', time: ago(1), session: null, mode: null, head: 'abc1234', ...o });

  /** Autonomy log rows: receive completed twice, failed once and once by hand first; a defer act done; a skip-only step. */
  const steps = [
    log({ step: 'receive', task: 'A', kind: 'completed' }),
    log({ step: 'receive', task: 'B', kind: 'completed' }),
    log({ step: 'receive', task: 'C', kind: 'failed' }),
    log({ step: 'receive', task: 'D', kind: 'skip', reason: AU.RECEIVE_CLAIMED }),
    log({ step: 'receive', task: 'E', kind: 'completed', time: ago(30) }), // before the window
    log({ step: 'defer', task: 'F', kind: 'defer', outcome: 'done' }),
    log({ step: 'wire', task: 'G', kind: 'skip', reason: 'no wiring lines' }),
  ];
  const decision = (category: string, followed: boolean | null, waitMin: number) => ({
    time: ago(1),
    event: 'decision',
    category,
    followed,
    asked_at: new Date(now - DAY - waitMin * 60_000).toISOString(),
    answered_at: ago(1),
  });
  const decisions = [
    ...[10, 20, 30, 40, 50].map((w, i) => decision('dependency', i < 4, w)),
    decision('product', true, 5),
    decision('product', null, 5),
  ];
  const input = (over: Record<string, unknown> = {}) => ({ readSteps: () => steps, decisions, from: now - 14 * DAY, to: now + 1, ...over });

  describe('autonomySection: the payload', () => {
    it('per step completed, failed and by hand first in the window; a step with only skips is left out', () => {
      const { steps: s } = D.autonomySection(input());
      expect(s.state).toBe('ok');
      expect(s.rows).toEqual([
        { step: 'defer', completed: 1, failed: 0, manualFirst: 0 },
        { step: 'receive', completed: 2, failed: 1, manualFirst: 1 },
      ]);
    });

    it('per category the followed share and the median answer time, followed true or false only', () => {
      const { agreement } = D.autonomySection(input());
      expect(agreement.state).toBe('ok');
      expect(agreement.min).toBe(5);
      expect(agreement.rows.map((r: any) => [r.category, r.answered, r.followed, r.pct, r.median_answer_min])).toEqual([
        ['dependency', 5, 4, 80, 30],
        ['product', 1, 1, null, 5],
      ]);
    });

    it('empty: no rows in the window', () => {
      const out = D.autonomySection(input({ readSteps: () => [], decisions: [] }));
      expect(out.steps).toEqual({ state: 'empty', rows: [] });
      expect(out.agreement).toMatchObject({ state: 'empty', rows: [] });
    });

    it('error: an unreadable autonomy log or time log stops only its own part', () => {
      const out = D.autonomySection(
        input({
          readSteps: () => {
            throw Object.assign(new Error('denied'), { code: 'EACCES' });
          },
        }),
      );
      expect(out.steps).toEqual({ state: 'error', error: 'EACCES' });
      expect(out.agreement.state).toBe('ok');
      const bad = D.autonomySection(input({ decisionsError: 'EACCES' }));
      expect(bad.agreement).toEqual({ state: 'error', error: 'EACCES' });
      expect(bad.steps.state).toBe('ok');
    });
  });

  describe('the board: Automatic steps and Agreement with recommendations', () => {
    const a = (over: Record<string, unknown> = {}) => ({
      steps: { state: 'ok', rows: [{ step: 'receive', completed: 2, failed: 1, manualFirst: 1 }] },
      agreement: {
        state: 'ok',
        min: 5,
        rows: [
          { category: 'dependency', title: 'New libraries', answered: 5, followed: 4, pct: 80, median_answer_min: 30 },
          { category: 'product', title: 'Product', answered: 2, followed: 1, pct: null, median_answer_min: 150 },
        ],
      },
      ...over,
    });

    it('two tables with their rows; under 5 answers the share says too few, with the line under it', () => {
      const t = tables(B.autonomyTables(a(), 14));
      expect(t[0]).toEqual({ head: ['Step', 'Completed', 'Failed', 'By hand first'], rows: [['Receive', '2', '1', '1']], 'aria-labelledby': 'autonomy-steps-title' });
      expect(t[1].head).toEqual(['Category', 'Followed', 'Answers', 'Median answer time']);
      expect(t[1].rows).toEqual([
        ['New libraries', '80 %', '5', '30 min'],
        ['Product', 'too few', '2', '2.5 h'],
      ]);
      expect(textOf(B.autonomyTables(a(), 14))).toContain('Under 5 answers in a category: too few for a share.');
    });

    it('each table has a heading with its "?" (a helptexts key with a plain tip)', () => {
      const tips = find(B.autonomyTables(a(), 14), (x) => x.tag === 'button').map((b) => b.attrs!['data-toggletip-id']);
      expect(tips).toEqual(['stat.autonomy.steps', 'stat.autonomy.agreement']);
      for (const k of tips as string[]) {
        expect(HELP_TEXTS[k]?.tip, k).toBeTruthy();
        expect(HELP_TEXTS[k].tip.length, k).toBeLessThan(200);
      }
    });

    it('empty and error lines in place of the tables; the error says what to do, never the internals', () => {
      const empty = B.autonomyTables(a({ steps: { state: 'empty', rows: [] }, agreement: { state: 'empty', rows: [] } }), 7);
      expect(tables(empty)).toEqual([]);
      expect(textOf(empty)).toContain('No automatic step completed, failed or was done by hand first in the last 7 days.');
      expect(textOf(empty)).toContain('No answered question with a recommendation in the last 7 days.');
      const error = B.autonomyTables(a({ steps: { state: 'error', error: 'EACCES' }, agreement: { state: 'error', error: 'EACCES' } }), 14);
      expect(tables(error)).toEqual([]);
      expect(textOf(error)).toContain('Could not read the automatic steps log; reload the board.');
      expect(textOf(error)).toContain('Could not read the time log; reload the board.');
      expect(textOf(error)).not.toContain('EACCES');
      expect(B.autonomyTables(null, 14)).toEqual([]);
    });

    it('the card carries the tables under its figures, also without flow figures', () => {
      const card = B.autonomyCard({}, a(), 14);
      expect(card.attrs!['aria-labelledby']).toBe('autonomy-stat-title');
      // cicd-RV108: with tables under it, the empty line speaks only for the figures.
      expect(textOf(card)).toContain('No figures measured in the window yet.');
      expect(textOf(card)).not.toContain('Nothing measured in the window yet.');
      expect(textOf(B.autonomyCard({}, null, 14))).toContain('Nothing measured in the window yet.');
      expect(tables(card)).toHaveLength(2);
      expect(source).toContain('autonomyCard(d.flow, a, d.windowDays)');
    });

    it('cicd-RV108: each table is named by its heading (aria-labelledby), and the heading has that id', () => {
      const out = B.autonomyTables(a(), 14);
      const named = find(out, (x) => x.tag === 'table').map((t) => t.attrs!['aria-labelledby']);
      expect(named).toEqual(['autonomy-steps-title', 'autonomy-agreement-title']);
      const ids = find(out, (x) => x.tag === 'h5').map((h) => h.attrs!.id);
      expect(ids).toEqual(['autonomy-steps-title', 'autonomy-agreement-title']);
    });

    it('the answer time in words', () => {
      expect(B.answerTime(null)).toBe('-');
      expect(B.answerTime(12.4)).toBe('12 min');
      expect(B.answerTime(90)).toBe('1.5 h');
      expect(B.answerTime(3 * 1440)).toBe('3.0 days');
    });
  });
});

// =====================================================================================================================
// Statistics sub-tabs (ST-C), merged in by TEST-CONSOLIDATE-2
//   - figureRowsShown: a row resting on a zero denominator is hidden, a rate over fewer than 5 says too few,
//   - estimateWords: actual against estimate in plain words (no ratio jargon),
//   - the four tabs in their order (Cost and tokens first) and the saved key, read from the source,
//   - every card help key exists in helptexts.js.
// The tablist, the folds and the figures in the DOM (keyboard, a chosen tab over a refresh, closed folds, no figure
// twice) are in queueBoardStatsS1.test.ts, which already runs in jsdom. The stub `el` and text reader here are the
// sub-tabs' own (string children read as empty), so they stay local to this block.
// =====================================================================================================================
describe('Statistics sub-tabs (ST-C)', () => {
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
      const { windowedBlockersAndGuards } = await loadData();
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
    const makeTabs = (current: string) =>
      ['cost', 'flow', 'quality', 'machine'].map((key) => {
        const t: Tab = {
          key,
          attrs: { tabindex: key === current ? '0' : '-1' },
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
});
