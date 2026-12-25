// =============================================================
// testLimitBusy.test.mjs: longer test time limits on a busy PC (scripts/test-load.mjs limitPlan, scripts/test-limits.mjs).
// The limits are read from vitest's own tasks: each describe below stretches its own collector, as the setup file does
// for a whole test file. So these tests hold in a calm run and in a busy one (a second stretch replaces the first).
// =============================================================
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getCurrentSuite } from 'vitest/suite';
import { stretchConfig, stretchLimits } from '../test-limits.mjs';
import { LIMIT_CEILING_MS, limitLine, limitMs, limitPlan } from '../test-load.mjs';

const load = (cpuPct, freeMemoryPct) => () => ({ cpuPct, freeMemoryPct });
const never = () => {
  throw new Error('measured');
};

describe('limitPlan: one factor per run, from the load', () => {
  it('a calm or only loaded PC, an unknown load and a failed measurement give factor 1 and no line', () => {
    for (const m of [load(10, 60), load(50, 30), load(null, null), never]) {
      const plan = limitPlan({ env: {}, measure: m });
      expect(plan.factor).toBe(1);
      expect(limitLine(plan)).toBe(null);
    }
  });

  it('CI and RAVENSEAT_TEST_LOAD=off give factor 1 on a very busy machine', () => {
    for (const env of [{ CI: 'true' }, { RAVENSEAT_TEST_LOAD: 'off' }]) expect(limitPlan({ env, measure: load(99, 3) }).factor).toBe(1);
  });

  it('a busy PC gives 2, a very busy one 3, and one line with the factor and why', () => {
    expect(limitPlan({ env: {}, measure: load(75, 60) }).factor).toBe(2);
    const plan = limitPlan({ env: {}, measure: load(95, 60) });
    expect(plan.factor).toBe(3);
    expect(limitLine(plan)).toMatch(/^vitest: .*3 times as long.*at most 10 min.*CPU 95 % busy/);
    expect(limitLine(plan)).not.toContain('\n');
  });

  it("the run's own QUEUE_LOAD (vitest.config.mjs sets free=100 for the tests) never replaces the measurement", () => {
    let opt = null;
    limitPlan({ env: { QUEUE_LOAD: 'free=100' }, measure: (o) => ((opt = o), {}) });
    expect(opt).toMatchObject({ cpu: true, env: '' });
  });
});

describe('limitMs: one limit', () => {
  it('factor 1 changes nothing, a larger one stops at the ceiling and never shortens a limit', () => {
    expect([0, 50, 60_000, 900_000].map((ms) => limitMs(ms, 1))).toEqual([0, 50, 60_000, 900_000]);
    expect(limitMs(60_000, 2)).toBe(120_000);
    expect(limitMs(240_000, 3)).toBe(LIMIT_CEILING_MS);
    expect(limitMs(LIMIT_CEILING_MS + 1, 3)).toBe(LIMIT_CEILING_MS + 1);
  });

  it('no limit (0, Infinity) and no number stay as they are', () => {
    expect([0, Infinity, undefined].map((ms) => limitMs(ms, 3))).toEqual([0, Infinity, undefined]);
  });
});

describe('a calm PC: a limit set in a test call is the same as today', () => {
  stretchLimits(getCurrentSuite(), 1);
  it('a number', ({ task }) => expect(task.timeout).toBe(40_000), 40_000);
  it('an option', { timeout: 41_000 }, ({ task }) => expect(task.timeout).toBe(41_000));
});

describe('a busy PC: a limit set in a test call is longer, never above the ceiling', () => {
  stretchLimits(getCurrentSuite(), 5);
  stretchLimits(getCurrentSuite(), 2); // again, as for each file in a worker that keeps its modules: never twice as much

  it('a number', ({ task }) => expect(task.timeout).toBe(80_000), 40_000);
  it('an option', { timeout: 41_000 }, ({ task }) => expect(task.timeout).toBe(82_000));
  it('the ceiling', ({ task }) => expect(task.timeout).toBe(LIMIT_CEILING_MS), 400_000);
  it.each([1, 2])('it.each %i', () => expect(getCurrentSuite).toBeTypeOf('function'), 40_000);
  it.for([1])('it.for %i', (_, { task }) => expect(task.timeout).toBe(80_000), 40_000);
  it.concurrent('it.concurrent', ({ task }) => expect(task.timeout).toBe(80_000), 40_000);
  it('every it.each case got the longer limit', ({ task }) => {
    const each = task.suite.tasks.filter((t) => t.name.startsWith('it.each'));
    expect(each.map((t) => t.timeout)).toEqual([80_000, 80_000]);
  });

  describe('a describe with a limit of its own', { timeout: 30_000 }, () => {
    it('gives its tests the longer one', ({ task }) => expect(task.timeout).toBe(60_000));
    it('unless the test has its own', ({ task }) => expect(task.timeout).toBe(20_000), 10_000);
    describe('an inner describe', () => {
      it('inherits it once, not twice as much again', ({ task }) => expect(task.timeout).toBe(60_000));
    });
  });
});

describe('a busy PC: a test that never ends still fails, at the longer limit', () => {
  stretchLimits(getCurrentSuite(), 3);
  let reason = null;
  it.fails('never ends (vitest ends it)', ({ signal }) => {
    signal.addEventListener('abort', () => (reason = signal.reason));
    return new Promise(() => {});
  }, 100);
  it('it was ended at 300 ms, not at its own 100 ms', () => expect(String(reason?.message)).toMatch(/^Test timed out in 300ms/));
});

describe('stretchConfig: vi.setConfig in a test file', () => {
  it('its test and hook limits are longer, other settings pass, and a second call replaces the first', () => {
    const got = [];
    const vi = { setConfig: (c) => got.push(c) };
    stretchConfig(vi, 3);
    stretchConfig(vi, 2);
    vi.setConfig({ testTimeout: 240_000, maxConcurrency: 3 });
    vi.setConfig({ hookTimeout: 10_000 });
    expect(got).toEqual([{ testTimeout: 480_000, maxConcurrency: 3 }, { hookTimeout: 20_000 }]);
  });
});

describe('vitest.config.mjs uses the factor', () => {
  const cfg = fs.readFileSync(new URL('../../vitest.config.mjs', import.meta.url), 'utf8');
  it('for both default limits, and starts the setup file only above factor 1', () => {
    expect(cfg).toContain('testTimeout: limitMs(60000, LIMITS.factor),');
    expect(cfg).toContain('hookTimeout: limitMs(60000, LIMITS.factor),');
    expect(cfg).toContain("...(LIMITS.factor > 1 ? ['scripts/test-limits.mjs'] : [])");
    expect(cfg).toContain('provide: { testLimitFactor: LIMITS.factor }');
  });
});
