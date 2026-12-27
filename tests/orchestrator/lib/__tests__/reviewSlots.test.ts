// =============================================================
// reviewSlots.test.ts: JAM-3, delivered and in-review tasks hold no run slot and no load share; a review WIP limit
// (maxReview) instead; unblock tasks jump the slots.
//
// Night 06.12-07.12: GT-1 (the fix for the gate budget) could not start, because 4 of 5 run slots were held by work
// whose agent had already ended (two in review, two still `running` after their agents delivered). These tests pin the
// new rule in lib/logic/projects.js (counterAsAgent, deliverySeen, reviewHolder), guards.js (spaceUse, maxReviewFor,
// unblocks, parseLimit), select.js (selectNext, state) and explain.js.
// =============================================================
import { describe, expect, it } from 'vitest';

type Task = {
  id: string;
  title: string;
  domain: string;
  class: 'K' | 'D' | 'D+' | 'U';
  status: string;
  mission?: string;
  value?: number;
  labels?: string[];
  fixes?: string[];
  added_by?: string;
  started?: string;
  report_seen?: number;
  attempts?: Record<string, unknown>[];
};
type Queue = { tasks: Task[]; limits?: Record<string, unknown>; resolved?: string[] };
type Load = { freeMemoryPct?: number | null } | null;

/* eslint-disable @typescript-eslint/no-require-imports */
const SEL = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');
const GU = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js');
const PRJ = require('../../../../plugin/scripts/orchestrator/lib/logic/projects.js');
const BASE = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
const MON = require('../../../../plugin/scripts/orchestrator/lib/logic/monitor.js');
// The members this file reads, each from its own lib/logic module.
const L = {
  selectNext: SEL.selectNext,
  state: SEL.state,
  spaceUse: GU.spaceUse,
  loadSlotsFor: GU.loadSlotsFor,
  parseLimit: GU.parseLimit,
  counterAsAgent: PRJ.counterAsAgent,
} as {
  selectNext: (queue: Queue, now?: number, opt?: { uncommitted?: string[]; load?: Load }) => { id: string }[];
  spaceUse: (queue: Queue, opt?: { busy?: Set<string> | null }) => {
    agents: number;
    available: number;
    review: number;
    maxReview: number | null;
    reviewIds: string[];
    reviewFull: boolean;
    reviewLine: string | null;
  };
  loadSlotsFor: (queue: Queue, load: Load) => { slots: number; newSlots: number; max: number };
  state: (queue: Queue, usage?: number, opt?: { load?: Load }) => {
    canStart: number;
    reviewFull?: string;
    blocked: { id: string; blockers: string[] }[];
  };
  counterAsAgent: (o: Task) => boolean;
  parseLimit: (name: string, raw: string, current?: object) => { val?: unknown; error?: string };
};
const P = require('../../../../plugin/scripts/orchestrator/lib/logic/projects.js') as { deliverySeen: (o: Task) => boolean; reviewHolder: (o: Task) => boolean };
const EX = require('../../../../plugin/scripts/orchestrator/lib/logic/explain.js') as {
  explainTask: (queue: Queue, id: string, io: { L: unknown }) => { verdict: string; lines: string[] } | null;
  limitWaitLine: (queue: Queue, io: Record<string, unknown>) => string | null;
};

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-07T01:00:00Z');
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  ...extra,
});
const queueOf = (tasks: Task[], limits: Record<string, unknown> = {}): Queue => ({
  tasks,
  limits: { maxConcurrent: 2, maxDPlus: 2, maxPerDomain: 7, maxDb: 6, ...limits },
  resolved: [],
});
/** 3 in review + 1 running whose agent works now (an open attempt). */
const night = (limits: Record<string, unknown> = {}, waiting: Task[] = [task('NEW')]): Queue =>
  queueOf(
    [
      task('REV1', { status: 'review' }),
      task('REV2', { status: 'review' }),
      task('REV3', { status: 'review' }),
      task('RUN', {
        status: 'running',
        started: new Date(T0).toISOString(),
        attempts: [{ id: 'a1', state: 'running', reserved: new Date(T0).toISOString() }],
      }),
      ...waiting,
    ],
    { maxReview: null, ...limits },
  );
