// =============================================================
// parkUnblock.test.ts: nothing that waits without an agent may hold the queue (PARK-UNBLOCK-3; lib/autoUnblock.js,
// lib/logic/guards.js spaceUse, lib/logic/focus.js proceed and reclaimReady, lib/logic/conflicts.js claimConflictParts).
// Owner 16.12: a full review column, a full domain or full DB slots of idle review tasks stopped every start; open
// blocks and review items never parked; a parked task still took its domain and DB slot; reclaim ran only in fill
// (KS-S26 sat parked about 7 h behind a long done BATCH-S20); and the auto-park shortcut under soft locks passed a hard
// conflict too. Red first: each describe failed before the change.
// Pure logic only: the branch diff and merged-in-base readers are replaced, so no git and no process starts.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import { pinHardLocks } from './hardLocks';

const cfgPath = pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;
const G = require('../../../../plugin/scripts/orchestrator/lib/logic/guards') as any;
const F = require('../../../../plugin/scripts/orchestrator/lib/logic/focus') as any;
const AU = require('../../../../plugin/scripts/orchestrator/lib/autoUnblock') as any;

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

/** A delivered review task whose agent has ended (no live attempt), ready for merge. */
const review = (id: string, deliveredMin: number, extra: Record<string, unknown> = {}) =>
  task(id, {
    status: 'review',
    branch: `queue/${id}`,
    delivered: ago(deliveredMin),
    attempts: [{ id: 'a1', state: 'ended', reserved: ago(deliveredMin + 100), outcome: 'delivered' }],
    ...extra,
  });

const queueWith = (tasks: any[], limits: Record<string, unknown> = {}) => ({
  tasks,
  resolved: [] as string[],
  projects: {},
  question: {},
  limits: { maxConcurrent: 20, maxPerDomain: 5, ...limits },
});

const noDiff = () => [];
const stepF = (q: any, facts: Record<string, unknown> = {}) => AU.step(q, { now: NOW, unmerged: noDiff, busy: [], ...facts });
const byId = (q: any, id: string) => q.tasks.find((o: any) => o.id === id);
const startable = (q: any) => L.selectNext(q, NOW).map((v: any) => v.id);

function setLocks(locks: Record<string, unknown>) {
  fs.writeFileSync(cfgPath(), JSON.stringify({ locks }));
  require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').config({ fresh: true });
  require('../../../../plugin/scripts/orchestrator/lib/logic/base.js').resetConfig();
}

afterEach(() => {
  C.setClaimDiffReader(null);
  C.setMergedReader(null);
  setLocks({ mode: 'hard' });
});

function readers() {
  C.setClaimDiffReader(() => null);
  C.setMergedReader(() => null);
}

