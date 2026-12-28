// =============================================================
// costNotMeasured.test.ts: a task run in a client that reports no token use (CLW-4, build plan B7.3) shows its cost as
// "not measured", never $0, and stays out of the medians and the per-class sums (lib/costMeasures.js usageNotMeasured,
// measuredQueue, notMeasuredLine; logic/results.js costStatistics; logic/monitor.js infoView and infoField).
// Pure logic: no process is started.
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const C = require('../../../../plugin/scripts/orchestrator/lib/costMeasures');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic');

const T0 = Date.parse('2026-12-10T12:00:00Z');
const daysAgo = (d: number) => new Date(T0 - d * 86_400_000).toISOString();

/** A finished task; `cost` is the stored measurement (an older run stored $0 for a hand-run client task). */
const task = (o: Record<string, unknown>) => ({
  class: 'K',
  status: 'done',
  started: daysAgo(3),
  done: daysAgo(2),
  ...o,
});

describe('usageNotMeasured: asked of the adapter capabilities, never the client name', () => {
  it('the default client reports token use; Codex and Antigravity do not', () => {
    expect(C.usageNotMeasured(task({ id: 'A' }))).toBeNull();
    expect(C.usageNotMeasured(task({ id: 'B', client: 'codex' }))).toBe('codex');
    expect(C.usageNotMeasured(task({ id: 'C', runner: 'Antigravity' }))).toBe('antigravity');
  });

  it('follows the capability it is given, and an unknown client is not measured', () => {
    const all = () => true;
    expect(C.usageNotMeasured(task({ id: 'B', client: 'codex' }), all)).toBeNull();
    const none = () => false;
    expect(C.usageNotMeasured(task({ id: 'A' }), none)).toBe('claude');
    expect(C.usageNotMeasured(task({ id: 'X', client: 'nosuchclient' }))).toBe('nosuchclient');
    expect(C.usageNotMeasured(null)).toBeNull();
  });

  it('the attempt says who built it, also when the task names another client since (CLIENT-RESTS-1)', () => {
    const built = (client: string, own: object = {}) => task({ id: 'D', attempts: [{ id: 'a1', client }], cost: { usd: 0, agents: [] }, ...own });
    expect(C.usageNotMeasured(built('codex'))).toBe('codex');
    expect(C.usageNotMeasured(built('codex', { client: 'claude' }))).toBe('codex');
    expect(C.usageNotMeasured(built('claude', { client: 'codex' }))).toBeNull();
    // Not started again, or picked by a person: what the task names.
    expect(C.usageNotMeasured(built('codex', { client: 'claude', status: 'waiting', started: null, done: null }))).toBeNull();
    expect(C.usageNotMeasured(built('codex', { client: 'claude', picked_by: 'me' }))).toBeNull();
    expect(L.infoField(built('codex', { client: 'claude' }), 'cost.usd')).toBe('not measured');
  });

  it('the text says not measured and names the client', () => {
    expect(C.notMeasuredText('codex')).toBe('not measured (client codex reports no token use)');
    expect(C.notMeasuredText('codex')).not.toContain('$');
  });
});

describe('measuredQueue: the queue for the cost figures', () => {
  const queue = {
    meta: 1,
    tasks: [
      task({ id: 'A', cost: { usd: 4, agents: [] } }),
      task({ id: 'B', client: 'codex', cost: { usd: 0, agents: [] } }),
      task({ id: 'C', client: 'antigravity', status: 'running', done: undefined }),
    ],
  };

  it('drops the unmeasured tasks by default and lists them with their client', () => {
    const r = C.measuredQueue(queue);
    expect(r.queue.tasks.map((o: { id: string }) => o.id)).toEqual(['A']);
    expect(r.queue.meta).toBe(1);
    expect(r.notMeasured.map((x: { id: string; client: string }) => `${x.id}:${x.client}`)).toEqual(['B:codex', 'C:antigravity']);
  });

  it('drop: false keeps the tasks but not their stored cost, and never changes the queue', () => {
    const r = C.measuredQueue(queue, { drop: false });
    expect(r.queue.tasks.map((o: { id: string }) => o.id)).toEqual(['A', 'B', 'C']);
    expect(r.queue.tasks[1].cost).toBeUndefined();
    expect(r.queue.tasks[1].done).toBe(daysAgo(2));
    expect(queue.tasks[1].cost).toEqual({ usd: 0, agents: [] });
  });

  it('notMeasuredLine counts the finished ones per client in the window, and is null without any', () => {
    const { notMeasured } = C.measuredQueue(queue);
    const line = C.notMeasuredLine(notMeasured);
    expect(line).toContain('Not measured: 1 task(s)');
    expect(line).toContain('(codex 1)');
    expect(line).toContain('never $0');
    expect(C.notMeasuredLine(notMeasured, { since: daysAgo(1) })).toBeNull();
    expect(C.notMeasuredLine([])).toBeNull();
  });
});

describe('costStatistics: an unmeasured task never pulls a median down', () => {
  it('a stored $0 of a Codex task is left out of rows, the class median and the total, and listed apart', () => {
    const queue = {
      tasks: [
        task({ id: 'A', cost: { usd: 4, agents: [] } }),
        task({ id: 'B', cost: { usd: 6, agents: [] } }),
        task({ id: 'CX', client: 'codex', cost: { usd: 0, agents: [] } }),
        task({ id: 'AG', client: 'antigravity' }),
      ],
    };
    const s = L.costStatistics(queue);
    expect(s.rows.map((x: { id: string }) => x.id).sort()).toEqual(['A', 'B']);
    const k = s.perClass.find((x: { class: string }) => x.class === 'K');
    expect(k.n).toBe(2);
    expect(k.median_usd).toBe(5);
    expect(s.total).toEqual({ n: 2, usd: 10 });
    expect(s.notMeasured.map((x: { id: string; client: string }) => `${x.id}:${x.client}`).sort()).toEqual([
      'AG:antigravity',
      'CX:codex',
    ]);
  });

  it('--since applies to the unmeasured list too', () => {
    const queue = { tasks: [task({ id: 'CX', client: 'codex', started: daysAgo(9), done: daysAgo(8) })] };
    expect(L.costStatistics(queue, { since: daysAgo(5) }).notMeasured).toEqual([]);
  });
});

describe('info: the cost line and field of an unmeasured task', () => {
  const codex = task({ id: 'CX', title: 'Codex run', client: 'codex', cost: { usd: 0, agents: [], turns: 0 } });

  it('infoView says not measured, with no $ figure for its cost or its estimate', () => {
    const v = L.infoView(codex, { costEstimate: { usd: 2.4, source: 'measured', basis: 'class', n: 7 } }).join('\n');
    expect(v).toContain('cost: not measured (client codex reports no token use)');
    expect(v).toMatch(/estimate: .* · cost not measured/);
    expect(v).not.toContain('$');
  });

  it('a finished unmeasured task without a stored cost still says not measured', () => {
    const { cost: _c, ...bare } = codex;
    expect(L.infoView(bare).join('\n')).toContain('cost: not measured');
  });

  it('infoField gives not measured for cost and its parts; a default task is unchanged', () => {
    expect(L.infoField(codex, 'cost.usd')).toBe('not measured');
    expect(L.infoField(codex, 'cost')).toBe('not measured');
    expect(L.infoField(codex, 'client')).toBe('codex');
    const claude = task({ id: 'A', cost: { usd: 3.2, agents: [], turns: 4 } });
    expect(L.infoField(claude, 'cost.usd')).toBe(3.2);
    expect(L.infoView(claude).join('\n')).toContain('cost: $3.2');
  });
});
