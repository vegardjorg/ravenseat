// =============================================================
// parkEngine.test.ts: the park engine's doors (PARK-MERGE-1A, plans park-engine-merge 2026-12-16).
//
// Why: `parked.by` 'auto-unblock' and the legacy 'autonomy' mark a park the queue made itself (conflicts.js isAutoPark),
// which merge, resume and the pulse take back with no hand step. Before: park(), edit-many (and the board), and resolve
// on a checkpoint or triage question copied any `--by`, so a hand step could mint an auto park; a legacy keyed autonomy
// park whose proof key rolled out of auto-transitions.json was never continued by autoUnblock (it matched only
// 'auto-unblock'); an answered fix-cap park stayed parked; a hand continue of an auto park was parked again by the next
// pulse; and the board's continue of a review task cleared the park with no claim check (two tasks on one file).
// Pure logic: the branch diff reader is replaced, so no git and no process starts.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { pinHardLocks } from './hardLocks';

// The parks below exist because one task's file claim blocks another: that is the hard lock (LOCK-SOFT-2).
pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;
const AU = require('../../../../plugin/scripts/orchestrator/lib/autoUnblock') as any;
const CP = require('../../../../plugin/scripts/orchestrator/lib/checkpoint') as any;
const TR = require('../../../../plugin/scripts/orchestrator/lib/queueTriage') as any;

const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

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

// A delivered review task whose agent has ended (no live attempt), holding lib/shared.ts.
const review = (id: string, extra: Record<string, unknown> = {}) =>
  task(id, {
    status: 'review',
    branch: `queue/${id}`,
    owned_files: ['lib/shared.ts', `lib/${id}.ts`],
    delivered: ago(300),
    attempts: [{ id: 'a1', state: 'ended', reserved: ago(400), outcome: 'delivered' }],
    ...extra,
  });

const waiter = (id = 'W1') => task(id, { owned_files: ['lib/shared.ts'] });

// Every owner card gets a start an hour ago, so the owner wait is past OWNER_WAIT_MIN.
const queueWith = (tasks: any[], extra: Record<string, any> = {}) => {
  const question: Record<string, any> = { ...(extra.question ?? {}) };
  for (const o of tasks)
    for (const id of [...(o.waiting_on ?? []), ...(o.merge_waiting_on ?? [])])
      if (!question[id]) question[id] = { type: 'question', text: 'x' };
  for (const [id, card] of Object.entries(question)) if (card && !card.time) question[id] = { ...card, time: ago(60) };
  return { tasks, resolved: [] as string[], projects: { app: { title: 'App', prefixes: ['A'] } }, limits: { maxConcurrent: 20, maxPerDomain: 5 }, ...extra, question };
};

const noDiff = () => [];
const stepAt = (q: any, now = NOW) => AU.step(q, { unmerged: noDiff, now });
const byId = (q: any, id: string) => q.tasks.find((o: any) => o.id === id);

afterEach(() => {
  C.setClaimDiffReader(null);
  C.setMergedReader(null);
});
const readers = () => {
  C.setClaimDiffReader(() => null);
  C.setMergedReader(() => null);
};

const RESERVED = ['auto-unblock', 'AUTO-UNBLOCK', ' Auto-Unblock ', 'autonomy', '  AutoNomy', 'auto unblock', 'auto_unblock'];

