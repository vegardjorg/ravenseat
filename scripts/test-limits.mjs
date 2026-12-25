// =============================================================
// test-limits.mjs: on a busy PC, a limit a test sets in its own call gets longer too (TEST-LIMIT-BUSY-1).
//
// Why: most of the heavy tests name their own limit (`it(name, fn, 120_000)`), and vitest's testTimeout does not change
// those. vitest.config.mjs measures the load once (scripts/test-load.mjs limitPlan), makes the default limits longer
// itself, and adds this file to setupFiles only when the factor is above 1: a calm PC and CI never load it.
//
// How (read in @vitest/runner 3.2.4, dist/chunk-hooks.js; check again when vitest is upgraded): every it/test form (each,
// for, concurrent ...) ends in `getCurrentSuite().test.fn(name, options or fn, fn or limit)`, and the limit is fixed
// there. vitest puts each new describe in its parent's `tasks` before it runs the describe's body. So this file wraps
// `test.fn` of the file's own suite, and of each describe when it is added. The tests and their assertions are not touched.
//
// Not covered: a limit of its own on a hook (`beforeAll(fn, 60_000)`): vitest builds it into the hook before any suite
// sees it. A hook without one follows hookTimeout. `it.extend` hands on the default limit as if the test had set it, so
// it would grow twice (still at most the ceiling); no test uses it (25.12). Nor vitest's own 60 s wait for a worker's
// message, fixed in its code: a test that blocks its worker longer than that still ends the run with an error.
//
// Tested in scripts/__tests__/testLimitBusy.test.mjs.
// =============================================================
import { inject, vi } from 'vitest';
import { getCurrentSuite } from 'vitest/suite';
import { limitMs } from './test-load.mjs';

/** What was there before this file changed it, so a second call replaces the first instead of adding to it. */
const BEFORE = Symbol.for('ravenseat.testLimitBefore');

/** The arguments of a test call after its name, with the limit (a number, or `timeout` in the options) longer. */
function longer(arg, factor) {
  if (typeof arg === 'number') return limitMs(arg, factor);
  return typeof arg?.timeout === 'number' && typeof arg === 'object' ? { ...arg, timeout: limitMs(arg.timeout, factor) } : arg;
}

/** A describe's own limit, which its tests and inner describes inherit (vitest copies the options, BEFORE too). */
function stretchOptions(options, factor) {
  if (typeof options?.timeout !== 'number') return;
  const from = options[BEFORE]?.to === options.timeout ? options[BEFORE].from : options.timeout;
  options.timeout = limitMs(from, factor);
  options[BEFORE] = { from, to: options.timeout };
}

/** Makes the limits of every test added to this suite (vitest's collector) from now on longer, inner describes included. */
export function stretchLimits(suite, factor) {
  stretchOptions(suite.options, factor);
  const { test, tasks } = suite;
  const fn = test.fn[BEFORE] ?? test.fn;
  test.fn = function (name, ...args) {
    return fn.call(this, name, ...args.map((a) => longer(a, factor)));
  };
  test.fn[BEFORE] = fn;
  tasks.push = (...added) => {
    for (const t of added) if (t.type === 'collector') stretchLimits(t, factor);
    return Array.prototype.push.apply(tasks, added);
  };
}

/** The same for the limits a test file sets with vi.setConfig. */
export function stretchConfig(viApi, factor) {
  const set = viApi.setConfig[BEFORE] ?? viApi.setConfig;
  viApi.setConfig = (config) => {
    const out = { ...config };
    for (const k of ['testTimeout', 'hookTimeout']) if (k in out) out[k] = limitMs(out[k], factor);
    return set(out);
  };
  viApi.setConfig[BEFORE] = set;
}

// As a setup file: once per test file, before its tests are read. Without a factor above 1 (an import in a calm run) nothing.
const factor = inject('testLimitFactor');
if (factor > 1) {
  stretchLimits(getCurrentSuite(), factor);
  stretchConfig(vi, factor);
}
