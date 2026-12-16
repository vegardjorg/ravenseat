// =============================================================
// planTolerance.test.ts: TOL-1, the plan tolerance (lib/planTolerance.js, the question in lib/checkpoint.js).
//
// What the tests prove:
//   - plans.tolerance: default 1.5, 0 = off, a bad value falls back to 1.5,
//   - a plan in flight at 1.4x its size (tracks or cost) does not fire; at 1.5x it fires once, as TOL-<plan>, with
//     the full owner card (setQuestion strict) and "Plan X has used 11 of 7 tracks",
//   - a second check does not duplicate it, and a task added while it is open waits on it; running tasks are not held,
//   - tolerance 0 never fires; a done plan, an unsized plan, and the cost test with fewer than 3 done peers do not fire,
//   - "Continue" (through checkpoint.ownerChoice, as resolve calls it) lets the held tasks start and raises the size,
//     so the same overrun never fires again; a later overrun past the raised size asks TOL-<plan>.2,
//   - "Cut scope" and "Stop" park the held tasks.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const T = require('../../../../plugin/scripts/orchestrator/lib/planTolerance.js') as any;
const CP = require('../../../../plugin/scripts/orchestrator/lib/checkpoint.js') as any;
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as any;
const K = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = '2026-12-07T10:00:00.000Z';

const task = (id: string, status: string, own: object = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'ui',
  class: 'K',
  value: 5,
  content_min: 60,
  status,
  mission: 'Do it.',
  added_at: NOW,
  ...own,
});

/** n tasks of a plan: `done` of them done, one running, the rest waiting. */
const planTasks = (plan: string, n: number, done: number) =>
  Array.from({ length: n }, (_, i) =>
    task(`${plan}-${i + 1}`, i < done ? 'done' : i === done ? 'running' : 'waiting', {
      plan,
      ...(i <= done ? { started: NOW } : {}),
      ...(i < done ? { done: NOW } : {}),
    }),
  );

const entry = (id: string, size: string | null = 'L') => ({ id, title: `Plan ${id}`, size });

describe('plans.tolerance', () => {
  // SETTINGS-CUT-B2: the factor is fixed; a leftover plans.tolerance is ignored and named as retired.
  it('is fixed at 1.5; a leftover setting is retired', () => {
    expect(T.toleranceSetup().factor).toBe(1.5);
    expect(K.retiredSettings({ plans: { tolerance: 0 } }).map((r: { key: string }) => r.key)).toEqual(['plans.tolerance']);
  });
});

describe('the track test', () => {
  it('an L plan (7 tracks) at 10 (about 1.4x) does not fire', () => {
    const queue: any = { tasks: planTasks('PX', 10, 3) };
    expect(T.check(entry('PX'), queue)).toBe(null);
    expect(T.apply(queue, entry('PX'), { now: NOW }).fired).toBe(false);
    expect(queue.question ?? {}).toEqual({});
  });

  it('fix rounds count: 9 tasks and 2 fix rounds is 11 of 7, and fires', () => {
    const tasks = planTasks('PX', 9, 3);
    (tasks[0] as any).resumed = [NOW, NOW];
    const c = T.check(entry('PX'), { tasks });
    expect(c.used).toBe(11);
    expect(c.question.text).toBe('Plan PX has used 11 of 7 tracks. Continue (raise size), cut scope, or stop?');
  });

  it('an M plan at exactly 1.5x (3 of 2) fires once, holds the unstarted tasks, never the running one', () => {
    const queue: any = { tasks: planTasks('PM', 3, 1) };
    const r = T.apply(queue, entry('PM', 'M'), { now: NOW });
    expect(r).toMatchObject({ id: 'TOL-PM', fired: true, held: ['PM-3'], error: [] });
    expect(queue.question['TOL-PM'].choices).toEqual(['Continue (raise to L)', 'Cut scope', 'Stop']);
    expect(queue.tasks.find((o: any) => o.id === 'PM-2').waiting_on).toBe(undefined);
    expect(queue.tasks.find((o: any) => o.id === 'PM-3').waiting_on).toEqual(['TOL-PM']);
  });

  it('the question carries the full owner card (strict setQuestion takes it), recommendation among the choices', () => {
    const queue: any = { tasks: planTasks('PX', 11, 2) };
    const c = T.check(entry('PX'), queue);
    expect(c.question.recommendation).toBe('Cut scope');
    expect(c.question.choices).toContain(c.question.recommendation);
    const s = L.setQuestion({ tasks: [] }, { [c.id]: c.question }, NOW, { strict: true });
    expect(s.error).toEqual([]);
  });

  it('close to done recommends Continue', () => {
    const queue: any = { tasks: planTasks('PX', 11, 9) };
    expect(T.check(entry('PX'), queue).question.recommendation).toBe('Continue (raise to XL)');
  });

  it('a second check does not duplicate it; a task added while it is open waits on it', () => {
    const queue: any = { tasks: planTasks('PX', 11, 3) };
    expect(T.apply(queue, entry('PX'), { now: NOW }).fired).toBe(true);
    const again = T.apply(queue, entry('PX'), { now: NOW });
    expect(again).toMatchObject({ id: 'TOL-PX', fired: false, held: [] });
    expect(Object.keys(queue.question)).toEqual(['TOL-PX']);
    queue.tasks.push(task('PX-12', 'waiting', { plan: 'PX' }));
    expect(T.apply(queue, entry('PX'), { now: NOW }).held).toEqual(['PX-12']);
    expect(queue.tasks.filter((o: any) => (o.waiting_on ?? []).filter((x: string) => x === 'TOL-PX').length > 1)).toEqual([]);
  });

  it('check with factor 0 never fires; a leftover plans.tolerance 0 in the config no longer turns it off', () => {
    const queue: any = { tasks: planTasks('PX', 40, 3) };
    expect(T.check(entry('PX'), queue, { factor: 0 })).toBe(null);
    const r = T.applyForTasks(queue, ['PX-1'], { cfg: { plans: { tolerance: 0 } }, entries: [entry('PX')], now: NOW });
    expect(r.results.length).toBeGreaterThan(0);
  });

  it('a plan with no open task, or with no size, does not fire', () => {
    expect(T.check(entry('PX'), { tasks: planTasks('PX', 20, 20) })).toBe(null);
    expect(T.check(entry('PX', null), { tasks: planTasks('PX', 20, 3) })).toBe(null);
  });
});

