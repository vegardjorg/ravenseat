// =============================================================
// batchGuardEased.test.ts: BM-RV12-RED-1. SEC-EASE-2 eased a protected path off the merge stop floor to a warning; the
// batch plan still sends such a task solo (SAFETY-ALWAYS-ON-1), through mergeGuard.assessGuard's `eased` list and
// batchMerge.guardStopText. Pure: no process, no git. The CLI smoke test is cicd-RV12 in batchMergeAudit2.e2e.test.ts.
// =============================================================

import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js') as any;
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js') as any;

const guard = (paths: string[], extra: Record<string, unknown> = {}) =>
  MG.assessGuard({
    changes: paths.map((p) => ({ status: 'M', paths: [p] })),
    ownedFiles: ['src/a.js'],
    protectedPaths: ['guarded/**', 'plugin/'],
    mode: 'stop',
    ...extra,
  });

describe('BM-RV12-RED-1: the batch plan stops on an eased protected path', () => {
  it('a protected path off the stop floor warns, lands in eased, and the batch plan names it', () => {
    const r = guard(['guarded/g.txt']);
    expect(r.stop).toBe(false);
    expect(r.eased).toEqual(['guarded/g.txt']);
    expect(BM.guardStopText(r)).toBe('guarded/g.txt');
  });

  it('a stop floor path stops: the violations are named, not eased', () => {
    const r = guard(['.claude/settings.json', 'guarded/g.txt']);
    expect(r.stop).toBe(true);
    expect(BM.guardStopText(r)).toBe('.claude/settings.json');
  });

  it('stopAll stops the path itself, so nothing is eased', () => {
    const r = guard(['guarded/g.txt'], { stopAll: true });
    expect(r.stop).toBe(true);
    expect(r.eased).toEqual([]);
    expect(BM.guardStopText(r)).toBe('guarded/g.txt');
  });

  it('a test folder warning (warnOnly) stays in the batch', () => {
    const r = guard(['plugin/x/__tests__/a.test.ts']);
    expect(r.guardWarned.length).toBe(1);
    expect(r.eased).toEqual([]);
    expect(BM.guardStopText(r)).toBeNull();
  });

  it('an owned or unprotected path gives no stop; at most three paths are named', () => {
    expect(BM.guardStopText(guard(['src/a.js', 'docs/x.md']))).toBeNull();
    expect(BM.guardStopText(guard(['guarded/1', 'guarded/2', 'guarded/3', 'guarded/4']))).toBe('guarded/1, guarded/2, guarded/3');
    expect(BM.guardStopText(null)).toBeNull();
  });
});
