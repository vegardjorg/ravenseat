// =============================================================
// autonomyHold.test.ts: what waits never locks the queue (GATE-AUTO-HOLD, PL-AUTONOMY-1 step 7, lib/autonomyHold.js).
// Owner 14.12: SETTINGS-CUT-B (an idle merged partial) and CTX-START-1 held their claims for hours while other tasks
// waited, and the orchestrator parked them by hand. Red first: before this step nothing resumed an idle partial.
// PARK-MERGE-1B (owner 16.12): the park, continue, lift and expire rules moved to the one engine, lib/autoUnblock.js;
// their cases are in parkEngine.test.ts and autoUnblock.test.ts. Here: rule 1 and the owner wait reading.
// Pure logic only: the branch diff readers are replaced (no git, no process).
// =============================================================
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { pinHardLocks } from './hardLocks';

// The claim conflicts below are hard (LOCK-SOFT-2).
pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;
const AH = require('../../../../plugin/scripts/orchestrator/lib/autonomyHold') as any;
const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy') as any;

// Real time: conflictPart reads the claim at Date.now(), so the fixtures are relative to it.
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

// An idle merged partial: PARTIAL delivery, merged after it, no agent, nothing open.
const partial = (id: string, extra: Record<string, unknown> = {}) =>
  review(id, { delivered_partial: true, merge_commit: 'abc1234def', t_merge: ago(200), ...extra });

// Waits on track question q1 since `min` minutes.
const asking = (id: string, min: number, extra: Record<string, unknown> = {}) =>
  review(id, { blocks: [{ code: 'track-question', from: ago(min), registered: ['q1'] }], ...extra });

const waiter = (id = 'W1') => task(id, { owned_files: ['lib/shared.ts'] });
const running = (id: string) => task(id, { status: 'running', owned_files: ['lib/shared.ts'], attempts: [{ id: 'a1', state: 'running', reserved: ago(5) }] });

const queueWith = (tasks: any[], extra: Record<string, unknown> = {}) => ({
  tasks,
  resolved: [] as string[],
  question: {} as Record<string, unknown>,
  projects: {},
  limits: { maxConcurrent: 20, maxPerDomain: 5 },
  ...extra,
});

const facts = (extra: Record<string, unknown> = {}) => ({ mode: 'safe', now: NOW, memory: [], slotsFree: 1, ...extra });
const kinds = (acts: any[]) => acts.map((x) => `${x.kind}:${x.taskId}`);

beforeEach(() => {
  // The branch diff cannot be read: a review task holds its full owned_files (fail closed).
  C.setClaimDiffReader(() => null);
  C.setMergedReader(() => null);
});
afterEach(() => {
  C.setClaimDiffReader(null);
  C.setMergedReader(null);
});

describe('switch', () => {
  it('does nothing with autonomy.transitions off', () => {
    expect(AH.decideHold(queueWith([partial('P1')]), facts({ mode: 'off' }))).toEqual([]);
    expect(AH.decideHold(queueWith([partial('P1')]), facts({ mode: 'bogus' }))).toEqual([]);
  });
});

describe('rule 1: resume an idle merged partial', () => {
  it('resumes once with a free slot and free files, and the second pulse is a NOOP', () => {
    const q = queueWith([partial('P1')]);
    const first = AH.decideHold(q, facts());
    expect(kinds(first)).toEqual(['resume:P1']);
    expect(first[0].key).toBe(AU.keyOf('P1', 'abc1234def', 'resume-partial'));
    expect(AH.holdLine(first[0])).toMatch(/^AUTO RESUME P1: .*resume P1 --reason context$/);
    const second = AH.decideHold(q, facts({ memory: [{ idempotency_key: first[0].key, status: 'done' }] }));
    expect(kinds(second)).toEqual(['noop:P1']);
  });

  it('gives no action on a claim conflict and names the holder', () => {
    const acts = AH.decideHold(queueWith([partial('P1'), running('R1')]), facts());
    expect(kinds(acts)).toEqual(['wait:P1']);
    expect(acts[0].with).toBe('R1');
    expect(acts[0].reason).toContain('lib/shared.ts');
    expect(AH.holdLine(acts[0])).toMatch(/^AUTO RESUME WAITS P1:/);
  });

  it('waits for a free slot, and resumes one per free slot', () => {
    expect(kinds(AH.decideHold(queueWith([partial('P1')]), facts({ slotsFree: 0 })))).toEqual(['skip:P1']);
    const two = AH.decideHold(queueWith([partial('P1'), partial('P2', { owned_files: ['lib/p2.ts'] })]), facts({ slotsFree: 1 }));
    expect(kinds(two)).toEqual(['resume:P1', 'skip:P2']);
  });

  it('never resumes a partial that waits on the owner, is held, busy or has a live agent', () => {
    const asked = partial('P1', { blocks: [{ code: 'owner-question', from: ago(60), registered: ['q9'] }] });
    expect(kinds(AH.decideHold(queueWith([asked]), facts()))).toEqual(['skip:P1']);
    expect(AH.decideHold(queueWith([partial('P1')]), facts({ busy: ['P1'] }))).toEqual([]);
    expect(AH.decideHold(queueWith([partial('P1')]), facts({ heldIds: ['P1'] }))).toEqual([]);
    const live = partial('P1', { attempts: [{ id: 'a2', state: 'running', reserved: ago(2) }] });
    expect(AH.decideHold(queueWith([live]), facts())).toEqual([]);
  });
});

describe('PARK-MERGE-1B: no park, continue, lift or expire here', () => {
  it('decides nothing for an owner wait over 30 min that blocks a waiting task, nor for an old keyed autonomy park', () => {
    expect(AH.decideHold(queueWith([asking('A1', 45), waiter()]), facts())).toEqual([]);
    const legacy = review('A1', { parked: { by: AH.AUTONOMY_BY, at: ago(90), key: 'auto-park:A1:q1', wait_on: ['q1'], to: ago(-5) } });
    expect(AH.decideHold(queueWith([legacy, running('R1')], { resolved: ['q1'] }), facts())).toEqual([]);
    expect(AH.applyHold).toBeUndefined();
    expect(AH.holdLine({ kind: 'park', taskId: 'A1' })).toBeNull();
  });
});

describe('ownerWaits: the start autoUnblock.js parkGuard times (AUTO-UNBLOCK-2)', () => {
  it('reads a block from its `from`, and a card from the added_at the registry stamps', () => {
    expect(AH.OWNER_WAIT_MIN).toBe(30);
    const w = AH.ownerWaits(asking('A1', 45));
    expect(w.map((x: any) => x.id)).toEqual(['q1']);
    expect(w[0].since).toBe(Date.parse(ago(45)));
    const card = AH.ownerWaits(review('A1', { waiting_on: ['q2'] }), { question: { q2: { added_at: ago(50) } } });
    expect(card).toEqual([{ id: 'q2', since: Date.parse(ago(50)) }]);
    expect(Number.isNaN(AH.ownerWaits(review('A1', { waiting_on: ['q2'] }))[0].since)).toBe(true);
    expect(AH.ownerWaits(asking('A1', 45), { resolved: new Set(['q1']) })).toEqual([]);
  });
});

describe('the state kinds', () => {
  it('names the step 7 entries', () => {
    expect(AU.entryFor({ kind: 'resume', key: 'k', taskId: 'P1', headSha: 'abc' }, { now: NOW }).kind).toBe('auto-resume-partial');
  });
});
