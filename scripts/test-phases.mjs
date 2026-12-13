// =============================================================
// scripts/test-phases.mjs: `npm test`, the full suite in two phases (CONSIST-PHASE-1, audit 10.12 5.2 point 5 and J4).
//
// Why: 80 % of the full runs since 09.12 were red, mostly on the repo-wide consistency tests (docs tables, registries,
// allowlists), and each red run cost about 38 minutes, because vitest gives its result only at the end. So:
//   1. The consistency phase: the files of CONSISTENCY_TESTS in scripts/test-changed.mjs (THE one list, CONSIST-QUICK;
//      never a second list here), a few seconds. Red: the main suite is NOT started, and the run is red at once.
//   2. The main suite: every other test file, never with bail (it reports every red test once it runs), the longest
//      files first from the measured file times (vitest's results cache, else scripts/slow-e2e.json), so the slowest
//      file does not start last and stretch the wall clock.
// Fail fast between the phases, never inside the main suite.
// TEST-EFF-3: the main suite leaves out the files `npm run redteam` names (unless RAVENSEAT_REDTEAM=1): gates.full runs
// that list right after it, so the light red-team files no longer run twice. A whole main suite writes its per-file
// times (scripts/test-runs.mjs fileTimesRow, never in CI) for `node scripts/test-runs.mjs --propose-slow`.
//
// Which phase was red is said three ways, so a red consistency phase is never read as a full-suite result:
//   - the vitest lines of the consistency phase carry the project label |consistency-phase| (the FAIL lines too, which
//     the gate's error excerpt and failed-file list read; both accept a |label| after FAIL);
//   - a failed test's line in the consistency phase gets the label too (phaseOutput), so the gate's error excerpt (the
//     first × or FAIL line) names the phase;
//   - the verdict line "test-phases: RED in the consistency phase ... the main suite was not started", printed just
//     before vitest's summary block (never after it: the gate reads the failing files only when the summary is last);
//   - the test run log (scripts/test-runs.mjs): one row per phase, via 'test-phases' with `phase`, mode 'some' for the
//     consistency phase and 'full' only for the main suite.
//
// With any argument (`npm test -- --shard=1/3 ...` in CI, `npm test -- <file>`) it is plain `vitest run <args>`, as
// before: a filtered or sharded run has no phases. Tested in scripts/__tests__/testPhases.test.mjs.
//
// As a gate command (`node scripts/test-phases.mjs` in gates.full) it is a declared wrapper (lib/trackFlaky.js
// declaredWrapper, the line below): no bail, reporter, coverage or shard flags; the output holds one vitest summary
// (a green consistency phase's summary is left out, its counts are in the verdict line) and nothing after it; and
// `--files a b` is one plain vitest run of exactly those files, the file rerun of a red full gate. Through `npm test`
// the gate does not follow it (lib/deltaClass.js bareVitest wants a plain `vitest run`), so gates.full names it directly.
// gate-file-rerun: --files
//
// Use: node scripts/test-phases.mjs [vitest args]          (npm test)
//      node scripts/test-phases.mjs --consistency-only     (only phase 1, as the full run starts it: a check in seconds)
//      node scripts/test-phases.mjs --files a b            (one plain vitest run of these files; the gate's file rerun)
//      node scripts/test-phases.mjs --phase consistency|main [main's file filters] (one phase, in-process; what the parent starts)
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONSISTENCY_TESTS } from './test-changed.mjs';
import { sequencerClass } from './test-sequencer.mjs';
import { devRepoRefusal, upperDrive } from './test-changed.mjs';
import { appendFileTimes, appendRun, fileTimesRow, freeMemorySampler } from './test-runs.mjs';

