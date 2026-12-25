// =============================================================
// test-load.mjs: load-adaptive test runs for test:changed (roadmap 0s V9, idea B in
// plans/coral-tester-ressurser-2026-11-17.md).
//
// Why: under high CPU load (parallel tracks, a red team run) vitest with half the cores and 60 s timeouts gives false
// reds: a test that passes alone times out, or a worker RPC times out. So test:changed measures the load once before it
// starts vitest, and on a loaded machine gives vitest fewer workers, fewer e2e forks and longer timeouts. One decision
// (TEST-EFF-1, LOAD_LEVELS below) sets both numbers, because vitest 3 takes poolOptions.forks.maxForks before maxWorkers:
// lowering only --maxWorkers never lowered the e2e forks.
//   level    when (CPU over a short sample, free memory)   unit workers      e2e forks   timeouts
//   idle     below every threshold, or unknown (null)       config (50 %)     config (4)  config (60 s)
//   normal   CPU >= 40 % or free < 35 %                     half the cores    2           config
//   busy     CPU >= 70 % or free < 20 %                     a quarter         2           120 s
//   high     CPU >= 90 % or free < 10 %                     a quarter         1           120 s
// (workers at least 1; forks never above the workers). The values are a first cut, to be tuned from the test-run log.
// Every local run, with or without test:changed, gets the e2e forks from poolFor (vitest.config.mjs): an explicit
// --poolOptions.forks.maxForks, else min(E2E_LOCAL_FORKS, the effective --maxWorkers), so a lowered --maxWorkers always
// lowers the forks too. CI keeps vitest's own fork count and RAVENSEAT_CI_MAX_WORKERS, as before.
// TESTRAM-1 (owner 17.12): every local run that names neither --maxWorkers nor --poolOptions.forks.maxForks also gets a
// memory cap from os.freemem()/os.totalmem() (no process, no sample): at most 2 forks under 30 % free, 1 under 18 %
// (memoryCap; RAVENSEAT_TEST_LOAD=off turns it off). poolFor's reason field names it.
// TEST-WIDTH-1 (owner 22.12): every local run also takes fewer workers while other test runs are active (joinTestRun in
// scripts/lib/testWidth.mjs). A count named on the command line or fixed in queue.config.json stands. The lowest number wins.
// One line says what changed and why; the run row gets load_cpu, load_free, load_workers, load_level, and the effective
// workers and forks (scripts/test-runs.mjs).
//
// On only with testChanged.adaptLoad true in queue.config.json (default false since TSP-4: no throttling the owner did
// not turn on); RAVENSEAT_TEST_LOAD=off turns it off for one run.
//
// Fixed values (TSP-4): testChanged.workers (vitest --maxWorkers) and testChanged.testTimeoutSec (--testTimeout and
// --hookTimeout) pass the owner's numbers to every test:changed run when the adaptation is off or the machine is calm;
// one line names them and their settings. Unset: the vitest config's values. The config is read
// from the repo root (as scripts/test-runs.mjs does), not through lib/queueConfig.js. QUEUE_LOAD="free=..,cpu=.."
// replaces the measurement (lib/loadSlots.js measure).
//
// Every local vitest run also makes its test time limits longer on a busy machine (limitPlan below, TEST-LIMIT-BUSY-1).
//
// Used by: scripts/test-changed.mjs (vitest), vitest.config.mjs, scripts/test-limits.mjs and scripts/test-phases.mjs (the pool line and the overload
// stop of a full run, SUITE-OVERLOAD-1). Tested in scripts/__tests__/testLoad.test.mjs and suiteOverload.test.mjs.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { coreCount, joinTestRun, MAX_WIDTH } from './lib/testWidth.mjs';

export { coreCount };

const require = createRequire(import.meta.url);

/** CPU busy at or over this share (percent) counts as a busy machine. */
export const BUSY_CPU_PCT = 70;
/** Free memory under this share (percent) counts as a busy machine. */
export const LOW_FREE_PCT = 20;
/** Test and hook timeout on a busy machine (the vitest config has 60 s). */
export const BUSY_TIMEOUT_MS = 120_000;
/** How long the CPU sample takes. */
const SAMPLE_MS = 500;