const darwin = process.platform === 'darwin'; // the memory ramp is off there by default

describe('run slots: only a running agent holds one', () => {
  it('3 in review in a live fix round + 1 running with maxConcurrent 2: review holds its slots, nothing new starts (REVIEW-PILE 11.12)', () => {
    // SLOT-FREE-2 (owner 13.12): only review work that runs holds a slot, here a fix round resumed just now.
    const live = { resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: new Date().toISOString() }] };
    const q = night();
    for (const o of q.tasks) if (o.status === 'review') Object.assign(o, live);
    expect(L.spaceUse(q, { busy: null }).agents).toBe(1);
    expect(L.spaceUse(q, { busy: null }).available).toBeLessThanOrEqual(0);
    expect(L.selectNext(q)).toEqual([]);
  });

  it('SLOT-FREE-2: 3 ready review tasks (nothing runs for them) take no run slot; NEW starts', () => {
    const q = night();
    expect(L.spaceUse(q, { busy: null }).available).toBe(1);
    expect(L.selectNext(q).map((v) => v.id)).toEqual(['NEW']);
  });

  it('limits.reviewTakesSlot false gives the JAM-3 split back: one new task can start', () => {
    const q = night({ reviewTakesSlot: false });
    expect(L.selectNext(q).map((v) => v.id)).toEqual(['NEW']);
  });

  it('the load ramp gets running = 1, not 4, for the same queue', () => {
    const q = night({ maxConcurrent: 5, minFreeMemoryPct: 10 });
    expect(L.spaceUse(q).agents).toBe(1);
    if (darwin) return;
    // At 70 % free all 5 slots are open; 1 runs, so 4 new (4 held by the old rule would give 1).
    const ls = L.loadSlotsFor(q, { freeMemoryPct: 70 });
    expect(ls.slots - ls.newSlots).toBe(1);
  });

  it('a running task whose agent delivered holds no run slot but counts in review', () => {
    const started = new Date(T0).toISOString();
    // The stop row ended the attempt (deriveRunning).
    const stopped = task('S', {
      status: 'running',
      started,
      attempts: [{ id: 'a1', state: 'ended', reserved: started, ended: new Date(T0 + HOUR).toISOString() }],
    });
    // A pulse saw the track-result.md with a RESULT line (report_seen newer than the start).
    const reported = task('R', { status: 'running', started, report_seen: T0 + HOUR });
    // An attempt ended before this start says nothing about the agent now.
    const old = task('O', {
      status: 'running',
      started,
      attempts: [{ id: 'a1', state: 'ended', reserved: started, ended: new Date(T0 - HOUR).toISOString() }],
    });
    // A continuation round: resume marked the old report seen and reserved a new attempt after it.
    const resumed = task('C', {
      status: 'running',
      started,
      report_seen: T0 + HOUR,
      attempts: [
        { id: 'a1', state: 'ended', reserved: started, ended: new Date(T0 + HOUR).toISOString() },
        { id: 'a2', state: 'reserved', reserved: new Date(T0 + 2 * HOUR).toISOString() },
      ],
    });
    expect([stopped, reported, old, resumed].map(P.deliverySeen)).toEqual([true, true, false, false]);
    expect([stopped, reported, old, resumed].map(L.counterAsAgent)).toEqual([false, false, true, true]);
    expect(P.reviewHolder(stopped)).toBe(true);
    const use = L.spaceUse(queueOf([stopped, reported, old, resumed]));
    expect(use).toMatchObject({ agents: 2, review: 2, reviewIds: ['S', 'R'] });
  });

  it('HF2-PARK (B1d): a running agent the pulse marked gone frees its run slot; a live or kept one keeps it', () => {
    const at = new Date(T0).toISOString();
    const run = (id: string, gone?: Record<string, unknown>) =>
      task(id, { status: 'running', started: at, attempts: [{ id: 'a1', state: 'running', reserved: at, ...(gone ? { gone } : {}) }] });
    const dead = run('DEAD', { at, sign: 'launched-dead' });
    const live = run('LIVE');
    const kept = run('KEPT', { at, sign: 'session-ended', kept: ['lib/x.ts'] });
    expect([dead, live, kept].map(L.counterAsAgent)).toEqual([false, true, true]);
    const q = queueOf([dead, live, task('NEW')]);
    expect(L.spaceUse(q, { busy: null })).toMatchObject({ agents: 1, available: 1 });
    // Without the mark the dead agent held the second slot and nothing could start.
    delete dead.attempts![0].gone;
    expect(L.spaceUse(q, { busy: null })).toMatchObject({ agents: 2, available: 0 });
  });
});

