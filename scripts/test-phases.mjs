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
import { CONSISTENCY_TESTS, SLOW_LIST } from './test-changed.mjs';
import { upperDrive } from './test-changed.mjs';
import { appendRun } from './test-runs.mjs';

// INSP-18 (as DRIVE-CASE-1, FR-82, in test-changed.mjs): a lower-case drive letter (c:\prosjekter\... after a worktree
// switch) made vitest load itself twice under two spellings of one path and fail with "Vitest failed to find the
// runner". So the root, the phase child's script path and vitest's root all get an upper-case drive letter on win32.
// Pinned in tests/guards/vitestUpperDrive.test.mjs.
const ROOT = upperDrive(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const SELF = upperDrive(fileURLToPath(import.meta.url));

/** The project label of the consistency phase in vitest's output (|consistency-phase| without colours). */
export const CONSISTENCY_LABEL = 'consistency-phase';

/** The consistency phase's files: the keys of CONSISTENCY_TESTS that exist under root (a missing one is skipped). */
export function consistencyFiles(root = ROOT, list = CONSISTENCY_TESTS) {
  return Object.keys(list).filter((f) => fs.existsSync(path.join(root, f)));
}

/** A repo-relative path with forward slashes. */
const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

/**
 * The run order of the main suite: the files with a measured time first, longest first; then the files without one,
 * largest first (a new file has no time yet); ties by path, so the order is stable. `timeOf(file)` gives ms or null,
 * `sizeOf(file)` bytes. Pure.
 */
export function longestFirst(files, timeOf, sizeOf = () => 0) {
  const rows = files.map((f) => ({ f, t: timeOf(f), s: sizeOf(f) }));
  const known = (r) => Number.isFinite(r.t);
  return rows
    .sort((a, b) => {
      if (known(a) !== known(b)) return known(a) ? -1 : 1;
      if (known(a) && a.t !== b.t) return b.t - a.t;
      if (!known(a) && a.s !== b.s) return b.s - a.s;
      return a.f < b.f ? -1 : a.f > b.f ? 1 : 0;
    })
    .map((r) => r.f);
}

/** The measured time of a file in ms: vitest's results cache (the last run), else slow-e2e.json's median, else null. */
export function measuredTime(relPath, { cached = null, slow = new Map() } = {}) {
  if (cached && Number.isFinite(cached.duration)) return cached.duration;
  const s = slow.get(relPath);
  return Number.isFinite(s) ? s * 1000 : null;
}

/** The slow list's text (slow-e2e.json) as a Map of path to median seconds; empty when it cannot be read. Pure. */
export function slowTimes(text) {
  const out = new Map();
  try {
    const d = JSON.parse(text);
    for (const e of Array.isArray(d?.files) ? d.files : []) if (typeof e?.file === 'string' && Number.isFinite(e.medianSec)) out.set(e.file, e.medianSec);
  } catch {
    // error-ignored: no slow list means no fallback times
  }
  return out;
}

function readSlowTimes(root = ROOT) {
  try {
    return slowTimes(fs.readFileSync(path.join(root, SLOW_LIST), 'utf8'));
  } catch {
    // error-ignored: a missing slow list means no fallback times
    return new Map();
  }
}

/**
 * SHARD-BAL (test audit 11.12): the files of shard `index` (1-based) of `count`, packed by estimated time instead of
 * vitest's hash split (38 % apart on Windows CI). Longest first onto the least-loaded shard; ties by path, then the
 * lowest shard. `timeOf(file)` must give the same ms in every shard job (no per-machine cache), or a file can run in
 * two shards or none (shards-complete). Pure.
 */
export function balancedShard(files, { index, count, timeOf, keyOf = (f) => String(f) }) {
  const rows = files.map((f) => ({ f, t: timeOf(f), k: keyOf(f) }));
  rows.sort((a, b) => b.t - a.t || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  const load = Array.from({ length: count }, () => 0);
  const mine = [];
  for (const r of rows) {
    let at = 0;
    for (let i = 1; i < count; i++) if (load[i] < load[at]) at = i;
    load[at] += r.t;
    if (at === index - 1) mine.push(r.f);
  }
  return mine;
}

/** The estimate a shard split uses: slow-e2e.json's median, else from the file size (about 1 s per 10 KB, at least 1 s). */
export function shardEstimate(relPath, sizeBytes, slow) {
  const s = slow.get(relPath);
  if (Number.isFinite(s)) return s * 1000;
  return Math.max(1000, Math.round((sizeBytes || 0) / 10));
}

/**
 * The sequencer for every vitest run (vitest.config.mjs and the phases here): the consistency files first, then the
 * files that failed last time, then longest first (LongestFirst); with --shard, shards packed by time (balancedShard).
 * Before, a sharded or filtered run (plainVitest) used vitest's own order and hash split.
 */
export function sequencerClass(BaseSequencer, { root = ROOT } = {}) {
  const slow = readSlowTimes(root);
  const first = new Set(Object.keys(CONSISTENCY_TESTS));
  const size = (s) => {
    try {
      return fs.statSync(s.moduleId).size;
    } catch {
      // error-ignored: an unreadable file sorts as empty
      return 0;
    }
  };
  return class LongestFirst extends BaseSequencer {
    async shard(files) {
      const { index, count } = this.ctx.config.shard;
      const key = (s) => rel(this.ctx.config.root, s.moduleId);
      return balancedShard(files, { index, count, keyOf: key, timeOf: (s) => shardEstimate(key(s), size(s), slow) });
    }
    async sort(files) {
      const key = (s) => rel(this.ctx.config.root, s.moduleId);
      const cached = (s) => this.ctx.cache.getFileTestResults(`${s.project.name}:${key(s)}`);
      const time = new Map(files.map((s) => [s, measuredTime(key(s), { cached: cached(s), slow })]));
      const order = longestFirst(files, (s) => time.get(s), size);
      // Failed last time first, as vitest's own BaseSequencer does (lost when LongestFirst replaced it; test audit 11.12).
      const rank = (s) => (first.has(key(s)) ? 0 : cached(s)?.failed === true ? 1 : 2);
      return [0, 1, 2].flatMap((r) => order.filter((s) => rank(s) === r));
    }
  };
}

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

/** The verdict line of a phase (printed just before vitest's summary block); `last`: no phase follows. */
export function verdictLine(name, r, { last = name === 'main' } = {}) {
  if (name === 'consistency') {
    return r.exit === 0
      ? `test-phases: consistency phase green (${r.counts?.modules ?? '?'} files, ${r.counts?.tests ?? '?'} tests, ${r.sec} s)${last ? '' : '; the main suite starts next'}`
      : `test-phases: RED in the consistency phase (${r.counts?.failed ?? '?'} failed tests, ${r.sec} s); the main suite was not started, so this is not a full-suite result`;
  }
  return r.exit === 0 ? `test-phases: main suite green (${r.sec} s), after a green consistency phase` : `test-phases: RED in the main suite (${r.counts?.failed ?? '?'} failed tests, ${r.sec} s), after a green consistency phase`;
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
  const t0 = Date.now();
  const env = { ...process.env, RAVENSEAT_TEST_RUN_OUT: out };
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
  const options =
    name === 'consistency'
      ? { root: ROOT, run: true, watch: false, name: CONSISTENCY_LABEL }
      : { root: ROOT, run: true, watch: false, bail: 0, cliExclude: consistency, sequence: { sequencer: LongestFirst } };
  const filters = name === 'consistency' ? consistency : extra;
  if (name === 'consistency' && !filters.length) return 0;
  const ctx = await startVitest('test', filters, options);
  if (!ctx) return 1;
  const failed = ctx.state.getCountOfFailedTests() > 0 || ctx.state.getUnhandledErrors().length > 0;
  return failed || process.exitCode ? 1 : 0;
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
  if (argv.length) return plainVitest(argv);
  return runPhases({ runPhase: spawnPhase, runGuards, log: logRow });
}

/** npm run test:guards (node --test on tests/guards/*.test.mjs), in the foreground. Gives its exit code. A folder as
 * the argument fails on Windows (read as a module path), so a glob, which node --test expands itself. */
function runGuards() {
  return spawnSync(process.execPath, ['--test', 'tests/guards/*.test.mjs'], { cwd: ROOT, stdio: 'inherit' }).status ?? 1;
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
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
