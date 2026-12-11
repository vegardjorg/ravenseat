// =============================================================
// reviewHold.test.ts: a task held in review (lib/logic/reviewHold.js, and park/continue in lib/logic/focus.js).
// REVIEW-HOLD-1 (owner 10.12): 14 tasks sat in review against maxReview 13 and none could merge, so a review task can now
// be set aside with `ravenseat park` (the parked field, status stays review) and taken back with `ravenseat continue`.
// Red first: 13 review tasks block a start, one is held, the start is allowed; and a held task is not merged by a batch.
// The selectNext and batchMerge checks run once the wiring (guards.js spaceUse, batchMerge.js eligibility and
// mergeReady) is applied; before that the same rule is checked on the pure functions the wiring calls.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RH = require('../logic/reviewHold.js') as any;
const L = require('../queueLogic') as any;
const BM = require('../batchMerge.js') as any;

const NOW_ISO = '2026-12-11T08:00:00.000Z';
const NOW = Date.parse(NOW_ISO);

const wired = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8').includes('reviewHold.js');
const guardsWired = wired('logic/guards.js');
const batchWired = wired('batchMerge.js');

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

  it.runIf(guardsWired)('selectNext: 13 in review block the start; one held, the start is allowed', () => {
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

  it.runIf(batchWired)('batchMerge eligibility and mergeReady refuse a held task', () => {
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
    expect(queue.tasks[0]).toEqual(before);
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

describe('queue.mjs park and continue on a task in review (against a copy)', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', 'queue.mjs');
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
    const queue = queueWith([reviewTask('R-1'), reviewTask('R-2'), task('W-1')]);
    writeFileSync(join(folder, 'queue.json'), JSON.stringify({ ...queue, next_migr: 1000 }, null, 2));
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
