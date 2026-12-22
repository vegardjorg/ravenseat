// =============================================================
// batchRecheck.test.ts: BATCH-RECHECK-1, the rules of merge --batch's look at each task right before it lands
// (cli/merge/mergeChecks.mjs landingStops, landingStopLines, fixRoundStop, tipNow) and its wait for the merge lock
// (cli/merge/lock.mjs waitForLock). Pure: the queue, the branch tips, the clock and the lock are handed in; no process.
// The real entry is in __tests__/batchUserWork.test.ts.
// =============================================================
import { beforeAll, describe, expect, it } from 'vitest';

type Task = Record<string, unknown> & { id: string };
type Stop = { id: string; reason: string };
type Checks = {
  landingStops: (
    landed: { id: string; tip: string }[],
    x: { tasks: Task[]; resolved?: string[]; tipOf: (c: { id: string }) => string | null; receiving?: (id: string) => string | null },
  ) => Stop[];
  landingStopLines: (x: { stopped: Stop[]; rest: string[]; again: boolean; base: string; cli: string }) => string[];
  fixRoundStop: (o: Task, x?: { now?: number }) => string | null;
  tipNow: (c: { branch: string; tip: string }, x: { resumed?: boolean; git: (args: string[]) => Git }) => string | null;
};
type Git = { code: number; out: string; err: string };
type Got = { ok: boolean };
type Lock = {
  LOCK_WAIT_MS: number;
  waitForLock: (take: () => Got, x: { waitMs?: number; giveUp?: () => boolean; onWait?: (g: Got) => void; now: () => number; sleep: (ms: number) => void }) => Got;
};