/** The local vitest workers (vitest.config.mjs maxWorkers): half the cores. */
export const LOCAL_MAX_WORKERS = '50%';
/**
 * The local e2e forks at most (vitest.config.mjs poolOptions.forks.maxForks). LOAD-2 began at 2 (11.12: 4 forks reached
 * about 480 node processes); 4 since the e2e-concurrent group runs on its own (LOAD-4). Measure before changing it.
 */
export const E2E_LOCAL_FORKS = 4;

/**
 * The load levels, most loaded first (TEST-EFF-1). cpu: CPU at or over; free: free memory under; workers: a share of the
 * cores; forks: the e2e forks at most; timeoutMs: null keeps the config's 60 s.
 */
export const LOAD_LEVELS = [
  { level: 'high', cpu: 90, free: 10, workersShare: 1 / 4, forks: 1, timeoutMs: BUSY_TIMEOUT_MS },
  { level: 'busy', cpu: BUSY_CPU_PCT, free: LOW_FREE_PCT, workersShare: 1 / 4, forks: 2, timeoutMs: BUSY_TIMEOUT_MS },
  { level: 'normal', cpu: 40, free: 35, workersShare: 1 / 2, forks: 2, timeoutMs: null },
];

/** A worker value ('50%' or a number) as a count, the way vitest 3 resolves it (getWorkersCountByPercentage). */
export function resolveWorkers(value, cores = coreCount()) {
  if (typeof value === 'string' && value.trim().endsWith('%')) {
    // TEST-EFF-1 review (security L1): 'abc%' is no percentage; NaN must not pass Math.max and Math.min into the pool.
    const pct = Number.parseInt(value, 10);
    if (!Number.isFinite(pct)) return null;
    const n = Math.round((pct / 100) * cores);
    return Math.max(1, Math.min(cores, n));
  }
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

/** A flag name as cac (vitest's argv parser) reads it: each dotted part camel-cased, so kebab and mixed spellings match. */
const flagKey = (name) =>
  String(name).replace(/^--/, '').split('.').map((p) => p.replace(/-([a-z])/gi, (_, c) => c.toUpperCase())).join('.');

/** The value of a CLI flag (`--name=v` or `--name v`, any kebab or camel spelling vitest accepts) in argv, or null. */
function flagValue(argv, name) {
  const want = flagKey(name);
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (flagKey(eq < 0 ? a : a.slice(0, eq)) !== want) continue;
    if (eq >= 0) return a.slice(eq + 1);
    if (i + 1 < argv.length) return String(argv[i + 1]);
  }
  return null;
}

/** RAVENSEAT_CI_MAX_WORKERS in CI: a percentage (1-100%) or a whole number (1-99); anything else (or not CI) null. */
export function ciMaxWorkers(env) {
  const v = String(env.RAVENSEAT_CI_MAX_WORKERS || '').trim();
  if (!env.CI || !v) return null;
  const pct = /^(\d{1,3})%$/.exec(v);
  if (pct) return Number(pct[1]) >= 1 && Number(pct[1]) <= 100 ? v : null;
  return /^\d{1,2}$/.test(v) && Number(v) >= 1 ? Number(v) : null;
}

/**
 * The pool for one vitest run (vitest.config.mjs). Gives { maxWorkers, maxForks,
 * workers, forks }: maxWorkers for the config (the CI value, else LOCAL_MAX_WORKERS or the lower `width`; vitest's CLI flag
 * still wins on its own), maxForks for poolOptions.forks (null in CI: vitest's own count), and workers and forks as the
 * effective counts for the run log. Locally the forks are an explicit --poolOptions.forks.maxForks, else
 * min(E2E_LOCAL_FORKS, the effective workers): a lowered --maxWorkers lowers the forks too.
 * `width` (TEST-WIDTH-1): called with process.env, this counts the process as a test run and shares the machine with the
 * other runs (joinTestRun); null: no such limit. Pure with any other env, apart from the core count.
 */
