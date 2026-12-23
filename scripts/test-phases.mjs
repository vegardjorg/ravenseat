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
// Fail fast between the phases, never inside the main suite, with one exception (SUITE-OVERLOAD-1, owner 22.12): three
// failed tests (or suite hooks) in two or more files that only hit the time limit stop it. The last line is then
// `test-phases: OVERLOADED: ...` (exit 1, no vitest summary), which is no verdict on the code: gates.mjs then ends with
// exit 3. A failure of another kind before that turns the stop off: the red run goes on and names its files. One that
// comes in after the stop makes the line `test-phases: RED, stopped early on an overloaded machine: ...`, a plain red.
// A failed assertion never stops it. Before it starts,
// the main suite prints how many test files run at once and why, and its row in the run log is there from the start, so a
// run stopped from outside leaves its time and files done (scripts/test-runs.mjs openRun).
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
//      node scripts/test-phases.mjs --guards               (npm run test:guards: the guard tests, then the repo guards with the register tests;
//                                                          a step silent for 2 minutes is stopped and run once more, exit 3
//                                                          when it stands still again: no verdict, GUARDS-STALL-1)
//      node scripts/test-phases.mjs --phase consistency|main [main's file filters] (one phase, in-process; what the parent starts)
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONSISTENCY_TESTS, devRepoRefusal, upperDrive } from './test-changed.mjs';
import { joinTestRun } from './lib/testWidth.mjs';
import { guardFilesAtOnce, overloadLine, overloadText, poolFor, poolLine, poolReason, timeLimitOnly } from './test-load.mjs';
import { heavyE2eExcludes, PHASE_EXCLUDE, sequencerClass } from './test-sequencer.mjs';
import { fileLineOf, fileText } from './test-run-reporter.mjs';
import { appendFileTimes, appendRun, fileTimesRow, freeMemorySampler } from './test-runs.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// DEVTEST-ISOLATE-1: required where it is used, never at load. A copy of this script in another project has no
// plugin/ beside it, and a load-time require there crashed with MODULE_NOT_FOUND before the one-line refusal in main().
const outputTrim = () => require('../plugin/scripts/orchestrator/lib/outputTrim.js');
const isRpcTimeout = (text) => outputTrim().isRpcTimeout(text);
const kindLine = (k) => outputTrim().kindLine(k);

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
export function phaseCounts(state, exitCode = 0, root = ROOT) {
  const own = (t) => Array.isArray(t?.result?.errors) && t.result.errors.length > 0;
  const suiteError = (t) => own(t) || (t?.type === 'suite' && Array.isArray(t.tasks) && t.tasks.some((x) => x?.type === 'suite' && suiteError(x)));
  let unhandled = 0;
  let failedFiles = 0;
  // LOG-FULL-1 / GATE-RPC-1: of the unhandled errors, vitest's own worker RPC timeouts (rpc) apart, and the test files
  // the others came from; and the failed tests that hit a time limit (timeout).
  let rpc = 0;
  const unhandledFiles = [];
  let timeout = 0;
  // SUITE-OVERLOAD-1: the tests, suites and files that failed on anything else than a time limit alone.
  let otherFailed = 0;
  try {
    const errs = state?.getUnhandledErrors?.() ?? [];
    unhandled = errs.length;
    for (const e of errs) {
      if (isRpcTimeout(e?.message ?? e)) rpc++;
      else if (e?.VITEST_TEST_PATH) {
        const f = path.relative(root, String(e.VITEST_TEST_PATH)).replace(/\\/g, '/');
        if (!unhandledFiles.includes(f)) unhandledFiles.push(f);
      }
    }
  } catch {
    unhandled = 0; // error-ignored: a count less, never a changed exit
  }
  try {
    const files = state?.getFiles?.() ?? [];
    failedFiles = files.filter((f) => suiteError(f)).length;
    const walk = (t) => {
      if (t?.type === 'test' && t.result?.state === 'fail' && (t.result.errors ?? []).some((e) => /timed out in \d+ms/.test(String(e?.message ?? '')))) timeout++;
      if ((t?.type === 'test' ? t.result?.state === 'fail' : own(t)) && !timeLimitOnly(t.result.errors)) otherFailed++;
      for (const x of t?.tasks ?? []) walk(x);
    };
    files.forEach(walk);
  } catch {
    failedFiles = 0; // error-ignored: as above
  }
  return { unhandled, failedFiles, exitCode: Number(exitCode) || 0, rpc, unhandledFiles, timeout, otherFailed };
}

/**
 * LOG-FULL-1: a phase's kind counts (lib/outputTrim.js kindLine reads them) from its counts. `unhandled` leaves the RPC
 * timeouts out; infra only when the whole red is RPC timeouts: no failed test, no failed file, no time limit and no
 * other unhandled error. Pure.
 */