let M: Checks;
let LOCK: Lock;
beforeAll(async () => {
  M = (await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs')) as unknown as Checks;
  LOCK = (await import('../../../../plugin/scripts/orchestrator/cli/merge/lock.mjs')) as unknown as Lock;
});

const TIP = 'a'.repeat(40);
const task = (id: string, extra: Record<string, unknown> = {}): Task => ({ id, status: 'review', class: 'K', branch: `queue/${id}`, ...extra });

describe('landingStops: what stops a task of a green batch right before it lands', () => {
  /** A as `extra` says and B untouched, both gated on TIP: the reason for A, with B never stopped. */
  const reasonFor = (extra: Record<string, unknown>, x: { tip?: string | null; receiving?: string; resolved?: string[] } = {}) => {
    const stops = M.landingStops([{ id: 'A', tip: TIP }, { id: 'B', tip: TIP }], {
      tasks: [task('A', extra), task('B')],
      resolved: x.resolved ?? [],
      tipOf: (c) => (c.id === 'A' && x.tip !== undefined ? x.tip : TIP),
      receiving: (id) => (id === 'A' ? (x.receiving ?? null) : null),
    });
    expect(stops.filter((s) => s.id !== 'A')).toEqual([]);
    return stops[0]?.reason ?? null;
  };

  it('nothing changed: every task lands', () => {
    expect(reasonFor({})).toBeNull();
  });
  it('parked', () => {
    expect(reasonFor({ parked: { by: 'owner', at: '2026-01-02T00:00:00.000Z', reason: 'wait' } })).toMatch(/^held in review by owner .*: wait/);
  });
  it('blocked', () => {
    expect(reasonFor({ blocks: [{ code: 'gate-red', from: '2026-01-02T00:00:00.000Z' }] })).toBe('an open block (gate-red)');
  });
  it('set back, or no longer in the queue', () => {
    expect(reasonFor({ status: 'running' })).toBe('status running, not review');
    expect(M.landingStops([{ id: 'X', tip: TIP }], { tasks: [], tipOf: () => TIP })).toEqual([{ id: 'X', reason: 'it is no longer in the queue' }]);
  });
  it('a new commit, or a branch that cannot be read (never read as unchanged)', () => {
    expect(reasonFor({}, { tip: 'b'.repeat(40) })).toMatch(/^its branch has new commits since the gate \(a{12} -> b{12}; \S+ receive A first\)$/);
    expect(reasonFor({}, { tip: null })).toBe('its branch does not exist');
  });
  it('an owner question on the merge, until it is resolved', () => {
    expect(reasonFor({ merge_waiting_on: ['A.q1'] })).toBe('held by owner question(s) A.q1');
    expect(reasonFor({ merge_waiting_on: ['A.q1'] }, { resolved: ['A.q1'] })).toBeNull();
  });
  it('a running receive, a fix round and an open high review item', () => {
    expect(reasonFor({}, { receiving: 'its receive is still running' })).toBe('its receive is still running');
    expect(reasonFor({ resumed: [{ round: 2, time: '2026-01-03T00:00:00.000Z' }] })).toMatch(/^round 2 /);
    expect(reasonFor({ review_items: [{ key: 'reviewer#1:H1', severity: 'H', status: 'open' }] })).toBe('open review items');
  });
});

describe('landingStopLines: the task, the reason and what happens to the others', () => {
  const stopped = [{ id: 'A', reason: 'an open block (gate-red)' }];
  const lines = (rest: string[], again = false) => M.landingStopLines({ stopped, rest, again, base: 'main', cli: 'cq' });

  it('the rest is gated again in this run', () => {
    const l = lines(['B', 'C'], true);
    expect(l[0]).toBe('NOT MERGED A: an open block (gate-red).');
    expect(l[1]).toMatch(/^main is untouched\. .*B, C: the gate runs once more, without A\.$/);
  });
  it('not gated again: the rest stays in review, with the next command for several and for one', () => {
    expect(lines(['B', 'C'])[1]).toMatch(/B, C stay in review: cq merge --batch B C$/);
    expect(lines(['B'])[1]).toMatch(/B stays in review: cq merge B$/);
  });
  it('no rest', () => {
    expect(lines([])[1]).toBe('main is untouched: no other task was in the batch.');
  });
});

describe('fixRoundStop: a fix round not received yet keeps a task out of a batch', () => {
  const T = (h: number) => `2026-01-01T${String(h).padStart(2, '0')}:00:00.000Z`;
  const now = Date.parse(T(12));

  it('a round started after the last receive counts, whichever record that receive left', () => {
    const resumed = [{ round: 1, mode: 'continue', time: T(5) }];
    expect(M.fixRoundStop(task('A', { resumed, report_received: Date.parse(T(4)), review_at: T(4) }), { now })).toMatch(/^round 1 \(started .*receive A first\)$/);
    for (const received of [{ report_received: Date.parse(T(6)) }, { review_at: T(6) }, { t_receive: T(6) }, { gate_check: { at: T(6) } }])
      expect(M.fixRoundStop(task('A', { resumed, ...received }), { now })).toBeNull();
  });
  it('a running attempt counts; one that ended, or one the pulse marked gone, does not', () => {
    const attempt = (x: Record<string, unknown>) => task('A', { attempts: [{ attempt: 1, started: T(5), ...x }] });
    expect(M.fixRoundStop(attempt({ state: 'running' }), { now })).toMatch(/^its agent is not finished/);
    expect(M.fixRoundStop(attempt({ state: 'ended' }), { now })).toBeNull();
    expect(M.fixRoundStop(attempt({ state: 'running', gone: { at: T(6) } }), { now })).toBeNull();
  });
  it('no round at all', () => {
    expect(M.fixRoundStop(task('A'), { now })).toBeNull();
  });
  it('a round whose start time cannot be read counts as open', () => {
    for (const time of ['not a date', undefined])
      expect(M.fixRoundStop(task('A', { resumed: [{ round: 2, time }], review_at: T(6) }), { now })).toMatch(/^round 2 has no start time that can be read/);
  });
});

describe('tipNow: the commit a batch task\'s branch is at', () => {
  const c = { branch: 'queue/A', tip: TIP };
  const NONE: Git = { code: 1, out: '', err: '' };
  /** `refs` is git's answer to for-each-ref, `at` to rev-parse. */
  const tip = (resumed: boolean, at: Git, refs: Git = NONE) => M.tipNow(c, { resumed, git: (args) => (args[0] === 'for-each-ref' ? refs : at) });

  it('a branch that is there: its commit, on a resume too', () => {
    const at = { code: 0, out: `${'b'.repeat(40)}\n`, err: '' };
    expect(tip(false, at)).toBe('b'.repeat(40));
    expect(tip(true, at)).toBe('b'.repeat(40));
  });
  it('a deleted branch counts as unchanged on a resume only', () => {
    const gone = { code: 0, out: '', err: '' };
    expect(tip(true, NONE, gone)).toBe(TIP);
    expect(tip(true, NONE, { code: 0, out: 'refs/heads/queue/A/other\n', err: '' })).toBe(TIP);
    expect(tip(false, NONE, gone)).toBeNull();
  });
  it('a git that failed, was cut off with no error text, warns or still names the branch is never read as gone', () => {
    expect(tip(true, NONE, { code: 128, out: '', err: 'fatal: x' })).toBeNull();
    expect(tip(true, NONE, NONE)).toBeNull();
    expect(tip(true, NONE, { code: 0, out: '', err: 'warning: ignoring broken ref refs/heads/queue/A' })).toBeNull();
    expect(tip(true, NONE, { code: 0, out: 'refs/heads/queue/A\n', err: '' })).toBeNull();
  });
});

describe('waitForLock: a merge lock held for a moment is waited for', () => {
  /** A lock that is free from `freeAt` ms on, with a clock that only the pauses move. */
  const wait = (freeAt: number, x: { waitMs?: number; giveUp?: () => boolean } = {}) => {
    let t = 0;
    let said = 0;
    const got = LOCK.waitForLock(() => ({ ok: t >= freeAt }), { ...x, onWait: () => { said++; }, now: () => t, sleep: (ms) => { t += ms; } });
    return { ok: got.ok, t, said };
  };

  it('takes it once it is free, and says once that it waits', () => {
    const r = wait(2_000);
    expect(r).toMatchObject({ ok: true, said: 1 });
    expect(r.t).toBeGreaterThanOrEqual(2_000);
    expect(r.t).toBeLessThan(LOCK.LOCK_WAIT_MS);
  });
  it('a free lock is taken at once, with no line', () => {
    expect(wait(0)).toEqual({ ok: true, t: 0, said: 0 });
  });
  it('gives up at the limit, at once when waiting is no use (the base moved), and never waits with 0', () => {
    expect(wait(Infinity)).toEqual({ ok: false, t: LOCK.LOCK_WAIT_MS, said: 1 });
    expect(wait(Infinity, { giveUp: () => true })).toEqual({ ok: false, t: 0, said: 0 });
    expect(wait(Infinity, { waitMs: 0 })).toEqual({ ok: false, t: 0, said: 0 });
  });
});