describe('item 1: a full limit of idle review tasks parks the oldest one with no file overlap', () => {
  it('acceptance 1: a full maxReview parks the oldest idle review task so a waiting task starts', () => {
    readers();
    const q = queueWith([review('R-NEW', 100), review('R-OLD', 300), task('W1')], { maxReview: 2 });
    expect(startable(q)).toEqual([]);
    const r = stepF(q);
    expect(byId(q, 'R-OLD').parked).toMatchObject({ by: 'auto-unblock', wait_kind: 'merge-ready' });
    expect(byId(q, 'R-OLD').parked.reason).toMatch(/review column \(maxReview 2\) is full, so W1 can start/);
    expect(byId(q, 'R-NEW').parked).toBeUndefined();
    expect(r.lines).toEqual([expect.stringMatching(/^AUTO-PARK R-OLD: /)]);
    expect(startable(q)).toEqual(['W1']);
  });

  it('nothing is parked when no waiting task could start, or when the idle ones cannot free a slot', () => {
    readers();
    const blocked = queueWith([review('R1', 300), review('R2', 200), task('W1', { depends_on: ['NOPE'] })], { maxReview: 2 });
    stepF(blocked);
    expect(blocked.tasks.filter((o: any) => o.parked)).toEqual([]);
    const live = { id: 'a2', state: 'running', reserved: ago(5), started: ago(5) };
    const busy = queueWith([review('R1', 300, { attempts: [live] }), review('R2', 200, { attempts: [live] }), task('W1')], { maxReview: 2 });
    stepF(busy);
    expect(busy.tasks.filter((o: any) => o.parked)).toEqual([]);
  });

  it('fix round 1 (M1): a task with an open block or open review items is never capacity parked; the next idle one is', () => {
    readers();
    const q = queueWith(
      [
        review('R-BLK', 500, { blocks: [{ code: 'merge-conflict', from: ago(60) }] }),
        review('R-ITM', 400, { review_items: [{ status: 'open', severity: 'M', mark: 'fix' }] }),
        review('R-OK', 300),
        task('W1'),
      ],
      { maxReview: 3 },
    );
    stepF(q);
    expect(byId(q, 'R-BLK').parked).toBeUndefined();
    expect(byId(q, 'R-ITM').parked).toBeUndefined();
    expect(byId(q, 'R-OK').parked).toMatchObject({ by: 'auto-unblock', wait_kind: 'merge-ready' });
    // Only such tasks fill the column: nothing is capacity parked.
    const only = queueWith([review('R-BLK', 500, { blocks: [{ code: 'merge-conflict', from: ago(60) }] }), task('W1')], { maxReview: 1 });
    stepF(only);
    expect(byId(only, 'R-BLK').parked).toBeUndefined();
  });

  it('DOMAIN-CAP-REVIEW-1: a task set aside holds no domain slot, so nothing is parked for maxPerDomain', () => {
    readers();
    const aside = queueWith([review('R1', 300, { domain: 'core' }), task('W1', { domain: 'core' })], { maxPerDomain: 1 });
    expect(startable(aside)).toEqual(['W1']);
    stepF(aside);
    expect(byId(aside, 'R1').parked).toBeUndefined();
    // Running tasks fill the domain: parking the one set aside would free nothing.
    const full = queueWith([review('R1', 300, { domain: 'core' }), task('X', { status: 'running', domain: 'core' }), task('W1', { domain: 'core' })], { maxPerDomain: 1 });
    stepF(full);
    expect(byId(full, 'R1').parked).toBeUndefined();
    expect(startable(full)).toEqual([]);
    // A receive run on it (busy, but no merge run) holds no slot either.
    const receiving = queueWith([review('R1', 300, { domain: 'core' }), task('W1', { domain: 'core' })], { maxPerDomain: 1 });
    stepF(receiving, { busy: ['R1'], merging: [] });
    expect(byId(receiving, 'R1').parked).toBeUndefined();
  });

  it('a full maxPerDomain (a delivered task whose attempt still says running) and a full maxDb of idle review tasks park one so the waiting task starts', () => {
    readers();
    const stuck = { id: 'a2', state: 'running', reserved: ago(400), started: ago(400) };
    const dom = queueWith([review('R1', 300, { domain: 'core', attempts: [stuck] }), task('W1', { domain: 'core' })], { maxPerDomain: 1 });
    expect(startable(dom)).toEqual([]);
    stepF(dom);
    expect(byId(dom, 'R1').parked?.reason).toMatch(/domain core \(maxPerDomain 1\) is full/);
    expect(startable(dom)).toEqual(['W1']);
    const db = queueWith([review('R1', 300, { migr_tens: 1 }), task('W1', { migr_tens: 1 })], { maxDb: 1 });
    expect(startable(db)).toEqual([]);
    stepF(db);
    expect(byId(db, 'R1').parked?.reason).toMatch(/DB slots \(maxDb 1\) is full/);
    expect(startable(db)).toEqual(['W1']);
  });
});

