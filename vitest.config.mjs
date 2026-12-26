// Test setup for Ravenseat (locally and in .github/workflows/ci.yml). The orchestrator's tests live in tests/orchestrator/**/__tests__,
// outside plugin/, so the plugin install does not carry them (owner 11.12).
// One hermetic environment for the whole run (TSTL-3): the forks inherit this process's environment, and product code reads
// many RAVENSEAT_*, QUEUE_* and CLAUDE_* names. A run started inside a gate, a track or a Claude session would otherwise
// pass that run's own variables (RAVENSEAT_TRACK, QUEUE_SCRATCHPAD, QUEUE_ROOT, CLAUDE_PROJECT_DIR ...) to every child a
// test spawns. So every product variable is removed first, except the short allow-list below (user and test-run
// settings, not run state); the defaults after it then always apply. A test that needs a value sets it itself, as before.
// Pinned in scripts/__tests__/hermeticTestEnv.test.mjs, which also checks that every RAVENSEAT_TEST_* and RAVENSEAT_GATE_*
// name this config and the scripts it loads read is kept here (TEST-HYGIENE-BUGS-1: RAVENSEAT_TEST_LOAD=off was removed
// before poolFor read it).
const KEEP_ENV = new Set([
  'RAVENSEAT_HIDE_WINDOWS', // a user setting (lib/hideWindows.cjs)
  'RAVENSEAT_CI_MAX_WORKERS', // the worker count in CI (below)
  'RAVENSEAT_TEST_ENV', // turns scripts/test-env.mjs off
  'RAVENSEAT_TEST_RUN_OUT', // test:changed's count file for scripts/test-run-reporter.mjs
  'RAVENSEAT_TEST_RUNS', // the local test run log (scripts/test-runs.mjs)
  'RAVENSEAT_TEST_RUNS_LOG',
  'RAVENSEAT_TEST_FILE_TIMES_LOG', // the per-file times log beside it (scripts/test-runs.mjs)
  'RAVENSEAT_TEST_SAY_FILES', // 1: test:guards' lines per test file (scripts/test-run-reporter.mjs, GUARDS-STALL-1)
  'RAVENSEAT_TEST_LOAD', // off: poolFor's load adaptation off for this run (scripts/test-load.mjs), read below
  'RAVENSEAT_TEST_WIDTH', // the width a test run gives the runs inside it (scripts/lib/testWidth.mjs)
  'RAVENSEAT_GATE_ROW_OUT', // a gate command's row note file (gates.mjs, scripts/test-runs.mjs gateRowNote)
  'RAVENSEAT_REDTEAM_REPORT',
  'RAVENSEAT_REDTEAM', // 1: the heavy red-team files run too (npm run redteam, CI, test:changed)
  'RAVENSEAT_FULL_E2E', // 1: the low-risk E2E files run locally too (HEAVY-CI-1, LOCAL-RISK-1, scripts/test-sequencer.mjs)
]);
for (const name of Object.keys(process.env)) {
  const up = name.toUpperCase();
  if (/^(RAVENSEAT|QUEUE|CLAUDE)_/.test(up) && !KEEP_ENV.has(up)) delete process.env[name];
}
// WT-VITEST-1 (13.12): in a track worktree whose node_modules is a junction to the main checkout's, a run started from a
// lower-case drive (c:\..., as a Claude session's shell often has) failed every file with "Vitest failed to find the
// runner": node loaded vitest under the junction's real path (C:\...) while the root said c:\, two spellings of one
// module (as INSP-18 / DRIVE-CASE-1 in scripts/test-phases.mjs). So the working folder takes the drive letter of
// vitest's real path. Only the case of the letter differs, never the folder: a plain node_modules keeps c:\ as it is
// (upper-casing that one broke it the other way round).
{
  const cwd = process.cwd();
  let real = null;
  try {
    real = process.platform === 'win32' ? fs.realpathSync(path.join(cwd, 'node_modules', 'vitest')) : null;
  } catch {
    // error-ignored: no vitest beside the working folder, nothing to match
  }
  if (real && /^[a-zA-Z]:/.test(real) && /^[a-zA-Z]:/.test(cwd) && real[0] !== cwd[0] && real[0].toLowerCase() === cwd[0].toLowerCase())
    process.chdir(real[0] + cwd.slice(1));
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
// No detached gate worker either (TESTRAM-2): a test that runs receive or merge and fails or times out would leave a live
// detached `gates.mjs --quick --evidence --track` tree. The tests of the detached run set QUEUE_GATE_DETACH=on themselves.
process.env.QUEUE_GATE_DETACH = process.env.QUEUE_GATE_DETACH || 'off';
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
// The cache folder is one per day; a detached child removes the old ones (startCacheTidy, once: later loads add nothing).
import { startCacheTidy, testEnv } from './scripts/test-env.mjs';
{
  const added = testEnv(process.env);
  Object.assign(process.env, added);
  startCacheTidy(added);
}
// WINHIDE-1: no console windows from a test run on Windows. The preload (lib/hideWindows.cjs) goes into NODE_OPTIONS, so
// every fork, CLI child and detached gates worker a test starts defaults to windowsHide. RAVENSEAT_HIDE_WINDOWS=off turns
// it off; other platforms are left as they are.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
{
  const hidden = createRequire(import.meta.url)('./plugin/scripts/orchestrator/lib/hideWindows.cjs').hiddenWindowsEnv(process.env).NODE_OPTIONS;
  if (hidden !== undefined) process.env.NODE_OPTIONS = hidden;
}
// CI-4aff35e: every command a test starts reads a made list of the programs above it, not the machine's: on Windows each
// owner call otherwise starts PowerShell for the whole process list (24.9 s for four calls on a CI runner, which broke
// ownerWait's time window). TEST_PROGRAMS_ABOVE=real gives a test the machine's list (helpers/programsAbove.cjs).
{
  const above = `--require "${fileURLToPath(new URL('./tests/orchestrator/__tests__/helpers/programsAbove.cjs', import.meta.url)).replace(/\\/g, '/')}"`;
  const now = process.env.NODE_OPTIONS ?? '';
  if (!now.includes(above)) process.env.NODE_OPTIONS = `${now} ${above}`.trim();
}
import { defineConfig } from 'vitest/config';
// One order for every run (scripts/test-sequencer.mjs sequencerClass, SHARD-BAL; never import a runnable script here:
// PHASE-RECURSE-1): consistency files first, then last run's
// failures, then longest first; a --shard run (CI) packs its shards by time instead of vitest's hash split.
import { BaseSequencer, parseCLI } from 'vitest/node';
import { e2eCandidates, globRegExp, heavyE2eLine, namedPaths, riskExcludes, runExcludes, sequencerClass } from './scripts/test-sequencer.mjs';
import { isUnitFile, LIB_TESTS, RULE_TESTS, SIGN_DIRS } from './scripts/test-pools.mjs';
// Workers and e2e forks per run: one decision, in scripts/test-load.mjs poolFor (TEST-EFF-1). Locally half the cores as
// workers (LOCAL_MAX_WORKERS): with one worker per core the tests that spawn git and node starve the machine. The e2e
// forks are an explicit --poolOptions.forks.maxForks (test:changed's load plan), else min(E2E_LOCAL_FORKS, the effective
// --maxWorkers): vitest takes poolOptions.forks.maxForks before maxWorkers, so a fixed fork count here would ignore a
// lowered --maxWorkers. In CI only (CI set, as on GitHub runners), RAVENSEAT_CI_MAX_WORKERS can raise the workers
// (.github/workflows/ci.yml): a runner does nothing else. Only a percentage (1-100%) or a whole number (1-99) counts;
// anything else keeps the local value. test-load.mjs is a module, not a runnable script (PHASE-RECURSE-1).
import { limitLine, limitMs, limitPlan, poolFor } from './scripts/test-load.mjs';
const POOL = poolFor({ argv: process.argv.slice(2), env: process.env });
// TEST-LIMIT-BUSY-1 (owner 25.12): on a busy PC every test time limit is longer, so slow is not reported as broken; calm
// and in CI they are as written. Measured once per process (vitest loads this file for the root and each project).
const LIMITS = (globalThis[Symbol.for('ravenseat.testLimits')] ??= (() => {
  const plan = limitPlan();
  const line = limitLine(plan);
  if (line) process.stderr.write(`${line}\n`);
  return plan;
})());
// The effective counts for the run log (scripts/test-runs.mjs adds them to a plain vitest run's row). Set after the
// hermetic clean-up above, so a nested run never reads its parent's value.
process.env.RAVENSEAT_TEST_POOL = `${POOL.workers ?? ''}/${POOL.forks ?? ''}`;
// P2 (test audit 11.12): the suite as projects.
//   - unit: files in lib/__tests__ and scripts/__tests__ (TEST-LEVEL-3) that start no process, mount no DOM, use no shared helper, fake timer, spy or mock
//     (found by reading the files, UNIT_SIGNS): run in threads without isolation (no fork and no fresh module graph
//     per file). The module caches they meet are kept per environment (queueConfig, projectRoot: P1).
//   - e2e: everything else, in forks with isolation, as before.
//   - the heavy red-team files (they build a whole project: ./project, ./merge or ./lab) run only with
//     RAVENSEAT_REDTEAM=1 (npm run redteam, the CI redteam job, and test:changed when it picks one), not in a local
//     npm test (variant A). The light red-team files stay in every run.
const ROOT_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
// DEVTEST-ISOLATE-1 (owner 12.12): this config is Ravenseat's own dev test suite, never part of the plugin. A copy in
// another project (an agent setting up that project's tests) refuses in one line instead of running Ravenseat's tests;
// the same check as scripts/test-changed.mjs devRepoRefusal (not imported: this file imports no runnable script).
{
  let name = null;
  try {
    name = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).name ?? null;
  } catch {
    // error-ignored: no or broken package.json is not Ravenseat's repo, refused below
  }
  if (name !== 'ravenseat')
    throw new Error(`vitest.config.mjs: refused: this is Ravenseat's own dev test config and runs only in the Ravenseat repository (package.json name "ravenseat", found ${name ? `"${name}"` : 'none'}); it is not part of the plugin, so use your project's own test config.`);
}
// DEVTEST-ISOLATE-1: the shipped plugin/ holds no test file (0.26.0 moved them to tests/orchestrator, owner 11.12). The
// include lists below never reach plugin/, so a new test file there would ship to every user and never run: every run
// stops on it, naming the file. Skips node_modules and dot folders (untracked, never shipped from here).
export function pluginTestFiles(root = ROOT_DIR) {
  const found = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return; // error-ignored: a partial checkout without plugin/ has no such files
    }
    for (const e of entries) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        if (e.name === '__tests__') found.push(`${p}/`);
        else walk(p);
      } else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name) || /^vitest\.(config|workspace)\./.test(e.name)) found.push(p);
    }
  };
  walk('plugin');
  return found;
}
{
  const shipped = pluginTestFiles();
  if (shipped.length)
    throw new Error(`vitest.config.mjs: plugin/ ships to users and must hold no test file or test config; move ${shipped.slice(0, 5).join(', ')}${shipped.length > 5 ? ` and ${shipped.length - 5} more` : ''} to tests/orchestrator/ (DEVTEST-ISOLATE-1).`);
}
const RED_TESTS = 'tests/orchestrator/__tests__/redteam';
// TC-0: real use only, never a word in a comment or a string ("safety net", 'http://localhost:3000', 'tokio::spawn', jsdom
// in a comment sent pure files to the e2e forks): an import of a process, network or DOM module, a call of a spawn, exec,
// CLI or server helper, an import from a shared helper or fixture folder or the red-team rig, or a vitest directive.
// The rule lives in scripts/test-pools.mjs (isUnitFile, UNIT_SIGNS), which test:changed --unit-only reads too (GL-6).
const RED_HEAVY_SIGNS = /from '\.\/(project|merge|lab)'/;
// GUARDS-STALL-1: the lists below need the text of every test file. The first read of a file in a new copy of the repo is
// slow on Windows, and one by one that was 37 s of silence before vitest's first line. So all are read here first, four at
// a time (Node has four file threads; more was no faster). A file missing here is read by testFilesIn itself.
const READERS = 4;
const TEXTS = new Map();
// TEST-START-SMALL-1: a run that names exact test files needs the lists below for those files only, so only they are read.
// The named files among `candidates`, or null for the full read: any doubt about what the words on the command line mean
// to vitest gives null. A word right after a flag without = may be that flag's value, after -- it is no filter, and --root,
// --dir or --config moves what the names are relative to. vitest matches a filter as a part of the path in any letter
// case, so a name that is also part of another file's path is a pattern.
export function exactTestFiles(argv, candidates, { root = ROOT_DIR, cwd = process.cwd() } = {}) {
  const [command, ...args] = argv;
  if (command !== 'run' || path.relative(root, cwd) !== '') return null;
  if (args.some((a) => a === '--' || /^(?:--(?:root|dir|config)|-[rc])(?:=|$)/.test(a))) return null;
  const words = args.filter((a) => !a.startsWith('-'));
  if (!words.length || args.some((a, i) => !a.startsWith('-') && i > 0 && /^-[^=]*$/.test(args[i - 1]))) return null;
  const known = new Set(candidates);
  const names = [];
  for (const w of words) {
    const [name] = namedPaths([w], root);
    if (!known.has(name)) return null;
    names.push(name);
  }
  const part = names.map((n) => n.toLowerCase());
  if (candidates.some((f) => part.some((n) => f.length > n.length && f.toLowerCase().includes(n)))) return null;
  return [...new Set(names)];
}
const ALL_FILES = e2eCandidates(ROOT_DIR);
const EXACT = exactTestFiles(process.argv.slice(2), ALL_FILES);
{
  const files = [...(EXACT ?? ALL_FILES)];
  await Promise.all(Array.from({ length: READERS }, async () => {
    for (let f = files.pop(); f; f = files.pop()) {
      const text = await fs.promises.readFile(path.join(ROOT_DIR, f), 'utf8').catch(() => null); // error-ignored: testFilesIn reads it again
      if (text !== null) TEXTS.set(f, text);
    }
  }));
}
function testFilesIn(dir, test = () => true) {
  try {
    return fs
      .readdirSync(path.join(ROOT_DIR, dir))
      .filter((f) => /\.test\.(ts|mjs)$/.test(f) && (!EXACT || EXACT.includes(`${dir}/${f}`)))
      .filter((f) => test(f, TEXTS.get(`${dir}/${f}`) ?? fs.readFileSync(path.join(ROOT_DIR, dir, f), 'utf8')))
      .map((f) => `${dir}/${f}`);
  } catch {
    // error-ignored: a partial checkout without the folder has no such files
    return [];
  }
}
// GL-2b: the eslint rule tests are RuleTester runs in memory; the spawn calls in them are code strings the rule reads,
// which UNIT_SIGNS (plain text) would take for real use. So they are found by what they import instead: only vitest,
// eslint, node:module and relative files, and no vi.* (a file that imports anything else stays in e2e).
const UNIT_FILES = [...SIGN_DIRS, RULE_TESTS].flatMap((dir) => testFilesIn(dir, (f, text) => isUnitFile(`${dir}/${f}`, text)));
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
// HEAVY-CI-1 (owner 13.12), by risk since LOCAL-RISK-1 (owner 14.12): the low-risk and the non-smoke flow E2E files
// (scripts/e2e-risk.json; a file it does not name is core and runs) run in CI, not in a local run, unless
// RAVENSEAT_FULL_E2E=1 (gates --full at the thorough level, test-changed) or the command line names them
// (heavyE2eExcludes, riskExcludes). One GATE PARTIAL line says how many, per tier (informative). In CI every file runs.
const RISK_OUT = riskExcludes({ env: process.env, argv: process.argv.slice(2), root: ROOT_DIR, files: EXACT ?? ALL_FILES });
const HEAVY_E2E = RISK_OUT.files;
// Once per process (vitest loads the config for the root and each project), and only for a run that names no file.
// Once per full run too (P1-5, review 13.12): test-phases's consistency phase child (`--phase consistency`) names its
// files to startVitest, not on its command line, and printed the line a second time; the main phase prints it.
const HEAVY_SHOWN = Symbol.for('ravenseat.heavyE2eLine');
const ARGV = process.argv.slice(2);
const CONSISTENCY_PHASE = ARGV.some((a, i) => a === '--phase' && ARGV[i + 1] === 'consistency');
if (HEAVY_E2E.length && !globalThis[HEAVY_SHOWN] && !CONSISTENCY_PHASE && !namedPaths(ARGV, ROOT_DIR).length) {
  globalThis[HEAVY_SHOWN] = true;
  process.stderr.write(`${heavyE2eLine(HEAVY_E2E.length, RISK_OUT.byTier)}\n`);
}
// PHASE-EXCLUDE (review 13.12): vitest gives --exclude (cliExclude) to the root config only, never to these projects, so
// every project adds the run's excludes itself: test-changed's --exclude pairs and test-phases's main phase list
// (scripts/test-sequencer.mjs runExcludes).
const RUN_EXCLUDE = runExcludes({ argv: ARGV });
// PL-FINDING-341: a heavy red-team file named together with other files was left out without a word and the run was green.
// So the run stops and names it. Not for `related` (its words are changed files), nor for a file the run itself excludes.
// The filters are vitest's own (parseCLI: no flag, no flag's value) and match as in vitest (parseFilter, filterFiles):
// without a :line, as a part of the path in any letter case, as written or relative to the root. A filter that is
// already part of the folder's path (redteam, tests/orchestrator) names no file.
if (!WITH_REDTEAM && !/^(related|list|bench)$/.test(ARGV[0] ?? '')) {
  const parts = parseCLI(['vitest', ...ARGV]).filter.flatMap((word) => {
    const name = String(word).replace(/:\d+$/, '');
    return [name, path.relative(ROOT_DIR, path.resolve(name))].map((n) => n.replace(/\\/g, '/').toLowerCase());
  });
  const folder = `${RED_TESTS}/`.toLowerCase();
  const names = parts.filter((n) => !folder.includes(n));
  const left = RED_HEAVY.filter((f) => names.some((n) => f.toLowerCase().includes(n)) && !RUN_EXCLUDE.some((x) => globRegExp(x).test(f)));
  if (left.length)
    throw new Error(`vitest.config.mjs: stopped, no test ran: a heavy red-team file never runs together with other files: ${left.join(', ')}; run it alone by its full path, in a vitest run of its own, or leave it out with --exclude=<file> (PL-FINDING-341).`);
}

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
          exclude: [...UNIT_FILES, ...E2E_CONCURRENT, ...(WITH_REDTEAM ? [] : RED_HEAVY), ...HEAVY_E2E, ...RUN_EXCLUDE, '**/node_modules/**'],
        },
      },
      { extends: true, test: { name: 'e2e-concurrent', include: E2E_CONCURRENT, exclude: [...HEAVY_E2E, ...RUN_EXCLUDE, '**/node_modules/**'], sequence: { groupOrder: 1 } } },
      { extends: true, test: { name: 'unit', include: UNIT_FILES, exclude: [...RUN_EXCLUDE, '**/node_modules/**'], pool: 'threads', isolate: false, sequence: { groupOrder: 0 } } },
    ],
    // NO-DIALOG-1: the hooks the tests spawn keep the ask path they were written for (lib/noDialog.js TEST_ENV); the
    // default without it (a deny naming the owner question) is tested in tests/orchestrator/lib/__tests__/noDialog.test.ts.
    env: { CQ_TEST_DIALOG: 'on' },
    testTimeout: limitMs(60000, LIMITS.factor),
    provide: { testLimitFactor: LIMITS.factor },
    // The same limit for hooks: an afterAll that removes many temporary git repos can take over the default 10 s on Windows
    // under load (fs.rmSync retries on EPERM), and then the file fails though every test in it passed.
    hookTimeout: limitMs(60000, LIMITS.factor),
    pool: 'forks',
    sequence: { sequencer: sequencerClass(BaseSequencer) },
    // A timed-out test's error points at the test, not at the wrapper in scripts/test-limits.mjs.
    ...(LIMITS.factor > 1 ? { onStackTrace: (_error, frame) => !frame.file.endsWith('/scripts/test-limits.mjs') } : {}),
    // Keeps a file of blocking spawnSync tests from timing out vitest's own progress calls (see the file).
    // scripts/test-limits.mjs: the limits the tests set in their own calls, only when they are to be longer.
    // programsAbove.setup.mjs: a child with an environment of its own reads the made list of programs too (CI-4aff35e).
    setupFiles: ['tests/orchestrator/__tests__/yieldBetweenTests.setup.mjs', 'tests/orchestrator/__tests__/helpers/programsAbove.setup.mjs', ...(LIMITS.factor > 1 ? ['scripts/test-limits.mjs'] : [])],
    globalSetup: ['tests/orchestrator/__tests__/redteam/project.ts'],
    maxWorkers: POOL.maxWorkers,
    // LOAD-2 (owner 11.12) capped the local e2e forks (unit runs in threads and keeps maxWorkers): each e2e file spawns the
    // CLI, git and at times a whole nested vitest, so 4 forks next to the unit threads reached about 480 node processes
    // and left 1 GB free (run 11.12 22:07). Since unit runs first and alone (groupOrder) the cap is E2E_LOCAL_FORKS (4,
    // scripts/test-load.mjs), lowered with --maxWorkers or by the load plan (TEST-EFF-1). vitest reads poolOptions from
    // the root config only, not per project. Any CI (also ci-weekly.yml, which sets no RAVENSEAT_CI_MAX_WORKERS) keeps
    // vitest's own fork count.
    ...(POOL.maxForks === null ? {} : { poolOptions: { forks: { minForks: 1, maxForks: POOL.maxForks } } }),
    // The default output, plus a reporter that only counts the tests for the local test run log (scripts/test-runs.mjs,
    // testRuns.log). It prints nothing and never fails a run; without the file (a partial checkout) only the default.
    reporters: fs.existsSync(new URL('./scripts/test-run-reporter.mjs', import.meta.url)) ? ['default', './scripts/test-run-reporter.mjs'] : ['default'],
  },
});
