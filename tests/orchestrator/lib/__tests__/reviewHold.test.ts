// =============================================================
// reviewHold.test.ts: a task held in review (lib/logic/reviewHold.js, and park/continue in lib/logic/focus.js).
// REVIEW-HOLD-1 (owner 10.12): 14 tasks sat in review against maxReview 13 and none could merge, so a review task can now
// be set aside with `ravenseat park` (the parked field, status stays review) and taken back with `ravenseat continue`.
// Red first: 13 review tasks block a start, one is held, the start is allowed; and a held task is not merged by a batch.
// The selectNext and batchMerge checks run once the wiring (guards.js spaceUse, batchMerge.js eligibility and
// mergeReady) is applied; before that the same rule is checked on the pure functions the wiring calls.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { pinHardLocks } from './hardLocks';

// A set-aside task keeps its files in the conflict check: the hard lock (LOCK-SOFT-2).
pinHardLocks();
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RH = require('../../../../plugin/scripts/orchestrator/lib/logic/reviewHold.js') as any;
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js') as any;

const NOW_ISO = '2026-12-11T08:00:00.000Z';
const NOW = Date.parse(NOW_ISO);


const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `d-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `Mission for ${id}.`,
  value: 5,
  content_min: 30,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  project: 'app',
  ...extra,
});

/** A task in review with everything a delivery carries, so the test can see that a hold leaves it untouched. */
const reviewTask = (id: string, extra: Record<string, unknown> = {}) =>
  task(id, {
    status: 'review',
    branch: `queue/${id}`,
    worktree: `C:/wt/${id}`,
    delivered: '2026-12-10T10:00:00.000Z',
    evidence: [{ type: 'test', ref: `lib/__tests__/${id}.test.ts` }],
    review_items: [{ id: `${id}-r1`, status: 'open' }],
    gate_check: { ok: true, tip: 'abc1234' },
    ...extra,
  });

const queueWith = (tasks: unknown[], limits: Record<string, unknown> = {}) => ({
  tasks,
  resolved: [],
  projects: {},
  limits: { maxConcurrent: 20, maxPerDomain: 5, ...limits },
});

const thirteenInReview = () => Array.from({ length: 13 }, (_, i) => reviewTask(`R-${i + 1}`));

describe('red first: a held review task does not count against maxReview', () => {
  it('13 in review fill maxReview 13; one held, and there is room again', () => {
    const queue = queueWith([...thirteenInReview(), task('W-1')], { maxReview: 13 });
    expect(RH.reviewWip(queue.tasks, 13, NOW).full).toBe(true);
    const r = L.park(queue, ['R-5'], { by: 'owner', reason: 'low value, later', now: NOW_ISO });
    expect(r.error).toEqual([]);
    const w = RH.reviewWip(queue.tasks, 13, NOW);
    expect(w.full).toBe(false);
    expect(w.counted).toHaveLength(12);
    expect(w.held).toEqual([{ id: 'R-5', by: 'owner', at: NOW_ISO, reason: 'low value, later', to: null }]);
  });

  it('selectNext: 13 in review block the start; one held, the start is allowed', () => {
    const queue = queueWith([...thirteenInReview(), task('W-1')], { maxReview: 13 });
    expect(L.spaceUse(queue).reviewFull).toBe(true);
    expect(L.selectNext(queue, NOW).map((v: { id?: string; o?: { id: string } }) => v.id ?? v.o?.id)).not.toContain('W-1');
    L.park(queue, ['R-5'], { by: 'owner', reason: 'later', now: NOW_ISO });
    expect(L.spaceUse(queue).reviewFull).toBe(false);
    expect(L.selectNext(queue, NOW).map((v: { id?: string; o?: { id: string } }) => v.id ?? v.o?.id)).toContain('W-1');
  });
});

describe('red first: a held review task is not merged by a batch', () => {
  it('the batch list (splitHeld) leaves the held task out with one HELD line', () => {
    const queue = queueWith([reviewTask('A-1'), reviewTask('A-2'), reviewTask('A-3')]);
    L.park(queue, ['A-2'], { by: 'orchestrator', reason: 'red gate', now: NOW_ISO });
    const s = RH.splitHeld(queue.tasks, { what: 'merge --batch', now: NOW });
    expect(s.keep.map((o: { id: string }) => o.id)).toEqual(['A-1', 'A-3']);
    expect(s.held).toEqual(['A-2']);
    expect(s.lines).toEqual([
      'HELD A-2: held in review by orchestrator since 2026-12-11 08:00 UTC: red gate; skipped by merge --batch until ravenseat continue A-2',
    ]);
  });

  it('batchMerge eligibility and mergeReady refuse a held task', () => {
    const queue = queueWith([reviewTask('A-1')]);
    L.park(queue, ['A-1'], { by: 'owner', now: NOW_ISO });
    const o = queue.tasks[0];
    expect(BM.eligibility(o, { tip: 'abc1234', ahead: 1 }).ok).toBe(false);
    expect(BM.eligibility(o, { tip: 'abc1234', ahead: 1 }).reason).toMatch(/held in review/);
    expect(BM.mergeReady(o, { tip: 'abc1234' }).ok).toBe(false);
  });
});

describe('park and continue on a task in review', () => {
  it('park keeps the status, branch, worktree, evidence and review items; continue takes it off hold', () => {
    const queue = queueWith([reviewTask('R-1')]);
    const before = JSON.parse(JSON.stringify(queue.tasks[0]));
    const r = L.park(queue, ['R-1'], { by: 'owner', reason: 'set aside', to: '2026-12-20', now: NOW_ISO });
    expect(r.error).toEqual([]);
    expect(r.parked).toEqual(['R-1']);
    expect(r.held).toEqual(['R-1']);
    const { parked, ...rest } = queue.tasks[0] as Record<string, unknown>;
    expect(rest).toEqual(before);
    expect(parked).toEqual({ by: 'owner', at: NOW_ISO, reason: 'set aside', to: '2026-12-20T23:59:59.000Z' });
    expect(RH.heldInReview(queue.tasks[0], NOW)).toBe(true);
    const c = L.continue(queue, ['R-1'], { by: 'owner' });
    expect(c.error).toEqual([]);
    expect(c.still).toEqual(['R-1']);
    // PARK-REENTRY-1: the only trace is the re-entry marker, so the next resume checks the branch against the base.
    const { reentry, ...back } = queue.tasks[0];
    expect(back).toEqual(before);
    expect(reentry).toMatchObject({ by: 'continue' });
  });

  it('the hold ends by itself at the --to date', () => {
    const queue = queueWith([reviewTask('R-1')]);
    L.park(queue, ['R-1'], { by: 'owner', to: '2026-12-12', now: NOW_ISO });
    expect(RH.heldInReview(queue.tasks[0], NOW)).toBe(true);
    const after = Date.parse('2026-12-13T00:00:00.000Z'); // a date-only --to lasts the whole day (UTC)
    expect(RH.heldInReview(queue.tasks[0], after)).toBe(false);
    expect(RH.countsAgainstReview(queue.tasks[0], after)).toBe(true);
    expect(RH.mergeRefusal(queue.tasks[0], { now: after })).toBeNull();
  });

  it('an agent can never hold or continue a review task; the owner and the orchestrator can', () => {
    const queue = queueWith([reviewTask('R-1'), reviewTask('R-2'), task('W-1')]);
    for (const by of ['R-2', 'R-2-r2', 'rev-security', 'fold agent 3', 'W-1']) {
      const r = L.park(queue, ['R-1'], { by, now: NOW_ISO });
      expect(r.error[0]).toMatch(/is an agent: only the owner or the orchestrator/);
      expect(queue.tasks[0].parked).toBeUndefined();
    }
    expect(L.park(queue, ['R-1'], { by: 'orchestrator', now: NOW_ISO }).error).toEqual([]);
    const c = L.continue(queue, ['R-1'], { by: 'R-2' });
    expect(c.error[0]).toMatch(/is an agent/);
    expect(queue.tasks[0].parked).toBeDefined();
    expect(L.continue(queue, ['R-1'], { by: 'owner' }).still).toEqual(['R-1']);
  });

  it('a waiting task parks as before (any --by), and running or done still cannot be parked', () => {
    const queue = queueWith([task('W-1'), task('X-1', { status: 'running' }), task('D-1', { status: 'done' })]);
    expect(L.park(queue, ['W-1'], { by: 'W-1-agent agent', now: NOW_ISO }).error).toEqual([]);
    expect(L.park(queue, ['X-1'], { by: 'owner', now: NOW_ISO }).error[0]).toMatch(/X-1: status running/);
    expect(L.park(queue, ['D-1'], { by: 'owner', now: NOW_ISO }).error[0]).toMatch(/D-1: status done/);
    expect(L.continue(queue, ['W-1']).still).toEqual(['W-1']);
  });
});

describe('merge refusal, the suggested order and the lines for show and state', () => {
  it('a direct merge refuses with the reason until continue', () => {
    const queue = queueWith([reviewTask('R-1')]);
    expect(RH.mergeRefusal(queue.tasks[0], { now: NOW })).toBeNull();
    L.park(queue, ['R-1'], { by: 'owner', reason: 'wait for the rework', now: NOW_ISO });
    expect(RH.mergeRefusal(queue.tasks[0], { cli: 'ravenseat', now: NOW })).toBe(
      'R-1 is held in review by owner since 2026-12-11 08:00 UTC: wait for the rework. A held task does not merge: ' +
        'ravenseat continue R-1 first, then ravenseat merge R-1. Nothing was done.',
    );
    L.continue(queue, ['R-1'], { by: 'owner' });
    expect(RH.mergeRefusal(queue.tasks[0], { now: NOW })).toBeNull();
  });

  it('the suggested merge order leaves a held task out and names it; the prediction is otherwise unchanged', () => {
    const queue = queueWith([reviewTask('A-1'), reviewTask('B-1'), reviewTask('C-1')]);
    L.park(queue, ['B-1'], { by: 'owner', now: NOW_ISO });
    const r = { order: ['B-1', 'A-1', 'C-1'], pairs: [{ a: 'A-1', b: 'B-1', files: ['x.js'] }], baseConflicts: [] };
    const w = RH.withHeldOrder(r, queue.tasks, { now: NOW });
    expect(w.order).toEqual(['A-1', 'C-1']);
    expect(w.pairs).toBe(r.pairs);
    expect(RH.heldOrderLines(w)).toEqual([
      'HELD B-1: held in review by owner since 2026-12-11 08:00 UTC; skipped by the suggested merge order until ravenseat continue B-1',
    ]);
    // Nothing conflicts: no order line, so no held line either.
    expect(RH.heldOrderLines({ ...w, pairs: [] })).toEqual([]);
    // Nothing held: the same object back.
    expect(RH.withHeldOrder(r, [reviewTask('A-1')], { now: NOW })).toBe(r);
  });

  it('heldLines and reviewHeldLine say how many are held and why', () => {
    const queue = queueWith([reviewTask('A-1'), reviewTask('B-1'), task('W-1')]);
    L.park(queue, ['A-1', 'B-1', 'W-1'], { by: 'owner', reason: 'later', now: NOW_ISO });
    expect(RH.heldLines(queue.tasks, { what: 'auto-merge', now: NOW })).toHaveLength(2);
    expect(RH.reviewHeldLine(RH.reviewHeldList(queue.tasks, NOW))).toBe(
      '2 held in review, not counted against maxReview: A-1 (later), B-1 (later) (ravenseat continue <id>)',
    );
    expect(RH.reviewHeldLine([])).toBeNull();
  });
});

// SLOT-FREE-2 (owner 13.12): a run slot is an agent or a gate that runs now. A review task whose reviewers answered and
// that only waits for the merge is set aside at once; a running reviewer, a live round or its own running gate keeps it.
describe('SLOT-FREE-2: only work that runs holds a run slot', () => {
  const MIN = 60_000;
  const GU = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js') as any;
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  /** A D task right after receive: a review package, one chosen reviewer, no open review item. */
  const received = (id: string, extra: Record<string, unknown> = {}) =>
    reviewTask(id, {
      review_at: iso(now - 5 * MIN),
      review_package: `scratch/${id}-review`,
      review_reviewers: ['reviewer'],
      review_items: [],
      ...extra,
    });
  const start = (agent: string, at: number) => ({ time: iso(at), track: agent.slice(0, 12), event: 'start', agent_id: agent, agent_type: 'reviewer' });
  const done = (agent: string, id: string, at: number) => ({ time: iso(at), track: id, event: 'done', agent_id: agent, agent_type: 'reviewer' });
  const AGENT = 'abcdef1234567890';

  it('A1 (red first): reviewers answered and only the merge is left: set aside at once (was up to 30 min)', () => {
    const o = received('R-1');
    const rows = [start(AGENT, now - 4 * MIN), done(AGENT, 'R-1', now - MIN)];
    expect(RH.reviewerRuns(o, rows, { now })).toEqual({ chosen: ['reviewer'], answered: ['reviewer'], running: [] });
    expect(RH.reviewWaitReason(o, { now, reviewRows: rows })).toBe('ready, waits for merge');
    // Through spaceUse (no reading: busy null): one ready review task and maxConcurrent 1, the waiting task starts.
    const q = queueWith([reviewTask('R-2', { review_items: [], review_at: iso(now - MIN) }), task('W-1')], { maxConcurrent: 1 });
    const use = L.spaceUse(q, { now, busy: null });
    expect(use.available).toBe(1);
    expect(use.setAside).toEqual([{ id: 'R-2', why: 'ready, waits for merge' }]);
    // Open review items give their own reason.
    expect(RH.reviewWaitReason(reviewTask('R-3'), { now })).toBe('waits for review items to be closed (1 open)');
  });

  it('A2: a started reviewer that has not answered, a live fix round or its own running gate keeps the slot', () => {
    const o = received('R-1');
    expect(RH.reviewWaitReason(o, { now, reviewRows: [start(AGENT, now - 3 * MIN)] })).toBeNull();
    // A reviewer labelled for another task does not count; one past the 30 min upper bound no longer runs.
    const other = [start(AGENT, now - 3 * MIN), { ...start(AGENT, now - 2 * MIN), event: 'tool', track: 'X-9' }];
    expect(RH.reviewWaitReason(o, { now, reviewRows: other })).toBe('ready, waits for merge');
    expect(RH.reviewWaitReason({ ...o, review_at: iso(now - 40 * MIN) }, { now, reviewRows: [start(AGENT, now - 31 * MIN)] })).toBe(
      'ready, waits for merge',
    );
    // A reviewer from before this receive (the earlier round) does not count.
    expect(RH.reviewWaitReason(o, { now, reviewRows: [start(AGENT, now - 6 * MIN)] })).toBe('ready, waits for merge');
    const fix = { ...o, resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: iso(now - MIN) }] };
    expect(RH.reviewWaitReason(fix, { now })).toBeNull();
    expect(RH.reviewWaitReason(o, { now, busy: new Set(['R-1']) })).toBeNull();
  });

  it('A3: a set-aside task keeps its owned files in the conflict check, and maxReview still stops new starts', () => {
    const r1 = reviewTask('R-1', { review_items: [] });
    const w = task('W-1', { owned_files: ['lib/R-1.ts'] });
    const q = queueWith([r1, w], { maxConcurrent: 4 });
    expect(L.spaceUse(q, { now, busy: null }).setAside.map((x: { id: string }) => x.id)).toEqual(['R-1']);
    expect(L.blockers(w, q.tasks, q.resolved).join(' ')).toMatch(/R-1/);
    expect(L.selectNext(q, now).map((v: { id?: string; o?: { id: string } }) => v.id ?? v.o?.id)).not.toContain('W-1');
    const full = queueWith([reviewTask('R-1', { review_items: [] }), reviewTask('R-2', { review_items: [] }), task('W-2')], {
      maxConcurrent: 4,
      maxReview: 2,
    });
    const use = L.spaceUse(full, { now, busy: null });
    expect(use.setAside).toHaveLength(2);
    expect(use.available).toBe(4);
    expect(use.reviewFull).toBe(true);
    expect(L.selectNext(full, now)).toEqual([]);
  });

  /** A wait-mode run file (lib/waitMode.js) with this process's live pid. */
  function runFolder(runs: { id: string; command: string; args: string[]; startedAt: string; hardSec: number }[]) {
    const folder = mkdtempSync(join(tmpdir(), 'queue-slotfree2-'));
    const dir = join(folder, 'runs');
    require('fs').mkdirSync(dir);
    for (const r of runs) {
      writeFileSync(join(dir, `${r.id}.json`), JSON.stringify(r));
      writeFileSync(join(dir, `${r.id}.pid`), String(process.pid));
    }
    return folder;
  }

  it('A4: a receive run past its budget is not busy, is named HUNG, and the pulse opens (and later closes) a block', () => {
    // hardSec 600 caps the budget at 10 min; read 15 min after the start (before waitMode's lost margin).
    const folder = runFolder([{ id: 'receive-hang1', command: 'receive', args: ['R-1'], startedAt: iso(now), hardSec: 600 }]);
    try {
      const later = now + 15 * MIN;
      expect([...GU.liveBusyIds({ folder, now: later, fresh: true })]).not.toContain('R-1');
      const hung = GU.hungRuns();
      expect(hung).toEqual([{ run: 'receive-hang1', command: 'receive', ids: ['R-1'], ageMin: 15, budgetMin: 10, what: 'run' }]);
      expect(GU.hungLine(hung[0])).toBe(
        'HUNG R-1: receive run receive-hang1 has run 15 min, past its budget of 10 min; set aside, takes no run slot. ' +
          'Look: ravenseat receive --wait receive-hang1',
      );
      // Within the budget the same run is busy.
      expect([...GU.liveBusyIds({ folder, now: now + MIN, fresh: true })]).toContain('R-1');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    const q = queueWith([reviewTask('R-1', { review_items: [] })]);
    const h = { run: 'receive-hang1', command: 'receive', ids: ['R-1'], ageMin: 15, budgetMin: 10 };
    expect(GU.openHungBlocks(q, { now, hung: [h] })).toHaveLength(1);
    expect(q.tasks[0].blocks).toEqual([{ code: 'other', from: iso(now), note: 'hung run receive-hang1 (receive, 15 min, budget 10 min)' }]);
    expect(RH.reviewWaitReason(q.tasks[0], { now })).toMatch(/^waits on an open block \(other: hung run receive-hang1/);
    // The run no longer hangs: the pulse closes its own block.
    expect(GU.openHungBlocks(q, { now: now + MIN, hung: [] })).toEqual([]);
    expect(q.tasks[0].blocks[0].to).toBe(iso(now + MIN));
  });

  it('A5 (red first): a running merge --batch of 3 tasks takes 1 run slot, not 3', () => {
    const folder = runFolder([{ id: 'merge-batch1', command: 'merge', args: ['--batch', 'A-1', 'B-1', 'C-1'], startedAt: iso(now), hardSec: 3600 }]);
    try {
      const live = GU.liveBusyIds({ folder, now, fresh: true });
      expect(['A-1', 'B-1', 'C-1'].filter((id) => live.has(id))).toEqual(['A-1']);
      const q = queueWith(['A-1', 'B-1', 'C-1'].map((id) => reviewTask(id, { review_items: [] })), { maxConcurrent: 4 });
      const use = L.spaceUse(q, { now, busy: live });
      expect(use.reviewSlots).toBe(1);
      expect(use.available).toBe(3);
      // Fix round 1 (security L2): the batch's own gate slot and lock token add no second slot.
      const os = require('os');
      const lock = join(folder, '.mergeLock');
      require('fs').mkdirSync(lock);
      writeFileSync(join(lock, 'owner-1.json'), JSON.stringify({ pid: process.pid, hostname: os.hostname(), task: 'B-1', started: iso(now), nonce: 'fake-n' }));
      const gate = { holders: [{ track: 'C-1', started: iso(now) }], line: [] };
      const again = GU.liveBusyIds({ folder, now, fresh: true, gate });
      expect(['A-1', 'B-1', 'C-1'].filter((id) => again.has(id))).toEqual(['A-1']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('fix round 1 M1 (red first): the hang budget counts from the gate slot, never the wait for the lock or a slot', () => {
    // A healthy merge that waited 80 min (lock, gate line) and holds no slot: not hung, still busy.
    const folder = runFolder([{ id: 'merge-wait1', command: 'merge', args: ['M-1'], startedAt: iso(now), hardSec: 6300 }]);
    try {
      const later = now + 80 * MIN;
      expect([...GU.liveBusyIds({ folder, now: later, fresh: true, gate: { holders: [], line: [] } })]).toContain('M-1');
      expect(GU.hungRuns()).toEqual([]);
      // Its gate slot held for a just-started gate: busy. Held past the gate budget: a hang, named and not busy.
      const fresh = { holders: [{ track: 'M-1', started: iso(later - 5 * MIN) }], line: [] };
      expect([...GU.liveBusyIds({ folder, now: later, fresh: true, gate: fresh })]).toContain('M-1');
      const stale = { holders: [{ track: 'M-1', started: iso(later - 10_000 * MIN) }], line: [] };
      expect([...GU.liveBusyIds({ folder, now: later, fresh: true, gate: stale })]).not.toContain('M-1');
      expect(GU.hungRuns()).toMatchObject([{ run: 'merge-wait1', what: 'gate', ageMin: 10_000 }]);
      expect(GU.hungLine(GU.hungRuns()[0])).toMatch(/has held a gate slot 10000 min, past the gate budget of \d+ min/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    // Twice the largest gate budget plus 15 min; 900 s when none is set.
    expect(GU.gateBudgetMs(null)).toBe((2 * 900 + 15 * 60) * 1000);
    expect(GU.gateBudgetMs({ gates: { timeoutSec: 3600 } })).toBe((2 * 3600 + 15 * 60) * 1000);
  });

  it('fix round 1 L1: a run is counted on its first task id, never a flag value', () => {
    const args = ['--batch', '--max', '3', 'A-1', 'B-1'];
    expect(GU.slotId(args, new Set(['A-1', 'B-1']))).toBe('A-1');
    expect(GU.slotId(args, null)).toBe('A-1');
    expect(GU.slotId(['--max', '3'], new Set(['A-1']))).toBeNull();
    const folder = runFolder([{ id: 'merge-max1', command: 'merge', args, startedAt: iso(now), hardSec: 3600 }]);
    try {
      const live = GU.liveBusyIds({ folder, now, fresh: true, known: ['A-1', 'B-1'], gate: { holders: [], line: [] } });
      expect(live.has('3')).toBe(false);
      expect(live.has('A-1')).toBe(true);
      expect(live.has('B-1')).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('fix round 1 security L2: a merge waiting for another task\'s lock and a gate-line ticket are not busy', () => {
    const folder = runFolder([{ id: 'merge-wait2', command: 'merge', args: ['B-1'], startedAt: iso(now), hardSec: 3600 }]);
    try {
      const lock = join(folder, '.mergeLock');
      require('fs').mkdirSync(lock);
      writeFileSync(
        join(lock, 'owner-1.json'),
        JSON.stringify({ pid: process.pid, hostname: require('os').hostname(), task: 'A-1', started: iso(now), nonce: 'fake-n' }),
      );
      const gate = { holders: [{ track: 'G-1', started: iso(now) }], line: [{ track: 'L-1' }] };
      const live = GU.liveBusyIds({ folder, now, fresh: true, gate });
      expect(['A-1', 'B-1', 'G-1', 'L-1'].filter((id) => live.has(id))).toEqual(['A-1', 'G-1']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  /** A live merge lock token (lib/queueLock.js folder) for `task` in the data folder. */
  function lockToken(folder: string, task: string) {
    const lock = join(folder, '.mergeLock');
    require('fs').mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, 'owner-1.json'), JSON.stringify({ pid: process.pid, hostname: require('os').hostname(), task, started: iso(now), nonce: 'fake-n' }));
  }

  it('hotfix 13.12 P1-8a (red first): the batch lock (`--batch`) makes a solo merge wait; the batch holds its slot', () => {
    const folder = runFolder([
      { id: 'merge-batch2', command: 'merge', args: ['--batch', 'A-1', 'B-1'], startedAt: iso(now), hardSec: 3600 },
      { id: 'merge-solo2', command: 'merge', args: ['D-1'], startedAt: iso(now), hardSec: 3600 },
    ]);
    try {
      lockToken(folder, '--batch');
      const live = GU.liveBusyIds({ folder, now, fresh: true, known: ['A-1', 'B-1', 'D-1'], gate: { holders: [], line: [] } });
      expect(['A-1', 'B-1', 'D-1'].filter((id) => live.has(id))).toEqual(['A-1']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('hotfix 13.12 P1-8a (red first): an empty batch and a batch whose first id is done still hold one slot', () => {
    const folder = runFolder([{ id: 'merge-batch3', command: 'merge', args: ['--batch'], startedAt: iso(now), hardSec: 3600 }]);
    const before = process.env.QUEUE_FOLDER;
    try {
      lockToken(folder, '--batch');
      process.env.QUEUE_FOLDER = folder;
      const ready = (id: string) => reviewTask(id, { review_items: [], review_at: iso(now - 30 * MIN) });
      const q = queueWith([ready('B-1'), ready('C-1')], { maxConcurrent: 4 });
      expect(L.spaceUse(q, { now: now + 10_000 }).reviewSlots).toBe(1);
      // `merge --batch A-1 B-1 C-1` with A-1 done: counted on B-1, not on the done task.
      writeFileSync(
        join(folder, 'runs', 'merge-batch3.json'),
        JSON.stringify({ id: 'merge-batch3', command: 'merge', args: ['--batch', 'A-1', 'B-1', 'C-1'], startedAt: iso(now), hardSec: 3600 }),
      );
      const q2 = queueWith([task('A-1', { status: 'done' }), ready('B-1'), ready('C-1')], { maxConcurrent: 4 });
      const use = L.spaceUse(q2, { now: now + 20_000 });
      expect(use.reviewSlots).toBe(1);
      expect(use.slotHolderIds).toEqual(['B-1']);
    } finally {
      if (before === undefined) delete process.env.QUEUE_FOLDER;
      else process.env.QUEUE_FOLDER = before;
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('hotfix 13.12 P1-8c (red first): a run file swept between the listing and the read is no read error', () => {
    const fs = require('fs');
    const folder = mkdtempSync(join(tmpdir(), 'queue-slotfree2-gone-'));
    fs.mkdirSync(join(folder, 'runs'));
    const orig = fs.readdirSync;
    fs.readdirSync = (p: string, ...rest: unknown[]) => (String(p) === join(folder, 'runs') ? ['receive-gone1.json'] : orig(p, ...rest));
    try {
      GU.liveBusyIds({ folder, now, fresh: true, gate: { holders: [], line: [] } });
      expect(GU.busyErrors()).toEqual([]);
      expect(GU.busyErrorLine()).toBeNull();
    } finally {
      fs.readdirSync = orig;
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('fix round 1 security L1: a failed reading never closes hung blocks; only its own note is closed', () => {
    const note = 'hung run receive-hang1 (receive, 15 min, budget 10 min)';
    const q = queueWith([
      reviewTask('R-1', { review_items: [], blocks: [{ code: 'other', from: iso(now), note }] }),
      reviewTask('R-2', { review_items: [], blocks: [{ code: 'other', from: iso(now), note: 'hung run, the owner looks at it' }] }),
    ]);
    GU.openHungBlocks(q, { now, hung: [], errors: ['the wait-mode runs (EPERM)'] });
    expect(q.tasks[0].blocks[0].to).toBeUndefined();
    GU.openHungBlocks(q, { now, hung: [], errors: [] });
    expect(q.tasks[0].blocks[0].to).toBe(iso(now));
    expect(q.tasks[1].blocks[0].to).toBeUndefined();
  });
});

describe('queue.mjs park and continue on a task in review (against a copy)', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder: string;
  /** None of the caller's GIT_*, QUEUE_* or RAVENSEAT_* settings (HE-1); the root is the empty copy, never a track tree. */
  function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;
      env[k] = v;
    }
    return { ...env, ...extra };
  }
  function run(args: string[]): { code: number; out: string; error: string } {
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
        env: cleanEnv({
          QUEUE_ROOT: folder,
          QUEUE_FOLDER: folder,
          QUEUE_GIT: folder,
          QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
          QUEUE_GATE_QUEUE: 'off',
          QUEUE_WAIT: 'off',
        }),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: x.stdout ?? '', error: x.stderr ?? '' };
    }
  }
  const readQueue = () => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-review-hold-'));
    // add stores evidence as one { type, ref } object (logic/evidence.js), not the list the unit fixture uses.
    const inReview = (id: string) => reviewTask(id, { evidence: { type: 'test', ref: [`lib/__tests__/${id}.test.ts`] } });
    const { tasks, projects, limits } = queueWith([inReview('R-1'), inReview('R-2'), task('W-1')]);
    seedQueue(folder, { tasks, projects, limits, extra: { next_migr: 1000 } });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('park holds it (status review), an agent cannot continue it, the owner can', () => {
    const p = run(['park', 'R-1', '--reason', 'low value', '--by', 'owner']);
    expect(p.code).toBe(0);
    expect(p.out).toMatch(/Held in review \(stays until ravenseat continue; not counted against maxReview/);
    expect(p.out).toMatch(/: R-1$/m);
    const held = readQueue().tasks.find((o: { id: string }) => o.id === 'R-1');
    expect(held.status).toBe('review');
    expect(held.parked).toMatchObject({ by: 'owner', reason: 'low value' });
    const agent = run(['continue', 'R-1', '--by', 'R-2']);
    expect(agent.code).not.toBe(0);
    expect(agent.error).toMatch(/R-2 is an agent: only the owner or the orchestrator/);
    expect(readQueue().tasks.find((o: { id: string }) => o.id === 'R-1').parked).toBeDefined();
    const owner = run(['continue', 'R-1', '--by', 'owner']);
    expect(owner.code).toBe(0);
    expect(owner.out).toMatch(/Off hold: R-1/);
    expect(readQueue().tasks.find((o: { id: string }) => o.id === 'R-1').parked).toBeUndefined();
  });

  it('an agent --by cannot hold a review task; nothing changes', () => {
    const r = run(['park', 'R-1', 'W-1', '--by', 'rev-security']);
    expect(r.code).not.toBe(0);
    expect(r.error).toMatch(/Nothing parked/);
    expect(readQueue().tasks.every((o: { parked?: unknown }) => o.parked === undefined)).toBe(true);
  });
});

describe('HF2-PARK (B1d): a running attempt marked gone frees the run slot, as it frees the claim', () => {
  const HOUR = 3_600_000;
  const started = new Date(NOW - 5 * HOUR).toISOString();
  const run = (gone?: Record<string, unknown>) => ({ id: 'a1', state: 'running', round: 1, reserved: started, started, ...(gone ? { gone } : {}) });
  it('a live running attempt keeps the slot; marked gone it is set aside; a kept mark (alive again) keeps it', () => {
    const base = { review_items: [] as unknown[] };
    expect(RH.reviewWaitReason(reviewTask('G', { ...base, attempts: [run()] }), { now: NOW })).toBeNull();
    expect(RH.reviewWaitReason(reviewTask('G', { ...base, attempts: [run({ at: started, sign: 'quiet' })] }), { now: NOW })).toBe('ready, waits for merge');
    expect(RH.reviewWaitReason(reviewTask('G', { ...base, attempts: [run({ at: started, sign: 'quiet', kept: ['lib/G.ts'] })] }), { now: NOW })).toBeNull();
  });
});

describe('AUD-B6-2: an abandoned new-mode round frees its review slot (config reservation TTL)', () => {
  const MIN = 60_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const B = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js') as any;
  const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /** A new-mode fix round resumed 30 min ago whose reserved attempt no agent took; nothing delivered since. */
  const abandoned = (extra: Record<string, unknown> = {}) =>
    reviewTask('N-1', {
      review_items: [],
      report_received: iso(NOW - 90 * MIN),
      resumed: [{ round: 2, reason: 'fix', mode: 'new', time: iso(NOW - 30 * MIN) }],
      attempts: [{ id: 'a2', round: 2, state: 'reserved', reserved: iso(NOW - 30 * MIN) }],
      ...extra,
    });
  const withConfig = (cfg: Record<string, unknown>, fn: () => void) => {
    const file = process.env.QUEUE_CONFIG as string;
    const old = readFileSync(file, 'utf8');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(old), ...cfg }));
    QC.config({ fresh: true });
    B.resetConfig();
    try {
      fn();
    } finally {
      writeFileSync(file, old);
      QC.config({ fresh: true });
      B.resetConfig();
    }
  };

  it('red first: the config TTL (20 min) frees the slot of a reservation 30 min old; the default (30) would keep it', () => {
    withConfig({ attempts: { reservationTtlMin: 20 } }, () => {
      expect(RH.reviewWaitReason(abandoned(), { now: NOW })).toBe('ready, waits for merge');
    });
    withConfig({ attempts: { reservationTtlMin: 60 } }, () => {
      expect(RH.reviewWaitReason(abandoned(), { now: NOW })).toBeNull();
    });
    // The opts may pass the bound directly.
    expect(RH.reviewWaitReason(abandoned(), { now: NOW, ttlMin: 20 })).toBe('ready, waits for merge');
  });

  it('red first: the 120 min ceiling holds only a continue round; a closed new round 30 min ago is not live', () => {
    const closed = abandoned({ attempts: [{ id: 'a2', round: 2, state: 'ended', outcome: 'abandoned', reserved: iso(NOW - 30 * MIN), ended: iso(NOW - 25 * MIN) }] });
    expect(RH.reviewWaitReason(closed, { now: NOW })).toBe('ready, waits for merge');
    // A context round has no mode: its own attempt (same round) marks it a new agent; without one it counts as continue.
    const ctx = { ...closed, resumed: [{ round: 2, reason: 'context', time: iso(NOW - 30 * MIN) }] };
    expect(RH.reviewWaitReason(ctx, { now: NOW })).toBe('ready, waits for merge');
    expect(RH.reviewWaitReason({ ...ctx, attempts: [] }, { now: NOW })).toBeNull();
    const cont = abandoned({ attempts: [], resumed: [{ round: 2, reason: 'fix', mode: 'continue', time: iso(NOW - 30 * MIN) }] });
    expect(RH.reviewWaitReason(cont, { now: NOW })).toBeNull();
  });
});

describe('FAULT-HOLD-1: a fix round taken over with --new-agent is a new agent\'s round', () => {
  const MIN = 60_000;
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts.js') as any;
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/run.mjs') as Promise<any>;
  const continued = { round: 1, reason: 'fix', mode: 'continue', agent: 'old-agent', from: ['done_when'], time: iso(now - 40 * MIN), tip: 'abc1234', signature: 's1' };
  const gone = { at: iso(now), sign: 'quiet' };

  it('takeOverRound: mode new, a fresh time and the old agent as taken_over; any other round is left as it is', async () => {
    const { takeOverRound } = await load();
    expect(takeOverRound({ ...continued }, iso(now))).toEqual({ round: 1, reason: 'fix', mode: 'new', taken_over: 'old-agent', from: ['done_when'], time: iso(now), tip: 'abc1234', signature: 's1' });
    const fresh = { round: 1, reason: 'fix', mode: 'new', time: iso(now - 40 * MIN) };
    expect(takeOverRound({ ...fresh }, iso(now))).toEqual(fresh);
    const context = { round: 1, reason: 'context', time: iso(now - 40 * MIN) };
    expect(takeOverRound({ ...context }, iso(now))).toEqual(context);
  });

  it('the files and the slot are freed when the new agent is gone (the continued round kept both)', async () => {
    const { takeOverRound } = await load();
    const attempts = [{ id: 'a2', round: 1, state: 'running', reserved: iso(now - 40 * MIN), started: iso(now - 39 * MIN), gone }];
    const base = { review_items: [], delivered: iso(now - 90 * MIN), report_received: now - 90 * MIN, attempts };
    const taken = reviewTask('T-1', { ...base, resumed: [takeOverRound({ ...continued }, iso(now - 40 * MIN))] });
    C.setClaimDiffReader(() => ({ key: 'k', files: [] }));
    try {
      expect(C.effectiveClaims(reviewTask('T-1', { ...base, resumed: [continued] }), { now })).toEqual(['lib/T-1.ts']);
      expect(C.effectiveClaims(taken, { now })).toEqual([]);
      // While the new agent lives, the round holds its files and its slot.
      const live = { ...taken, attempts: [{ ...attempts[0], gone: undefined }] };
      expect(C.effectiveClaims(live, { now })).toEqual(['lib/T-1.ts']);
      expect(RH.reviewWaitReason(live, { now })).toBeNull();
    } finally {
      C.setClaimDiffReader(null);
    }
    expect(RH.reviewWaitReason(taken, { now })).toBe('ready, waits for merge');
  });

  it('takenOverAgentDied: only a taken-over round whose own agent died, never one that stopped by itself', async () => {
    const { takenOverAgentDied } = await load();
    const taken = [{ round: 1, reason: 'fix', mode: 'new', taken_over: 'old-agent' }];
    const run = { id: 'a2', round: 1, state: 'running', started: iso(now) };
    expect(takenOverAgentDied(taken, [{ ...run, state: 'ended', outcome: 'interrupted' }], false)).toBe(true);
    expect(takenOverAgentDied(taken, [run], true)).toBe(true);
    expect(takenOverAgentDied(taken, [{ ...run, state: 'ended', outcome: 'stopped' }], false)).toBe(false);
    expect(takenOverAgentDied([{ round: 1, reason: 'fix', mode: 'new' }], [run], true)).toBe(false);
    expect(takenOverAgentDied([...taken, { round: 2, reason: 'fix', mode: 'new' }], [{ ...run, round: 2 }], true)).toBe(false);
    expect(takenOverAgentDied(undefined, undefined, true)).toBe(false);
  });

  it('through the CLI: resume --new-agent records the new agent, and the round after its death is no plateau', () => {
    const fs = require('fs');
    const folder = fs.realpathSync.native(mkdtempSync(join(tmpdir(), 'queue-takeover-')));
    try {
      const repo = join(folder, 'repo');
      const scratch = join(folder, 'scratch');
      for (const d of [repo, scratch, join(folder, 'docs')]) fs.mkdirSync(d);
      const plugin = join(__dirname, '..', '..', '..', '..', 'plugin');
      fs.copyFileSync(join(plugin, 'docs', 'mission-template.md'), join(folder, 'docs', 'mission-template.md'));
      const env: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) env[k] = v;
      const git = (args: string[]) =>
        execFileSync('git', ['-C', repo, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git(['init', '-q', '-b', 'main']);
      writeFileSync(join(repo, 'README.md'), 'start\n');
      git(['add', '--', 'README.md']);
      git(['commit', '-q', '-m', 'start']);
      git(['branch', 'queue/T-1']);
      const configFile = join(folder, 'queue.config.json');
      writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', fixPlateau: true })); // off by default
      Object.assign(env, {
        QUEUE_FOLDER: folder, QUEUE_ROOT: folder, QUEUE_GIT: repo, QUEUE_CONFIG: configFile, QUEUE_WAIT: 'off',
        QUEUE_TIME_LOG: join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: join(folder, 'transcripts'),
      });
      const qFile = join(folder, 'queue.json');
      const old = iso(now - 60 * MIN);
      const t = reviewTask('T-1', {
        worktree: undefined, evidence: undefined, review_items: [], gate_check: undefined, delivered: old, started: old, scratchpad: scratch,
        resumed: [{ ...continued, tip: git(['rev-parse', 'queue/T-1']) }],
        attempts: [{ id: 'a1', client: 'claude', role: 'track', round: 1, state: 'reserved', reserved: iso(now - 41 * MIN) }],
      });
      writeFileSync(qFile, JSON.stringify({ created: old, limits: {}, next_migr: 1000, resolved: [], tasks: [t] }));
      const read = () => JSON.parse(readFileSync(qFile, 'utf8'));
      const resume = () => {
        try {
          return { code: 0, out: execFileSync(process.execPath, [join(plugin, 'scripts', 'orchestrator', 'queue.mjs'), 'resume', 'T-1', '--reason', 'fix', '--new-agent'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
        } catch (e) {
          const x = e as { status: number; stdout: string; stderr: string };
          return { code: x.status, out: `${x.stdout}\n${x.stderr}` };
        }
      };
      const first = resume();
      expect(first.code, first.out).toBe(0);
      const q = read();
      expect(q.tasks[0].resumed).toHaveLength(1);
      expect(q.tasks[0].resumed[0]).toMatchObject({ round: 1, mode: 'new', taken_over: 'old-agent' });
      expect(q.tasks[0].resumed[0].agent).toBeUndefined();
      expect(Date.parse(q.tasks[0].resumed[0].time)).toBeGreaterThanOrEqual(now);
      // The new agent started and was killed with no commit: the next round starts, with no owner question.
      Object.assign(q.tasks[0].attempts.at(-1), { state: 'ended', started: iso(Date.now()), ended: iso(Date.now()), outcome: 'interrupted' });
      writeFileSync(qFile, JSON.stringify(q));
      const next = resume();
      expect(next.out).not.toContain('FIX-ROUND PLATEAU');
      expect(next.code, next.out).toBe(0);
      expect(read().tasks[0].resumed).toMatchObject([{ round: 1, mode: 'new' }, { round: 2, mode: 'new' }]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 120_000);
});