export function poolFor({ argv = [], env = {}, cores = coreCount(), freeMem = os.freemem(), totalMem = os.totalmem(), width = joinTestRun({ env, cores }) } = {}) {
  const ci = Boolean(env.CI);
  const half = resolveWorkers(LOCAL_MAX_WORKERS, cores);
  const maxWorkers = ci ? ciMaxWorkers(env) ?? LOCAL_MAX_WORKERS : width !== null && width < half ? width : LOCAL_MAX_WORKERS;
  const cliWorkers = flagValue(argv, '--maxWorkers') ?? flagValue(argv, '--max-workers');
  const workers = resolveWorkers(cliWorkers ?? maxWorkers, cores) ?? resolveWorkers(maxWorkers, cores);
  if (ci) return { maxWorkers, maxForks: null, workers, forks: null };
  const cliForks = resolveWorkers(flagValue(argv, '--poolOptions.forks.maxForks'), cores);
  let forks = cliForks ?? Math.max(1, Math.min(E2E_LOCAL_FORKS, workers));
  // TESTRAM-1: the memory cap, for every local run that names neither count (a named count is the caller's decision).
  // A malformed --maxWorkers=abc counts as unnamed, as a malformed maxForks does (cicd-RV83, TESTRAM-1 review L2).
  const unnamed = resolveWorkers(cliWorkers, cores) === null && cliForks === null;
  const cap = unnamed ? memoryCap({ env, freeMem, totalMem }) : null;
  let reason = unnamed && forks < Math.min(E2E_LOCAL_FORKS, half) ? `other test runs are active: ${forks} e2e fork${forks === 1 ? '' : 's'}` : null;
  if (cap && cap.forks < forks) {
    forks = cap.forks;
    reason = cap.reason;
  }
  return { maxWorkers, maxForks: forks, workers, forks, reason };
}

/**
 * How many guard test files (node --test) run at once: MAX_WIDTH at most, as several gates run side by side (Node's own
 * default is every core but one), fewer on a small machine and with a lower `width` (TEST-WIDTH-1). Pure.
 */
export function guardFilesAtOnce({ cores = coreCount(), width = null } = {}) {
  return Math.max(1, Math.min(width ?? MAX_WIDTH, cores - 1));
}

/**
 * A load plan (loadPlan) with no more workers and forks than the run's width (TEST-WIDTH-1); a width that lowers it is named
 * in the reason, as the measured load alone does not explain the count then. Pure.
 */
export function underWidth(plan, width) {
  // The forks are never above the workers (loadPlan), so the workers alone tell whether the width lowers the plan.
  if (!plan || width === null || plan.workers <= width) return plan;
  return { ...plan, workers: width, forks: Math.min(plan.forks, width), reason: `${plan.reason}; width ${width}, this run's share beside other test runs` };
}

/** Free memory under this share (percent): at most 2 e2e forks per run (TESTRAM-1). */
export const MEM_TWO_FORKS_PCT = 30;
/** Free memory under this share (percent): 1 e2e fork per run (TESTRAM-1). */
export const MEM_ONE_FORK_PCT = 18;

/**
 * The e2e fork cap from free memory (TESTRAM-1, owner 17.12: plain vitest runs took 4 forks at 9-13 % free memory):
 * { forks, reason } under MEM_TWO_FORKS_PCT, else null. RAVENSEAT_TEST_LOAD=off or an unreadable measurement: null. Pure.
 */
export function memoryCap({ env = {}, freeMem, totalMem }) {
  if (String(env.RAVENSEAT_TEST_LOAD ?? '').toLowerCase() === 'off') return null;
  if (!(Number.isFinite(freeMem) && Number.isFinite(totalMem) && totalMem > 0 && freeMem >= 0)) return null;
  const pct = (freeMem / totalMem) * 100;
  const forks = pct < MEM_ONE_FORK_PCT ? 1 : pct < MEM_TWO_FORKS_PCT ? 2 : null;
  if (forks === null) return null;
  return { forks, reason: `free memory ${Math.round(pct)} %: ${forks} e2e fork${forks === 1 ? '' : 's'}` };
}