describe('(a) the reserved parked.by names are refused on every hand write path', () => {
  it('park() refuses them in any case and with spaces, and parks nothing', () => {
    for (const by of RESERVED) {
      const q = queueWith([task('A')]);
      const r = L.park(q, ['A'], { by });
      expect(r.error.join(' ')).toMatch(/reserved for the queue's own auto park/);
      expect(byId(q, 'A').parked).toBeUndefined();
    }
  });

  it('park() still parks with an ordinary name', () => {
    const q = queueWith([task('A')]);
    expect(L.park(q, ['A'], { by: 'owner' }).error).toEqual([]);
    expect(byId(q, 'A').parked.by).toBe('owner');
    expect(C.isAutoPark(byId(q, 'A'))).toBe(false);
  });

  it('a held review task cannot be minted an auto park by park() either', () => {
    const q = queueWith([review('R')]);
    expect(L.park(q, ['R'], { by: 'auto-unblock' }).error.length).toBeGreaterThan(0);
    expect(byId(q, 'R').parked).toBeUndefined();
  });

  it('edit-many (and the board, which sends edit-many) refuses them for parked true and { reason, to }', () => {
    for (const by of RESERVED)
      for (const parked of [true, { reason: 'x' }]) {
        const q = queueWith([task('A')]);
        const r = L.editMany(q, [{ id: 'A', parked }], { by, now: ago(0) });
        expect(r.error.join(' ')).toMatch(/A: parked: .*reserved/);
        expect(byId(q, 'A').parked).toBeUndefined();
      }
    expect(L.parkedValue(true, { by: 'AUTONOMY', now: ago(0) }).error).toMatch(/reserved/);
    expect(L.parkedValue(true, { by: 'owner', now: ago(0) }).val.by).toBe('owner');
  });

  it('resolve --by auto-unblock on a checkpoint Stop or Adjust does not mint an auto park', () => {
    for (const answer of ['Stop', 'Adjust']) {
      const q = queueWith([task('B', { waiting_on: ['CP-PL-1'] })], {
        question: { 'CP-PL-1': { type: 'question', text: 'Go on?', after: ['A'] } },
      });
      const r = CP.ownerChoice(q, 'CP-PL-1', answer, { by: ' Auto-Unblock', now: ago(0) });
      expect(r.error).toMatch(/reserved/);
      expect(byId(q, 'B').parked).toBeUndefined();
      expect(C.isAutoPark(byId(q, 'B'))).toBe(false);
    }
  });

  it('resolve --by autonomy on a triage Rewrite does not mint an auto park', () => {
    const q = queueWith([task('T', { triage: { verdict: 'adjust', at: ago(10), question: 'TRI-T' } })]);
    const r = TR.ownerChoice(q, 'TRI-T', 'Rewrite', { by: 'autonomy', now: ago(0) });
    expect(r.error).toMatch(/reserved/);
    expect(byId(q, 'T').parked).toBeUndefined();
  });
});

describe('(b) a legacy keyed autonomy park with no state entry is continued once answered', () => {
  const legacy = (extra: Record<string, unknown> = {}) =>
    review('R', {
      waiting_on: ['oq-1'],
      parked: { by: 'autonomy', at: ago(120), reason: 'waits on oq-1', wait_on: ['oq-1'], key: 'k-gone', ...extra },
    });

  it('not before the answer; on resolve (continuePlan) once answered', () => {
    readers();
    const q = queueWith([legacy()]);
    expect(AU.continuePlan(q, { now: ago(0) }).continued).toEqual([]);
    expect(byId(q, 'R').parked).toBeTruthy();
    q.resolved.push('oq-1');
    expect(AU.continuePlan(q, { now: ago(0) }).continued).toEqual(['R']);
    expect(byId(q, 'R').parked).toBeUndefined();
  });

  it('on the pulse (step) once answered', () => {
    readers();
    const q = queueWith([legacy()]);
    q.resolved.push('oq-1');
    const r = stepAt(q);
    expect(byId(q, 'R').parked).toBeUndefined();
    expect(r.lines.join('\n')).toMatch(/AUTO-CONTINUE R/);
  });

  it('a recorded question id that is still open keeps it; one without a key is an owner park and stays', () => {
    readers();
    const q1 = queueWith([legacy({ wait_on: ['oq-1', 'oq-2'] })]);
    q1.resolved.push('oq-1');
    expect(AU.continuePlan(q1, { now: ago(0) }).continued).toEqual([]);
    const q2 = queueWith([legacy({ key: undefined })]);
    q2.resolved.push('oq-1');
    expect(AU.continuePlan(q2, { now: ago(0) }).continued).toEqual([]);
    expect(byId(q2, 'R').parked.by).toBe('autonomy');
  });
});

describe('(c) an answered fix-cap park continues', () => {
  it('kind fix-cap: parked while the cap question is open, continued once it is answered', () => {
    readers();
    const q = queueWith([
      review('F', {
        waiting_on: ['F.fixcap2'],
        parked: { by: 'auto-unblock', at: ago(60), reason: 'x', wait_on: ['F.fixcap2'], wait_kind: 'fix-cap' },
      }),
    ]);
    expect(AU.continuePlan(q, { now: ago(0) }).continued).toEqual([]);
    q.resolved.push('F.fixcap2');
    expect(AU.continuePlan(q, { now: ago(0) }).continued).toEqual(['F']);
    expect(byId(q, 'F').parked).toBeUndefined();
  });
});

describe('(d) a hand continue of an auto park is not parked again while the same wait is open', () => {
  const parkedR = (atMin: number, extra: Record<string, unknown> = {}) =>
    review('R', {
      waiting_on: ['oq-1'],
      parked: { by: 'auto-unblock', at: ago(atMin), reason: 'x', wait_on: ['oq-1'], wait_kind: 'owner' },
      ...extra,
    });

  it('the next step leaves it alone and names it in one AUTO-PARK SKIPPED line', () => {
    readers();
    const q = queueWith([parkedR(50), waiter()]);
    expect(L.continue(q, ['R'], { by: 'owner', byHand: true, now: ago(20) }).still).toEqual(['R']);
    expect(byId(q, 'R').auto_park_skip).toMatchObject({ kind: 'owner', ids: ['oq-1'] });
    const r = stepAt(q);
    expect(byId(q, 'R').parked).toBeUndefined();
    expect(r.lines).toContainEqual(expect.stringMatching(/^AUTO-PARK SKIPPED R: .*lib\/shared\.ts.*W1/));
    // The waiter's blocker line and the owner's card stay.
    expect(L.blockers(byId(q, 'W1'), q.tasks, q.resolved)).toEqual(['file lib/shared.ts is owned by R']);
    expect(q.question['oq-1']).toBeTruthy();
  });

  it('the engines\' own continue (no byHand) stamps no skip', () => {
    readers();
    const q = queueWith([parkedR(50)]);
    L.continue(q, ['R'], { by: 'orchestrator', now: ago(20) });
    expect(byId(q, 'R').auto_park_skip).toBeUndefined();
  });

  it('it is parked again when the wait changes', () => {
    readers();
    const q = queueWith([parkedR(50), waiter()], { question: { 'oq-2': { type: 'question', text: 'y' } } });
    L.continue(q, ['R'], { by: 'owner', byHand: true, now: ago(20) });
    byId(q, 'R').waiting_on.push('oq-2');
    stepAt(q);
    expect(byId(q, 'R').parked).toMatchObject({ by: 'auto-unblock' });
    expect(byId(q, 'R').auto_park_skip).toBeUndefined();
  });

  it('it is parked again after a new resume', () => {
    readers();
    const q = queueWith([parkedR(50), waiter()]);
    L.continue(q, ['R'], { by: 'owner', byHand: true, now: ago(20) });
    byId(q, 'R').resumed = [{ time: ago(10), mode: 'fresh' }];
    stepAt(q);
    expect(byId(q, 'R').parked).toMatchObject({ by: 'auto-unblock' });
  });

  it('it is parked again 24 h after the continue', () => {
    readers();
    const q = queueWith([parkedR(26 * 60), waiter()]);
    L.continue(q, ['R'], { by: 'owner', byHand: true, now: ago(25 * 60) });
    stepAt(q);
    expect(byId(q, 'R').parked).toMatchObject({ by: 'auto-unblock' });
  });

  it('the board / edit-many continue stamps the skip too', () => {
    readers();
    const q = queueWith([parkedR(50), waiter()]);
    expect(L.editMany(q, [{ id: 'R', parked: null }], { by: 'owner', now: ago(20) }).error).toEqual([]);
    expect(byId(q, 'R').auto_park_skip).toMatchObject({ kind: 'owner' });
    stepAt(q);
    expect(byId(q, 'R').parked).toBeUndefined();
  });
});

describe('(e) the board continue of a review task checks the claim', () => {
  const held = () => review('R', { parked: { by: 'owner', at: ago(60) } });
  const holder = () => task('X', { status: 'running', owned_files: ['lib/shared.ts'], started: ago(30) });

  it('a file held elsewhere gives parked.reclaim and a WAITS line, never two owners', () => {
    readers();
    const q = queueWith([held(), holder()]);
    const r = L.editMany(q, [{ id: 'R', parked: null }], { by: 'owner', now: ago(0) });
    expect(r.error).toEqual([]);
    const o = byId(q, 'R');
    expect(o.parked).toBeTruthy();
    expect(o.parked.reclaim).toMatchObject({ with: 'X' });
    expect(C.releasedNow(o, NOW)).toBe(true);
    expect(r.warnings).toContainEqual(expect.stringMatching(/^WAITS R: /));
    expect(r.changes).toContainEqual(expect.objectContaining({ id: 'R', field: 'parked' }));
  });

  it('a free file: the park goes, with the re-entry marker', () => {
    readers();
    const q = queueWith([held()]);
    expect(L.editMany(q, [{ id: 'R', parked: null }], { by: 'owner', now: ago(0) }).error).toEqual([]);
    expect(byId(q, 'R').parked).toBeUndefined();
    expect(byId(q, 'R').reentry).toBeTruthy();
  });

  it('a dry run changes nothing', () => {
    readers();
    const q = queueWith([held(), holder()]);
    L.editMany(q, [{ id: 'R', parked: null }], { by: 'owner', now: ago(0), dry: true });
    expect(byId(q, 'R').parked).toEqual({ by: 'owner', at: expect.any(String) });
  });
});
