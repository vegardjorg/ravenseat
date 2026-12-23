// =============================================================
// queueBoardStatsHealth.test.ts: the Statistics health signals (ST-INSIGHT-HEALTH).
//   - data/statistics.mjs: turnSpikes (lib/costMeasures.js turnCheck with the Claude Code version), ciPassRate (the
//     ciWatch rows), gateLoad (lib/gateHealth.js load factors), compactionCounts (tracks and main sessions apart) and
//     unlinkedReasons (costMeasures.unknownSources), from fixture rows, with their empty and error states,
//   - board/statistics.js: the Needs attention item (none when quiet), the per-turn table, the CI figure of "Does the
//     work land right?" (too few under 5), the check load table, the flaky files of the checks card, the slow guard line, the compaction line
//     and the cost with no task by reason, each with its empty and error state.
// A unit file: the board functions run alone with a stub `el` (a plain tree), no DOM and no process.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const root = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const source = readFileSync(join(root, 'board', 'statistics.js'), 'utf8');
const helpSource = readFileSync(join(root, 'board', 'helptexts.js'), 'utf8');
const fnNamed = (name: string) => {
  const m = new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
  if (!m) throw new Error(`no function ${name}`);
  return m;
};

type Node = { tag: string; attrs: Record<string, any> | null; kids: unknown[] };
const stubEl = (tag: string, attrs: Record<string, unknown> | null, ...kids: unknown[]): Node => ({
  tag,
  attrs,
  kids: kids.flat(2).filter((k) => k != null && k !== false),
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

// eslint-disable-next-line no-new-func
const HELP_TEXTS = new Function(`${helpSource}; return HELP_TEXTS;`)() as Record<string, { tip: string }>;
const counts = (x: number, d = 0) => Number(x ?? 0).toFixed(d);
const NAMES = [
  'turnSpikeAttention',
  'turnCheckBody',
  'ciPassRow',
  'figureRowsShown',
  'figureCard',
  'tile',
  'tileTip',
  'missedLine',
  'classTable',
  'deliveryCard',
  'gateLoadPart',
  'fixesLinked',
  'termLine',
  'gateHealthCard',
  'slowGuardText',
  'guardTable',
  'windowDaysOf',
  'compactionLine',
  'unlinkedBody',
  'remarkLine',
  'sectionTargets',
  'attentionTargetOk',
  'expensiveFoldShown',
  'costSectionOf',
];

let B: Record<string, (...a: any[]) => any>;
let D: Record<string, any>;

beforeAll(async () => {
  const own: Record<string, unknown> = {
    el: stubEl,
    counts,
    usd: (x: number) => `$${Number(x ?? 0).toFixed(2)}`,
    plural: (n: number, one: string, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`,
    oneDecimal: (x: number) => counts(x, Number.isInteger(Number(x)) ? 0 : 1),
    figureValue: (x: number | null) => (x == null ? '-' : String(x)),
    metricsTableOf: (head: string[], rows: string[][]) => stubEl('table', { head, rows }),
    scrollBox: (x: unknown) => stubEl('div', { class: 'scroll' }, x),
    cardTitle: (id: string, text: string, help: string) => stubEl('h4', { id, help }, text),
    toggletip: (id: string, o: { label?: string } = {}) => stubEl('button', { 'data-toggletip-id': id, label: o.label }),
    adviceLine: (text: string) => stubEl('p', { class: 'graph-advice', text }),
    HELP_TEXTS,
    // A fold as a plain node with its id, so costSectionOf's folds are found by id.
    deepFold: (id: string, title: unknown, ...content: unknown[]) => stubEl('details', { id }, title, ...content),
    statSection: (id: string, title: string, ...content: unknown[]) => stubEl('section', { id, title }, ...content),
    chartCrossed: () => null,
    statSectionTab: (fold: { id?: string }) => /^stat-section-(.+)$/.exec(fold?.id ?? '')?.[1] ?? null,
  };
  const env = new Proxy(own, {
    has: (o, k) => typeof k === 'string' && (k in o || !(k in globalThis)),
    get: (o, k) => (k in o ? o[k as string] : k === Symbol.unscopables ? undefined : () => stubEl(`stub:${String(k)}`, null)),
    set: (o, k, v) => ((o[k as string] = v), true),
  });
  // eslint-disable-next-line no-new-func
  B = new Function('env', `with (env) { ${NAMES.map(fnNamed).join('\n')}; return { ${NAMES.join(', ')} }; }`)(env);
  D = await import(join(root, 'data', 'statistics.mjs'));
});

const DAY = 86_400_000;
const now = Date.parse('2026-12-18T12:00:00Z');
const ago = (d: number) => new Date(now - d * DAY).toISOString();
const table = (n: unknown) => find(n, (x) => x.tag === 'table')[0]?.attrs as { head: string[]; rows: string[][] } | undefined;

/** Done rows: 5 baseline track agents at 100 output per turn 3 days ago, one recent agent at `recent` per turn. */
const doneRows = (recent: number) => [
  ...[1, 2, 3, 4, 5].map((i) => ({ event: 'done', time: ago(3), agent_id: `b${i}`, agent_type: 'track', modelTurns: 10, tokens: { output: 1000 }, cc_version: '2.1.0' })),
  { event: 'done', time: ago(0.1), agent_id: 'r1', agent_type: 'track', modelTurns: 10, tokens: { output: recent * 10 }, cc_version: '2.2.0' },
];

describe('the per-turn token check (acceptance 1)', () => {
  it('turnSpikes: a 3x jump in output per turn warns with the agent type and the Claude Code version', () => {
    const t = D.turnSpikes(doneRows(300), { now });
    expect(t.state).toBe('ok');
    expect(t.warnings).toEqual([{ type: 'track', metric: 'output', value: 300, median: 100, n: 5, ratio: 3, version: '2.2.0' }]);
    expect(t.perType[0]).toMatchObject({ type: 'track', recent: { n: 1, output: 300 } });
  });

  it('quiet: no warning under 2x, no agent recently: empty; a broken input: error', () => {
    expect(D.turnSpikes(doneRows(150), { now }).warnings).toEqual([]);
    expect(D.turnSpikes([], { now }).state).toBe('empty');
    expect(D.turnSpikes({ [Symbol.iterator]: () => { throw new Error('boom'); } } as never, { now })).toEqual({ state: 'error', error: 'boom' });
  });

  it('the Needs attention item names the agent type, factor and version; nothing when none fires', () => {
    const t = D.turnSpikes(doneRows(300), { now });
    expect(B.turnSpikeAttention(t)).toEqual({
      text: 'Agents write more per turn than usual: track output is 3x its 14-day median on Claude Code 2.2.0. A model or Claude Code update may have changed it.',
      tab: 'errors',
    });
    const two = { ...t, warnings: [...t.warnings, { ...t.warnings[0], metric: 'thinking', ratio: 2.4 }] };
    expect(B.turnSpikeAttention(two).text).toContain('(and 1 more warning)');
    expect(B.turnSpikeAttention({ ...t, warnings: [two.warnings[1]] }).text).toMatch(/^Agents think more per turn than usual: track thinking is 2\.4x /);
    expect(B.turnSpikeAttention(D.turnSpikes(doneRows(150), { now }))).toBeNull();
    expect(B.turnSpikeAttention({ state: 'error' })).toBeNull();
    expect(B.turnSpikeAttention(undefined)).toBeNull();
    expect(source).toContain('(d) => turnSpikeAttention(d.sections?.machine?.turnCheck),');
  });

  it('the item links to the Tool errors fold that holds the per-turn table, and that fold is a link target', () => {
    expect(B.turnSpikeAttention(D.turnSpikes(doneRows(300), { now })).tab).toBe('errors');
    // The fold the table is drawn in carries that id (deepFold('errors', ...) gives stat-section-errors).
    expect(source).toContain("deepFold('errors', 'Tool errors, API errors and the per-turn watchdog', [...(errors ?? []), ...(turns ?? [])])");
    expect(source).toContain("errors: 'per-turn table',");
    // A drawn panel's deep-dive folds count as targets, so the strip keeps the link.
    const machine = { id: 'stat-section-machine', querySelectorAll: (sel: string) => (sel === 'details.stat-deep' ? [{ id: 'stat-section-errors' }, { id: 'x' }] : []) };
    const targets = B.sectionTargets([{ id: 'stat-section-cost' }, machine]);
    expect([...targets]).toEqual(['cost', 'machine', 'errors']);
    expect(B.attentionTargetOk('errors', targets)).toBe(true);
    expect(B.attentionTargetOk('errors', B.sectionTargets([{ id: 'stat-section-machine' }]))).toBe(false);
  });

  it('the per-turn table in the Tool errors fold; a baseline under 5 agents says too few; empty and error lines', () => {
    const body = B.turnCheckBody(D.turnSpikes(doneRows(300), { now }));
    expect(table(body)!.head).toEqual(['Agent type', 'Agents', 'Output', 'Output before', 'Thinking', 'Thinking before']);
    expect(table(body)!.rows).toEqual([['track', '1', '300', '100 (5)', '-', 'too few (0)']]);
    expect(textOf(body)).toContain('2.2.0 (1 agent)');
    expect(find(body, (x) => x.tag === 'button')[0].attrs!['data-toggletip-id']).toBe('stat.health.turnCheck');
    expect(textOf(B.turnCheckBody({ state: 'empty', recent_hours: 24 }))).toContain('no agent finished in the last 24 h');
    expect(textOf(B.turnCheckBody({ state: 'error', error: 'boom' }))).toContain('Could not build the per-turn check');
    expect(B.turnCheckBody(undefined)).toBeNull();
  });
});

describe('CI pass rate, gate load, flaky files and slow guards (acceptance 2)', () => {
  const ci = (verdict: string, d = 1) => ({ time: ago(d), event: 'ciWatch', verdict });
  /** The board's words for a null loadCalm, before and after the STATS-BOARD-NOISE-1 WIRE line on board/statistics.js. */
  const NO_CALM = '(?:no calm run yet|under 3 calm runs)';

  it('ciPassRate: green / (green + red) in the window; none, timeout and infra apart', () => {
    const rows = [ci('green'), ci('green'), ci('green'), ci('check'), ci('none'), ci('timeout'), ci('infra'), ci('green', 30), { time: ago(1), event: 'gate' }];
    expect(D.ciPassRate(rows, { from: now - 14 * DAY, to: now + 1 })).toEqual({
      state: 'ok',
      green: 3,
      red: 1,
      none: 1,
      timeout: 1,
      infra: 1,
      other: 0,
      judged: 4,
      rate_pct: 75,
    });
    expect(D.ciPassRate([], { from: 0 }).state).toBe('empty');
    expect(D.ciPassRate([ci('none')], { from: 0 }).rate_pct).toBeNull();
    expect(D.ciPassRate(5 as never, { from: 0 }).state).toBe('error');
  });

  it('STATS-BOARD-NOISE-1: ciPassRate counts a commit once, with its last result in the window', () => {
    const on = (sha: string | null, verdict: string, d: number) => ({ ...ci(verdict, d), sha });
    const rows = [
      on('a', 'check', 2), on('a', 'check', 1), // the same red push logged twice
      on('b', 'green', 1), on('b', 'check', 3), // red, then green; the later row comes first in the log
      on('c', 'green', 1),
      on('c', 'check', -1), // after the window: not its last result yet
      on(null, 'green', 1), on(null, 'green', 1), // no commit recorded: each on its own
    ];
    expect(D.ciPassRate(rows, { from: now - 14 * DAY, to: now + 1 })).toMatchObject({ green: 4, red: 1, judged: 5, rate_pct: 80 });
    // Two rows of one commit at the same time: the later one in the log counts, whichever verdict it has.
    const rate = (...r: object[]) => D.ciPassRate(r, { from: now - 14 * DAY, to: now + 1 });
    expect(rate(on('d', 'check', 1), on('d', 'green', 1))).toMatchObject({ green: 1, red: 0, judged: 1 });
    expect(rate(on('d', 'green', 1), on('d', 'check', 1))).toMatchObject({ green: 0, red: 1, judged: 1 });
    // The last result is of any kind: a time-out after a green run leaves the commit out of the rate.
    expect(rate(on('e', 'green', 2), on('e', 'timeout', 1))).toMatchObject({ green: 0, timeout: 1, judged: 0, rate_pct: null });
  });

  it('Does the work land right? shows the CI figure; under 5 pushes too few; no rows: no figure; error: a dash', () => {
    const flow = { fixRounds: { per_task: 0.2, started: 2 }, firstPass: { merged: 10 } };
    const rate = { state: 'ok', green: 9, red: 1, none: 1, timeout: 0, infra: 0, judged: 10, rate_pct: 90 };
    const cells = (card: Node) => find(card, (x) => /^tile\b(?!-)/.test(String(x.attrs?.class ?? ''))).map((x) => textOf(x).replace(/\s+/g, ' ').trim());
    const line = cells(B.deliveryCard(flow, rate)).find((r) => r.includes('CI green after push'));
    expect(line).toContain('90 %');
    expect(line).toContain('9 green of 10 pushes; apart: 1 with no run');
    const few = cells(B.deliveryCard(flow, { ...rate, green: 2, red: 1, judged: 3, rate_pct: 67 })).find((r) => r.includes('CI green'));
    expect(few).toContain('too few');
    expect(cells(B.deliveryCard(flow, { state: 'empty', green: 0, red: 0, judged: 0, rate_pct: null })).join()).not.toContain('CI green');
    expect(cells(B.deliveryCard(flow, null)).join()).not.toContain('CI green');
    expect(B.ciPassRow({ state: 'error', error: 'x' })).toMatchObject({ value: '-', detail: 'could not read the CI rows' });
    expect(B.ciPassRow({ state: 'ok', green: 1, judged: 1, rate_pct: 100 }).tip).toBe(HELP_TEXTS['stat.health.ci'].tip);
    expect(source).toContain('deliveryCard(d.flow, q?.ci)');
  });

  it('gateLoad: loadNow against loadCalm per command, read as slower or busy', () => {
    const gate = (cmd: string, sec: number, free: number, d = 1) => ({ time: ago(d), event: 'gate', gates: [cmd], failed: [], durations: { [cmd]: sec }, min_free_memory_pct: free });
    const rows = [
      ...[10, 10, 10].map((s) => gate('lint', s, 80)),
      gate('lint', 30, 10),
      ...[10, 20, 20].map((s) => gate('test', s, 80)),
      gate('old', 1, 80, 30),
    ];
    const l = D.gateLoad(rows, { from: now - 14 * DAY });
    expect(l.state).toBe('ok');
    expect(l.rows).toEqual([
      { command: 'lint', loadNow: 3, loadCalm: 1, reading: 'busy' },
      { command: 'test', loadNow: 2, loadCalm: 2, reading: 'slower' },
    ]);
    // KS-S62 (review KS-S57 tests L3): the thresholds come from lib/gateHealth.js's exports (the WIRE is applied), so
    // other values there change the reading; a non-number export falls back to GATE_SLOWER and GATE_BUSY.
    const GH = require('../../../../plugin/scripts/orchestrator/lib/gateHealth.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const saved = { SLOWER: GH.SLOWER, LOAD_NOW: GH.LOAD_NOW };
    try {
      GH.SLOWER = 3;
      GH.LOAD_NOW = 4;
      expect(D.gateLoad(rows, { from: now - 14 * DAY }).rows.map((r: { reading: string }) => r.reading)).toEqual(['ok', 'ok']);
      GH.SLOWER = 'x';
      GH.LOAD_NOW = undefined;
      expect(D.gateLoad(rows, { from: now - 14 * DAY }).rows.map((r: { reading: string }) => r.reading)).toEqual(['busy', 'slower']);
    } finally {
      Object.assign(GH, saved);
    }
    // STATS-BOARD-NOISE-1: slow now with no calm run to compare is not measured, never busy; the board prints the word.
    const unknown = D.gateLoad([10, 10, 30].map((s) => gate('lint', s, 5)), {});
    expect(unknown.rows).toEqual([{ command: 'lint', loadNow: 3, loadCalm: null, reading: 'not measured' }]);
    expect(table(B.gateLoadPart(unknown))!.rows).toEqual([['lint', 'x 3', expect.stringMatching(new RegExp(`^${NO_CALM}$`)), 'not measured']]);
    expect(D.gateLoad([10, 10, 11].map((s) => gate('lint', s, 5)), {}).rows[0].reading).toBe('ok');
    // The project's own all-slots level when it is set; not set or off: the load guard's default.
    const at20 = [10, 10, 10, 30].map((s) => gate('lint', s, 20));
    expect(D.gateLoad(at20, { calmFreePct: 25 }).rows[0].reading).toBe('not measured');
    for (const calmFreePct of [undefined, NaN, 0]) expect(D.gateLoad(at20, { calmFreePct }).rows[0].reading).toBe('busy');
    expect(D.gateLoad([], {}).state).toBe('empty');
    expect(D.gateLoad(5 as never, {}).state).toBe('error');
  });

  it('STATS-BOARD-NOISE-1: statisticsData hands loadGuard.allSlotsFreeMemoryPct from queue.config.json to the gate load', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stat-calm-'));
    const saved = process.env.QUEUE_CONFIG;
    try {
      const file = (name: string, text: string) => (writeFileSync(join(dir, name), text), join(dir, name));
      const time = new Date(Date.now() - DAY).toISOString();
      const rows = [10, 10, 10, 30].map((s) =>
        JSON.stringify({ event: 'gate', time, kind: 'quick', gates: ['lint'], failed: [], durations: { lint: s }, min_free_memory_pct: 30 }),
      );
      const log = file('times.jsonl', `${rows.join('\n')}\n`);
      const queueFile = file('queue.json', JSON.stringify({ tasks: [] }));
      const load = (allSlotsFreeMemoryPct: number) => {
        process.env.QUEUE_CONFIG = file(`calm-${allSlotsFreeMemoryPct}.config.json`, JSON.stringify({ loadGuard: { allSlotsFreeMemoryPct } }));
        const st = D.statisticsData({
          ROOT: dir,
          MAIN_TREE: dir,
          FOLDER: dir,
          REAL: { FOLDER: dir },
          FILE: queueFile,
          PLAN_FILE: join(dir, 'plans.json'),
          TIME_LOG: log,
          revertedNow: () => [],
        });
        return st.statistics(14).data.sections.quality.gates.load.rows;
      };
      // Every run had 30 % free: calm at a level of 20, not at 40.
      expect(load(20)).toEqual([{ command: 'lint', loadNow: 3, loadCalm: 1, reading: 'busy' }]);
      expect(load(40)).toEqual([{ command: 'lint', loadNow: 3, loadCalm: null, reading: 'not measured' }]);
    } finally {
      if (saved === undefined) delete process.env.QUEUE_CONFIG;
      else process.env.QUEUE_CONFIG = saved;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('the check load reads against the calm load; the checks card names the top flaky files', () => {
    const load = { state: 'ok', rows: [{ command: 'lint', loadNow: 3, loadCalm: 1, reading: 'busy' }, { command: 'test', loadNow: 2, loadCalm: null, reading: 'busy' }] };
    // One table row per command (BOARD-STATS-PHONE-1; order, fold and empty state: boardStatsPhone.test.ts).
    const part = B.gateLoadPart(load);
    expect(find(part, (x) => x.tag === 'button')[0].attrs!['data-toggletip-id']).toBe('stat.health.load');
    expect(table(part)!.rows).toEqual([
      ['lint', 'x 3', 'x 1', 'a busy machine, not a slower check'],
      ['test', 'x 2', expect.stringMatching(new RegExp(`^${NO_CALM}$`)), 'a busy machine, not a slower check'],
    ]);
    expect(textOf(B.gateLoadPart({ state: 'error' }))).toContain('Could not build the check load');
    const g = {
      runs: 7,
      minRuns: 50,
      neverRed: [],
      commands: [{ command: 'lint', runs: 4, red: 0, flaky: 0, p50: 10, p95: 30 }],
      flakyFiles: { runs: 2, top: ['a', 'b', 'c', 'd', 'e', 'f'].map((f, i) => ({ file: `${f}.test.ts`, count: 6 - i })) },
    };
    const card = B.gateHealthCard({ gates: g }, null);
    expect(textOf(card)).toContain('a.test.ts (6), b.test.ts (5), c.test.ts (4), d.test.ts (3), e.test.ts (2)');
    expect(textOf(card)).not.toContain('f.test.ts');
    expect(find(card, (x) => x.attrs?.['data-tip-id'] === 'stat.health.flakyFiles')).toHaveLength(1);
  });

  it('Guard decisions lists the slow guard runs (count, per guard, the slowest); none: no line', () => {
    const slow = { count: 3, maxMs: 12_400, thresholdMs: 5000, byGuard: { write: 1, push: 2 } };
    expect(B.slowGuardText(slow)).toBe('Slow guard runs: 3 took 5 s or more (push 2, write 1), the slowest 12.4 s.');
    const t = B.guardTable({ byTrack: [], overrides: [], slow }, 14);
    expect(textOf(t)).toContain('Slow guard runs: 3');
    expect(find(t, (x) => x.tag === 'button')[0].attrs!['data-toggletip-id']).toBe('stat.health.slowGuards');
    expect(B.slowGuardText({ count: 0 })).toBeNull();
    expect(textOf(B.guardTable({ byTrack: [], overrides: [], slow: { count: 0 } }, 14))).not.toContain('Slow guard');
  });
});

describe('STATS-BOARD-NOISE-1: the 1h cache is judged on the time since its TTL last changed', () => {
  /** A usage event that wrote `tokens` at one TTL, with 0.1 % of its reads after 5 min. */
  const wrote = (ttl: '1h' | '5m', d: number, tokens = 1_000_000) => ({
    time: ago(d),
    type: 'track',
    agent: `${ttl}-${d}`,
    usd: 1,
    tokens: { output: 10, cache_read: 10_000, [`cache_written_${ttl}`]: tokens },
    cache_read_after_5m: 10,
  });
  const run = (ttl: '1h' | '5m', from: number, n = 5) => Array.from({ length: n }, (_, i) => wrote(ttl, from - i * 0.1));
  const cache = (events: object[]) =>
    D.rolesAndModels({ events, rows: [], queue: { tasks: [] }, from: now - 14 * DAY, to: now + 1, isReviewer: () => false }).roles.cache1h;

  it('after a change to 5m the old 1h writes no longer warn, also with a late agent still on 1h', () => {
    const events = [...run('1h', 10), ...run('5m', 5), wrote('1h', 4, 2_000), ...run('5m', 3)];
    expect(D.lastCacheTtlChange(events, { from: now - 14 * DAY, to: now + 1 })).toBe(Date.parse(ago(5)));
    expect(cache(events)).toEqual({ written: 2_000, read_after_5m_pct: 0.1, verdict: '5m', attention: false });
    // Back to 1h: only the writes since then, and they warn again.
    expect(cache([...events, ...run('1h', 2)])).toMatchObject({ written: 5_000_000, attention: true });
  });

  it('no TTL change: the whole window is judged as before', () => {
    expect(D.lastCacheTtlChange(run('1h', 10), {})).toBeNull();
    expect(cache(run('1h', 10))).toMatchObject({ written: 5_000_000, verdict: '5m', attention: true });
    // Four events on the other TTL are not a change yet.
    expect(D.lastCacheTtlChange([...run('1h', 10), ...run('5m', 5, 4)], {})).toBeNull();
    expect(D.lastCacheTtlChange(null, {})).toBeNull();
  });

  it('lastCacheTtlChange: the window edges, a tie within one event and events out of time order', () => {
    const events = [...run('1h', 10), ...run('5m', 5)];
    const [first, last, change] = [events[0], events[9], events[5]].map((h) => Date.parse(h.time));
    // `from` is in the window and `to` is not: one event less on either side leaves no full row of 5.
    expect(D.lastCacheTtlChange(events, { from: first, to: last + 1 })).toBe(change);
    expect(D.lastCacheTtlChange(events, { from: first + 1, to: last + 1 })).toBeNull();
    expect(D.lastCacheTtlChange(events, { from: first, to: last })).toBeNull();
    // As much written at 1h as at 5m counts as 5m.
    const tied = run('5m', 5).map((h) => ({ ...h, tokens: { ...h.tokens, cache_written_1h: 1_000_000 } }));
    expect(D.lastCacheTtlChange([...run('1h', 10), ...tied], {})).toBe(change);
    expect(D.lastCacheTtlChange([...events].reverse(), {})).toBe(change);
  });

  it('1h writes under 1 % of the cache writes never warn, whatever their size', () => {
    const role = (hour: number, five: number) => ({ tokens: { cache_written_1h: hour, cache_written_5m: five, cache_read: 1000, cache_read_after_5m: 1 } });
    expect(D.cache1hLine([role(2e6, 198e6)]).attention).toBe(true); // exactly 1 %
    expect(D.cache1hLine([role(2e6, 199e6)]).attention).toBe(false);
    // The 5 min writes of a role that wrote nothing at 1h count in the share too.
    expect(D.cache1hLine([role(2e6, 0), role(0, 199e6)]).attention).toBe(false);
  });
});

describe('compactions apart and the cost with no task by reason (acceptance 3)', () => {
  it('compactionCounts: tracks and main sessions apart, the orchestrator among them, the window only', () => {
    const rows = [
      { time: ago(1), scope: 'track' },
      { time: ago(2), scope: 'track' },
      { time: ago(1), scope: 'session', orchestrator: true },
      { time: ago(1), scope: 'session', orchestrator: false },
      { time: ago(1), scope: 'session', orchestrator: true },
      { time: ago(30), scope: 'session', orchestrator: true },
    ];
    expect(D.compactionCounts(rows, { from: now - 14 * DAY })).toEqual({ state: 'ok', tracks: 2, session: 3, orchestrator: 2 });
    expect(D.compactionCounts([], {}).state).toBe('empty');
    expect(D.compactionCounts(5 as never, {}).state).toBe('error');
  });

  it('the context fold line counts both; empty and error lines', () => {
    expect(B.compactionLine({ state: 'ok', tracks: 2, session: 3, orchestrator: 2 })).toEqual({
      text: 'Compactions: 2 track compactions, 3 main-session compactions (2 orchestrator, 1 other).',
      help: 'stat.health.compactions',
      label: 'Compactions',
    });
    expect(B.compactionLine({ state: 'ok', tracks: 1, session: 0, orchestrator: 0 }).text).toBe('Compactions: 1 track compaction, 0 main-session compactions.');
    expect(B.compactionLine({ state: 'empty', tracks: 0, session: 0, orchestrator: 0 }).text).toBe('No compactions in the window.');
    expect(B.compactionLine({ state: 'error', error: 'x' }).text).toContain('Could not count the compactions');
    expect(B.compactionLine(undefined)).toBeNull();
    expect(source).toContain('compactionLine(c.context.compactionSplit)');
  });

  it('unlinkedReasons: the cost with no task split by reason, with USD, agents and agent types', () => {
    const ev = (agent: string, type: string, usd: number, track: string | null = null, d = 1) => ({ time: ago(d), agent, type, usd, track });
    const events = [ev('a1', 'track', 2), ev('a2', 'track', 1), ev('u1', 'unknown', 0.5), ev('t1', 'track', 9, 'T1'), ev('old', 'track', 50, null, 30)];
    const u = D.unlinkedReasons(events, { from: now - 14 * DAY, to: now + 1, exists: (id: string) => id === 'T1' });
    expect(u.state).toBe('ok');
    expect(u).toMatchObject({ usd: 3.5, agents: 3 });
    expect(u.reasons.map((r: any) => [r.reason, r.usd, r.agents])).toEqual([
      ['no-task-id', 3, 2],
      ['no-agent-type', 0.5, 1],
    ]);
    expect(typeof u.reasons[0].text).toBe('string');
    expect(u.reasons[0].types).toEqual([{ type: 'track', usd: 3, agents: 2 }]);
    expect(D.unlinkedReasons([ev('t1', 'track', 9, 'T1')], { from: 0, exists: () => true }).state).toBe('empty');
    expect(D.unlinkedReasons(events, { from: 0, exists: () => { throw new Error('boom'); } })).toEqual({ state: 'error', error: 'boom' });
  });

  it('costSectionOf draws the fold for reasons or an error with no expensive task, and none for an empty split', () => {
    const d = (cost: Record<string, unknown>) => ({
      windowDays: 14,
      nightWindow: '23-06',
      keyFigures: { dailyBudget: null },
      costPerDay: [],
      orchestratorDays: { state: 'ok' },
      metrics: { agents: 0, perModel: [] },
      sections: { cost: { phases: [], tokenMix: [], cacheExpiry: [], context: { points: [], cap: 300_000, near: 0, source: 'default', compactions: 0 }, expensive: [], ...cost } },
    });
    const fold = (tab: Node) => find(tab, (x) => x.tag === 'details' && x.attrs?.id === 'expensive')[0];
    const error = fold(B.costSectionOf(d({ unlinked: { state: 'error', error: 'boom' } })));
    expect(textOf(error)).toContain('Could not split the cost with no task');
    expect(fold(B.costSectionOf(d({ unlinked: { state: 'empty', reasons: [] } })))).toBeUndefined();
    const ok = fold(B.costSectionOf(d({ unlinked: { state: 'ok', usd: 1, agents: 1, reasons: [{ reason: 'no-task-id', text: 'no task id', usd: 1, agents: 1, types: [] }] } })));
    expect(table(ok)!.rows).toEqual([['no task id', '$1.00', '1', '-']]);
    const withTasks = fold(B.costSectionOf(d({ expensive: [{ id: 'T1', class: 'K', usd: 3, fix_rounds: 0, context_max: 0 }], unlinked: { state: 'empty', reasons: [] } })));
    expect(textOf(withTasks)).toContain('No cost without a task in the last 14 days.');
    // cicd-RV108: the fold is named for what it holds.
    // the deepFold stub keeps the title as the fold's first child
    const summary = (f: Node) => f.kids[0];
    expect(summary(withTasks)).toBe('Most expensive tasks');
    expect(summary(ok)).toBe('Cost with no task');
    expect(B.expensiveFoldShown({ unlinked: { state: 'empty' } })).toBe(false);
    expect(B.expensiveFoldShown(undefined)).toBe(false);
  });

  it('the fold lists the reasons; empty and error states', () => {
    const u = { state: 'ok', usd: 3.5, agents: 3, reasons: [{ reason: 'no-task-id', text: 'no task id', usd: 3, agents: 2, types: [{ type: 'track', usd: 3, agents: 2 }] }] };
    const body = B.unlinkedBody(u, 14);
    expect(textOf(body)).toContain('Cost with no task in the last 14 days: $3.50 over 3 agents, by reason:');
    expect(table(body)!.rows).toEqual([['no task id', '$3.00', '2', 'track $3.00']]);
    expect(textOf(B.unlinkedBody({ state: 'empty', reasons: [] }, 7))).toContain('No cost without a task in the last 7 days.');
    expect(textOf(B.unlinkedBody({ state: 'error', error: 'boom' }, 7))).toContain('Could not split the cost with no task');
    expect(textOf(B.unlinkedBody({ state: 'error', error: 'boom' }, 7))).not.toContain('boom');
    expect(B.unlinkedBody(undefined, 7)).toBeNull();
  });
});

describe('the help texts', () => {
  it('every stat.health key is plain and under 200 characters', () => {
    const keys = Object.keys(HELP_TEXTS).filter((k) => k.startsWith('stat.health.'));
    expect(keys.sort()).toEqual(['stat.health.ci', 'stat.health.compactions', 'stat.health.flakyFiles', 'stat.health.load', 'stat.health.slowGuards', 'stat.health.turnCheck', 'stat.health.unlinked']);
    for (const k of keys) {
      expect(HELP_TEXTS[k].tip.length, k).toBeLessThan(200);
      expect(HELP_TEXTS[k].tip, k).not.toMatch(/<|\(s\)/);
    }
  });
});