/** Why a pool (poolFor) runs that many e2e test files at once, for example `free memory 27 %: 2 e2e forks`. Pure. */
export function poolReason(pool, { cores = coreCount() } = {}) {
  if (!Number.isFinite(pool?.forks)) return "CI: vitest's own count";
  if (pool.reason) return pool.reason;
  const n = `${pool.forks} e2e fork${pool.forks === 1 ? '' : 's'}`;
  return pool.forks < E2E_LOCAL_FORKS ? `half of ${cores} cores: ${n}` : `the local limit, no memory cap: ${n}`;
}

/** The line a full run prints before its main suite (SUITE-OVERLOAD-1): test files at once, and why. Pure. */
export function poolLine(pool, { cores = coreCount() } = {}) {
  if (!Number.isFinite(pool?.forks)) return "test-phases: test files at once: vitest's own count (CI)";
  return `test-phases: ${pool.forks} test file${pool.forks === 1 ? '' : 's'} at once (${poolReason(pool, { cores })}); the unit tests run first, ${pool.workers} at once`;
}

// ---- Overload during a full run (SUITE-OVERLOAD-1, owner 22.12) ----------------------------------------------------------
// Why: on 22.12 a full run on a loaded machine had time-limit failures in its first minutes and ran on for an hour, though
// it could no longer be green. So a full run (scripts/test-phases.mjs, main suite only) stops itself at OVERLOAD_TESTS
// failed tests whose every error is a test or hook time limit, in at least OVERLOAD_FILES files: one slow file is a slow
// file, several are a loaded machine. A failed assertion never counts, and once there is one (or any failure that is no
// time limit) the run is red anyway: it is never stopped, so it ends with vitest's summary and names its files. A suite or file whose own hook (beforeAll) hit the
// limit counts as one: its tests are only skipped. scripts/test-run-reporter.mjs feeds the watch.

/** This many failed tests (or suite and file hooks) that only hit the time limit stop a full run. */
export const OVERLOAD_TESTS = 3;
/** They must come from at least this many files. */
export const OVERLOAD_FILES = 2;

/** Is every error of a failed test vitest's own time limit message (at its start, never quoted in another one)? Pure. */
export function timeLimitOnly(errors) {
  return Array.isArray(errors) && errors.length > 0 && errors.every((e) => /^(?:Test|Hook) timed out in \d+ms/.test(String(e?.message ?? '')));
}

/** Counts the failed tests of one run: failed(file, errors) gives true once, at the failure that makes it an overload. */
export function overloadWatch() {
  const files = [];
  let tests = 0;
  let other = 0;
  let over = false;
  return {
    failed(file, errors) {
      if (!timeLimitOnly(errors)) {
        other++;
        return false;
      }
      tests++;
      if (!files.includes(file)) files.push(file);
      if (over || other || tests < OVERLOAD_TESTS || files.length < OVERLOAD_FILES) return false;
      over = true;
      return true;
    },
    /** { tests, files, other } once it is an overload, else null; `other`: failures of another kind after the stop. */
    state: () => (over ? { tests, files: [...files], other } : null),
  };
}

/** What an overload is, in words (the live log and the verdict line). Pure. */
export function overloadText(o) {
  return `${o.tests} failed tests or hooks in ${o.files.length} files only hit the time limit`;
}

/**
 * The verdict line of a full run that stopped itself (printed instead of the red verdict and vitest's summary). The gate
 * reads the prefix OVERLOADED as no verdict (plugin cli/gates/overload.mjs), so a run with any other failure (`other`) is
 * RED instead. Pure.
 */
export function overloadLine(o, { sec, done = null, total = null, reason = null } = {}) {
  const at = [Number.isFinite(done) && Number.isFinite(total) ? `${done} of ${total} files done` : null, reason].filter(Boolean).join('; ');
  const stopped = `${overloadText(o)}, so the main suite was stopped early after ${sec} s${at ? ` (${at})` : ''}`;
  if (o.other)
    return `test-phases: RED, stopped early on an overloaded machine: ${stopped}. ${o.other} other failure${o.other === 1 ? '' : 's'} did not only hit the time limit: see ${o.other === 1 ? 'its FAIL line' : 'their FAIL lines'} above`;
  return `test-phases: OVERLOADED: ${stopped}. This is no verdict on the code: run it again on a calmer machine`;
}

