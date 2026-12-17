// =============================================================
// parkDeps.test.ts: PARK-DEP-CHECK-1, a dependency on a parked task (lib/logic/validate.js).
//
// add and edit refuse a depends_on that names a parked task, or a task whose own chain reaches one, naming the parked
// task, its park reason and the fix; --reason lets a deliberate wait through. Since FRICTION-SMALL-1 add and edit warn
// instead (parkedDependencyWarnings, one WARNING line per dependency); parkedDependencyError keeps the refusal text. `ravenseat park` lists the open tasks that
// now wait on the parked one (parkedDependentsLines). Pure functions only: no CLI run, no queue file.
// =============================================================
import { describe, it, expect } from 'vitest';

type Task = {
  id: string;
  status: string;
  depends_on?: string[];
  parked?: { by: string; at: string; reason?: string; to?: string };
};

/* eslint-disable @typescript-eslint/no-require-imports */
const V = require('../../../../plugin/scripts/orchestrator/lib/logic/validate.js') as {
  parkedVia: (dep: string, tasks: Task[], option?: { now?: number }) => { parked: Task; path: string[] } | null;
  parkedDependencyError: (
    o: Task,
    tasks: Task[],
    option?: { now?: number; earlier?: string[]; reason?: string | null; cli?: string },
  ) => string[];
  parkedDependencyWarnings: (
    o: Task,
    tasks: Task[],
    option?: { now?: number; earlier?: string[]; reason?: string | null; cli?: string },
  ) => string[];
  parkedDependents: (id: string, tasks: Task[]) => { id: string; path: string[] }[];
  parkedDependentsLines: (ids: string[], tasks: Task[], option?: { cli?: string }) => string[];
};
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const PARKED = { by: 'owner', at: '2026-12-14T00:00:00.000Z', reason: 'scope freeze 14.12' };
const t = (id: string, field: Partial<Task> = {}): Task => ({ id, status: 'waiting', ...field });

const base = (): Task[] => [
  t('PLANREV-D', { parked: PARKED }),
  t('MID-1', { depends_on: ['PLANREV-D'] }),
  t('FREE-1'),
  t('DONE-1', { status: 'done', depends_on: ['PLANREV-D'] }),
];

