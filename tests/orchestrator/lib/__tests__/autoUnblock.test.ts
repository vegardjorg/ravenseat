// =============================================================
// autoUnblock.test.ts: a review task that waits on the owner never holds files others need (AUTO-UNBLOCK-1,
// lib/autoUnblock.js; lib/logic/conflicts.js idlePartial, staleRunning, liveAttempt, autoParkResumed).
// Owner 15.12: KS-S9 sat on a track question from 23:36 to 03:39 and kept its files; an away-mode merge stop (JAM-7)
// kept its task's claim, so overlapping tracks waited all night. Red first: before the fix the waiting task stayed
// blocked (no park, no continue), an idle merged partial with a deferred LOW, open wiring, an owner question or a stop
// after its merge commit kept its files, and a running attempt left by a crash held the full claim forever.
// Pure logic only: the branch diff and merged-in-base readers are replaced, so no git and no process starts.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { pinHardLocks } from './hardLocks';

// The parks below exist because one task's file claim blocks another: that is the hard lock (LOCK-SOFT-2).
pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;
const AU = require('../../../../plugin/scripts/orchestrator/lib/autoUnblock') as any;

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

const waiter = (id = 'W1') => task(id, { owned_files: ['lib/shared.ts'] });

// AUTO-UNBLOCK-2: a park needs an owner wait over 30 min with a recorded start, so every owner card in these fixtures
// (waiting_on, merge_waiting_on and the given question cards) gets `time` an hour ago unless it names its own. Pass
// `{ timed: false }` for a queue whose cards record no start.
const WAIT_START = ago(60);
const queueWith = (tasks: any[], { timed = true, ...extra }: Record<string, any> = {}) => {
  const question: Record<string, any> = { ...(extra.question ?? {}) };
  if (timed) {
    for (const o of tasks)
      for (const id of [...(o.waiting_on ?? []), ...(o.merge_waiting_on ?? [])])
        if (!question[id]) question[id] = { type: 'question', text: 'x' };
    for (const [id, card] of Object.entries(question)) if (card && !card.time) question[id] = { ...card, time: WAIT_START };
  }
  return {
    tasks,
    resolved: [] as string[],
    projects: {},
    limits: { maxConcurrent: 20, maxPerDomain: 5 },
    ...extra,
    question,
  };
};

// AUTO-UNBLOCK-2: the branch diff reader is a fact; by default the branch changes no contested file.
const noDiff = () => [];
const stepF = (q: any, facts: Record<string, unknown> = {}) => AU.step(q, { unmerged: noDiff, ...facts });
const planF = (q: any, facts: Record<string, unknown> = {}) => AU.parkPlan(q, { unmerged: noDiff, ...facts });

const byId = (q: any, id: string) => q.tasks.find((o: any) => o.id === id);

afterEach(() => {
  C.setClaimDiffReader(null);
  C.setMergedReader(null);
});

/** The claim readers: the branch diff cannot be read (full claim, fail closed), and merged-in-base answers `merged`. */
function readers(merged: boolean | null = null) {
  C.setClaimDiffReader(() => null);
  C.setMergedReader(() => merged);
}

