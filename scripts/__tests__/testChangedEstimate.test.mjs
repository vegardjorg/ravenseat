// =============================================================
// testChangedEstimate.test.mjs: the estimate of a --list pick (TEST-EFF-2, scripts/test-changed.mjs pickSeconds).
//
// Locks: a pick's estimate is wall time (PLAN-EST-1): unit files about 0.25 s each, the e2e files' shard split times
// (slow-e2e.json medians, else about 1 s per 10 KB, at least 1 s) over the local forks but never below the slowest file,
// rounded up; test-sequencer.mjs re-exports the same time table (one source, no import cycle);
// and the line --list prints is the one receive's probe reads (plugin lib/gateClass.js planEstimate).
// =============================================================
// The repo file names below are keys of a fake time table: nothing loads or runs them (TSTL-2).
// test-pick: stop at slow.test.ts, small.test.ts, big.test.ts (fake time table names)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pickSeconds, shardEstimate, slowTimes } from '../test-changed.mjs';
import * as seq from '../test-sequencer.mjs';

const require = createRequire(import.meta.url);
const GC = require('../../plugin/scripts/orchestrator/lib/gateClass.js');
const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-changed.mjs'), 'utf8');

describe('pickSeconds (TEST-EFF-2)', () => {
  const slow = slowTimes(JSON.stringify({ files: [{ file: 'slow.test.ts', medianSec: 40 }] }));
  const sizes = { 'small.test.ts': 500, 'big.test.ts': 25_000 };
  const sizeOf = (t) => sizes[t] ?? 0;

  it('sums the median, else the size estimate (at least 1 s), and rounds up, with one fork', () => {
    expect(pickSeconds(['slow.test.ts', 'small.test.ts', 'big.test.ts'], { sizeOf, slow, forks: 1 })).toBe(40 + 1 + 3);
    expect(pickSeconds([], { sizeOf, slow })).toBe(0);
    expect(pickSeconds(['big.test.ts'], { sizeOf })).toBe(3);
  });

  // PLAN-EST-1: the estimate is wall time, so a normal K or D pick fits its receive budget (gateClass.js PLAN_BUDGET_SEC).
  const unitName = (i) => `tests/orchestrator/lib/__tests__/u${i}.test.mjs`;
  const e2eName = (i) => `tests/orchestrator/e${i}.test.ts`;
  const isUnit = (t) => t.startsWith('tests/orchestrator/lib/__tests__/');

  it('25 small unit files estimate at or under the K budget of 45 s', () => {
    const tests = Array.from({ length: 25 }, (_, i) => unitName(i));
    const secs = pickSeconds(tests, { sizeOf: () => 20_000, isUnit, forks: 4 });
    expect(secs).toBeLessThanOrEqual(GC.PLAN_BUDGET_SEC.K);
    expect(secs).toBeLessThanOrEqual(45);
  });

  it('40 unit and 15 e2e files estimate at or under the D budget of 180 s', () => {
    const tests = [...Array.from({ length: 40 }, (_, i) => unitName(i)), ...Array.from({ length: 15 }, (_, i) => e2eName(i))];
    const secs = pickSeconds(tests, { sizeOf: (t) => (isUnit(t) ? 20_000 : 100_000), isUnit, forks: 4 });
    expect(secs).toBeLessThanOrEqual(GC.PLAN_BUDGET_SEC.D);
    expect(secs).toBeLessThanOrEqual(180);
  });

  it('a file with a slow-e2e.json figure still counts that figure, e2e or unit', () => {
    expect(pickSeconds(['slow.test.ts', 'small.test.ts'], { sizeOf, slow, forks: 4 })).toBeGreaterThanOrEqual(40);
    const unitSlow = slowTimes(JSON.stringify({ files: [{ file: unitName(0), medianSec: 12 }] }));
    expect(pickSeconds([unitName(0)], { slow: unitSlow, isUnit, forks: 4 })).toBe(12);
  });

  it('the e2e wall time never drops below the longest single file (200 s on 4 forks is 200 s)', () => {
    const long = slowTimes(JSON.stringify({ files: [{ file: e2eName(0), medianSec: 200 }] }));
    expect(pickSeconds([e2eName(0)], { slow: long, isUnit, forks: 4 })).toBe(200);
    expect(pickSeconds([e2eName(0), e2eName(1)], { slow: long, sizeOf: () => 10_000, isUnit, forks: 4 })).toBe(200);
  });

  it('spreads the e2e sum over the forks and adds the unit phase', () => {
    const tests = [...Array.from({ length: 8 }, (_, i) => e2eName(i)), unitName(0), unitName(1)];
    // 8 e2e files of 2 s over 4 forks = 4 s, plus 2 unit files of 0.25 s = 4.5 s, rounded up.
    expect(pickSeconds(tests, { sizeOf: () => 20_000, isUnit, forks: 4 })).toBe(5);
  });

  it('test-sequencer.mjs splits shards on the same time table', () => {
    expect(seq.shardEstimate).toBe(shardEstimate);
    expect(seq.slowTimes).toBe(slowTimes);
  });

  it("the --list estimate line is the one receive's probe reads", () => {
    expect(SRC).toContain('return `test:changed: estimate ${secs} s for ${tests.length} test files (');
    const e = GC.planEstimate(['test:changed: estimate 451 s for 278 test files (scripts/slow-e2e.json medians, else about 1 s per 10 KB; one after another)']);
    expect(e?.seconds).toBe(451);
  });
});
