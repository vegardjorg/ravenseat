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
// LOCAL-RISK-1 review: one E2E definition, the ratchet's (scripts/lib/e2eFiles.mjs: the vitest e2e include list, then
// test-pools.mjs isUnitFile), so the local split and the E2E count can never drift apart.
import { E2E_INCLUDE, globToRegex, isE2eFile as isE2eText } from './lib/e2eFiles.mjs';

const E2E_INCLUDE_RE = E2E_INCLUDE.map(globToRegex);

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

// ---- TEST-FAST-1 (owner 28.12): the CI shard split has a time table of its own ---------------------------------------
// slow-e2e.json also decides what the quick gate skips and holds local medians of the slow files only, so every other file
// was guessed from its size. shard-times.json has the seconds of every file on Windows CI (scripts/shard-times.mjs makes
// it) and is read for the split only. It is checked in, so every shard job packs by the same numbers.

/** The shard split's time table, repo-relative. */
export const SHARD_TIMES = 'scripts/shard-times.json';

/** The table's text as a Map of repo path to seconds; an entry without a usable number is left out. Broken: empty. Pure. */
export function parseShardTimes(text) {
  try {
    const files = JSON.parse(String(text ?? ''))?.files ?? {};
    return new Map(Object.entries(files).filter(([, sec]) => Number.isFinite(sec) && sec >= 0));
  } catch {
    return new Map(); // error-ignored: no table, every file gets shardEstimate and the run goes on
  }
}

function readShardTimes(root) {
  try {
    return parseShardTimes(fs.readFileSync(path.join(root, SHARD_TIMES), 'utf8'));
  } catch {
    return new Map(); // error-ignored: a missing table, as a broken one above
  }
}

/** One file's time in ms for the shard split: the table's, else shardEstimate (slow-e2e.json, then the size). Pure. */
export function shardTime(relPath, sizeBytes, { table = new Map(), slow = new Map() } = {}) {
  const sec = table.get(relPath);
  return Number.isFinite(sec) ? sec * 1000 : shardEstimate(relPath, sizeBytes, slow);
}

// ---- HEAVY-CI-1 (owner 13.12): some E2E files run in CI, not in the local full suite ---------------------------------
// With push.ciProof the whole suite runs on GitHub Actions before main moves, so a local run leaves some E2E files out
// (vitest.config.mjs) and says so in one informative GATE PARTIAL line (owner 13.12: the gate evidence is not changed by
// it). Which files: by risk since LOCAL-RISK-1 (riskExcludes below), no longer by time.

/** The variable that brings the left-out files back into a local run (gates --full sets it at the thorough level). */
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

// ---- LOCAL-RISK-1 (owner 14.12): the local standard run leaves E2E files out by RISK, not by time ---------------------
// HEAVY-CI-1's time rule (slow-e2e.json median HEAVY_E2E_SEC or more) sent high-risk files (queueBaseGate, batchMerge,
// gitSurfaceBaseline, storeJournalFlow) to CI only and kept about 78 low-risk files local. Now scripts/e2e-risk.json
// gives each E2E file a tier: core (always local), flow (only its flowSmoke files local) or low (CI only). A file no
// pattern names is core. The slow list keeps its other jobs: test-changed's quick-gate skips, and the shard
// time of a file shard-times.json does not name.

/** The risk list, repo-relative. */
export const RISK_LIST = 'scripts/e2e-risk.json';
/** The folders the E2E include lists of vitest.config.mjs reach. */
export const E2E_ROOTS = ['tests/orchestrator', 'bench', 'scripts/__tests__', 'eslint-rules'];

/** A path glob (* within one folder, ** any folders, ? one character) as an anchored RegExp. Pure. */
export function globRegExp(glob) {
  let out = '';
  const g = String(glob);
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 2;
    } else if (g.startsWith('**', i)) {
      out += '.*';
      i += 1;
    } else if (g[i] === '*') out += '[^/]*';
    else if (g[i] === '?') out += '[^/]';
    else out += g[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** The risk list's text as { core, low, flow, flowSmoke }: RegExp lists and a Set of smoke paths. Broken text: empty. */
export function parseRisk(text) {
  let raw = {};
  try {
    raw = JSON.parse(String(text ?? '')) ?? {};
  } catch {
    raw = {}; // error-ignored: a broken list names nothing, so every file counts as core (nothing left out)
  }
  const globs = (k) => (Array.isArray(raw[k]) ? raw[k].filter((g) => typeof g === 'string' && g).map(globRegExp) : []);
  const smoke = Array.isArray(raw.flowSmoke) ? raw.flowSmoke.filter((g) => typeof g === 'string') : [];
  return { core: globs('core'), low: globs('low'), flow: globs('flow'), flowSmoke: new Set(smoke), heavyCoreToCi: raw.heavyCoreToCi === true };
}

/**
 * The tier of one test file (a repo path): 'core', 'low', 'flow' (CI only) or 'smoke' (a flow file that stays local).
 * The first match wins: core, low, flow; a file no pattern names is 'core'. Pure.
 */
export function riskTier(file, risk) {
  const p = String(file).replace(/\\/g, '/');
  const hit = (list) => (list ?? []).some((re) => re.test(p));
  if (hit(risk?.core)) return 'core';
  if (hit(risk?.low)) return 'low';
  if (hit(risk?.flow)) return risk?.flowSmoke?.has(p) ? 'smoke' : 'flow';
  return 'core';
}

/**
 * The test files under the E2E roots that the e2e include list matches (scripts/lib/e2eFiles.mjs E2E_INCLUDE),
 * repo-relative with forward slashes (node_modules and dot folders skipped).
 */
export function e2eCandidates(root = ROOT) {
  const out = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return; // error-ignored: a partial checkout without the folder has no such files
    }
    for (const e of entries) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p);
      } else if (/\.test\.(ts|mjs)$/.test(e.name) && E2E_INCLUDE_RE.some((re) => re.test(p))) out.push(p);
    }
  };
  for (const r of E2E_ROOTS) walk(r);
  return out.sort();
}

