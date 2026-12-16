// =============================================================
// parkRelease.test.ts: a parked task releases its file claims (PARK-RELEASE-1, lib/logic/conflicts.js releasedNow,
// activeFor, claimConflict, releasedLines; lib/logic/focus.js proceed, waitsLines, reclaimReady).
// Owner 14.12, case OWN-2: held in review on 12.12, it kept owning CHANGELOG.md and two more files for two days and held
// back CHANGELOG-REWRITE-1 (fill: "file X is owned by OWN-2"). Red first: a held review task blocks a waiting task on
// the same file; after the fix it does not, its owned_files stay recorded, and continue claims them again or waits.
// Pure logic only: no process, no CLI.
// =============================================================
import { describe, it, expect } from 'vitest';
import { pinHardLocks } from './helpers/hardLocks';

// A held task blocks a waiting one only under the hard lock (LOCK-SOFT-2).
pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;

const NOW_ISO = '2026-12-14T08:00:00.000Z';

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

const review = (id: string, extra: Record<string, unknown> = {}) =>
  task(id, { status: 'review', branch: `queue/${id}`, delivered: '2026-12-12T10:00:00.000Z', ...extra });

const queueWith = (tasks: any[]) => ({
  tasks,
  resolved: [],
  projects: {},
  limits: { maxConcurrent: 20, maxPerDomain: 5 },
});

const ids = (sel: any[]) => sel.map((v) => v.id ?? v.o?.id);

// PARTIAL-RELEASE-1: what a merged PARTIAL delivery that waits for its continuation looks like (SETTINGS-CUT-B, 14.12).
const partial = (extra: Record<string, unknown> = {}) => ({
  delivered_partial: true,
  merge_commit: '86fe400c',
  delivered: '2026-12-14T15:00:00.000Z',
  report_received: Date.parse('2026-12-14T15:10:00.000Z'),
  t_merge: '2026-12-14T17:44:43.000Z',
  resumed: [{ round: 1, reason: 'context', time: '2026-12-14T15:33:00.000Z' }],
  attempts: [{ id: 'a1', state: 'ended', reserved: '2026-12-14T15:33:00.000Z', outcome: 'delivered' }],
  review_items: [{ id: 'r1', status: 'closed' }],
  wiring: [{ id: 'w1', status: 'closed' }],
  ...extra,
});

describe('red first: an idle merged partial releases its file claims (PARTIAL-RELEASE-1)', () => {
  const AFTER = Date.parse('2026-12-14T18:00:00.000Z');

  it('the case SETTINGS-CUT-B: merged as a partial, nothing running, it no longer blocks SETTINGS-CUT-B2', () => {
    const b = review('SETTINGS-CUT-B', { owned_files: ['lib/a.js', 'lib/b.js'], ...partial() });
    const b2 = task('SETTINGS-CUT-B2', { owned_files: ['lib/a.js'] });
    expect(L.idlePartial(b, AFTER)).toBe(true);
    expect(L.releasedNow(b, AFTER)).toBe(true);
    expect(L.blockers(b2, [b, b2], [])).toEqual([]);
    // Its owned_files stay recorded.
    expect(b.owned_files).toEqual(['lib/a.js', 'lib/b.js']);
  });

  it('holds its claims when any part of the rule fails', () => {
    const holds = (extra: Record<string, unknown>, status = 'review') =>
      L.idlePartial(review('B', { ...partial(), ...extra, status }), AFTER);
    expect(holds({})).toBe(true);
    expect(holds({ delivered_partial: false })).toBe(false);
    expect(holds({ merge_commit: undefined })).toBe(false);
    expect(holds({ t_merge: undefined })).toBe(false);
    expect(holds({}, 'running')).toBe(false);
    expect(holds({}, 'done')).toBe(false);
    // Resumed after the merge: the continuation is working, so it owns its files again.
    expect(holds({ resumed: [{ round: 2, reason: 'context', time: '2026-12-14T17:50:00.000Z' }] })).toBe(false);
    // Delivered again after the merge (the continuation's report): receive and merge follow, it holds.
    expect(holds({ report_received: Date.parse('2026-12-14T17:50:00.000Z') })).toBe(false);
    expect(holds({ delivered: '2026-12-14T17:50:00.000Z' })).toBe(false);
    // A running attempt, or a live reservation.
    expect(holds({ attempts: [{ id: 'a2', state: 'running', reserved: '2026-12-14T17:55:00.000Z' }] })).toBe(false);
    expect(holds({ attempts: [{ id: 'a2', state: 'reserved', reserved: '2026-12-14T17:55:00.000Z' }] })).toBe(false);
    // An expired reservation never ran: idle.
    expect(holds({ attempts: [{ id: 'a2', state: 'reserved', reserved: '2026-12-14T10:00:00.000Z' }] })).toBe(true);
    // An open review item that is not a deferred LOW: the orchestrator still edits those files.
    expect(holds({ review_items: [{ id: 'r2', status: 'open' }] })).toBe(false);
    // AUTO-UNBLOCK-1: open wiring does not hold them (the orchestrator wires hotspots the task does not own).
    expect(holds({ wiring: [{ id: 'w2', status: 'open' }] })).toBe(true);
    // An open block.
    expect(holds({ blocks: [{ code: 'merge-conflict', from: '2026-12-14T17:50:00.000Z' }] })).toBe(false);
    expect(holds({ blocks: [{ code: 'merge-conflict', from: '2026-12-14T17:00:00.000Z', to: '2026-12-14T17:10:00.000Z' }] })).toBe(true);
  });

  it('releasedLines names an idle partial in its own words, and keeps the parked wording', () => {
    const tasks = [
      review('SETTINGS-CUT-B', { owned_files: ['a.js', 'b.js'], ...partial() }),
      review('OWN-2', { owned_files: ['x.js'], parked: { by: 'owner', at: NOW_ISO } }),
    ];
    expect(L.releasedList(tasks, AFTER).map((x: any) => x.id)).toEqual(['SETTINGS-CUT-B', 'OWN-2']);
    const lines = L.releasedLines(tasks, { now: AFTER });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^RELEASED by parked tasks: OWN-2 \(x\.js\);/);
    expect(lines[1]).toMatch(/^RELEASED by an idle partial merge: SETTINGS-CUT-B \(2 files\);/);
    expect(lines[1]).toMatch(/ravenseat resume <id> --reason context/);
    expect(L.releasedLines([tasks[0]], { now: AFTER })).toHaveLength(1);
  });
});

