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

// TEST-CONSOLIDATE-2 (merged in, the soft-listed cases): cicd-RV95 (BM-RV12-RED-1 security L1). A protected path the
// CONFIG softens to a warning (a widened mergeGuard.warnOnly pattern, or a dependency file under dependencyFiles "warn")
// lands in assessGuard's `eased` list, so the batch plan (batchMerge.guardStopText) sends the task solo. The default
// test folders stay in the batch.
describe('cicd-RV95: config-softened protected paths go solo', () => {
  const soft = (paths: string[], extra: Record<string, unknown> = {}) =>
    guard(paths, { protectedPaths: ['guarded/**', 'plugin/', 'package.json'], ...extra });

  it('a broad warnOnly pattern softens the path, but it is eased and named, even under stopAll', () => {
    for (const stopAll of [false, true]) {
      const r = soft(['guarded/g.txt'], { warnOnly: ['**/__tests__/', 'guarded/**'], stopAll });
      expect(r.stop).toBe(false);
      expect(r.guardWarned.map((x: { path: string }) => x.path)).toEqual(['guarded/g.txt']);
      expect(r.eased).toEqual(['guarded/g.txt']);
      expect(BM.guardStopText(r)).toBe('guarded/g.txt');
    }
  });

  it('a default test folder warning stays in the batch, also with a widened warnOnly list', () => {
    const r = soft(['plugin/x/__tests__/a.test.ts'], { warnOnly: ['**/__tests__/', 'guarded/**'] });
    expect(r.guardWarned.length).toBe(1);
    expect(r.eased).toEqual([]);
    expect(BM.guardStopText(r)).toBeNull();
  });

  it('a dependency file under dependencyFiles "warn" warns and is eased; under "stop" it stops', () => {
    const warn = soft(['package.json'], { dependencyFiles: 'warn' });
    expect(warn.stop).toBe(false);
    expect(warn.warned).toEqual(['package.json']);
    expect(warn.eased).toEqual(['package.json']);
    expect(BM.guardStopText(warn)).toBe('package.json');
    const stop = soft(['package.json']);
    expect(stop.stop).toBe(true);
    expect(stop.eased).toEqual([]);
  });

  it('mode "warn" eases nothing (the batch plan always passes mode "stop")', () => {
    const r = soft(['guarded/g.txt', 'package.json'], { mode: 'warn', dependencyFiles: 'warn', warnOnly: ['guarded/**'] });
    expect(r.eased).toEqual([]);
  });
});
