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

// ---- PARK-MERGE-1B: one engine (autoUnblock), autonomyHold keeps only rule 1 ----
const AH = require('../../../../plugin/scripts/orchestrator/lib/autonomyHold') as any;
const fs = require('node:fs') as any;
const path = require('node:path') as any;

describe('(1B-a) holdEnd: a park that ends while its file is held elsewhere waits via reclaim (always on)', () => {
  const ownerPark = (toMin: number) =>
    review('H', { parked: { by: 'owner', at: ago(300), reason: 'later', to: new Date(NOW + toMin * 60_000).toISOString() } });
  const holder = () => task('X', { status: 'running', owned_files: ['lib/shared.ts'], started: ago(30) });

  for (const toMin of [5, -1]) {
    it(`\`to\` ${toMin > 0 ? 'within 10 min' : 'past'}: reclaim, \`to\` kept as to_was, never two owners`, () => {
      readers();
      const q = queueWith([ownerPark(toMin), holder()]);
      const r = stepAt(q);
      const o = byId(q, 'H');
      expect(o.parked).toMatchObject({ by: 'owner', reason: 'later', reclaim: { with: 'X' } });
      expect(o.parked.to).toBeUndefined();
      expect(Date.parse(o.parked.to_was)).toBe(NOW + toMin * 60_000);
      expect(r.lines).toContainEqual(expect.stringMatching(/^PARK END WAITS H: .*X/));
      // Past the old end it still holds nothing, so X stays the only owner of lib/shared.ts.
      stepAt(q, NOW + 30 * 60_000);
      expect(C.releasedNow(byId(q, 'H'), NOW + 30 * 60_000)).toBe(true);
    });
  }

  it('takes its files back once the holder is done', () => {
    readers();
    const q = queueWith([ownerPark(-1), holder()]);
    stepAt(q);
    byId(q, 'X').status = 'done';
    const r = stepAt(q);
    expect(byId(q, 'H').parked).toBeUndefined();
    expect(byId(q, 'H').reentry).toBeTruthy();
    expect(r.lines).toContainEqual(expect.stringMatching(/^RECLAIMED H/));
  });

  it('a free one ends at `to` as today; a far `to` is not touched', () => {
    readers();
    const free = queueWith([ownerPark(-1)]);
    stepAt(free);
    expect(byId(free, 'H').parked).toBeUndefined();
    const far = queueWith([ownerPark(120), holder()]);
    stepAt(far);
    expect(byId(far, 'H').parked.to).toBeTruthy();
    expect(byId(far, 'H').parked.reclaim).toBeUndefined();
  });

  it('a held or busy task is left alone', () => {
    readers();
    for (const f of [{ heldIds: ['H'] }, { busy: ['H'] }]) {
      const q = queueWith([ownerPark(5), holder()]);
      AU.step(q, { unmerged: noDiff, now: NOW, ...f });
      expect(byId(q, 'H').parked.reclaim).toBeUndefined();
    }
  });
});

describe('(1B-b) a review task with a running reviewer is not auto-parked', () => {
  const reviewed = () =>
    review('A', { waiting_on: ['oq-1'], review_package: 'pkg', review_reviewers: ['reviewer'], review_at: ago(20) });
  const rows = [{ agent_id: 'r-1', agent_type: 'reviewer', time: ago(10), event: 'start', track: 'A' }];

  it('reviewRows name a running reviewer: no park; without one it parks', () => {
    readers();
    const q = queueWith([reviewed(), waiter()]);
    AU.step(q, { unmerged: noDiff, now: NOW, reviewRows: rows });
    expect(byId(q, 'A').parked).toBeUndefined();
    const q2 = queueWith([reviewed(), waiter()]);
    AU.step(q2, { unmerged: noDiff, now: NOW, reviewRows: [] });
    expect(byId(q2, 'A').parked).toMatchObject({ by: 'auto-unblock' });
  });
});