describe('item 1: a review task waiting on the owner is parked when its claim blocks a waiting task', () => {
  it('the case KS-S9: a merge hold question; the waiter is blocked before the step and free after it', () => {
    readers();
    const q = queueWith([review('KS-S9', { merge_waiting_on: ['hold-ks-s9'] }), waiter()], {
      question: { 'hold-ks-s9': { type: 'question', text: 'Merge?' } },
    });
    expect(L.blockers(byId(q, 'W1'), q.tasks, q.resolved)).toEqual(['file lib/shared.ts is owned by KS-S9']);
    const r = stepF(q, { now: NOW });
    expect(r.changed).toBe(true);
    const o = byId(q, 'KS-S9');
    expect(o.parked).toMatchObject({ by: 'auto-unblock', wait_on: ['hold-ks-s9'] });
    expect(o.parked.reason).toMatch(/merge hold hold-ks-s9.*blocked W1/);
    expect(o.status).toBe('review');
    expect(o.owned_files).toEqual(['lib/shared.ts', 'lib/KS-S9.ts']);
    // Acceptance 1: the waiting task is no longer kept from starting.
    expect(L.blockers(byId(q, 'W1'), q.tasks, q.resolved)).toEqual([]);
    // The decide card stays for the owner.
    expect(q.question['hold-ks-s9']).toBeTruthy();
    expect(q.resolved).toEqual([]);
    expect(r.lines).toEqual([expect.stringMatching(/^AUTO-PARK KS-S9: waits on the owner .*the decide card stays\.$/)]);
    expect(r.rows).toEqual([expect.objectContaining({ id: 'KS-S9', event: 'auto-parked' })]);
  });

  it('an away-mode merge stop (stop-<id>-<kind>, JAM-7) parks it', () => {
    readers();
    const q = queueWith([review('JAM-9'), waiter()], { question: { 'stop-JAM-9-gate-red': { type: 'question', text: 'x' } } });
    stepF(q, { now: NOW });
    expect(byId(q, 'JAM-9').parked).toMatchObject({ by: 'auto-unblock', wait_on: ['stop-JAM-9-gate-red'] });
    expect(byId(q, 'JAM-9').parked.reason).toMatch(/away-mode stop gate-red/);
    expect(L.blockers(byId(q, 'W1'), q.tasks, [])).toEqual([]);
  });

  it('a track question block and an owner question in waiting_on park it too', () => {
    readers();
    const block = { code: 'track-question', from: ago(240), registered: ['tq-1'] };
    const q1 = queueWith([review('T', { blocks: [block] }), waiter()]);
    expect(planF(q1, { now: NOW }).map((p: any) => p.id)).toEqual(['T']);
    const q2 = queueWith([review('T', { waiting_on: ['oq-1'] }), waiter()]);
    expect(planF(q2, { now: NOW })[0]).toMatchObject({ id: 'T', ids: ['oq-1'], blocked: ['W1'], files: ['lib/shared.ts'] });
  });

  it('nothing is parked without an owner wait, a blocked waiter, or when the task is live, held, busy or parked', () => {
    readers();
    const hold = { merge_waiting_on: ['h1'] };
    const plan = (tasks: any[], facts: Record<string, unknown> = {}) =>
      planF(queueWith(tasks), { now: NOW, ...facts }).map((p: any) => p.id);
    expect(plan([review('A', hold), waiter()])).toEqual(['A']);
    expect(plan([review('A'), waiter()])).toEqual([]); // no owner wait
    expect(plan([review('A', hold), task('W1', { owned_files: ['lib/other.ts'] })])).toEqual([]); // blocks nobody
    expect(plan([review('A', hold), task('W1', { owned_files: ['lib/shared.ts'], parked: { by: 'owner', at: ago(5) } })])).toEqual([]);
    expect(plan([review('A', { ...hold, attempts: [{ id: 'a2', state: 'running', reserved: ago(10), started: ago(10) }] }), waiter()])).toEqual([]);
    expect(plan([review('A', { ...hold, hold: { reason: 'owner', from: ago(5) } }), waiter()])).toEqual([]);
    expect(plan([review('A', { ...hold, parked: { by: 'owner', at: ago(5) } }), waiter()])).toEqual([]);
    expect(plan([review('A', hold), waiter()], { busy: ['A'] })).toEqual([]);
    expect(plan([review('A', hold), waiter()], { heldIds: ['A'] })).toEqual([]);
    // An answered question is no wait.
    expect(planF({ ...queueWith([review('A', hold), waiter()]), resolved: ['h1'] }, { now: NOW })).toEqual([]);
  });
});

