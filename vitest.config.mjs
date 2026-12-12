// Test setup for Ravenseat (locally and in .github/workflows/ci.yml). The orchestrator's tests live in tests/orchestrator/**/__tests__,
// outside plugin/, so the plugin install does not carry them (owner 11.12).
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
  'RAVENSEAT_REDTEAM', // 1: the heavy red-team files run too (npm run redteam, CI, test:changed)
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
// One order for every run (scripts/test-sequencer.mjs sequencerClass, SHARD-BAL; never import a runnable script here:
// PHASE-RECURSE-1): consistency files first, then last run's
// failures, then longest first; a --shard run (CI) packs its shards by time instead of vitest's hash split.
import { BaseSequencer } from 'vitest/node';
import { sequencerClass } from './scripts/test-sequencer.mjs';
// Workers per run. Locally half the cores: with one worker per core the tests that spawn git and node starve the machine.
// In CI only (CI set, as on GitHub runners), RAVENSEAT_CI_MAX_WORKERS can raise it (.github/workflows/ci.yml): a runner
// does nothing else. Only a percentage (1-100%) or a whole number (1-99) counts; anything else keeps the local value.
const LOCAL_MAX_WORKERS = '50%';
const E2E_LOCAL_FORKS = 4;
function ciMaxWorkers(env) {
  const v = String(env.RAVENSEAT_CI_MAX_WORKERS || '').trim();
  if (!env.CI || !v) return null;
  const pct = /^(\d{1,3})%$/.exec(v);
  if (pct) return Number(pct[1]) >= 1 && Number(pct[1]) <= 100 ? v : null;
  return /^\d{1,2}$/.test(v) && Number(v) >= 1 ? Number(v) : null;
}
// P2 (test audit 11.12): the suite as projects.
//   - unit: files in lib/__tests__ that start no process, mount no DOM, use no shared helper, fake timer, spy or mock
//     (found by reading the files, UNIT_SIGNS): run in threads without isolation (no fork and no fresh module graph
//     per file). The module caches they meet are kept per environment (queueConfig, projectRoot: P1).
//   - e2e: everything else, in forks with isolation, as before.
//   - the heavy red-team files (they build a whole project: ./project, ./merge or ./lab) run only with
//     RAVENSEAT_REDTEAM=1 (npm run redteam, the CI redteam job, and test:changed when it picks one), not in a local
//     npm test (variant A). The light red-team files stay in every run.
const ROOT_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const LIB_TESTS = 'tests/orchestrator/lib/__tests__';
const RED_TESTS = 'tests/orchestrator/__tests__/redteam';
// TC-0: real use only, never a word in a comment or a string ("safety net", 'http://localhost:3000', 'tokio::spawn', jsdom
// in a comment sent pure files to the e2e forks): an import of a process, network or DOM module, a call of a spawn, exec,
// CLI or server helper, an import from a shared helper or fixture folder or the red-team rig, or a vitest directive.
const UNIT_SIGNS = new RegExp(
  [
    String.raw`['"](?:node:)?(?:child_process|http|https|net|tls|dgram|worker_threads|cluster)['"]`,
    String.raw`['"](?:jsdom|happy-dom)['"]|@vitest-environment\s+(?:jsdom|happy-dom)|\bnew JSDOM\(`,
    // A plain call, never a method of something else (re.exec(...), cp.spawnSync is caught by its import above).
    String.raw`(?<![\w.$])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|runNode|cliRun|runCli|startServer)\s*\(`,
    String.raw`(?:from\s+|require\(\s*|import\(\s*)['"][^'"]*(?:\/helpers\/|\/fixtures\/|redteam)`,
    String.raw`\bnew Worker\(|useFakeTimers|process\.chdir|vi\.spyOn|vi\.mock|vi\.doMock|vi\.stubGlobal|vi\.stubEnv|globalThis\.|process\.on\(`,
  ].join('|'),
);
const RED_HEAVY_SIGNS = /from '\.\/(project|merge|lab)'/;
function testFilesIn(dir, test = () => true) {
  try {
    return fs
      .readdirSync(path.join(ROOT_DIR, dir))
      .filter((f) => /\.test\.(ts|mjs)$/.test(f))
      .filter((f) => test(f, fs.readFileSync(path.join(ROOT_DIR, dir, f), 'utf8')))
      .map((f) => `${dir}/${f}`);
  } catch {
    // error-ignored: a partial checkout without the folder has no such files
    return [];
  }
}
// GL-2b: the eslint rule tests are RuleTester runs in memory; the spawn calls in them are code strings the rule reads,
// which UNIT_SIGNS (plain text) would take for real use. So they are found by what they import instead: only vitest,
// eslint, node:module and relative files, and no vi.* (a file that imports anything else stays in e2e).
const RULE_IMPORTS = /^(?:vitest|eslint|node:module|\.{1,2}\/.+)$/;
const RULE_UNIT_FILES = testFilesIn(
  'eslint-rules',
  (f, text) => !/\bvi\./.test(text) && [...text.matchAll(/(?:from\s+|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)].every((m) => RULE_IMPORTS.test(m[1])),
);
const UNIT_FILES = [...testFilesIn(LIB_TESTS, (f, text) => !UNIT_SIGNS.test(text)), ...RULE_UNIT_FILES];
const RED_HEAVY = testFilesIn(RED_TESTS, (f, text) => RED_HEAVY_SIGNS.test(text));
// LOAD-4 (owner 11.12): the e2e files that run several tests at once (vi.setConfig maxConcurrency, each test a
// queue.mjs/gates.mjs process tree) run in a group of their own, after unit and before the other e2e files, so they
// never overlap the ordinary files. Found by reading the files, like UNIT_FILES.
const E2E_CONCURRENT = ['tests/orchestrator/__tests__', LIB_TESTS].flatMap((dir) =>
  testFilesIn(dir, (f, text) => /vi\.setConfig\(\{\s*maxConcurrency/.test(text)),
);
// Owner 11.12: the heavy files never run with other tests: the fast set before push (gates.full: npm run redteam, the
// list in package.json), all of them in CI (npm run redteam:all; TC-1d, owner 12.12). So also on
// when every file named on the command line is a red-team path (npm run redteam, a red-team file by hand), and never
// in a run that names other files or none (npm test, test:changed, which leaves them out with a line).
const NAMED = process.argv.slice(2).filter((a) => !a.startsWith('-') && !/^(run|list|watch|related|bench)$/.test(a));
const WITH_REDTEAM =
  process.env.RAVENSEAT_REDTEAM === '1' || (NAMED.length > 0 && NAMED.every((a) => /__tests__[\\/]redteam/.test(a)));

export default defineConfig({
  test: {
    // No include here: a project that extends the root adds to the root's list, so each project names its own. The e2e
    // include below is the whole suite's (scripts/test-changed.mjs readConfig reads this first literal include list).
    // groupOrder: vitest runs projects with different pools at the same time, each with maxWorkers of its own. Run at
    // once, threads (unit) and forks (e2e) gave twice the workers, filled the 32 GB with about 330 node processes and
    // failed 256 files on worker timeouts (main run 11.12 20:25). So unit runs first, alone, then the e2e files that run
    // several tests at once (e2e-concurrent, LOAD-4), then the other e2e files.
    projects: [
      {
        extends: true,
        test: {
          name: 'e2e',
          sequence: { groupOrder: 2 },
          include: ['tests/orchestrator/**/__tests__/**/*.test.{ts,mjs}','bench/**/__tests__/**/*.test.{ts,mjs}', 'scripts/__tests__/**/*.test.{ts,mjs}', 'eslint-rules/**/*.test.mjs'],
          exclude: [...UNIT_FILES, ...E2E_CONCURRENT, ...(WITH_REDTEAM ? [] : RED_HEAVY), '**/node_modules/**'],
        },
      },
      { extends: true, test: { name: 'e2e-concurrent', include: E2E_CONCURRENT, sequence: { groupOrder: 1 } } },
      { extends: true, test: { name: 'unit', include: UNIT_FILES, pool: 'threads', isolate: false, sequence: { groupOrder: 0 } } },
    ],
    testTimeout: 60000,
    // The same limit for hooks: an afterAll that removes many temporary git repos can take over the default 10 s on Windows
    // under load (fs.rmSync retries on EPERM), and then the file fails though every test in it passed.
    hookTimeout: 60000,
    pool: 'forks',
    sequence: { sequencer: sequencerClass(BaseSequencer) },
    // Keeps a file of blocking spawnSync tests from timing out vitest's own progress calls (see the file).
    setupFiles: ['tests/orchestrator/__tests__/yieldBetweenTests.setup.mjs'],
    globalSetup: ['tests/orchestrator/__tests__/redteam/project.ts'],
    maxWorkers: ciMaxWorkers(process.env) ?? LOCAL_MAX_WORKERS,
    // LOAD-2 (owner 11.12): locally at most 2 forks (the e2e project; unit runs in threads and keeps maxWorkers). Each e2e
    // file spawns the CLI, git and at times a whole nested vitest, so 4 forks reached about 480 node processes and left
    // 1 GB free (run 11.12 22:07). vitest reads poolOptions from the root config only, not per project. CI keeps its own.
    // Any CI (also ci-weekly.yml, which sets no RAVENSEAT_CI_MAX_WORKERS) keeps vitest's own fork count.
    ...(process.env.CI ? {} : { poolOptions: { forks: { minForks: 1, maxForks: E2E_LOCAL_FORKS } } }),
    // The default output, plus a reporter that only counts the tests for the local test run log (scripts/test-runs.mjs,
    // testRuns.log). It prints nothing and never fails a run; without the file (a partial checkout) only the default.
    reporters: fs.existsSync(new URL('./scripts/test-run-reporter.mjs', import.meta.url)) ? ['default', './scripts/test-run-reporter.mjs'] : ['default'],
  },
});