export function phaseKind(counts) {
  const c = counts ?? {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const rpc = n(c.rpc);
  const k = { testsFailed: n(c.failed), timeout: n(c.timeout), unhandled: Math.max(0, n(c.unhandled) - rpc), unhandledFiles: Array.isArray(c.unhandledFiles) ? c.unhandledFiles : [], rpc };
  k.infra = k.testsFailed === 0 && k.timeout === 0 && k.unhandled === 0 && n(c.failedFiles) === 0 && rpc > 0 && c.failed !== undefined;
  return k;
}

/**
 * GATE-RPC-1: is this red phase run red ONLY on Vitest's worker RPC timeouts (the main process too busy to answer a
 * worker: 'Timeout calling "onTaskUpdate"'), every test passed? Then it is infra, not a test result, and the phase runs
 * once more. Unknown counts (the child died before it wrote them) are never infra. Pure.
 */
export function infraRed(r) {
  return Boolean(r) && r.exit !== 0 && phaseKind(r.counts).infra;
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
    const g = await runGuards();
    if (g === STALLED_EXIT) {
      say('test-phases: the guard tests (npm run test:guards) stood still: no verdict; the consistency phase and the main suite were not started');
      return g;
    }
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
    // SUITE-OVERLOAD-1: a run that stopped itself is no full run, so no median of full run times counts it.
    mode: phase !== 'main' ? 'some' : r.counts?.overloaded ? 'stopped' : 'full',
    picked: r.counts?.modules,
    run_s: r.sec,
    exit: r.exit,
    tests: r.counts?.tests,
    failed: r.counts?.failed,
    ...(phase === 'main'
      ? {
          workers: r.counts?.pool?.workers,
          forks: r.counts?.pool?.forks,
          pool_reason: r.counts?.pool?.reason,
          files_done: r.counts?.files_done,
          files_total: r.counts?.files_total,
          overloaded: r.counts?.overloaded ? true : undefined,
        }
      : {}),
  });
  say(`test-phases: phase 1 of 2, the consistency tests (stops before the main suite when red)`);
  const c = await runPhase('consistency', { last: consistencyOnly });
  log(row('consistency', c));
  // A phase's own exit 3 is red: gates.mjs reads STALLED_EXIT as the guard tests' "no verdict" (as runSteps does).
  const own = (exit) => (exit === STALLED_EXIT ? 1 : exit);
  if (c.exit !== 0) return own(c.exit) || 1;
  if (consistencyOnly) return 0;
  say(`test-phases: phase 2 of 2, the main suite (never bails: it reports every failure; only an overloaded machine stops it early)`);
  const m = await runPhase('main', { last: true, infraRerun: true });
  log(row('main', m));
  if (!infraRed(m)) return own(m.exit);
  // GATE-RPC-1: every test passed and the only errors were Vitest's worker RPC timeouts: infra, not a test result. The
  // main suite runs once more (never a bisect); its result is the run's. runPhase held the first summary back.
  const k = phaseKind(m.counts);
  say(`test-phases: INFRA: the main suite was red only on ${k.rpc} Vitest worker RPC timeout(s), with 0 failed tests (${kindLine(k)}); it runs once more`);
  // The INFRA note goes in the rerun's own verdict line (before its summary: nothing may follow vitest's summary).
  const m2 = await runPhase('main', { last: true, infraRerun: false, infraNote: `INFRA vitest-rpc: the rerun after ${k.rpc} Vitest worker RPC timeout(s) on the first main run` });
  log({ ...row('main', m2), infra_rerun: true });
  return own(m2.exit);
}

/**
 * Runs one phase in a child process (this script with --phase), with the counting reporter's file
 * (RAVENSEAT_TEST_RUN_OUT, scripts/test-run-reporter.mjs) so the row gets the counts. Its stdout goes through
 * phaseOutput (the verdict before vitest's summary), its stderr straight through. Colours stay on when this process
 * writes to a terminal. Gives { exit, sec, counts }.
 */