describe('parkedDependencyError (add and edit)', () => {
  it('refuses a dependency on a parked task, naming it, its park reason and the fix', () => {
    const n = t('TRIAGE-SKIP-1', { depends_on: ['PLANREV-D'] });
    const f = V.parkedDependencyError(n, [...base(), n], { now: NOW });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatch(/^depends_on PLANREV-D waits on the parked task PLANREV-D \(parked: scope freeze 14\.12\)/);
    expect(f[0]).toMatch(/ravenseat continue PLANREV-D/);
    expect(f[0]).toMatch(/Drop the dependency/);
    expect(f[0]).toMatch(/--reason/);
  });

  it('refuses a chain through a waiting task to a parked one', () => {
    const n = t('PLANREVIEW-GRANT-1', { depends_on: ['FREE-1', 'MID-1'] });
    const f = V.parkedDependencyError(n, [...base(), n], { now: NOW });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatch(/^depends_on MID-1 waits on the parked task PLANREV-D through MID-1 -> PLANREV-D \(parked: scope freeze/);
  });

  it('passes with --reason (a deliberate wait)', () => {
    const n = t('X-1', { depends_on: ['PLANREV-D'] });
    expect(V.parkedDependencyError(n, [...base(), n], { now: NOW, reason: 'waits for the freeze to lift' })).toEqual([]);
    // A blank reason is no reason.
    expect(V.parkedDependencyError(n, [...base(), n], { now: NOW, reason: '  ' })).toHaveLength(1);
  });

  it('an edit checks only the new entries, so an old wait never blocks an unrelated edit', () => {
    const o = t('MID-1', { depends_on: ['PLANREV-D', 'FREE-1'] });
    expect(V.parkedDependencyError(o, [...base(), o], { now: NOW, earlier: ['PLANREV-D'] })).toEqual([]);
  });

  it('no error for a free dependency, a done chain link, a lapsed park, or a closed task', () => {
    const free = t('X-2', { depends_on: ['FREE-1'] });
    expect(V.parkedDependencyError(free, [...base(), free], { now: NOW })).toEqual([]);
    // Through a done task: it blocks nothing, so the walk stops there.
    const viaDone = t('X-3', { depends_on: ['DONE-1'] });
    expect(V.parkedDependencyError(viaDone, [...base(), viaDone], { now: NOW })).toEqual([]);
    const lapsed = [t('P-1', { parked: { ...PARKED, to: '2026-12-15T00:00:00.000Z' } })];
    const n = t('X-4', { depends_on: ['P-1'] });
    expect(V.parkedDependencyError(n, [...lapsed, n], { now: NOW })).toEqual([]);
    const closed = t('X-5', { status: 'cancelled', depends_on: ['PLANREV-D'] });
    expect(V.parkedDependencyError(closed, [...base(), closed], { now: NOW })).toEqual([]);
  });

  it('a cycle in the chain ends the walk', () => {
    const tasks = [t('C-1', { depends_on: ['C-2'] }), t('C-2', { depends_on: ['C-1'] })];
    expect(V.parkedVia('C-1', tasks, { now: NOW })).toBeNull();
  });
});

// FRICTION-SMALL-1: add and edit warn instead of refusing; the warning lines come from parkedDependencyWarnings.
describe('parkedDependencyWarnings (add and edit warn, never refuse)', () => {
  it('one WARNING line per dependency on a parked task, naming it, its park reason and ravenseat continue', () => {
    const n = t('TRIAGE-SKIP-1', { depends_on: ['PLANREV-D', 'FREE-1'] });
    const w = V.parkedDependencyWarnings(n, [...base(), n], { now: NOW });
    expect(w).toEqual([
      'WARNING: TRIAGE-SKIP-1 depends on PLANREV-D, which waits on the parked task PLANREV-D (parked: scope freeze 14.12); ' +
        'it cannot start until ravenseat continue PLANREV-D, or the dependency is dropped.',
    ]);
  });

  it('a chain gives the "through A -> B" wording', () => {
    const n = t('X-1', { depends_on: ['MID-1'] });
    const w = V.parkedDependencyWarnings(n, [...base(), n], { now: NOW });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/depends on MID-1, which waits on the parked task PLANREV-D through MID-1 -> PLANREV-D \(parked:/);
  });

  it('an earlier (unchanged) parked dependency on edit does not warn; a new one does', () => {
    const o = t('MID-1', { depends_on: ['PLANREV-D', 'FREE-1'] });
    expect(V.parkedDependencyWarnings(o, [...base(), o], { now: NOW, earlier: ['PLANREV-D'] })).toEqual([]);
    expect(V.parkedDependencyWarnings(o, [...base(), o], { now: NOW, earlier: ['FREE-1'] })).toHaveLength(1);
  });

  it('--reason silences it; a blank reason still warns', () => {
    const n = t('X-2', { depends_on: ['PLANREV-D'] });
    expect(V.parkedDependencyWarnings(n, [...base(), n], { now: NOW, reason: 'deliberate' })).toEqual([]);
    expect(V.parkedDependencyWarnings(n, [...base(), n], { now: NOW, reason: '  ' })).toHaveLength(1);
  });

  it('a done or cancelled task gets none, and the cli name is used', () => {
    for (const status of ['done', 'cancelled']) {
      const c = t('X-3', { status, depends_on: ['PLANREV-D'] });
      expect(V.parkedDependencyWarnings(c, [...base(), c], { now: NOW })).toEqual([]);
    }
    const n = t('X-4', { depends_on: ['PLANREV-D'] });
    expect(V.parkedDependencyWarnings(n, [...base(), n], { now: NOW, cli: 'rs' })[0]).toMatch(/until rs continue PLANREV-D/);
  });
});

describe('parkedDependents (ravenseat park lists the tasks that now wait on it)', () => {
  it('lists the open tasks that wait on it, directly and through a chain, one line each', () => {
    const tasks = [...base(), t('TOP-1', { depends_on: ['MID-1'] })];
    expect(V.parkedDependents('PLANREV-D', tasks).map((d) => d.id)).toEqual(['MID-1', 'TOP-1']);
    const lines = V.parkedDependentsLines(['PLANREV-D'], tasks);
    expect(lines).toEqual([
      'Now waits on parked PLANREV-D: MID-1; it cannot start until ravenseat continue PLANREV-D, or the dependency is dropped.',
      'Now waits on parked PLANREV-D: TOP-1 (through MID-1); it cannot start until ravenseat continue PLANREV-D, or the dependency is dropped.',
    ]);
  });

  it('is empty when nothing open waits on it', () => {
    expect(V.parkedDependentsLines(['FREE-1'], base())).toEqual([]);
  });
});