describe('item 2: when the owner answers, the task is continued, or stays parked with a clear line', () => {
  const parkedQueue = () => {
    readers();
    const q = queueWith([review('KS-S9', { merge_waiting_on: ['hold-ks-s9'] }), waiter()], {
      question: { 'hold-ks-s9': { type: 'question', text: 'Merge?' } },
    });
    stepF(q, { now: NOW });
    return q;
  };

  it('stays parked while the question is open; continued once it is answered, its claim back', () => {
    const q = parkedQueue();
    expect(stepF(q, { now: NOW }).changed).toBe(false);
    q.resolved.push('hold-ks-s9');
    // The waiter started meanwhile and finished; nothing else holds the file.
    byId(q, 'W1').status = 'done';
    const r = stepF(q, { now: NOW + 1000 });
    expect(byId(q, 'KS-S9').parked).toBeUndefined();
    expect(r.lines).toEqual([expect.stringMatching(/^AUTO-CONTINUE KS-S9: the owner's wait is over; it claims its files again\./)]);
    expect(r.rows).toEqual([expect.objectContaining({ id: 'KS-S9', event: 'auto-continued' })]);
    expect(C.effectiveClaims(byId(q, 'KS-S9'))).toEqual(['lib/shared.ts', 'lib/KS-S9.ts']);
  });

  it('a file another task holds now: it stays parked with reclaim and a WAITS line, never silently', () => {
    const q = parkedQueue();
    q.resolved.push('hold-ks-s9');
    byId(q, 'W1').status = 'running'; // the waiter started on the released file
    const r = stepF(q, { now: NOW + 1000 });
    const o = byId(q, 'KS-S9');
    expect(o.parked).toMatchObject({ by: 'auto-unblock', reclaim: { with: 'W1' } });
    expect(o.parked.reason).toMatch(/^answered; waits for W1/);
    expect(r.lines).toEqual([
      expect.stringMatching(/^AUTO-CONTINUE WAITS KS-S9: the owner's wait is over, but file lib\/shared\.ts is owned by W1; .*fill claims them again when W1 is done\.$/),
    ]);
    // Still released: it steals nothing from W1.
    expect(L.releasedNow(o)).toBe(true);
    // The next step does not repeat the line; fill (reclaimReady) claims it once W1 is done.
    expect(stepF(q, { now: NOW + 2000 }).lines).toEqual([]);
    byId(q, 'W1').status = 'done';
    expect(L.reclaimReady(q)).toEqual(['KS-S9']);
    expect(o.parked).toBeUndefined();
  });

  it('an away stop answered by the owner continues the task', () => {
    readers();
    const q = queueWith([review('JAM-9'), waiter()], { question: { 'stop-JAM-9-red-base': { type: 'question', text: 'x' } } });
    stepF(q, { now: NOW });
    q.resolved.push('stop-JAM-9-red-base');
    byId(q, 'W1').status = 'done';
    stepF(q, { now: NOW + 1000 });
    expect(byId(q, 'JAM-9').parked).toBeUndefined();
  });

  it('taken up again (resumed after the park): the park releases nothing and the step lifts it', () => {
    const q = parkedQueue();
    const o = byId(q, 'KS-S9');
    o.resumed = [{ round: 2, reason: 'fix', time: new Date(NOW + 500).toISOString() }];
    expect(C.autoParkResumed(o, NOW + 1000)).toBe(true);
    expect(L.releasedNow(o, NOW + 1000)).toBe(false);
    stepF(q, { now: NOW + 1000 });
    expect(o.parked).toBeUndefined();
  });

  it('an owner park is never lifted by the step', () => {
    readers();
    const q = queueWith([review('A', { parked: { by: 'owner', at: ago(5) } }), waiter()]);
    expect(stepF(q, { now: NOW }).changed).toBe(false);
    expect(byId(q, 'A').parked.by).toBe('owner');
  });
});

describe('item 3: an idle merged partial releases with only deferred LOWs, open wiring or an owner question left', () => {
  const partial = (extra: Record<string, unknown> = {}) =>
    review('CUT', {
      delivered_partial: true,
      merge_commit: '86fe400c',
      delivered: ago(300),
      report_received: NOW - 290 * 60_000,
      t_merge: ago(200),
      review_items: [{ key: 'k#1:L1', status: 'open', severity: 'L', mark: 'defer' }],
      wiring: [{ id: 'w1', status: 'open' }],
      ...extra,
    });

  it('deferred LOW items, open WIRE items and an owner or track question do not hold the files', () => {
    readers();
    expect(C.idlePartial(partial(), NOW)).toBe(true);
    expect(C.idlePartial(partial({ blocks: [{ code: 'track-question', from: ago(100), registered: ['q1'] }] }), NOW)).toBe(true);
    expect(C.idlePartial(partial({ merge_waiting_on: ['q2'], blocks: [{ code: 'owner-question', from: ago(100) }] }), NOW)).toBe(true);
    // Still held: an open H/M item, a LOW the reviewer wants before the merge, another open block.
    expect(C.idlePartial(partial({ review_items: [{ status: 'open', severity: 'M', mark: 'fix' }] }), NOW)).toBe(false);
    expect(C.idlePartial(partial({ review_items: [{ status: 'open', severity: 'L', mark: 'before-merge' }] }), NOW)).toBe(false);
    expect(C.idlePartial(partial({ blocks: [{ code: 'merge-conflict', from: ago(100) }] }), NOW)).toBe(false);
  });

  it('a merge that stopped after its merge commit (no t_merge): released when the commit is in the base', () => {
    readers(true);
    const stopped = (extra: Record<string, unknown> = {}) => partial({ t_merge: undefined, ...extra });
    expect(C.idlePartial(stopped(), NOW)).toBe(true);
    expect(C.idlePartial(stopped({ blocks: [{ code: 'gate-red', from: ago(100) }] }), NOW)).toBe(true);
    expect(C.idlePartial(stopped({ blocks: [{ code: 'merge-stopped', from: ago(100) }] }), NOW)).toBe(true);
    expect(C.idlePartial(stopped({ blocks: [{ code: 'merge-guard', from: ago(100) }] }), NOW)).toBe(false);
    // Resumed after the last delivery: a new round works on the files.
    expect(C.idlePartial(stopped({ resumed: [{ round: 2, reason: 'fix', time: ago(100) }] }), NOW)).toBe(false);
    readers(false);
    expect(C.idlePartial(stopped(), NOW)).toBe(false);
    readers(null);
    expect(C.idlePartial(stopped(), NOW)).toBe(false); // cannot tell: fail closed
  });
});

describe('item 4: a running attempt whose agent is gone (the GONE rule) does not hold the full claim forever', () => {
  const TA = require('../../../../plugin/scripts/orchestrator/lib/trackActivity') as any;
  const running = (startedMin: number, extra: Record<string, unknown> = {}) => ({
    id: 'a2',
    state: 'running',
    reserved: ago(startedMin),
    started: ago(startedMin),
    ...extra,
  });
  const owned = ['lib/shared.ts', 'lib/a.ts', 'lib/b.ts'];
  const gone = [{ id: 'R', attempt: 'a2', sign: 'launched-dead' }];

  it('there is no clock of its own: a running attempt is live, however old, until the pulse marks it gone', () => {
    expect(C.staleRunning(running(60 * 48))).toBe(false);
    expect(C.liveAttempt(review('R', { attempts: [running(60 * 48)] }), NOW)).toBe(true);
    expect(C.staleRunning(running(60, { gone: { at: ago(1), sign: 'session-ended' } }))).toBe(true);
    expect(C.staleRunning({ ...running(60, { gone: { at: ago(1) } }), state: 'ended' })).toBe(false);
  });

  it('marked gone by the step (trackActivity goneAttempts facts): the review task holds only its branch diff', () => {
    C.setClaimDiffReader(() => ({ key: 'k', files: ['lib/shared.ts'] }));
    const q = queueWith([review('R', { owned_files: owned, attempts: [running(90)] })]);
    expect(C.claimOf(byId(q, 'R'), NOW)).toHaveLength(3);
    expect(stepF(q, { now: NOW, gone }).changed).toBe(true);
    expect(byId(q, 'R').attempts[0].gone).toMatchObject({ sign: 'launched-dead' });
    expect(C.liveAttempt(byId(q, 'R'), NOW)).toBe(false);
    expect(C.claimOf(byId(q, 'R'), NOW)).toEqual(['lib/shared.ts']);
    // The agent shows life again (no longer in the gone list): the mark goes, the full claim is back.
    stepF(q, { now: NOW + 1000, gone: [] });
    expect(byId(q, 'R').attempts[0].gone).toBeUndefined();
    expect(C.claimOf(byId(q, 'R'), NOW)).toHaveLength(3);
  });

  it('a live track waiting for or running a long gate keeps its claim; a cloud task too; another attempt is not marked', () => {
    C.setClaimDiffReader(() => ({ key: 'k', files: ['lib/shared.ts'] }));
    const q = queueWith([review('R', { owned_files: owned, attempts: [running(90)] })]);
    stepF(q, { now: NOW, gone, gateWaiting: ['R'] });
    expect(byId(q, 'R').attempts[0].gone).toBeUndefined();
    expect(C.claimOf(byId(q, 'R'), NOW)).toHaveLength(3);
    const cloud = queueWith([review('R', { owned_files: owned, cloud: { id: 'c1' }, attempts: [running(90)] })]);
    stepF(cloud, { now: NOW, gone });
    expect(byId(cloud, 'R').attempts[0].gone).toBeUndefined();
    const other = queueWith([review('R', { owned_files: owned, attempts: [running(90, { id: 'a3' })] })]);
    stepF(other, { now: NOW, gone });
    expect(byId(other, 'R').attempts[0].gone).toBeUndefined();
  });

  it('the gone facts follow limits.silentMin: a non-default limit is honoured and 0 turns it off', () => {
    // The pulse's facts come from tracks.mjs findGone: trackActivity.goneAttempts with quietMin = silentMinFor(queue).
    const t = review('R', { attempts: [running(90, { launched: { at: ago(25), pid: 4242 } })] });
    const facts = (quietMin: number) =>
      TA.goneAttempts({ tasks: [t], rows: [], find: () => null, sessionOf: () => null, now: NOW, quietMin, alive: () => false });
    expect(facts(20).map((x: any) => x.id)).toEqual(['R']);
    expect(facts(30)).toEqual([]); // quiet 25 min, limit 30: not gone
    expect(facts(0)).toEqual([]); // off
    expect(L.silentMinFor({ limits: { silentMin: 45 } })).toBe(45);
    expect(L.silentMinFor({ limits: { silentMin: 0 } })).toBe(0);
  });
});

describe('fix round 1: a parked task never claims files another task took', () => {
  it('resume of an auto-parked task refuses while another task holds its file, even when its diff cannot be read', () => {
    readers(); // the branch diff cannot be read: claimShrunk is false
    const q = queueWith([review('KS-S9', { merge_waiting_on: ['h'] }), waiter()], { question: { h: { type: 'question' } } });
    stepF(q, { now: NOW });
    expect(byId(q, 'KS-S9').parked?.by).toBe('auto-unblock');
    byId(q, 'W1').status = 'running'; // the waiter took lib/shared.ts
    expect(C.resumeClaimRefusal(byId(q, 'KS-S9'), q.tasks, NOW)).toMatch(/^KS-S9: cannot resume: file lib\/shared\.ts is owned by W1 .*parked/);
    byId(q, 'W1').status = 'done';
    expect(C.resumeClaimRefusal(byId(q, 'KS-S9'), q.tasks, NOW)).toBeNull();
  });

  it('a task busy in a receive or merge run under the lock is never parked (busy read inside the step)', () => {
    readers();
    const q = queueWith([review('A', { merge_waiting_on: ['h1'] }), waiter()]);
    expect(stepF(q, { now: NOW, busy: () => ['A'] }).changed).toBe(false);
    expect(byId(q, 'A').parked).toBeUndefined();
  });

  // cicd-RV23 (AUTO-UNBLOCK-1 review gap L1): the pulse's busy rule (pulseWake.js busyFrom, which pulse-check busyIds
  // passes as `busy`) from the run facts it reads: a running receive or merge run and a live receive claim make a task
  // busy, a gates run or a finished run do not; the step given that function parks nothing busy.
  it('busyFrom: running receive and merge runs and live receive claims are busy, other runs not; the step honours it', () => {
    const PW = require('../../../../plugin/scripts/orchestrator/lib/pulseWake') as any;
    const runs = [
      { id: 'receive-1', running: true, command: 'receive', track: 'A', args: ['A', '--scratchpad', 's'] },
      { id: 'merge-2', running: true, command: 'merge', track: null, args: ['B'] },
      { id: 'gates-3', running: true, command: 'gates', track: 'C', args: ['C'] },
      { id: 'receive-4', running: false, command: 'receive', track: 'D', args: ['D'] },
    ];
    const busy = PW.busyFrom(runs, ['E']);
    expect(['A', 'B', 'C', 'D', 'E'].filter((id) => busy.has(id))).toEqual(['A', 'B', 'E']);
    readers();
    const q = queueWith([review('A', { merge_waiting_on: ['h1'] }), waiter()]);
    expect(stepF(q, { now: NOW, busy: () => PW.busyFrom(runs, []) }).changed).toBe(false);
    expect(byId(q, 'A').parked).toBeUndefined();
  });
});

describe('fix round 2: a gone mark that goes never lets two tasks hold one file', () => {
  const running = () => ({ id: 'a2', state: 'running', reserved: ago(90), started: ago(90) });
  const gone = [{ id: 'R', attempt: 'a2', sign: 'launched-dead' }];
  // R in review with a running attempt whose agent the GONE rule calls gone, waiting on a merge hold; W1 waits on
  // lib/shared.ts. The step marks R gone and parks it; then W1 starts on the released file.
  const parkedGone = () => {
    readers();
    const q = queueWith([review('R', { merge_waiting_on: ['h'], attempts: [running()] }), waiter()], {
      question: { h: { type: 'question' } },
    });
    stepF(q, { now: NOW, gone });
    expect(byId(q, 'R').attempts[0].gone).toBeTruthy();
    expect(byId(q, 'R').parked?.by).toBe('auto-unblock');
    byId(q, 'W1').status = 'running';
    return q;
  };
  const both = (q: any) => C.effectiveClaims(byId(q, 'R')).includes('lib/shared.ts');

  it('(a) the gone facts could not be read (null) or the owner holds the task: the marks stay', () => {
    const q = parkedGone();
    expect(AU.markGone(q, null, { now: ago(0) })).toBe(0);
    expect(byId(q, 'R').attempts[0].gone).toBeTruthy();
    stepF(q, { now: NOW + 1000, gone: null });
    expect(byId(q, 'R').attempts[0].gone).toBeTruthy();
    // Held by the owner: the pulse leaves it out of the facts (`seen`), so it is unknown, not alive.
    stepF(q, { now: NOW + 2000, gone: [], unknown: ['R'] });
    expect(byId(q, 'R').attempts[0].gone).toBeTruthy();
    expect(byId(q, 'R').parked?.by).toBe('auto-unblock');
    expect(both(q)).toBe(false);
  });

  it('(b) the agent shows life (silentMin 0, a touched transcript) while another task holds its file: the mark stays', () => {
    C.setClaimDiffReader(() => ({ key: 'k', files: ['lib/R.ts'] }));
    // Not parked (no owner wait): R holds only its diff while marked; W1 started on lib/shared.ts meanwhile.
    const q = queueWith([review('R', { attempts: [running()] }), waiter()]);
    stepF(q, { now: NOW, gone });
    byId(q, 'W1').status = 'running';
    const r = stepF(q, { now: NOW + 1000, gone: [] });
    expect(byId(q, 'R').attempts[0].gone).toBeTruthy();
    expect(r.lines).toEqual([expect.stringMatching(/^GONE MARK KEPT R: .*file lib\/shared\.ts is owned by W1/)]);
    expect(C.effectiveClaims(byId(q, 'R'))).not.toContain('lib/shared.ts');
    // W1 is done: the mark goes, R holds its full claim again.
    byId(q, 'W1').status = 'done';
    stepF(q, { now: NOW + 2000, gone: [] });
    expect(byId(q, 'R').attempts[0].gone).toBeUndefined();
    expect(C.effectiveClaims(byId(q, 'R'))).toContain('lib/shared.ts');
  });

  it('(c) a restored live attempt never lifts an auto-park by itself; the answer continues it through the claim check', () => {
    const q = parkedGone();
    const o = byId(q, 'R');
    delete o.attempts[0].gone; // the mark went some other way: the attempt is live again
    expect(C.autoParkResumed(o, NOW + 1000)).toBe(false);
    expect(C.releasedNow(o, NOW + 1000)).toBe(true);
    stepF(q, { now: NOW + 1000, gone: [] });
    expect(o.parked?.by).toBe('auto-unblock');
    expect(both(q)).toBe(false);
    // The owner answers: continuePlan claims through claimConflict and waits for W1.
    q.resolved.push('h');
    const r = stepF(q, { now: NOW + 2000, gone: [] });
    expect(o.parked).toMatchObject({ reclaim: { with: 'W1' } });
    expect(r.lines.some((l: string) => /^AUTO-CONTINUE WAITS R:/.test(l))).toBe(true);
    expect(both(q)).toBe(false);
    // A new attempt reserved after the park (a resume or a pick) does lift it.
    const p = queueWith([review('T', { parked: { by: 'auto-unblock', at: ago(10) }, attempts: [{ ...running(), reserved: ago(1) }] })]);
    expect(C.autoParkResumed(byId(p, 'T'), NOW)).toBe(true);
  });

  it('the pulse path: findGone facts -> step -> markGone; a parked task keeps the mark while another holds its file', () => {
    const q = parkedGone();
    // A pulse after the agent showed life, W1 running: the park releases R's files now, but a park can end, so the mark
    // stays through the claim check (round 3), and the park stays until the owner answers.
    const r = stepF(q, { now: NOW + 1000, gone: [] });
    expect(byId(q, 'R').attempts[0].gone).toMatchObject({ kept: ['lib/shared.ts'] });
    expect(byId(q, 'R').parked?.by).toBe('auto-unblock');
    expect(r.lines).toEqual([expect.stringMatching(/^GONE MARK KEPT R: .*lib\/shared\.ts stay released until W1 is done/)]);
    expect(r.rows).toEqual([]);
    expect(both(q)).toBe(false);
  });

  it('resume --reason context of a gone-marked task whose diff cannot be read is refused while another holds its file', () => {
    readers();
    const q = queueWith([review('R', { attempts: [running()] }), waiter()]);
    stepF(q, { now: NOW, gone });
    byId(q, 'W1').status = 'running';
    expect(C.resumeClaimRefusal(byId(q, 'R'), q.tasks, NOW)).toMatch(/^R: cannot resume: file lib\/shared\.ts is owned by W1/);
    byId(q, 'W1').status = 'done';
    expect(C.resumeClaimRefusal(byId(q, 'R'), q.tasks, NOW)).toBeNull();
  });
});

describe('fix round 3: a kept gone mark keeps the files a task still needs, and every frozen or cleared mark is named', () => {
  const running = (extra: Record<string, unknown> = {}) => ({ id: 'a2', state: 'running', reserved: ago(90), started: ago(90), ...extra });
  const marked = () => running({ gone: { at: ago(5), sign: 'launched-dead' } });

  it('item 1: an owner park with a `to` time: the mark stays through the claim check, so the end of the park takes no file', () => {
    readers();
    const to = new Date(NOW + 60_000).toISOString();
    const q = queueWith([review('R', { parked: { by: 'owner', at: ago(5), to }, attempts: [marked()] }), waiter()]);
    byId(q, 'W1').status = 'running'; // W1 took lib/shared.ts while R was parked
    stepF(q, { now: NOW, gone: [] }); // the agent shows life
    expect(byId(q, 'R').attempts[0].gone).toMatchObject({ kept: ['lib/shared.ts'] });
    // The park's `to` passes: R holds its other files, never lib/shared.ts.
    expect(C.effectiveClaims(byId(q, 'R'), { now: NOW + 120_000 })).toEqual(['lib/R.ts']);
  });

  it('item 2: a revived task with one conflicting file keeps its other owned files (not only its diff) from fill', () => {
    C.setClaimDiffReader(() => ({ key: 'k', files: ['lib/R.ts'] }));
    const q = queueWith([
      review('R', { owned_files: ['lib/shared.ts', 'lib/R.ts', 'lib/other.ts'], attempts: [marked()] }),
      waiter(),
      task('W2', { owned_files: ['lib/other.ts'] }),
    ]);
    byId(q, 'W1').status = 'running';
    // While gone: only the diff is held, so W2 could start.
    expect(C.conflictPart(byId(q, 'W2'), byId(q, 'R'))).toBeNull();
    const r = stepF(q, { now: NOW, gone: [] });
    expect(r.lines[0]).toMatch(/^GONE MARK KEPT R: .*it holds its other owned files, and lib\/shared\.ts stay released until W1 is done/);
    expect(C.effectiveClaims(byId(q, 'R'))).toEqual(['lib/R.ts', 'lib/other.ts']);
    expect(C.conflictPart(byId(q, 'W2'), byId(q, 'R'))).toMatchObject({ name: 'lib/other.ts', with: 'R' });
    // The next pulse with the same conflict writes nothing; gone again: back to the diff alone.
    expect(stepF(q, { now: NOW + 1000, gone: [] }).changed).toBe(false);
    stepF(q, { now: NOW + 2000, gone: [{ id: 'R', attempt: 'a2', sign: 'launched-dead' }] });
    expect(byId(q, 'R').attempts[0].gone.kept).toBeUndefined();
    expect(C.effectiveClaims(byId(q, 'R'))).toEqual(['lib/R.ts']);
  });

  it('item 3: the facts could not be read: one GONE FACTS UNREADABLE line names the frozen marks', () => {
    readers();
    const q = queueWith([review('R', { attempts: [marked()] })]);
    expect(stepF(q, { now: NOW, gone: null }).lines).toEqual([
      'GONE FACTS UNREADABLE: the GONE check could not be read this pulse; the gone marks stay as they are: R.',
    ]);
    expect(byId(q, 'R').attempts[0].gone).toBeTruthy();
    expect(stepF(queueWith([review('S')]), { now: NOW, gone: null }).lines).toEqual([]);
  });

  it('item 4: a parked task whose agent comes back and whose files are free: GONE MARK CLEARED, still parked', () => {
    readers();
    const q = queueWith([review('R', { parked: { by: 'auto-unblock', at: ago(5), reason: 'x' }, merge_waiting_on: ['h'], attempts: [marked()] })], {
      question: { h: { type: 'question' } },
    });
    const r = stepF(q, { now: NOW, gone: [] });
    expect(byId(q, 'R').attempts[0].gone).toBeUndefined();
    expect(byId(q, 'R').parked?.by).toBe('auto-unblock');
    expect(r.lines).toEqual([
      "GONE MARK CLEARED R: its agent is alive again; it stays parked (its files released) until the owner's answer.",
    ]);
  });

  it("item 5: findGone's error path gives `failed` (the pulse passes null), [] by default", async () => {
    const T = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
    const broken = {
      get limits(): unknown {
        throw new Error('fake-unreadable');
      },
      tasks: [],
    };
    expect(T.findGone(broken, [], null, { failed: null })).toBeNull();
    expect(T.findGone(broken, [])).toEqual([]);
  });
});

describe('fix round 4: a kept mark is a live agent; the cleared line only while the park releases', () => {
  const marked = () => ({ id: 'a2', state: 'running', reserved: ago(90), started: ago(90), gone: { at: ago(5), sign: 'launched-dead' } });

  it('item 1: a revived task waiting on the owner with one file held elsewhere is never parked or released', () => {
    C.setClaimDiffReader(() => ({ key: 'k', files: ['lib/R.ts'] }));
    C.setMergedReader(() => null);
    const q = queueWith(
      [
        review('R', { owned_files: ['lib/shared.ts', 'lib/R.ts', 'lib/other.ts'], merge_waiting_on: ['h'], attempts: [marked()] }),
        waiter(),
        task('W2', { owned_files: ['lib/other.ts'] }),
      ],
      { question: { h: { type: 'question' } } },
    );
    byId(q, 'W1').status = 'running';
    const r = stepF(q, { now: NOW, gone: [] }); // the agent revives
    const o = byId(q, 'R');
    expect(o.attempts[0].gone).toMatchObject({ kept: ['lib/shared.ts'] });
    expect(o.parked).toBeUndefined();
    expect(r.lines.some((l: string) => l.startsWith('AUTO-PARK'))).toBe(false);
    expect(C.liveAttempt(o, NOW)).toBe(true);
    expect(C.idleReview(o, NOW)).toBe(false);
    expect(C.effectiveClaims(o)).toEqual(['lib/R.ts', 'lib/other.ts']);
    expect(C.conflictPart(byId(q, 'W2'), o)).toMatchObject({ name: 'lib/other.ts', with: 'R' });
    // An idle merged partial with a kept mark is not idle either: it releases nothing.
    const p = review('P', {
      delivered_partial: true,
      merge_commit: 'abc',
      t_merge: ago(10),
      attempts: [{ ...marked(), gone: { at: ago(5), kept: ['lib/shared.ts'] } }],
    });
    expect(C.idlePartial(p, NOW)).toBe(false);
  });

  it('item 2: GONE MARK CLEARED says "stays parked" only while the park releases (an owner park past its `to` says nothing)', () => {
    readers();
    const q = queueWith([review('R', { parked: { by: 'owner', at: ago(10), to: ago(1) }, attempts: [marked()] })]);
    const r = stepF(q, { now: NOW, gone: [] });
    expect(byId(q, 'R').attempts[0].gone).toBeUndefined();
    expect(r.lines).toEqual([]);
    const live = queueWith([review('S', { parked: { by: 'owner', at: ago(10) }, attempts: [{ ...marked() }] })]);
    expect(stepF(live, { now: NOW, gone: [] }).lines).toEqual([
      'GONE MARK CLEARED S: its agent is alive again; it stays parked (its files released) until ravenseat continue S.',
    ]);
  });
});

describe('AUTO-UNBLOCK-2: a park waits 30 min and never takes a file the branch still changes', () => {
  const AH = require('../../../../plugin/scripts/orchestrator/lib/autonomyHold') as any;
  const held = (min: number | null, facts: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
    readers();
    const card = min == null ? { type: 'question', text: 'Merge?' } : { type: 'question', text: 'Merge?', time: ago(min) };
    const q = queueWith([review('KS', { merge_waiting_on: ['h1'] }), waiter()], {
      question: { h1: card },
      ...(min == null ? { timed: false } : {}),
      ...extra,
    });
    return { q, r: AU.step(q, { now: NOW, ...facts }) };
  };

  it('does not park a task that waited 5 min; parks it after 31 min (OWNER_WAIT_MIN of autonomyHold.js)', () => {
    expect(AH.OWNER_WAIT_MIN).toBe(30);
    const short = held(5, { unmerged: noDiff });
    expect(byId(short.q, 'KS').parked).toBeUndefined();
    expect(short.r).toMatchObject({ changed: false, lines: [] }); // a short wait is quiet
    const long = held(31, { unmerged: noDiff });
    expect(byId(long.q, 'KS').parked).toMatchObject({ by: 'auto-unblock', wait_on: ['h1'] });
    expect(long.r.lines).toEqual([expect.stringMatching(/^AUTO-PARK KS: /)]);
    // The block start counts the same way (a track question block from 5 min and 31 min ago).
    const block = (min: number) => ({ code: 'track-question', from: ago(min), registered: ['tq-1'] });
    expect(planF(queueWith([review('T', { blocks: [block(5)] }), waiter()]), { now: NOW })).toEqual([]);
    expect(planF(queueWith([review('T', { blocks: [block(31)] }), waiter()]), { now: NOW }).map((p: any) => p.id)).toEqual(['T']);
  });

  it('does not park when the branch changes the contested file; parks when it changes only its own files', () => {
    const hit = held(60, { unmerged: () => ['lib/shared.ts', 'lib/KS.ts'] });
    expect(byId(hit.q, 'KS').parked).toBeUndefined();
    expect(hit.r.changed).toBe(false);
    expect(hit.r.lines).toEqual([
      'AUTO-PARK HELD KS: not parked: its branch has unmerged changes to lib/shared.ts, which W1 would own, so it keeps them while it waits on h1.',
    ]);
    expect(L.blockers(byId(hit.q, 'W1'), hit.q.tasks, [])).toEqual(['file lib/shared.ts is owned by KS']);
    const own = held(60, { unmerged: () => ['lib/KS.ts'] });
    expect(byId(own.q, 'KS').parked).toMatchObject({ by: 'auto-unblock' });
  });

  it('an unreadable diff parks nothing (null, a throw, or no reader at all), with a line saying why', () => {
    const why = 'AUTO-PARK HELD KS: not parked: its branch diff against the base could not be read, so it is not parked (fail closed).';
    for (const facts of [{ unmerged: () => null }, { unmerged: () => { throw new Error('git'); } }, {}]) {
      const { q, r } = held(60, facts);
      expect(byId(q, 'KS').parked).toBeUndefined();
      expect(r.lines).toEqual([why]);
    }
  });

  it('a wait whose start is not recorded parks nothing, with a line; the diff is not read then', () => {
    let reads = 0;
    const { q, r } = held(null, { unmerged: () => { reads++; return []; } });
    expect(byId(q, 'KS').parked).toBeUndefined();
    expect(r.lines).toEqual(['AUTO-PARK HELD KS: not parked: the start of its owner wait (h1) is not recorded, so it is not parked (fail closed).']);
    expect(reads).toBe(0);
  });

  it('an away stop is timed by the added_at the registry stamps (awayStops questionFile through setQuestion)', () => {
    readers();
    const AS = require('../../../../plugin/scripts/orchestrator/lib/awayStops') as any;
    const stop = { task: 'JAM-9', kind: 'gate-red', override: 'ravenseat merge JAM-9 --x', stopLine: 'STOP: red.', tip: null, exitCode: 1 };
    const registered = (min: number) => {
      const q = queueWith([review('JAM-9'), waiter()], { timed: false });
      const file = AS.questionFile([stop], q.question);
      expect(Object.values(file).every((c: any) => !('time' in c) && !('added_at' in c))).toBe(true); // stopItem writes no time
      const s = L.setQuestion(q, file, ago(min));
      expect(s.error).toEqual([]);
      expect(q.question['stop-JAM-9-gate-red'].added_at).toBe(ago(min));
      return q;
    };
    expect(planF(registered(5), { now: NOW })).toEqual([]);
    expect(planF(registered(31), { now: NOW }).map((p: any) => p.id)).toEqual(['JAM-9']);
    // No stamp at all (a card written by hand): fail closed, with the line.
    const bare = queueWith([review('JAM-9'), waiter()], { timed: false, question: { 'stop-JAM-9-gate-red': { type: 'question', text: 'x' } } });
    expect(stepF(bare, { now: NOW }).lines).toEqual([expect.stringMatching(/^AUTO-PARK HELD JAM-9: .*is not recorded/)]);
  });

  it('parkGuard is the one rule: its codes for wait, start, diff and contested file', () => {
    const o = review('G', { merge_waiting_on: ['h'] });
    const w = waiter();
    const g = (facts: Record<string, unknown>) => AU.parkGuard(o, [w], { now: NOW, ...facts }).code;
    expect(g({ question: {} })).toBe('start-unknown');
    expect(g({ question: { h: { time: ago(5) } }, unmerged: noDiff })).toBe('short');
    expect(g({ question: { h: { time: ago(31) } } })).toBe('diff-unread');
    expect(g({ question: { h: { time: ago(31) } }, unmerged: () => ['lib/shared.ts'] })).toBe('contested');
    expect(g({ question: { h: { time: ago(31) } }, unmerged: noDiff })).toBe('ok');
    expect(g({ question: { h: { time: ago(31) } }, resolved: ['h'], unmerged: noDiff })).toBe('none');
  });
});

describe('ownerWaitOf', () => {
  it('names every open wait and is null when all are answered', () => {
    const o = review('X', {
      waiting_on: ['a'],
      merge_waiting_on: ['b'],
      blocks: [{ code: 'owner-question', from: ago(10), registered: ['c'] }],
    });
    const q = { 'stop-X-partial': {} };
    expect(AU.ownerWaitOf(o, { resolved: [], question: q })).toEqual({
      why: ['owner question c', 'owner question a', 'merge hold b', 'away-mode stop partial (stop-X-partial)'],
      ids: ['c', 'a', 'b', 'stop-X-partial'],
    });
    expect(AU.ownerWaitOf(o, { resolved: ['a', 'b', 'c', 'stop-X-partial'], question: q })).toBeNull();
    // A block with nothing registered waits until it is closed.
    expect(AU.ownerWaitOf(review('Y', { blocks: [{ code: 'track-question', from: ago(10) }] }), {})).toEqual({ why: ['track question'], ids: [] });
  });
});