async function spawnPhase(name, { last = true, infraRerun = false, infraNote = null } = {}) {
  const out = path.join(os.tmpdir(), `ravenseat-test-phase-${name}-${process.pid}-${Date.now()}.json`);
  const causeOut = `${out}.cause.json`; // DEVTEST-LOG-1: phaseCounts, written by the phase child
  const t0 = Date.now();
  const env = { ...process.env, RAVENSEAT_TEST_RUN_OUT: out, RAVENSEAT_TEST_PHASE_OUT: causeOut };
  if (process.stdout.isTTY && env.FORCE_COLOR === undefined && env.NO_COLOR === undefined) env.FORCE_COLOR = '1';
  const child = spawn(process.execPath, [SELF, '--phase', name], { cwd: ROOT, stdio: ['inherit', 'pipe', 'pipe'], env, windowsHide: true });
  const filter = phaseOutput({ label: name === 'consistency' ? CONSISTENCY_LABEL : null });
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (l) => {
    for (const x of filter.line(l)) process.stdout.write(x + '\n');
  });
  // P1-6: a main run that may run once more holds its unhandled error section (unhandledHold); any other phase's
  // stderr goes straight through.
  const hold = infraRerun ? unhandledHold() : null;
  const errDone = [];
  if (hold) {
    const errLines = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
    errLines.on('line', (l) => {
      for (const x of hold.line(l)) process.stderr.write(x + '\n');
    });
    errDone.push(new Promise((resolve) => errLines.on('close', resolve)));
  } else child.stderr.pipe(process.stderr, { end: false });
  const [status] = await Promise.all([
    new Promise((resolve) => {
      child.on('error', () => resolve(1));
      child.on('close', (code) => resolve(code ?? 1));
    }),
    new Promise((resolve) => lines.on('close', resolve)),
    ...errDone,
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
  if (hold) for (const x of hold.end(infraRed(r))) process.stderr.write(x + '\n');
  for (const x of phaseEndLines(name, r, { last, infraRerun, infraNote, filter })) process.stdout.write(x + '\n');
  return r;
}

/**
 * The lines a phase ends with, before nothing else (vitest's summary block, when kept, is last). A red phase gets its
 * KIND line (LOG-FULL-1, lib/outputTrim.js kindLine) before the verdict. A green phase that another follows (the
 * consistency phase) leaves its summary out (one summary per run); so does a main run red only on Vitest RPC timeouts
 * that runs once more (GATE-RPC-1, `infraRerun`), whose verdict says so. `infraNote` goes in the verdict line. Pure
 * apart from the filter's held lines.
 */
export function phaseEndLines(name, r, { last = true, infraRerun = false, infraNote = null, filter = phaseOutput() } = {}) {
  const again = infraRerun && infraRed(r);
  // SUITE-OVERLOAD-1: OVERLOADED instead of the red verdict, and no vitest summary: the gate reads its red files (and
  // reruns only those) from either one, and a green rerun of them would then stand for files this run never reached.
  const over = r.exit !== 0 ? r.counts?.overloaded : null;
  if (over) {
    const c = r.counts;
    const kind = phaseKind(c);
    // Any other failure makes it a plain red: the ones the watch saw or the final state has, and unhandled errors.
    const other = Math.max(over.other ?? 0, c.otherFailed ?? 0) + kind.unhandled;
    return [`test-phases: ${kindLine(kind)}`, ...filter.end(overloadLine({ ...over, other }, { sec: r.sec, done: c.files_done, total: c.files_total, reason: c.pool?.reason }), { summary: false })];
  }
  let verdict = again
    ? `test-phases: main suite red only on Vitest worker RPC timeouts (0 failed tests, ${r.sec} s): infra, not a test result`
    : verdictLine(name, r, { last });
  if (infraNote) verdict += ` [${infraNote}]`;
  const lines = filter.end(verdict, { summary: !again && (last || r.exit !== 0) });
  return r.exit !== 0 ? [`test-phases: ${kindLine(phaseKind(r.counts))}`, ...lines] : lines;
}

/**
 * P0-1: the live log and cause file names a phase child gets from spawnPhase, taken out of `env` (deleted there).
 * Called before startVitest, whose config load deletes them anyway. Null when not set.
 */
export function takePhaseEnv(env) {
  const liveFile = env.RAVENSEAT_TEST_LIVE_LOG || null;
  const causeOut = env.RAVENSEAT_TEST_PHASE_OUT || null;
  delete env.RAVENSEAT_TEST_LIVE_LOG;
  delete env.RAVENSEAT_TEST_PHASE_OUT;
  return { liveFile, causeOut };
}

/** vitest's banner of its unhandled error section on stderr (`⎯⎯⎯ Unhandled Errors ⎯⎯⎯`, colours removed). */
const UNHANDLED_SECTION = /^\s*⎯+\s*Unhandled Errors\s*⎯+\s*$/;

/**
 * P1-6 (review 13.12): the stderr of a main run that may run once more (GATE-RPC-1). vitest prints its unhandled error
 * section on stderr; for an RPC-only red that section stayed in the output above the rerun's, so the gate's reading of
 * the whole output (lib/deltaClass.js failingTestFiles, lib/outputTrim.js kindOf) saw an unhandled error and lost the
 * rerun's failing files. So from the section's banner on the lines are held: `end(again)` gives one note line when the
 * run goes again (the live failure log and the KIND line keep the details), else the held lines as they came. Lines
 * before the banner pass at once. Pure.
 */
export function unhandledHold() {
  let held = null;
  return {
    line(raw) {
      if (held) {
        held.push(raw);
        return [];
      }
      if (UNHANDLED_SECTION.test(String(raw).replace(ANSI, ''))) {
        held = [raw];
        return [];
      }
      return [raw];
    },
    end(again) {
      if (!held) return [];
      const lines = held;
      held = null;
      if (!again) return lines;
      return [`test-phases: the first main run's unhandled error section (${lines.length} lines, Vitest worker RPC timeouts only) is left out of this output, so the rerun's result stands alone; the live failure log has it`];
    },
  };
}

/** One phase in this process, through vitest's node API. Gives the exit code. */
async function phase(name, extra = []) {
  const { startVitest, BaseSequencer } = await import('vitest/node');
  const consistency = consistencyFiles();
  const LongestFirst = sequencerClass(BaseSequencer);
  // TEST-EFF-3: the red-team files of `npm run redteam` run there (gates.full runs it right after this suite), so the
  // main suite leaves them out unless RAVENSEAT_REDTEAM=1: the six light ones ran twice in every full gate.
  const redteam = process.env.RAVENSEAT_REDTEAM === '1' ? [] : redteamScriptFiles();
  // PHASE-EXCLUDE (review 13.12): cliExclude reaches vitest's root config only, never its projects, so the main phase ran
  // the consistency and light red-team files again. vitest.config.mjs adds this list to every project (runExcludes).
  globalThis[PHASE_EXCLUDE] = name === 'consistency' ? [] : [...consistency, ...redteam];
  const options =
    name === 'consistency'
      ? { root: ROOT, run: true, watch: false, name: CONSISTENCY_LABEL }
      : { root: ROOT, run: true, watch: false, bail: 0, cliExclude: [...consistency, ...redteam], sequence: { sequencer: LongestFirst } };
  const filters = name === 'consistency' ? consistency : extra;
  if (name === 'consistency' && !filters.length) return 0;
  // LOG-FULL-1: the live failure log and DEVTEST-LOG-1's cause file. Both names leave the environment here, before
  // startVitest: it loads vitest.config.mjs in this process, which deletes every RAVENSEAT_* outside its allow-list
  // (P0-1, review 13.12: read after it, the cause file name was always gone and GATE-RPC-1 never fired). So no vitest
  // worker and no nested vitest a test starts inherits them; vitest gets the reporter as an instance beside its own.
  const { liveFile, causeOut } = takePhaseEnv(process.env);
  // HEAVY-CI-1: the heavy E2E files this run leaves out (as vitest.config.mjs does), for the per-file times row.
  const leftOut = name === 'main' && !extra.length ? heavyE2eExcludes({ env: process.env, argv: [], root: ROOT }).length : 0;
  let live = null;
  if (liveFile) {
    const { default: LiveReporter } = await import('./vitest-live-reporter.mjs');
    live = new LiveReporter({ file: liveFile });
  }
  // SUITE-OVERLOAD-1: the main suite says how many test files run at once and why. The memory is read here, once, and the
  // same count goes to vitest (vitest.config.mjs reads poolFor again), so the line and the row are what the run uses.
  let pool = null;
  let counting = './scripts/test-run-reporter.mjs';
  if (name === 'main') {
    const p = poolFor({ argv: process.argv.slice(2), env: process.env });
    if (p.maxForks !== null) options.poolOptions = { forks: { minForks: 1, maxForks: p.maxForks } };
    pool = { workers: p.workers, forks: p.forks, reason: poolReason(p) };
    console.log(poolLine(p));
    live?.write(poolLine(p));
    const { default: TestRunReporter } = await import('./test-run-reporter.mjs');
    counting = new TestRunReporter({
      openRow: extra.length ? null : { via: 'test-phases', phase: 'main', mode: 'open', workers: p.workers, forks: p.forks, pool_reason: pool.reason },
      watchOverload: true,
      onOverload: (o) => live?.write(`OVERLOADED ${overloadText(o)} (${o.files.join(', ')}): the run stops`),
    });
  }
  if (live || name === 'main') options.reporters = ['default', counting, ...(live ? [live] : [])];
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
      {
        ...fileTimesRow(ctx.state.getFiles(), { root: ROOT, runS: Math.round((Date.now() - t0) / 100) / 10, exit: failedNow || process.exitCode ? 1 : 0, freePct, samples: memory.count(), leftOut }),
        // A run that stopped itself has its left out files as skipped: never a whole run to take times from.
        ...(counting.progress().overloaded ? { complete: false, overloaded: true } : {}),
      },
      { root: ROOT },
    );
  }
  if (causeOut) {
    try {
      fs.writeFileSync(causeOut, JSON.stringify({ ...phaseCounts(ctx.state, process.exitCode, ROOT), ...(name === 'main' ? { pool, ...counting.progress() } : {}) }));
    } catch {
      // error-ignored: the verdict line then names no cause beyond the failed tests
    }
  }
  // The open row goes last: from here the parent writes the run's own row at once (logRow).
  if (name === 'main') counting.finish();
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
  return spawnSync(process.execPath, [bin, 'run', ...args], { cwd: ROOT, stdio: 'inherit', windowsHide: true }).status ?? 1;
}