describe('(1B-c) autonomyHold decides only rule 1; autoUnblock parks what rule 2 parked', () => {
  const facts = { mode: 'safe', now: NOW, memory: [], slotsFree: 1, unmerged: noDiff };

  it('an owner wait over 30 min that blocks a waiter: no hold action, the unblock step parks it', () => {
    readers();
    const q = queueWith([review('A1', { waiting_on: ['oq-1'] }), waiter()]);
    expect(AH.decideHold(q, facts)).toEqual([]);
    stepAt(q);
    expect(byId(q, 'A1').parked).toMatchObject({ by: 'auto-unblock' });
  });

  it('no continue, lift or expire either; the park and apply exports are gone', () => {
    readers();
    const legacy = review('R', { parked: { by: 'autonomy', at: ago(120), wait_on: ['oq-1'], key: 'k' } });
    const ending = review('H', { owned_files: ['lib/h.ts'], parked: { by: 'owner', at: ago(300), to: ago(1) } });
    const q = queueWith([legacy, ending, task('X', { status: 'running', owned_files: ['lib/h.ts'] })], { resolved: ['oq-1'] });
    expect(AH.decideHold(q, facts)).toEqual([]);
    expect(AH.applyHold).toBeUndefined();
    expect(AH.EXPIRE_EXTEND_MS).toBeUndefined();
  });

  it('pulseCheck runs autoUnblockStep (with the reviewer rows) before autoHoldStep, and edits no park in the hold step', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs'), 'utf8');
    const unblockAt = src.indexOf('= autoUnblockStep(');
    const holdAt = src.indexOf('autoHoldStep(afterUnblock');
    expect(unblockAt).toBeGreaterThan(0);
    expect(holdAt).toBeGreaterThan(unblockAt);
    expect(src.slice(unblockAt, holdAt)).toMatch(/reviewRows/);
    expect(src).not.toMatch(/AH\.applyHold|HOLD_EDITS/);
    // HF2-GATE (B2c): the pulse names a cut-off or left-over batch merge state.
    expect(src).toMatch(/batchStateLine\(FOLDER/);
  });
});

