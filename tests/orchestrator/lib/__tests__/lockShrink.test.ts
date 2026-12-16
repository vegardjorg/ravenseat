// =============================================================
// lockShrink.test.ts: a task in review with no agent holds only the files its branch changes vs the base
// (LOCK-SHRINK-1, lib/logic/conflicts.js claimOf, claimShrunk, shrunkLines, conflictPart, claimConflict).
// Owner 14.12 and 15.12: owned_files is a wide guess made at the start (SETTINGS-CUT-B held 81 files); while the task
// waits in review it blocked tasks on files it never touched, and a merged partial with nothing left unmerged still
// jammed the queue. Red first: before the fix the review task blocked on all 40 (or 80) files.
// Pure logic only: the branch diff reader is replaced, so no git and no process starts.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { pinHardLocks } from './helpers/hardLocks';

// The shrunk claim is measured by what still blocks: the hard lock (LOCK-SOFT-2).
pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;

const NOW = Date.parse('2026-12-15T08:00:00.000Z');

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

const files = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.js`);

// A delivered review task whose agent has ended (no live attempt).
const review = (id: string, owned: string[], extra: Record<string, unknown> = {}) =>
  task(id, {
    status: 'review',
    branch: `queue/${id}`,
    owned_files: owned,
    delivered: '2026-12-14T10:00:00.000Z',
    attempts: [{ id: 'a1', state: 'ended', reserved: '2026-12-14T09:00:00.000Z', outcome: 'delivered' }],
    ...extra,
  });

const queueWith = (tasks: any[]) => ({
  tasks,
  resolved: [],
  projects: {},
  limits: { maxConcurrent: 20, maxPerDomain: 5 },
});

const ids = (sel: any[]) => sel.map((v) => v.id ?? v.o?.id);

/** A reader that gives the diff per branch (undefined branch = unreadable), and counts its calls. */
function readerOf(diffs: Record<string, string[] | null>) {
  const calls: string[] = [];
  const fn = (branch: string) => {
    calls.push(branch);
    const d = diffs[branch];
    return d === undefined ? null : { key: `base ${branch}`, files: d };
  };
  return { fn, calls };
}

afterEach(() => C.setClaimDiffReader(null));

describe('a review task with no agent holds only its branch diff (LOCK-SHRINK-1)', () => {
  it('a 40-file claim with a 2-file diff does not block a task on one of the other 38, and blocks one on its 2', () => {
    const owned = files(40);
    C.setClaimDiffReader(readerOf({ 'queue/R': [owned[0], owned[1]] }).fn);
    const r = review('R', owned);
    const free = task('FREE', { owned_files: [owned[17]] });
    const taken = task('TAKEN', { owned_files: [owned[1]] });
    const q = queueWith([r, free, taken]);
    expect(L.blockers(free, q.tasks)).toEqual([]);
    expect(L.blockers(taken, q.tasks).join(' ')).toContain(`file ${owned[1]} is owned by R`);
    const sel = ids(L.selectNext(q, NOW));
    expect(sel).toContain('FREE');
    expect(sel).not.toContain('TAKEN');
    expect(r.owned_files).toHaveLength(40); // the record never changes
  });

  it('a folder entry in owned_files no longer blocks files under it the branch did not change', () => {
    C.setClaimDiffReader(readerOf({ 'queue/R': ['src/a/one.js'] }).fn);
    const r = review('R', ['src/a/']);
    expect(L.conflict(task('W', { owned_files: ['src/a/two.js'] }), r)).toBeNull();
    expect(L.conflict(task('V', { owned_files: ['src/a/one.js'] }), r)).toContain('src/a/one.js');
  });

  it('fails closed: no readable diff keeps the full claim', () => {
    C.setClaimDiffReader(readerOf({}).fn);
    const r = review('R', files(40));
    expect(C.claimOf(r, NOW)).toHaveLength(40);
    expect(C.claimShrunk(r, NOW)).toBe(false);
    expect(L.conflict(task('W', { owned_files: ['src/f30.js'] }), r)).toContain('src/f30.js');
  });

  it('fails closed when the reader throws', () => {
    C.setClaimDiffReader(() => {
      throw new Error('git gone');
    });
    expect(C.claimOf(review('R', files(3)), NOW)).toHaveLength(3);
  });

  it('a task with a live agent keeps its full claim (running, a review task with a running attempt or live reservation)', () => {
    const owned = files(10);
    C.setClaimDiffReader(readerOf({ 'queue/R': [owned[0]], 'queue/S': [owned[0]], 'queue/T': [owned[0]] }).fn);
    const running = task('S', { status: 'running', branch: 'queue/S', owned_files: owned });
    const fixRound = review('R', owned, { attempts: [{ id: 'a2', state: 'running', reserved: '2026-12-15T07:50:00.000Z' }] });
    const reserved = review('T', owned, {
      attempts: [{ id: 'a2', state: 'reserved', reserved: new Date(NOW - 60_000).toISOString() }],
    });
    for (const o of [running, fixRound]) expect(C.claimOf(o, NOW)).toHaveLength(10);
    expect(C.claimOf(reserved, NOW)).toHaveLength(10);
  });

  it('the git read is cached: one diff per review task for many checks', () => {
    const owned = files(40);
    const rd = readerOf({ 'queue/R': [owned[0]] });
    C.setClaimDiffReader(rd.fn);
    const r = review('R', owned);
    const waiting = Array.from({ length: 25 }, (_, i) => task(`W${i}`, { owned_files: [owned[i + 1]] }));
    const q = queueWith([r, ...waiting]);
    for (const w of waiting) L.blockers(w, q.tasks);
    L.selectNext(q, NOW);
    expect(rd.calls).toEqual(['queue/R']);
  });

  it('SHRUNK line for show and fill when a review task holds fewer files than it owns', () => {
    const owned = files(40);
    C.setClaimDiffReader(readerOf({ 'queue/R': [owned[0], owned[1]], 'queue/S': files(3) }).fn);
    const tasks = [review('R', owned), review('S', files(3))];
    expect(C.shrunkLines(tasks, NOW)).toEqual([
      'SHRUNK: R holds 2 of 40 files (its branch diff; resume claims the full list again)',
    ]);
    expect(L.releasedLines(tasks, { now: NOW })).toContain(
      'SHRUNK: R holds 2 of 40 files (its branch diff; resume claims the full list again)',
    );
  });
});

describe('resume claims the full list again with a conflict check (LOCK-SHRINK-1)', () => {
  it('claimConflict checks the shrunk task against its full owned_files', () => {
    const owned = files(40);
    C.setClaimDiffReader(readerOf({ 'queue/R': [owned[0], owned[1]] }).fn);
    const r = review('R', owned);
    const other = task('OTHER', { status: 'running', branch: 'queue/OTHER', owned_files: [owned[20]] });
    expect(C.claimShrunk(r, NOW)).toBe(true);
    expect(L.claimConflict(r, [r, other])).toMatchObject({ with: 'OTHER', name: owned[20] });
    expect(L.claimConflict(r, [r])).toBeNull();
  });

  it('after resume (a running attempt) the shrink is gone and the full claim holds', () => {
    const owned = files(40);
    C.setClaimDiffReader(readerOf({ 'queue/R': [owned[0]] }).fn);
    const r = review('R', owned, {
      attempts: [
        { id: 'a1', state: 'ended', reserved: '2026-12-14T09:00:00.000Z', outcome: 'delivered' },
        { id: 'a2', state: 'running', reserved: '2026-12-15T07:59:00.000Z' },
      ],
    });
    expect(C.claimShrunk(r, NOW)).toBe(false);
    expect(L.conflict(task('W', { owned_files: [owned[30]] }), r)).toContain(owned[30]);
  });
});

describe('invariant (owner 15.12): a merged partial with nothing left unmerged jams nothing', () => {
  it('0 running, one review task partial-merged owning 80 files, 30 waiting tasks on those files: next starts tasks', () => {
    const owned = files(80);
    C.setClaimDiffReader(readerOf({ 'queue/P': [] }).fn);
    // Open review item: idlePartial (PARTIAL-RELEASE-1) does not release it; the branch diff rule must.
    const p = review('P', owned, {
      delivered_partial: true,
      merge_commit: '86fe400c',
      t_merge: '2026-12-14T17:44:43.000Z',
      review_items: [{ id: 'r1', status: 'open' }],
    });
    const waiting = Array.from({ length: 30 }, (_, i) => task(`W${i}`, { owned_files: [owned[i * 2]] }));
    const q = queueWith([p, ...waiting]);
    expect(L.idlePartial(p, NOW)).toBe(false);
    expect(C.claimOf(p, NOW)).toEqual([]);
    expect(L.selectNext(q, NOW).length).toBeGreaterThan(0);
    for (const w of waiting) expect(L.blockers(w, q.tasks)).toEqual([]);
  });

  it('red-first counterpart: with the diff unreadable the same queue stays blocked (fail closed)', () => {
    C.setClaimDiffReader(readerOf({}).fn);
    const owned = files(80);
    const p = review('P', owned, { delivered_partial: true, review_items: [{ id: 'r1', status: 'open' }] });
    const waiting = Array.from({ length: 30 }, (_, i) => task(`W${i}`, { owned_files: [owned[i * 2]] }));
    expect(L.selectNext(queueWith([p, ...waiting]), NOW)).toEqual([]);
  });
});