describe('item 2: more wait kinds park', () => {
  const kind = (o: any) => AU.waitKindOf(o, { resolved: [], question: {} })?.kind ?? null;

  it('another open block, open review items and a running attempt that delivered are waits with no agent', () => {
    for (const code of ['merge-conflict', 'merge-stopped', 'merge-guard', 'merge-hold', 'run-hung', 'other'])
      expect(kind(review('A', 300, { blocks: [{ code, from: ago(60) }] }))).toBe('blocked');
    expect(kind(review('A', 300, { review_items: [{ status: 'open', severity: 'M', mark: 'fix' }] }))).toBe('review-items');
    // A deferred LOW holds nothing (as conflicts.js idlePartial).
    expect(kind(review('A', 300, { review_items: [{ status: 'open', severity: 'L', mark: 'defer' }] }))).toBe('merge-ready');
    readers();
    // Still marked running, but it delivered after the attempt began: no agent works on it.
    const stuck = { id: 'a2', state: 'running', reserved: ago(400), started: ago(400) };
    const q = queueWith([review('S', 300, { attempts: [stuck], owned_files: ['lib/shared.ts'] }), task('W1', { owned_files: ['lib/shared.ts'] })]);
    stepF(q);
    expect(byId(q, 'S').parked).toMatchObject({ by: 'auto-unblock' });
    // A running attempt that began after the last delivery is a live round: never parked.
    const round = { id: 'a3', state: 'running', reserved: ago(10), started: ago(10) };
    const q2 = queueWith([review('S', 300, { attempts: [round], owned_files: ['lib/shared.ts'] }), task('W1', { owned_files: ['lib/shared.ts'] })]);
    stepF(q2);
    expect(byId(q2, 'S').parked).toBeUndefined();
  });

  it('cicd-RV49: a running attempt that delivered under 2 min ago is left to wind down; after that it parks', () => {
    readers();
    const stuck = () => ({ id: 'a2', state: 'running', reserved: ago(400), started: ago(400) });
    const fresh = queueWith([review('S', 1, { attempts: [stuck()], owned_files: ['lib/shared.ts'] }), task('W1', { owned_files: ['lib/shared.ts'] })]);
    stepF(fresh);
    expect(byId(fresh, 'S').parked).toBeUndefined();
    const later = queueWith([review('S', 3, { attempts: [stuck()], owned_files: ['lib/shared.ts'] }), task('W1', { owned_files: ['lib/shared.ts'] })]);
    stepF(later);
    expect(byId(later, 'S').parked).toMatchObject({ by: 'auto-unblock' });
  });
});

// AUDIT-QUEUE-1 (Q2): a park helps only a waiter that could start once the files are free.
describe('AUDIT-QUEUE-1: a waiter that could not start anyway parks nobody', () => {
  const shared = { owned_files: ['lib/shared.ts'] };
  const parkedIds = (q: any) => {
    readers();
    const r = stepF(q);
    const ids = q.tasks.filter((o: any) => o.parked).map((o: any) => o.id);
    expect(r.lines.filter((l: string) => l.startsWith('AUTO-PARK'))).toHaveLength(ids.length);
    return ids;
  };
  const withHolder = (w: Record<string, unknown>, more: any[] = [], extra: Record<string, unknown> = {}) => ({
    ...queueWith([review('R1', 300, shared), task('W1', { ...shared, ...w }), ...more]),
    ...extra,
  });

  it('red first: it depends on the holder, or on another unfinished task', () => {
    expect(parkedIds(withHolder({ depends_on: ['R1'] }))).toEqual([]);
    expect(parkedIds(withHolder({ depends_on: ['T2'] }, [task('T2', { status: 'running' })]))).toEqual([]);
    expect(parkedIds(withHolder({ depends_on: ['T2'] }, [task('T2', { status: 'done' })]))).toEqual(['R1']);
  });

  it('red first: it has its own open question or an open block; answered, it counts', () => {
    expect(parkedIds(withHolder({ waiting_on: ['q-w1'] }))).toEqual([]);
    expect(parkedIds(withHolder({ waiting_on: ['q-w1'] }, [], { resolved: ['q-w1'] }))).toEqual(['R1']);
    expect(parkedIds(withHolder({ blocks: [{ code: 'gate-red', from: ago(60) }] }))).toEqual([]);
  });

  it('red first: it is outside a focus that keeps the rest out; with rest fill, or inside the focus, it counts', () => {
    const focus = (order: string[], rest: string) => ({ focus: { order, rest, from: ago(60) } });
    const other = () => [task('F1')];
    expect(parkedIds(withHolder({}, other(), focus(['task:F1'], 'wait')))).toEqual([]);
    expect(parkedIds(withHolder({}, other(), focus(['task:F1'], 'fill')))).toEqual(['R1']);
    expect(parkedIds(withHolder({}, other(), focus(['task:W1'], 'wait')))).toEqual(['R1']);
  });

  it('a waiter held by two file holders still gets both parked, and then starts', () => {
    const q = queueWith([
      review('R1', 300, { owned_files: ['lib/a.ts'] }),
      review('R2', 200, { owned_files: ['lib/b.ts'] }),
      task('W1', { owned_files: ['lib/a.ts', 'lib/b.ts'] }),
    ]);
    expect(parkedIds(q)).toEqual(['R1', 'R2']);
    expect(startable(q)).toEqual(['W1']);
  });

  it('a waiter that counts still gets its park beside one that does not, and only it is named', () => {
    const q = withHolder({ depends_on: ['R1'] }, [task('W2', shared)]);
    expect(parkedIds(q)).toEqual(['R1']);
    expect(byId(q, 'R1').parked.reason).toMatch(/its claim blocked W2$/);
  });
});