async function main(argv) {
  // TEST-WIDTH-1: first of all, so every process below gets this run's width and none of them counts as a run of its own.
  joinTestRun();
  if (argv[0] === '--phase' && (argv[1] === 'consistency' || argv[1] === 'main')) return phase(argv[1], argv.slice(2));
  if (argv.length === 1 && argv[0] === '--consistency-only') return runPhases({ runPhase: spawnPhase, runGuards, log: logRow, consistencyOnly: true });
  // --files a b: the gate's file rerun (gate-file-rerun above), one plain vitest run of exactly these files.
  if (argv[0] === '--files') return argv.length > 1 ? plainVitest(argv.slice(1)) : 2;
  // --guards: only the guard tests (npm run test:guards), with the file list Node 20 needs.
  // TEST-P0-1: then the repo guards with the register tests' cases (guardExtraSteps), the quick gate's register coverage.
  if (argv.length === 1 && argv[0] === '--guards') {
    const g = await runGuards();
    if (g !== 0) return g;
    return runSteps(guardExtraSteps({ changed: guardCodeFilesChanged() }), { run: runStep });
  }
  if (argv.length) return plainVitest(argv);
  const live = startLiveLog();
  if (live) console.log(`test-phases: live failure log ${live} (FAIL, SLOW, UNHANDLED and RUNNING lines as they happen)`);
  return runPhases({ runPhase: spawnPhase, runGuards, log: logRow });
}

