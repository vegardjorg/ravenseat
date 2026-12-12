// =============================================================
// testChangedEstimate.test.mjs: the estimate of a --list pick (TEST-EFF-2, scripts/test-changed.mjs pickSeconds).
//
// Locks: a pick's estimate is the sum of the shard split's per-file times (slow-e2e.json medians, else about 1 s per
// 10 KB, at least 1 s), rounded up; test-sequencer.mjs re-exports the same time table (one source, no import cycle);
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

  it('sums the median, else the size estimate (at least 1 s), and rounds up', () => {
    expect(pickSeconds(['slow.test.ts', 'small.test.ts', 'big.test.ts'], { sizeOf, slow })).toBe(40 + 1 + 3);
    expect(pickSeconds([], { sizeOf, slow })).toBe(0);
    expect(pickSeconds(['big.test.ts'], { sizeOf })).toBe(3);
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
