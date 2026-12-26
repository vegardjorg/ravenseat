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
//   - "Cut scope" and "Stop" park the held tasks, leave the size as it was and do not ask about the same overrun again; an
//     answer that names no choice raises nothing; a plan that grows by one more margin asks again,
//   - a continuation after a context limit is no fix round.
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
    (tasks[0] as any).resumed = [{ reason: 'fix' }, { reason: 'fix' }];
    const c = T.check(entry('PX'), { tasks });
    expect(c.used).toBe(11);
    expect(c.question.text).toBe('Plan PX has used 11 of 7 tracks. Continue (raise size), cut scope, or stop?');
  });

  it('a context continuation is no fix round: one fix round and two context rounds count one', () => {
    const tasks = planTasks('PX', 10, 3);
    (tasks[0] as any).resumed = [{ reason: 'context' }, { reason: 'fix' }, { reason: 'context' }];
    expect(T.check(entry('PX'), { tasks }).used).toBe(11);
    // The measured number may count a warm continuation; the recorded rounds win.
    (tasks[0] as any).resumed = [{ reason: 'context' }, { reason: 'context' }];
    (tasks[0] as any).cost = { phases: { fix_rounds: 1 } };
    expect(T.check(entry('PX'), { tasks })).toBe(null);
  });

  it('a prepared fix round that never ran asks no question', () => {
    const tasks = planTasks('PX', 10, 3);
    Object.assign(tasks[0], { resumed: [{ reason: 'fix', round: 2 }], attempts: [{ round: 2, state: 'prepared' }] });
    expect(T.check(entry('PX'), { tasks })).toBe(null);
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

  const grow = (queue: any, from: number, to: number) => {
    for (let i = from; i <= to; i++) queue.tasks.push(task(`PX-${i}`, 'waiting', { plan: 'PX' }));
  };

  it.each(['Cut scope', 'Stop'])('%s leaves the size as it was and does not ask again about the same overrun', (choice) => {
    const queue = fired();
    answer(queue, choice);
    expect(T.baseline(entry('PX'), queue)).toBe(7);
    expect(T.check(entry('PX'), queue)).toBe(null);
    expect(T.apply(queue, entry('PX'), { now: NOW })).toMatchObject({ id: null, fired: false, held: [] });
    // Still within the margin (3.5 tracks) of the overrun that was asked about.
    grow(queue, 12, 14);
    expect(T.check(entry('PX'), queue)).toBe(null);
  });

  it.each(['Cut scope', 'Stop'])('after %s a real new overrun asks against the old size, and Continue then raises', (choice) => {
    const queue = fired();
    answer(queue, choice);
    grow(queue, 12, 15);
    expect(T.apply(queue, entry('PX'), { now: NOW })).toMatchObject({ id: 'TOL-PX.2', fired: true });
    expect(queue.question['TOL-PX.2'].text).toContain('has used 15 of 7 tracks');
    expect(L.resolve(queue, ['TOL-PX.2'], { choice: '1', now: NOW }).error).toEqual([]);
    expect(T.baseline(entry('PX'), queue)).toBe(15);
    expect(T.check(entry('PX'), queue)).toBe(null);
  });

  it('an answer with an unknown choice, or none, raises nothing and is not asked again', () => {
    for (const text of ['let me think about it', null]) {
      const queue = fired();
      expect(L.resolve(queue, ['TOL-PX'], { answer: text, now: NOW }).error).toEqual([]);
      expect(T.baseline(entry('PX'), queue)).toBe(7);
      expect(T.check(entry('PX'), queue)).toBe(null);
    }
  });

  it('a question whose text and choices were edited: Cut scope raises nothing and stays quiet, Continue goes one step up', () => {
    const edited = (choice: string) => {
      const queue = fired();
      Object.assign(queue.question['TOL-PX'], { text: 'Go on with PX?', choices: ['Continue', 'Cut scope', 'Stop'] });
      answer(queue, choice);
      return queue;
    };
    const cut = edited('Cut scope');
    expect(T.baseline(entry('PX'), cut)).toBe(7);
    expect(T.check(entry('PX'), cut)).toBe(null);
    expect(T.baseline(entry('PX'), edited('Continue'))).toBe(15);
  });

  it('Continue and then Cut scope: the raised size stays, and the margin is counted from it', () => {
    const queue = fired();
    answer(queue, '1');
    grow(queue, 12, 23);
    expect(T.apply(queue, entry('PX'), { now: NOW })).toMatchObject({ id: 'TOL-PX.2', fired: true });
    expect(L.resolve(queue, ['TOL-PX.2'], { choice: 'Cut scope', now: NOW }).error).toEqual([]);
    expect(T.baseline(entry('PX'), queue)).toBe(15);
    grow(queue, 24, 30);
    expect(T.check(entry('PX'), queue)).toBe(null);
    grow(queue, 31, 31);
    expect(T.check(entry('PX'), queue)).toMatchObject({ id: 'TOL-PX.3', used: 31, tracks: 15 });
  });

  // REVIEW-2612-REST-1: the first answer's margin is counted from the size of its own time (7), not the raised one (15).
  it('Cut scope and then Continue: the raised size is the limit, not the earlier overrun plus a margin of the raised size', () => {
    const queue: any = { tasks: planTasks('PX', 16, 3) };
    T.apply(queue, entry('PX'), { now: NOW });
    answer(queue, 'Cut scope');
    grow(queue, 17, 20);
    expect(T.apply(queue, entry('PX'), { now: NOW })).toMatchObject({ id: 'TOL-PX.2', fired: true });
    expect(L.resolve(queue, ['TOL-PX.2'], { choice: '1', now: NOW }).error).toEqual([]);
    grow(queue, 21, 22);
    expect(T.check(entry('PX'), queue)).toBe(null);
    grow(queue, 23, 23);
    expect(T.check(entry('PX'), queue)).toMatchObject({ id: 'TOL-PX.3', used: 23, tracks: 15 });
  });

  /**
   * Plan PX (L) with `n` tasks that cost `first` (30.5 of 30: over its cost), asked about and answered with Cut scope;
   * o(cost) = the options of a check.
   */
  const costCut = (n: number, first = 30.5) => {
    const tasks = [...planTasks('D1', 1, 1), ...planTasks('D2', 1, 1), ...planTasks('D3', 1, 1), ...planTasks('PX', n, 1)];
    const entries = [entry('D1'), entry('D2'), entry('D3'), entry('PX')];
    const o = (cost: number) => ({ entries, now: NOW, usd: new Map([['D1-1', 20], ['D2-1', 20], ['D3-1', 20], ['PX-1', cost]]) });
    const queue: any = { tasks };
    expect(T.apply(queue, entry('PX'), o(first)).fired).toBe(true);
    answer(queue, 'Cut scope');
    return { queue, o };
  };

  // askedLimits reads the question's own context: a reworded template would move both limits, and these two go red.
  it('a question about the tracks alone does not move the cost limit', () => {
    const { queue, o } = costCut(11, 10);
    expect(T.check(entry('PX'), queue, o(29))).toBe(null);
    expect(T.check(entry('PX'), queue, o(30))).toMatchObject({ id: 'TOL-PX.2', cost: 30, costLimit: 30 });
  });

  it('a question about both the tracks and the cost moves both limits by one margin', () => {
    const { queue, o } = costCut(11);
    grow(queue, 12, 14);
    expect(T.check(entry('PX'), queue, o(40))).toBe(null);
    expect(T.check(entry('PX'), queue, o(40.5)).why).toMatch(/^the cost /);
    grow(queue, 15, 15);
    expect(T.check(entry('PX'), queue, o(40)).why).toMatch(/^15 tracks \(tasks plus fix rounds\) reach (?!.*the cost)/);
  });

  it('a question about the cost alone does not move the track limit', () => {
    const { queue, o } = costCut(9);
    expect(T.check(entry('PX'), queue, o(31))).toBe(null);
    grow(queue, 10, 11);
    expect(T.check(entry('PX'), queue, o(31))).toMatchObject({ id: 'TOL-PX.2', used: 11, tracks: 7 });
  });

  it.each([
    [70, 91], // past the raised limit (64.29) already: one margin of the raised size (21.43) more
    [62, 64.29], // under it: the raised limit
  ])('Cut scope and then Continue at a cost of %s: not asked again at once, but at %s', (cost, next) => {
    const { queue, o } = costCut(4, 50);
    expect(T.apply(queue, entry('PX'), o(cost))).toMatchObject({ id: 'TOL-PX.2', fired: true });
    expect(L.resolve(queue, ['TOL-PX.2'], { choice: '1', now: NOW }).error).toEqual([]);
    expect(T.check(entry('PX'), queue, o(cost))).toBe(null);
    expect(T.check(entry('PX'), queue, o(next - 0.5))).toBe(null);
    expect(T.check(entry('PX'), queue, o(next + 0.5))).toMatchObject({ id: 'TOL-PX.3' });
  });

  it('a cost question whose context was edited away is not asked again for the same cost', () => {
    const { queue, o } = costCut(4);
    queue.question['TOL-PX'].context = 'Rewritten by hand.';
    expect(T.check(entry('PX'), queue, o(30.5))).toBe(null);
    // Quiet up to the cost tolerance of the size Continue offered (XL: 1.5 x 20 x 15/7 = 64.29).
    expect(T.check(entry('PX'), queue, o(65))).toMatchObject({ id: 'TOL-PX.2' });
  });

  it('a cost overrun answered with Cut scope is not asked again while running tasks finish, but one more margin asks', () => {
    const { queue, o } = costCut(4);
    expect(T.check(entry('PX'), queue, o(40))).toBe(null);
    expect(T.check(entry('PX'), queue, o(40.5))).toMatchObject({ id: 'TOL-PX.2', tracks: 7, costLimit: 30 });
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

// FAULT-PLAN-2: finished tasks and answered questions leave queue.json (lib/queueArchive.js); `history` has them back.
describe('applyForTasks with the archive (history)', () => {
  const waiting = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => task(`PX-${from + i}`, 'waiting', { plan: 'PX' }));
  const run = (live: any, history: any, own: object = {}) =>
    T.applyForTasks(live, live.tasks.map((o: any) => o.id), { entries: [entry('PX')], now: NOW, history, ...own });

  /** Plan PX: 11 done tasks and its answered TOL-PX, all archived. `live` is queue.json, history(live) the joined view. */
  const answeredAndArchived = (choice: string) => {
    const old: any = { tasks: planTasks('PX', 11, 10) };
    T.apply(old, entry('PX'), { now: NOW });
    expect(L.resolve(old, ['TOL-PX'], { choice, now: NOW }).error).toEqual([]);
    const archived = planTasks('PX', 11, 11).map((o) => ({ ...o, archived: true }));
    const live: any = { tasks: [], resolved: ['TOL-PX'], archived_questions: ['TOL-PX'] };
    const history = () => ({
      ...live,
      tasks: [...live.tasks, ...archived],
      question: { ...old.question, ...live.question },
      resolutions: { ...old.resolutions, ...live.resolutions },
    });
    return { live, history };
  };

  it('an L plan with nine archived tasks asks when three more are added, and only the live queue is written', () => {
    const live: any = { tasks: waiting(10, 12) };
    const history = { ...live, tasks: [...live.tasks, ...planTasks('PX', 9, 9).map((o) => Object.freeze({ ...o, archived: true }))] };
    const r = run(live, history);
    expect(r.results).toMatchObject([{ id: 'TOL-PX', fired: true, held: ['PX-10', 'PX-11', 'PX-12'] }]);
    expect(live.question['TOL-PX'].text).toContain('has used 12 of 7 tracks');
    expect(live.tasks.map((o: any) => [o.id, o.waiting_on])).toEqual([['PX-10', ['TOL-PX']], ['PX-11', ['TOL-PX']], ['PX-12', ['TOL-PX']]]);
  });

  it.each([
    ['1', 22, 23, 15],
    ['Cut scope', 14, 15, 7],
    ['Stop', 14, 15, 7],
  ])('an archived answer (%s) still counts: quiet at %i tracks, a new id that holds the tasks at %i', (choice, quiet, over, tracks) => {
    const { live, history } = answeredAndArchived(choice);
    live.tasks = waiting(12, quiet);
    expect(run(live, history())).toEqual({ results: [], lines: [] });
    live.tasks.push(...waiting(over, over));
    const r = run(live, history());
    expect(r.results).toMatchObject([{ id: 'TOL-PX.2', fired: true, held: live.tasks.map((o: any) => o.id) }]);
    expect(live.question['TOL-PX.2'].text).toContain(`has used ${over} of ${tracks} tracks`);
    expect(live.resolved).not.toContain('TOL-PX.2');
  });

  it('one overrun gives one question: the next add only waits on it', () => {
    const { live, history } = answeredAndArchived('Cut scope');
    live.tasks = waiting(12, 40);
    expect(run(live, history()).results).toMatchObject([{ id: 'TOL-PX.2', fired: true }]);
    live.tasks.push(...waiting(41, 41));
    expect(run(live, history()).results).toMatchObject([{ id: 'TOL-PX.2', fired: false, held: ['PX-41'] }]);
    expect(Object.keys(live.question)).toEqual(['TOL-PX.2']);
  });

  it('without the archive the live queue is used, and an answer that cannot be read is not asked about again', () => {
    const first: any = { tasks: waiting(1, 11) };
    expect(run(first, undefined).results).toMatchObject([{ id: 'TOL-PX', fired: true }]);
    const { live } = answeredAndArchived('1');
    live.tasks = waiting(12, 30);
    const r = run(live, live);
    expect(r.results).toEqual([]);
    expect(r.lines).toEqual([expect.stringMatching(/^WARNING: plan PX .*TOL-PX cannot be read.*queue-archive\.json or a month file in queue-archive\/.*no new question/)]);
    expect(live.question).toBe(undefined);
    expect(live.tasks.some((o: any) => o.waiting_on?.length)).toBe(false);
  });

  it('a number used by a question that is gone is never used again', () => {
    const { live, history } = answeredAndArchived('Cut scope');
    live.tasks = waiting(12, 40);
    const h: any = history();
    h.question['TOL-PX.4'] = h.question['TOL-PX'];
    h.resolved = live.resolved = ['TOL-PX', 'TOL-PX.4'];
    expect(run(live, h).results).toMatchObject([{ id: 'TOL-PX.5', fired: true }]);
  });

  it('archived plans are peers for the cost test, and archived tasks count in the cost', () => {
    const live: any = { tasks: waiting(2, 3) };
    const old = ['D1', 'D2', 'D3', 'PX'].flatMap((p) => planTasks(p, 1, 1));
    const seen: any[] = [];
    const usd = new Map([['D1-1', 20], ['D2-1', 20], ['D3-1', 20], ['PX-1', 30]]);
    const history = { ...live, tasks: [...live.tasks, ...old] };
    const entries = ['D1', 'D2', 'D3', 'PX'].map((p) => entry(p));
    seen.push(T.apply(live, entry('PX'), { usd, entries, now: NOW }).fired, T.apply(live, entry('PX'), { usd, entries, history, now: NOW }));
    expect(seen).toMatchObject([false, { id: 'TOL-PX', fired: true, held: ['PX-2', 'PX-3'] }]);
  });

  it('a plan without a size gives no question, archive or not', () => {
    const live: any = { tasks: waiting(10, 40) };
    const history = { ...live, tasks: [...live.tasks, ...planTasks('PX', 9, 9)] };
    expect(run(live, history, { entries: [entry('PX', null)] })).toEqual({ results: [], lines: [] });
  });
});
