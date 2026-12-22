// REVIEW-PILE (owner 11.12): a test file under a protected folder warns instead of stopping the merge; the rest of the
// protected folder and the floor still stop.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js');

const change = (p: string) => ({ status: 'M', paths: [p] });
const PROT = ['plugin/scripts/orchestrator/'];

describe('mergeGuard warnOnly', () => {
  it('a test file under a protected folder is a warning, not a stop', () => {
    const g = MG.assessGuard({ changes: [change('plugin/scripts/orchestrator/lib/__tests__/x.test.ts')], ownedFiles: ['a.js'], protectedPaths: PROT });
    expect(g.stop).toBe(false);
    expect(g.guardWarned.map((v: { path: string }) => v.path)).toEqual(['plugin/scripts/orchestrator/lib/__tests__/x.test.ts']);
  });

  // SEC-EASE-2 (owner 17.12): off the stop floor another protected file warns too, marked eased (the batch sends it
  // solo); mergeGuard.stopAll true gives the stop back.
  it('other files in the protected folder warn as eased; stopAll makes them stop', () => {
    const p = 'plugin/scripts/orchestrator/lib/x.js';
    const g = MG.assessGuard({ changes: [change(p)], ownedFiles: ['a.js'], protectedPaths: PROT });
    expect(g.stop).toBe(false);
    expect(g.guardWarned.map((v: { path: string }) => v.path)).toEqual([p]);
    expect(g.eased).toEqual([p]);
    const s = MG.assessGuard({ changes: [change(p)], ownedFiles: ['a.js'], protectedPaths: PROT, stopAll: true });
    expect(s.stop).toBe(true);
    expect(s.violations.map((v: { path: string }) => v.path)).toEqual([p]);
  });

  it('the floor still stops, also under __tests__', () => {
    const g = MG.assessGuard({ changes: [change('.claude/__tests__/settings.json')], ownedFiles: ['a.js'], protectedPaths: PROT });
    expect(g.stop).toBe(true);
  });

  it('under stopAll the test folder still only warns; warnOnly [] gives the old stop back', () => {
    const p = 'plugin/scripts/orchestrator/__tests__/x.test.ts';
    const w = MG.assessGuard({ changes: [change(p)], ownedFiles: ['a.js'], protectedPaths: PROT, stopAll: true });
    expect(w.stop).toBe(false);
    expect(w.eased).toEqual([]);
    const g = MG.assessGuard({ changes: [change(p)], ownedFiles: ['a.js'], protectedPaths: PROT, warnOnly: [], stopAll: true });
    expect(g.stop).toBe(true);
    // KS-S58 (review tests#1 L2): warnOnly [] without stopAll: the test file is an ordinary protected file, so it warns
    // as eased (no stop), never as a plain test-folder warning.
    const e = MG.assessGuard({ changes: [change(p)], ownedFiles: ['a.js'], protectedPaths: PROT, warnOnly: [] });
    expect(e.stop).toBe(false);
    expect(e.guardWarned.map((v: { path: string }) => v.path)).toEqual([p]);
    expect(e.eased).toEqual([p]);
  });
});