/** Live logs kept in gate-logs/ (the newest; older ones are removed when a full run starts). */
const LIVE_KEEP = 20;

/**
 * LOG-FULL-1: the live failure log of this full run, <dataFolder>/gate-logs/<run>-live.log (the run: a UTC stamp and
 * this pid, as gates.mjs names its gate logs), or the file RAVENSEAT_TEST_LIVE_LOG already names. Sets that variable,
 * so the phase children hand it to their vitest. The data folder comes from lib/queueConfig.js; when it cannot be read,
 * or it lies inside this tree and git does not ignore it (a file there would make the checked tree unclean), the log
 * goes to the temp folder. Fail open: null, and the run goes on without a live log.
 */
function startLiveLog() {
  try {
    if (process.env.RAVENSEAT_TEST_LIVE_LOG) return process.env.RAVENSEAT_TEST_LIVE_LOG;
    let dir = path.join(os.tmpdir(), 'ravenseat-gate-logs');
    try {
      const data = require('../plugin/scripts/orchestrator/lib/queueConfig.js').dataFolder();
      const d = path.join(data, 'gate-logs');
      const rel = path.relative(ROOT, d);
      const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      const ignored = !inside || spawnSync('git', ['-C', ROOT, 'check-ignore', '-q', '--no-index', path.join(d, 'x-live.log')], { timeout: 10000, windowsHide: true }).status === 0;
      if (ignored) dir = d;
    } catch {
      // error-ignored: the temp folder
    }
    fs.mkdirSync(dir, { recursive: true });
    pruneLiveLogs(dir);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const file = path.join(dir, `${stamp}-${process.pid}-live.log`);
    fs.writeFileSync(file, '');
    process.env.RAVENSEAT_TEST_LIVE_LOG = file;
    return file;
  } catch {
    return null; // error-ignored: no live log
  }
}

/** Keeps the newest LIVE_KEEP live logs in dir. Fail open. */
function pruneLiveLogs(dir) {
  try {
    const live = fs
      .readdirSync(dir)
      .filter((n) => /^\d{8}T\d{6}Z-\d+-live\.log$/.test(n))
      .sort()
      .reverse();
    for (const n of live.slice(LIVE_KEEP - 1)) fs.rmSync(path.join(dir, n), { force: true });
  } catch {
    // error-ignored: nothing pruned
  }
}

/** npm run test:guards (node --test on tests/guards/*.test.mjs), in the foreground. Gives its exit code. A folder as
 * the argument fails on Windows (read as a module path), and Node 20 does not expand a glob itself (CI 12.12: "Could
 * not find tests/guards/*.test.mjs"), so the files are listed here. */
async function runGuards() {
  const files = fs.readdirSync(path.join(ROOT, 'tests', 'guards')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => path.join('tests', 'guards', f));
  if (!files.length) return 1;
  return runSteps([guardTestsStep(files, { width: joinTestRun() })], { run: runStep });
}