describe('the review WIP limit (maxReview)', () => {
  it('maxReview 3 with 3 in review: fill starts nothing and names the limit; an unblock task still starts', () => {
    const q = night({ maxConcurrent: 5, maxReview: 3 }, [task('NEW'), task('UNB', { labels: ['unblock'] })]);
    const use = L.spaceUse(q);
    expect(use.reviewFull).toBe(true);
    expect(use.reviewLine).toBe('REVIEW FULL (3 of 3): receive or merge first: REV1, REV2, REV3');
    expect(L.selectNext(q).map((v) => v.id)).toEqual(['UNB']);
    const t = L.state(q, 0);
    expect(t.reviewFull).toBe(use.reviewLine);
    expect(t.blocked.find((b) => b.id === 'NEW')?.blockers).toEqual([use.reviewLine]);
  });

  it('a fix task still starts when the review column is full', () => {
    const q = night({ maxConcurrent: 5, maxReview: 3 }, [task('NEW'), task('REV1-F1', { fixes: ['REV1'] })]);
    expect(L.selectNext(q).map((v) => v.id)).toEqual(['REV1-F1']);
  });

  it('default is maxConcurrent; "off" is no limit; ravenseat limit maxReview parses', () => {
    expect(L.spaceUse(queueOf([])).maxReview).toBe(2);
    expect(L.spaceUse(night({ maxConcurrent: 3, maxReview: undefined })).maxReview).toBe(null);
    const dflt = night({ maxConcurrent: 3 });
    delete dflt.limits!.maxReview;
    expect(L.spaceUse(dflt)).toMatchObject({ maxReview: 3, reviewFull: true });
    expect(L.spaceUse(night()).reviewFull).toBe(false);
    expect(L.parseLimit('maxReview', '4')).toEqual({ val: 4 });
    expect(L.parseLimit('maxReview', 'off')).toEqual({ val: null });
    expect(L.parseLimit('maxReview', 'x').error).toMatch(/integer/);
  });

  it('explain names the review WIP limit when it is the reason', () => {
    const q = night({ maxConcurrent: 5, maxReview: 3 });
    // the members explainTask reads on its L
    const LX = { ...L, hasMigr: BASE.hasMigr, openBlockOf: BASE.openBlockOf, silentMinFor: MON.silentMinFor, startGuard: GU.startGuard };
    const e = EX.explainTask(q, 'NEW', { L: LX });
    expect(e?.verdict).toBe('waiting: the review column is full (maxReview)');
    expect(e?.lines.join('\n')).toMatch(/REVIEW FULL \(3 of 3\).*limit maxReview 3/);
  });
});