describe('red first: a parked (held) review task does not block other tasks on owned_files', () => {
  it('the case OWN-2: held in review, CHANGELOG-REWRITE-1 on CHANGELOG.md is no longer blocked', () => {
    const own = review('OWN-2', { owned_files: ['CHANGELOG.md', 'lib/queueConfig.js'] });
    const rewrite = task('CHANGELOG-REWRITE-1', { owned_files: ['CHANGELOG.md'] });
    const q = queueWith([own, rewrite]);
    // Not held: the review task owns the file, so the waiting one is blocked (the old rule stays for unparked work).
    expect(L.blockers(rewrite, q.tasks, q.resolved).join(' ')).toMatch(/CHANGELOG\.md is owned by OWN-2/);
    expect(L.park(q, ['OWN-2'], { by: 'owner', now: NOW_ISO }).error).toEqual([]);
    expect(L.blockers(rewrite, q.tasks, q.resolved)).toEqual([]);
    expect(ids(L.selectNext(q, Date.parse(NOW_ISO)))).toContain('CHANGELOG-REWRITE-1');
    // Its owned_files stay recorded.
    expect(own.owned_files).toEqual(['CHANGELOG.md', 'lib/queueConfig.js']);
  });

  it('a folder entry and a shared_patch path are released too; a parking whose date passed claims again', () => {
    const held = review('H', { owned_files: ['docs/'], parked: { by: 'owner', at: NOW_ISO } });
    const patcher = task('P', { owned_files: [], shared_patch: ['docs/a.md'] });
    expect(L.blockers(patcher, [held, patcher], [])).toEqual([]);
    const ended = review('E', { owned_files: ['docs/'], parked: { by: 'owner', at: NOW_ISO, to: '2020-01-01T00:00:00.000Z' } });
    expect(L.blockers(patcher, [ended, patcher], []).join(' ')).toMatch(/owned by E/);
  });
});

describe('releasedNow and releasedLines (one line for show and fill)', () => {
  it('only an active parked task with files releases; one line names it', () => {
    const tasks = [
      review('OWN-2', { owned_files: ['CHANGELOG.md', 'a.js', 'b.md'], parked: { by: 'owner', at: NOW_ISO } }),
      review('ONE', { owned_files: ['x.js'], parked: { by: 'owner', at: NOW_ISO } }),
      review('NOFILES', { owned_files: [], parked: { by: 'owner', at: NOW_ISO } }),
      task('W', { parked: { by: 'owner', at: NOW_ISO } }),
      review('R'),
    ];
    expect(L.releasedNow(tasks[0])).toBe(true);
    expect(L.releasedNow(tasks[3])).toBe(false); // waiting never claimed
    expect(L.releasedNow(tasks[4])).toBe(false);
    expect(L.releasedList(tasks).map((x: any) => x.id)).toEqual(['OWN-2', 'ONE']);
    const lines = L.releasedLines(tasks);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^RELEASED by parked tasks: OWN-2 \(3 files\), ONE \(x\.js\);/);
    expect(lines[0]).toMatch(/ravenseat continue <id>/);
    expect(L.releasedLines([review('R')])).toEqual([]);
  });
});

