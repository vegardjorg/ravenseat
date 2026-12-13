// =============================================================
// test-sequencer.mjs: the run order and shard split of every vitest run (vitest.config.mjs and scripts/test-phases.mjs).
//
// Why its own file (PHASE-RECURSE-1, 12.12): vitest.config.mjs imported this code from scripts/test-phases.mjs, a
// runnable script. Vite bundles the config with each file's import.meta.url kept, so in test-phases's phase child the
// script's entry check matched on every config load and started a nested vitest in the same process (107 workers on a
// 2-fork limit). This module has no entry block: the config never imports a runnable script.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONSISTENCY_TESTS, HEAVY_E2E_SEC, SLOW_LIST, shardEstimate, slowTimes, upperDrive } from './test-changed.mjs';

// TEST-EFF-2: the time table (slowTimes, shardEstimate) lives in test-changed.mjs, so its --list estimate and the shard
// split below read the same times with no import cycle; re-exported here for test-phases.mjs and the tests.
export { shardEstimate, slowTimes };

const ROOT = upperDrive(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));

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

function readSlowTimes(root = ROOT) {
  try {
    return slowTimes(fs.readFileSync(path.join(root, SLOW_LIST), 'utf8'));
  } catch {
    // error-ignored: a missing slow list means no fallback times
    return new Map();
  }
}

// ---- HEAVY-CI-1 (owner 13.12): the heavy E2E files run in CI, not in the local full suite ----------------------------
// Measured 13.12 (test-file-times.jsonl): 61 files with a median of HEAVY_E2E_SEC or more carry about 68 % of the
// suite's worker time. With push.ciProof the whole suite runs on GitHub Actions before main moves, so a local run leaves
// them out (vitest.config.mjs) and says so in one informative GATE PARTIAL line (owner 13.12: the gate evidence is not
// changed by it).

/** The variable that brings the heavy files back into a local run. */
export const FULL_E2E_ENV = 'RAVENSEAT_FULL_E2E';

/**
 * The path-like filters on a vitest command line (a path or a test file name, never a flag, a flag's value or a bare
 * word such as test-phases's `--phase main`), repo-relative with forward slashes. Pure.
 */
export function namedPaths(argv, root = ROOT) {
  return (argv ?? [])
    .map(String)
    .filter((a) => !a.startsWith('-') && (/[\\/]/.test(a) || /\.test\.|\.[cm]?[jt]s$/.test(a)))
    .map((a) => (path.isAbsolute(a) ? path.relative(root, a) : a).split(path.sep).join('/').replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(Boolean);
}

/**
 * The heavy E2E files a local run leaves out: the slow list's files with a median of HEAVY_E2E_SEC or more, except one a
 * path on the command line names (a targeted `vitest run <file>`, test-changed's pick, a red file's rerun). None in CI
 * (CI set) or with RAVENSEAT_FULL_E2E=1: there every file runs. `slowText` is the slow list's text (read when null).
 * Pure apart from that read.
 */
export function heavyE2eExcludes({ env = process.env, argv = process.argv.slice(2), root = ROOT, slowText = null } = {}) {
  if (env.CI || env[FULL_E2E_ENV] === '1') return [];
  let text = slowText;
  if (text == null) {
    try {
      text = fs.readFileSync(path.join(root, SLOW_LIST), 'utf8');
    } catch {
      return []; // error-ignored: no slow list, nothing left out
    }
  }
  const named = namedPaths(argv, root);
  return [...slowTimes(text)]
    .filter(([, sec]) => sec >= HEAVY_E2E_SEC)
    .map(([file]) => file)
    .filter((file) => !named.some((n) => file.includes(n) || n.endsWith(file)));
}

/**
 * PHASE-EXCLUDE (review 13.12): the globalThis key under which scripts/test-phases.mjs hands vitest.config.mjs the main
 * phase's excludes (the consistency files and npm run redteam's files). In-process (test-phases runs startVitest in its
 * phase child, where vitest loads the config), so no variable leaks to the workers or a nested run.
 */
export const PHASE_EXCLUDE = Symbol.for('ravenseat.phaseExclude');

/**
 * The excludes of this run, for every project of vitest.config.mjs: the `--exclude <file>` pairs and `--exclude=<file>`
 * on the command line (test-changed's skipped slow files) and the list test-phases set under PHASE_EXCLUDE, with forward
 * slashes, each once. Needed because vitest gives its cliExclude to the root config only, never to inline projects
 * (vitest resolveProjects passes a short list of overrides, exclude not among them): the main phase ran the consistency
 * and light red-team files a second time, and test-changed ran the slow files it said it skipped. Pure.
 */
export function runExcludes({ argv = process.argv.slice(2), phase = globalThis[PHASE_EXCLUDE] } = {}) {
  const out = [];
  const args = (argv ?? []).map(String);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--exclude' && i + 1 < args.length) out.push(args[++i]);
    else if (args[i].startsWith('--exclude=')) out.push(args[i].slice('--exclude='.length));
  }
  for (const f of Array.isArray(phase) ? phase : []) if (typeof f === 'string') out.push(f);
  return [...new Set(out.filter(Boolean).map((f) => f.replace(/\\/g, '/')))];
}

/** The one line a run that leaves heavy files out prints (informative only). */
export function heavyE2eLine(count) {
  return `GATE PARTIAL: ${count} heavy E2E files run in CI; ${FULL_E2E_ENV}=1 includes them locally`;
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

/**
 * The sequencer for every vitest run (vitest.config.mjs and the phases in test-phases.mjs): the consistency files first,
 * then the files that failed last time, then longest first (LongestFirst); with --shard, shards packed by time
 * (balancedShard). Before, a sharded or filtered run (plainVitest) used vitest's own order and hash split.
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