/** Is this file an E2E file (scripts/lib/e2eFiles.mjs isE2eFile: the include list, then the unit pool)? Reads the file. */
function isE2eFile(file, root) {
  try {
    return isE2eText(file, fs.readFileSync(path.join(root, file), 'utf8'));
  } catch {
    return true; // error-ignored: an unreadable file is treated as E2E (vitest would put it there)
  }
}

/** The slow list's medians (file -> seconds); a missing or broken list gives an empty map. */
function slowMap(slowText, root) {
  try {
    return slowTimes(slowText ?? fs.readFileSync(path.join(root, SLOW_LIST), 'utf8'));
  } catch {
    return new Map(); // error-ignored: no slow list, no core file counts as heavy
  }
}

/**
 * The E2E files a local standard run leaves out, with the count per tier: { files, byTier: { low, flow, heavy } }. A
 * `low` or a non-smoke `flow` file is left out; with the list's heavyCoreToCi (owner 16.12) also a `core` file whose
 * slow-e2e.json median is HEAVY_E2E_SEC or more (`heavy`; a flow smoke file always stays). Never one a path on the
 * command line names (a targeted `vitest run <file>`, a red file's rerun; test-changed runs with RAVENSEAT_FULL_E2E=1, so
 * its pick always runs). None in CI (CI set) or with RAVENSEAT_FULL_E2E=1: there every file runs. `riskText`, `slowText`
 * (read when null), `files` (walked when null) and `isE2e` (reads the file when null) are for the tests. Pure apart from
 * those reads.
 */
export function riskExcludes({ env = process.env, argv = process.argv.slice(2), root = ROOT, riskText = null, slowText = null, files = null, isE2e = null } = {}) {
  const none = { files: [], byTier: { low: 0, flow: 0, heavy: 0 } };
  if (env.CI || env[FULL_E2E_ENV] === '1') return none;
  let text = riskText;
  if (text == null) {
    try {
      text = fs.readFileSync(path.join(root, RISK_LIST), 'utf8');
    } catch {
      return none; // error-ignored: no risk list, every file is core
    }
  }
  const risk = parseRisk(text);
  const named = namedPaths(argv, root);
  const e2e = isE2e ?? ((f) => isE2eFile(f, root));
  const slow = risk.heavyCoreToCi ? slowMap(slowText, root) : new Map();
  const byTier = { low: 0, flow: 0, heavy: 0 };
  const out = [];
  for (const file of files ?? e2eCandidates(root)) {
    let tier = riskTier(file, risk);
    if (tier === 'core' && Number(slow.get(file)) >= HEAVY_E2E_SEC) tier = 'heavy';
    if (tier !== 'low' && tier !== 'flow' && tier !== 'heavy') continue;
    if (named.some((n) => file.includes(n) || n.endsWith(file))) continue;
    if (!e2e(file)) continue;
    byTier[tier]++;
    out.push(file);
  }
  return { files: out, byTier };
}

/**
 * The E2E files a local standard run leaves out (riskExcludes's list; the name stays for scripts/test-phases.mjs and
 * vitest.config.mjs). `slowText` is no longer read (LOCAL-RISK-1: risk, not time).
 */
export function heavyE2eExcludes(opts = {}) {
  return riskExcludes(opts).files;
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

/** The one line a run that leaves E2E files out prints (informative only), with the count per tier. */
export function heavyE2eLine(count, byTier = null) {
  const tiers = byTier ? ` (low ${byTier.low ?? 0}, flow ${byTier.flow ?? 0}, heavy core ${byTier.heavy ?? 0})` : '';
  return `GATE PARTIAL: ${count} low-risk E2E files run in CI${tiers}; ${FULL_E2E_ENV}=1 includes them locally`;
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
      const table = readShardTimes(root);
      const key = (s) => rel(this.ctx.config.root, s.moduleId);
      return balancedShard(files, { index, count, keyOf: key, timeOf: (s) => shardTime(key(s), size(s), { table, slow }) });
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
