// =============================================================
// COST-SAME-1: the board and `ravenseat cost` count the same main sessions (one that worked in another repo is left out
// of both), and every figure on spent money follows one price rule (today's price, from the logged tokens).
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const ORCHESTRATOR = resolve(__dirname, '../../../../plugin/scripts/orchestrator');
const TK = require(join(ORCHESTRATOR, 'lib/timeCost.js'));
const CE = require(join(ORCHESTRATOR, 'lib/costEstimate.js'));
const SX = require(join(ORCHESTRATOR, 'lib/statisticsSections.js'));

const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const MODEL = 'claude-opus-5-6';
const PRICE = { input: 4, output: 20, cache_read: 0.2 };
const tokens = (output: number) => ({ input: 0, output, cache_read: 0, cache_written: 0 });
/** A done row of one agent with `mtok` million output tokens. */
const done = (agent: string, track: string, mtok: number, model = MODEL) => ({
  event: 'done', time: ago(5), agent_id: agent, agent_type: 'track', track, model, modelTurns: 1, tokens: tokens(mtok * 1e6),
});
/** A merged task with its saved cost: `usd` for `mtok` million tokens of one agent. */
const task = (id: string, usd: number, agent: string, mtok: number, extra: object = {}) => ({
  id, title: id, class: 'K', status: 'done', added_at: ago(30), started: ago(10), done: ago(4),
  cost: {
    usd,
    tokens: { sum: mtok * 1e6 },
    agents: [{ agent, type: 'track', usd, tokens: mtok * 1e6, phase: 'build' }],
    phases: { build: usd, review: 0, fix: 0, fix_rounds: 0 },
  },
  ...extra,
});
const sectionsOf = (tasks: object[], rows: object[]) => SX.sections({ queue: { tasks }, rows, statistics: {}, now: NOW });

afterEach(() => TK.setPriceOverrides(undefined));

describe('one price rule', () => {
  it('a price change moves the direct median and the cost per merged task together', () => {
    const tasks = [task('A', 20, 'a1', 1), task('B', 40, 'b1', 2), task('C', 60, 'c1', 3)];
    const rows = [done('a1', 'A', 1), done('b1', 'B', 2), done('c1', 'C', 3)];
    TK.setPriceOverrides({ [MODEL]: PRICE });
    const before = sectionsOf(tasks, rows);
    expect(before.top.costAllIn).toMatchObject({ usd: 40, direct_median: 40 });
    TK.setPriceOverrides({ [MODEL]: { ...PRICE, output: 10 } });
    const after = sectionsOf(tasks, rows);
    expect(after.top.costAllIn).toMatchObject({ usd: 20, direct_median: 20, direct_day_priced: 0 });
    // Every figure built on the saved cost moves with it: the expensive list, the phases and the fix buckets.
    expect(after.cost.expensive.map((x: { usd: number }) => x.usd)).toEqual([30, 20, 10]);
    expect(after.cost.phases).toEqual([expect.objectContaining({ class: 'K', build: 60 })]);
    expect(after.cost.fixBuckets.rows[0].usd).toBe(60);
    // The saved tasks are never changed.
    expect(tasks[0].cost.usd).toBe(20);
  });

  it('the calibration takes the same price when it gets the usage events', () => {
    TK.setPriceOverrides({ [MODEL]: { ...PRICE, output: 10 } });
    const queue = { tasks: [task('A', 20, 'a1', 1)] };
    const events = TK.usageEvents([done('a1', 'A', 1)]);
    expect(CE.calibration(CE.repricedQueue(queue, events), { now: NOW }).rows[0].median_usd).toBe(10);
    expect(CE.calibration(queue, { now: NOW }).rows[0].median_usd).toBe(20);
  });

  it('the fix part of an agent is priced with the agent', () => {
    TK.setPriceOverrides({ [MODEL]: { ...PRICE, output: 10 } });
    const t = task('A', 20, 'a1', 1);
    Object.assign(t.cost.agents[0], { fix_usd: 8 });
    t.cost.phases = { build: 12, review: 0, fix: 8, fix_rounds: 1 };
    const { cost } = CE.repricedQueue({ tasks: [t] }, TK.usageEvents([done('a1', 'A', 1)])).tasks[0];
    expect(cost).toMatchObject({ usd: 10, priced: 'today', phases: { build: 6, review: 0, fix: 4, fix_rounds: 1 } });
  });

  it('no saved tokens in the log: the saved cost stands and is marked as priced on its day', () => {
    TK.setPriceOverrides({ [MODEL]: { ...PRICE, output: 10 } });
    const tasks = [task('A', 20, 'a1', 1)];
    const s = sectionsOf(tasks, []);
    expect(s.top.costAllIn).toMatchObject({ direct_median: 20, direct_day_priced: 1 });
    const direct = s.efficiency.items.find((x: { key: string }) => x.key === 'costDirect');
    expect(direct.detail).toBe('1 task(s) measured, 1 at the price of its day');
    const totals = CE.taskTotals({ queue: { tasks }, events: [] });
    expect(totals[0]).toMatchObject({ usd: 20, priced: 'day' });
    expect(CE.taskTotalLines(totals)[1]).toContain('(at the price of its day)');
  });

  it('a model with no price is never repriced on a guess: the saved cost stands, marked', () => {
    const [row] = CE.taskTotals({ queue: { tasks: [task('A', 7, 'a1', 1)] }, events: TK.usageEvents([done('a1', 'A', 1, 'some-new-model')]) });
    expect(row).toMatchObject({ usd: 7, priced: 'day' });
  });
});