/**
 * The first step of `npm run test:guards`: the guard tests, with Node's own output for this Node and terminal (tap before
 * Node 23 without a terminal, else spec: naming a second reporter turns the default off) and this file as the second
 * reporter (guardFileLines, its default export). guardFilesAtOnce says how many files run at the same time, from the cores
 * and this run's `width` (TEST-WIDTH-1). The slowest file starts first; without it the rest run as they are. Pure.
 */
export function guardTestsStep(files, { cores = os.availableParallelism(), root = ROOT, width = null, platform = process.platform } = {}) {
  const own = process.stdout.isTTY || Number(process.versions.node.split('.')[0]) >= 23 ? 'spec' : 'tap';
  const to = '--test-reporter-destination=stdout';
  const slow = (f) => path.basename(f) === SLOWEST_GUARD;
  // The order depends on Node: node --test sorts its file arguments by name (seen on Node 24), so the order here alone does
  // nothing, and a full path (C:\ or /) sorts before tests/. If Node stops sorting, the order here still puts it first.
  // From Node 21 the arguments are glob patterns, and one that matches nothing is dropped without a word when another
  // matches. So a root with a glob character keeps the relative path: GATE-40 then runs in its place by name, never not at all.
  // A backslash counts too where a folder name can hold one (not on Windows, where it is the separator).
  const glob = GLOB_CHARS.test(root) || (platform !== 'win32' && root.includes('\\'));
  const full = (f) => (glob ? f : path.resolve(root, f));
  const ordered = [...files.filter(slow).map(full), ...files.filter((f) => !slow(f))];
  return { name: 'the guard tests', args: ['--test', `--test-concurrency=${guardFilesAtOnce({ cores, width })}`, `--test-reporter=${own}`, to, `--test-reporter=${pathToFileURL(SELF).href}`, to, ...ordered] };
}

const SLOWEST_GUARD = 'gate-40.test.mjs';
const GLOB_CHARS = /[*?[\]{}()!+@]/;

/** The line of a file in which a test itself failed (guardFileLines). */
const NAMED_RED = 'test:guards: red by a test of its own: ';
/** Node's failureType of a test that did not fail itself: it was cut off, or only a test under it is red. */
const CUT_OFF = new Set(['cancelledByParent', 'testAborted', 'subtestsFailed']);

/**
 * GUARDS-STALL-1: a node --test reporter that says when each test file starts, is done, and has a red test (a todo case is
 * none), in the lines of scripts/test-run-reporter.mjs fileLine. node --test gives a file as a test of its own, named by
 * its path. Node 20 sends no end of a file, so there every started file counts as running.
 * node --test holds a file's results (test:fail too) back while a file before it still runs, so a red file behind a hanging
 * one is known only by its own end: test:complete with passed false, which is never held back.
 * STALL-NOT-RED-1: a red test of its own (not the file's end, nor a test only cut off) gives a NAMED_RED line too, the one
 * kind that counts after the silence stop. A red test in a file that hangs itself, while a file before it hangs too, is
 * given only once the first one has ended, so only when node --test outlives its files at the kill: often it does not.
 * Not known here: a red test in a file that blocks its thread before the result is sent. Node gives no event for it.
 */
export default async function* guardFileLines(source) {
  const slashed = (p) => String(p).replace(/\\/g, '/');
  const red = new Set();
  const named = new Set();
  for await (const { type, data } of source) {
    if (!data?.file) continue;
    const file = slashed(path.relative(ROOT, data.file));
    const isFile = data.nesting === 0 && slashed(data.file).endsWith(slashed(data.name)) && /\.test\.[cm]?js$/.test(data.name);
    const isRed = type === 'test:fail' || (type === 'test:complete' && data.details?.passed === false);
    if (isRed && data.todo === undefined && data.skip === undefined) {
      if (!red.has(file)) {
        red.add(file);
        yield fileText('red', file);
      }
      if (!isFile && !CUT_OFF.has(data.details?.error?.failureType) && !named.has(file)) {
        named.add(file);
        yield `\n${NAMED_RED}${file}\n`;
      }
    }
    if (type === 'test:dequeue' && isFile) yield fileText('started', file);
    else if (type === 'test:complete' && isFile) yield fileText('done', file);
  }
}

/**
 * GUARDS-STALL-1: how long a step of test:guards may write nothing before it is stopped. Measured 22.12: the longest quiet
 * stretch of a green run is 4 s, and 60 s for the repo guards the first time in a new copy of the repo.
 */
export const SILENCE_MS = 120_000;
/** The exit code of a step that stood still twice: no verdict, as gates.mjs's own for a stalled run. */
export const STALLED_EXIT = 3;

/**
 * Ends a step's process tree (lib/treeRun.js killTree) and says whether that worked: false when taskkill gave an error, as
 * then a process of it may live on without holding the pipes. Exit 128 is no such error: the process was not found, so it
 * had already ended (runStep still waits for the pipes to close). `platform` and `run` (spawnSync): for the tests.
 */
