// =============================================================
// testChangedEstimate.test.mjs: the estimate of a --list pick (TEST-EFF-2, scripts/test-changed.mjs pickSeconds).
//
// Locks: a pick's estimate is wall time (PLAN-EST-1): unit files about 0.25 s each, the e2e files' shard split times
// (slow-e2e.json medians, else about 1 s per 10 KB, at least 1 s) over the local forks but never below the slowest file,
// rounded up; test-sequencer.mjs re-exports the same time table (one source, no import cycle);
// and the line --list prints is the one receive's probe reads (plugin lib/gateClass.js planEstimate).
// =============================================================
// The repo file names below are keys of a fake time table: nothing loads or runs them (TSTL-2).
// test-pick: stop at slow.test.ts, small.test.ts, big.test.ts, queue.mjs (fake time table names and chain paths)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  argsFallbackTests,
  costlyLines,
  DEFERRAL_ESTIMATE,
  estimateLine,
  measuredLine,
  measuredTimes,
  pickEstimates,
  pickMakeup,
  pickSeconds,
  POOL_CONFIG,
  readFileMedians,
  reasonKind,
  shardEstimate,
  slowTimes,
} from '../test-changed.mjs';
import * as seq from '../test-sequencer.mjs';

const require = createRequire(import.meta.url);
const GC = require('../../plugin/scripts/orchestrator/lib/gateClass.js');
const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-changed.mjs'), 'utf8');