describe('a cost that is not measured never shows as 0', () => {
  const bare = (cost: unknown) => ({ ...task('A', 1, 'a1', 1), cost });
  it.each([
    ['no cost', undefined],
    ['a null USD', { usd: null, agents: [] }],
    ['a measurement that found no agent', { usd: 0, tokens: { sum: 0 }, agents: [] }],
  ])('%s gives null or no row', (_name, cost) => {
    const queue = { tasks: [bare(cost)] };
    expect(CE.taskTotals({ queue })).toEqual([]);
    const p = CE.perMergedChange({ queue, from: NOW - 86_400_000, to: NOW });
    expect(p).toMatchObject({ merged: 1, usd_per_merged: null });
    expect(CE.perMergedLines(p, 'x').join('\n')).not.toContain('$0.00');
    const s = sectionsOf(queue.tasks, []);
    expect(s.top.costAllIn).toMatchObject({ usd: null, direct_median: null, orchestrator_usd: null });
    expect(s.top.costTrend.this).toBeNull();
    expect(s.efficiency.items.find((x: { key: string }) => x.key === 'costAllIn').value).toBeNull();
    expect(s.cost.fixBuckets.tasks).toBe(0);
  });

  it('only cloud tasks merged, with other cost in the window: the cost per merged change is not measured, not $0.00', () => {
    const queue = { tasks: [{ ...bare(undefined), cloud: { started: ago(9) } }] };
    const p = CE.perMergedChange({ queue, events: TK.usageEvents([done('x1', 'other', 1)]), from: NOW - 86_400_000, to: NOW });
    expect(p.usd_per_merged).toBeNull();
    expect(CE.perMergedLines(p, 'x')[0]).toMatch(/: not measured = \$20\.00 all/);
  });

  it('a model with no price and no saved cost is not measured per task', () => {
    const queue = { tasks: [bare(undefined)] };
    TK.setPriceOverrides({ 'some-new-model': { input: 0, output: 0, cache_read: 0 } });
    expect(CE.taskTotals({ queue, events: TK.usageEvents([done('a1', 'A', 1, 'some-new-model')]) })).toEqual([]);
  });
});