describe('continue claims again when free, waits when taken, never steals', () => {
  it('free: the held task is off hold and owns its files again', () => {
    const own = review('OWN-2', { owned_files: ['CHANGELOG.md'] });
    const other = task('W', { owned_files: ['CHANGELOG.md'] });
    const q = queueWith([own, other]);
    L.park(q, ['OWN-2'], { by: 'owner', now: NOW_ISO });
    const r = L.continue(q, ['OWN-2'], { by: 'owner', now: NOW_ISO });
    expect(r.still).toEqual(['OWN-2']);
    expect(r.waits).toBeUndefined();
    expect(own.parked).toBeUndefined();
    expect(L.blockers(other, q.tasks, q.resolved).join(' ')).toMatch(/owned by OWN-2/);
  });

  it('taken: the held task stays released and waits with the blocker named; the new owner keeps the file', () => {
    const own = review('OWN-2', { owned_files: ['CHANGELOG.md'] });
    const rewrite = task('CHANGELOG-REWRITE-1', { owned_files: ['CHANGELOG.md'] });
    const q = queueWith([own, rewrite]);
    L.park(q, ['OWN-2'], { by: 'owner', now: NOW_ISO });
    rewrite.status = 'running'; // started while OWN-2 was parked
    const r = L.continue(q, ['OWN-2'], { by: 'owner', now: NOW_ISO });
    expect(r.still).toEqual([]);
    expect(r.waits).toEqual([
      { id: 'OWN-2', with: 'CHANGELOG-REWRITE-1', text: 'file CHANGELOG.md is owned by CHANGELOG-REWRITE-1' },
    ]);
    expect(own.parked?.reclaim?.with).toBe('CHANGELOG-REWRITE-1');
    // Never steals: the running task is not blocked by OWN-2, and OWN-2 is still held (merges skip it).
    expect(L.releasedNow(own)).toBe(true);
    const lines = L.waitsLines(r.waits, { tasks: q.tasks });
    expect(lines[0]).toMatch(/^WAITS OWN-2: file CHANGELOG\.md is owned by CHANGELOG-REWRITE-1; .*fill claims them again/);
    // fill: still taken, nothing claimed.
    expect(L.reclaimReady(q)).toEqual([]);
    expect(own.parked).toBeDefined();
    // The other task is done: the next fill claims the files again (the branch keeps its commits; a file changed on
    // main meanwhile goes the normal fix-round or merge conflict path).
    rewrite.status = 'done';
    expect(L.reclaimReady(q)).toEqual(['OWN-2']);
    expect(own.parked).toBeUndefined();
    expect(own.branch).toBe('queue/OWN-2');
  });

  it('reclaimReady leaves a held task alone when continue was never asked', () => {
    const own = review('H', { parked: { by: 'owner', at: NOW_ISO } });
    expect(L.reclaimReady(queueWith([own]))).toEqual([]);
    expect(own.parked).toBeDefined();
  });

  it('claimConflict ignores an idle merged partial as an owner (PARTIAL-RELEASE-1)', () => {
    const idle = review('B', { owned_files: ['x.js'], ...partial() });
    const w = task('W', { owned_files: ['x.js'] });
    expect(L.claimConflict(w, [idle, w])).toBeNull();
    // The other way round: the idle partial asking to claim again sees the running owner.
    w.status = 'running';
    expect(L.claimConflict(idle, [idle, w])).toMatchObject({ with: 'W', name: 'x.js' });
  });

  it('a parked waiting task continues as an ordinary waiting task with the blocker named', () => {
    const w = task('W', { owned_files: ['CHANGELOG.md'], parked: { by: 'owner', at: NOW_ISO } });
    const run = task('RUN', { status: 'running', owned_files: ['CHANGELOG.md'] });
    const q = queueWith([w, run]);
    const r = L.continue(q, ['W'], { by: 'owner', now: NOW_ISO });
    expect(r.still).toEqual(['W']);
    expect(w.parked).toBeUndefined();
    expect(r.waits[0]).toMatchObject({ id: 'W', with: 'RUN' });
    expect(L.waitsLines(r.waits, { tasks: q.tasks })[0]).toMatch(/ordinary waiting task/);
    expect(L.blockers(w, q.tasks, q.resolved).join(' ')).toMatch(/owned by RUN/);
  });
});