describe('the private child starts (a source scan: neither function is exported)', () => {
  /** The spawnSync call in the top-level function `name`, up to the end of its line. */
  const spawnIn = (name) => new RegExp(`\\nfunction ${name}\\([^]*?\\n}`).exec(SRC)?.[0].match(/spawnSync\(.*/)?.[0] ?? '';

  it('git() asks for unquoted paths and opens no window', () => {
    expect(spawnIn('git')).toMatch(/^spawnSync\('git', \['-c', 'core\.quotepath=off', \.\.\.args\], \{.*\bwindowsHide: true\b/);
  });

  it('vitestOnce() opens no window', () => {
    expect(spawnIn('vitestOnce')).toMatch(/^spawnSync\(process\.execPath, \[bin, 'run',.*\bwindowsHide: true\b/);
  });
});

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
    expect(SRC).toContain('return `test:changed: estimate ${secs} s for ${tests.length} test files: ${m.unit} unit, ${m.e2e} e2e, ${m.heavy} heavy (');
    const e = GC.planEstimate(['test:changed: estimate 451 s for 278 test files (scripts/slow-e2e.json medians, else about 1 s per 10 KB; one after another)']);
    expect(e?.seconds).toBe(451);
  });

  // OPT-3: the pick says what it is made of, so receive's lane choice reads real counts, not the --unit-only flag
  // (unitOnlyPick keeps every changed test file, also an e2e one, so --unit-only alone never meant "light").
  it('OPT-3: pickMakeup counts unit, e2e and heavy (slow list median at or over HEAVY_E2E_SEC) files', () => {
    const slowList = slowTimes(JSON.stringify({ files: [{ file: e2eName(0), medianSec: 300 }, { file: e2eName(1), medianSec: 20 }] }));
    expect(pickMakeup([unitName(0), unitName(1), e2eName(0), e2eName(1)], { slow: slowList, isUnit })).toEqual({ unit: 2, e2e: 2, heavy: 1 });
    expect(pickMakeup([], { slow: slowList, isUnit })).toEqual({ unit: 0, e2e: 0, heavy: 0 });
  });

  it('OPT-3: the --list estimate line carries the makeup, and planEstimate reads it back', () => {
    const files = new Map([
      [unitName(0), 'export {};'],
      [e2eName(0), 'x'.repeat(10)],
      ['scripts/slow-e2e.json', JSON.stringify({ files: [{ file: e2eName(0), medianSec: 120 }] })],
    ]);
    const line = estimateLine([unitName(0), e2eName(0)], files);
    expect(line).toMatch(/^test:changed: estimate \d+ s for 2 test files: 1 unit, 1 e2e, 1 heavy \(/);
    expect(GC.planEstimate([line])).toEqual({ seconds: expect.any(Number), line, unit: 1, e2e: 1, heavy: 1 });
    // An older picker's line without the makeup: no counts, so receive treats the makeup as unknown.
    expect(GC.planEstimate(['test:changed: estimate 9 s for 2 test files (x)'])).toEqual({ seconds: 9, line: 'test:changed: estimate 9 s for 2 test files (x)' });
  });
});

// PICK-PRICE-1 (owner 15.12): measured per-file medians beside the old estimate (log only), and why each costly file ran.
describe('measured prices (PICK-PRICE-1)', () => {
  const unit = (i) => `tests/orchestrator/lib/__tests__/pu${i}.test.mjs`;
  const e2e = (i) => `tests/orchestrator/pe${i}.test.ts`;
  const row = (time, files, more = {}) => JSON.stringify({ time, complete: true, overloaded: false, files, ...more });
  // A seeded test-file-times.jsonl: three good rows, one overloaded row (left out) and a broken line (skipped).
  const log = [
    row('2026-12-13T00:00:00Z', { [e2e(0)]: 100, [e2e(1)]: 2, [unit(0)]: 0.5 }),
    row('2026-12-14T00:00:00Z', { [e2e(0)]: 300 }),
    'not json',
    row('2026-12-15T00:00:00Z', { [e2e(0)]: 200, [e2e(1)]: 4 }),
    row('2026-12-15T01:00:00Z', { [e2e(0)]: 9999 }, { overloaded: true }),
  ].join('\n');

  it('takes each file median from the seeded jsonl, without overloaded rows or broken lines', () => {
    const m = measuredTimes(log);
    expect(m.get(e2e(0))).toBe(200);
    expect(m.get(e2e(1))).toBe(3);
    expect(m.get(unit(0))).toBe(0.5);
    expect(m.has(e2e(2))).toBe(false);
    // only the newest `runs` samples count
    expect(measuredTimes(log, { runs: 1 }).get(e2e(0))).toBe(200);
    expect(measuredTimes('').size).toBe(0);
  });

  it('a file with no samples falls back to the old rule (slow list, else size)', () => {
    const measured = measuredTimes(log);
    const sizeOf = (t) => (t === e2e(2) ? 30_000 : 0);
    // e2e(0) 200 s measured + e2e(2) 3 s by size, one fork
    expect(pickSeconds([e2e(0), e2e(2)], { sizeOf, measured, forks: 1 })).toBe(203);
    // without the measured map the same pick is priced by the old rule only: 1 s + 3 s
    expect(pickSeconds([e2e(0), e2e(2)], { sizeOf, forks: 1 })).toBe(4);
  });

  it('the deferral still reads the old estimate; the measured one is a log-only line the probe never reads', () => {
    expect(DEFERRAL_ESTIMATE).toBe('old');
    const files = new Map([
      [unit(0), 'export {};'],
      [e2e(0), 'x'.repeat(10)],
      [e2e(2), 'x'.repeat(10)],
    ]);
    const measured = measuredTimes(log);
    const tests = [unit(0), e2e(0), e2e(2)];
    const est = pickEstimates(tests, files, measured);
    expect(est.known).toBe(2);
    expect(est.measured).toBeGreaterThanOrEqual(200);
    expect(est.old).toBeLessThan(10);
    // the estimate line (what receive's probe holds against the budget) is the old one, measured map or not
    const line = estimateLine(tests, files, { measured });
    expect(line).toBe(estimateLine(tests, files));
    expect(GC.planEstimate([line]).seconds).toBe(est.old);
    const logOnly = measuredLine(est, tests.length);
    expect(logOnly).toContain(`measured-time estimate ${est.measured} s`);
    expect(GC.planEstimate([logOnly])).toBeNull();
    expect(GC.planEstimate([line, logOnly]).seconds).toBe(est.old);
    // the switch: 'measured' makes the estimate line carry the measured figure
    expect(GC.planEstimate([estimateLine(tests, files, { measured, use: 'measured' })]).seconds).toBe(est.measured);
  });

  it('the row fields: priceLines logs est_s beside est_measured_s', () => {
    expect(SRC).toContain('row.est_s = est.old;');
    expect(SRC).toContain('row.est_measured_s = est.measured;');
  });

  it('reasonKind names direct import, transitive import, folder read, shared helper and CLI word', () => {
    const changed = 'plugin/scripts/orchestrator/lib/x.js';
    expect(reasonKind('depends on x.js: x.js', [changed])).toBe('direct import');
    expect(reasonKind('depends on x.js: y.js -> x.js', ['plugin/scripts/orchestrator/lib/y.js', changed])).toBe('transitive import');
    expect(reasonKind('depends on x.js: h.ts -> x.js', ['tests/orchestrator/__tests__/h.ts', changed])).toBe('shared helper');
    expect(reasonKind('depends on x.js: queue.mjs -> x.js', ['plugin/scripts/orchestrator/queue.mjs', changed])).toBe('CLI word');
    expect(reasonKind('reads folders of the repo')).toBe('folder read');
    expect(reasonKind('uses h.ts, which reads folders')).toBe('shared helper (folder read)');
    expect(reasonKind('unit neighbor: imports x.js')).toBe('direct import');
    expect(reasonKind('changed')).toBe('changed itself');
  });

  it('the gate log names the 5 most costly picked e2e files with their time and reason', () => {
    const tests = [unit(0), ...Array.from({ length: 7 }, (_, i) => e2e(i))];
    const files = new Map(tests.map((t) => [t, t === unit(0) ? 'export {};' : 'x'.repeat(10)]));
    const measured = new Map(Array.from({ length: 7 }, (_, i) => [e2e(i), (i + 1) * 10]));
    measured.set(unit(0), 999);
    const why = new Map(tests.map((t) => [t, 'depends on x.js: queue.mjs -> x.js']));
    const chains = new Map(tests.map((t) => [t, ['plugin/scripts/orchestrator/queue.mjs', 'plugin/scripts/orchestrator/cli/x.mjs']]));
    const lines = costlyLines(tests, files, { why, chains, measured });
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain('the 5 most costly picked e2e files (of 7 e2e picked');
    expect(lines[1]).toBe(`test:changed:   ${e2e(6)}  70 s measured; CLI word: depends on x.js: queue.mjs -> x.js`);
    expect(lines[5]).toContain(`${e2e(2)}  30 s measured`);
    expect(lines.join('\n')).not.toContain(unit(0));
    // a file without a measured median shows the old estimate, marked so; nothing picked still gives the header
    expect(costlyLines([e2e(0)], files, { why })[1]).toContain('1 s estimated');
    expect(costlyLines([], files)).toEqual([expect.stringContaining('the 0 most costly picked e2e files (of 0 e2e picked')]);
  });

  it('the long command line fallback prices the set it runs: every included test file but the slow ones', () => {
    const files = new Map([
      [POOL_CONFIG, "export default { test: { include: ['tests/**/*.test.ts'] } };"],
      [e2e(0), 'x'],
      [e2e(1), 'x'],
      [e2e(2), 'x'],
      ['tests/orchestrator/helper.ts', 'x'],
    ]);
    expect(argsFallbackTests(files, [e2e(1)], [e2e(0)])).toEqual([e2e(0), e2e(2)]);
    expect(argsFallbackTests(new Map(), [], [e2e(0)])).toEqual([e2e(0)]);
  });

  it('KS-S23: readFileMedians (not machineAdvice readMeasured) gives an empty Map for a missing log', () => {
    const missing = path.join(path.dirname(fileURLToPath(import.meta.url)), 'no-such-file-times-ks-s23.jsonl');
    const got = readFileMedians(missing);
    expect(got).toBeInstanceOf(Map);
    expect(got.size).toBe(0);
  });
});