describe('the cost test', () => {
  /** Three done L plans costing 10, 20 and 30 USD (median 20), and plan PX with 4 tasks costing `cost` in all. */
  const fixture = (cost: number) => {
    const tasks = [...planTasks('D1', 2, 2), ...planTasks('D2', 2, 2), ...planTasks('D3', 2, 2), ...planTasks('PX', 4, 1)];
    const usd = new Map<string, number>([
      ['D1-1', 5], ['D1-2', 5], ['D2-1', 10], ['D2-2', 10], ['D3-1', 15], ['D3-2', 15], ['PX-1', cost],
    ]);
    return { queue: { tasks } as any, usd, entries: [entry('D1'), entry('D2'), entry('D3'), entry('PX')] };
  };

  it('at 1.4x the median (28 of 20) it does not fire, at 1.5x (30) it does', () => {
    const a = fixture(28);
    expect(T.check(entry('PX'), a.queue, { usd: a.usd, entries: a.entries })).toBe(null);
    const b = fixture(30);
    const c = T.check(entry('PX'), b.queue, { usd: b.usd, entries: b.entries });
    expect(c).toMatchObject({ id: 'TOL-PX', cost: 30, costLimit: 30 });
    expect(c.why).toMatch(/median of done L plans/);
  });

  it('with fewer than 3 done plans of the size, the cost test is skipped', () => {
    const b = fixture(300);
    expect(T.check(entry('PX'), b.queue, { usd: b.usd, entries: b.entries.filter((e) => e.id !== 'D3') })).toBe(null);
  });
});

describe('the answer, through the checkpoint path', () => {
  const fired = () => {
    const queue: any = { tasks: planTasks('PX', 11, 3) };
    T.apply(queue, entry('PX'), { now: NOW });
    return queue;
  };
  const answer = (queue: any, choice: string) => {
    const s = L.resolve(queue, ['TOL-PX'], { choice, now: NOW });
    expect(s.error).toEqual([]);
    return CP.ownerChoice(queue, 'TOL-PX', s.answer, { by: 'owner', now: NOW });
  };

  it('Continue lets the held tasks start and raises the size, so it does not fire again', () => {
    const queue = fired();
    const r = answer(queue, '1');
    expect(r.action).toBe('continue');
    expect(T.baseline(entry('PX'), queue)).toBe(15);
    expect(T.check(entry('PX'), queue)).toBe(null);
    expect(T.apply(queue, entry('PX'), { now: NOW })).toMatchObject({ id: null, fired: false, held: [] });
    expect(Object.keys(queue.question)).toEqual(['TOL-PX']);
  });

  it('a later overrun past the raised size asks TOL-<plan>.2', () => {
    const queue = fired();
    answer(queue, '1');
    for (let i = 12; i <= 23; i++) queue.tasks.push(task(`PX-${i}`, 'waiting', { plan: 'PX' }));
    const r = T.apply(queue, entry('PX'), { now: NOW });
    expect(r).toMatchObject({ id: 'TOL-PX.2', fired: true });
    expect(queue.question['TOL-PX.2'].text).toBe('Plan PX has used 23 of 15 tracks. Continue (raise size), cut scope, or stop?');
  });

  it('Cut scope parks the held tasks for a rewrite; Stop parks them', () => {
    const a = fired();
    const r = answer(a, 'Cut scope');
    expect(r.action).toBe('adjust');
    expect(r.ids.length).toBe(7);
    expect(a.tasks.find((o: any) => o.id === 'PX-5').parked).toBeTruthy();
    const b = fired();
    expect(answer(b, 'Stop').action).toBe('stop');
    expect(b.tasks.find((o: any) => o.id === 'PX-5').parked).toBeTruthy();
  });

  it('a checkpoint question still needs its after list (no change for CP-)', () => {
    expect(CP.ownerChoice({ tasks: [], question: { 'CP-X': { type: 'condition', text: 't' } } }, 'CP-X', 'Stop')).toBe(null);
  });
});

describe('applyForTasks (the CLI entry)', () => {
  it('finds the plan of the tasks, merged ids too, and says what it did; never throws', () => {
    const queue: any = { tasks: planTasks('OLD', 11, 3) };
    const r = T.applyForTasks(queue, ['OLD-11'], { cfg: {}, entries: [{ id: 'PX', size: 'L', merged_from: ['OLD'] }], now: NOW });
    expect(r.results[0]).toMatchObject({ plan: 'PX', id: 'TOL-PX', fired: true });
    expect(r.lines[0]).toMatch(/^Plan PX passed its tolerance/);
    expect(T.applyForTasks(null, ['x'], { entries: null }).lines).toEqual([]);
  });
});