// INSP-18 (as DRIVE-CASE-1, FR-82, in test-changed.mjs): a lower-case drive letter (c:\prosjekter\... after a worktree
// switch) made vitest load itself twice under two spellings of one path and fail with "Vitest failed to find the
// runner". So the root, the phase child's script path and vitest's root all get an upper-case drive letter on win32.
const ROOT = upperDrive(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const SELF = upperDrive(fileURLToPath(import.meta.url));

/** The project label of the consistency phase in vitest's output (|consistency-phase| without colours). */
export const CONSISTENCY_LABEL = 'consistency-phase';

/** The consistency phase's files: the keys of CONSISTENCY_TESTS that exist under root (a missing one is skipped). */
export function consistencyFiles(root = ROOT, list = CONSISTENCY_TESTS) {
  return Object.keys(list).filter((f) => fs.existsSync(path.join(root, f)));
}

// The run order and shard split live in scripts/test-sequencer.mjs (no entry block), which vitest.config.mjs imports;
// re-exported here for the callers that read them from this file.
export { balancedShard, longestFirst, measuredTime, sequencerClass, shardEstimate, slowTimes } from './test-sequencer.mjs';

const ANSI = /\u001b\[[0-9;]*m/g;

/**
 * The output filter of one phase's stdout. Every line passes at once, except:
 *   - with a label (the consistency phase), a failed test's line ("   × name") gets the label after its mark, the way
 *     vitest already labels the file and FAIL lines, so the gate's error excerpt (the first ×, ✗, ● or FAIL line, see
 *     lib/orchestratorHelp.js firstErrorLine) names the phase;
 *   - vitest's summary block (from the "Test Files" line on) is held back, and `end(verdict)` gives the verdict line
 *     first and the block after it. The gate reads the failing files only when the summary is the last block
 *     (lib/deltaClass.js summaryLast), so the verdict must come before it, never after. `summary: false` (a green
 *     consistency phase, before the main suite) leaves the block out: the gate also wants exactly one "Test Files"
 *     line in the whole output (lib/deltaClass.js testFilesCount), and the verdict line carries the phase's counts.
 * Pure.
 */
export function phaseOutput({ label = null } = {}) {
  let held = null;
  return {
    line(raw) {
      if (held) {
        held.push(raw);
        return [];
      }
      if (/^\s*Test Files\s/.test(raw.replace(ANSI, ''))) {
        held = [raw];
        return [];
      }
      // Tested without the colour codes (FORCE_COLOR is on below), so a coloured failure line keeps its phase label
      // (test audit 11.12). A coloured line gets the label after its leading codes.
      if (label && /^\s*[×✗] /.test(raw.replace(ANSI, '')) && !raw.includes(`|${label}|`)) {
        const plain = /^(\s*[×✗] )/;
        if (plain.test(raw)) return [raw.replace(plain, `$1|${label}| `)];
        return [raw.replace(/([×✗] )/, `$1|${label}| `)];
      }
      return [raw];
    },
    end(verdict, { summary = true } = {}) {
      return summary ? [verdict, ...(held ?? [])] : [verdict];
    },
  };
}

/**
 * DEVTEST-LOG-1: what a red phase's counts say beyond the failed tests. vitest also exits 1 on unhandled errors and on a
 * test file that failed by itself (an import, setup or hook error: no test in it failed), so a red run with 0 failed
 * tests named no cause (owner 12.12: a full gate red with exit 1 and 0 failed tests out of 9,276). The counts come from
 * the phase child (phaseCounts): `unhandled` and `failedFiles`. Both 0 while the phase is red: the exit code itself, and
 * where to look. Counts not known (the child died before it wrote them): nothing is added. Pure.
 */
export function redCauseText(counts, exit) {
  const c = counts ?? {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const unhandled = n(c.unhandled);
  const files = n(c.failedFiles);
  const parts = [];
  if (unhandled) parts.push(`${unhandled} unhandled error${unhandled === 1 ? '' : 's'}`);
  if (files) parts.push(`${files} failed file${files === 1 ? '' : 's'} (import, setup or hook error)`);
  if (parts.length) return `, ${parts.join(', ')}`;
  if (unhandled === 0 && files === 0 && !n(c.failed))
    return `, no failed test, unhandled error or failed file: vitest exit ${exit ?? '?'}${c.exitCode ? ` (exit code ${c.exitCode} set during the run)` : ''}, see the output above`;
  return '';
}

/** The verdict line of a phase (printed just before vitest's summary block); `last`: no phase follows. */
export function verdictLine(name, r, { last = name === 'main' } = {}) {
  const red = () => `${r.counts?.failed ?? '?'} failed tests${redCauseText(r.counts, r.exit)}, ${r.sec} s`;
  if (name === 'consistency') {
    return r.exit === 0
      ? `test-phases: consistency phase green (${r.counts?.modules ?? '?'} files, ${r.counts?.tests ?? '?'} tests, ${r.sec} s)${last ? '' : '; the main suite starts next'}`
      : `test-phases: RED in the consistency phase (${red()}); the main suite was not started, so this is not a full-suite result`;
  }
  return r.exit === 0 ? `test-phases: main suite green (${r.sec} s), after a green consistency phase` : `test-phases: RED in the main suite (${red()}), after a green consistency phase`;
}

/**
 * DEVTEST-LOG-1: the counts a phase child adds to the counting reporter's (scripts/test-run-reporter.mjs counts only
 * tests): unhandled errors, the test files with an error of their own or of a suite in them (an import, setup or hook
 * error), and a non-zero process.exitCode vitest set. From vitest 3's state (`getUnhandledErrors`, `getFiles`). Pure.
 */
export function phaseCounts(state, exitCode = 0) {
  const own = (t) => Array.isArray(t?.result?.errors) && t.result.errors.length > 0;
  const suiteError = (t) => own(t) || (t?.type === 'suite' && Array.isArray(t.tasks) && t.tasks.some((x) => x?.type === 'suite' && suiteError(x)));
  let unhandled = 0;
  let failedFiles = 0;
  try {
    unhandled = (state?.getUnhandledErrors?.() ?? []).length;
  } catch {
    unhandled = 0; // error-ignored: a count less, never a changed exit
  }
  try {
    failedFiles = (state?.getFiles?.() ?? []).filter((f) => suiteError(f)).length;
  } catch {
    failedFiles = 0; // error-ignored: as above
  }
  return { unhandled, failedFiles, exitCode: Number(exitCode) || 0 };
}

/**
 * The whole run: the consistency phase, and the main suite only when it was green. `runPhase(name)` runs one phase,
 * prints its verdict (verdictLine) before vitest's summary, and gives { exit, sec, counts }; `log(row)` writes a test
 * run row (`runPhase(name, { last })`: last when no phase follows it); `say(line)` prints; `consistencyOnly` stops after phase 1 whatever its result. Gives the exit code. Pure
 * apart from what the callbacks do.
 */
export async function runPhases({ runPhase, runGuards = null, log = () => {}, say = console.log, now = () => new Date(), consistencyOnly = false }) {
  // The guard tests (npm run test:guards, node --test, under a second) go first, locally as in CI's lint job: a red one
  // stops the run before the consistency phase (audit 11.12).
  if (runGuards) {
    const g = runGuards();
    if (g !== 0) {
      say('test-phases: RED in the guard tests (npm run test:guards); the consistency phase and the main suite were not started');
      return g || 1;
    }
    say('test-phases: guard tests green');
  }
  const row = (phase, r) => ({
    time: now().toISOString(),
    via: 'test-phases',
    phase,
    mode: phase === 'main' ? 'full' : 'some',
    picked: r.counts?.modules,
    run_s: r.sec,
    exit: r.exit,
    tests: r.counts?.tests,
    failed: r.counts?.failed,
  });
  say(`test-phases: phase 1 of 2, the consistency tests (stops before the main suite when red)`);
  const c = await runPhase('consistency', { last: consistencyOnly });
  log(row('consistency', c));
  if (c.exit !== 0) return c.exit || 1;
  if (consistencyOnly) return 0;
  say(`test-phases: phase 2 of 2, the main suite (never bails: it reports every failure)`);
  const m = await runPhase('main', { last: true });
  log(row('main', m));
  return m.exit;
}

/**
 * Runs one phase in a child process (this script with --phase), with the counting reporter's file
 * (RAVENSEAT_TEST_RUN_OUT, scripts/test-run-reporter.mjs) so the row gets the counts. Its stdout goes through
 * phaseOutput (the verdict before vitest's summary), its stderr straight through. Colours stay on when this process
 * writes to a terminal. Gives { exit, sec, counts }.
 */
async function spawnPhase(name, { last = true } = {}) {
  const out = path.join(os.tmpdir(), `ravenseat-test-phase-${name}-${process.pid}-${Date.now()}.json`);
  const causeOut = `${out}.cause.json`; // DEVTEST-LOG-1: phaseCounts, written by the phase child
  const t0 = Date.now();
  const env = { ...process.env, RAVENSEAT_TEST_RUN_OUT: out, RAVENSEAT_TEST_PHASE_OUT: causeOut };
  if (process.stdout.isTTY && env.FORCE_COLOR === undefined && env.NO_COLOR === undefined) env.FORCE_COLOR = '1';
  const child = spawn(process.execPath, [SELF, '--phase', name], { cwd: ROOT, stdio: ['inherit', 'pipe', 'pipe'], env });
  const filter = phaseOutput({ label: name === 'consistency' ? CONSISTENCY_LABEL : null });
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (l) => {
    for (const x of filter.line(l)) process.stdout.write(x + '\n');
  });
  child.stderr.pipe(process.stderr, { end: false });
  const [status] = await Promise.all([
    new Promise((resolve) => {
      child.on('error', () => resolve(1));
      child.on('close', (code) => resolve(code ?? 1));
    }),
    new Promise((resolve) => lines.on('close', resolve)),
  ]);
  const sec = Math.round((Date.now() - t0) / 100) / 10;
  let counts = {};
  try {
    if (fs.existsSync(out)) {
      counts = JSON.parse(fs.readFileSync(out, 'utf8'));
      fs.rmSync(out, { force: true });
    }
  } catch {
    // error-ignored: the counts are optional
  }
  try {
    if (fs.existsSync(causeOut)) {
      counts = { ...counts, ...JSON.parse(fs.readFileSync(causeOut, 'utf8')) };
      fs.rmSync(causeOut, { force: true });
    }
  } catch {
    // error-ignored: the cause counts are optional too
  }
  const r = { exit: status, sec, counts };
  // A green phase that another follows (the consistency phase): its summary block is left out (one summary per run).
  for (const x of filter.end(verdictLine(name, r, { last }), { summary: last || status !== 0 })) process.stdout.write(x + '\n');
  return r;
}

/** One phase in this process, through vitest's node API. Gives the exit code. */
async function phase(name, extra = []) {
  const { startVitest, BaseSequencer } = await import('vitest/node');
  const consistency = consistencyFiles();
  const LongestFirst = sequencerClass(BaseSequencer);
  // TEST-EFF-3: the red-team files of `npm run redteam` run there (gates.full runs it right after this suite), so the
  // main suite leaves them out unless RAVENSEAT_REDTEAM=1: the six light ones ran twice in every full gate.
  const redteam = process.env.RAVENSEAT_REDTEAM === '1' ? [] : redteamScriptFiles();
  const options =
    name === 'consistency'
      ? { root: ROOT, run: true, watch: false, name: CONSISTENCY_LABEL }
      : { root: ROOT, run: true, watch: false, bail: 0, cliExclude: [...consistency, ...redteam], sequence: { sequencer: LongestFirst } };
  const filters = name === 'consistency' ? consistency : extra;
  if (name === 'consistency' && !filters.length) return 0;
  // The free memory at the start, every 5 s and at the end (review 12.12: a dip in the middle marks the run overloaded too).
  const memory = freeMemorySampler({ read: freeMemoryPct });
  const t0 = Date.now();
  const ctx = await startVitest('test', filters, options);
  const freePct = memory.stop();
  if (!ctx) return 1;
  // TEST-EFF-3: a whole main suite (no file filters) writes its per-file times (scripts/test-runs.mjs, never in CI), the
  // input of `node scripts/test-runs.mjs --propose-slow`.
  if (name === 'main' && !extra.length) {
    const failedNow = ctx.state.getCountOfFailedTests() > 0 || ctx.state.getUnhandledErrors().length > 0;
    appendFileTimes(
      fileTimesRow(ctx.state.getFiles(), { root: ROOT, runS: Math.round((Date.now() - t0) / 100) / 10, exit: failedNow || process.exitCode ? 1 : 0, freePct, samples: memory.count() }),
      { root: ROOT },
    );
  }
  const causeOut = process.env.RAVENSEAT_TEST_PHASE_OUT;
  if (causeOut) {
    try {
      fs.writeFileSync(causeOut, JSON.stringify(phaseCounts(ctx.state, process.exitCode)));
    } catch {
      // error-ignored: the verdict line then names no cause beyond the failed tests
    }
  }
  const failed = ctx.state.getCountOfFailedTests() > 0 || ctx.state.getUnhandledErrors().length > 0;
  return failed || process.exitCode ? 1 : 0;
}

/** Free memory in % of the total (os.freemem), for the per-file times row's overload mark. */
function freeMemoryPct() {
  return (os.freemem() / os.totalmem()) * 100;
}

/**
 * TEST-EFF-3: the test files `npm run redteam` names (package.json scripts.redteam, the paths under __tests__/redteam),
 * repo-relative with forward slashes. [] when it cannot be read: nothing is left out then. Pure apart from the read
 * (`text`: the package.json text, for the tests).
 */
export function redteamScriptFiles(text = null) {
  try {
    const pkg = JSON.parse(text ?? fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const script = String(pkg?.scripts?.redteam ?? '');
    return script.split(/\s+/).filter((a) => /(^|\/)__tests__\/redteam\/[^/]+\.test\.(ts|mjs)$/.test(a.replace(/\\/g, '/')));
  } catch {
    return []; // error-ignored: no list, nothing left out
  }
}

/** `vitest run <args>` as before (a filtered or sharded run). Gives the exit code. */
function plainVitest(args) {
  const bin = path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  return spawnSync(process.execPath, [bin, 'run', ...args], { cwd: ROOT, stdio: 'inherit' }).status ?? 1;
}

async function main(argv) {
  if (argv[0] === '--phase' && (argv[1] === 'consistency' || argv[1] === 'main')) return phase(argv[1], argv.slice(2));
  if (argv.length === 1 && argv[0] === '--consistency-only') return runPhases({ runPhase: spawnPhase, runGuards, log: logRow, consistencyOnly: true });
  // --files a b: the gate's file rerun (gate-file-rerun above), one plain vitest run of exactly these files.
  if (argv[0] === '--files') return argv.length > 1 ? plainVitest(argv.slice(1)) : 2;
  // --guards: only the guard tests (npm run test:guards), with the file list Node 20 needs.
  if (argv.length === 1 && argv[0] === '--guards') return runGuards();
  if (argv.length) return plainVitest(argv);
  return runPhases({ runPhase: spawnPhase, runGuards, log: logRow });
}

/** npm run test:guards (node --test on tests/guards/*.test.mjs), in the foreground. Gives its exit code. A folder as
 * the argument fails on Windows (read as a module path), and Node 20 does not expand a glob itself (CI 12.12: "Could
 * not find tests/guards/*.test.mjs"), so the files are listed here. */
function runGuards() {
  const files = fs.readdirSync(path.join(ROOT, 'tests', 'guards')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => path.join('tests', 'guards', f));
  if (!files.length) return 1;
  return spawnSync(process.execPath, ['--test', ...files], { cwd: ROOT, stdio: 'inherit' }).status ?? 1;
}

/** A phase's row in the test run log (none in CI, as the counting reporter). */
const logRow = (row) => (process.env.CI ? false : appendRun(row, { root: ROOT }));

// Once per process (PHASE-RECURSE-1, 12.12): vitest.config.mjs imports sequencerClass from this file, and vite bundles the
// config with this file's own import.meta.url kept. In the phase child (argv[1] is this file) every config load then ran
// main again in the same process: a nested startVitest, whose config load nested another. About 107 vitest workers and
// 1 GB free on a run with a 2-fork limit (runs 11.12 22:07, 23:00 and 12.12 01:28); `npx vitest` alone stayed at 40.
if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url &&
  !globalThis.__ravenseatTestPhasesMain
) {
  globalThis.__ravenseatTestPhasesMain = true;
  // DEVTEST-ISOLATE-1: Ravenseat's own suite runs only in Ravenseat's repo; a copy in another project refuses in one line.
  const refused = devRepoRefusal(ROOT, 'test-phases');
  if (refused) {
    console.error(refused);
    process.exit(2);
  }
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
