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

  it('other files in the protected folder still stop', () => {
    const g = MG.assessGuard({ changes: [change('plugin/scripts/orchestrator/lib/x.js')], ownedFiles: ['a.js'], protectedPaths: PROT });
    expect(g.stop).toBe(true);
  });

  it('the floor still stops, also under __tests__', () => {
    const g = MG.assessGuard({ changes: [change('.claude/__tests__/settings.json')], ownedFiles: ['a.js'], protectedPaths: PROT });
    expect(g.stop).toBe(true);
  });

  it('warnOnly [] gives the old stop back', () => {
    const g = MG.assessGuard({ changes: [change('plugin/scripts/orchestrator/__tests__/x.test.ts')], ownedFiles: ['a.js'], protectedPaths: PROT, warnOnly: [] });
    expect(g.stop).toBe(true);
  });
});