describe('item 3: a parked task frees its per-domain and DB slot', () => {
  it('acceptance 2: a parked task no longer counts in perDomain or the DB count', () => {
    readers();
    // Its attempt still says running, so it holds a domain slot (a task set aside holds none, parked or not).
    const r = review('R1', 300, { domain: 'core', migr_tens: 1, attempts: [{ id: 'a1', state: 'running', reserved: ago(400), started: ago(400) }] });
    const q = queueWith([r, task('X', { status: 'running', domain: 'core' })]);
    expect(G.spaceUse(q, { now: NOW, busy: new Set() }).perDomain.get('core')).toBe(2);
    expect(G.spaceUse(q, { now: NOW, busy: new Set() }).db).toBe(1);
    r.parked = { by: 'owner', at: ago(5) } as any;
    const use = G.spaceUse(q, { now: NOW, busy: new Set() });
    expect(use.perDomain.get('core')).toBe(1);
    expect(use.db).toBe(0);
  });
});

describe('item 4 and 5: reclaim on every pulse; an auto park never passes a hard conflict', () => {
  const holder = (id = 'H', extra: Record<string, unknown> = {}) =>
    task(id, { status: 'running', owned_files: ['lib/shared.ts'], attempts: [{ id: 'h1', state: 'running', reserved: ago(5) }], ...extra });
  const parkedP = (extra: Record<string, unknown> = {}) =>
    review('P', 300, { owned_files: ['lib/shared.ts'], parked: { by: 'auto-unblock', at: ago(60), reason: 'x', wait_kind: 'merge-ready' }, ...extra });

  it('acceptance 3a: the pulse reclaims a parked task whose holder is done', () => {
    readers();
    const q = queueWith([parkedP({ parked: { by: 'auto-unblock', at: ago(60), reason: 'x', reclaim: { at: ago(30), with: 'H', text: 'x' } } }), holder()]);
    stepF(q);
    expect(byId(q, 'P').parked?.reclaim).toBeTruthy();
    byId(q, 'H').status = 'done';
    const r = stepF(q);
    expect(byId(q, 'P').parked).toBeUndefined();
    expect(r.changed).toBe(true);
    expect(r.lines).toContainEqual(expect.stringMatching(/^RECLAIMED P: /));
    expect(r.rows).toContainEqual(expect.objectContaining({ id: 'P', event: 'auto-continued' }));
  });

  it('acceptance 3b: under soft locks an auto-parked task still refuses a hard conflict on resume and continue', () => {
    readers();
    setLocks({ mode: 'soft', hard: ['lib/shared.ts'] });
    const q = queueWith([parkedP(), holder()]);
    expect(C.claimConflictParts(byId(q, 'P'), q.tasks).hard).toMatchObject({ type: 'file', with: 'H' });
    expect(C.resumeClaimRefusal(byId(q, 'P'), q.tasks, NOW)).toMatch(/^P: cannot resume: file lib\/shared\.ts is owned by H/);
    const r = F.proceed(q, ['P'], { by: 'owner' });
    expect(r.still).toEqual([]);
    expect(byId(q, 'P').parked.reclaim).toMatchObject({ with: 'H' });
    // An owner_db object is hard in any mode.
    setLocks({ mode: 'soft', hard: [] });
    const q2 = queueWith([parkedP({ owner_db: ['fn_x'] }), holder('H', { owned_files: [], owner_db: ['fn_x'] })]);
    expect(C.isHardConflict(C.claimConflictParts(byId(q2, 'P'), q2.tasks).hard)).toBe(true);
    expect(C.resumeClaimRefusal(byId(q2, 'P'), q2.tasks, NOW)).toMatch(/cannot resume: DB function fn_x/);
  });

  it('a soft overlap only still goes ahead under soft locks, with a SOFT LOCK line', () => {
    readers();
    setLocks({ mode: 'soft', hard: [] });
    const q = queueWith([parkedP(), holder()]);
    expect(C.claimConflictParts(byId(q, 'P'), q.tasks)).toMatchObject({ hard: null, soft: [{ with: 'H' }] });
    expect(C.resumeClaimRefusal(byId(q, 'P'), q.tasks, NOW)).toBeNull();
    const r = F.proceed(q, ['P'], { by: 'owner' });
    expect(r.still).toEqual(['P']);
    expect(F.waitsLines(r.waits, { tasks: q.tasks })).toEqual([expect.stringMatching(/^SOFT LOCK P: file lib\/shared\.ts is owned by H; continued anyway/)]);
  });
});
