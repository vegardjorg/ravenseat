// =============================================================
// parkRelease.test.ts: a parked task releases its file claims (PARK-RELEASE-1, lib/logic/conflicts.js releasedNow,
// activeFor, claimConflict, releasedLines; lib/logic/focus.js proceed, waitsLines, reclaimReady).
// Owner 14.12, case OWN-2: held in review on 12.12, it kept owning CHANGELOG.md and two more files for two days and held
// back CHANGELOG-REWRITE-1 (fill: "file X is owned by OWN-2"). Red first: a held review task blocks a waiting task on
// the same file; after the fix it does not, its owned_files stay recorded, and continue claims them again or waits.
// Pure logic only: no process, no CLI.
// =============================================================
import { describe, it, expect } from 'vitest';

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