/** The repo's testChanged settings ({} when the config cannot be read). */
function testChanged(root) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'queue.config.json'), 'utf8').replace(/^\uFEFF/, ''));
    return cfg?.testChanged && typeof cfg.testChanged === 'object' ? cfg.testChanged : {};
  } catch {
    // error-ignored: no config means the defaults
    return {};
  }
}

/** Is the adaptation on? testChanged.adaptLoad (default false, TSP-4) and RAVENSEAT_TEST_LOAD=off. */
export function adaptOn(root, env = process.env) {
  if (String(env.RAVENSEAT_TEST_LOAD ?? '').toLowerCase() === 'off') return false;
  return testChanged(root).adaptLoad === true;
}

/**
 * The fixed values (TSP-4): { workers, timeoutSec, args } from testChanged.workers (a positive integer) and
 * testChanged.testTimeoutSec (a positive number), or null when neither is set.
 */
export function fixedArgs(root) {
  const tc = testChanged(root);
  const workers = Number.isInteger(tc.workers) && tc.workers > 0 ? tc.workers : null;
  const timeoutSec = typeof tc.testTimeoutSec === 'number' && tc.testTimeoutSec > 0 ? tc.testTimeoutSec : null;
  if (workers === null && timeoutSec === null) return null;
  const args = [];
  if (workers !== null) args.push(`--maxWorkers=${workers}`);
  if (timeoutSec !== null) args.push(`--testTimeout=${timeoutSec * 1000}`, `--hookTimeout=${timeoutSec * 1000}`);
  // The forks follow the fixed workers (poolFor in vitest.config.mjs reads the same --maxWorkers); kept for the run row.
  const forks = workers !== null ? Math.max(1, Math.min(E2E_LOCAL_FORKS, workers)) : null;
  return { workers, forks, timeoutSec, args };
}

/** The one line for fixed values. */
export function fixedLine(f) {
  const parts = [];
  if (f.workers !== null) parts.push(`${f.workers} vitest worker${f.workers === 1 ? '' : 's'} (testChanged.workers)`);
  if (f.timeoutSec !== null) parts.push(`${f.timeoutSec} s timeouts (testChanged.testTimeoutSec)`);
  return `test:changed: ${parts.join(' and ')}, fixed in queue.config.json.`;
}

/** A number, or null. */
function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * The one load decision for a measurement (LOAD_LEVELS): null when idle (or an unknown measurement), else
 * { level, workers, forks, timeoutMs, reason }; workers at least 1, forks at least 1 and never above the workers. Pure.
 */
export function loadPlan({ cpuPct, freeMemoryPct, cores }) {
  const cpu = num(cpuPct);
  const free = num(freeMemoryPct);
  const n = num(cores) && cores > 0 ? cores : 1;
  for (const l of LOAD_LEVELS) {
    const why = [];
    if (cpu !== null && cpu >= l.cpu) why.push(`CPU ${Math.round(cpu)} % busy`);
    if (free !== null && free < l.free) why.push(`free memory ${Math.round(free)} %`);
    if (!why.length) continue;
    const workers = Math.max(1, Math.floor(n * l.workersShare));
    const forks = Math.max(1, Math.min(l.forks, workers));
    return { level: l.level, workers, forks, timeoutMs: l.timeoutMs, reason: why.join(', ') };
  }
  return null;
}

/** The vitest flags for a plan ([] for null): workers, e2e forks, and the timeouts when the level sets them. */
export function vitestLoadArgs(plan) {
  if (!plan) return [];
  const args = [`--maxWorkers=${plan.workers}`];
  if (plan.forks) args.push(`--poolOptions.forks.maxForks=${plan.forks}`);
  if (plan.timeoutMs) args.push(`--testTimeout=${plan.timeoutMs}`, `--hookTimeout=${plan.timeoutMs}`);
  return args;
}