export function endTree(pid, { platform = process.platform, run = spawnSync } = {}) {
  let ok = true;
  require('../plugin/scripts/orchestrator/lib/treeRun.js').killTree(pid, platform, (...a) => {
    const r = run(...a);
    ok = r?.status === 0 || r?.status === 128;
    return r;
  });
  return ok;
}

/**
 * GUARDS-STALL-1: one step as a child process, its output passed on as it comes. After `silenceMs` without any, its process
 * tree is ended: the child runs under lib/treeRun.js's guard in a group of its own, as gates.mjs starts a gate command, so
 * the kill reaches all of it and only it, and nothing of it outlives this script. The tree counts as ended when the kill
 * worked (endTree) and its pipes close within the grace time after it; otherwise `stalled.ended` is false.
 * Gives { code, redIn, stalled }: the exit code, the first file with a red test (fileLine; after the stop NAMED_RED only), and null or
 * { sec, where, ended }. `start`, `kill`, `timers`, `now` and `write`: for the tests.
 */
export function runStep(step, { silenceMs = SILENCE_MS, start = spawn, kill = endTree, timers = { set: setTimeout, clear: clearTimeout }, now = Date.now, write = (stream, d) => stream.write(d) } = {}) {
  const TR = require('../plugin/scripts/orchestrator/lib/treeRun.js');
  return new Promise((resolve) => {
    const options = guardsSpawnOptions();
    const child = start(process.execPath, TR.guardExecArgs(step.args), { ...options, windowsHide: true, env: { ...options.env, ...step.env } });
    const running = new Set();
    let last = null; // the last line with text that names no file
    let redIn = null;
    let quietFrom = now();
    let stalled = null;
    let timer = null;
    let exited = false;
    let over = false;
    const end = (code) => {
      over = true;
      timers.clear(timer);
      resolve({ code, redIn, stalled });
    };
    /** Ends without the pipes when a process outside the tree keeps them open. */
    const giveUp = (after) => {
      timers.clear(timer);
      timer = timers.set(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        after();
      }, TR.GRACE_MS);
    };
    const silent = () => {
      const where = running.size ? `still running: ${[...running].join(', ')}` : last ? `last line: ${last}` : 'no line yet';
      stalled = { sec: Math.round((now() - quietFrom) / 1000), where, ended: true };
      if (kill(child.pid) === false) stalled.ended = false;
      // Only now: the kill is synchronous and may take longer than the grace time itself.
      if (over) return;
      giveUp(() => {
        stalled.ended = false;
        end(null);
      });
    };
    // One turn of the event loop before the kill: when this process stood still itself (a sleeping machine), the step's
    // output or its exit code is waiting unread, and either one means it did not stand still.
    const look = () => {
      timer = timers.set(silent, 0);
    };
    const arm = () => {
      timers.clear(timer);
      timer = timers.set(look, silenceMs);
    };
    const follow = (stream, to) => {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (d) => {
        write(to, d);
        const lines = (rest + d).replace(ANSI, '').split(/\r?\n/);
        rest = lines.pop();
        for (const l of lines) {
          const f = fileLineOf(l);
          // Also after the stop: a test's own result that node --test had held back.
          if (l.startsWith(NAMED_RED)) redIn ??= l.slice(NAMED_RED.length);
          else if (f?.what === 'started') running.add(f.file);
          else if (f?.what === 'done') running.delete(f.file);
          else if (f) {
            // STALL-NOT-RED-1: after the stop, node --test names the files the kill itself ended as failed too.
            if (!stalled) redIn ??= f.file;
          } else if (l.trim()) last = l.trim().slice(0, 200);
        }
        if (stalled || exited) return;
        quietFrom = now();
        arm();
      });
    };
    follow(child.stdout, process.stdout);
    follow(child.stderr, process.stderr);
    child.on('error', (e) => {
      write(process.stderr, `${e.message}\n`);
      end(1);
    });
    // The step is over: its exit code counts, also when something it left behind still holds the pipes.
    child.on('exit', (code) => {
      exited = true;
      if (!stalled) giveUp(() => end(code ?? 1));
    });
    child.on('close', (code) => end(stalled ? null : (code ?? 1)));
    arm();
  });
}

/**
 * TEST-WINHIDE-GAPS-1: the options of a step's child of `npm run test:guards`. windowsHide hides that child only;
 * node --test starts one more process per file, and the guard files call git and node again, so the env also carries
 * the hide preload (hiddenWindowsEnv: on Windows only, RAVENSEAT_HIDE_WINDOWS=off turns it off). Required here, never at
 * load (DEVTEST-ISOLATE-1). Piped and in its own group for runStep; no stdin, so nothing can wait on it.
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [platform]
 */