describe('small rules of the cost cards', () => {
  it('a merged cloud task does not divide the cost, as in the other cost figure', () => {
    TK.setPriceOverrides({ [MODEL]: PRICE });
    const cloud = { ...task('B', 1, 'b1', 1), cost: undefined, cloud: { started: ago(9) } };
    expect(sectionsOf([task('A', 20, 'a1', 1), cloud], [done('a1', 'A', 1)]).top.costAllIn).toMatchObject({ merged: 2, usd: 20 });
  });

  it('a continuation is no fix round on the expensive list', () => {
    const t = task('A', 20, 'a1', 1, { resumed: [{ round: 1, reason: 'continue' }] });
    delete (t.cost.phases as { fix_rounds?: number }).fix_rounds;
    expect(sectionsOf([t], [done('a1', 'A', 1)]).cost.expensive[0].fix_rounds).toBe(0);
  });
});

describe('main sessions that worked in another repo', () => {
  const session = (id: string, usd: number) => ({
    event: 'session', time: ago(3), usage_at: ago(3), session_id: id, orchestrator: true, usd, own_usd: usd, cost_by_kind: { output: usd },
  });
  /** A main transcript with 12 file reads under `root`. */
  const transcript = (root: string) =>
    Array.from({ length: 12 }, (_, i) =>
      JSON.stringify({
        type: 'assistant', timestamp: ago(4), uuid: `u${i}`,
        message: {
          id: `m${i}`, role: 'assistant', model: MODEL, usage: { input_tokens: 1, output_tokens: 1 },
          content: [{ type: 'tool_use', id: `t${i}`, name: 'Read', input: { file_path: `${root}/file.js` } }],
        },
      }),
    ).join('\n') + '\n';

  // The board and the real `ravenseat cost` side by side: costEstimate.test.ts (it starts a process).
  it('a session in another repo is left out; one whose transcript is gone or unreadable is kept and counted as unknown repo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cost-same-'));
    try {
      const texts: Record<string, string | null> = { 's-own': transcript('/my/repo'), 's-away': transcript('/somewhere/else/repo'), 's-broken': null };
      const list = Object.keys(texts).map((s) => ({ file: join(dir, `${s}.jsonl`), session: s, main: true }));
      for (const f of list) writeFileSync(f.file, texts[f.session] ?? 'x');
      const readLines = (file: string) => {
        const text = texts[list.find((f) => f.file === file)!.session];
        if (text == null) throw new Error('EACCES');
        return text.split('\n');
      };
      const rows = [session('s-own', 10), session('s-away', 5), session('s-gone', 2), session('s-broken', 1)];
      const x = SX.sessionRowsHere({ rows, reader: { listTranscripts: () => list, readLines }, folder: dir, roots: () => ['/my/repo'] });
      expect(x.rows.map((r: { session_id: string }) => r.session_id)).toEqual(['s-own', 's-gone', 's-broken']);
      expect(x).toMatchObject({ other: [{ session: 's-away' }], unknown: ['s-broken', 's-gone'] });
      const s = SX.sections({ queue: { tasks: [] }, rows, sessionRows: x.rows, statistics: {}, now: NOW });
      expect(s.cost.orchestrator.usd).toBe(13);
      expect(s.top.costAllIn.orchestrator_usd).toBe(13);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('a verdict is kept while the transcript has not grown, and read again when it has', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cost-same-'));
    try {
      const file = join(dir, 's.jsonl');
      writeFileSync(file, transcript('/somewhere/else/repo'));
      let reads = 0;
      const reader = { listTranscripts: () => [{ file, session: 's', main: true }], readLines: () => (reads++, transcript('/somewhere/else/repo').split('\n')) };
      const cache = new Map();
      const ask = () => SX.sessionRowsHere({ rows: [session('s', 5)], reader, folder: dir, roots: () => ['/my/repo'], cache });
      expect(ask().rows).toEqual([]);
      expect(ask().rows).toEqual([]);
      expect(reads).toBe(1);
      writeFileSync(file, transcript('/somewhere/else/repo').repeat(2));
      ask();
      expect(reads).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