/** The one line test:changed prints for a plan. */
export function loadLine(plan) {
  const w = plan.workers === 1 ? '1 vitest worker' : `${plan.workers} vitest workers`;
  const f = plan.forks ? `${plan.forks} e2e fork${plan.forks === 1 ? '' : 's'}` : null;
  const t = plan.timeoutMs ? `${Math.round(plan.timeoutMs / 1000)} s timeouts` : null;
  const what = [w, f, t].filter(Boolean);
  const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0];
  const level = plan.level ?? 'busy';
  return `test:changed: the machine is ${level === 'high' ? 'very busy' : level === 'normal' ? 'loaded' : 'busy'} (${plan.reason}), so ${list} (off: \`ravenseat settings set testChanged.adaptLoad off\` or RAVENSEAT_TEST_LOAD=off; fixed values: testChanged.workers).`;
}

// ---- Longer test time limits on a busy PC (TEST-LIMIT-BUSY-1, owner 25.12) ------------------------------------------------
// Why: heavy test files went red only because a time limit ran out, and passed on a calm PC. So every local vitest run
// measures the load once at its start (vitest.config.mjs); a busy machine makes every test limit longer, up to a fixed
// ceiling, so a test that hangs still ends. No setting: calm, CI, an unknown load and RAVENSEAT_TEST_LOAD=off give 1.

/** How many times longer the limits are, per load level (LOAD_LEVELS); a level not named here keeps them. */
const LIMIT_FACTORS = { busy: 2, high: 3 };
/** No limit is made longer than this. */
export const LIMIT_CEILING_MS = 10 * 60_000;

/** The factor of one run: { factor, reason }. Never throws: a failed measurement is a calm machine. */
export function limitPlan({ env = process.env, measure = null } = {}) {
  const calm = { factor: 1, reason: null };
  if (env.CI || String(env.RAVENSEAT_TEST_LOAD ?? '').toLowerCase() === 'off') return calm;
  try {
    const read = measure ?? require('../plugin/scripts/orchestrator/lib/loadSlots.js').measure;
    // env '': the machine itself, never QUEUE_LOAD, which vitest.config.mjs sets to a roomy machine for the tests.
    const plan = loadPlan({ ...read({ cpu: true, sampleMs: SAMPLE_MS, env: '' }), cores: 1 });
    return { factor: LIMIT_FACTORS[plan?.level] ?? 1, reason: plan?.reason ?? null };
  } catch {
    // error-ignored: no measurement means today's limits
    return calm;
  }
}

/** One limit, made longer: at most LIMIT_CEILING_MS, never shorter than it was; no limit (0, Infinity) stays none. Pure. */
export function limitMs(ms, factor) {
  if (!Number.isFinite(ms) || ms <= 0) return ms;
  return Math.max(ms, Math.min(ms * factor, LIMIT_CEILING_MS));
}

/** The one line a run prints when its limits are longer, else null. Pure. */
export function limitLine({ factor, reason }) {
  if (!(factor > 1)) return null;
  return `vitest: test time limits are ${factor} times as long in this run (at most ${LIMIT_CEILING_MS / 60_000} min): the machine is busy (${reason}). Off: RAVENSEAT_TEST_LOAD=off.`;
}

/**
 * Measures once and gives { plan, load } (plan null when off, calm or unknown). Never throws: a failed measurement is a
 * calm machine.
 */
export function measurePlan(root, env = process.env) {
  if (!adaptOn(root, env)) return { plan: null, load: null };
  try {
    const { measure } = require('../plugin/scripts/orchestrator/lib/loadSlots.js');
    const load = measure({ cpu: true, sampleMs: SAMPLE_MS, env: env.QUEUE_LOAD });
    // TEST-EFF-1 review L1: the cores vitest resolves its workers from (coreCount), not os.cpus().
    return { plan: loadPlan({ ...load, cores: coreCount() }), load };
  } catch {
    // error-ignored: no measurement means no change
    return { plan: null, load: null };
  }
}