describe('DOMAIN-CAP-REVIEW-1: maxPerDomain counts the tasks that take a slot', () => {
  const core = { domain: 'core' };
  const inCore = (id: string, extra: Partial<Task> = {}) => task(id, { ...core, ...extra });
  const running = (id: string) => inCore(id, { status: 'running', started: new Date(T0).toISOString() });
  const starts = (q: Queue) => L.selectNext(q).map((v) => v.id);
  const count = (q: Queue) => (L.spaceUse(q, { busy: null }) as unknown as { perDomain: Map<string, number> }).perDomain.get('core') ?? 0;
  const limits = { maxConcurrent: 5, maxPerDomain: 3, maxReview: null };

  it('acceptance 1: a domain full only because of tasks set aside: a ready task in it starts', () => {
    // The night of 27.12: tasks in review that take no run slot, and running tracks, all in one domain.
    const q = queueOf([inCore('R1', { status: 'review' }), inCore('R2', { status: 'review' }), running('A'), running('B'), inCore('NEW')], limits);
    expect(count(q)).toBe(2);
    expect(starts(q)).toEqual(['NEW']);
  });

  it('acceptance 2: running tasks still fill it, and a ready task in that domain waits', () => {
    const q = queueOf([running('A'), running('B'), running('C'), inCore('NEW'), task('OTHER')], limits);
    expect(count(q)).toBe(3);
    expect(starts(q)).toEqual(['OTHER']);
    // Two ready ones and one place left: the first takes it in the same round.
    expect(starts(queueOf([running('A'), running('B'), inCore('N1'), inCore('N2')], limits))).toEqual(['N1']);
  });

  it('a task whose fix round starts, or that is being merged, counts again', () => {
    const rev = inCore('R1', { status: 'review' });
    const q = queueOf([rev, running('A'), running('B'), inCore('NEW')], limits);
    expect(starts(q)).toEqual(['NEW']);
    const merging = L.spaceUse(q, { busy: new Set(['R1']) }) as unknown as { perDomain: Map<string, number> };
    expect(merging.perDomain.get('core')).toBe(3);
    Object.assign(rev, { resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: new Date().toISOString() }] });
    expect(count(q)).toBe(3);
    expect(starts(q)).toEqual([]);
  });

  it('limits.reviewTakesSlot counts a live review task in both limits, or in none', () => {
    const live = { status: 'review', resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: new Date().toISOString() }] };
    const both = (reviewTakesSlot: boolean) => {
      const q = queueOf([inCore('R1', live), running('A')], { ...limits, reviewTakesSlot });
      return [5 - L.spaceUse(q, { busy: null }).available, count(q)];
    };
    expect(both(true)).toEqual([2, 2]);
    expect(both(false)).toEqual([1, 1]);
  });

  it('a running task whose agent the pulse marked gone does not count; a live one does', () => {
    const at = new Date(T0).toISOString();
    const run = (id: string, gone?: Record<string, unknown>) =>
      inCore(id, { status: 'running', started: at, attempts: [{ id: 'a1', state: 'running', reserved: at, ...(gone ? { gone } : {}) }] });
    const one = { ...limits, maxPerDomain: 1 };
    const dead = queueOf([run('A', { at, sign: 'launched-dead' }), inCore('NEW')], one);
    expect(count(dead)).toBe(0);
    expect(starts(dead)).toEqual(['NEW']);
    const live = queueOf([run('A'), inCore('NEW')], one);
    expect(count(live)).toBe(1);
    expect(starts(live)).toEqual([]);
  });

  it('a picked task still counts, and maxDb still counts a task set aside', () => {
    const q = queueOf([inCore('P', { status: 'picked', picked_by: 'Kari' } as Partial<Task>), inCore('R1', { status: 'review', migr_tens: 1 } as Partial<Task>)], limits);
    expect(count(q)).toBe(1);
    expect((L.spaceUse(q, { busy: null }) as unknown as { db: number }).db).toBe(1);
  });
});