export function guardsSpawnOptions(env = process.env, platform = process.platform) {
  const { hiddenWindowsEnv } = require('../plugin/scripts/orchestrator/lib/hideWindows.cjs');
  return { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true, env: hiddenWindowsEnv(env, platform) };
}

/**
 * The step of `npm run test:guards` after the guard tests: scripts/precheck-guards.mjs with the store register check and
 * every case of the register tests (on any change), and on `changed` (hermeticEnv, renameGuard, noRawQueueSeed and the
 * e2eFiles ratchet, a text scan well under a second). The register test files run there as plain Node: starting vitest for
 * them took longer than their cases. Each step is { name, args, env? } for `node <args>`. Pure.
 */
export function guardExtraSteps({ root = ROOT, changed = [] } = {}) {
  return [{ name: 'the repo guards (scripts/precheck-guards.mjs)', args: [path.join(root, 'scripts', 'precheck-guards.mjs'), '--store-register', '--register-cases', ...changed] }];
}

/**
 * Runs the steps one by one with `run(step)` (runStep) and stops at the first one that is not green. Says one line when a
 * step starts and one with its verdict and time, so the time each step adds to the quick gate is in its log. Gives the
 * exit code. Pure apart from what the callbacks do.
 * GUARDS-STALL-1: a step that stood still says where at once, and runs once more. Twice, or when its processes could not be
 * ended (never two copies at the same time), is no verdict: STALLED_EXIT. A step with a red test is red and never runs
 * again, also when it stood still after it: a green second run would hide that test.
 */
export async function runSteps(steps, { run, now = Date.now, say = console.log }) {
  for (const s of steps) {
    say(`test:guards: ${s.name} started`);
    const t = now();
    const quiet = (r) => `no output for ${r.stalled.sec} s (${r.stalled.where})`;
    const noVerdict = (r) => r.stalled && !r.redIn;
    let r = await run(s);
    let note = '';
    if (noVerdict(r) && r.stalled.ended) {
      say(`test:guards: ${s.name} stood still, ${quiet(r)}: stopped, and it runs once more (it may have been working without output)`);
      note = `, on its second run: the first stood still for ${r.stalled.sec} s`;
      r = await run(s);
    }
    if (noVerdict(r)) {
      const why = r.stalled.ended ? '' : `; its processes could not be ended${note ? '' : ', so it was not run again'}`;
      say(`test:guards: STALLED: ${s.name} stood still${note ? ' twice' : ''}, ${quiet(r)}${why}. No verdict: not green and not a failed test, so run it again`);
      return STALLED_EXIT;
    }
    if (r.stalled) note += `: a red test in ${r.redIn}, then ${quiet(r)}`;
    const code = r.stalled ? 1 : r.code;
    say(`test:guards: ${s.name} ${code === 0 ? 'green' : 'RED'} in ${((now() - t) / 1000).toFixed(1)} s${note}`);
    // A step's own exit 3 is red: only this function says STALLED_EXIT.
    if (code !== 0) return code === STALLED_EXIT ? 1 : code;
  }
  return 0;
}

/**
 * The files this checkout changed for the repo guards: the commits since the base (origin/main, else main) and what is
 * not committed yet, repo-relative. Fail open: [] (precheck-guards then runs only its repo-wide e2eFiles ratchet).
 * Its own name (cicd-RV59): the other changed-file helpers (cli/planCheck.mjs, gates.mjs, lib/conflictPredict.js,
 * test-changed.mjs) differ in base, filter and error shape (a log since a date, the configured base with a fork point and
 * an error object, rename status), and this one is code files only under a command line cap, so it is not shared.
 */
const CODE_FILE = /\.(ts|mts|cts|js|mjs|cjs)$/;
function guardCodeFilesChanged() {
  // cicd-RV115 (PRECHECK-CANON-2 security L2): core.quotepath=off, so a non-ASCII path is listed as it is, not C-quoted.
  const git = (args) => spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: ROOT, encoding: 'utf8', timeout: 10000, windowsHide: true });
  const base = ['origin/main', 'main'].find((b) => git(['rev-parse', '-q', '--verify', `${b}^{commit}`]).status === 0);
  const out = new Set();
  for (const args of [base ? ['diff', '--name-only', `${base}...HEAD`] : null, ['diff', '--name-only', 'HEAD']]) {
    if (!args) continue;
    const r = git(args);
    if (r.status === 0) for (const f of (r.stdout ?? '').split(/\r?\n/)) if (CODE_FILE.test(f.trim())) out.add(f.trim());
  }
  // Only code files are scanned; the list stays under the Windows command line limit (a long-lived branch).
  const keep = [];
  let chars = 0;
  for (const f of out) if ((chars += f.length + 1) < 24_000) keep.push(f);
  return keep;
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
