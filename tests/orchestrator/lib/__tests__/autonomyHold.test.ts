// =============================================================
// autonomyHold.test.ts: what waits never locks the queue (GATE-AUTO-HOLD, PL-AUTONOMY-1 step 7, lib/autonomyHold.js).
// Owner 14.12: SETTINGS-CUT-B (an idle merged partial) and CTX-START-1 held their claims for hours while other tasks
// waited, and the orchestrator parked them by hand. Red first: before this step nothing resumed an idle partial, parked
// an owner wait older than 30 min or extended a hold whose file another task held.
// Pure logic only: the branch diff readers are replaced and the unmerged diff comes in as a fact (no git, no process).
// =============================================================
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { pinHardLocks } from './hardLocks';

// The holds below free files that block a waiting task: the hard lock (LOCK-SOFT-2).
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

const facts = (extra: Record<string, unknown> = {}) => ({ mode: 'safe', now: NOW, memory: [], slotsFree: 1, unmerged: () => [], ...extra });
const kinds = (acts: any[]) => acts.map((x) => `${x.kind}:${x.taskId}`);
const byId = (q: any, id: string) => q.tasks.find((o: any) => o.id === id);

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
    const second = AH.decideHold(q, facts({ memory: [{ idempotency_key: first[0].key, status: 'done' }] }));
    expect(kinds(second)).toEqual(['noop:P1']);
  });

  it('gives no action on a claim conflict and names the holder', () => {
    const acts = AH.decideHold(queueWith([partial('P1'), running('R1')]), facts());
    expect(kinds(acts)).toEqual(['wait:P1']);
    expect(acts[0].with).toBe('R1');
    expect(acts[0].reason).toContain('lib/shared.ts');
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

describe('rule 2: park a review task that waits on the owner', () => {
  it('parks an owner wait over 30 min that blocks a waiting task by its files only', () => {
    const q = queueWith([asking('A1', 45), waiter('W1')]);
    const acts = AH.decideHold(q, facts());
    expect(kinds(acts)).toEqual(['park:A1']);
    expect(acts[0]).toMatchObject({ key: AU.keyOf('A1', 'q1', 'park'), reason: 'waits on q1', blocked: ['W1'], waitOn: ['q1'] });
    const r = AH.applyHold(q, acts, { now: new Date(NOW).toISOString() });
    expect(r.done.map((x: any) => x.kind)).toEqual(['park']);
    expect(byId(q, 'A1').parked).toMatchObject({ by: AH.AUTONOMY_BY, reason: 'waits on q1', wait_on: ['q1'] });
    // PARK-RELEASE-1: its claims are released, so the waiting task is free.
    expect(C.releasedNow(byId(q, 'A1'))).toBe(true);
    expect(C.blockers(byId(q, 'W1'), q.tasks, q.resolved)).toEqual([]);
  });

  it('parks on an unanswered merge-hold card with an open merge-hold block', () => {
    const t = review('A1', { merge_waiting_on: ['hold-1'], blocks: [{ code: 'merge-hold', from: ago(90) }] });
    const acts = AH.decideHold(queueWith([t, waiter()]), facts());
    expect(kinds(acts)).toEqual(['park:A1']);
  });

  it('does not park when its branch has unmerged changes to the contested file', () => {
    const acts = AH.decideHold(queueWith([asking('A1', 45), waiter('W1')]), facts({ unmerged: () => ['lib/shared.ts'] }));
    expect(kinds(acts)).toEqual(['hold:A1']);
    expect(acts[0].reason).toContain('unmerged changes to lib/shared.ts');
    expect(acts[0].reason).toContain('W1');
  });

  it('holds when the branch diff cannot be read (fail closed), and parks when only other files changed', () => {
    expect(kinds(AH.decideHold(queueWith([asking('A1', 45), waiter()]), facts({ unmerged: () => null })))).toEqual(['hold:A1']);
    expect(kinds(AH.decideHold(queueWith([asking('A1', 45), waiter()]), facts({ unmerged: () => ['lib/A1.ts'] })))).toEqual(['park:A1']);
  });

  it('AUTO-UNBLOCK-2: rule 2 and auto-unblock share parkGuard; a card is timed by the added_at the registry stamps', () => {
    const AUB = require('../../../../plugin/scripts/orchestrator/lib/autoUnblock') as any;
    const q = (min: number) => queueWith([review('A1', { waiting_on: ['q2'] }), waiter()], { question: { q2: { type: 'question', text: 'x', added_at: ago(min) } } });
    expect(AH.decideHold(q(10), facts())).toEqual([]);
    expect(kinds(AH.decideHold(q(45), facts()))).toEqual(['park:A1']);
    // The hold reason is the shared guard's own text, word for word.
    const hit = q(45);
    const g = AUB.parkGuard(byId(hit, 'A1'), [byId(hit, 'W1')], { now: NOW, resolved: [], question: hit.question, unmerged: () => ['lib/shared.ts'] });
    expect(g.code).toBe('contested');
    const acts = AH.decideHold(hit, facts({ unmerged: () => ['lib/shared.ts'] }));
    expect(acts).toEqual([{ kind: 'hold', taskId: 'A1', reason: g.reason }]);
    // A handled key is a NOOP before the diff is read (no git for a wait already parked once).
    let reads = 0;
    const key = AU.keyOf('A1', 'q2', 'park');
    const noop = AH.decideHold(q(45), facts({ memory: [{ idempotency_key: key, status: 'done' }], unmerged: () => { reads++; return []; } }));
    expect(kinds(noop)).toEqual(['noop:A1']);
    expect(reads).toBe(0);
  });

  it('gives no action on a short wait, an unrecorded start, or with nothing blocked', () => {
    expect(AH.decideHold(queueWith([asking('A1', 10), waiter()]), facts())).toEqual([]);
    const noStart = review('A1', { waiting_on: ['q2'] });
    expect(AH.decideHold(queueWith([noStart, waiter()]), facts())).toEqual([]);
    expect(AH.decideHold(queueWith([asking('A1', 45)]), facts())).toEqual([]);
    // Blocked by two tasks: not "only by this task's files".
    expect(AH.decideHold(queueWith([asking('A1', 45), running('R1'), waiter()]), facts())).toEqual([]);
  });

  it('never parks a running task, a live round or a running reviewer', () => {
    const live = asking('A1', 45, { attempts: [{ id: 'a2', state: 'running', reserved: ago(3) }] });
    expect(AH.decideHold(queueWith([live, waiter()]), facts())).toEqual([]);
    const round = asking('A1', 45, { resumed: [{ reason: 'fix', round: 1, mode: 'continue', time: ago(2) }] });
    expect(AH.decideHold(queueWith([round, waiter()]), facts())).toEqual([]);
    const reviewed = asking('A1', 45, { review_package: 'pkg', review_reviewers: ['reviewer'], review_at: ago(20) });
    const rows = [{ agent_id: 'r-1', agent_type: 'reviewer', time: ago(10), event: 'start', track: 'A1' }];
    expect(AH.decideHold(queueWith([reviewed, waiter()]), facts({ reviewRows: rows }))).toEqual([]);
  });

  it('parks a key once: after the owner continued it by hand the same wait is a NOOP', () => {
    const key = AU.keyOf('A1', 'q1', 'park');
    expect(kinds(AH.decideHold(queueWith([asking('A1', 45), waiter()]), facts({ memory: [{ idempotency_key: key }] })))).toEqual(['noop:A1']);
  });
});

describe('rule 3: continue on the answer', () => {
  const PARK_KEY = AU.keyOf('A1', 'q1', 'park');
  const parkedBy = (by: string) =>
    asking('A1', 120, { parked: { by, at: ago(60), reason: 'waits on q1', wait_on: ['q1'], key: PARK_KEY } });
  // The proof rule 3 reads: the auto-park entry the executor wrote for this park (cicd-RV31).
  const parkEntry = AU.entryFor({ kind: 'park', key: PARK_KEY, taskId: 'A1', headSha: 'q1' }, { now: NOW });
  const pfacts = (extra: Record<string, unknown> = {}) => facts({ memory: [parkEntry], ...extra });

  it('continues an autonomy park once every question is resolved, and only once', () => {
    const q = queueWith([parkedBy(AH.AUTONOMY_BY), waiter()], { resolved: ['q1'] });
    const acts = AH.decideHold(q, pfacts());
    expect(kinds(acts)).toEqual(['continue:A1']);
    const r = AH.applyHold(q, acts, { now: new Date(NOW).toISOString() });
    expect(r.done.map((x: any) => x.kind)).toEqual(['continue']);
    expect(byId(q, 'A1').parked).toBeUndefined();
    const again = AH.decideHold(queueWith([parkedBy(AH.AUTONOMY_BY)], { resolved: ['q1'] }), pfacts({ memory: [parkEntry, { idempotency_key: acts[0].key }] }));
    expect(kinds(again)).toEqual(['noop:A1']);
  });

  it('the park rule 2 makes carries its key, the proof rule 3 reads back', () => {
    const q = queueWith([asking('A1', 45), waiter('W1')]);
    const acts = AH.decideHold(q, facts());
    AH.applyHold(q, acts, { now: new Date(NOW).toISOString() });
    expect(byId(q, 'A1').parked.key).toBe(PARK_KEY);
  });

  it('never continues a forged park: parked.by autonomy without its state entry is an unproven line (security L1)', () => {
    for (const memory of [[], [{ ...parkEntry, task_id: 'OTHER' }], [{ ...parkEntry, kind: 'auto-receive' }]]) {
      const q = queueWith([parkedBy(AH.AUTONOMY_BY)], { resolved: ['q1'] });
      const acts = AH.decideHold(q, facts({ memory }));
      expect(kinds(acts)).toEqual(['unproven:A1']);
      expect(AH.applyHold(q, acts).done).toEqual([]);
      expect(AH.holdLine(acts[0])).toMatch(/not continued by itself/);
    }
    // A forged park resumed after it is not lifted either.
    const t = parkedBy(AH.AUTONOMY_BY);
    (t as any).resumed = [{ reason: 'context', round: 2, time: ago(1) }];
    expect(AH.decideHold(queueWith([t]), facts())).toEqual([]);
  });

  it('leaves a held or busy park alone: a receive or merge that runs is never touched (security L2)', () => {
    const q = queueWith([parkedBy(AH.AUTONOMY_BY)], { resolved: ['q1'] });
    expect(AH.decideHold(q, pfacts({ busy: ['A1'] }))).toEqual([]);
    expect(AH.decideHold(q, pfacts({ heldIds: ['A1'] }))).toEqual([]);
  });

  it('keeps waiting while a question is open', () => {
    expect(AH.decideHold(queueWith([parkedBy(AH.AUTONOMY_BY)]), pfacts())).toEqual([]);
  });

  it('never continues a park by the owner or the orchestrator', () => {
    for (const by of ['owner', 'orchestrator', 'auto-unblock']) {
      const q = queueWith([parkedBy(by)], { resolved: ['q1'] });
      expect(AH.decideHold(q, facts())).toEqual([]);
      expect(AH.applyHold(q, [{ kind: 'continue', taskId: 'A1', key: 'k' }]).done).toEqual([]);
      expect(byId(q, 'A1').parked.by).toBe(by);
    }
  });

  it('waits to reclaim when another task took a file meanwhile (never steals)', () => {
    const q = queueWith([parkedBy(AH.AUTONOMY_BY), running('R1')], { resolved: ['q1'] });
    const acts = AH.decideHold(q, pfacts());
    const r = AH.applyHold(q, acts, { now: new Date(NOW).toISOString() });
    expect(r.waits.map((w: any) => w.with)).toEqual(['R1']);
    expect(byId(q, 'A1').parked.reclaim).toMatchObject({ with: 'R1' });
    expect(AH.holdLine(acts[0], { waits: r.waits })).toContain('AUTO CONTINUE WAITS A1');
  });

  it('lifts an autonomy park once the task was resumed after it', () => {
    const t = parkedBy(AH.AUTONOMY_BY);
    (t as any).resumed = [{ reason: 'context', round: 2, time: ago(1) }];
    const q = queueWith([t]);
    const acts = AH.decideHold(q, pfacts());
    expect(kinds(acts)).toEqual(['lift:A1']);
    AH.applyHold(q, acts);
    expect(byId(q, 'A1').parked).toBeUndefined();
  });
});

describe('rule 4: a hold whose end comes while its file is held elsewhere', () => {
  const held = (toMin: number) => review('H1', { parked: { by: 'owner', at: ago(300), to: new Date(NOW + toMin * 60_000).toISOString() } });

  it('is extended while another active task owns one of its files', () => {
    const q = queueWith([held(-1), running('R1')]);
    const acts = AH.decideHold(q, facts());
    expect(kinds(acts)).toEqual(['expire:H1']);
    expect(acts[0].with).toBe('R1');
    AH.applyHold(q, acts);
    expect(Date.parse(byId(q, 'H1').parked.to)).toBeGreaterThan(NOW);
    expect(C.releasedNow(byId(q, 'H1'))).toBe(true);
  });

  it('ends as today when its files are free, and is not touched while far from its end', () => {
    expect(AH.decideHold(queueWith([held(-1)]), facts())).toEqual([]);
    expect(AH.decideHold(queueWith([held(120), running('R1')]), facts())).toEqual([]);
  });

  it('the 10 min lookahead: a `to` within it is extended, one just past it is not yet (cicd-RV31 gap L1)', () => {
    expect(AH.EXPIRE_LOOKAHEAD_MS).toBe(10 * 60_000);
    expect(kinds(AH.decideHold(queueWith([held(5), running('R1')]), facts()))).toEqual(['expire:H1']);
    expect(kinds(AH.decideHold(queueWith([held(9.9), running('R1')]), facts()))).toEqual(['expire:H1']);
    expect(AH.decideHold(queueWith([held(10.5), running('R1')]), facts())).toEqual([]);
  });

  it('the same `to` again is a NOOP; the extended `to` is a new key (cicd-RV31 gap L1)', () => {
    const q = queueWith([held(-1), running('R1')]);
    const [first] = AH.decideHold(q, facts());
    const memory = [{ ...AU.entryFor(first, { now: NOW }), status: 'done' }];
    expect(kinds(AH.decideHold(queueWith([held(-1), running('R1')]), facts({ memory })))).toEqual(['noop:H1']);
    AH.applyHold(q, [first]);
    // After the extension the hold ends 30 min later: far from its end now, so nothing until that `to` comes near.
    expect(AH.decideHold(q, facts({ memory }))).toEqual([]);
    const later = AH.decideHold(q, facts({ memory, now: NOW + 25 * 60_000 }));
    expect(kinds(later)).toEqual(['expire:H1']);
    expect(later[0].key).not.toBe(first.key);
  });

  it('never extends the hold of a held or busy task (security L2)', () => {
    expect(AH.decideHold(queueWith([held(-1), running('R1')]), facts({ busy: ['H1'] }))).toEqual([]);
    expect(AH.decideHold(queueWith([held(-1), running('R1')]), facts({ heldIds: ['H1'] }))).toEqual([]);
  });
});

describe('the state kinds', () => {
  it('names the step 7 entries', () => {
    const e = AU.entryFor({ kind: 'park', key: 'park:A1:q1', taskId: 'A1', headSha: 'q1' }, { now: NOW });
    expect(e.kind).toBe('auto-park');
    expect(AU.entryFor({ kind: 'resume', key: 'k', taskId: 'P1', headSha: 'abc' }, { now: NOW }).kind).toBe('auto-resume-partial');
  });
});

describe('AUTO-PARK-2: a continue that went ahead under soft locks', () => {
  it('says continued with a SOFT LOCK note, not that it stays parked', () => {
    const act = { kind: 'continue', taskId: 'A1', headSha: 'q1' };
    const soft = [{ id: 'A1', with: 'R1', text: 'file lib/s.ts is owned by R1', soft: true }];
    expect(AH.holdLine(act, { waits: soft })).toMatch(/^AUTO CONTINUE A1: answered \(q1\); continued.*SOFT LOCK: file lib\/s\.ts is owned by R1/);
    const hard = [{ id: 'A1', with: 'R1', text: 'file lib/s.ts is owned by R1' }];
    expect(AH.holdLine(act, { waits: hard })).toMatch(/^AUTO CONTINUE WAITS A1:/);
  });
});