describe('DOMAIN-CAP-REVIEW-1: the line for a ready task only a limit holds', () => {
  const LX = { ...L, startGuard: GU.startGuard };
  const line = (q: Queue, io: Record<string, unknown> = {}): string | null => EX.limitWaitLine(q, { L: LX, ...io });
  const run = (id: string, extra: Record<string, unknown> = {}) => task(id, { status: 'running', domain: 'core', ...extra } as Partial<Task>);
  const limits = { maxConcurrent: 5, maxReview: null };

  it('acceptance 3: names the task, the limit and its number, for each limit', () => {
    const domain = queueOf([run('A'), run('B'), task('N1', { domain: 'core', value: 9 }), task('N2', { domain: 'core' })], { ...limits, maxPerDomain: 2 });
    expect(line(domain)).toBe(
      'HELD BY A LIMIT N1: a slot is free, but 2 task(s) in the domain core run already (limit maxPerDomain 2). 1 more ready task(s) wait on a limit too.',
    );
    const dplus = queueOf([run('A', { class: 'D+' }), task('N', { class: 'D+' })], { ...limits, maxDPlus: 1 });
    expect(line(dplus)).toBe('HELD BY A LIMIT N: a slot is free, but 1 D+ task(s) run already (limit maxDPlus 1).');
    const db = queueOf([run('A', { migr_tens: 1 }), task('N', { migr_tens: 1 } as Partial<Task>)], { ...limits, maxDb: 1 });
    expect(line(db)).toBe('HELD BY A LIMIT N: a slot is free, but 1 task(s) with migrations run already (limit maxDb 1).');
    expect(line(night({ maxConcurrent: 5, maxReview: 3 }))).toBe('HELD BY A LIMIT NEW: a slot is free, but 3 task(s) are in review (limit maxReview 3).');
  });

  it('no line when no slot is free, a guard stops the queue, or something else than a limit holds the task', () => {
    const q = (extra: Partial<Task> = {}, more: Record<string, unknown> = {}) =>
      queueOf([run('A'), run('B'), task('N', { domain: 'core', ...extra })], { ...limits, maxPerDomain: 2, ...more });
    expect(line(q())).toContain('HELD BY A LIMIT N:');
    expect(line(q({}, { maxConcurrent: 2 }))).toBeNull();
    expect(line(q({}, { dailyBudget: 1 }), { usage: 2 })).toBeNull();
    expect(line(q({ depends_on: ['A'] } as Partial<Task>))).toBeNull();
    expect(line(q({ owned_files: ['lib/x.ts'] } as Partial<Task>), { uncommitted: ['lib/x.ts'] })).toBeNull();
    expect(line(q(), { skip: new Set(['N']) })).toBeNull();
    // A task that can start is not held.
    expect(line(q({ domain: 'other' }))).toBeNull();
    if (!darwin) expect(line(q({}, { minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 40 }), { load: { freeMemoryPct: 11 } })).toBeNull();
  });

  // The round printed its LOAD line, so the free slots are the ones the load leaves (cli/events.mjs limitHeldLine).
  it.skipIf(darwin)('after a printed LOAD line the load is measured again: held only while it leaves a slot free', async () => {
    const { roundHintLines } = (await import('../../../../plugin/scripts/orchestrator/cli/events.mjs')) as unknown as {
      roundHintLines: (x: { queue: Queue; printed?: string | null; reads: Record<string, () => unknown> }) => string[];
    };
    const q = queueOf([run('A'), run('B'), task('N', { domain: 'core', added_at: new Date().toISOString() } as Partial<Task>)], { ...limits, maxPerDomain: 2, minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 40 });
    let measured = 0;
    const held = (printed: string | null, freeMemoryPct: number) => {
      const load = () => { measured += 1; return { freeMemoryPct }; };
      const lines = roundHintLines({ queue: q, printed, reads: { load, usage: () => 0, cursor: () => null, uncommitted: () => [], skip: () => null } });
      return lines.some((l) => l.startsWith('HELD BY A LIMIT N:'));
    };
    expect([held(null, 11), measured]).toEqual([true, 0]);
    expect([held('LOAD: 2 of 5 slots', 11), measured]).toEqual([false, 1]);
    expect([held('LOAD: 4 of 5 slots', 90), measured]).toEqual([true, 2]);
  });
});

describe('the unblock lane', () => {
  it('a task with label unblock starts with 0 free run slots and the ramp at its floor', () => {
    const busy = (extra: Task[]) =>
      queueOf(
        [
          task('RUN1', { status: 'running' }),
          task('RUN2', { status: 'running' }),
          ...extra,
        ],
        { maxConcurrent: 2, minFreeMemoryPct: 10, maxReview: null },
      );
    const q = busy([task('NEW'), task('UNB', { labels: ['unblock'] })]);
    expect(L.spaceUse(q).available).toBe(0);
    // The ramp at its floor (free memory at the hard limit): no new slot.
    expect(L.loadSlotsFor(q, { freeMemoryPct: 10 }).newSlots).toBeLessThanOrEqual(0);
    expect(L.selectNext(q, Date.now(), { load: { freeMemoryPct: 10 } }).map((v) => v.id)).toEqual(['UNB']);
    // The base fix tasks keep their lane.
    const base = busy([task('NEW'), task('BG', { added_by: 'base gate' })]);
    expect(L.selectNext(base).map((v) => v.id)).toEqual(['BG']);
  });
});
