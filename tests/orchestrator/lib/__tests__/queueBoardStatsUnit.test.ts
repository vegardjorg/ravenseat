// =============================================================
// queueBoardStatsUnit.test.ts: the Statistics tab's insight cards, one shared statistics.js and helptexts.js load.
// TEST-CONSOLIDATE-1 (test audit 18.12) merged queueBoardStatsRoles.test.ts and queueBoardStatsAutonomy.test.ts here
// and TEST-CONSOLIDATE-2 the Statistics sub-tabs and layer 1 (header, tiles, Needs attention, fetch) at the end.
//
// Roles and models (ST-INSIGHT-ROLES): the Roles and models card and the 1 h cache line.
//   - data/statistics.mjs rolesAndModels: per agent role (the orchestrator as its own row), per model and per effort
//     the runs, cost and fix rate from fixture rows; the 1 h cache line and its attention threshold; the error state,
//   - board/statistics.js: the table rows, too few under 5 runs, the empty and error lines, the 1 h cache text, the
//     thinking share in the "?" extras and the Needs attention item.
// Autonomy (ST-INSIGHT-AUTONOMY): the Automatic steps table and the agreement table (STATS-QA-UI-1: "How much runs
// without you?" and "Where does it stop on you?").
//   - data/statistics.mjs autonomySection: per step completed, failed and done by hand first from autonomy log rows
//     (lib/autonomyLog.js usageCounters, window only), per category the agreement (lib/decisionRows.js agreement), and
//     the error state of each part on its own,
//   - board/statistics.js: the two tables, the empty, too-few and error lines, and the help keys in helptexts.js.
// A unit file: the board functions run alone with a stub `el` (a plain tree), no DOM and no process.
// =============================================================
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const root = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const source = readFileSync(join(root, 'board', 'statistics.js'), 'utf8');
const helpSource = readFileSync(join(root, 'board', 'helptexts.js'), 'utf8');
const fnNamed = (name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
// eslint-disable-next-line no-new-func
const HELP_TEXTS = new Function(`${helpSource}; return HELP_TEXTS;`)() as Record<string, { tip: string }>;
const loadData = () => import(join(root, 'data', 'statistics.mjs'));
// The browser's CSS.escape, which Node lacks (the same stand-in as boardClient.ts): the board's selectors use it.
Object.assign(globalThis, { CSS: { escape: (s: unknown) => String(s).replace(/["\\]/g, '\\$&') } });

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
  const NAMES = ['rolesRowCells', 'rolesModelsCard', 'cache1hText', 'tokenCardLines', 'remarkLine', 'cache1hAttention', 'graph', 'costSectionOf'];

  let B: {
    rolesRowCells: (r: unknown, min?: number) => string[];
    rolesModelsCard: (c: unknown, days?: number, view?: string) => Node | null;
    cache1hText: (x: unknown) => string | null;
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

    it('per role the model and effort most of its agents ran with, and the model set for it (STATS-THINKING-BOX-1)', () => {
      const ran = [
        { agent_id: 't1', model: 'sonnet', effort: 'low' },
        { agent_id: 't2', model: 'opus', effort: 'high' },
        { agent_id: 't3', model: 'opus', effort: 'high' },
        { agent_id: 'old', model: 'haiku', effort: 'low' },
      ];
      const { roles } = D.rolesAndModels(input({ rows: ran, agentModels: { track: 'Sonnet', security: 'none' } }));
      const by = Object.fromEntries(roles.rows.map((r: any) => [r.name, r]));
      expect(by.track).toMatchObject({ model: 'opus', effort: 'high', model_set: 'sonnet' });
      expect(by.security).toMatchObject({ model: null, model_set: null });
      expect(by.orchestrator.model).toBeUndefined();
    });

    // STATS-THINKING-BOX-1: roleSettings' tie-break, effort fallback and [from, to) window.
    const trackOf = (over: Record<string, unknown>) => D.rolesAndModels(input(over)).roles.rows.find((r: any) => r.name === 'track');
    const at = (agent: string, time: string) => ({ time, type: 'track', agent, usd: 1, tokens: { output: 10 } });

    it('a tie between models goes to the agent seen first in the events, whatever the row order', () => {
      const ran = [{ agent_id: 'b', model: 'sonnet' }, { agent_id: 'a', model: 'opus' }];
      expect(trackOf({ events: [at('a', ago(2)), at('b', ago(1))], rows: ran }).model).toBe('opus');
      expect(trackOf({ events: [at('b', ago(2)), at('a', ago(1))], rows: ran }).model).toBe('sonnet');
    });

    it("no recorded effort falls back to the agent definition's; a recorded one wins; a type without a definition gives null", () => {
      const defined = /^effort: *(\w+)/m.exec(readFileSync(join(root, '..', '..', '..', 'agents', 'track.md'), 'utf8'))![1];
      const other = defined === 'low' ? 'high' : 'low';
      expect(trackOf({ events: [at('a', ago(1))], rows: [{ agent_id: 'a', model: 'opus' }] })).toMatchObject({ model: 'opus', effort: defined });
      expect(trackOf({ events: [at('a', ago(1))], rows: [{ agent_id: 'a', model: 'opus', effort: other }] }).effort).toBe(other);
      const { roles } = D.rolesAndModels(input({ rows: [] }));
      expect(roles.rows.find((r: any) => r.name === 'security').effort).toBeNull();
    });

    it('only agents in [from, to) count: the start is in, the end and earlier are out', () => {
      const from = now - 14 * DAY;
      const events = [at('in', new Date(from).toISOString()), at('old1', ago(30)), at('old2', new Date(from - 1).toISOString()), at('late1', new Date(now).toISOString()), at('late2', new Date(now + DAY).toISOString())];
      const ran = [{ agent_id: 'in', model: 'opus' }, ...['old1', 'old2', 'late1', 'late2'].map((agent_id) => ({ agent_id, model: 'haiku' }))];
      expect(trackOf({ events, rows: ran, from, to: now }).model).toBe('opus');
    });

    it('statisticsData hands models from queue.config.json to the role rows (model_set), the only link to the card', () => {
      const dir = mkdtempSync(join(tmpdir(), 'stat-models-'));
      const saved = process.env.QUEUE_CONFIG;
      try {
        const file = (name: string, text: string) => (writeFileSync(join(dir, name), text), join(dir, name));
        process.env.QUEUE_CONFIG = file('queue.config.json', JSON.stringify({ models: { track: 'sonnet' } }));
        const done = (agent_id: string, agent_type: string) =>
          JSON.stringify({ event: 'done', time: new Date(Date.now() - DAY).toISOString(), agent_id, agent_type, model: 'claude-opus-4-1', tokens: { output: 1000 } });
        const st = D.statisticsData({
          ROOT: dir,
          MAIN_TREE: dir,
          FOLDER: dir,
          REAL: { FOLDER: dir },
          FILE: file('queue.json', JSON.stringify({ tasks: [] })),
          PLAN_FILE: join(dir, 'plans.json'),
          TIME_LOG: file('times.jsonl', `${done('a1', 'track')}\n${done('a2', 'triage')}\n`),
          revertedNow: () => [],
        });
        const { roles } = st.statistics(14).data.sections.cost;
        const by = Object.fromEntries(roles.rows.map((r: any) => [r.name, r]));
        expect(by.track).toMatchObject({ model: expect.stringContaining('opus'), model_set: 'sonnet' });
        expect(by.triage.model_set).toBeNull();
      } finally {
        if (saved === undefined) delete process.env.QUEUE_CONFIG;
        else process.env.QUEUE_CONFIG = saved;
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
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

    it('the tokens card keeps only the 1 h cache line, with its own "?"; the thinking share has its own card (STATS-THINKING-BOX-1)', () => {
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
      ]);
      const line = B.remarkLine(lines[0]);
      expect(line.attrs!.class).toBe('graph-remark');
      expect(find(line, (x) => x.tag === 'button')[0].attrs!['data-toggletip-id']).toBe('stat.roles.cache1h');
      expect(B.tokenCardLines({ state: 'ok', rows: [{ name: 'x', thinking_pct: 40 }] })).toEqual([]);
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
      // The token chart is a stub node (no .empty), so its 1 h line is drawn under it; the thinking share is not there.
      expect(find(tokens[0], (x) => x.attrs?.class === 'graph-remark').map((r) => r.kids[0])).toEqual([
        '1h cache: 2.0M tokens written, 5 % read after 5 min: 5m likely cheaper.',
      ]);
      // STATS-THINKING-BOX-1: the Thinking share card follows on the Cost tab (a stub here; its own file tests it).
      expect(find(tab, (x) => x.tag === 'stub:thinkingCard')).toHaveLength(1);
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
  const NAMES = ['answerTime', 'stepName', 'stepsTable', 'canRunCell', 'stopsCard', 'autonomyCard', 'figureRowsShown', 'figureCard'];

  let B: {
    answerTime: (m: unknown) => string;
    stepsTable: (s: unknown) => Node[];
    stopsCard: (g: unknown, days?: number) => Node;
    autonomyCard: (f: unknown, steps?: unknown) => Node;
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

  describe('the board: the steps table and the agreement table', () => {
    const steps = { state: 'ok', rows: [{ step: 'receive', completed: 2, failed: 1, manualFirst: 1 }] };
    const agreement = {
      state: 'ok',
      min: 5,
      rows: [
        { category: 'dependency', title: 'New libraries', answered: 5, followed: 4, pct: 80, median_answer_min: 30 },
        { category: 'product', title: 'Product', answered: 2, followed: 1, pct: null, median_answer_min: 150 },
      ],
    };

    it('the rows of both tables; under 5 answers the cell says too few, with no line under the table', () => {
      expect(tables(B.stepsTable(steps))).toEqual([
        { head: ['Step', 'Completed', 'Failed', 'By hand first'], rows: [['Receive', '2', '1', '1']], 'aria-labelledby': 'autonomy-steps-title' },
      ]);
      const card = B.stopsCard(agreement, 14);
      expect(tables(card)[0].rows).toEqual([
        ['New libraries', '80 %', '5', '30 min', ''],
        ['Product', 'too few', '2', '2.5 h', ''],
      ]);
      expect(textOf(card)).not.toContain('Under 5 answers');
    });

    it('every stat.qa help text statistics.js names exists, and none is left unused', () => {
      const named = [...new Set([...source.matchAll(/'(stat\.qa\.[A-Za-z]+)'/g)].map((m) => m[1]))].sort();
      expect(named).toEqual(Object.keys(HELP_TEXTS).filter((k) => k.startsWith('stat.qa.')).sort());
      expect(HELP_TEXTS['stat.qa.runs'].tip).toContain('bottleneck is By hand first');
    });

    it('empty and error lines in place of the tables; the error says what to do, never the internals', () => {
      expect(textOf(B.stepsTable({ state: 'empty', rows: [] }))).toContain('None in the window.');
      expect(textOf(B.stopsCard({ state: 'empty', rows: [] }, 7))).toContain('No answered question with a recommendation in the last 7 days.');
      const error = [...B.stepsTable({ state: 'error', error: 'EACCES' }), B.stopsCard({ state: 'error', error: 'EACCES' }, 14)];
      expect(tables(error)).toEqual([]);
      expect(textOf(error)).toContain('Could not read the automatic steps log; reload the board.');
      expect(textOf(error)).toContain('Could not read the time log; reload the board.');
      expect(textOf(error)).not.toContain('EACCES');
      expect(B.stepsTable(null)).toEqual([]);
    });

    it('the card carries the steps under its figures, also without flow figures', () => {
      const card = B.autonomyCard(null, steps);
      expect(card.attrs!['aria-labelledby']).toBe('autonomy-stat-title');
      // cicd-RV108: with a table under it, the empty line speaks only for the figures.
      expect(textOf(card)).toContain('No figures measured in the window yet.');
      expect(textOf(card)).not.toContain('Nothing measured in the window yet.');
      expect(textOf(B.autonomyCard({}))).toContain('Nothing measured in the window yet.');
      expect(tables(card)).toHaveLength(1);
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
// twice) are in queueBoardTips.test.ts, which already runs in jsdom. The stub `el` and text reader here are the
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
        `${tabsBlock}\nlet statFocusTab = null;\n${fnNamed('statTabList')}\n${fnNamed('onFocusLeft')}\n${fnNamed('refocusTab')}; return { statTabList, refocusTab };`,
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
      expect(keys.sort()).toEqual(['stat.card.models']);
      for (const k of keys) expect(helpSource, k).toContain(`'${k}': {`);
      expect(helpSource).not.toContain('stat.chart.cacheExpiry');
    });
  });
});

// =====================================================================================================================
// Layer 1 of the Statistics tab (ST-B), merged in by TEST-CONSOLIDATE-2
//   - the header has one 7d | 14d | 28d window choice (14d by default, kept in the store) and the price note,
//   - exactly five top tiles in a fixed order, and none of their figures shows again lower on the page,
//   - the Needs attention strip draws nothing when no item fires, one line per item otherwise, and its links use the
//     same stat-section-<tab> ids the section folds are built with,
//   - the state line: "updating" after a window pick until the new answer, and a failed fetch over older figures,
//   - the quota tile without a reading becomes "Focus done by", and the line under the row is then left out,
//   - the tab's one duration form (statDuration), and getStatistics in board/top.js (H7).
// statistics.js runs whole with a plain-object stand-in for the board's el() (no DOM, no jsdom), and small stand-ins for
// the store, the state, toggletip, the Decisions opener and the fetch. Its own stub el, text reader and beforeEach stay
// inside this block (TEST-CONSOLIDATE-1 kept clashing helpers local the same way), so the blocks above are untouched.
// =====================================================================================================================
describe('Statistics layer 1: header, tiles, Needs attention and fetch (ST-B)', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  type Node = { tag: string; id?: string; attr: Record<string, any>; children: (Node | string)[]; append: (...c: unknown[]) => void; addEventListener: () => void; setAttribute: (k: string, v: string) => void; prepend: (...c: unknown[]) => void };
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
      // BOARD-LAZY-LOAD-2: a panel's skeleton is marked busy, a failed panel gets its error line on top.
      setAttribute: (k: string, v: string) => (n.attr[k] = v),
      prepend: (...c: unknown[]) => n.children.unshift(...flat(c)),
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
  // STATS-QA-UI-2: the charts build SVG nodes; these are the same plain objects, with textContent kept as the text.
  Object.assign(doc, {
    createElementNS: (_ns: string, tag: string) => Object.defineProperty(el(tag, {}), 'textContent', { set(v: string) { this.attr.text = v; } }),
  });
  // eslint-disable-next-line no-new-func
  const S = new Function(
    'el',
    'toggletip',
    'store',
    't',
    'openDecisions',
    'getStatistics',
    'window',
    'document',
    'helpText',
    `${source}\nreturn { topRow, statFocusLine, attentionStrip, attentionItems, statHead, statDays, setStatDays, refocusWindow, efficiencySectionOf, qualitySectionOf, machineSectionOf, statDuration, ATTENTION_ITEMS, sectionTargets, statSectionId, statSectionTab, openStatTab, statState, statUpdating, statLoading, statWaiting, partSections, statTabNow, statTabList, refocusTab, concurrencyTooFew };`,
  )(
    el,
    (id: string) => el('button', { class: 'room-help', 'data-toggletip-id': id }),
    { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) },
    t,
    () => calls.push('decisions'),
    () => calls.push('fetch'),
    { addEventListener: () => {} },
    doc,
    (id: string) => HELP_TEXTS[id] ?? null,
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
    it('three buttons, 14d pressed by default, and the price note without a "?" of its own (STATS-THINKING-BOX-1)', () => {
      const head = S.statHead();
      const group = byClass(head, 'stat-window')[0];
      expect(group.attr.role).toBe('group');
      const buttons = all(group, (x) => x.tag === 'button');
      expect(buttons.map(text)).toEqual(['7d', '14d', '28d']);
      expect(buttons.map((b) => b.attr['aria-pressed'])).toEqual(['false', 'true', 'false']);
      expect(text(byClass(head, 'stat-price')[0])).toBe('API list price, not your bill');
      expect(all(head, (x) => x.attr['data-toggletip-id'] != null).map((b) => b.attr['data-toggletip-id'])).toEqual(['stat.window']);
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

    // FIX-REVIEW-1812B-1 (finding 8): the tiles land first; a later part redraws and drops the button again.
    it('in parts: the focus comes back after each part redraw until the last part of the window is in', () => {
      const part = (days: number, updating = false) => ({ days, version: 'v', data: { x: 1 }, updating });
      saved.set('queue-board-stat-days', '14');
      t.stat = { data: { x: 1 }, version: 'v14', error: null, parts: Object.fromEntries(['summary', 'cost', 'flow', 'quality', 'machine'].map((n) => [n, part(14)])) } as any;
      click(all(S.statHead(), (x) => x.attr['data-days'] === '28')[0]);
      const focused: string[] = [];
      const root = { querySelector: (sel: string) => ({ focus: () => focused.push(sel) }) };
      doc.activeElement = body;
      const land = (name: string, updating = false) => {
        (t.stat as any).parts[name] = part(28, updating);
        t.stat.version = 'v28';
        S.refocusWindow(root);
      };
      // The last one lands as an older answer first (updating): its refresh redraws the page once more.
      for (const n of ['cost', 'summary', 'flow', 'quality']) land(n);
      land('machine', true);
      expect(focused).toHaveLength(5);
      land('machine');
      expect(focused).toEqual(Array(6).fill('.stat-window [data-days="28"]'));
      // Every part is in: the pick is let go.
      S.refocusWindow(root);
      expect(focused).toHaveLength(6);
      t.stat = { data: { x: 1 }, version: 'v1', error: null };
    });

    it('in parts: the owner leaving the button while parts are on their way lets go; a redraw removing it does not', async () => {
      saved.set('queue-board-stat-days', '14');
      const button = (d: string) => all(S.statHead(), (x) => x.attr['data-days'] === d)[0];
      const focused: string[] = [];
      const root = { querySelector: (sel: string) => ({ focus: () => focused.push(sel) }) };
      t.stat = { data: null, version: null, error: null, parts: {} } as any;
      click(button('28'));
      doc.activeElement = body;
      button('28').attr.onblur({ relatedTarget: null, currentTarget: { isConnected: false } });
      await Promise.resolve();
      S.refocusWindow(root);
      expect(focused).toHaveLength(1);
      button('28').attr.onblur({ relatedTarget: null, currentTarget: { isConnected: true } });
      await Promise.resolve();
      S.refocusWindow(root);
      expect(focused).toHaveLength(1);
      t.stat = { data: { x: 1 }, version: 'v1', error: null };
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
    // One chip (li) per item.
    const chips = (n: Node | null) => (n ? all(n, (x) => x.tag === 'li') : []);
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
      const lines = chips(S.attentionStrip(d));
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
      const lines = chips(S.attentionStrip(d, new Set(['cost', 'quality'])));
      expect(lines).toHaveLength(2);
      expect(all(lines[0], (x) => x.tag === 'button').map((b) => b.attr['aria-label'])).toEqual(['Open Cost and tokens']);
      expect(text(lines[1])).toContain('two weeks running');
      expect(all(lines[1], (x) => x.tag === 'button')).toEqual([]);
    });
  });

  // STATS-QA-UI-1: the Quality and autonomy tab answers one question per card, through the tab's real builder.
  describe('the Quality tab: the five question groups and the brief table', () => {
    const rft = {
      rate_pct: 80, right: 8, merged: 10, defects: 1, defects_per_10: 1, interventions: 2, interventions_known: 9, interventions_per_10: 2.2,
      reasons: { fix_round: 5, qa_deviation: 1, reopened: 0, reverted: 0, defect: 2 },
      byClass: [{ class: 'K', merged: 8, right: 6, fix_rounds: 2 }, { class: 'D+', merged: 2, right: 2, fix_rounds: 0 }, { class: '?', merged: 5, right: 5, fix_rounds: 0 }],
    };
    const answers = (category: string, followed: number, answered: number, pct: number | null = Math.round((followed / answered) * 100)) => ({
      category, title: `T-${category}`, followed, answered, pct, median_answer_min: 12,
    });
    const quality = (o: { flow?: any; agreement?: any; steps?: any; briefs?: any; quality?: any } = {}) => {
      const d = data();
      const flow = {
        ...d.flow,
        rightFirstTime: rft,
        triage: { ready: 3 },
        autonomy: {
          verified: 8, verified_per_intervention: 4, longest_stretch_h: 7.5,
          corrected: { without_owner: 3, total: 4, fix_rounds: { without_owner: 2, total: 3 }, done_when: { without_owner: 1, total: 1 }, base_fix: { without_owner: 0, total: 0 } },
        },
        ...o.flow,
      };
      const autonomy = {
        steps: o.steps ?? { state: 'ok', rows: [{ step: 'defer', completed: 12, failed: 0, manualFirst: 0 }, { step: 'receive', completed: 40, failed: 0, manualFirst: 6 }, { step: 'fix', completed: 1, failed: 2, manualFirst: 0 }] },
        agreement: o.agreement ?? { state: 'ok', min: 5, rows: [answers('dependency', 24, 25)] },
      };
      return S.qualitySectionOf(data({ flow, sections: { ...d.sections, autonomy, briefs: o.briefs, quality: o.quality } })) as Node;
    };
    const titles = (n: Node) => all(n, (x) => x.tag === 'h4').map((x) => text(x).trim());
    const card = (n: Node, title: string) => all(n, (x) => x.tag === 'section' && titles(x)[0] === title && !byClass(x, 'stat-panel').length)[0];
    const rows = (n: Node) => all(n, (x) => x.tag === 'tr' && x.children.length > 0).map((r) => (r.children as Node[]).map(text));
    const figure = (n: Node, name: string) => byClass(n, 'tile').find((x) => text(byClass(x, 'tile-name')[0]) === name);
    const value = (n: Node, name: string) => text(byClass(figure(n, name)!, 'tile-value')[0]);
    const LAND = 'Does the work land right?';
    const RUNS = 'How much runs without you?';
    const STOPS = 'Where does it stop on you?';
    const canRun = (row: unknown) => rows(card(quality({ agreement: { state: 'ok', min: 5, rows: [row] } }), STOPS))[1].at(-1);

    it('one card per question, each with one "?"; no advice prose, triage or pushes', () => {
      const tab = quality();
      expect(titles(tab)).toEqual([LAND, RUNS, STOPS]);
      for (const [title, help] of [[LAND, 'stat.qa.land'], [RUNS, 'stat.qa.runs'], [STOPS, 'stat.qa.stops']])
        expect(all(card(tab, title), (x) => x.attr['data-toggletip-id'] != null).map((x) => x.attr['data-toggletip-id'])).toEqual([help]);
      expect(byClass(tab, 'graph-advice')).toEqual([]);
      for (const gone of ['Triage', 'Pushes', 'Tasks per edit']) expect(text(tab), gone).not.toContain(gone);
    });

    it('security, legal, database and delete at 96 % followed: kept manual with a tip, never yes', () => {
      for (const category of ['security', 'legal', 'database', 'delete']) expect(canRun(answers(category, 26, 27)), category).toBe('kept manual');
      // Also under the 90 %, and a question with no category (it may be any of them).
      expect(canRun(answers('security', 1, 10))).toBe('kept manual');
      expect(canRun(answers('uncategorized', 27, 27))).toBe('kept manual');
      const tab = quality({ agreement: { state: 'ok', min: 5, rows: [answers('security', 26, 27)] } });
      expect(all(tab, (x) => x.tag === 'td' && x.attr.text === 'kept manual')[0].attr['data-tip-id']).toBe('stat.qa.keptManual');
    });

    it('Can run without you: yes from 90 % over at least 5 answers, on the exact share, else blank', () => {
      expect(canRun(answers('dependency', 26, 27))).toBe('yes');
      expect(canRun(answers('dependency', 9, 10))).toBe('yes');
      expect(canRun(answers('dependency', 43, 48))).toBe(''); // 89.6 %, shown as 90 %
      expect(canRun(answers('dependency', 4, 4, null))).toBe('');
      expect(rows(card(quality({ agreement: { state: 'ok', min: 5, rows: [answers('dependency', 4, 4, null)] } }), STOPS))).toEqual([
        ['Category', 'Followed', 'Answers', 'Median answer time', 'Can run without you'],
        ['T-dependency', 'too few', '4', '12 min', ''],
      ]);
    });

    it('Main red after merge: no checks with 0 verdicts, else the red count', () => {
      expect(value(quality(), 'Main red after merge')).toBe('no checks');
      expect(value(quality({ flow: { baseGate: { red: 0, verdicts: 6 } } }), 'Main red after merge')).toBe('0');
      expect(value(quality({ flow: { baseGate: { red: 1, verdicts: 6 } } }), 'Main red after merge')).toBe('1');
    });

    it('group 1: merge conflicts only over 0, the miss reasons without zeros, and the class table', () => {
      const tab = card(quality(), LAND);
      expect(figure(tab, 'Merge conflicts per week')).toBeUndefined();
      expect(value(quality({ flow: { mergeConflicts: { per_week: 1.5, count: 3, files: 2 } } }), 'Merge conflicts per week')).toBe('1.5');
      expect(text(tab)).toContain('Missed right first time: fix round 5 · QA deviation 1 · defect 2');
      expect(text(tab)).not.toMatch(/reopened|reverted/);
      expect(rows(tab)).toEqual([
        ['Class', 'Merged', 'Right first time', 'Fix rounds per task'],
        ['K', '8', '75 %', '0.3'],
        ['D+', '2', 'too few', 'too few'],
        ['no class', '5', '100 %', '0'],
      ]);
      const none = { ...rft, reasons: { fix_round: 0, qa_deviation: 0, reopened: 0, reverted: 0, defect: 0 } };
      expect(text(quality({ flow: { rightFirstTime: none } }))).not.toContain('Missed right first time');
    });

    it('group 3: three figures, then the steps with the failed ones first, then By hand first', () => {
      const tab = card(quality(), RUNS);
      expect(byClass(tab, 'tile').map((x) => [text(byClass(x, 'tile-name')[0]), text(byClass(x, 'tile-value')[0])])).toEqual([
        ['Longest run without you', '7.5 h'],
        ['Fixed without you', '3 of 4'],
        ['Your edits per 10 merged', '2.2'],
      ]);
      expect(figure(tab, 'Your edits per 10 merged')!.attr['data-tip']).toContain('1 task unknown');
      expect(rows(tab).slice(1).map((r) => r[0])).toEqual(['Fix', 'Receive', 'Defer']);
      expect(text(card(quality({ steps: { state: 'empty', rows: [] } }), RUNS))).toContain('None in the window.');
    });

    it('group 4 links to Flow and speed for blockers and waits', () => {
      asked.length = 0;
      click(all(card(quality(), STOPS), (x) => x.tag === 'button' && x.attr.text === 'Flow and speed')[0]);
      expect(asked).toEqual(['stat-section-flow']);
    });

    it('a broken part says so in its own card, and the other groups still draw', () => {
      const boom = (key: string) => Object.defineProperty({}, key, { enumerable: false, get: () => { throw new Error('boom'); } });
      const land = S.qualitySectionOf(data({ flow: { ...data().flow, fixRounds: boom('per_task') }, sections: { ...data().sections, autonomy: { steps: { state: 'empty' }, agreement: { state: 'ok', min: 5, rows: [answers('dependency', 5, 5)] } } } }));
      expect(titles(land)).toEqual([LAND, RUNS, STOPS]);
      expect(text(card(land, LAND))).toContain('Could not draw this part; reload the board.');
      expect(text(land)).not.toContain('boom');
      expect(rows(card(land, STOPS))[1].at(-1)).toBe('yes');
      const stops = quality({ agreement: { state: 'ok', min: 5, rows: [null] } });
      expect(titles(stops)).toEqual([LAND, RUNS, STOPS]);
      expect(text(card(stops, STOPS))).toContain('Could not draw this part; reload the board.');
      expect(value(card(stops, RUNS), 'Longest run without you')).toBe('7.5 h');
      // No flow figures at all: the owner's groups still draw.
      const noFlow = S.qualitySectionOf(data({ flow: null, sections: { ...data().sections, autonomy: { steps: { state: 'error' }, agreement: { state: 'empty', rows: [] } } } }));
      expect(titles(noFlow)).toEqual([RUNS, STOPS]);
    });

    it('Brief effectiveness is a table of brief set, tasks and fix rounds per task', () => {
      const tab = quality({ briefs: { groups: [{ set: 'before briefs', tasks: 30, rounds: 24, per_task: 0.8 }, { set: 'a+b', tasks: 12, rounds: 5, per_task: 0.42 }], rows: [{ label: 'x', text: 'run-on' }] } });
      const fold = all(tab, (x) => x.id === 'stat-section-briefs')[0];
      expect(rows(fold)).toEqual([['Brief set', 'Tasks', 'Fix rounds per task'], ['before briefs', '30', '0.80'], ['a+b', '12', '0.42']]);
      expect(text(fold)).not.toContain('run-on');
      expect(all(quality({ briefs: { groups: [], rows: [] } }), (x) => x.id === 'stat-section-briefs')).toEqual([]);
    });

    // STATS-QA-UI-2: groups 2 and 5.
    const CATCH = 'Is review catching real faults?';
    const CHECKS = 'Are the checks worth their time?';
    const reviewer = (type: string, runs: number, with_findings: number, fixes: number) => ({ type, runs, with_findings, fixes, dismissed: Math.max(0, with_findings - fixes) });
    const reviewers = (attributed: number, fix_rounds: number) => ({
      reviewers: { rows: [reviewer('reviewer-idle', 20, 4, 0), reviewer('reviewer-core', 12, 5, 3), reviewer('reviewer-new', 9, 0, 0), reviewer('triage', 40, 0, 0)], attributed, fix_rounds, hints: ['reviewer-idle: 0 fixes in 20 runs'] },
    });
    const catches = (over: Record<string, any> = {}) => ({
      findings: { sources: [{ source: 'review', H: 1, M: 1, L: 900 }], deferred: 6, deferredFixed: 4 },
      gates: {
        runs: 190, minRuns: 50, neverRed: ['guards', 'young'],
        commands: [
          { command: 'suite', runs: 60, red: 2, flaky: 0, p50: 300, p95: 900 },
          { command: 'guards', runs: 50, red: 0, flaky: 0, p50: 35, p95: 60 },
          { command: 'young', runs: 49, red: 0, flaky: 0, p50: 5, p95: 6 },
          { command: 'e2e', runs: 31, red: 1, flaky: 3, p50: 5, p95: 6 },
        ],
        flakyFiles: { runs: 1, top: [{ file: 'a.test.ts', count: 3 }] },
        load: { state: 'ok', rows: [{ command: 'suite', loadNow: 3, loadCalm: 1, reading: 'busy' }] },
      },
      catches: {
        lines: ['Findings in the last 14 days: 3.', 'Silent gates: none.'],
        numbers: {
          stages: [{ stage: 'track-gate', hm: 14, low: 0 }, { stage: 'review', hm: 9, low: 1600 }, { stage: 'unknown', hm: 0, low: 2 }],
          onlyReview: { rows: 3, classes: [{ class: 'access-control', H: 1, M: 2, tasks: 2 }] },
          slipped: { rows: 1, low: 2, items: [{ id: 'F-9', stage: 'ci', class: 'other', task: 'T1' }] },
          gates: {
            minRuns: 50, silent: ['guards'],
            commands: [{ command: 'suite', runs: 60, catches: 2, secondsPerCatch: 8340 }, { command: 'guards', runs: 50, catches: 0, secondsPerCatch: null }],
          },
          attribution: { attributed: 3, fix_rounds: 6, share: 0.5 },
        },
      },
      ...over,
    });
    const chart = (n: Node, title: string) => all(n, (x) => x.tag === 'figure' && text(byClass(x, 'graph-title')[0]) === title)[0];
    const bars = (n: Node, css: string) => all(n, (x) => x.tag === 'rect' && x.attr.class === css).length;
    const fold = (n: Node, title: string) => all(n, (x) => x.tag === 'details' && text(x.children[0]) === title)[0];
    const FAULTS = 'Where faults were caught';
    const PAYS = 'Which reviewers pay off';
    // Words that would call a check or a reviewer useless, or advise removing one.
    const HARSH = /useless|never pays|worthless|no fix in|remove|turn (it )?off|drop it|\bdelete\b/i;

    it('Where faults were caught: one bar per stage counts High and Medium only; Low is in the closed table', () => {
      const tab = card(quality({ quality: catches() }), CATCH);
      const c = chart(tab, FAULTS);
      expect(bars(c, 's-gate')).toBe(2);
      expect(text(c)).toContain('Track checks');
      expect(text(c)).not.toContain('1,600');
      expect(byClass(c, 'value').map(text)).toEqual(['14', '9', '0']);
      const f = fold(tab, 'Stage numbers');
      expect(f.attr.open).toBeNull();
      expect(rows(f)).toEqual([['Stage', 'High and medium', 'Low'], ['Track checks', '14', '0'], ['Review', '9', '1,600'], ['Unknown', '0', '2']]);
      expect([value(tab, 'Only review caught'), value(tab, 'Slipped past green checks'), value(tab, 'Deferred findings fixed')]).toEqual(['3', '1', '4 of 6']);
      expect(figure(tab, 'Slipped past green checks')!.attr['data-tip']).toContain('2 low');
      expect(text(tab)).not.toMatch(/Findings in the last|Silent gates|By source|Hint:/);
      expect(rows(fold(tab, 'Findings by source and level'))[1]).toEqual(['review', '1', '1', '900']);
    });

    it('Which reviewers pay off: a bar per reviewer, a stamp from 10 runs without a fix, and triage is not drawn', () => {
      const tab = card(quality({ quality: catches(), flow: reviewers(3, 6) }), CATCH);
      const c = chart(tab, PAYS);
      expect(byClass(c, 'value').map(text)).toEqual(['20 runs (no fix in 20 runs)', '12 runs, 3 fixes', '9 runs, 0 fixes']);
      expect([bars(c, 's-fix'), bars(c, 's-review'), bars(c, 's-input')]).toEqual([1, 2, 3]);
      expect(text(tab)).not.toContain('triage');
      expect(rows(fold(tab, 'Reviewer numbers'))).toEqual([
        ['Reviewer', 'Runs', 'With findings', 'Led to a fix', 'Dismissed'],
        ['reviewer-idle', '20', '4', '0', '4'],
        ['reviewer-core', '12', '5', '3', '2'],
        ['reviewer-new', '9', '0', '0', '0'],
      ]);
      // A name too long for its room stands whole above its bar.
      const long = 'with-a-very-long-name-that-has-no-room-beside-its-bar';
      const drawn = quality({ flow: { reviewers: { rows: [reviewer(`reviewer-${long}`, 6, 2, 1)], attributed: 1, fix_rounds: 1 } } });
      expect(all(drawn, (x) => x.tag === 'text' && x.attr.class === 'label-above').map(text)).toEqual([long]);
      // Triage alone is no reviewer, so there is no card for it.
      expect(card(quality({ flow: { reviewers: { rows: [reviewer('triage', 40, 0, 0)], attributed: 0, fix_rounds: 0 } } }), CATCH)).toBeUndefined();
    });

    it('2 of 384 fix rounds linked: one status line, no stamps and no bars, and neutral words in both cards', () => {
      const tab = quality({ quality: catches(), flow: reviewers(2, 384) });
      const c = card(tab, CATCH);
      expect(text(c)).toContain('Only 2 of 384 fix rounds linked to a reviewer');
      expect(text(c)).toContain('0 tracked fixes');
      expect(chart(c, PAYS)).toBeUndefined();
      expect([bars(c, 's-fix'), bars(c, 's-review')]).toEqual([0, 0]);
      expect(rows(fold(c, 'Reviewer numbers'))[0]).toEqual(['Reviewer', 'Runs', 'With findings', 'Tracked fixes']);
      expect(rows(card(tab, CHECKS))[2].at(-1)).toBe('verify red-case test');
      expect(text(tab)).not.toMatch(HARSH);
    });

    it('a small project with few linked fix rounds, or none at all, gets the same neutral text', () => {
      for (const [n, of, line] of [[0, 3, 'Only 0 of 3 fix rounds linked to a reviewer'], [0, 0, 'No fix round to link to a reviewer yet']] as [number, number, string][]) {
        const tab = quality({ quality: catches(), flow: reviewers(n, of) });
        expect(text(card(tab, CATCH)), line).toContain(line);
        expect(chart(tab, PAYS)).toBeUndefined();
        expect(text(tab)).not.toMatch(HARSH);
      }
      // A quarter is enough: the limit itself draws the bars.
      expect(chart(quality({ quality: catches(), flow: reviewers(1, 4) }), PAYS)).toBeDefined();
      // The "?" texts of the two cards never advise removing anything either.
      for (const k of ['stat.qa.review', 'stat.qa.checks', 'stat.qa.verdict']) expect(JSON.stringify(HELP_TEXTS[k]), k).not.toMatch(HARSH);
    });

    it('the checks table: 8340 s per catch reads 2.3 h, silent only from 50 runs, flaky; two short lines', () => {
      const tab = card(quality({ quality: catches(), flow: { ...reviewers(3, 6), gatesTwice: { merges: 15, ran_again: 2, text: 'The long sentence.' } } }), CHECKS);
      expect(rows(tab)).toEqual([
        ['Command', 'Runs', 'Red', 'Flaky', 'Typical', 'Slow', 'Per catch', 'Verdict'],
        ['suite', '60', '2', '0', '300 s', '900 s', '2.3 h', ''],
        ['guards', '50', '0', '0', '35 s', '60 s', '-', 'silent'],
        ['young', '49', '0', '0', '5 s', '6 s', '-', ''],
        ['e2e', '31', '1', '3', '5 s', '6 s', '-', 'flaky'],
      ]);
      expect(text(tab)).toContain('Checks run twice: 2 of 15 merges');
      expect(text(tab)).toContain('Flaky files: a.test.ts (3)');
      expect(text(tab)).not.toMatch(/Never red in|The long sentence/);
      expect(all(tab, (x) => x.attr['data-toggletip-id'] != null).map((x) => x.attr['data-toggletip-id'])).toEqual(['stat.qa.checks']);
    });

    // The real path: queue.config.json and times.jsonl on disk, statisticsData, the quality part, the page.
    it('EVENTS-HONEST-1: with the base gate off the page says so; on, or with an unreadable config, there is no line', async () => {
      const { statisticsData, statPart } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs');
      const dir = mkdtempSync(join(tmpdir(), 'stat-basegate-'));
      const before = process.env.QUEUE_CONFIG;
      try {
        const file = join(dir, 'queue.json');
        const log = join(dir, 'times.jsonl');
        process.env.QUEUE_CONFIG = join(dir, 'queue.config.json');
        writeFileSync(file, JSON.stringify({ tasks: [] }));
        const gate = { time: new Date(Date.now() - 3_600_000).toISOString(), event: 'gate', kind: 'quick', track: 'A', sha: 'x1', ok: true, gates: ['npm test'], failed: [], duration_s: 5 };
        writeFileSync(log, `${JSON.stringify(gate)}\n`);
        const page = (config: string) => {
          writeFileSync(process.env.QUEUE_CONFIG!, config);
          const ctx = { ROOT: dir, MAIN_TREE: dir, FOLDER: dir, REAL: { FOLDER: dir }, FILE: file, PLAN_FILE: join(dir, 'plans.json'), TIME_LOG: log, revertedNow: () => new Set() };
          const tab = card(S.qualitySectionOf(statPart(statisticsData(ctx).statistics(14).data, 'quality')) as Node, CHECKS);
          expect(tab).toBeDefined();
          return text(tab);
        };
        const gates = { quick: ['npm test'] };
        expect(page(JSON.stringify({ gates, baseGate: { enabled: false } }))).toContain('Checks run twice: the base gate is off');
        expect(page(JSON.stringify({ gates }))).not.toContain('Checks run twice');
        expect(page('{ not json')).not.toContain('Checks run twice');
      } finally {
        if (before === undefined) delete process.env.QUEUE_CONFIG;
        else process.env.QUEUE_CONFIG = before;
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    });

    it('the check load is gone from Quality and drawn on Machine and health, from the machine part', () => {
      const load = catches().gates.load;
      expect(text(quality({ quality: catches() }))).not.toMatch(/x 3 now|Load, the latest/);
      const spread = { p50: 1, p95: 2, n: 5 };
      const machine = (gateLoad?: unknown) =>
        text(S.machineSectionOf({ windowDays: 14, sections: { settings: {}, machine: { load: [], gateWait: [], waitAll: spread, gateAll: spread, byConcurrency: [], gateLoad } } }));
      expect(machine(load)).toContain('suitex 3x 1a busy machine, not a slower check');
      expect(machine({ state: 'error' })).toContain('Could not build the check load');
      expect(machine()).not.toContain('Load, the latest');
    });

    it('a broken group 2 or 5 says so in its own card, and the other groups still draw', () => {
      const broken = catches();
      const tab = quality({ quality: { ...broken, catches: { numbers: { ...broken.catches.numbers, stages: [null] } }, gates: { ...broken.gates, commands: null } } });
      expect(titles(tab).filter((x) => [LAND, CATCH, RUNS, STOPS, CHECKS].includes(x))).toEqual([LAND, CATCH, RUNS, STOPS, CHECKS]);
      for (const title of [CATCH, CHECKS]) expect(text(card(tab, title))).toContain('Could not draw this part; reload the board.');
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
      const lis = all(S.attentionStrip(d, targets), (x) => x.tag === 'li');
      expect(lis).toHaveLength(4);
      for (const li of lis) expect(all(li, (x) => x.tag === 'button')).toHaveLength(1);
    });
  });

  describe('the state line: updating after a pick, and a failed fetch over old figures', () => {
    it('nothing while the figures are current, and nothing before the first answer (the empty text says it)', () => {
      t.stat = { data: data(), version: 'v1', error: null };
      expect(S.statState(data())).toBeNull();
      expect(S.statState(null)).toBeNull();
    });

    // STATS-THINKING-BOX-1: waiting after a pick is the one bar under the window buttons (statLoading), not a line.
    it('after a pick: no updating line; the bar under the window buttons says it until the new version arrives', () => {
      saved.set('queue-board-stat-days', '14');
      t.stat = { data: data(), version: 'v1', error: null };
      click(all(S.statHead(), (x) => x.attr['data-days'] === '7')[0]);
      expect(S.statState(t.stat.data)).toBeNull();
      const bar = S.statLoading();
      expect(bar.attr.role).toBe('status');
      expect(text(bar)).toBe('Fetching the 7-day figures …');
      t.stat.version = 'v7';
      expect(S.statLoading()).toBeNull();
    });

    it('statLoading: gone in the same render the chosen window part arrives; stays while it is another window, not while it is refreshed', () => {
      saved.set('queue-board-stat-days', '28');
      const tab = S.statTabNow();
      const part = (days: number, updating = false) => ({ days, version: 'v', data: { x: 1 }, updating });
      t.stat = { data: data(), version: 'v1', error: null, parts: { summary: part(28), [tab]: part(14) } };
      expect(text(S.statLoading())).toBe('Fetching the 28-day figures …');
      t.stat.parts[tab] = part(28, true);
      expect(S.statLoading()).toBeNull();
      t.stat.parts[tab] = part(28);
      expect(S.statLoading()).toBeNull();
      // Another tab still on its way holds no bar: only the tiles and the chosen tab count.
      t.stat.parts.zzz = part(14, true);
      expect(S.statWaiting(t.stat.parts, 28, tab, 'v1')).toBe(false);
      expect(S.statWaiting(null, 28, tab, null)).toBe(true);
      expect(S.statWaiting(null, 28, tab, 'v1')).toBe(false);
      t.stat = { data: { x: 1 }, version: 'v1', error: null };
    });

    it('statWaiting: a part that is missing, has no data or is for other days is waited for; one being refreshed is not', () => {
      const part = (days: number, updating = false) => ({ days, version: 'v', data: { x: 1 }, updating });
      expect(S.statWaiting({ summary: part(14, true), cost: part(14, true) }, 14, 'cost', 'v')).toBe(false);
      expect(S.statWaiting({ summary: part(14) }, 14, 'cost', 'v')).toBe(true);
      expect(S.statWaiting({ summary: part(14), cost: { ...part(14, true), data: null } }, 14, 'cost', 'v')).toBe(true);
      expect(S.statWaiting({ summary: part(14), cost: part(14) }, 7, 'cost', 'v')).toBe(true);
      expect(S.statWaiting({ summary: part(7), cost: part(14, true) }, 7, 'cost', 'v')).toBe(true);
      expect(S.statWaiting({ summary: part(7), cost: part(7) }, 7, 'cost', 'v')).toBe(false);
    });

    it('statLoading: a failed fetch or refresh replaces the bar with its error line, never a bar spinning on', () => {
      saved.set('queue-board-stat-days', '28');
      t.stat = { data: data(), version: null, error: 'HTTP 500', parts: {} };
      expect(S.statLoading()).toBeNull();
      expect(S.statState(t.stat.data).attr.role).toBe('alert');
      t.stat = { data: data(), version: null, error: null, parts: { summary: { days: 14, updating: false, stale: { error: 'bad JSON', since: 'x' } } } };
      expect(S.statLoading()).toBeNull();
      expect(S.statUpdating().attr.role).toBe('alert');
      t.stat = { data: { x: 1 }, version: 'v1', error: null };
    });

    // BOARD-LAZY-LOAD-2: a part that fails says so in its own panel; the other panels stay as they were.
    it('a failed tab: the error in its panel only, no bar waiting for it; an error of another window is not shown', () => {
      saved.set('queue-board-stat-days', '28');
      const tab = S.statTabNow();
      const part = { days: 28, version: 'v', data: data(), updating: false };
      t.stat = { data: data(), version: 'v1', error: null, parts: { summary: part }, partErrors: { [tab]: { days: 28, error: 'HTTP 503' } } } as any;
      const alerts = (n: Node) => all(n, (x) => x.attr.role === 'alert').map(text);
      const panels: Node[] = S.partSections();
      const mine = panels.find((p) => p.attr['data-tab'] === tab)!;
      expect(alerts(mine)).toHaveLength(1);
      expect(alerts(mine)[0]).toContain('HTTP 503');
      expect(panels.filter((p) => p !== mine).flatMap(alerts)).toEqual([]);
      expect(S.statLoading()).toBeNull();
      (t.stat as any).partErrors[tab].days = 14;
      expect(S.partSections().flatMap(alerts)).toEqual([]);
      expect(S.statLoading()).not.toBeNull();
      t.stat = { data: { x: 1 }, version: 'v1', error: null };
    });

    it('a failed tab with older figures: the error line first in the panel, the figures stay under it', () => {
      saved.set('queue-board-stat-days', '28');
      const tab = 'quality';
      const part = { days: 28, version: 'v', data: data(), updating: false };
      const mine = (): Node => S.partSections().find((p: Node) => p.attr['data-tab'] === tab)!;
      t.stat = { data: data(), version: 'v1', error: null, parts: { summary: part, [tab]: part }, partErrors: {} } as any;
      const figures = text(mine());
      expect(figures).not.toBe('');
      (t.stat as any).partErrors[tab] = { days: 28, error: 'HTTP 503' };
      const panel = mine();
      const line = panel.children[0] as Node;
      expect(line.attr.role).toBe('alert');
      expect(text(line)).toMatch(/^Could not fetch .+: HTTP 503\. The figures below are from the last answer\.$/);
      expect(text(panel)).toBe(text(line) + figures);
      t.stat = { data: { x: 1 }, version: 'v1', error: null };
    });

    // FIX-REVIEW-1812B-1 (finding 7): the whole page drawn, so an error can not hide behind a part that did arrive.
    describe('drawStatistics with one part in and another failed', () => {
      const page = Object.assign(el('main', {}), { querySelectorAll: () => [], querySelector: () => null });
      // eslint-disable-next-line no-new-func
      const drawPage = new Function('el', 'toggletip', 'store', 't', 'window', 'document', 'helpText', 'main', `${source}\nreturn drawStatistics;`)(
        el,
        () => el('button', {}),
        { getItem: () => null, setItem: () => {} },
        t,
        { addEventListener: () => {} },
        doc,
        (id: string) => HELP_TEXTS[id] ?? null,
        page,
      ) as () => void;
      const drawn = (stat: any): Node => {
        page.children.length = 0;
        t.stat = stat;
        drawPage();
        t.stat = { data: { x: 1 }, version: 'v1', error: null };
        return page;
      };
      const part = (over = {}) => ({ days: 14, version: 'v', data: data(), updating: false, ...over });
      const alerts = (n: Node) => all(n, (x) => x.attr.role === 'alert').map(text);
      const tabs = (n: Node) => all(n, (x) => x.attr['data-tab'] != null && x.attr.role === 'tab').map((x) => x.attr['data-tab']);
      const panels = (n: Node) => byClass(n, 'stat-panel').map((x) => x.attr['data-tab']);
      const TABS = ['cost', 'flow', 'quality', 'machine'];

      it('one tab in, the summary failed: the error is on the page, not only a placeholder', () => {
        const n = drawn({ data: null, version: null, error: 'HTTP 503', parts: { machine: part() }, partErrors: { summary: { days: 14, error: 'HTTP 503' } } });
        expect(alerts(n)).toEqual(['Could not fetch the key figures: HTTP 503.']);
        expect(text(n)).not.toContain('Fetching the statistics');
        expect(tabs(n)).toEqual(TABS);
        expect(panels(n)).toEqual(TABS);
      });

      it('a stale part while the summary is still out: the reason is shown', () => {
        const n = drawn({ data: null, version: null, error: null, parts: { machine: part({ stale: { error: 'EBUSY', since: 'x' } }) }, partErrors: {} });
        expect(alerts(n)).toEqual(['Could not refresh: EBUSY; showing data from the last answer.']);
      });

      it('every part in: all five tiles and four tabs with their panels, and no error', () => {
        const days = { costPerDay: [], donePerDay: [], inOutPerDay: [], perClass: [], blockers: [], guards: { byTrack: [], overrides: [] } };
        const parts = Object.fromEntries(['summary', ...TABS].map((k) => [k, part({ data: data(days) })]));
        const n = drawn({ data: data(), version: 'v', error: null, parts, partErrors: {} });
        expect(alerts(n)).toEqual([]);
        expect(byClass(n, 'tile-name').map(text)).toEqual(expect.arrayContaining(NAMES));
        expect(tabs(n)).toEqual(TABS);
        expect(panels(n)).toEqual(TABS);
      });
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
    it('a stale part (the refresh failed on the server) says why and from when; "updating" alone is the bar, no line', () => {
      t.stat = { data: data(), version: 'v1', error: null, parts: { summary: { updating: true } } };
      expect(S.statUpdating()).toBeNull();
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
      expect(text(S.statFocusLine(data()))).toBe('Focus done by: ~Tue 22 Dec (likely; safe by Thu 24 Dec · 14 tasks · ~$42.00)');
    });

    it('no reading: the fifth tile is Focus done by, and the line is left out (no figure twice)', () => {
      const d = withTop({ quota: null, fiveHour: { state: 'empty', line: null } });
      expect(tileNames(d)[4]).toBe('Focus done by');
      expect(tileText(d, 4)).toContain('~Tue 22 Dec');
      expect(S.statFocusLine(d)).toBeNull();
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
  const topSource = readFileSync(join(root, 'board', 'top.js'), 'utf8');
  const fetchBlock = /let statLoader = null;[\s\S]*?\r?\nasync function getStatistics\(\) \{[\s\S]*?\r?\n\}/.exec(topSource)?.[0] ?? '';
  // BOARD-LAZY-LOAD-2: the block runs on the shared loader (board/lazyParts.js), so its source goes in front.
  const loaderSource = readFileSync(join(root, 'board', 'lazyParts.js'), 'utf8');
  const flush = () => new Promise((r) => setTimeout(r, 0));
  // STATS-INSTANT-1: the fetch is in parts (?part=), so each request is answered by its URL: `answer('summary', …)`
  // releases the open request for that part.
  function fetcher(days = 14, tab = 'cost') {
    const st = { key: 'k', view: 'statistics', stat: { data: null as any, version: null as string | null, error: null as string | null, parts: undefined as any } };
    let current = days;
    let draws = 0;
    const urls: string[] = [];
    const open: { url: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
    const api = (url: string) => {
      urls.push(url);
      return new Promise((resolve, reject) => open.push({ url, resolve, reject }));
    };
    // eslint-disable-next-line no-new-func
    const get = new Function('t', 'api', 'statDays', 'draw', 'statTabNow', `${loaderSource}\n${fetchBlock}\nreturn getStatistics;`)(
      st,
      api,
      () => current,
      () => {
        draws++;
      },
      () => tab,
    ) as () => Promise<void>;
    // As setStatDays: the window saved, the version dropped, a fetch asked for.
    const pick = (n: number) => {
      current = n;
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
    const parts = (s: string) => s.split(',').map((p) => `/api/statistics?days=${current}&part=${p}`);
    return { st, get, pick, asked: urls, open, answer, answerAll, parts, draws: () => draws };
  }

  describe('H7: a window pick during a running fetch', () => {
    it('the function is found in top.js', () => {
      expect(fetchBlock).toContain('lazyParts({');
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

    // BOARD-LAZY-LOAD-2: only the tab that failed has the error; the page's own line is for the tiles (summary).
    it('a failed tab: its own error and no page error; the parts that came are kept, and the error goes when it is back', async () => {
      const f = fetcher(14);
      f.get();
      await f.answer('summary', { data: { windowDays: 14 }, version: 's' });
      await f.answer('cost', new Error('HTTP 503'));
      await f.answerAll(14);
      expect(f.st.stat.error).toBeNull();
      expect((f.st.stat as any).partErrors).toEqual({ cost: { days: 14, error: 'HTTP 503' } });
      expect(f.st.stat.parts.cost).toBeUndefined();
      expect(f.st.stat.parts.machine.version).toBe('machine-14');
      f.get();
      await f.answerAll(14);
      expect((f.st.stat as any).partErrors).toEqual({});
      expect(f.st.stat.parts.cost.version).toBe('cost-14');
    });

    it('a failed summary is the page error at once, with the figures it had; a pick away and back has a version again', async () => {
      const f = fetcher(14);
      f.get();
      await f.answerAll(14);
      f.get();
      await f.answer('summary', new Error('HTTP 503'));
      expect(f.st.stat).toMatchObject({ error: 'HTTP 503', data: { windowDays: 14 }, version: 'summary-14' });
      await f.answerAll(14, true);
      f.get();
      f.pick(28);
      f.pick(14);
      expect(f.st.stat.version).toBeNull();
      await f.answerAll(14, true);
      expect(f.st.stat).toMatchObject({ error: null, version: 'summary-14' });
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
    const load = (store: object) =>
      // eslint-disable-next-line no-new-func
      new Function('el', 'toggletip', 'store', 't', 'openDecisions', 'getStatistics', 'window', 'document', `${source}\nreturn { statDays, setStatDays, statTabNow, chooseStatTab };`)(
        el,
        () => null,
        store,
        { stat: { data: null, version: 'v1', error: null } },
        () => {},
        () => fetches.push('fetch'),
        { addEventListener: () => {} },
        blockedDoc,
      ) as Record<string, any>;
    const B = load({ getItem: () => null, setItem: () => {} });

    it('a store that throws on read and write: the defaults, and a choice still holds', () => {
      const denied = () => {
        throw new Error('SecurityError');
      };
      const X = load({ getItem: denied, setItem: denied });
      expect([X.statTabNow(), X.statDays()]).toEqual(['cost', 14]);
      X.chooseStatTab('flow');
      X.setStatDays(7);
      expect([X.statTabNow(), X.statDays()]).toEqual(['flow', 7]);
      fetches.length = 0;
    });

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
});