// Review H: the reservation is bounded by its TTL, safe since a late start is claim-checked (conflicts.js lateStart,
// continuePlan). A continue round has no attempt and no start to check, so it stays open (idleReview keeps its claim).
describe('(1B-e) roundOpen: a reservation past its TTL parks; a late start is claim-checked; a continue round stays open', () => {
  // Delivered long ago, then a round was resumed after the delivery.
  const round = (resumedMin: number, mode: string, attempt: Record<string, unknown> | null = null) =>
    review('R', {
      waiting_on: ['oq-1'],
      delivered: ago(900),
      resumed: [{ time: ago(resumedMin), mode, round: 2 }],
      attempts: [{ id: 'a1', state: 'ended', reserved: ago(1000), outcome: 'delivered' }, ...(attempt ? [attempt] : [])],
    });

  it('a reservation past its TTL parks; one within its TTL keeps the round open', () => {
    readers();
    const q = queueWith([round(601, 'fresh', { id: 'a2', state: 'reserved', reserved: ago(600) }), waiter()]);
    stepAt(q);
    expect(byId(q, 'R').parked).toMatchObject({ by: 'auto-unblock' });
    const fresh = queueWith([round(12, 'fresh', { id: 'a2', state: 'reserved', reserved: ago(10) }), waiter()]);
    stepAt(fresh);
    expect(byId(fresh, 'R').parked).toBeUndefined();
  });

  it('its late start: free files lift the park; a file the waiter took meanwhile gives reclaim, never two owners', () => {
    readers();
    const startLate = (q: any) => {
      const a2 = byId(q, 'R').attempts[1];
      a2.state = 'running';
      a2.started = new Date(NOW + 1000).toISOString();
    };
    const free = queueWith([round(601, 'fresh', { id: 'a2', state: 'reserved', reserved: ago(600) }), waiter()]);
    stepAt(free);
    expect(byId(free, 'R').parked).toBeTruthy();
    startLate(free);
    expect(C.releasedNow(byId(free, 'R'), NOW + 2000)).toBe(true); // nothing taken back before the check
    stepAt(free, NOW + 2000);
    expect(byId(free, 'R').parked).toBeUndefined();

    const taken = queueWith([round(601, 'fresh', { id: 'a2', state: 'reserved', reserved: ago(600) }), waiter()]);
    stepAt(taken);
    expect(byId(taken, 'R').parked).toBeTruthy();
    Object.assign(byId(taken, 'W1'), { status: 'running', attempts: [{ id: 'w1', state: 'running', reserved: ago(1), started: ago(1) }] });
    startLate(taken);
    const r =stepAt(taken, NOW + 2000);
    expect(byId(taken, 'R').parked).toMatchObject({ by: 'auto-unblock', reclaim: { with: 'W1' } });
    expect(C.effectiveClaims(byId(taken, 'R'), { now: NOW + 2000 })).toEqual([]);
    // Its own ACTION line names the live agent and the holder; never "the owner's wait is over".
    // An item (the pulse's ACTION count and exit 13 wake wait --pulse), never a display line only.
    const action = r.items.filter((l: string) => l.startsWith('ACTION LATE START R:'));
    expect(action).toHaveLength(1);
    expect(r.items).toHaveLength(1);
    expect(r.lines.filter((l: string) => l.startsWith('ACTION LATE START'))).toEqual([]);
    expect(action[0]).toMatch(/attempt a2, started .*W1/);
    expect(r.lines.join('\n')).not.toMatch(/owner's wait is over/);
    expect(r.rows).toEqual([expect.objectContaining({ id: 'R', event: AU.LATE_WAIT_EVENT })]);
    // Once: the next pulse does not ask again, and the reservation bound does not park anything new.
    expect(stepAt(taken, NOW + 3000).items).toEqual([]);
  });

  it('a continue round keeps the task unparked at 30 and at 130 min (idleReview keeps its claim); a delivery ends it', () => {
    readers();
    for (const min of [30, 130]) {
      const q = queueWith([round(min, 'continue'), waiter()]);
      stepAt(q);
      expect(byId(q, 'R').parked).toBeUndefined();
    }
    const done = queueWith([review('R', { waiting_on: ['oq-1'], delivered: ago(5), resumed: [{ time: ago(130), mode: 'continue', round: 2 }], attempts: [{ id: 'a1', state: 'ended', reserved: ago(1000), outcome: 'delivered' }] }), waiter()]);
    stepAt(done);
    expect(byId(done, 'R').parked).toMatchObject({ by: 'auto-unblock' });
  });
});

describe('(1B-g) fill ends an expired park with the claim check too (focus.js reclaimReady, no pulse before it)', () => {
  const F = require('../../../../plugin/scripts/orchestrator/lib/logic/focus') as any;
  const holder = () => task('B', { status: 'running', owned_files: ['lib/shared.ts'], attempts: [{ id: 'b1', state: 'running', reserved: ago(20), started: ago(20) }] });

  it('owner park --to T, B claims the file, fill after T: R waits via reclaim, never two owners', () => {
    readers();
    const T = NOW + 5 * 60_000;
    const q = queueWith([review('R', { parked: { by: 'owner', at: ago(30), to: new Date(T).toISOString() } }), holder()]);
    // AUD-B6-2: the sink names the reclaim wait, so the pulse step counts it as a change (step.changed).
    const sink = { changed: [] as { id: string; kind: string }[] };
    expect(F.reclaimReady(q, T + 60_000, sink)).toEqual([]);
    expect(sink.changed).toEqual([{ id: 'R', kind: 'reclaim-wait' }]);
    expect(byId(q, 'R').parked).toMatchObject({ by: 'owner', to_was: new Date(T).toISOString(), reclaim: { with: 'B' } });
    expect(byId(q, 'R').parked.to).toBeUndefined();
    expect(C.effectiveClaims(byId(q, 'R'), { now: T + 60_000 })).toEqual([]);
    // B is done: the next fill takes the files back.
    byId(q, 'B').status = 'done';
    expect(F.reclaimReady(q, T + 120_000)).toEqual(['R']);
    expect(byId(q, 'R').parked).toBeUndefined();
  });

  it('free files: the expired park ends as before', () => {
    readers();
    const q = queueWith([review('R', { parked: { by: 'owner', at: ago(30), to: ago(1) } }), waiter()]);
    const sink = { changed: [] as { id: string; kind: string }[] };
    F.reclaimReady(q, NOW, sink);
    expect(byId(q, 'R').parked).toBeUndefined();
    expect(sink.changed).toEqual([{ id: 'R', kind: 'expired' }]);
  });
});

describe('(1B-f) the lines and the skip around a park', () => {
  it('GONE MARK CLEARED of a fix-cap auto park says the owner answer takes it back', () => {
    const l = AU.clearedLine({ id: 'F', parked: { by: 'auto-unblock', wait_kind: 'fix-cap' } });
    expect(l).toMatch(/until the owner's answer/);
  });

  it('a capacity park kept off by a hand continue gives an AUTO-PARK SKIPPED line', () => {
    readers();
    const old = task('R-OLD', {
      status: 'review',
      branch: 'queue/R-OLD',
      delivered: ago(300),
      attempts: [{ id: 'a1', state: 'ended', reserved: ago(400), outcome: 'delivered' }],
      auto_park_skip: { at: ago(10), kind: 'merge-ready', ids: [] },
    });
    const young = task('R-NEW', { status: 'review', branch: 'queue/R-NEW', delivered: ago(100), attempts: [{ id: 'a1', state: 'ended', reserved: ago(200), outcome: 'delivered' }] });
    const q = queueWith([old, young, task('W1')], { limits: { maxConcurrent: 20, maxPerDomain: 5, maxReview: 2 } });
    const r = stepAt(q);
    expect(byId(q, 'R-OLD').parked).toBeUndefined();
    expect(r.lines).toContainEqual(expect.stringMatching(/^AUTO-PARK SKIPPED R-OLD: /));
  });

  it('a hand park() drops an auto_park_skip, as the auto park does', () => {
    const q = queueWith([task('A', { auto_park_skip: { at: ago(5), kind: 'owner', ids: [] } })]);
    expect(L.park(q, ['A'], { by: 'owner' }).error).toEqual([]);
    expect(byId(q, 'A').auto_park_skip).toBeUndefined();
  });
});

describe('(1B-d) add: a new task cannot carry an auto park label (validate)', () => {
  const parked = (by: string) => ({ by, at: ago(0), key: 'k', wait_on: ['x'] });

  it('refuses the reserved names in any case; an ordinary name passes', () => {
    for (const by of RESERVED) {
      const f = L.validate(task('N', { parked: parked(by) }), []);
      expect(f.join(' ')).toMatch(/parked: .*reserved for the queue's own auto park/);
    }
    expect(L.validate(task('N', { parked: parked('owner') }), [])).toEqual([]);
  });

  it('an edit that keeps the stored auto park passes; one that writes a new label is refused', () => {
    const before = task('N', { status: 'review', parked: parked('auto-unblock') });
    expect(L.validate({ ...before, title: 'New' }, [], undefined, { before })).toEqual([]);
    const forged = { ...before, parked: { ...before.parked, key: 'other' } };
    expect(L.validate(forged, [], undefined, { before }).join(' ')).toMatch(/reserved/);
    const owner = task('N', { parked: parked('owner') });
    expect(L.validate({ ...owner, parked: parked('autonomy') }, [], undefined, { before: owner }).join(' ')).toMatch(/reserved/);
  });

  it('the board edit form (queueTaskEdit.editPlan) of an auto-parked task passes', () => {
    const QT = require('../../../../plugin/scripts/orchestrator/lib/queueTaskEdit') as any;
    const q = queueWith([task('N', { parked: parked('auto-unblock') })]);
    expect(QT.editPlan(q, 'N', { value: '7' })).toEqual({ error: [], field: { value: 7 } });
  });
  // `ravenseat edit` (cli/taskEdit.mjs) end to end: tests/orchestrator/__tests__/pulseHoldEdit.test.ts.
});
