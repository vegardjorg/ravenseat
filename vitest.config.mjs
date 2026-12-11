// Test setup for Ravenseat (locally and in .github/workflows/ci.yml). The tests live in plugin/scripts/orchestrator/**/__tests__.
// One hermetic environment for the whole run (TSTL-3): the forks inherit this process's environment, and product code reads
// many RAVENSEAT_*, QUEUE_* and CLAUDE_* names. A run started inside a gate, a track or a Claude session would otherwise
// pass that run's own variables (RAVENSEAT_TRACK, QUEUE_SCRATCHPAD, QUEUE_ROOT, CLAUDE_PROJECT_DIR ...) to every child a
// test spawns. So every product variable is removed first, except the short allow-list below (user and test-run
// settings, not run state); the defaults after it then always apply. A test that needs a value sets it itself, as before.
// Pinned in scripts/__tests__/hermeticTestEnv.test.mjs.
const KEEP_ENV = new Set([
  'RAVENSEAT_HIDE_WINDOWS', // a user setting (lib/hideWindows.cjs)
  'RAVENSEAT_CI_MAX_WORKERS', // the worker count in CI (below)
  'RAVENSEAT_TEST_ENV', // turns scripts/test-env.mjs off
  'RAVENSEAT_TEST_RUN_OUT', // test:changed's count file for scripts/test-run-reporter.mjs
  'RAVENSEAT_TEST_RUNS', // the local test run log (scripts/test-runs.mjs)
  'RAVENSEAT_TEST_RUNS_LOG',
  'RAVENSEAT_REDTEAM_REPORT',
]);
for (const name of Object.keys(process.env)) {
  const up = name.toUpperCase();
  if (/^(RAVENSEAT|QUEUE|CLAUDE)_/.test(up) && !KEEP_ENV.has(up)) delete process.env[name];
}
// TZ is fixed because several rules (night window, day, weekly quota) are computed in Europe/Oslo.
process.env.TZ = 'Europe/Oslo';
// The load guard is on by default (loadGuard.minFreeMemoryPct 10): the tests measure a fixed, roomy machine, so a busy
// developer machine never stops a test's start. Tests of the guard set QUEUE_LOAD themselves.
process.env.QUEUE_LOAD = process.env.QUEUE_LOAD || 'free=100';
// The gate queue is off the same way: test files that run gates.mjs must not wait for each other or for the machine's real
// runs. The tests of the queue set QUEUE_GATE_QUEUE=on themselves, with their own root in QUEUE_GATE_QUEUE_DIR.
process.env.QUEUE_GATE_QUEUE = process.env.QUEUE_GATE_QUEUE || 'off';
// The wait mode is off the same way: without a TTY, gates, receive and merge would otherwise run in a detached runner, so a
// test that kills such a command mid-run would leave the work going on. The tests of the wait mode delete QUEUE_WAIT.
process.env.QUEUE_WAIT = process.env.QUEUE_WAIT || 'off';
// The project root is an empty temporary folder, so a test never picks up the tree it happens to run in. Without this, the
// same tests behave differently on a track branch (the queue treats the command as coming from that track) and in a checkout
// with a real queue (queue.config.json, scripts/.queue/git-surface.json). A test that needs a root sets or removes QUEUE_ROOT.
// An inherited QUEUE_ROOT is removed above, so the run always gets its own empty root.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
if (!process.env.QUEUE_ROOT) {
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-test-root-'));
  process.env.QUEUE_ROOT = emptyRoot;
  process.on('exit', () => fs.rmSync(emptyRoot, { recursive: true, force: true }));
}
// Faster child processes, for this test run only (scripts/test-env.mjs): a node compile cache (node 22.1+) and git
// settings through GIT_CONFIG_COUNT (no gc, no maintenance, no signing). Never a git config file; a value you set wins;
// RAVENSEAT_TEST_ENV=off turns it off.
import { testEnv } from './scripts/test-env.mjs';
Object.assign(process.env, testEnv(process.env));
import { defineConfig } from 'vitest/config';
// One order for every run (scripts/test-phases.mjs sequencerClass, SHARD-BAL): consistency files first, then last run's
// failures, then longest first; a --shard run (CI) packs its shards by time instead of vitest's hash split.
import { BaseSequencer } from 'vitest/node';
import { sequencerClass } from './scripts/test-phases.mjs';
// Workers per run. Locally half the cores: with one worker per core the tests that spawn git and node starve the machine.
// In CI only (CI set, as on GitHub runners), RAVENSEAT_CI_MAX_WORKERS can raise it (.github/workflows/ci.yml): a runner
// does nothing else. Only a percentage (1-100%) or a whole number (1-99) counts; anything else keeps the local value.
const LOCAL_MAX_WORKERS = '50%';
function ciMaxWorkers(env) {
  const v = String(env.RAVENSEAT_CI_MAX_WORKERS || '').trim();
  if (!env.CI || !v) return null;
  const pct = /^(\d{1,3})%$/.exec(v);
  if (pct) return Number(pct[1]) >= 1 && Number(pct[1]) <= 100 ? v : null;
  return /^\d{1,2}$/.test(v) && Number(v) >= 1 ? Number(v) : null;
}
export default defineConfig({
  test: {
    include: ['plugin/scripts/orchestrator/**/__tests__/**/*.test.{ts,mjs}', 'bench/**/__tests__/**/*.test.{ts,mjs}', 'scripts/__tests__/**/*.test.{ts,mjs}'],
    testTimeout: 60000,
    // The same limit for hooks: an afterAll that removes many temporary git repos can take over the default 10 s on Windows
    // under load (fs.rmSync retries on EPERM), and then the file fails though every test in it passed.
    hookTimeout: 60000,
    pool: 'forks',
    sequence: { sequencer: sequencerClass(BaseSequencer) },
    // Keeps a file of blocking spawnSync tests from timing out vitest's own progress calls (see the file).
    setupFiles: ['plugin/scripts/orchestrator/__tests__/yieldBetweenTests.setup.mjs'],
    globalSetup: ['plugin/scripts/orchestrator/__tests__/redteam/project.ts'],
    maxWorkers: ciMaxWorkers(process.env) ?? LOCAL_MAX_WORKERS,
    // The default output, plus a reporter that only counts the tests for the local test run log (scripts/test-runs.mjs,
    // testRuns.log). It prints nothing and never fails a run; without the file (a partial checkout) only the default.
    reporters: fs.existsSync(new URL('./scripts/test-run-reporter.mjs', import.meta.url)) ? ['default', './scripts/test-run-reporter.mjs'] : ['default'],
  },
});
