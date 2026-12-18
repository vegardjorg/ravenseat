// =============================================================
// batchGuardSoftListed.test.ts: cicd-RV95 (BM-RV12-RED-1 security L1). A protected path the CONFIG softens to a warning
// (a widened mergeGuard.warnOnly pattern, or a dependency file under dependencyFiles "warn") lands in assessGuard's
// `eased` list, so the batch plan (batchMerge.guardStopText) sends the task solo. The default test folders stay in the
// batch. Pure: no process, no git.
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
    protectedPaths: ['guarded/**', 'plugin/', 'package.json'],
    mode: 'stop',
    ...extra,
  });

describe('cicd-RV95: config-softened protected paths go solo', () => {
  it('a broad warnOnly pattern softens the path, but it is eased and named, even under stopAll', () => {
    for (const stopAll of [false, true]) {
      const r = guard(['guarded/g.txt'], { warnOnly: ['**/__tests__/', 'guarded/**'], stopAll });
      expect(r.stop).toBe(false);
      expect(r.guardWarned.map((x: { path: string }) => x.path)).toEqual(['guarded/g.txt']);
      expect(r.eased).toEqual(['guarded/g.txt']);
      expect(BM.guardStopText(r)).toBe('guarded/g.txt');
    }
  });

  it('a default test folder warning stays in the batch, also with a widened warnOnly list', () => {
    const r = guard(['plugin/x/__tests__/a.test.ts'], { warnOnly: ['**/__tests__/', 'guarded/**'] });
    expect(r.guardWarned.length).toBe(1);
    expect(r.eased).toEqual([]);
    expect(BM.guardStopText(r)).toBeNull();
  });

  it('a dependency file under dependencyFiles "warn" warns and is eased; under "stop" it stops', () => {
    const warn = guard(['package.json'], { dependencyFiles: 'warn' });
    expect(warn.stop).toBe(false);
    expect(warn.warned).toEqual(['package.json']);
    expect(warn.eased).toEqual(['package.json']);
    expect(BM.guardStopText(warn)).toBe('package.json');
    const stop = guard(['package.json']);
    expect(stop.stop).toBe(true);
    expect(stop.eased).toEqual([]);
  });

  it('mode "warn" eases nothing (the batch plan always passes mode "stop")', () => {
    const r = guard(['guarded/g.txt', 'package.json'], { mode: 'warn', dependencyFiles: 'warn', warnOnly: ['guarded/**'] });
    expect(r.eased).toEqual([]);
  });
});
