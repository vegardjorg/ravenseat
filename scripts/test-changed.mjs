#!/usr/bin/env node
// =============================================================
// scripts/test-changed.mjs: runs only the test files a change can reach, and the whole suite when it cannot tell.
//
// Why: the whole suite (about 389 test files; a full run took about 40 minutes on 19.11.2026) still runs before every
// push; after a commit or a
// merge this picks the test files the change can affect. The rule is safety first: rather too many tests than too few,
// and the whole suite (FULL, with the reason) whenever the script cannot know.
//
// Why not `vitest related` / `--changed`: those follow the import graph only. About half the test files start
// queue.mjs, a hook or gates.mjs as a separate process instead of importing the code, and queue.mjs loads each command's
// module with `await import('./cli/<x>.mjs')` behind a check on the command word. The import graph does not see any of
// that. So this builds its own graph over the repo's text files, with these edges (A -> B: A depends on B):
//   - imports: `import ... from 'x'`, `import 'x'`, `export ... from 'x'`, `import('x')` and `require('x')` with a string
//     literal, and every other string literal starting with ./ or ../ that names a repo file (createRequire(...)('./lib/x.js'),
//     path strings). A relative path is tried from the file's own folder and from each folder above it, because cli/*.mjs
//     resolve `require('./lib/...')` from queue.mjs's folder (cli/context.mjs). An extra edge only adds tests.
//   - name mentions: a file that names another repo file by its base name (`'merge-track.mjs'`, `hook-push-guard.mjs`,
//     `'contextGuard.js'` in a path.join) depends on it. In source files only string literals count (a comment runs
//     nothing), and only in a source that starts processes (spawn, exec, fork) or reads files; in test files, test
//     helpers and shell shims the whole text counts, except (TSTL-2) another test file named only in a comment ("the
//     same reading as x.test.ts" runs no test) and the files a `// test-pick: stop at <names> (<reason>)` marker names
//     (command text the test only judges, fixture names; see stopAt). Three kinds of edge:
//       exec: the file runs or loads the other one; followed transitively.
//       read: a source that reads files but starts no process names another file; counts only when that file itself
//         changed (its text is the input), not for what that file depends on. A named code file counts only when a read
//         call or a path expression can reach it (PICK-GATEWAY-3: a list of hook names used as labels is not a read).
//     Two more rules (PICK-GATEWAY-3): this picker's own file depends only on what it imports (the test files and
//     scripts it names are data), and a test file is a leaf for a source: a source that names a test file does not
//     take on what that test loads.
//       data: a json, html, css or yml file names a file; followed only for tests and helpers that read the data file.
//   - docs (md, txt, images outside plugin/scripts) are never followed through sources: a docs-only change picks only
//     the tests and helpers that read the repo's own copy of the doc, and otherwise reports "no tests affected". A base
//     name alone is not enough (TC-1): most tests name README.md or costs.md for a fixture they write in a temp folder.
//     The path an expression builds is evaluated over the file's tokens (pathValue, pathFacts): __dirname,
//     import.meta.url, process.cwd(), path.join/resolve, dirname, fileURLToPath, new URL(x, import.meta.url), template
//     strings, and the parameters of the file's own functions through their call sites. A doc counts when a read call
//     (read*, load*, open*, exists*, cat) or a folder listing gets a path that resolves to it or its folder, a repo
//     relative path string names it, or a base the file cannot see (an imported ROOT, an upper case name it does not
//     define) is joined with literals that fit the doc's path. A write call's path argument (writeFileSync, mkdir, git
//     add and the like) never counts, and nor does a base under a temp or fixture folder. When a base cannot be told,
//     the test is kept: safety first. The same test runs for the folder readers and the folder name rule below, when a
//     change is docs only, and a test file's own dependencies spread only to the files that import it or name it in a
//     string (not in a comment).
//   - the command map: queue.mjs's dispatch edges to cli/ are replaced by a map from command word to cli module (read
//     from the dispatch block). A file that names queue.mjs, or the `ravenseat` router (ravenseat.mjs, plugin/bin), depends
//     on queue.mjs itself and on the cli module of every command word it contains. A command word is a string literal
//     that is exactly one word, a word right after queue.mjs or ravenseat in a string, or (in tests) the first word of
//     a string, never a path part such as scripts/orchestrator. The router also runs any top-level
//     script by name or alias, so a file that names it depends on each script whose name appears in it as a word.
//   - folder readers: a test or helper that lists folders relative to itself (readdirSync, globSync, opendirSync,
//     `git ls-files`, or a require/import with a computed path) is picked when a changed file lies in a folder it lists
//     or reads below a listed folder (H10, readerReach); git ls-files, a computed import or a folder it cannot tell
//     keeps the old pick for every change (counted in one line). TEST-PICKER-SPEED-1: a computed load whose file name
//     is written out (path.join(LIB, 'x.js')) is a load of that file (loadTails), and a listed folder that a function
//     of the file returns, or a const of the same block holds, has that value's kind (localCallKind, sameBlockConst).
//   - guard tests (tests/guards/*.test.mjs, node --test, outside vitest): an edited one runs itself with node --test,
//     before the vitest pick (guardTests, runGuardTests); a red one makes the run red. --files takes them too.
//   - red-team files (tests/orchestrator/__tests__/redteam) leave a --gate pick (H10, withoutRedteam), except one the
//     change touched and the consistency tests; the full gate (test-phases, npm run redteam) and CI run them.
//     A source file that lists folders relative to itself depends on every added, removed or renamed file and on every
//     non-code file (md, json, html) in its area (plugin/, bench/ or scripts/).
//   - files under __tests__ that are not tests (snapshots, fixtures): every test that names one of the folders between
//     __tests__ and the file is picked as well; the same for a non-code file outside __tests__ (a test that names 'docs'
//     or 'skills' as a path part reads that folder).
// A test file is picked when it changed itself or depends, transitively, on a changed file.
//
// FULL (the whole suite, with the reason) when a changed file is vitest.config.mjs, package.json, package-lock.json, a
// setup file from the config, scripts/test-env.mjs (the config's test environment), queue.mjs, lib/queueLogic.js or
// cli/context.mjs (every command loads those), except (TC-CONFIG-1) a vitest.config.mjs or scripts/test-pools.mjs change
// that only moves test files between the unit and e2e pools (the moved files and CONSISTENCY_TESTS run) and a
// package.json or package-lock.json change to the version only (nothing extra runs); when a changed file is of a type the pick has no rule for (not code,
// data, a shim or a doc, and not under a __tests__ or fixtures folder: .gitattributes, .npmrc, .nvmrc, .gitignore,
// LICENSE); when an
// affected source file has an import()/require() with a computed argument (it can load anything); when the config's
// include list cannot be read; when git cannot give the change; or when the pick is over 60 % of the test files.
// Known seam, not FULL: `import(pathToFileURL(path.resolve(process.env.X)).href)` loads a module a test supplies
// (QUEUE_CI_GH, QUEUE_MERGE_RUNNING), never a repo file. PICK-SEAM-1: neither is a load with the reasoned marker
// `// test-pick: computed load of <what> (<reason>)` on its line or the line above (a path from argv, a worker seam).
// TEST-PICK-2612: nor is a load whose files can be told: a path with a written-out end that a repo file has, or a loop
// over one folder's own files (followedLoads: a load of those files), and a package resolved by its written-out name
// (codeScanner.mjs packageLoad: outside the repo).
//
// Usage: npm run test:changed [-- <ref>] [--list]
//        node scripts/test-changed.mjs --gate [--list]
//        node scripts/test-changed.mjs --stats [--days N]
//   <ref>   what to compare with: `git diff <ref>...HEAD` plus uncommitted changes (tracked and new). Default (DP-2,
//           provenBase): the newest first-parent ancestor of HEAD with a trusted green full gate run in the evidence
//           store (lib/gateEvidence.js newestGreenFull), else origin/main; one line names the ref and how far back it is
//   --gate  as a quick gate (queue.config.json gates.quick): the ref is QUEUE_GATE_BASE, which gates.mjs gives its
//           commands (lib/trackDiff.js gateBase: the fork point in a track's worktree, the merge step's --track-base
//           after a merge). Without it, as gates.mjs runs it (no own commits): FULL, never a guess. Run by hand (no
//           QUEUE_GATE_RUN either) in a linked worktree with own commits: the same fork point gates.mjs would give
//           (lib/trackDiff.js gateBase, baseBranch from the config), said in one line; the main checkout, no own
//           commits, or git cannot tell: FULL with the reason (GT-1 item 3).
//   --unit-only  (GL-6, the K class's gate in gates.byClass) no graph walk: the changed test files (any pool), their
//           direct unit-pool neighbors (scripts/test-pools.mjs) and CONSISTENCY_TESTS; no e2e fan-out (unitOnlyPick)
//   --list  print the pick (one path per line) and do not run vitest; before the paths one `estimate <n> s` line
//           (TEST-EFF-2, pickSeconds), which receive's probe holds against the track class's time budget
//   --files a b ...  (QUICK-FAIL-2) no pick: one plain vitest run of exactly these test files (with --gate or without;
//           no ref beside it). The file rerun of a red quick gate (lib/trackFlaky.js fileRerunCommand) runs
//           `node scripts/test-changed.mjs --gate --files <red files>`, so a red quick gate reruns only its red files,
//           never the whole pick. The line below declares that form to gates.mjs (lib/trackFlaky.js declaredWrapper):
//           this script runs one vitest run, with only worker and timeout flags added, and prints nothing after it; a
//           named heavy red-team file runs in a second vitest run of its own (FIX-RERUN-1, owner rule 11.12).
// gate-file-rerun: --files
//   --stats the local test run log over the last N days (default 14): runs, full/some/none, median picked share, times
// Exit code: vitest's (the worse of the main run and the heavy red-team run, heavySplit); 0 when no test is affected;
// 1 when a pick named test files and none of them ran (nothingRan, FIX-RERUN-1); 2 for a usage error; 78
// (lib/trackDiff.js NOT_RUN_EXIT) for a track's own gate run that ran nothing (below).
//
// A FULL pick in a track (GT-1, incident 04.12: a FULL quick gate took 52 min against a 900 s budget, timed out twice,
// and the agent then ran it by hand for 54 more minutes):
//   - a track's own informational run (gates.mjs sets QUEUE_GATE_RUN=own: a linked worktree, no --evidence) runs no
//     tests. One line says the change reaches most of the suite and the full run is left to `ravenseat receive` and the
//     full suite before push; exit 78, which gates.mjs shows as NOT RUN (never green, never red). Every run that records
//     evidence (receive, merge, the main checkout, --evidence: QUEUE_GATE_RUN=evidence) and `npm run test:changed`
//     (no --gate) still run FULL. No setting: it only skips a run that cannot finish inside the track's budget (the
//     delivered tip gets the full run at receive anyway), saves an hour of machine time and costs 0 tokens.
//   - by hand in a linked worktree (--gate, no QUEUE_GATE_RUN): it runs, but one line first says the whole suite will
//     run, about how long the last full --gate run took (the run log), and that receive runs the quick gate itself.
//     It stops nothing and costs 0 tokens, so no setting.
//
// The run log (scripts/test-runs.mjs, always on; RAVENSEAT_TEST_RUNS=off turns it off): every run, FULL and --list included, appends
// one JSON row to <dataFolder>/test-runs.jsonl (gitignored, capped): time, ref, mode, reason, picked, total, changed,
// pick_s, run_s, exit, tests, failed, task. The log is the MAIN tree's (the folder of the git common dir), also for a
// run in a track worktree or a receive's gate run, and `task` is the queue task id (GATE-LOG-1: taskIdFor). The counts come from scripts/test-run-reporter.mjs through RAVENSEAT_TEST_RUN_OUT;
// the same reporter logs a plain `npm test`. A failure to log never changes the exit code.
//
// The scan cache (TC-CACHE-1): each code and json file's scan (scanCode: its import specifiers and string literals) is
// kept in <git common dir>/ravenseat/test-pick-scan-<salt8>.json, keyed by path and git blob sha, at most 4 texts a path,
// 30 days. One file per version of this script (SCAN-SALT-1), the newest 2 kept, so an older worktree never wipes main's.
// Only the scan is cached: the edges are built again from the current files on every run, so a stale entry can never
// drop a test; a changed text, another version of this script or a broken entry is parsed again. The row gets
// scan_hits and scan_misses. RAVENSEAT_TEST_PICK_CACHE=off turns it off for one run.
//
// Load-adaptive (scripts/test-load.mjs, setting testChanged.adaptLoad, default off since TSP-4): on a loaded machine one
// decision (loadPlan, TEST-EFF-1) sets vitest's workers, the e2e forks and the timeouts, with one line saying so, and the
// row gets load_cpu, load_free, load_workers and load_level. RAVENSEAT_TEST_LOAD=off turns it off for one run. Every run
// row gets the effective workers and forks (poolFor). While other test runs are active, vitest and the guard tests get
// fewer workers (scripts/lib/testWidth.mjs, TEST-WIDTH-1).
//
// The pick is a pure function (selectTests) over a list of changed files and the repo's files with their text, so it is
// tested without git: scripts/__tests__/testChanged.test.mjs.
// =============================================================
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { joinTestRun } from './lib/testWidth.mjs';
import { E2E_LOCAL_FORKS, fixedArgs, fixedLine, guardFilesAtOnce, loadLine, measurePlan, poolFor, underWidth, vitestLoadArgs } from './test-load.mjs';
import { appendRun, DEFAULT_DAYS, enabled, fileTimesPath, logPath, readRuns, runStats, statsLines } from './test-runs.mjs';
import { isUnitFile } from './test-pools.mjs';
import { closeOf, codeOnly, isP, isPackageName, lex, literal, scanCode, seamLines, unreasonedSeam } from './codeScanner.mjs';

// PICK-TRIM-1: the scanner moved to codeScanner.mjs; its importers here keep these names.
export { codeOnly, lex, runTimeArg, scanCode, seamLines, unreasonedSeam } from './codeScanner.mjs';

const require = createRequire(import.meta.url);
const TD = require('../plugin/scripts/orchestrator/lib/trackDiff.js');

/** The exit code of a track's own gate run that ran no tests (gates.mjs shows NOT RUN). */
export const NOT_RUN_EXIT = TD.NOT_RUN_EXIT;

/** Over this share of the test files the pick is not worth it: run everything. */
export const FULL_SHARE = 0.6;

/** TSP-4: the list of slow end-to-end test files the quick gate skips (repo path). */
export const SLOW_LIST = 'scripts/slow-e2e.json';

/**
 * HEAVY-CI-1 (owner 13.12): the median in seconds from which a slow-e2e.json file is heavy: it runs in CI, never in a
 * local full suite unless RAVENSEAT_FULL_E2E=1 (scripts/test-sequencer.mjs heavyE2eExcludes). THE one threshold; refresh
 * the list with `node scripts/test-runs.mjs --propose-slow --threshold 45 --write`.
 */
export const HEAVY_E2E_SEC = 45;

/** Over this many characters of test file arguments, a --gate run passes excludes instead (the Windows command line). */
export const MAX_ARGS_CHARS = 24_000;

/** The file paths in the slow list's text, or [] when it cannot be read. Pure. */
export function readSlow(text) {
  try {
    const d = JSON.parse(text);
    return Array.isArray(d?.files) ? d.files.map((f) => f?.file).filter((f) => typeof f === 'string') : [];
  } catch {
    // error-ignored: no list means nothing is skipped
    return [];
  }
}

/**
 * The slow list's text (slow-e2e.json) as a Map of path to median seconds; empty when it cannot be read. Pure.
 * Lives here (TEST-EFF-2) so the --list estimate and scripts/test-sequencer.mjs's shard split use one table without an
 * import cycle; test-sequencer.mjs re-exports it.
 */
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

/** The estimate of one test file in ms: slow-e2e.json's median, else from the file size (about 1 s per 10 KB, at least 1 s). Pure. */
export function shardEstimate(relPath, sizeBytes, slow) {
  const s = slow.get(relPath);
  if (Number.isFinite(s)) return s * 1000;
  return Math.max(1000, Math.round((sizeBytes || 0) / 10));
}

/** PLAN-EST-1: the wall-time share of one unit-pool test file in ms (threads, no isolation: about 0.1-0.3 s each). */
export const UNIT_FILE_MS = 250;

/**
 * TEST-EFF-2, PLAN-EST-1: the estimated wall seconds of a pick, rounded up. Unit-pool files (`isUnit(path)`, the
 * vitest.config.mjs unit project) count UNIT_FILE_MS each (or their slow-e2e.json median); the e2e files count
 * shardEstimate each (the times the shard split uses), spread over `forks` parallel forks, but never below the slowest
 * single file. The unit phase and the e2e phase are added. A --list run prints it as `test:changed: estimate <n> s ...`,
 * the line receive's probe holds against the class's time budget (plugin lib/gateClass.js planBudget). `sizeOf(path)`
 * gives bytes. Pure.
 */
export function pickSeconds(tests, { sizeOf = () => 0, slow = new Map(), isUnit = () => false, forks = E2E_LOCAL_FORKS, measured = new Map() } = {}) {
  let unitMs = 0;
  let e2eMs = 0;
  let longest = 0;
  for (const t of tests ?? []) {
    // PICK-PRICE-1: a file's measured median (test-file-times.jsonl, measuredTimes) comes first, in either pool.
    const m = measured.get(t);
    if (Number.isFinite(m)) {
      if (isUnit(t)) unitMs += m * 1000;
      else {
        e2eMs += m * 1000;
        longest = Math.max(longest, m * 1000);
      }
      continue;
    }
    if (isUnit(t)) {
      const s = slow.get(t);
      unitMs += Number.isFinite(s) ? s * 1000 : UNIT_FILE_MS;
      continue;
    }
    const ms = shardEstimate(t, sizeOf(t), slow);
    e2eMs += ms;
    longest = Math.max(longest, ms);
  }
  const n = Number.isFinite(forks) && forks >= 1 ? Math.floor(forks) : 1;
  return Math.ceil((unitMs + Math.max(longest, e2eMs / n)) / 1000);
}

/**
 * OPT-3: what a pick is made of: { unit, e2e, heavy }. `unit` and `e2e` split the files by pool (`isUnit`); `heavy` counts
 * the files whose slow-e2e.json median is HEAVY_E2E_SEC or more, in either pool. Receive's lane choice reads these
 * (plugin lib/gateQueue.js receiveLane): --unit-only alone never meant light, since unitOnlyPick keeps a changed e2e
 * file too. Pure.
 */
export function pickMakeup(tests, { slow = new Map(), isUnit = () => false } = {}) {
  let unit = 0;
  let heavy = 0;
  const list = tests ?? [];
  for (const t of list) {
    if (isUnit(t)) unit++;
    if (Number(slow.get(t)) >= HEAVY_E2E_SEC) heavy++;
  }
  return { unit, e2e: list.length - unit, heavy };
}

/**
 * The estimate line of a --list run (TEST-EFF-2, PLAN-EST-1), for the files in `tests`, with the pick's makeup (OPT-3:
 * `for <n> test files: <u> unit, <e> e2e, <h> heavy (`), which plugin lib/gateClass.js planEstimate reads.
 */
export function estimateLine(tests, files, { measured = new Map(), use = DEFERRAL_ESTIMATE } = {}) {
  const { slow, forks, isUnit, sizeOf } = estimateInputs(files);
  const secs = pickSeconds(tests, { sizeOf, slow, isUnit, forks, measured: use === 'measured' ? measured : new Map() });
  const m = pickMakeup(tests, { slow, isUnit });
  return `test:changed: estimate ${secs} s for ${tests.length} test files: ${m.unit} unit, ${m.e2e} e2e, ${m.heavy} heavy (wall time: unit files about ${UNIT_FILE_MS / 1000} s each, e2e files from ${SLOW_LIST} medians, else about 1 s per 10 KB, over ${forks} forks)`;
}

/** The inputs of a pick's estimate from the repo files: the slow list's times, the forks, the unit pool rule and the sizes. */
function estimateInputs(files) {
  return {
    slow: slowTimes(files?.get(SLOW_LIST) ?? ''),
    // width null: an estimate (also of a --list) is no test run, so it neither counts as one nor depends on the others.
    forks: poolFor({ argv: [], env: process.env, width: null }).forks ?? E2E_LOCAL_FORKS,
    isUnit: (t) => isUnitFile(t, files?.get(t) ?? ''),
    sizeOf: (t) => Buffer.byteLength(files?.get(t) ?? ''),
  };
}

/**
 * PICK-PRICE-1 (owner 15.12): which estimate the deferral reads (receive's probe holds the `test:changed: estimate <n> s`
 * line against the class budget): 'old' (the slow list's medians, else the size rule) or 'measured' (each file's
 * measured median from test-file-times.jsonl first). LOG ONLY for now: the measured estimate is printed and logged
 * beside the old one; the owner switches this after a day of logs (13 of 17 D+ runs would be deferred at once).
 */
export const DEFERRAL_ESTIMATE = 'old';

/** How many of a file's newest representative rows its measured median is taken over. */
export const MEASURED_RUNS = 5;

/**
 * PICK-PRICE-1: each test file's measured median in seconds from the per-file times log's text (test-file-times.jsonl,
 * scripts/test-runs.mjs fileTimesRow): over its newest `runs` samples in rows that were not overloaded (a run on a
 * starved machine says little about the file). A file with no sample is not in the Map (the old rule prices it).
 * Unreadable lines are skipped. Pure.
 */
export function measuredTimes(text, { runs = MEASURED_RUNS } = {}) {
  const rows = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.files === 'object' && r.files && !r.overloaded) rows.push(r);
    } catch {
      // error-ignored: a broken line is one sample less
    }
  }
  rows.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  const per = new Map();
  for (const r of rows) {
    for (const [f, s] of Object.entries(r.files)) {
      const v = Number(s);
      if (typeof s === 'number' && Number.isFinite(v) && v >= 0) (per.get(f) ?? per.set(f, []).get(f)).push(v);
    }
  }
  const out = new Map();
  for (const [f, all] of per) {
    const last = all.slice(-runs).sort((a, b) => a - b);
    const mid = Math.floor(last.length / 2);
    out.set(f, last.length % 2 ? last[mid] : (last[mid - 1] + last[mid]) / 2);
  }
  return out;
}

let measuredCache = null;
/**
 * The measured per-file medians of the log at `file` (measuredTimes), read once a run; an empty Map when it cannot be
 * read. Named apart from lib/machineAdvice.js readMeasured, which reads the machine file (KS-S23, review L1).
 */
export function readFileMedians(file) {
  if (measuredCache?.file === file) return measuredCache.times;
  let times = new Map();
  try {
    times = measuredTimes(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    // error-ignored: no log means every file keeps the old rule; another read error says so once (log-only prices).
    if (e?.code !== 'ENOENT') console.error(`test:changed: the file-time log cannot be read (${e?.code ?? 'error'}); prices use the old rule`);
  }
  measuredCache = { file, times };
  return times;
}

/**
 * PICK-PRICE-1: both estimates of a pick, { old, measured, known }: `old` the one the deferral reads today
 * (DEFERRAL_ESTIMATE), `measured` with each file's measured median first (files without a sample keep the old rule),
 * `known` how many of the files had a measured median. Pure apart from poolFor's env read.
 */
export function pickEstimates(tests, files, measured = new Map()) {
  const { slow, forks, isUnit, sizeOf } = estimateInputs(files);
  const old = pickSeconds(tests, { sizeOf, slow, isUnit, forks });
  const withTimes = pickSeconds(tests, { sizeOf, slow, isUnit, forks, measured });
  const known = (tests ?? []).filter((t) => Number.isFinite(measured.get(t))).length;
  return { old, measured: withTimes, known };
}

/**
 * The log-only line of the measured estimate, printed after the estimate line. It never reads as one: receive's probe
 * (plugin lib/gateClass.js planEstimate, `estimate <n> s` after `name:` prefixes) and its wide check (`<n> of <m> test
 * files`, `FULL`) skip it.
 */
export function measuredLine(est, count) {
  return `test:changed: measured-time estimate ${est.measured} s, log only (the deferral reads the old ${est.old} s): ${est.known} files priced by their measured median (test-file-times.jsonl, newest ${MEASURED_RUNS} runs), ${count - est.known} by the old rule`;
}

/**
 * PICK-PRICE-1: the kind of reason a test file was picked for, from its `why` and, for a "depends on" pick, the chain
 * of files from the test's own dependency to the changed file (graphPick `chains`). A chain through queue.mjs or the
 * router is a CLI word; one that starts at a helper under a tests folder (not a test file) is a shared helper; one
 * edge is a direct import, more a transitive one. Pure.
 */
export function reasonKind(why, chain = []) {
  const w = String(why ?? '');
  if (w === 'changed') return 'changed itself';
  if (w.startsWith('consistency:')) return 'consistency test';
  if (w.startsWith('unit neighbor:')) return 'direct import';
  if (w.startsWith('reads data: uses ')) return 'shared helper';
  if (w.startsWith('reads data:')) return 'data read';
  if (w.startsWith('reads folders')) return 'folder read';
  if (w.startsWith('uses ') && w.includes('which reads folders')) return 'shared helper (folder read)';
  if (w.startsWith('names the folder')) return 'folder name';
  if (w.startsWith('depends on')) {
    const c = chain ?? [];
    if (c.slice(0, -1).some((p) => p === QUEUE || p === ROUTER)) return 'CLI word';
    if (c.length > 1 && /(^|\/)(__tests__|tests)\//.test(c[0]) && !/\.test\.[cm]?[jt]sx?$/.test(c[0])) return 'shared helper';
    return c.length > 1 ? 'transitive import' : 'direct import';
  }
  return 'other';
}

/** How many of the most costly picked e2e files a --gate run logs. */
export const COSTLY_TOP = 5;

/**
 * PICK-PRICE-1: the gate log lines that name the `top` most costly picked e2e files: each with its measured median
 * (else the old estimate, marked so) and the kind and text of the reason it was picked (reasonKind). A header line
 * comes first, also when no e2e file was picked. Pure apart from poolFor's env read.
 */
export function costlyLines(tests, files, { why = new Map(), chains = new Map(), measured = new Map(), top = COSTLY_TOP } = {}) {
  const { slow, isUnit, sizeOf } = estimateInputs(files);
  const e2e = (tests ?? []).filter((t) => !isUnit(t));
  const priced = e2e.map((t) => {
    const m = measured.get(t);
    const known = Number.isFinite(m);
    return { t, sec: known ? m : shardEstimate(t, sizeOf(t), slow) / 1000, known };
  });
  priced.sort((a, b) => b.sec - a.sec || a.t.localeCompare(b.t));
  const head = priced.slice(0, top);
  const out = [`test:changed: the ${head.length} most costly picked e2e files (of ${e2e.length} e2e picked; measured median, else the old estimate):`];
  for (const p of head) {
    const w = why.get(p.t) ?? '(no reason recorded)';
    out.push(`test:changed:   ${p.t}  ${Math.round(p.sec * 10) / 10} s ${p.known ? 'measured' : 'estimated'}; ${reasonKind(w, chains.get(p.t))}: ${w}`);
  }
  return out;
}

/**
 * PICK-PRICE-1 (review 15.12 E): the test files a --gate run over MAX_ARGS_CHARS really runs: every test file the
 * vitest.config.mjs include list matches, but the skipped slow files (the run passes excludes instead of the pick).
 * The plan and the estimate use this set, so they never show the smaller pick. Falls back to `pick` when the include
 * list cannot be read. Pure.
 */
export function argsFallbackTests(files, skip, pick = []) {
  const config = readConfig(files?.get('vitest.config.mjs'));
  if (!config) return [...pick];
  const res = config.include.map(globToRegex);
  const left = new Set(skip ?? []);
  return [...files.keys()].filter((p) => res.some((r) => r.test(p)) && !left.has(p)).sort();
}

/**
 * The slow files a quick gate skips (TSP-4): every listed file that exists, except one that changed itself or imports a
 * changed file directly. `changed` null (no base) skips them all. Pure.
 */
export function slowSkips({ slow, changed, files }) {
  const changedSet = new Set((changed ?? []).map((c) => c.path));
  const exists = (p) => files.has(p);
  return slow.filter((t) => {
    if (!files.has(t) || changedSet.has(t)) return false;
    const { specs } = scanCode(files.get(t) ?? '');
    return !specs.some((sp) => resolve(t, sp, exists).some((d) => changedSet.has(d)));
  });
}

/**
 * CONSIST-QUICK (load review 10.12, 5.2): the repo-wide consistency tests every --gate pick (a track's quick gate,
 * receive and the batch gate) always runs, whatever changed. THE one list: add or remove a file here only. They read the
 * whole repo (registries, docs tables, allowlists), so no import edge leads a change to them, and a red one used to show
 * up only at the end of a full run. Each was red in a full run on 09.12 or 10.12 (b0912f-0425/0805, batch-0912e,
 * JAM-3b); together they run in about 5 s. Keep each entry fast (under about 5 s) and read-only.
 */
// TC-0 (owner 12.12): checksDocTable, redteam/docs, waitBounds and clientCouplingGate were cut (doc-table, allowlist and
// map police that went red without a real fault, 35 % of consistency runs) and their files deleted.
export const CONSISTENCY_TESTS = {
  'tests/orchestrator/__tests__/redteam/hermeticEnv.test.ts': 'the hermetic env baseline',
  'tests/orchestrator/lib/__tests__/ownInstructionBudget.test.ts': 'the instruction budget',
  'tests/orchestrator/lib/__tests__/settingsRegistry.test.ts': 'the settings registry',
  'tests/orchestrator/lib/__tests__/sinkRegister.test.ts': 'the register of agent text write sites',
};

/**
 * A --gate pick with the consistency tests added (CONSIST-QUICK): a 'some' or 'none' pick gets every listed file that
 * exists and is not picked already, with its reason in `why`; a 'full' pick runs everything anyway and is returned as
 * it is. `added` names the files it added. Pure.
 */
export function withConsistency(pick, files, list = CONSISTENCY_TESTS) {
  if (pick.mode === 'full') return { ...pick, added: [] };
  const have = new Set(pick.tests);
  const added = Object.keys(list).filter((t) => files.has(t) && !have.has(t));
  if (!added.length) return { ...pick, added };
  const why = new Map(pick.why);
  for (const t of added) why.set(t, `consistency: ${list[t]} (always in a --gate pick)`);
  return { ...pick, mode: 'some', tests: [...pick.tests, ...added].sort(), why, added };
}

/** The red-team folder: its files build whole projects and run only as their own step (owner 11.12). */
export const REDTEAM_DIR = 'tests/orchestrator/__tests__/redteam/';

/**
 * H10 (owner 13.12: slower tests are hotfixes): a --gate pick without the red-team files. A change to a red-team helper
 * (redteam/project.ts) reached about 40 of them, which made the EX-S7 quick gate 151 files and 262 s. They run in the
 * full gate (scripts/test-phases.mjs runs the light ones, `npm run redteam` its list) and in CI (redteam:all). A
 * red-team test the change itself touched stays (the track's own test; a heavy one runs in its own vitest run,
 * heavySplit), and the consistency tests come back after this (withConsistency). A 'full' pick is returned as it is.
 * Gives { pick, left }: left names the files taken out. Pure.
 */
export function withoutRedteam(pick) {
  if (pick.mode === 'full') return { pick, left: [] };
  const left = pick.tests.filter((t) => t.startsWith(REDTEAM_DIR) && pick.why.get(t) !== 'changed');
  if (!left.length) return { pick, left };
  const tests = pick.tests.filter((t) => !left.includes(t));
  return { pick: { ...pick, tests, mode: tests.length ? 'some' : 'none' }, left };
}

/**
 * PROC-GUARD-1 (process review 17.12, proposal 5): about 50 of 126 fix briefs started from a red receive gate on a
 * red-team or consistency test the track never ran. A track whose changed files hit a raise path (gates.raisePaths when
 * a list, else protectedPaths, plus the floor: the same rule as lib/gateClass.js gatesForTask) therefore gets the
 * red-team files that import a changed module directly in its targeted pick, at most this many.
 */
export const REDTEAM_PICK_MAX = 3;

/**
 * The changed paths that hit the raise list (lib/gateClass.js protectedHit, so the floor counts too). `raise`
 * undefined: the default protected paths; null: off (no hits). Pure apart from loading the plugin's path rules.
 * @param {{ path: string }[]} changed
 * @param {string[]|null|undefined} raise
 */
export function raiseHits(changed, raise) {
  if (raise === null) return [];
  const GC = require('../plugin/scripts/orchestrator/lib/gateClass.js');
  return (changed ?? []).filter((c) => c.status !== 'D' && GC.protectedHit([c.path], raise)).map((c) => c.path);
}

/**
 * The red-team files for a raise-path change: those in REDTEAM_DIR that import a changed module directly (one edge),
 * the ones that import a raise-path file first, then the light ones, then by name; at most `max`. A red-team file the
 * change touched itself is the track's own test and is not counted here. Gives { hits, tests, why, cut }: cut names
 * the importing files over the cap (they run in the full gate and CI). Pure apart from raiseHits.
 * @param {{ changed: { path: string, status: string }[], files: Map<string, string|null>, raise?: string[]|null,
 *   max?: number, isHeavy?: (file: string) => boolean }} o
 */
export function raiseRedteam({ changed, files, raise, max = REDTEAM_PICK_MAX, isHeavy = (f) => heavyRedteam(f, (p) => files.get(p) ?? '') }) {
  const hits = raiseHits(changed, raise);
  const why = new Map();
  if (!hits.length) return { hits, tests: [], why, cut: [] };
  const changedSet = new Set(changed.map((c) => c.path));
  const hitSet = new Set(hits);
  const exists = (p) => files.has(p);
  const found = [];
  for (const [p, text] of files) {
    if (!p.startsWith(REDTEAM_DIR) || !/\.test\.[cm]?[jt]sx?$/.test(p) || text == null || changedSet.has(p)) continue;
    const deps = scanCode(text).specs.flatMap((sp) => resolve(p, sp, exists));
    const hit = deps.find((d) => hitSet.has(d)) ?? deps.find((d) => changedSet.has(d));
    if (hit) found.push({ p, hit, guard: hitSet.has(hit), heavy: isHeavy(p) });
  }
  found.sort((a, b) => Number(b.guard) - Number(a.guard) || Number(a.heavy) - Number(b.heavy) || a.p.localeCompare(b.p));
  const kept = found.slice(0, Math.max(0, max));
  for (const f of kept) why.set(f.p, `red-team (raise path): imports ${f.hit}`);
  return { hits, tests: kept.map((f) => f.p).sort(), why, cut: found.slice(kept.length).map((f) => f.p).sort() };
}

/**
 * The raise list from the project config: gates.raisePaths when a list, else protectedPaths (undefined, the defaults,
 * when the config cannot be read: the stronger reading).
 */
export function raiseListOf(cfg) {
  if (Array.isArray(cfg?.gates?.raisePaths)) return cfg.gates.raisePaths;
  return Array.isArray(cfg?.protectedPaths) ? cfg.protectedPaths : undefined;
}

/**
 * PROC-GUARD-1: the console line for the red-team files a raise-path change adds, with their cost (the added time: the
 * measured estimate, else the old rule), or null when the pick added and cut none. Pure apart from poolFor's env read.
 * @param {{ tests: string[], why: Map<string, string>, redteamCut?: string[] }} pick
 * @param {Map<string, string|null>} files
 * @param {Map<string, number>} [measured] each file's measured median in seconds
 */
export function raiseAddedLine(pick, files, measured = new Map()) {
  const raised = pick.tests.filter((t) => String(pick.why.get(t) ?? '').startsWith('red-team (raise path)'));
  if (!raised.length && !pick.redteamCut?.length) return null;
  const est = pickEstimates(raised, files, measured);
  const cut = pick.redteamCut?.length ? `; ${pick.redteamCut.length} more import it (the full gate and CI run them)` : '';
  return `test:changed: a raise-path change adds ${raised.length} red-team test files (about ${est.measured ?? est.old} s)${cut}`;
}

/** The project config (queueConfig finds the main checkout's file), or null when it cannot be read. */
function projectConfig() {
  try {
    return require('../plugin/scripts/orchestrator/lib/queueConfig.js').config();
  } catch {
    // error-ignored: no config gives the default raise list (raiseListOf), the stronger reading
    return null;
  }
}

/**
 * PREPUSH-1: the red-team files `npm run redteam` names (package.json scripts.redteam), from the package.json text.
 * The same rule as scripts/test-phases.mjs redteamScriptFiles (which imports this file, so it is not imported back).
 * [] when the text does not parse. Pure.
 */
export function redteamScriptNames(pkgText) {
  try {
    const script = String(JSON.parse(pkgText ?? '')?.scripts?.redteam ?? '');
    return script
      .split(/\s+/)
      .map((a) => a.replace(/\\/g, '/'))
      .filter((a) => /(^|\/)__tests__\/redteam\/[^/]+\.test\.(ts|mjs)$/.test(a));
  } catch {
    // error-ignored: no list, so no heavy red-team file counts as run by npm run redteam
    return [];
  }
}

/**
 * PREPUSH-1 (owner 15.12): the pre-push pick, the tests the local unit and full runs leave out that the unpushed batch
 * reaches. Those runs leave out the heavy E2E files (slow-e2e.json median HEAVY_E2E_SEC or more, they run in CI) and the
 * heavy red-team files (heavyRedteam, CI's redteam:all), and pushes went red in CI on exactly such files. `pick` is the
 * dependency graph's pick over the batch (selectTests, as --gate, transitive, but without slowSkips or withoutRedteam):
 * of its files only the heavy ones are kept, never the rest of the broad set. A FULL pick reaches every heavy file. A
 * heavy red-team file `npm run redteam` names is left out: that list runs on its own before push. Gives { e2e, red, why }:
 * the heavy E2E files and the heavy red-team files (the red-team ones run in their own vitest run), with a reason each. Pure.
 * @param {{ pick: { mode: string, reason?: string, tests: string[], why?: Map<string, string> }, files: Map<string, string|null>,
 *   slow: Map<string, number>, redteamScript?: string[], isHeavyRed?: (file: string) => boolean }} o
 */
export function prepushPick({ pick, files, slow, redteamScript = [], isHeavyRed = (f) => heavyRedteam(f, (p) => files.get(p) ?? '') }) {
  const reached = new Set(pick?.tests ?? []);
  const why = new Map();
  const touch = (t) => {
    if (!files.has(t)) return null;
    if (pick?.mode === 'full') return `full pick: ${pick.reason ?? 'the graph cannot bound the change'}`;
    if (!reached.has(t)) return null;
    return pick.why?.get(t) ?? 'reached by the graph';
  };
  const e2e = [];
  for (const [t, sec] of slow) {
    if (!(Number(sec) >= HEAVY_E2E_SEC)) continue;
    const r = touch(t);
    if (r) {
      e2e.push(t);
      why.set(t, `heavy e2e (${SLOW_LIST}, median ${sec} s): ${r}`);
    }
  }
  const named = new Set(redteamScript);
  const red = [];
  for (const t of files.keys()) {
    if (!t.startsWith(REDTEAM_DIR) || why.has(t) || named.has(t) || !isHeavyRed(t)) continue;
    const r = touch(t);
    if (r) {
      red.push(t);
      why.set(t, `heavy red-team file: ${r}`);
    }
  }
  return { e2e: e2e.sort(), red: red.sort(), why };
}

/** The board's browser scripts: tests load them as text (readFileSync + new Function), never with an import. */
export const BOARD_SCRIPT = /^plugin\/scripts\/orchestrator\/queue-board\/board\/([^/]+\.js)$/;
/** The test helper that reads the board's scripts from index.html (boardScripts, boardSource, mountBoard). */
const BOARD_CLIENT = 'tests/orchestrator/lib/__tests__/boardClient.ts';

/**
 * TEST-CONSOLIDATE-1: the unit-pool tests that read a changed board script (BOARD_SCRIPT) as text: a string literal
 * names the script ('statistics.js', or a path that ends with it) and another names the board folder ('board', or a
 * path through queue-board/board). The import scan never sees that load, so a --unit-only gate left out the tests of
 * a changed board/statistics.js (test audit 18.12: the Statistics layer 1 tests, now in queueBoardStatsUnit.test.ts, went red on main).
 * A test that imports BOARD_CLIENT loads every board script without naming one (boardScriptNames, queueBoardViewsUnit),
 * so any changed script picks it. A deleted script counts too: its readers are the tests that break. Map test -> the
 * changed script it reads. Pure.
 * @param {{ path: string, status: string }[]} changed
 * @param {Map<string, string|null>} files
 * @returns {Map<string, string>}
 */
export function boardReaders(changed, files) {
  const out = new Map();
  const scripts = changed.filter((c) => BOARD_SCRIPT.test(c.path)).map((c) => ({ path: c.path, name: BOARD_SCRIPT.exec(c.path)[1] }));
  if (!scripts.length) return out;
  const loadsAll = (p, text) => text.includes('boardClient') && scanCode(text).specs.some((sp) => resolve(p, sp, (f) => files.has(f)).includes(BOARD_CLIENT));
  const names = (s, n) => s === n || s.endsWith(`/${n}`) || s.endsWith(`\\${n}`);
  const boardDir = (s) => s === 'board' || /(^|[/\\])queue-board[/\\]board([/\\]|$)/.test(s);
  for (const [p, text] of files) {
    if (text == null || !(text.includes('boardClient') || scripts.some((s) => text.includes(s.name))) || !isUnitFile(p, text)) continue;
    if (loadsAll(p, text)) {
      out.set(p, scripts[0].path);
      continue;
    }
    const { strings } = scanCode(text);
    if (!strings.some(boardDir)) continue;
    const hit = scripts.find((s) => strings.some((x) => names(x, s.name)));
    if (hit) out.set(p, hit.path);
  }
  return out;
}

/**
 * GL-6 `--unit-only` (the K class's quick gate, gates.byClass.K): no graph walk and no e2e fan-out. The pick is
 *   - every changed test file that still exists, in any pool (an e2e test the track changed runs too);
 *   - its direct unit-pool neighbors: the unit-pool test files (scripts/test-pools.mjs isUnitFile, the set
 *     vitest.config.mjs runs as project "unit") that import a changed file directly (one edge, no further; a deleted
 *     file by its old path);
 *   - the repo-wide consistency tests (CONSISTENCY_TESTS, about 5 s);
 *   - PROC-GUARD-1: when a changed file hits the raise list (`raise`, null = off), up to REDTEAM_PICK_MAX red-team
 *     files that import a changed module (raiseRedteam); `redteamCut` names the importing ones over the cap.
 * Never FULL: what the change reaches beyond that is the full suite's before push. Pure.
 * @param {{ changed: { path: string, status: string }[], files: Map<string, string|null>, list?: Record<string,string>,
 *   raise?: string[]|null, isHeavy?: (file: string) => boolean }} o
 */
export function unitOnlyPick({ changed, files, list = CONSISTENCY_TESTS, raise = null, isHeavy }) {
  const why = new Map();
  const live = changed.filter((c) => c.status !== 'D' && files.has(c.path));
  const changedSet = new Set(changed.map((c) => c.path));
  for (const c of live) if (/\.test\.[cm]?[jt]sx?$/.test(c.path) && !GUARD_TEST.test(c.path)) why.set(c.path, 'changed');
  // A deleted file is matched by its old path (FIX-RERUN-1): the import lookup needs the target to exist, and a test that
  // still imports a deleted source is exactly the one to run. A deleted path is never a runnable test file (live above).
  const gone = new Set(changed.filter((c) => c.status === 'D').map((c) => c.path));
  const exists = (p) => files.has(p) || gone.has(p);
  for (const [p, text] of files) {
    if (why.has(p) || text == null || !isUnitFile(p, text)) continue;
    const hit = scanCode(text).specs.flatMap((sp) => resolve(p, sp, exists)).find((d) => changedSet.has(d));
    if (hit) why.set(p, `unit neighbor: imports ${hit}`);
  }
  for (const [t, hit] of boardReaders(changed, files)) if (!why.has(t)) why.set(t, `unit neighbor: reads ${hit}`);
  for (const t of Object.keys(list)) if (files.has(t) && !why.has(t)) why.set(t, `consistency: ${list[t]} (always in a --gate pick)`);
  const red = raise === null ? null : raiseRedteam({ changed, files, raise, ...(isHeavy ? { isHeavy } : {}) });
  for (const t of red?.tests ?? []) if (!why.has(t)) why.set(t, red.why.get(t));
  const tests = [...why.keys()].sort();
  const total = [...files.keys()].filter((p) => /\.test\.[cm]?[jt]sx?$/.test(p)).length;
  const n = (k) => [...why.values()].filter((r) => r.startsWith(k)).length;
  const redPart = red?.hits.length ? `, ${n('red-team (raise path)')} red-team (raise path ${red.hits[0]})` : '';
  const reason = `--unit-only: ${n('changed')} changed, ${n('unit neighbor')} unit neighbors, ${n('consistency')} consistency${redPart}`;
  return { mode: tests.length ? 'some' : 'none', reason, tests, total, why, guards: guardTests(changed, files), ...(red?.hits.length ? { redteamCut: red.cut } : {}) };
}

/**
 * A hub module: one that over this share of the source files load (import or start), directly or through other
 * sources (transitiveImporters). TSP-7, FR-42: lib/projectRoot.js and lib/queueConfig.js are loaded by most of the
 * code, so every change to them (or below them) reached 90 % of the suite through modules that only read a setting. A
 * hub passes a change on only to the tests and test helpers that import or name it directly; its own tests cover it,
 * and the full suite before push covers the rest.
 * Why transitive at 20 % (TSP-7b, the owner's answer to TSP-7): direct importers at 5 % marked the plumbing but not the
 * modules one step below a hub's callers, so a one-file lib change still reached most of the suite through the CLI's
 * own imports (median 342 of 586 tests). Counting every source that reaches the module marks what most of the code
 * stands on, whatever the import depth; the measured numbers are in TSP-7b's track result. The owner lowered it to
 * 10 % on 09.12 (answer to TSP-7b): watch for late catches, raise to 12-15 % if they show up.
 */
export const HUB_SHARE = 0.1;
/** And at least this many importers: in a small repo 10 % is one or two files, which says nothing. */
export const HUB_MIN = 10;

/** Changed files that every test depends on (or that change how the tests run). Paths from the repo root. */
const FULL_FILES = {
  'vitest.config.mjs': 'the vitest config',
  // Hotfix 13.12 (P1-9): the pool rule the config builds its unit list from; with its old text a pool move is read
  // first (selectTests), without it the whole suite, as for the config.
  'scripts/test-pools.mjs': 'scripts/test-pools.mjs (the unit/e2e pool rule the vitest config reads)',
  'package.json': 'package.json',
  'package-lock.json': 'package-lock.json',
  'scripts/test-env.mjs': 'scripts/test-env.mjs (the test environment the vitest config sets)',
};

/**
 * PICK-QUICK-NOFULL-1: FULL outside --gate only. The graph models these three: the command map gives every test that
 * starts the CLI an edge to queue.mjs, the facade rule (FACADES) passes on only what each importer uses, and the hub
 * rule stops source fan-out. A --gate pick (maxShare 1, the quick gate) follows the graph for them (measured: 665 ->
 * 303, 219 and 77 files); npm run test:changed keeps them FULL, and the full gate before push runs everything.
 */
const FULL_OUTSIDE_GATE = {
  'plugin/scripts/orchestrator/queue.mjs': 'queue.mjs (the dispatch every command goes through)',
  'plugin/scripts/orchestrator/lib/queueLogic.js': 'lib/queueLogic.js (the facade every command loads)',
  'plugin/scripts/orchestrator/cli/context.mjs': 'cli/context.mjs (the shared state every command loads)',
};

const QUEUE = 'plugin/scripts/orchestrator/queue.mjs';
const ROUTER = 'plugin/scripts/orchestrator/ravenseat.mjs';
const ORCH = 'plugin/scripts/orchestrator';
const CLI_HELP = 'plugin/scripts/orchestrator/lib/cliHelp.js';
/** This file: it depends only on what it imports (PICK-GATEWAY-3), the files it names are data. */
const PICKER = 'scripts/test-changed.mjs';

/** Code files: lexed for imports and string literals. */
const CODE_EXT = /\.(js|mjs|cjs|ts|tsx)$/;
/** Text files read whole for name mentions (data and shims). Markdown is not: docs name scripts but run nothing. */
const DATA_EXT = /\.(json|html|css|sh|cmd|yml|yaml)$/;
/** Files without an extension under a bin/ folder are shell shims. */
const SHIM = /(^|\/)bin\/[^/.]+$/;
/** Text that is never code: a change here alone affects only tests that read it. */
const DOC_EXT = /\.(md|txt|png|jpe?g|gif|svg|webp|ico)$/i;
/** A doc: text or an image outside plugin/scripts (where md files can be data the scripts read, e.g. review packs). */
// dp1 r1 #5: in any case (Windows and macOS file systems ignore it, so Plugin/Scripts/x.md is the same file).
export const isDoc = (p) => DOC_EXT.test(p) && !/^plugin\/scripts\//i.test(p);
/**
 * A file type the pick has no rule for: not code, data, a shim or a doc (md, txt, images), and not under a __tests__
 * or fixtures folder (the folder rule covers those: the tests that name the folder). Such a file can change how every
 * test runs (.gitattributes, .npmrc, .nvmrc, .gitignore), so a change to it gives FULL.
 */
const unknownKind = (p) =>
  !CODE_EXT.test(p) && !DATA_EXT.test(p) && !SHIM.test(p) && !DOC_EXT.test(p) && !/(^|\/)(__tests__|fixtures)\//.test(p);
/** Resolution order for an import without an extension (TS helpers are imported as './redteam/project'). */
// (built, so this file names no index.js: a bare name would make it depend on every index.js in the repo)
const RESOLVE_EXT = ['', '.ts', '.tsx', '.mjs', '.js', '.cjs', '.json', ...['ts', 'mjs', 'js'].map((x) => `/index.${x}`)];
/** Folder names too general to say "this test reads that folder". */
const GENERIC_DIRS = new Set(['plugin', 'bench', 'scripts', 'tests', 'orchestrator', '__tests__', '.', '..', '']);
/** A test or helper that lists files, or loads a computed path. */
const LISTS_FILES = /\breaddirSync\s*\(|\breaddir\s*\(|\bglobSync\s*\(|\bopendirSync\s*\(|\bls-files\b/;
// `git ls-files --others` lists the untracked files of a worktree (a dirty check) and `--error-unmatch` asks about one
// named file: neither lists the repo's own files (TSTL-1: gates.mjs's dirty check made every added data file reach 445
// tests). Nor is the word in a list of git verbs (new Set(['show', 'ls-files', 'grep'])), followed by another verb.
const LS_FILES_OTHERS =
  /ls-files['"`]?\s*,\s*['"`]--(?:others|error-unmatch)\b|ls-files\s+--(?:others|error-unmatch)\b|ls-files['"`]\s*,\s*['"`][a-z][\w-]*['"`]|ls-files\s+ls-\w+/g;
/** The text without line comments and the ls-files uses above: what is left can list the repo. */
const listingText = (text) => text.replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1').replace(LS_FILES_OTHERS, '');
const listsFiles = (text) => LISTS_FILES.test(listingText(text));
/** A source file that starts processes, or reads files (then a name in it can be what it runs or reads). */
// `exec(` alone is mostly RegExp.prototype.exec: it counts only as child_process's exec (not after a dot, module imported).
const RUNS_CALL = /\b(spawnSync|spawn|execFileSync|execFile|execSync|fork)\s*\(/;
const namesStart = (text) => RUNS_CALL.test(text) || (/child_process/.test(text) && /(^|[^.\w])exec\s*\(/m.test(text));
// TEST-PICK-SPAWN-1: the names that start a process or run a string as code, and the strings that give one of them.
const START_ID = /^(spawnSync|spawn|execFileSync|execFile|execSync|fork|eval|Function|Worker)$/;
const START_STRING = /^((node:)?(child_process|cluster|vm|worker_threads)|spawnSync|spawn|execFileSync|execFile|execSync|exec|fork)$/;
/**
 * A start counts only in code: the lint rule that names one in a comment and in a string made a README.md change pick
 * 823 of 926 test files. A text that names a start stays a start (more is picked, never less) unless every mention is
 * in a comment or a plain string: a start name anywhere in its code, a process module it loads, a template that holds a
 * start, or a text the lexer can misread (a string with no end on its line, a "/" after a ")" that may open a regex)
 * keeps it. `strings` (the file's scan) saves the lexing for a file that loads child_process. Pure.
 */
export function runsProcesses(text, strings = []) {
  if (!namesStart(text)) return false;
  if (strings.some((s) => START_STRING.test(s))) return true;
  const tokens = lex(text);
  return tokens.some((t, k) => {
    if (t.t === 'str') return START_STRING.test(t.v) || text[t.end - 1] !== text[t.at];
    if (t.t === 'tpl') return RUNS_CALL.test(t.v) || /\bexec\s*\(/.test(t.v);
    if (t.t === 'regex') return RUNS_CALL.test(t.raw);
    if (t.t === 'id') return START_ID.test(t.v) || (t.v === 'exec' && !isP(tokens[k - 1], '.') && isP(tokens[k + 1], '('));
    return isP(t, '/') && isP(tokens[k - 1], ')');
  });
}
const READS = /\b(readFileSync|readFile|createReadStream|copyFileSync|cpSync|copyFile)\s*\(/;
const LOCATES_ITSELF = /__dirname|import\.meta|process\.cwd\(\)|\bHERE\b/;

// ---- Lexing: the lexer and scanCode live in codeScanner.mjs (PICK-TRIM-1), imported above --------------------

/**
 * scanCode, kept per text for this process: readsDoc and the read facts lexed the same test text again for every doc
 * and file they checked (test audit 11.12: about 34 MB lexed again per pick). Cleared when it grows large.
 */
const SCAN_MEMO = new Map();
function scanMemo(text) {
  let s = SCAN_MEMO.get(text);
  if (!s) {
    if (SCAN_MEMO.size > 4000) SCAN_MEMO.clear();
    s = scanCode(text);
    SCAN_MEMO.set(text, s);
  }
  return s;
}

/**
 * TC-CACHE-1: the scan cache. scanCode (the lexer) is about half of the pick's time, and its result depends on the
 * file's text only, so it is cached on disk, keyed by the file's path and its git blob sha (blobSha). Only the scan is
 * cached: every edge (resolve, names, the command map, hubs, folder readers) is built again from the current files on
 * every run, so a stale entry can never drop a test. A file whose text changed has another sha and is parsed again;
 * an entry from another version of this script (`salt`, the hash of its own text), or one of the wrong shape, is never
 * trusted. When unsure, parse.
 */
export const GRAPH_CACHE_VERSION = 1;
/** Texts kept per path (several worktrees share one cache file, each at its own text). */
const CACHE_PER_PATH = 4;
/** An entry not used for this long is dropped on the next save. */
const CACHE_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

/** The git blob sha of a text (as `git hash-object`). */
export function blobSha(text) {
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

const strArray = (a) => Array.isArray(a) && a.every((s) => typeof s === 'string');
const validScan = (s) => !!s && typeof s === 'object' && strArray(s.specs) && strArray(s.strings) && strArray(s.computed) && strArray(s.words) && strArray(s.seamed);
const validEntries = (e) => !!e && typeof e === 'object' && !Array.isArray(e);

/**
 * A scan cache over `data` (the parsed cache file, or null). `scan(path, text)` gives scanCode(text), from the cache
 * when the path has an entry at the text's sha. `stats` counts hits and misses; `toJSON()` is the file to write.
 * The scans it gives are shared: callers never change them.
 */
export function scanCache(data = null, salt = '', now = Date.now()) {
  const ok = validEntries(data) && data.version === GRAPH_CACHE_VERSION && data.salt === salt && validEntries(data.entries);
  const old = ok ? data.entries : {};
  const used = new Map(); // path -> { sha, scan, t } (this run)
  const stats = { hits: 0, misses: 0 };
  return {
    stats,
    salt,
    old,
    used,
    scan(p, text) {
      const sha = blobSha(text);
      const mine = used.get(p);
      if (mine?.sha === sha) return mine.scan;
      const list = Object.hasOwn(old, p) && Array.isArray(old[p]) ? old[p] : [];
      const hit = list.find((e) => e && e.sha === sha && validScan(e.scan));
      if (hit) {
        stats.hits++;
        used.set(p, { sha, scan: hit.scan, t: now, fresh: false });
        return hit.scan;
      }
      stats.misses++;
      const scan = scanCode(text);
      used.set(p, { sha, scan, t: now, fresh: true });
      return scan;
    },
    toJSON() {
      return { version: GRAPH_CACHE_VERSION, salt, entries: mergeEntries(old, used, now) };
    },
  };
}

/** The old entries plus this run's: newest first, at most CACHE_PER_PATH texts a path, none older than CACHE_MAX_AGE_MS. */
function mergeEntries(old, used, now) {
  const out = {};
  const paths = new Set([...Object.keys(old), ...used.keys()]);
  for (const p of paths) {
    const list = [];
    const u = used.get(p);
    if (u) list.push({ sha: u.sha, scan: u.scan, t: u.t });
    for (const e of Array.isArray(old[p]) ? old[p] : []) {
      if (!e || typeof e.sha !== 'string' || !validScan(e.scan)) continue;
      const t = Number.isFinite(e.t) ? e.t : 0;
      const seen = list.find((x) => x.sha === e.sha);
      if (seen) seen.t = Math.max(seen.t, t);
      else if (now - t <= CACHE_MAX_AGE_MS) list.push({ sha: e.sha, scan: e.scan, t });
    }
    list.sort((a, b) => b.t - a.t);
    if (list.length) out[p] = list.slice(0, CACHE_PER_PATH);
  }
  return out;
}

/** Reads the cache file; a missing or broken file gives an empty cache (everything is parsed). */
export function loadScanCache(file, salt) {
  let data = null;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // error-ignored: no cache file yet, or a broken one: parse everything
  }
  return scanCache(data, salt);
}

/**
 * Writes the cache when this run parsed something, merged with what is on disk now (another worktree's run may have
 * written since the load), through a temp file and a rename. True when written; never throws (a failed write only costs
 * the next run a parse).
 */
export function saveScanCache(file, cache) {
  if (![...cache.used.values()].some((u) => u.fresh)) return false;
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    let disk = null;
    try {
      disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // error-ignored: nothing (readable) on disk: this run's entries only
    }
    const now = Date.now();
    const onDisk = scanCache(disk, cache.salt, now).old; // {} when it is from another version of the script
    const both = {};
    for (const src of [cache.old, onDisk]) {
      for (const [p, list] of Object.entries(src)) if (Array.isArray(list)) (both[p] ??= []).push(...list);
    }
    const data = { version: GRAPH_CACHE_VERSION, salt: cache.salt, entries: mergeEntries(both, cache.used, now) };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
    return true;
  } catch {
    // error-ignored: the cache is an optimization; the pick does not depend on it
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // error-ignored: a temp file left behind is harmless
    }
    return false;
  }
}

/**
 * Does a source list a folder found from its own location? Yes when a listing call's argument uses __dirname,
 * import.meta or a name defined (in this file, through any number of steps) from them, or HERE (cli/context.mjs).
 * Gives null (no), or { up }: up is the list of folder levels above the file's own folder that the calls list, when
 * every such call is only "own location plus '..' parts" (readdirSync(path.resolve(__dirname, '..')) gives [1],
 * readdirSync(HERE) gives [0]); up is null when a call adds anything else (then the caller assumes more).
 */
export function listsOwnFolder(text) {
  const located = new Set(['HERE', '__dirname']);
  const defs = [...text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]*)/g)].map((m) => [m[1], m[2]]);
  for (let changedOne = true; changedOne; ) {
    changedOne = false;
    for (const [name, expr] of defs) {
      if (located.has(name)) continue;
      const ids = expr.match(/[A-Za-z_$][\w$]*/g) ?? [];
      if (/import\.meta/.test(expr) || ids.some((x) => located.has(x))) {
        located.add(name);
        changedOne = true;
      }
    }
  }
  let found = false;
  let up = [];
  for (const m of text.matchAll(/\b(?:readdirSync|readdir|globSync|opendirSync)\s*\(([^;\n]*)/g)) {
    const ids = m[1].match(/[A-Za-z_$][\w$]*/g) ?? [];
    if (!(/import\.meta/.test(m[1]) || ids.some((x) => located.has(x)))) continue;
    found = true;
    // the argument up to the call's closing parenthesis
    let depth = 1;
    let k = 0;
    for (; k < m[1].length && depth > 0; k++) depth += m[1][k] === '(' ? 1 : m[1][k] === ')' ? -1 : 0;
    const arg = m[1].slice(0, k);
    const strs = [...arg.matchAll(/'([^']*)'|"([^"]*)"/g)].map((x) => x[1] ?? x[2]);
    const plain = /^\s*(HERE|__dirname|path\.(resolve|join)\(\s*(HERE|__dirname)\s*(,\s*'\.\.'\s*)*\))\s*\)?\s*$/.test(arg);
    if (up && plain && strs.every((x) => x === '..')) up.push(strs.length);
    else up = null;
  }
  return found ? { up } : null;
}

// ---- Test folder listings: the repo, or a temp folder the test made? (TSTL-1) ---------------------------------
//
// A test that lists a folder was picked for every change, even when every folder it lists is a temp folder it made
// (67 of 101 picks for one 3-file change). Each listing call is now judged by the folder it lists, its "base": the
// argument itself, or the first argument of a path.join / path.resolve around it.
//   repo     __dirname, import.meta, process.cwd() or HERE in the argument; a relative string literal (vitest runs from
//            the repo root); a name defined from any of those; a name the file does not define in upper case (ROOT,
//            PLUGIN, imported): the test can list the repo
//   temp     a lower-case name defined from mkdtemp / tmpdir, or a field of a lower-case object (p.folder, p.repo of a
//            fixture project): a folder the test made
//   unknown  anything else (a function parameter such as walk(dir)): it could be either
// A test is a folder reader when one call lists the repo, when one is unknown and the file has no marker, or when it
// runs `git ls-files` without the marker. The marker, one line in the file:
//   // test-pick: lists temp only (<reason>)
// turns unknown calls and `git ls-files` into temp. It never hides a repo call (fail closed): a marked file with one is
// still a reader, and the pick says so (markedButRepo).
export const TEMP_ONLY_MARKER = /\/\/\s*test-pick:\s*lists temp only\b/;

// TSTL-2: a test file or helper that names a file only as text it judges or evaluates (a command line a guard reads, a
// fixture string) says so, one line per marker, the comment first on its line:
//   // test-pick: stop at gates.mjs, lib/push-check.mjs (<reason>)
// The pick then does not follow this file's name edges to those files (a base name, or the end of a repo path). It is
// fail closed: an import or a relative path the file loads is always followed, a product source has no marker, and a
// marker without a reason in parentheses does nothing (the pick says so: unreasonedStops).
const STOP_MARKER = /^[ \t]*\/\/[ \t]*test-pick:[ \t]*stop at\b([^\n]*)/gm;

/** The names a file's "stop at" markers give: { names, unreasoned } (markers without a reason count, and give none). */
export function stopAt(text) {
  const names = [];
  let unreasoned = 0;
  for (const m of text.matchAll(STOP_MARKER)) {
    const r = m[1].match(/^([^(]*)\(\s*[^)\s][^)]*\)\s*$/);
    const list = r ? r[1].split(/[\s,]+/).map((s) => s.replace(/^\.\//, '')).filter(Boolean) : [];
    if (!list.length) unreasoned++;
    else names.push(...list);
  }
  return { names, unreasoned };
}
const LIST_CALL_RE = /\b(readdirSync|readdir|globSync|opendirSync)\s*\(([^;\n]*)/g;
const TEMP_MAKER = /\bmkdtemp(Sync)?\s*\(|\btmpdir\s*\(|\btmpDir\s*\(|\bmakeTemp\w*\s*\(|\btempDir\s*\(/;

/** The text of a call's argument list, from just after "(" to its closing ")" (or the line's end). */
function callArgs(rest) {
  let depth = 1;
  let k = 0;
  for (; k < rest.length && depth > 0; k++) depth += rest[k] === '(' ? 1 : rest[k] === ')' ? -1 : 0;
  return depth === 0 ? rest.slice(0, k - 1) : rest;
}

/** The first top-level argument of an argument list. */
function firstArg(args) {
  let depth = 0;
  for (let k = 0; k < args.length; k++) {
    const ch = args[k];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) return args.slice(0, k).trim();
  }
  return args.trim();
}

/** The top-level arguments of an argument list. */
function argList(args) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let k = 0; k < args.length; k++) {
    const ch = args[k];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) (out.push(args.slice(from, k).trim()), (from = k + 1));
  }
  if (args.trim()) out.push(args.slice(from).trim());
  return out;
}

// ---- PICK-TRIM-1: fixture parts and parameters ---------------------------------------------------------------
//
// Two kinds of listing base the folder rule read as "cannot be told" (the test was then picked for every change), cut
// after the logged picks (PICK-PRICE-1) showed them among the most costly:
//   fixture parts  `const { p, g, scratch } = setup(false)`: the lower-case names destructured from a call are the
//                  parts of a fixture the test made, as `p.folder` of `const p = project()` already was (temp).
//                  Not for a loader or a path call (require, import, path.*, fs.*, fileURLToPath) or a call handed
//                  __dirname, __filename, import.meta, process.cwd() or HERE.
//   parameters     `function removeNoFollow(p) { ... readdirSync(p) ... }`: a parameter of the function the listing
//                  is in has the kind of what this file's callers hand it (recursive calls inside the function do not
//                  count). A function that is exported, used as a value or never called here stays unknown.

/** The def value a fixture part gets: baseKind reads it as temp. */
const FIXTURE = '\u0000fixture';
const NOT_FIXTURE_CALL = /^(?:require|import|createRequire|fileURLToPath|pathToFileURL|path\.|fs\.|url\.)/;

/** The lower-case names destructured from a call's result (fixture parts), from the code (codeOnly) and its text. */
function fixtureNames(code, text) {
  const out = [];
  for (const m of code.matchAll(/\b(?:const|let|var)\s*[{[]([^{}[\]]*)[}\]]\s*=\s*(?:await\s+)?([A-Za-z_$][\w$.]*)\s*\(([^\n]*)/g)) {
    const args = text.slice(m.index + m[0].length - m[3].length, m.index + m[0].length);
    if (NOT_FIXTURE_CALL.test(m[2]) || LOCATES_ITSELF.test(args) || /__filename/.test(args)) continue;
    for (const part of m[1].split(',')) {
      const name = /^\s*(?:\.\.\.)?(?:[A-Za-z_$][\w$]*\s*:\s*)?([A-Za-z_$][\w$]*)/.exec(part)?.[1];
      if (name && /^[a-z_]/.test(name)) out.push(name);
    }
  }
  return out;
}

/**
 * The named functions in the code (codeOnly): `function f(a, b) {...}` and `const f = (a, b) => ...`, each with its
 * parameter names (null for a destructured one), where its body starts and ends, and whether it is exported.
 */
function functionsOf(code) {
  const out = [];
  const re = /\b(?:function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\()/g;
  for (const m of code.matchAll(re)) {
    const name = m[1] ?? m[2];
    const open = m.index + m[0].length;
    const head = code.slice(open, open + 4000);
    const params = callArgs(head);
    if (params === head) continue; // no closing parenthesis near
    const close = open + params.length + 1;
    const arrow = /^\s*(?::[^=;{]*)?=>\s*/.exec(code.slice(close, close + 200));
    if (m[2] && !arrow) continue; // const x = (a): a value in parentheses, not an arrow function
    let start = m[2] ? close + arrow[0].length : code.indexOf('{', close);
    let end;
    if (code[start] === '{') {
      let depth = 0;
      for (end = start; end < code.length; end++) {
        if (code[end] === '{') depth++;
        else if (code[end] === '}' && --depth === 0) break;
      }
    } else if (m[2]) end = code.indexOf('\n', start) < 0 ? code.length : code.indexOf('\n', start); // an expression body
    else continue;
    const names = argList(params).map((p) => /^(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(p)?.[1] ?? null);
    out.push({ name, params: names, start, end, decl: m.index, exported: /\bexport\s+(?:default\s+)?(?:async\s+)?$/.test(code.slice(Math.max(0, m.index - 30), m.index)) });
  }
  return out;
}

/** The two branches of a conditional expression at depth 0 (`a ? b : c`), or null. */
function ternaryBranches(e) {
  let depth = 0;
  let q = -1;
  let nested = 0;
  for (let k = 0; k < e.length; k++) {
    const ch = e[k];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth !== 0) continue;
    else if (ch === '?' && e[k + 1] !== '.' && e[k + 1] !== '?' && e[k - 1] !== '?') {
      if (q < 0) q = k;
      else nested++;
    } else if (ch === ':' && q >= 0) {
      if (nested) nested--;
      else return [e.slice(q + 1, k), e.slice(k + 1)];
    }
  }
  return null;
}

/** The innermost function around scope.at that has `name` as a parameter, or undefined. */
const enclosingFn = (name, { fns, at }) => fns.filter((f) => f.start <= at && at <= f.end && f.params.includes(name)).sort((a, b) => b.start - a.start)[0];

/**
 * The kind of a listing base that is the parameter `name` of fn (enclosingFn): the kinds of what this file's calls of
 * that function hand it, outside its own body.
 */
function paramKind(name, fn, scope, defs, seen) {
  const { code, text } = scope;
  if (fn.exported) return 'unknown';
  const i = fn.params.indexOf(name);
  const esc = escapeRe(fn.name);
  const uses = [...code.matchAll(new RegExp(`(?<![\\w$.])${esc}(?![\\w$])`, 'g'))];
  const calls = [...code.matchAll(new RegExp(`(?<![\\w$.])${esc}\\s*\\(`, 'g'))].filter((c) => !/\bfunction\s*\*?\s*$/.test(code.slice(Math.max(0, c.index - 12), c.index)));
  // the declaration's own name is one use; any other use than a call (passed as a value, exported by name): cannot tell
  if (uses.length !== calls.length + 1) return 'unknown';
  const outside = calls.filter((c) => c.index < fn.start || c.index > fn.end);
  if (!outside.length) return 'unknown';
  const kinds = outside.map((c) => {
    const open = c.index + c[0].length;
    const span = callArgs(code.slice(open, open + 4000)).length;
    const arg = argList(text.slice(open, open + span))[i];
    return arg ? baseKind(arg, defs, new Set(seen), { ...scope, at: c.index }) : 'unknown';
  }).filter((k) => k !== 'cycle'); // a call handing the parameter on to itself through a loop
  if (!kinds.length) return 'unknown';
  return kinds.includes('repo') ? 'repo' : kinds.includes('unknown') ? 'unknown' : 'temp';
}

/** The text with every comment blanked (same length, newlines kept). A comment stands only between two tokens of lex. */
function withoutComments(text) {
  let out = '';
  let i = 0;
  const skip = () => {
    for (;;) {
      const line = text.startsWith('//', i);
      if (!line && !text.startsWith('/*', i)) {
        if (i >= text.length || !/\s/.test(text[i])) return;
        out += text[i++];
        continue;
      }
      const e = text.indexOf(line ? '\n' : '*/', line ? i : i + 2);
      const end = e < 0 ? text.length : line ? e : e + 2;
      out += text.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
    }
  };
  for (const t of lex(text)) {
    skip();
    const end = t.end ?? i + (t.raw ?? t.v).length;
    out += text.slice(i, end);
    i = end;
  }
  skip();
  return out;
}

/** Does the expression `code.slice(from, end)`, cut at the end of its line, go on in the next line? */
function goesOn(code, from, end) {
  const e = code.slice(from, end);
  if (code[end] !== '\n' || !e.trim()) return false;
  let depth = 0;
  for (const ch of e) {
    if (/[([{]/.test(ch)) depth++;
    else if (/[)\]}]/.test(ch) && --depth < 0) return false; // the function's own end
  }
  return depth > 0 || /[?:.,+\-*/%&|^=<>]\s*$/.test(e) || /^\s*(?:[?:.,+\-*/%&|^=<>([`]|(?:in|instanceof)\b)/.test(code.slice(end, end + 400));
}

/**
 * TEST-PICKER-SPEED-1: the kind of a call of a function this file defines (`const d = temp()`), from every value the
 * function returns; null when the expression is no such call. Cannot tell ('unknown'): no return, a returned object, a
 * return value that cannot be told or that goes on in the next line, or a parameter with the function's name.
 */
function localCallKind(e, defs, seen, scope) {
  const name = /^([A-Za-z_$][\w$]*)\s*\(/.exec(e)?.[1];
  const own = name ? scope.fns.filter((f) => f.name === name) : [];
  if (!own.length) return null;
  if (enclosingFn(name, scope)) return 'unknown';
  const key = `${name}()`;
  if (seen.has(key)) return 'cycle';
  seen.add(key);
  const { code, text, fns } = scope;
  // another value the same name has in this file (shadowed) counts too; the functions themselves are read below
  const returned = (defs.get(name) ?? []).filter((d) => !/^(?:async\b\s*)?(?:\(|function\b)/.test(d.trim())).map((d) => ({ e: d, at: scope.at }));
  for (const f of own) {
    if (code[f.start] !== '{') {
      returned.push({ e: text.slice(f.start, f.end), at: f.start, cut: goesOn(code, f.start, f.end) });
      continue;
    }
    const inner = fns.filter((g) => g !== f && g.start > f.start && g.end < f.end);
    const before = returned.length;
    for (const m of code.slice(f.start, f.end).matchAll(/(?<![\w$.])return\b([^;\n]*)/g)) {
      const at = f.start + m.index;
      if (inner.some((g) => at > g.start && at < g.end)) continue;
      const from = at + m[0].length - m[1].length;
      returned.push({ e: text.slice(from, from + m[1].length), at, cut: goesOn(code, from, from + m[1].length) });
    }
    if (returned.length === before) return 'unknown';
  }
  const kinds = returned
    .map((r) => (r.cut || /^\s*[{[(]/.test(r.e) ? 'unknown' : baseKind(r.e, defs, new Set(seen), { ...scope, at: r.at })))
    .filter((k) => k !== 'cycle');
  return kinds.includes('repo') ? 'repo' : kinds.includes('unknown') || !kinds.length ? 'unknown' : 'temp';
}

/** Where the innermost block around `at` starts (its "{" in the code; -1 for the file itself). */
function blockStart(code, at) {
  let depth = 0;
  for (let k = at - 1; k >= 0; k--) {
    if (code[k] === '}') depth++;
    else if (code[k] === '{' && depth-- === 0) return k;
  }
  return -1;
}

/**
 * TEST-PICKER-SPEED-1: the `const name = value` declared before scope.at in the very same block: { value, at }, or null.
 * Null too when the use's own statement binds or repeats the name first (`names.map((d) => readdirSync(d))`, `for (const
 * d of ...)`): then the use can mean that one.
 */
function sameBlockConst(name, { code, text, at }) {
  const from = Math.max(code.lastIndexOf(';', at - 1), code.lastIndexOf('{', at - 1), code.lastIndexOf('}', at - 1)) + 1;
  const word = `(?<![\\w$.])${escapeRe(name)}(?![\\w$])`;
  if (new RegExp(word).test(code.slice(from, at))) return null;
  const block = blockStart(code, at);
  for (const m of code.slice(block + 1, at).matchAll(new RegExp(`\\bconst\\s+${escapeRe(name)}\\s*(?::[^=;\\n]*)?=(?![=>])\\s*([^;\\n]+)`, 'g'))) {
    const pos = block + 1 + m.index;
    if (blockStart(code, pos) !== block) continue;
    const end = pos + m[0].length;
    return { value: text.slice(end - m[1].length, end), at: pos };
  }
  return null;
}

/** Is every value of the name an object a call built (project(), setup()) or a fixture part, also through a plain alias
 *  (`const p = bare`)? Its fields are then the fixture's own folders. */
function isFixture(name, defs, seen = new Set()) {
  if (seen.has(name) || !defs.has(name)) return false;
  seen.add(name);
  return defs.get(name).every((d) => {
    const v = d.trim();
    if (d === FIXTURE) return true;
    if (/^[A-Za-z_$][\w$]*$/.test(v)) return isFixture(v, defs, new Set(seen));
    return /^[\w$.]+\s*\(/.test(v) && !LOCATES_ITSELF.test(v);
  });
}

/**
 * Classify the folder one listing argument names: 'repo', 'temp' or 'unknown'. defs: name -> its defining expression
 * (const/let/var and plain assignments in the file); seen guards against a loop.
 */
function baseKind(expr, defs, seen = new Set(), scope = null) {
  let e = expr.trim();
  if (LOCATES_ITSELF.test(e)) return 'repo';
  // path.join(...) / path.resolve(...) / join(...) / resolve(...): the first argument is the base folder
  // (and path.dirname(x) / fs.realpathSync(x): the kind of x)
  for (let m; (m = /^(?:(?:path\.)?(?:join|resolve|normalize|dirname)|(?:fs\.)?realpathSync(?:\.native)?)\s*\(([\s\S]*)$/.exec(e)); ) e = firstArg(callArgs(m[1]));
  if (/^['"`]/.test(e)) {
    const lit = e.slice(1).split(/['"`$]/)[0];
    return path.isAbsolute(lit) || /^[A-Za-z]:[\\/]/.test(lit) ? 'unknown' : 'repo';
  }
  // PICK-TRIM-1: `a ? b : c` (ROOT = process.env.X ? path.resolve(process.env.X) : REPO): both branches count
  const branches = ternaryBranches(e);
  if (branches) {
    const kinds = branches.map((b) => baseKind(b, defs, new Set(seen), scope)).filter((k) => k !== 'cycle');
    return kinds.includes('repo') ? 'repo' : kinds.includes('unknown') || !kinds.length ? 'unknown' : 'temp';
  }
  if (TEMP_MAKER.test(e)) return 'temp';
  // TEST-PICKER-SPEED-1: a function of this file (temp(), folder()): the kind of what it returns
  const local = scope ? localCallKind(e, defs, seen, scope) : null;
  if (local) return local;
  const m = /^([A-Za-z_$][\w$]*)(\s*\.\s*[A-Za-z_$][\w$]*)?/.exec(e);
  if (!m) return 'unknown';
  const [, name, field] = m;
  if (name === 'process') return 'unknown'; // process.env.X, process.argv[2]: any folder, the repo too
  // TEST-PICKER-SPEED-1: the const in the same block as this use is the one meant, so the name's other values are not read
  const near = scope ? sameBlockConst(name, scope) : null;
  if (near) {
    const key = `${name}@${near.at}`;
    if (seen.has(key)) return 'cycle';
    seen.add(key);
    const kind = baseKind(near.value, defs, seen, { ...scope, at: near.at });
    return field && kind === 'unknown' && isFixture(name, new Map([...defs, [name, [near.value]]])) ? 'temp' : kind;
  }
  // PICK-TRIM-1: a parameter of the function the listing is in: the folders its callers in this file hand it
  const fn = scope ? enclosingFn(name, scope) : null;
  // PICK-TRIM-1: a name of this file met again on its own chain (dir = GE.runDir(file), file = GE.storeFile(dir)) adds
  // no kind of its own: 'cycle', which the defs drop (all cycles: the caller reads it as unknown). An imported name
  // (GE) is no loop.
  if (fn || defs.has(name)) {
    // a parameter is its own binding: `d` of tmpLeft(d) is not the caller's `d`
    const key = fn ? `${name}@${fn.decl}` : name;
    if (seen.has(key)) return 'cycle';
    seen.add(key);
  }
  if (fn) return paramKind(name, fn, scope, defs, seen);
  if (defs.has(name)) {
    // H10: `let root = ''` is a placeholder a beforeAll fills (readdirSync('') lists nothing): only the other defs count
    const real = defs.get(name).filter((d) => !/^(['"`])\1$/.test(d.trim()));
    // PICK-TRIM-1: each distinct def on its own copy of the names seen (a second `file = GE.storeFile(dir)` is not a loop)
    const kinds = [...new Set(real.length ? real : defs.get(name))]
      .map((d) => (d === FIXTURE || TEMP_MAKER.test(d) ? 'temp' : baseKind(d, defs, new Set(seen), scope)))
      .filter((k) => k !== 'cycle');
    if (!kinds.length) return 'cycle';
    const kind = kinds.includes('repo') ? 'repo' : kinds.includes('unknown') ? 'unknown' : 'temp';
    // a field of a defined object: the object's own kind, but an object built from a call (project(), setup()) or a
    // fixture part is a fixture: temp
    if (field && kind === 'unknown' && isFixture(name, defs)) return 'temp';
    return kind;
  }
  // PICK-TRIM-1: a function of an imported module called with a folder the test made (GE.runDir(file)) gives a folder
  // of that fixture, not of the repo
  if (field && /^\s*\(/.test(e.slice(m[0].length))) {
    const a0 = firstArg(callArgs(e.slice(m[0].length).replace(/^\s*\(/, '')));
    if (a0 && baseKind(a0, defs, new Set(seen), scope) === 'temp') return 'temp';
  }
  if (/^[A-Z][A-Z0-9_]*$/.test(name)) return 'repo'; // ROOT, PLUGIN, DIR from an import: the repo
  if (field && /^[a-z]/.test(name)) return 'temp'; // p.folder of a fixture object handed in (a beforeEach variable)
  return 'unknown';
}

/**
 * How a test file lists folders: { repo: [args], unknown: [args], temp: n, lsFiles, marked }. Pure text analysis,
 * no file access.
 */
export function testListings(text) {
  // PICK-TRIM-1: declarations and listing calls are read from the code only (codeOnly): a script the test writes into a
  // string (node -e "...readdirSync(d)...", `const require = createRequire(import.meta.url)`) runs in another process,
  // in a folder the test sets up. Each value is then read from the text itself (a literal path stays a repo path).
  // A comment is no code either: a const that is commented out defines nothing.
  const src = withoutComments(text);
  const code = codeOnly(src);
  const own = (m, g) => src.slice(m.index + m[0].length - m[g].length, m.index + m[0].length);
  const defs = new Map();
  const def = (name, value) => (defs.get(name) ?? defs.set(name, []).get(name)).push(value);
  for (const m of code.matchAll(/(?:\b(?:const|let|var)\s+|(?:^|[;{}\s])(?=[A-Za-z_$][\w$]*\s*=[^=>]))([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/gm)) def(m[1], own(m, 2));
  for (const name of fixtureNames(code, src)) def(name, FIXTURE);
  const scope = { code, text: src, fns: functionsOf(code) };
  // TEST-PICKER-SPEED-1: "found through git ls-files" in a test's title runs nothing
  const untitled = text.replace(/(?<![\w.$])((?:it|test|describe)\(\s*)(['"`])(?:\\.|(?!\2)[^\\\n])*\2/g, '$1$2$2');
  const out = { repo: [], unknown: [], temp: 0, lsFiles: /\bls-files\b/.test(listingText(untitled)), marked: TEMP_ONLY_MARKER.test(text) };
  for (const m of code.matchAll(LIST_CALL_RE)) {
    const arg = firstArg(callArgs(own(m, 2)));
    const found = baseKind(arg, defs, new Set(), { ...scope, at: m.index });
    const kind = found === 'cycle' ? 'unknown' : found;
    if (kind === 'temp') out.temp++;
    else out[kind].push(arg.slice(0, 60));
  }
  return out;
}

/** Folders a product source lists at run time: the user's project and queue data, never this repo's own files. */
const RUNTIME_ROOTS = new Set(['GIT_ROOT', 'MAIN_TREE', 'PROJECT', 'FOLDER', 'QUEUE_FOLDER', 'SOURCE_ROOT', 'DATA']);

/**
 * Does a product source list only run-time folders (TSTL-1)? True when every listing call's base folder is one of
 * RUNTIME_ROOTS, or a lower-case name or field (a parameter, a folder it was handed), and none uses __dirname,
 * import.meta, process.cwd(), HERE or a relative literal, and it runs no `git ls-files` (other than --others). Such a
 * source depends on no file of the repo through its listings (only on folders it names, see the caller).
 */
export function listsOnlyRuntime(text) {
  if (/\bls-files\b/.test(listingText(text))) return false;
  for (const m of text.matchAll(LIST_CALL_RE)) {
    let e = firstArg(callArgs(m[2]));
    // path.join(PLUGIN_ROOT, 'docs'): a named subfolder; the caller follows it through the folder names (named)
    const join = /^(?:path\.)?(?:join|resolve)\s*\(([\s\S]*)$/.exec(e);
    if (join && /,\s*['"`](?!\.\.?['"`])[\w.-]+['"`]/.test(callArgs(join[1]))) continue;
    if (LOCATES_ITSELF.test(e)) return false;
    for (let j; (j = /^(?:path\.)?(?:join|resolve|normalize)\s*\(([\s\S]*)$/.exec(e)); ) e = firstArg(callArgs(j[1]));
    const id = /^([A-Za-z_$][\w$]*)/.exec(e)?.[1];
    if (!id || !(RUNTIME_ROOTS.has(id) || /^[a-z_$]/.test(id))) return false;
  }
  return true;
}

/**
 * Does every listing call in a source keep only code files (TSTL-1)? True when each readdirSync/readdir/globSync/
 * opendirSync call is followed, within its chain, by .filter(...) with x.endsWith('.mjs'|'.js'|'.cjs'|'.ts') and no
 * other kind of file (queue.mjs and ravenseat.mjs list their own folder for the script names). An added or removed
 * data file (json, md) then changes nothing such a source sees.
 */
export function listsOnlyCode(text) {
  let any = false;
  for (const m of text.matchAll(/\b(readdirSync|readdir|globSync|opendirSync)\s*\(/g)) {
    any = true;
    const after = text.slice(m.index + m[0].length);
    const close = callArgs(after).length + 1;
    const chain = after.slice(close, close + 240);
    // .filter((f) => f.endsWith('.mjs')) on the result, or `for (const f of readdirSync(...)) if (f.endsWith('.mjs'))`
    const f = /^\s*\.\s*filter\s*\(([^\n]*(?:\n[^\n]*){0,2})/.exec(chain) ?? /^\)*\s*\n?\s*if\s*\(([^\n]*)/.exec(chain);
    if (!f) return false;
    const exts = [...f[1].matchAll(/endsWith\(\s*['"`](\.[\w]+)['"`]\s*\)/g)].map((x) => x[1]);
    if (!exts.length || !exts.every((x) => /^\.(mjs|cjs|js|ts|tsx|mts)$/.test(x))) return false;
  }
  return any && !/\bls-files\b/.test(listingText(text));
}

/** Is a test file a reader of the repo's folders (picked for every change)? See testListings. */
export function listsRepoFolders(text) {
  const l = testListings(text);
  return l.repo.length > 0 || (!l.marked && (l.unknown.length > 0 || l.lsFiles));
}

// ---- Doc reads: does a test read THE REPO'S copy of a doc? ----------------------------------------------------
//
// Tests write files named README.md or docs/x.md into temp repos all the time, so "the test names README.md" says little.
// For a changed doc a test or helper counts only when a path in it can land on the repo's own file. The paths are
// evaluated over the lexer's tokens: __dirname, import.meta.url / dirname, process.cwd() (vitest runs from the repo root)
// and the consts built from them with path.join / resolve / dirname, new URL(x, import.meta.url), fileURLToPath and
// `${X}/...` templates. A value is one of:
//   { k: 'path', p }      a repo path (from the root, posix)
//   { k: 'tail', p }      folder p plus a part the code computes (join(DOCS, f)): any file under p
//   { k: 'unknown', lits } located somewhere in the repo, but not computable (an imported or undefined ROOT-like name,
//                         a path above the root); lits are the literal parts joined to it
//   { k: 'lit', v }       a plain string
//   null                  not a repo location (a temp folder, a parameter, p.repo)
// A lower-case name the file does not define (a parameter like `root`, a field like `p.repo`) is not the repo; an
// upper-case one (ROOT, PLUGIN_ROOT, HERE) or an imported name is "cannot tell", and that keeps picking.

/** Calls that take a path to read. A bare literal passed to one counts (cwd is the repo root, or a helper adds it). */
const READ_CALL = /^(read|load|open|cat|exists|slurp)/i;
/** Calls that list a folder. */
const LIST_CALL = /^(readdirSync|readdir|globSync|glob|opendirSync|opendir)$/;
/** Calls that write or set up a fixture: a literal passed straight to one is the test's own file. */
const WRITE_CALL = /^(write|append|put|commit|track|touch|mkdir|mk|rm|unlink|copy|cp|rename|symlink|link|add|seed|g|git)$|^(write|append|mkdir|copy|rename|symlink)/i;
/** Test framework calls: their literals are titles, not paths. */
const TEST_CALL = new Set(['it', 'test', 'describe', 'each', 'skip', 'only', 'todo', 'beforeAll', 'beforeEach', 'afterAll', 'afterEach']);
/** Keywords where a const's expression has surely ended (tokens carry no newlines). */
const STATEMENT_START = new Set(['const', 'let', 'var', 'function', 'class', 'export', 'import', 'if', 'for', 'while', 'return', 'it', 'test', 'describe', 'beforeAll', 'beforeEach', 'afterAll', 'afterEach', 'expect']);

/** Is the token at k the b of a.b (a member), not a name after a spread (...walk(d))? */
const afterDot = (tokens, k) => isP(tokens[k - 1], '.') && !(isP(tokens[k - 2], '.') && isP(tokens[k - 3], '.'));

/** The expression starting at k up to a depth-0 , ; or closing bracket (or a statement keyword): the end index. */
function exprEnd(tokens, k, stopAtKeyword = false) {
  let depth = 0;
  for (; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.t === 'punc') {
      if (t.v === '(' || t.v === '[' || t.v === '{') depth++;
      else if (t.v === ')' || t.v === ']' || t.v === '}') {
        if (depth === 0) break;
        depth--;
      } else if ((t.v === ',' || t.v === ';') && depth === 0) break;
    } else if (stopAtKeyword && depth === 0 && t.t === 'id' && STATEMENT_START.has(t.v)) break;
  }
  return k;
}

/** The arguments of the call whose '(' is at k: { args (token spans), end (after the ')') }. */
function argsAt(tokens, k) {
  const args = [];
  let i = k + 1;
  while (i < tokens.length && !isP(tokens[i], ')')) {
    const e = exprEnd(tokens, i);
    if (e > i) args.push(tokens.slice(i, e));
    if (!isP(tokens[e], ',')) {
      i = e;
      break;
    }
    i = e + 1;
  }
  return { args, end: i + 1 };
}

/**
 * The primary expression at k: a literal, a name chain (a.b.c), `new X(...)`, with calls and member accesses after it.
 * Gives { node, end } or null. Nodes: lit, tpl, name, call { callee, args (nodes) }, member { of, prop }, mixed.
 */
function primaryAt(tokens, k) {
  let isNew = false;
  if (tokens[k]?.t === 'id' && tokens[k].v === 'new') (isNew = true), k++;
  const t = tokens[k];
  if (!t) return null;
  let node;
  if (t.t === 'str') (node = { k: 'lit', v: t.v }), k++;
  else if (t.t === 'tpl') (node = t.interp ? { k: 'tpl', v: t.v } : { k: 'lit', v: t.v }), k++;
  else if (t.t === 'id') {
    let name = t.v;
    k++;
    while (isP(tokens[k], '.') && tokens[k + 1]?.t === 'id') (name += '.' + tokens[k + 1].v), (k += 2);
    node = { k: 'name', v: name };
  } else return null;
  for (;;) {
    if (isP(tokens[k], '(')) {
      const { args, end } = argsAt(tokens, k);
      const callee = node.k === 'name' ? (isNew ? 'new ' : '') + node.v : node.k === 'member' ? node.prop : '?';
      node = { k: 'call', callee, args: args.map(toNode), spans: args, of: node.k === 'member' ? node.of : null };
      isNew = false;
      k = end;
    } else if (isP(tokens[k], '.') && tokens[k + 1]?.t === 'id') {
      node = { k: 'member', of: node, prop: tokens[k + 1].v };
      k += 2;
    } else break;
  }
  return { node, end: k };
}

/** A token span as one node: a primary when it covers the whole span, else mixed (with its tokens). */
function toNode(span) {
  const p = primaryAt(span, 0);
  if (p && p.end === span.length) return p.node;
  return { k: 'mixed', span };
}

const PATH_JOIN = /^(path\.)?(posix\.|win32\.)?(join|resolve)$/;
const located = (v) => v && v.k !== 'lit';
/** A normalized repo path, or 'unknown' when it leaves the repo root. */
const norm = (p) => {
  const n = path.posix.normalize(p || '.');
  if (n === '.' || n === './') return '';
  if (n.startsWith('..')) return null;
  return n.replace(/^\.\//, '').replace(/\/$/, '');
};
const joinPath = (a, b) => (a ? `${a}/${b}` : b);

/** The parameter names of the list whose '(' is at k (destructured ones are skipped). */
function paramsAt(tokens, k) {
  const out = [];
  let depth = 0;
  for (let i = k; i < tokens.length; i++) {
    const t = tokens[i];
    if (isP(t, '(') || isP(t, '[') || isP(t, '{')) depth++;
    else if (isP(t, ')') || isP(t, ']') || isP(t, '}')) {
      if (--depth === 0) break;
    } else if (depth === 1 && t.t === 'id' && (isP(tokens[i - 1], '(') || isP(tokens[i - 1], ',') || isP(tokens[i - 1], '.'))) out.push(t.v);
  }
  return out;
}

/**
 * The path context of a code file: its defs (name -> token spans), its imported names, the parameters of its named
 * functions (name -> [{ fn, index }]) and its calls by simple name (name -> argument spans), so a walker's `dir` is
 * resolved through the calls that hand it a folder.
 */
function pathContext(text, file) {
  const tokens = Array.isArray(text) ? text : lex(text);
  const defs = new Map();
  const imported = new Set();
  const params = new Map();
  const calls = new Map();
  const addParams = (fn, k) => {
    paramsAt(tokens, k).forEach((p, index) => {
      if (!params.has(p)) params.set(p, []);
      params.get(p).push({ fn, index });
    });
  };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.t !== 'id') continue;
    if (t.v === 'function' && tokens[k + 1]?.t === 'id' && isP(tokens[k + 2], '(')) addParams(tokens[k + 1].v, k + 2);
    else if (isP(tokens[k + 1], '(') && !afterDot(tokens, k) && !(tokens[k - 1]?.t === 'id' && tokens[k - 1].v === 'function')) {
      if (!calls.has(t.v)) calls.set(t.v, []);
      calls.get(t.v).push(argsAt(tokens, k + 1).args);
    }
    if ((t.v === 'const' || t.v === 'let' || t.v === 'var') && tokens[k + 1]?.t === 'id' && isP(tokens[k + 2], '=')) {
      const e = exprEnd(tokens, k + 3, true);
      const name = tokens[k + 1].v;
      // const walk = (d) => ..., const walk = async (d) => ..., const walk = function (d) ...
      let f = k + 3;
      if (tokens[f]?.t === 'id' && (tokens[f].v === 'async' || tokens[f].v === 'function')) f++;
      if (isP(tokens[f], '(')) {
        let depth = 0;
        let j = f;
        for (; j < tokens.length; j++) {
          if (isP(tokens[j], '(')) depth++;
          else if (isP(tokens[j], ')') && --depth === 0) break;
        }
        // a type annotation may sit between ) and =>
        if (tokens[f - 1]?.v === 'function' || tokens.slice(j + 1, j + 6).some((x) => isP(x, '=>') || isP(x, '{'))) addParams(name, f);
      }
      if (!defs.has(name)) defs.set(name, []);
      defs.get(name).push(tokens.slice(k + 3, e));
    } else if (t.v === 'import' && !isP(tokens[k + 1], '(')) {
      // import X from / import { a, b as c } from / import * as X from: every name up to `from`
      for (let j = k + 1; j < tokens.length && !(tokens[j].t === 'id' && tokens[j].v === 'from'); j++) {
        if (tokens[j].t === 'id' && tokens[j].v !== 'as' && tokens[j].v !== 'type') imported.add(tokens[j].v);
        if (tokens[j].t === 'str' || isP(tokens[j], ';')) break;
      }
    }
  }
  return { tokens, defs, imported, params, calls, file, memo: new Map() };
}

/**
 * The values one name can have (shadowed consts, a parameter's calls) as one: null when none is a repo location (a
 * temp folder: nothing of the repo to read), the location when all located ones agree, else "cannot tell". A value
 * that is not located adds nothing: that branch reads no repo file.
 */
function combine(vals) {
  const ls = vals.filter(located);
  if (!ls.length) return vals.find((x) => x?.k === 'lit') ?? null;
  const same = ls.every((x) => x.k === ls[0].k && x.p === ls[0].p && ls[0].k !== 'unknown');
  return same ? ls[0] : { k: 'unknown', lits: [] };
}

/** What the calls in this file hand a parameter: one value per call; [unknown] when its function has no call here. */
function paramValues(name, ctx, depth) {
  const vals = [];
  for (const { fn, index } of ctx.params.get(name) ?? []) {
    const sites = ctx.calls.get(fn) ?? [];
    if (!sites.length) return [{ k: 'unknown', lits: [] }];
    for (const args of sites) vals.push(args[index] ? evalNode(toNode(args[index]), ctx, depth + 1) : null);
  }
  return vals;
}

/**
 * paramValues for a walker's listing: the parameter counts as null while its calls are read, so the recursive call
 * (walk(join(d, e.name))) adds nothing; values worked out meanwhile are forgotten, as they assumed that null.
 */
function ownParamValues(name, ctx) {
  const saved = ctx.memo;
  ctx.memo = new Map([[name, null]]);
  try {
    return paramValues(name, ctx, 0);
  } finally {
    ctx.memo = saved;
  }
}

/** What a node points at (see the block above). */
function evalNode(node, ctx, depth = 0) {
  if (!node || depth > 40) return { k: 'unknown', lits: [] };
  switch (node.k) {
    case 'lit':
      return { k: 'lit', v: node.v };
    case 'name':
      return evalName(node.v, ctx, depth);
    case 'member':
      if (['href', 'pathname'].includes(node.prop)) return evalNode(node.of, ctx, depth + 1);
      return located(evalNode(node.of, ctx, depth + 1)) ? { k: 'unknown', lits: [] } : null;
    case 'tpl':
      return evalTemplate(node.v, ctx, depth);
    case 'mixed': {
      // a computed expression: located when any name or call in it is
      const lits = node.span.filter((t) => t.t === 'str').map((t) => t.v);
      for (let i = 0; i < node.span.length; i++) {
        if (afterDot(node.span, i)) continue; // the b of a.b is part of a chain read from a
        const p = primaryAt(node.span, i);
        if (p && p.node.k !== 'lit' && located(evalNode(p.node, ctx, depth + 1))) return { k: 'unknown', lits };
      }
      return null;
    }
    case 'call':
      break;
    default:
      return null;
  }
  const c = node.callee;
  const args = node.args;
  if (c === 'process.cwd') return { k: 'path', p: '' };
  if (PATH_JOIN.test(c)) {
    let acc = args.length ? evalNode(args[0], ctx, depth + 1) : null;
    // path.resolve('x') is from the cwd, which is the repo root under vitest
    if (acc?.k === 'lit' && /resolve$/.test(c)) acc = toRepoPath(acc.v);
    for (const a of args.slice(1)) {
      if (!acc) return null;
      const v = evalNode(a, ctx, depth + 1);
      if (v?.k === 'lit') {
        if (acc.k === 'path') {
          const n = norm(joinPath(acc.p, v.v));
          acc = n === null ? { k: 'unknown', lits: [v.v] } : { k: 'path', p: n };
        } else if (acc.k === 'lit') acc = { k: 'lit', v: path.posix.join(acc.v, v.v) };
        else acc = { ...acc, lits: [...(acc.lits ?? []), v.v] };
      } else if (acc.k === 'path') acc = { k: 'tail', p: acc.p };
      else if (acc.k === 'lit') return null;
    }
    return acc;
  }
  if (/(^|\.)dirname$/.test(c)) {
    const v = evalNode(args[0], ctx, depth + 1);
    if (v?.k === 'path') return { k: 'path', p: dirOf(v.p) };
    return located(v) ? { k: 'unknown', lits: [] } : null;
  }
  if (/(^|\.)(fileURLToPath|pathToFileURL|normalize)$/.test(c)) return evalNode(args[0], ctx, depth + 1);
  if (c === 'new URL') {
    const rel = evalNode(args[0], ctx, depth + 1);
    const baseV = args[1] ? evalNode(args[1], ctx, depth + 1) : null;
    if (baseV?.k === 'path' && rel?.k === 'lit') {
      const n = norm(joinPath(dirOf(baseV.p), rel.v));
      return n === null ? { k: 'unknown', lits: [rel.v] } : { k: 'path', p: n };
    }
    return located(baseV) ? { k: 'unknown', lits: rel?.k === 'lit' ? [rel.v] : [] } : null;
  }
  // any other call: what it returns is not a path this can follow (project(...) gives a temp repo). What it does with a
  // located argument is read in pathFacts (callLits, callVals).
  return null;
}

/** A literal from the cwd (the repo root under vitest) as a repo path; null when it leaves the root. */
function toRepoPath(v) {
  const n = norm(v);
  return n === null ? null : { k: 'path', p: n };
}

function evalName(name, ctx, depth) {
  const own = dirOf(ctx.file);
  if (name === '__dirname' || name === 'import.meta.dirname') return { k: 'path', p: own };
  if (name === '__filename' || name === 'import.meta.url' || name === 'import.meta.filename') return { k: 'path', p: ctx.file };
  const head = name.split('.')[0];
  if (name.includes('.')) {
    // a field (p.repo, h.scratch) of an object a call made is not the repo. Only when every def of the head is located
    // (an object literal of paths) is the field somewhere in it; a shadowed `p` that is once a path has no .folder.
    const heads = ctx.defs.get(head) ?? [];
    return heads.length && heads.every((span) => located(evalNode(toNode(span), ctx, depth + 1))) ? { k: 'unknown', lits: [] } : null;
  }
  if (ctx.memo.has(name)) return ctx.memo.get(name);
  if (ctx.defs.has(name)) {
    ctx.memo.set(name, null); // a cycle gives null
    const v = combine(ctx.defs.get(name).map((span) => evalNode(toNode(span), ctx, depth + 1)));
    ctx.memo.set(name, v);
    return v;
  }
  if (ctx.params.has(name)) {
    // a parameter of a named function: what its calls in this file hand it. A recursive call (walk(join(d, e.name)))
    // gives null and adds nothing; a function with no call here (exported, a callback) cannot tell.
    ctx.memo.set(name, null);
    const v = combine(paramValues(name, ctx, depth));
    ctx.memo.set(name, v);
    return v;
  }
  if (ctx.imported.has(name) || /^[A-Z][A-Z0-9_]*$/.test(name)) return { k: 'unknown', lits: [] };
  return null;
}

/** `${X}/a/b` and the like: the first ${...} part is the base, the text after it is joined; a later ${} is a tail. */
function evalTemplate(raw, ctx, depth) {
  const m = raw.match(/^\$\{([^}]*)\}([^$]*)(\$\{)?/);
  if (!m) return null;
  const inner = lex(m[1]);
  const p = primaryAt(inner, 0);
  const baseV = p && p.end === inner.length ? evalNode(p.node, ctx, depth + 1) : evalNode({ k: 'mixed', span: inner }, ctx, depth + 1);
  if (!located(baseV)) return null;
  const rest = m[2].replace(/^[/\\]+/, '');
  if (baseV.k === 'path') {
    if (m[3]) return { k: 'tail', p: norm(joinPath(baseV.p, rest.replace(/[/\\][^/\\]*$/, ''))) ?? baseV.p };
    const n = rest ? norm(joinPath(baseV.p, rest)) : baseV.p;
    return n === null ? { k: 'unknown', lits: [rest] } : { k: 'path', p: n };
  }
  return { ...baseV, lits: [...(baseV.lits ?? []), ...(rest ? [rest] : [])] };
}

/**
 * TEST-PICKER-SPEED-1: the end of the path each computed import()/require() in a test loads, when that end is written
 * out: require(path.join(LIB, 'logic', 'merge.js')) and require(`${LIB}/logic/merge.js`) give 'logic/merge.js',
 * whatever LIB is. One entry per load; null when its file name cannot be told (a name, `${file}` or f at the end). The
 * same loads as scanCode's `computed` (and its env seam, which gives null).
 */
function loadTails(text) {
  return computedLoads(lex(text)).map(({ arg }) => (arg ? literalTail(toNode(arg)) : null));
}

/** The import()/require() calls without a literal path: { k (the loader's token), arg (its first argument's tokens) }. */
function computedLoads(tokens) {
  const out = [];
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k].t !== 'id' || !/^(import|require)$/.test(tokens[k].v) || !isP(tokens[k + 1], '(')) continue;
    if (isP(tokens[k - 1], '.') || (tokens[k - 1]?.t === 'id' && tokens[k - 1].v === 'function') || literal(tokens[k + 2])) continue;
    out.push({ k, arg: argsAt(tokens, k + 1).args[0] });
  }
  return out;
}

/**
 * TEST-PICK-2612: the repo files the computed loads of a source file can reach, or null when one of its `count` loads
 * (scanCode's `computed`) cannot be told: then the pick is FULL. Followed: a path with a written-out end (literalTail),
 * a load in a loop over one folder's own files (loopFolder), and `a ? x : y` when both sides are one of these or a
 * package name. An end or a folder that no file in `paths` has cannot be told.
 */
function followedLoads(text, file, count, paths) {
  const tokens = lex(text);
  const out = new Set();
  let ctx = null;
  const reach = (span, k) => {
    const sides = ternarySides(span);
    if (sides) {
      const found = sides.map((s) => reach(s, k));
      return found.every(Boolean) ? found.flat() : null;
    }
    const node = toNode(span);
    if (node.k === 'lit') return isPackageName(node.v) ? [] : null;
    const tail = literalTail(node);
    const dir = tail ? null : loopFolder(tokens, k, node, (ctx ??= pathContext(tokens, file)));
    const hit = tail ? paths.filter((p) => p === tail || p.endsWith(`/${tail}`)) : dir ? paths.filter((p) => dirOf(p) === dir) : [];
    return hit.length ? hit : null;
  };
  // The env seam, a resolved package and a marked load are not in `count` and give null here (no written-out end).
  const known = computedLoads(tokens).map(({ k, arg }) => (arg ? reach(arg, k) : null)).filter(Boolean);
  if (known.length !== count) return null;
  for (const p of known.flat()) out.add(p);
  return out;
}

/** The two sides of `a ? x : y` (the whole span), or null. `?.` and `??` are no ternary. */
function ternarySides(span) {
  let depth = 0;
  let open = 0; // the ? of ternaries whose : has not come yet
  let from = -1;
  for (let i = 0; i < span.length; i++) {
    const t = span[i];
    if (t.t !== 'punc') continue;
    if ('([{'.includes(t.v)) depth++;
    else if (')]}'.includes(t.v)) depth--;
    else if (depth === 0 && t.v === '?' && !['.', '?'].some((v) => isP(span[i + 1], v)) && !isP(span[i - 1], '?')) {
      if (open++ === 0 && from < 0) from = i + 1;
    } else if (depth === 0 && t.v === ':' && open > 0 && --open === 0) return [span.slice(from, i), span.slice(i + 1)];
  }
  return null;
}

/**
 * The repo folder a load in a loop reads its own files from, or null: `const dir = path.join(HERE, 'flows')` and, in the
 * same block, `for (const f of fs.readdirSync(dir).filter(...).sort()) { import(path.join(dir, f)) }` (qa.mjs loadFlows).
 * Only this form: a name from anywhere else can be any path. `k` is the loader's token, `node` its argument.
 */
function loopFolder(tokens, k, node, ctx) {
  const join = withoutUrl(node);
  if (join.k !== 'call' || !PATH_JOIN.test(join.callee) || join.args.length !== 2 || !join.args.every((a) => a.k === 'name')) return null;
  const [dir, name] = join.args.map((a) => a.v);
  const uses = (t) => t.t === 'id' && (t.v === dir || t.v === name);
  let at = k - 1;
  while (at >= 0 && !(tokens[at].v === 'for' && isP(tokens[at + 1], '(') && tokens[at + 2]?.v === 'const' && tokens[at + 3]?.v === name && tokens[at + 4]?.v === 'of')) at--;
  if (at < 0) return null;
  // the load is in the loop's own { } and neither name is used, so not bound again, between the two
  const close = closeOf(tokens, at + 1);
  if (close < 0 || !isP(tokens[close + 1], '{') || tokens.slice(close + 1, k).some(uses)) return null;
  let depth = 0;
  for (let i = close + 1; i < k; i++) if (isP(tokens[i], '{')) depth++;
  else if (isP(tokens[i], '}') && --depth === 0) return null;
  const list = primaryAt(tokens, at + 5);
  if (list?.end !== close) return null;
  let call = list.node;
  while (call.k === 'call' && call.of && /^(filter|sort)$/.test(call.callee)) call = call.of;
  if (call.k !== 'call' || !/^(fs\.)?readdirSync$/.test(call.callee) || call.args.length !== 1 || call.args[0].v !== dir) return null;
  depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (isP(tokens[i], '}')) depth++;
    else if (isP(tokens[i], '{') && depth-- === 0) return null;
    else if (depth === 0 && tokens[i].v === 'const' && tokens[i + 1].v === dir && isP(tokens[i + 2], '=')) {
      const v = evalNode(toNode(tokens.slice(i + 3, exprEnd(tokens, i + 3, true))), ctx);
      return v?.k === 'path' && v.p ? v.p : null;
    }
  }
  return null;
}

/** The path node inside pathToFileURL(x).href, or the node itself. */
function withoutUrl(node) {
  if (node.k === 'member' && node.prop === 'href') return withoutUrl(node.of);
  return node.k === 'call' && /(^|\.)pathToFileURL$/.test(node.callee) && node.args.length ? withoutUrl(node.args[0]) : node;
}

/** The literal end of a path expression ('lib/x.js'), or null when its last part is not a written-out code or json file. */
function literalTail(of) {
  const node = withoutUrl(of);
  let raw = null;
  if (node.k === 'call' && PATH_JOIN.test(node.callee)) {
    const parts = [];
    for (let i = node.args.length - 1; i >= 0 && node.args[i].k === 'lit'; i--) parts.unshift(node.args[i].v);
    raw = parts.join('/');
  } else if (node.k === 'tpl') {
    const rest = node.v.slice(node.v.lastIndexOf('}') + 1);
    raw = rest.startsWith('/') ? rest.replace(/[?#].*$/, '') : null; // `${X}util.js` can be a part of a name
  }
  if (!raw) return null;
  const segs = raw.split(/[/\\]/).filter((s) => s && s !== '.');
  const tail = segs.slice(segs.lastIndexOf('..') + 1).join('/');
  return CODE_EXT.test(tail) || /\.json$/.test(tail) ? tail : null;
}

/** For the tests: the value of an expression in a file with the given source. */
export function pathValue(src, expr, file) {
  const ctx = pathContext(src, file);
  const p = primaryAt(lex(expr), 0);
  return p ? evalNode(p.node, ctx) : null;
}

/**
 * What a test or helper can read, for the docs rule: the values of its path expressions (joins, URLs, templates, its
 * consts), the literals passed straight to a read call, the values its listing calls list, and the literals of other
 * calls that also get a located value (readDoc(ROOT, 'costs.md')).
 */
export function pathFacts(text, file) {
  const ctx = pathContext(text, file);
  const { tokens } = ctx;
  const values = [];
  const readLits = new Set();
  const listed = [];
  const callLits = [];
  const callVals = [];
  const written = new Set(); // the first token of each argument of a write call: a path there is the test's own file
  for (const name of ctx.defs.keys()) values.push(evalName(name, ctx, 0));
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.t === 'tpl' && t.interp && !written.has(t)) values.push(evalTemplate(t.v, ctx, 0));
    if (t.t !== 'id' || afterDot(tokens, k)) continue;
    const p = primaryAt(tokens, k);
    // every call in a chain: fs.readdirSync(DIR).filter(...) is a listing, then a filter
    const chain = [];
    for (let n = p?.node; n; n = n.of) if (n.k === 'call') chain.push(n);
    for (const node of chain) visitCall(node, t);
  }
  function visitCall(node, t) {
    const last = node.callee.slice(node.callee.lastIndexOf('.') + 1).replace(/^new /, '');
    if ((PATH_JOIN.test(node.callee) || node.callee === 'new URL') && !written.has(t)) values.push(evalNode(node, ctx));
    const vals = node.args.map((a) => evalNode(a, ctx));
    if (LIST_CALL.test(last)) {
      // a name this file does not define (a callback's `d`) can be handed the repo root: cannot tell.
      // A walker's parameter: each folder its calls hand it (scripts(orchestrator), scripts(repoScripts)), not one
      // combined value, so two known folders stay two known folders
      const a0 = node.args[0];
      const bare = a0?.k === 'name' && !a0.v.includes('.') && !ctx.defs.has(a0.v);
      // deep: the listing goes down into subfolders (a walker, { recursive: true }, a glob), so it can reach the
      // content below a folder it starts from
      const deep = /^glob/.test(last) || node.spans.slice(1).some((s) => s.some((x) => x.t === 'id' && x.v === 'recursive'));
      if (bare && ctx.params.has(a0.v)) listed.push(...ownParamValues(a0.v, ctx).filter(located).map((v) => ({ ...v, deep: true })));
      else if (bare) listed.push({ k: 'unknown', lits: [], deep: true });
      else if (vals[0]) listed.push({ ...vals[0], deep });
    } else if (READ_CALL.test(last)) {
      if (vals[0]?.k === 'lit') readLits.add(vals[0].v);
      else if (vals[0]) values.push(vals[0]);
    } else if (WRITE_CALL.test(last)) {
      for (const s of node.spans) if (s[0]) written.add(s[0]);
    } else if (!TEST_CALL.has(last) && !PATH_JOIN.test(node.callee) && vals.some(located)) {
      // a helper handed a repo location and a name (readDoc(ROOT, 'costs.md'), check(DOCS)): it may read them
      callLits.push(vals.filter((v) => v?.k === 'lit').map((v) => v.v));
      callVals.push(...vals.filter(located));
    }
  }
  // git ls-files over the whole tree: as an argument (['ls-files']) or a command with no path after it
  const lsFiles = scanMemo(text).strings.some((s) => s === 'ls-files' || /(^|\s)ls-files(\s+-[-\w=]+)*\s*$/.test(s));
  return { values: values.filter(located), readLits, listed, callLits, callVals, lsFiles };
}

const under = (p, folder) => folder === '' || p === folder || p.startsWith(folder + '/');
/** Do the literal parts fit a repo path? Every segment (not . or ..) is one of the path's, and there is at least one. */
const litsFit = (lits, p) => {
  const segs = lits.flatMap((l) => String(l).split(/[/\\]/)).filter((s) => s && s !== '.' && s !== '..');
  const have = new Set(p.split('/'));
  return segs.length > 0 && segs.every((s) => have.has(s));
};
/** A repo-relative path to p (at least one folder: docs/costs.md, plugin/docs/costs.md) in the text. */
function namesRepoPath(text, p) {
  const segs = p.split('/');
  for (let i = 0; i < segs.length - 1; i++) {
    const tail = segs.slice(i).join('/');
    if (new RegExp(`(^|[^\\w.-])${escapeRe(tail)}(?![\\w-])`).test(text)) return true;
  }
  return false;
}

/** Does this test or helper read the repo's file p (a doc)? See the block above. */
function readsDoc(facts, text, file, p, exists) {
  const b = base(p);
  if (namesRepoPath(text, p)) return true;
  // a relative literal that resolves to the file (from the file's folder or one above it)
  const { strings } = scanMemo(text);
  for (const s of strings) if (/^\.\.?\//.test(s) && s.endsWith(b) && resolve(file, s, (x) => x === p || exists(x)).includes(p)) return true;
  for (const v of facts.values) {
    if (v.k === 'path' && v.p === p) return true;
    if (v.k === 'tail' && under(p, v.p)) return true;
    if (v.k === 'unknown' && v.lits.some((l) => base(String(l).replace(/\\/g, '/')) === b) && litsFit(v.lits, p)) return true;
  }
  // a bare literal passed to a read call: from the cwd (the repo root) or through a helper that adds a folder
  for (const l of facts.readLits) if (base(l) === b && (l === b || norm(l) === p)) return true;
  if (facts.callLits.some((lits) => lits.includes(b))) return true;
  return false;
}

/** Does this test or helper read the folder of p (it names one of its folder names)? */
function readsDocFolder(facts, text, p) {
  const dir = dirOf(p);
  // the folder itself by its repo path with at least two parts (plugin/docs, not plugin/docs/other.md: that names a
  // sibling file, which readsDoc handles); a bare 'docs' is too common in fixtures
  if (dir.includes('/') && new RegExp(`(^|[^\\w.-])${escapeRe(dir)}(?![\\w-]|/[\\w.-])`).test(text)) return true;
  for (const v of facts.values) {
    // join(DOCS, f): any file there. A DOCS const only joined with literals reads exactly those (readsDoc).
    if (v.k === 'tail' && under(dir, v.p)) return true;
    if (v.k === 'unknown' && litsFit(v.lits, dir)) return true;
  }
  // the folder handed to a helper (check(DOCS)), or its name with a repo location (readDoc(ROOT, 'docs', f))
  if (facts.callVals.some((v) => (v.k === 'path' || v.k === 'tail') && v.p === dir)) return true;
  const folderNames = dir.split('/').filter((x) => !GENERIC_DIRS.has(x));
  return facts.callLits.some((lits) => lits.some((l) => folderNames.includes(l)));
}

/**
 * Can this folder reader see the doc p? git ls-files does; so does a listing of p's own folder, of a place it cannot
 * compute (unless the literal parts name another folder: join(CLIENT, 'board') is never plugin/docs or above it), and
 * of a folder above p's when it goes down into subfolders. A flat listing of a folder above p's shows only the folder's
 * name, so it changes only when p is added or removed (status not M).
 */
function listsDocFolder(facts, p, status = 'M') {
  if (facts.lsFiles) return true;
  const dir = dirOf(p);
  return facts.listed.some((v) => {
    if (!v || v.k === 'lit') return false;
    if (v.k === 'unknown') return !v.lits.length || litsFit(v.lits, dir);
    if (!under(dir, v.p)) return false;
    return v.p === dir || v.k === 'tail' || v.deep || status !== 'M';
  });
}

/**
 * H10 (owner 13.12): does this folder reader read a folder a change lies in? A reader was picked for every change (85
 * of 151 files in the EX-S7 quick gate). Now it is picked when a changed file lies in a folder it lists, by that
 * folder's own path (plugin/agents, not the repo root it was joined from): the folder itself, or one above it that the
 * listing goes down from (a walker, recursive, a glob), or any folder above it when the file was added or removed (a
 * flat listing shows the name). A path it builds below a listed folder (join(ORCH, d, 'index.js')) counts as a read of
 * everything under that folder. git ls-files reads the whole repo. Gives 'yes', 'no', or 'unknown' when no known
 * folder fits and one listing's folder cannot be told (a literal from a let placeholder, a computed base, a listing
 * the path model does not see): the caller keeps that reader, as before (safety first), and counts it. Pure.
 * @param {{ listed: object[], values: object[], lsFiles: boolean }} facts pathFacts of the reader
 * @param {{ path: string, status: string }[]} changed
 */
export function readerReach(facts, changed) {
  if (facts.lsFiles) return 'yes';
  const listed = facts.listed.filter(Boolean);
  const tails = facts.values.filter((v) => v.k === 'tail');
  for (const c of changed) {
    const dir = dirOf(c.path);
    for (const v of listed) {
      if (v.k === 'unknown' && v.lits.length && litsFit(v.lits, dir)) return 'yes';
      if ((v.k === 'path' || v.k === 'tail') && under(dir, v.p) && (v.p === dir || v.k === 'tail' || v.deep || c.status !== 'M')) return 'yes';
    }
    if (listed.length && tails.some((v) => under(dir, v.p))) return 'yes';
  }
  const unknown = !listed.length || listed.some((v) => v.k === 'lit' || (v.k === 'unknown' && !v.lits.length));
  return unknown ? 'unknown' : 'no';
}

// ---- The repo model ------------------------------------------------------------------------------------------

/** The vitest include globs and setup files, read from the config text. Null when they cannot be read. */
export function readConfig(text) {
  if (typeof text !== 'string') return null;
  const block = (name) => {
    const m = text.match(new RegExp(`\\b${name}\\s*:\\s*\\[([^\\]]*)\\]`));
    return m ? [...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => x[1] ?? x[2]) : null;
  };
  const include = block('include');
  if (!include?.length) return null;
  return { include, setupFiles: block('setupFiles') ?? [] };
}

// ---- TC-CONFIG-1: a pool move and a version bump are not a whole-suite change ---------------------------------
//
// Owner 13.12: TEST-LEVEL-3 only moved test files from the e2e pool to the unit pool (scripts/test-pools.mjs and the
// unit list in vitest.config.mjs), yet the config rule made its merge gate the whole suite. The old and new texts are
// read (selectTests `before`); when the only difference is which test files sit in the unit list (built from the pool
// rule, or written out as literal paths), the pick is those files plus CONSISTENCY_TESTS. Any other difference stays
// FULL with its reason. PL-FINDING-116: a package.json or package-lock.json change to the version fields only picks
// nothing extra.

/** The config and the pool rule whose change may only move test files between the unit and e2e pools. */
export const POOL_CONFIG = 'vitest.config.mjs';
export const POOL_RULES = 'scripts/test-pools.mjs';
/** The files whose old text selectTests reads (`before`). */
export const BEFORE_FILES = [POOL_CONFIG, POOL_RULES, 'package.json', 'package-lock.json'];
/** The config's unit list, built from the pool rule's folders (its unit project's include and the e2e exclude). */
const POOL_LIST = 'UNIT_FILES';
/** The one form of the step after the unit list's folders that the pick reads (vitest.config.mjs since GL-2b). */
const POOL_LIST_STEP = '.flatMap((dir) => testFilesIn(dir, (f, text) => isUnitFile(`${dir}/${f}`, text)))';
/** The test file filter of the config's folder reader (testFilesIn): one level, .ts or .mjs. */
const POOL_FILE = /^[^/]+\.test\.(ts|mjs)$/;
/** A literal test file path in a list (no glob). */
const LITERAL_TEST = /^[^*?{}[\]!]+\.test\.[cm]?[jt]sx?$/;
/** Words a pool rule never needs: anything that loads, reads, runs, waits, loops or reaches outside its own values. */
const POOL_RULES_FORBIDDEN = new Set([
  'import', 'require', 'process', 'globalThis', 'global', 'eval', 'Function', 'constructor', 'module', 'exports', 'this',
  'await', 'async', 'class', 'let', 'var', 'while', 'do', 'for', 'setTimeout', 'setInterval', 'setImmediate', 'fetch',
]);

const tokKey = (t) => `${t.t}:${t.v ?? t.raw ?? ''}${t.interp ? '$' : ''}`;
const sameTokens = (a, b) => a.length === b.length && a.every((t, i) => tokKey(t) === tokKey(b[i]));
const words = (st) => st.map((t) => t.v ?? t.raw ?? '').join(' ').slice(0, 80);
const sameValue = (a, b) => {
  const show = (v) => (v instanceof RegExp || typeof v === 'function' ? String(v) : JSON.stringify(v));
  return show(a) === show(b);
};

/**
 * The pool rule's top-level values (its declarations, `export` dropped), or `{ reason }` when the text is more than
 * const and function declarations that touch nothing outside their own values (POOL_RULES_FORBIDDEN). Runs the text,
 * which is the rule vitest.config.mjs runs anyway; nothing else is reachable from it.
 */
export function poolRules(text) {
  if (typeof text !== 'string') return { reason: `${POOL_RULES} cannot be read` };
  const tokens = lex(text);
  const bad = tokens.find((t) => t.t === 'id' && POOL_RULES_FORBIDDEN.has(t.v));
  if (bad) return { reason: `${POOL_RULES} uses \`${bad.v}\` (more than the pool rule's values and functions)` };
  const names = [];
  for (const st of topStatements(tokens)) {
    const k = st[0]?.v === 'export' ? 1 : 0;
    // a declaration ends at its block: a call after `function f() {}` (no semicolon) would join that statement
    let depth = 0;
    const closes = st.findIndex((t) => {
      if (isP(t, '(') || isP(t, '[') || isP(t, '{')) depth++;
      else if (isP(t, ')') || isP(t, ']') || isP(t, '}')) return --depth === 0 && t.v === '}';
      return false;
    });
    const trailing = closes < 0 ? [] : st.slice(closes + 1).filter((t) => !isP(t, ';'));
    if (!(st[k]?.t === 'id' && (st[k].v === 'const' || st[k].v === 'function')) || trailing.length) {
      return { reason: `${POOL_RULES} has a top-level statement that is not a const or function declaration (${words(st)})` };
    }
    names.push(...declNames(st));
  }
  try {
    const body = text.replace(/^export\s+/gm, '');
    // the pool rule's own pure text (checked above), which vitest.config.mjs runs anyway
    const values = new Function(`'use strict';\n${body}\nreturn { ${names.join(', ')} };`)();
    if (typeof values.isUnitFile !== 'function') return { reason: `${POOL_RULES} has no isUnitFile function` };
    return { values };
  } catch (e) {
    return { reason: `${POOL_RULES} cannot be evaluated (${e.message})` };
  }
}

/** The keys of the lists a pool move may change: a project's `include` (the unit list) and `exclude` (the e2e one). */
const POOL_KEYS = new Set(['include', 'exclude']);

/**
 * The tokens without the literal test paths (and their comma), and each path with the number of its list. Hotfix 13.12
 * (P1-9): only a path directly in an `include: [...]` or `exclude: [...]` list is stripped; one anywhere else (setupFiles,
 * a const list) stays in the tokens, so a change there reads as a change beyond the file lists (FULL).
 */
function stripLiterals(tokens) {
  const rest = [];
  const lits = [];
  const open = [];
  let lists = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const list = open.at(-1);
    if (list?.pool && t.t === 'str' && LITERAL_TEST.test(t.v)) {
      lits.push(`${list.n}\t${t.v}`);
      if (isP(tokens[i + 1], ',')) i++;
      else if (isP(rest.at(-1), ',')) rest.pop();
      continue;
    }
    if (isP(t, '[')) {
      const key = rest.at(-2);
      const pool = isP(rest.at(-1), ':') && (key?.t === 'id' || key?.t === 'str') && POOL_KEYS.has(key.v);
      open.push({ n: lists++, pool });
    } else if (isP(t, ']')) open.pop();
    rest.push(t);
  }
  return { rest, lits };
}

/** `import { a, b } from './scripts/test-pools.mjs'`: the names, else null (another import, or an alias). */
function poolImportNames(st) {
  if (st[0]?.v !== 'import' || !st.some((t) => t.t === 'str' && t.v === `./${POOL_RULES}`)) return null;
  if (!st.every((t) => t.t === 'str' || t.t === 'id' || ['{', '}', ',', ';'].some((p) => isP(t, p)))) return null;
  const names = st.filter((t) => t.t === 'id' && t.v !== 'import' && t.v !== 'from');
  return names.some((t) => t.v === 'as') ? null : names.map((t) => t.v);
}

const declaresPoolList = (st) => declNames(st).includes(POOL_LIST);

/** The unit list's folders as items (a string, or a pool rule name, spread or not), or `{ reason }`. */
function poolListItems(st, imported) {
  const k = st[0]?.v === 'export' ? 1 : 0;
  const bad = { reason: `the unit list in ${POOL_CONFIG} is not in the form the pick reads (${words(st)})` };
  if (st[k]?.v !== 'const' || st[k + 1]?.v !== POOL_LIST || !isP(st[k + 2], '=') || !isP(st[k + 3], '[')) return bad;
  const items = [];
  let i = k + 4;
  while (i < st.length && !isP(st[i], ']')) {
    const spread = isP(st[i], '.') && isP(st[i + 1], '.') && isP(st[i + 2], '.');
    if (spread) i += 3;
    const t = st[i];
    if (t?.t === 'str' && !spread) items.push({ str: t.v });
    else if (t?.t === 'id' && imported.has(t.v)) items.push({ name: t.v, spread });
    else return bad;
    i++;
    if (isP(st[i], ',')) i++;
  }
  const step = st.slice(i + 1).filter((t, j, a) => !(j === a.length - 1 && isP(t, ';')));
  return isP(st[i], ']') && sameTokens(step, lex(POOL_LIST_STEP)) ? { items } : bad;
}

/** One side (old or new) of the config: its statements apart from the pool import and the unit list, and those two. */
function configSide(text) {
  if (typeof text !== 'string') return { reason: `${POOL_CONFIG} cannot be read` };
  const { rest, lits } = stripLiterals(lex(text));
  const sts = topStatements(rest);
  const imp = sts.map(poolImportNames).find(Boolean);
  if (!imp) return { reason: `${POOL_CONFIG} does not import its pool rule from ${POOL_RULES} in a form the pick reads` };
  const imported = new Set(imp);
  const listSt = sts.find(declaresPoolList);
  if (!listSt) return { reason: `${POOL_CONFIG} has no ${POOL_LIST} list` };
  const list = poolListItems(listSt, imported);
  if (list.reason) return list;
  const others = sts.filter((st) => st !== listSt && !poolImportNames(st));
  const usedOutside = new Set(others.flat().filter((t) => t.t === 'id' && imported.has(t.v)).map((t) => t.v));
  return { lits, items: list.items, others, usedOutside };
}

/** The unit list's folders from its items and the pool rule's values, or null when one is not a folder name. */
function poolFolders(items, values) {
  const out = [];
  for (const it of items) {
    const v = it.str ?? values[it.name];
    const list = it.spread ? v : [v];
    if (!Array.isArray(list) || !list.every((d) => typeof d === 'string')) return null;
    out.push(...list);
  }
  return out;
}

/**
 * TC-CONFIG-1: does a vitest.config.mjs or scripts/test-pools.mjs change only move test files between the unit and
 * e2e pools? `before` holds the old text of each changed one (the other is the same on both sides). Gives
 * `{ moved }` (the test files whose pool differs, sorted) or `{ reason }` (FULL). Pure apart from running the pool
 * rule's text (poolRules).
 */
export function poolMove({ before, files }) {
  const oldText = (p) => (before.has(p) ? before.get(p) : files.get(p));
  const sides = [oldText(POOL_CONFIG), files.get(POOL_CONFIG)].map(configSide);
  const failed = sides.find((s) => s.reason);
  if (failed) return failed;
  const [co, cn] = sides;
  if (co.others.length !== cn.others.length) return { reason: `${POOL_CONFIG} changed beyond the unit/e2e file lists (a statement was added or removed)` };
  const diff = cn.others.findIndex((st, i) => !sameTokens(st, co.others[i]));
  if (diff >= 0) return { reason: `${POOL_CONFIG} changed beyond the unit/e2e file lists (${words(cn.others[diff])})` };
  const rules = [oldText(POOL_RULES), files.get(POOL_RULES)].map(poolRules);
  const bad = rules.find((r) => r.reason);
  if (bad) return bad;
  const [ro, rn] = rules.map((r) => r.values);
  for (const name of new Set([...co.usedOutside, ...cn.usedOutside])) {
    if (!sameValue(ro[name], rn[name])) return { reason: `${POOL_RULES}'s ${name} changed, and ${POOL_CONFIG} uses it outside the unit list` };
  }
  const unitSet = (items, values) => {
    const dirs = poolFolders(items, values);
    if (!dirs) return null;
    const out = new Set();
    for (const [p, text] of files) {
      if (!dirs.some((d) => p.startsWith(`${d}/`) && POOL_FILE.test(p.slice(d.length + 1)))) continue;
      try {
        if (values.isUnitFile(p, text ?? '')) out.add(p);
      } catch {
        return null;
      }
    }
    return out;
  };
  const uo = unitSet(co.items, ro);
  const un = unitSet(cn.items, rn);
  if (!uo || !un) return { reason: `the unit list in ${POOL_CONFIG} cannot be worked out from ${POOL_RULES}` };
  const moved = new Set([...uo].filter((p) => !un.has(p)).concat([...un].filter((p) => !uo.has(p))));
  // literal paths: each one whose count in a list differs between the sides
  const count = (lits) => lits.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map());
  const [lo, ln] = [count(co.lits), count(cn.lits)];
  for (const l of new Set([...lo.keys(), ...ln.keys()])) if (lo.get(l) !== ln.get(l)) moved.add(l.split('\t')[1]);
  return { moved: [...moved].filter((p) => files.has(p)).sort() };
}

/**
 * PL-FINDING-116: is the change to package.json or package-lock.json only its version fields (the top-level version;
 * in the lock also packages[""].version)? False when either text is not JSON.
 */
export function versionOnlyChange(file, oldText, newText) {
  try {
    const strip = (text) => {
      const j = JSON.parse(text);
      if (j && typeof j === 'object') {
        delete j.version;
        if (file === 'package-lock.json' && j.packages?.['']) delete j.packages[''].version;
      }
      return JSON.stringify(j);
    };
    return strip(oldText) === strip(newText);
  } catch {
    // error-ignored: not JSON (or no text) is not a version-only change; the file stays FULL
    return false;
  }
}

/** The vitest test files (the config's include list), sorted; null when the list cannot be read. */
function testList(files) {
  const config = readConfig(files.get(POOL_CONFIG));
  if (!config) return null;
  const res = config.include.map(globToRegex);
  return [...files.keys()].filter((p) => res.some((r) => r.test(p))).sort();
}

/** A vitest glob (with ** , * and {a,b}) as a regular expression on a repo path. */
export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      // **/ matches zero or more folders
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i++;
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '{') {
      const e = glob.indexOf('}', i);
      re += '(?:' + glob.slice(i + 1, e).split(',').map(escapeRe).join('|') + ')';
      i = e;
    } else re += escapeRe(c);
  }
  return new RegExp('^' + re + '$');
}
const escapeRe = (s) => s.replace(/[.+?^$()|[\]\\]/g, '\\$&');

/** The base name of a repo path. */
const base = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
/** The area a file belongs to (plugin, bench, scripts or the root). */
const area = (p) => (p.includes('/') ? p.split('/')[0] : '');
/**
 * Words in a text (identifiers and command words like owner-log). A word that is part of a path (the folder
 * scripts/orchestrator/, cli/merge.mjs) is not a command word, so a word next to / or \ or before a file extension
 * does not count.
 */
/** File-name-like tokens in a text: name.ext, cut at / \ quotes and spaces. */
const namesIn = (text) => new Set(text.match(/[A-Za-z0-9_][A-Za-z0-9_.-]*\.[A-Za-z0-9]+/g) ?? []);

/**
 * The command words in a file's string literals: a string that is one word ([Q, 'merge'], q('start', id)), the word
 * after queue.mjs or ravenseat in a command line (`node ${Q} start A`, 'ravenseat merge --task A'), and, for a test (firstWord),
 * the first word of any string (a helper's run('start A') or a template part " start A").
 * `prose` (a source file's strings, TSP-7): "ravenseat merge" in a message ('Fix with ravenseat edit-many --file') tells
 * the user what to run and runs nothing, so the command line form counts only in a string that starts node.
 */
export function commandWords(strings, { firstWord = false, prose = false, single = true } = {}) {
  const out = new Set();
  for (const t of strings) {
    if (single && /^[a-z][\w-]*$/.test(t)) out.add(t);
    if (prose && !/^\s*["'`]?node(\.exe)?["'`]?\s/.test(t)) continue;
    for (const m of t.matchAll(/(?:queue\.mjs|ravenseat(?:\.mjs|\.cmd)?)["'`]?\s+([a-z][\w-]*)/g)) out.add(m[1]);
    if (firstWord) {
      const m = t.match(/^[\s"'`]*([a-z][\w-]*)/);
      if (m) out.add(m[1]);
    }
  }
  return out;
}

/** Does a string name queue.mjs or the router (a path or a command line)? */
const NAMES_CLI = /(^|[^\w.-])(queue\.mjs|ravenseat\.mjs|ravenseat\.cmd)(?![\w-])|bin['"`]?\s*[,/]\s*['"`]?ravenseat\b/;

/**
 * The command words a source file runs (TSP-7): the one-word string literals next to queue.mjs or the router in one
 * argument list or array: spawnSync(node, [fileURLToPath(new URL('./queue.mjs', ...)), 'finding', ...]) or
 * node(ROOT, QUEUE, 'cloud', 'done') with const QUEUE = 'queue.mjs'. A one-word string elsewhere in the file (an option
 * key, a status) runs nothing. Null when a list beside queue.mjs is spread in ([Q, ...args]): the words can then be
 * anywhere, so the caller takes every one-word string (as before).
 */
export function runWords(text) {
  const tokens = lex(text);
  const cliIds = new Set();
  const isCli = (t) => (t.t === 'str' || t.t === 'tpl' ? NAMES_CLI.test(t.v) : t.t === 'id' && cliIds.has(t.v));
  // A right-hand side names the CLI as a path only when the CLI token is not inside the arguments of a call other than
  // a path builder (path.join, resolve, fileURLToPath, new URL, String, ...). `const r = spawnSync(node, [Q, 'x'])`
  // made `r` a CLI name, then `const green = r.status === 0` and on through 200+ names in gates.mjs, until an unrelated
  // spread gave null and every one-word string became a command word (test audit 11.12: cli/merge.mjs picked 349 tests).
  const PATH_CALL = /path|url|file|join|resolve|normalize|relative|^String$|^require$/i;
  const namesCliAsPath = (rhs) => {
    const stack = [];
    for (let j = 0; j < rhs.length; j++) {
      const t = rhs[j];
      if (isP(t, '(')) {
        const callee = rhs[j - 1]?.t === 'id' ? rhs[j - 1].v : null;
        stack.push(callee == null || PATH_CALL.test(callee));
      } else if (isP(t, '[') || isP(t, '{')) stack.push(true);
      else if (isP(t, ')') || isP(t, ']') || isP(t, '}')) stack.pop();
      else if (isCli(t) && stack.every(Boolean)) return true;
    }
    return false;
  };
  // names defined from a string that names the CLI (to a fixpoint: const Q = path.join(HERE, QUEUE))
  for (let more = true; more; ) {
    more = false;
    for (let k = 0; k < tokens.length; k++) {
      const t = tokens[k];
      if (!(t.t === 'id' && DECL.has(t.v) && tokens[k + 1]?.t === 'id' && isP(tokens[k + 2], '='))) continue;
      const name = tokens[k + 1].v;
      if (cliIds.has(name)) continue;
      if (namesCliAsPath(tokens.slice(k + 3, exprEnd(tokens, k + 3, true)))) cliIds.add(name), (more = true);
    }
  }
  const words = new Set();
  for (let k = 0; k < tokens.length; k++) {
    if (!(isP(tokens[k], '(') || isP(tokens[k], '['))) continue;
    // the elements of this list, split at depth-0 commas, up to its closing bracket
    const els = [];
    let depth = 0;
    let start = k + 1;
    let i = k + 1;
    for (; i < tokens.length; i++) {
      const t = tokens[i];
      if (isP(t, '(') || isP(t, '[') || isP(t, '{')) depth++;
      else if (isP(t, ')') || isP(t, ']') || isP(t, '}')) {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && isP(t, ',')) (els.push(tokens.slice(start, i)), (start = i + 1));
    }
    els.push(tokens.slice(start, i));
    if (!els.some((el) => el.some(isCli))) continue;
    // PICK-GATEWAY-3: the command is the first argument after queue.mjs or the router. When that is a one-word string
    // literal ([Q, 'finding', ..., ...(x ? ['--project', p] : [])]), a spread after it holds arguments, never the
    // command, so it cannot give a command word (before, gates.mjs's flaky-finding spread made every one-word string in
    // it a command word: 'external' from modeOf(K) === 'external' gave an edge to cli/cloud.mjs and on to cli/merge.mjs).
    const cliAt = els.findIndex((el) => el.some(isCli));
    const next = els[cliAt + 1];
    const fixed = next?.length === 1 && next[0].t === 'str' && /^[a-z][\w-]*$/.test(next[0].v);
    for (const [ei, el] of els.entries()) {
      if (!(isP(el[0], '.') && isP(el[1], '.') && isP(el[2], '.'))) continue;
      if (fixed && ei > cliAt + 1) continue;
      // PLF-27: a spread of literal lists only (...(approved ? ['--approved'] : [])) is read, its words count; any other
      // spread ([Q, ...args]) can hold any word, so the caller takes every one-word string (null, as before)
      const lit = literalSpread(el.slice(3));
      if (!lit) return null;
      for (const w of lit) words.add(w);
    }
    for (const el of els) if (el.length === 1 && el[0].t === 'str' && /^[a-z][\w-]*$/.test(el[0].v)) words.add(el[0].v);
  }
  return words;
}

/**
 * PLF-27: the one-word strings of a spread made only of literal lists: `[...]` or `cond ? [...] : [...]` (in parentheses
 * or not), each list holding string literals only. Null for anything else (a name, a call, a template): its words cannot
 * be read. Before, kickstart.mjs's `[QUEUE_PATH, 'add', '--file', f, ...(approved ? ['--approved'] : [])]` made every
 * one-word string in the file a command word ('next' from `step.state !== 'next'`), which gave kickstart.mjs a false
 * edge to cli/run.mjs and through it hook-push-guard.mjs one to gates.mjs and prepare-track.mjs.
 */
function literalSpread(tokens) {
  let t = tokens;
  while (t.length >= 2 && isP(t[0], '(') && isP(t[t.length - 1], ')')) {
    // only strip parentheses that wrap the whole expression: (a) ? [x] : [y] is not one group
    let depth = 0;
    let whole = true;
    for (let i = 0; i < t.length - 1; i++) {
      if (isP(t[i], '(')) depth++;
      else if (isP(t[i], ')') && --depth === 0) {
        whole = false;
        break;
      }
    }
    if (!whole) break;
    t = t.slice(1, -1);
  }
  // the depth-0 ternary: `?` not followed by `.` (optional chaining), then its `:`
  let depth = 0;
  let q = -1;
  let colon = -1;
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    if (isP(x, '(') || isP(x, '[') || isP(x, '{')) depth++;
    else if (isP(x, ')') || isP(x, ']') || isP(x, '}')) depth--;
    else if (depth === 0 && q < 0 && isP(x, '?') && !isP(t[i + 1], '.') && !isP(t[i + 1], '?')) q = i;
    else if (depth === 0 && q >= 0 && isP(x, ':')) {
      colon = i;
      break;
    }
  }
  const branches = q < 0 ? [t] : colon < 0 ? null : [t.slice(q + 1, colon), t.slice(colon + 1)];
  if (!branches) return null;
  const words = new Set();
  for (const b of branches) {
    if (!(b.length >= 2 && isP(b[0], '[') && isP(b[b.length - 1], ']'))) return null;
    const inner = b.slice(1, -1);
    for (let i = 0; i < inner.length; i++) {
      const x = inner[i];
      if (i % 2 === 0 ? x.t !== 'str' : !isP(x, ',')) return null;
      if (x.t === 'str' && /^[a-z][\w-]*$/.test(x.v)) words.add(x.v);
    }
  }
  return words;
}

/**
 * The command map from queue.mjs's dispatch block: command word -> cli module paths. A branch that loads a module
 * without a literal command word is returned in `unmapped` (its module is then reached by every file that names
 * queue.mjs).
 */
export function commandMap(queueText) {
  const map = new Map();
  const unmapped = new Set();
  const start = queueText.search(/\bif \(command === /);
  if (start < 0) return { map, unmapped, ok: false };
  // A top-level `if (` starts a new chain: the step before the command branches (UPGRADE-AUTO-1) is no part of the first.
  const branches = queueText.slice(start).split(/\}\s*else\s+if\s*\(|\}\s*else\s*\{|^if\s*\(/m);
  for (const b of branches) {
    const lists = [...b.matchAll(/\[([^\]]*)\]\.includes\(command\)/g)].flatMap((m) => [...m[1].matchAll(/'([\w-]+)'/g)]);
    const words = [...b.matchAll(/command\s*===\s*'([\w-]+)'/g), ...lists].map((m) => m[1]);
    const mods = [...b.matchAll(/import\(\s*'\.\/(cli\/[\w-]+\.mjs)'\s*\)/g)].map((m) => `${ORCH}/${m[1]}`);
    for (const mod of mods) {
      if (!words.length) unmapped.add(mod);
      for (const w of words) {
        if (!map.has(w)) map.set(w, new Set());
        map.get(w).add(mod);
      }
    }
  }
  return { map, unmapped, ok: map.size > 0 };
}

/** The router's aliases (lib/cliHelp.js ALIASES): alias -> script name. */
function routerAliases(text) {
  const m = text?.match(/const ALIASES\s*=\s*\{([^}]*)\}/);
  const out = new Map();
  if (!m) return out;
  for (const x of m[1].matchAll(/([\w-]+)\s*:\s*'([\w-]+)'/g)) out.set(x[1], x[2]);
  return out;
}

// ---- The CLI's facades (TSP-7 rule 1) -------------------------------------------------------------------------
//
// cli/context.mjs loads about 30 lib modules and hands them out as names (TK = require('./lib/timeCost.js'), L =
// require('./lib/queueLogic.js')), and lib/queueLogic.js re-exports the logic/ modules. Followed as plain imports, every
// command module (and so every test that starts queue.mjs) depended on nearly every lib module: a one-file change in lib/
// picked 90 % of the suite (TOK-1, FR-42). Both facades are FULL files when they change themselves; otherwise a file that
// imports one depends only on the modules behind the names it uses: `import { TK, L } from './context.mjs'` and
// `L.validate(...)` give lib/timeCost.js and logic/validate.js. A name that is used whole (passed on, not `L.x`), or a
// binding this cannot read, gives every module of the facade (safety first). What context.mjs runs at load for every
// command (CONFIG = KK.config()) is not followed: those modules (queueConfig, projectRoot) are hubs (rule 2) with
// tests of their own.

/** The facades, in the order they wrap each other (context.mjs hands out queueLogic.js as L). */
const FACADES = [`${ORCH}/lib/queueLogic.js`, `${ORCH}/cli/context.mjs`];
const DECL = new Set(['const', 'let', 'var']);
const TOP_START = new Set(['export', 'const', 'let', 'var', 'function', 'class', 'import', 'async', 'module']);
/** Words after which a top-level keyword continues the statement (export async function, = async () =>, await import). */
const GLUE_WORDS = new Set(['export', 'async', 'default', 'await', 'return', 'new', 'typeof', 'void', 'yield']);

/** The top-level statements of a token list (depth 0 up to a ; or the next top-level keyword). */
function topStatements(tokens) {
  const out = [];
  let cur = [];
  let depth = 0;
  for (const t of tokens) {
    if (depth === 0 && cur.length && t.t === 'id' && TOP_START.has(t.v)) {
      // a new statement starts only after something that can end one (a name, a literal, or a closing bracket)
      const prev = cur[cur.length - 1];
      const ends = prev.t === 'punc' ? [')', ']', '}'].includes(prev.v) : !(prev.t === 'id' && GLUE_WORDS.has(prev.v));
      if (ends) (out.push(cur), (cur = []));
    }
    cur.push(t);
    if (isP(t, '(') || isP(t, '[') || isP(t, '{')) depth++;
    else if (isP(t, ')') || isP(t, ']') || isP(t, '}')) depth = Math.max(0, depth - 1);
    else if (depth === 0 && isP(t, ';')) (out.push(cur), (cur = []));
  }
  if (cur.length) out.push(cur);
  return out.filter((s) => s.length);
}

/** The names a declaration binds: `const X =`, `const { a, b: c } =`, `function f`, `class C`. Local names. */
function declNames(st) {
  let k = st[0]?.v === 'export' ? 1 : 0;
  if (st[k]?.v === 'async') k++;
  const t = st[k];
  if (!t || t.t !== 'id') return [];
  if ((t.v === 'function' || t.v === 'class') && st[k + 1]?.t === 'id') return [st[k + 1].v];
  if (!DECL.has(t.v)) return [];
  if (st[k + 1]?.t === 'id') return [st[k + 1].v];
  if (!isP(st[k + 1], '{')) return [];
  const out = [];
  for (let i = k + 2; i < st.length && !isP(st[i], '}'); i++) {
    // { a, b: c } binds a and c; a nested pattern is skipped (rare at the top level)
    if (st[i].t === 'id' && (isP(st[i + 1], ',') || isP(st[i + 1], '}') || isP(st[i + 1], '='))) out.push(st[i].v);
  }
  return out;
}

/** The names a span reads, each with the members read on it: name -> Set of members, or '*' when used whole. */
function usesIn(span) {
  const uses = new Map();
  for (let i = 0; i < span.length; i++) {
    const t = span[i];
    if (t.t !== 'id' || afterDot(span, i)) continue;
    const member = isP(span[i + 1], '.') && span[i + 2]?.t === 'id' ? span[i + 2].v : '*';
    const cur = uses.get(t.v);
    if (cur === '*') continue;
    if (member === '*') uses.set(t.v, '*');
    else (cur ?? uses.set(t.v, new Set()).get(t.v)).add(member);
  }
  return uses;
}

/** The literal require()/import() specifiers and `import ... from` sources in a span. */
function loadsIn(span) {
  const out = [];
  for (let i = 0; i < span.length; i++) {
    const t = span[i];
    if (t.t !== 'id') continue;
    if ((t.v === 'require' || t.v === 'import') && isP(span[i + 1], '(') && literal(span[i + 2])) out.push(span[i + 2].v);
    else if (t.v === 'from' && literal(span[i + 1])) out.push(span[i + 1].v);
  }
  return out;
}

/**
 * A facade's model: what each name it exports loads, through the other names it uses (to a fixpoint) and through an
 * inner facade's members. `member(name)` gives the repo modules behind one name, `all` every module it can hand out.
 * @param {string} file the facade's path; `text` its source; `inner` the model of a facade it wraps (or null)
 */
export function facadeModel(file, text, exists, inner = null) {
  const stmts = topStatements(lex(text));
  const byName = new Map(); // name -> { loads, uses }
  const exported = new Map(); // exported name -> local name
  for (const st of stmts) {
    const names = declNames(st);
    const info = { loads: loadsIn(st).flatMap((s) => resolve(file, s, exists)), uses: usesIn(st) };
    for (const n of names) {
      byName.set(n, info);
      if (st[0].v === 'export') exported.set(n, n);
    }
    // module.exports = { a, b: c } / export { a, b as c }
    if ((st[0].v === 'module' && st[2]?.v === 'exports') || (st[0].v === 'export' && isP(st[1], '{'))) {
      for (let i = 0; i < st.length; i++) {
        if (st[i].t !== 'id' || !(isP(st[i + 1], ',') || isP(st[i + 1], '}'))) continue;
        const local = st[i - 1]?.v === 'as' ? st[i - 2]?.v : isP(st[i - 1], ':') ? st[i].v : st[i].v;
        const name = st[i - 1]?.v === 'as' ? st[i].v : isP(st[i - 1], ':') ? st[i - 2]?.v : st[i].v;
        if (name && local) exported.set(name, local);
      }
    }
  }
  const memo = new Map();
  const innerFile = inner?.file;
  /** The modules a local name loads, with an inner facade resolved by the members read on it. */
  const local = (n, members = '*') => {
    const key = `${n}|${members === '*' ? '*' : [...members].sort().join(',')}`;
    if (memo.has(key)) return memo.get(key);
    memo.set(key, new Set()); // a cycle adds nothing
    const out = new Set();
    const info = byName.get(n);
    if (info) {
      for (const m of info.loads) {
        if (m === innerFile) for (const x of inner.expand(members)) out.add(x);
        else out.add(m);
      }
      for (const [u, ms] of info.uses) if (u !== n && byName.has(u)) for (const x of local(u, ms)) out.add(x);
    }
    memo.set(key, out);
    return out;
  };
  const member = (name) => (exported.has(name) || byName.has(name) ? local(exported.get(name) ?? name) : null);
  /** The modules behind the members read on a binding of the whole facade ('*': all of them). */
  const expand = (members) => {
    if (members === '*') return all;
    const out = new Set();
    for (const m of members) for (const x of member(m) ?? all) out.add(x);
    return out;
  };
  const all = new Set();
  for (const n of byName.keys()) for (const x of local(n)) all.add(x);
  return { file, member, expand, all, exported, local };
}

/**
 * What an importer of a facade loads through it: the modules behind the names it imports and the members it reads on
 * them. Null when the binding cannot be read (a name mention, a computed load): then every module of the facade.
 */
export function facadeUses(text, from, model, exists) {
  const tokens = lex(text);
  const stmts = topStatements(tokens);
  const bound = new Map(); // local name -> exported name ('*' for the whole facade)
  const hits = (spec) => resolve(from, spec, exists).includes(model.file);
  // every load of the facade must be a binding read here (an import statement or a declaration), else: all of it
  const total = loadsIn(tokens).filter(hits).length;
  if (!total) return null;
  let read = 0;
  // the binding statements themselves: `const L = require(...)` uses L whole only in the eyes of usesIn
  const binding = new Set();
  const imports = stmts.filter((st) => st[st[0]?.v === 'export' ? 1 : 0]?.v === 'import');
  for (const st of [...imports, ...stmtsInside(tokens)]) {
    const n = loadsIn(st).filter(hits).length;
    if (!n) continue;
    const k = st[0]?.v === 'export' ? 1 : 0;
    if (st[k]?.v === 'import' && !isP(st[k + 1], '(')) {
      read += n;
      for (const t of st) binding.add(t);
      // import X from / import * as X from / import { a, b as c } from
      for (let i = k + 1; i < st.length && st[i].v !== 'from'; i++) {
        const t = st[i];
        if (t.t !== 'id' || t.v === 'as' || t.v === 'type') continue;
        if (st[i - 1]?.v === 'as' && isP(st[i - 2], '*')) bound.set(t.v, '*');
        else if (st[i - 1]?.v === 'as') bound.set(t.v, st[i - 2].v);
        else if (st[i + 1]?.v === 'as') continue;
        else bound.set(t.v, isP(st[i - 1], '{') || isP(st[i - 1], ',') ? t.v : '*');
      }
    } else if (DECL.has(st[k]?.v)) {
      // const X = require('f') or const { a, b: c } = require('f'), and nothing after the call; any other form (a
      // function whose body loads it, require('f').x()) is not a binding read here. A TypeScript type after it
      // (require('f') as { a: ... } or as any) changes nothing that runs.
      const eq = st.findIndex((t) => isP(t, '='));
      const after = st[eq + 5];
      const ends = eq + 5 === st.length - (isP(st[st.length - 1], ';') ? 1 : 0) || (after?.t === 'id' && after.v === 'as');
      const plain = eq > 0 && st[eq + 1]?.v === 'require' && isP(st[eq + 2], '(') && hits(st[eq + 3]?.v ?? '') && isP(st[eq + 4], ')') && ends;
      if (!plain) continue;
      read += n;
      for (const t of st) binding.add(t);
      if (st[k + 1]?.t === 'id') bound.set(st[k + 1].v, '*');
      else for (const name of declNames(st)) {
        const i = st.findIndex((t, j) => t.v === name && j > k && j < eq && (isP(st[j + 1], ',') || isP(st[j + 1], '}') || isP(st[j + 1], '=')));
        bound.set(name, isP(st[i - 1], ':') ? st[i - 2].v : name);
      }
    }
  }
  if (read < total) return null;
  const out = new Set();
  const uses = usesIn(tokens.filter((t) => !binding.has(t)));
  for (const [n, name] of bound) {
    const ms = uses.get(n) ?? new Set();
    if (name === '*') for (const x of model.expand(ms)) out.add(x);
    else {
      const local = model.exported.get(name) ?? name;
      for (const x of model.local(local, ms === '*' ? '*' : ms.size ? ms : '*')) out.add(x);
    }
  }
  return out;
}

/** Declarations inside functions that load something (a require() in a function body): statements of their own. */
function stmtsInside(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!(tokens[i].t === 'id' && DECL.has(tokens[i].v))) continue;
    const e = exprEnd(tokens, i + 1, true);
    const st = tokens.slice(i, e);
    if (loadsIn(st).length) out.push(st);
  }
  return out;
}

/**
 * The pick.
 * changed: [{ path, status }] (status A, M, D or R; paths from the repo root with /). files: Map path -> text (null for a
 * file whose text is not needed, e.g. an image). Gives { mode: 'full' | 'some' | 'none', reason, tests, total, why }.
 * `why` maps each picked test to one short reason. before: Map path -> old text of the changed BEFORE_FILES
 * (TC-CONFIG-1: a pool move or a version bump is read from it; a file without its old text keeps the FULL rule).
 * `guards`: the changed guard tests (guardTests), which vitest does not run.
 */
export function selectTests(o) {
  return { ...pickTests(o), guards: guardTests(o.changed, o.files) };
}

/** A guard test: a node --test file outside vitest (npm run test:guards runs them all). */
const GUARD_TEST = /^tests\/guards\/[^/]+\.test\.mjs$/;

/** TEST-PICKER-SPEED-1: the changed guard tests that still exist: an edited one runs itself (runGuardTests). Pure. */
export function guardTests(changed, files) {
  return changed.filter((c) => c.status !== 'D' && GUARD_TEST.test(c.path) && files.has(c.path)).map((c) => c.path).sort();
}

/** The node arguments for guard tests, at most `width` files at once (TEST-WIDTH-1); null: Node's own count. Pure. */
export function guardTestArgs(files, { width, cores } = {}) {
  return ['--test', ...(width ? [`--test-concurrency=${guardFilesAtOnce({ cores, width })}`] : []), ...files];
}

/** Runs guard tests with node --test (as scripts/test-phases.mjs runGuards does) and gives the exit code. */
function runGuardTests(files) {
  const { hiddenWindowsEnv } = require('../plugin/scripts/orchestrator/lib/hideWindows.cjs');
  const args = guardTestArgs(files, { width: joinTestRun() });
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', windowsHide: true, env: hiddenWindowsEnv(process.env) });
  return r.status ?? 1;
}
const guardLine = (files) => `test:changed: ${files.length} guard test(s) with node --test: ${files.join(' ')}`;

function pickTests({ changed, files, before = new Map(), maxShare = FULL_SHARE, ...rest }) {
  // PL-FINDING-116: a version-only package.json or package-lock.json change picks nothing extra
  const bumped = changed.filter((c) => c.status === 'M' && before.has(c.path) && /^package(-lock)?\.json$/.test(c.path) && versionOnlyChange(c.path, before.get(c.path), files.get(c.path)));
  const left = changed.filter((c) => !bumped.includes(c));
  const bumpLine = bumped.length ? `${bumped.map((c) => c.path).join(' and ')}: only the version changed` : null;
  // TC-CONFIG-1: the config or the pool rule with its old text: a pool move picks the moved files and the consistency
  // tests; anything more is FULL. Without the old text (no git, a caller that gives none) the config stays FULL.
  const pools = left.filter((c) => c.path === POOL_CONFIG || c.path === POOL_RULES);
  const readable = pools.length && pools.every((c) => c.status === 'M' && before.has(c.path));
  const move = readable ? poolMove({ before, files }) : null;
  if (move?.reason) return full(move.reason, testList(files) ?? []);
  if (!move && !bumped.length) return graphPick({ changed, files, maxShare, ...rest });
  const all = testList(files);
  if (!all) return full('the include list in vitest.config.mjs cannot be read', []);
  if (!left.length) return { mode: 'none', reason: `${bumpLine}, so no test is affected`, tests: [], total: all.length, why: new Map() };
  // A pool move changes only which pool a test file runs in: the config and the pool rule pass it on to the tests that
  // load or name them directly (their own tests), not through every source that loads them (test-changed.mjs imports
  // the rule, and prepare-track.mjs imports test-changed.mjs; the test projects copy the config).
  const graphChanged = move ? left.filter((c) => c.path !== POOL_RULES && c.path !== POOL_CONFIG) : left;
  const r = graphChanged.length
    ? graphPick({ changed: graphChanged, files, maxShare, ...rest })
    : { mode: 'none', reason: null, tests: [], total: all.length, why: new Map() };
  if (r.mode === 'full') return r;
  if (!move) return { ...r, reason: `${bumpLine}; ${r.reason}` };
  const why = new Map(r.why);
  const exists = (p) => files.has(p);
  for (const { path: pool } of pools) {
    const poolName = pool.slice(pool.lastIndexOf('/') + 1);
    for (const t of all) {
      const text = files.get(t);
      if (why.has(t) || typeof text !== 'string') continue;
      const scan = scanCode(text);
      const loads = scan.specs.some((sp) => resolve(t, sp, exists).includes(pool));
      if (loads || scan.strings.some((s) => s.includes(poolName))) why.set(t, `depends on ${pool} directly`);
    }
  }
  for (const p of move.moved) if (!why.has(p)) why.set(p, 'moved between the unit and e2e pools');
  for (const [t, label] of Object.entries(CONSISTENCY_TESTS)) if (files.has(t) && !why.has(t)) why.set(t, `consistency: ${label} (a pool move)`);
  const base = (p) => p.slice(p.lastIndexOf('/') + 1);
  const shown = move.moved.slice(0, 10).map(base).join(', ') + (move.moved.length > 10 ? ` and ${move.moved.length - 10} more` : '');
  const moveLine = move.moved.length
    ? `${pools.map((c) => c.path).join(' and ')} only move ${move.moved.length} test files between the unit and e2e pools (${shown}), run with the consistency tests`
    : `${pools.map((c) => c.path).join(' and ')} move no test file between the unit and e2e pools, the consistency tests run`;
  const note = [bumpLine, moveLine, r.mode === 'none' ? null : r.reason].filter(Boolean).join('; ');
  return result([...why.keys()], all, why, note, maxShare);
}

function graphPick({ changed, files, maxShare = FULL_SHARE, hubShare = HUB_SHARE, hubMin = HUB_MIN, cache = null, gate = undefined }) {
  const all = [...files.keys()];
  // TC-CACHE-1: each file's scan once a run, from the scan cache when one is given (keyed by path and blob sha)
  const scans = new Map();
  const scanOf = (p, text) => {
    if (cache) return cache.scan(p, text);
    if (!scans.has(p)) scans.set(p, scanCode(text));
    return scans.get(p);
  };
  const config = readConfig(files.get('vitest.config.mjs'));
  if (!config) return full('the include list in vitest.config.mjs cannot be read', []);
  const includeRes = config.include.map(globToRegex);
  const isTest = (p) => includeRes.some((r) => r.test(p));
  const tests = all.filter(isTest).sort();
  // tests/ at the root (tests/guards: node --test files outside vitest) is test code too: read as a source, its
  // computed import() for the red-first seam gave a false FULL on every change it reached (test audit 11.12).
  const underTests = (p) => /(^|\/)__tests__\//.test(p) || /^tests\//.test(p);
  const isCode = (p) => CODE_EXT.test(p);
  const setupFiles = new Set(config.setupFiles.map((s) => s.replace(/^\.\//, '')));

  // 1. FULL by file (a --gate pick, maxShare 1, follows the graph for FULL_OUTSIDE_GATE)
  // PICK-QUICK-NOFULL-1 review L2: an explicit `gate` flag from the caller; a caller that passes none keeps the old
  // reading of maxShare 1.
  const gatePick = typeof gate === 'boolean' ? gate : maxShare >= 1;
  for (const c of changed) {
    if (FULL_FILES[c.path]) return full(`${FULL_FILES[c.path]} changed`, tests);
    if (!gatePick && FULL_OUTSIDE_GATE[c.path]) return full(`${FULL_OUTSIDE_GATE[c.path]} changed`, tests);
    if (setupFiles.has(c.path)) return full(`the setup file ${c.path} changed`, tests);
    if (unknownKind(c.path)) return full(`${c.path} changed, a file type the pick has no rule for (it cannot tell what it affects)`, tests);
  }
  const changedTests = changed.filter((c) => isTest(c.path) && c.status !== 'D').map((c) => c.path);
  const changedOther = changed.filter((c) => !isTest(c.path));
  if (!changedOther.length) {
    return result(changedTests, tests, new Map(changedTests.map((t) => [t, 'changed'])), 'only test files changed', maxShare);
  }

  // 2. The graph: deps.get(A) = set of B that A depends on.
  const byBase = new Map();
  for (const p of all) {
    const b = base(p);
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(p);
  }
  // Changed paths that no longer exist (deleted, the old side of a rename) can still be named.
  for (const c of changed) {
    if (!files.has(c.path)) {
      const b = base(c.path);
      if (!byBase.has(b)) byBase.set(b, []);
      byBase.get(b).push(c.path);
    }
  }
  const repoPaths = [...byBase.values()].flat(); // the changed paths that are gone too
  const exists = (p) => files.has(p);
  const deps = new Map();
  const dataDeps = new Map(); // data file -> the files it names (followed only for tests that read the data file)
  const addDataDep = (a, b) => {
    if (a === b) return;
    if (!dataDeps.has(a)) dataDeps.set(a, new Set());
    dataDeps.get(a).add(b);
  };
  const readDeps = new Map(); // source -> the files whose text it reads (not followed further)
  const addReadDep = (a, b) => {
    if (a === b) return;
    if (!readDeps.has(a)) readDeps.set(a, new Set());
    readDeps.get(a).add(b);
  };
  const addDep = (a, b) => {
    if (a === b) return;
    if (!deps.has(a)) deps.set(a, new Set());
    deps.get(a).add(b);
  };
  const computedIn = new Map(); // source file -> the loader word with a computed argument
  const treeReaderTests = new Set();
  const computedReaders = new Set(); // H10: tests and helpers with a computed import()/require(): they can load any file
  const markedButRepo = []; // TSTL-1: marked temp-only but one listing reaches the repo (still a reader, said in the pick)
  const unreasonedStops = []; // TSTL-2: a "stop at" marker without a reason (does nothing, said in the pick)
  const treeReaderSources = new Set();
  const runtimeOnlySources = new Set(); // TSTL-1: sources that list only run-time folders (listsOnlyRuntime)
  const codeOnlySources = new Set(); // TSTL-1: sources whose listings keep only code files (listsOnlyCode)
  const sourceStrings = new Map(); // folder-reading source -> its string literals
  const ownFolderReaders = new Map(); // source -> folder levels it lists (null: unknown), for listings from its own location
  // What a file's path expressions and read calls can reach (pathFacts), once a run: the docs rule and the read edges.
  const facts = new Map();
  const factsOf = (a) => {
    if (!facts.has(a)) facts.set(a, pathFacts(files.get(a) ?? '', a));
    return facts.get(a);
  };
  /** Can source a read the repo file target (readsDoc's rule: a path to it, a read call or a path expression)? */
  const readsFile = (a, target) => readsDoc(factsOf(a), files.get(a) ?? '', a, target, exists);

  const queueText = files.get(QUEUE);
  const cm = typeof queueText === 'string' ? commandMap(queueText) : { map: new Map(), unmapped: new Set(), ok: false };
  if (typeof queueText === 'string' && !cm.ok) return full('the dispatch block in queue.mjs cannot be read', tests);
  const aliases = routerAliases(files.get(CLI_HELP));
  // Top-level scripts the router can start by name: name -> path.
  const scripts = new Map();
  for (const p of all) {
    if (dirOf(p) === ORCH && p.endsWith('.mjs') && !base(p).startsWith('hook-')) scripts.set(base(p).slice(0, -4), p);
  }
  for (const [alias, name] of aliases) if (scripts.has(name)) scripts.set(alias, scripts.get(name));

  /**
   * The files a base name in a text can mean (TSP-7): every file with that name, unless each place the text names it
   * gives its folders ('./lib/clients/index.js', or path.join('plans', 'work.js'): `prev` is the string literal before a
   * bare name). Then only the files whose path ends with those folders. Before, './lib/store/index.js' in cli/run.mjs
   * meant every index.js in the repo, the Claude adapter's among them. When no file fits, all of them (safety first).
   * A relative path ('./tracks.mjs', '../lib/x.js') means the files it resolves to from `from` (any folder up, as an
   * import): before, './tracks.mjs' in cli/run.mjs also meant queue-board/data/tracks.mjs, and with it 268 tests.
   */
  const namedFiles = (n, t, prev, from) => {
    const all = byBase.get(n) ?? [];
    if (all.length < 2) return all;
    const out = new Set();
    for (const m of t.matchAll(new RegExp(`(?<![\\w.-])((?:[\\w.-]+[/\\\\])*)${escapeRe(n)}(?![\\w.-])`, 'g'))) {
      const spec = `${m[1].replace(/\\/g, '/')}${n}`;
      const rel = from && /^\.\.?\//.test(spec) ? resolve(from, spec, exists).filter((x) => base(x) === n) : [];
      if (rel.length) {
        for (const x of rel) out.add(x);
        continue;
      }
      let tail = m[1].replace(/\\/g, '/').split('/').filter((s) => s && s !== '.' && s !== '..').join('/');
      if (!tail && t === n && typeof prev === 'string' && /^[\w-]+$/.test(prev)) tail = prev;
      const fit = tail ? all.filter((x) => x === `${tail}/${n}` || x.endsWith(`/${tail}/${n}`)) : [];
      for (const x of fit.length ? fit : all) out.add(x);
    }
    return out.size ? [...out] : all;
  };

  /**
   * The edges a text gives through names: base names, queue.mjs and the router with their command words.
   * `prose`: the texts are one source file's (or json file's) string literals. A file named inside a sentence ("see
   * cli/merge.mjs", "the rules are in docs/queue.md") is a hint to the reader: nothing runs or reads it. So a string
   * counts only when it has no spaces (a path or an argument), or, for a code file, when it is a command line that
   * starts node (`node ${HERE}/gates.mjs --task X`).
   * `use`: what the source file can do with a name: { runs } (it starts processes) and { reads } (it reads files). A
   * source that does neither cannot depend on a code file by its name (a label like by: 'merge.mjs'), and only a source
   * that starts processes runs queue.mjs or the router with a command word.
   * `keep(name, target)`: for a file under __tests__, whether its name edge to target counts (TSTL-2: not a test file
   * named only in a comment, not a file its "stop at" marker names). Null keeps every edge.
   */
  const mentionEdges = (p, texts, wordSource, prose = false, use = { runs: true, reads: true }, runText = null, keep = null) => {
    // A data file (json, html, css, yml) runs nothing itself: what it names is followed only for a test that reads it
    // (see dataDeps below), not for a source that reads it as settings.
    // A source that reads files but starts no process reads what it names as text (cliHelp.js reads a script's head
    // comment): it depends on that file's text, not on what that file loads (addReadDep).
    let edge = !(isCode(p) || SHIM.test(p)) ? addDataDep : prose && !use.runs ? addReadDep : addDep;
    const names = new Map(); // name -> the files it can mean here
    texts.forEach((t, i) => {
      const isPath = !/\s/.test(t);
      const isNodeCommand = /(^|[\s"'`])node(\.exe)?[\s"']/.test(t);
      for (const n of namesIn(t)) {
        if (prose && !isPath && !(isNodeCommand && !DOC_EXT.test(n))) continue;
        const into = names.get(n) ?? names.set(n, new Set()).get(n);
        for (const target of namedFiles(n, t, prose ? texts[i - 1] : null, p)) into.add(target);
      }
    });
    // A code name that gives no edge here (neither runs nor reads) is dropped before keep, which can be costly (test
    // audit 11.12: keep ran on every name first).
    if (!use.runs && !use.reads) for (const n of [...names.keys()]) if (CODE_EXT.test(n)) names.delete(n);
    if (keep) {
      for (const [n, targets] of [...names]) {
        if (!targets.size) continue;
        for (const target of [...targets]) if (!keep(n, target)) targets.delete(target);
        if (!targets.size) names.delete(n);
      }
    }
    for (const [n, targets] of names) {
      if (!use.runs && !use.reads && CODE_EXT.test(n)) continue;
      for (const target of targets) edge(p, target);
    }
    if (!use.runs) return;
    const namesQueue = names.has('queue.mjs');
    const routerKept = !keep || !exists(ROUTER) || keep(base(ROUTER), ROUTER);
    const namesRouter =
      names.has('ravenseat.mjs') || names.has('ravenseat.cmd') || (routerKept && texts.some((t) => /bin['"`]?\s*[,/]\s*['"`]?ravenseat\b/.test(t)));
    if (!namesQueue && !namesRouter) return;
    // a cli module or script a "stop at" marker names is not followed through a command word either
    if (keep) {
      const inner = edge;
      edge = (a, target) => keep(base(target), target) && inner(a, target);
    }
    const words = new Set();
    // The command words: from string literals only, in the forms a command is given in (commandWords). A test's
    // titles and comments are full of words like "start", "next" and "show" that run nothing.
    // A source file's one-word strings count only next to queue.mjs or the router in one list (runWords, TSP-7).
    const near = prose && runText ? runWords(runText) : null;
    for (const w of commandWords(wordSource, { firstWord: !prose, prose, single: !near })) words.add(w);
    for (const w of near ?? []) words.add(w);
    if (exists(QUEUE)) edge(p, QUEUE);
    for (const w of words) for (const mod of cm.map.get(w) ?? []) edge(p, mod);
    for (const mod of cm.unmapped) edge(p, mod);
    if (namesRouter) {
      if (exists(ROUTER)) edge(p, ROUTER);
      for (const w of words) if (scripts.has(w)) edge(p, scripts.get(w));
    }
  };

  for (const p of all) {
    const text = files.get(p);
    if (typeof text !== 'string') continue;
    const inTests = underTests(p);
    if (isCode(p)) {
      const { specs, strings, computed, words, seamed } = scanOf(p, text);
      for (const s of specs) for (const target of resolve(p, s, exists)) addDep(p, target);
      for (const s of strings) {
        if (/^\.\.?\//.test(s)) for (const target of resolve(p, s.split(/[?#]/)[0], exists)) addDep(p, target);
      }
      if (inTests) {
        // tests and helpers: the whole text counts (a comment or a computed string may still name what it runs), except
        // TSTL-2: another test file named only in a comment ("as in queueAdopt.test.ts" runs no test), and the files
        // this file's "stop at" marker names (text it only judges)
        const stop = stopAt(text);
        if (stop.unreasoned) unreasonedStops.push(p);
        const inStrings = new Set(strings.flatMap((s) => [...namesIn(s)]));
        const stopped = (target) => stop.names.some((n) => (n.includes('/') ? target === n || target.endsWith(`/${n}`) : base(target) === n));
        const keep = (n, target) => !(isTest(target) && !inStrings.has(n)) && !stopped(target);
        mentionEdges(p, [text], words, false, undefined, null, keep);
        // TSTL-1: a listing counts only when it can list the repo (listsRepoFolders), not a temp folder the test made
        // TEST-PICKER-SPEED-1: a computed load whose file name is written out depends on the repo files with that path end
        // (a load, so a "stop at" marker never cuts it); a name no repo file has cannot be told
        const loaded = computed.length || seamed.length ? loadTails(text).map((tail) => (tail ? (byBase.get(base(tail)) ?? []).filter((x) => x === tail || x.endsWith(`/${tail}`)) : [])) : [];
        for (const targets of loaded) for (const target of targets) addDep(p, target);
        if ((computed.length || seamed.length) && (loaded.length < computed.length + seamed.length || loaded.some((targets) => !targets.length))) {
          // PICK-SEAM-1: the computed-load marker is for source files only; a marked test can still load any file
          treeReaderTests.add(p);
          computedReaders.add(p);
        } else if (listsFiles(text) && LOCATES_ITSELF.test(text) && listsRepoFolders(text)) {
          treeReaderTests.add(p);
          if (TEMP_ONLY_MARKER.test(text)) markedButRepo.push(p); // fail closed: the marker never hides a repo listing
        }
      } else {
        // the dispatch's own edges are the command map, not a dependency of queue.mjs on every cli module.
        // PICK-GATEWAY-3: the picker's own file depends only on what it imports (above): the files it names (the
        // consistency test list, gates.mjs in a message, command words) are data it hands to vitest or prints.
        // A source that reads files but starts no process (a read edge) depends on a named code file only when a read
        // call or a path expression can reach it (readsFile): a label (queueBoard.js's QUEUE_HOOKS names every
        // hook-*.mjs for a settings.json check) is not a read. A named data file (json, html) is kept as before: a
        // source that names one mostly reads it, through a table of names the path rule cannot follow.
        const use = { runs: runsProcesses(text, strings), reads: READS.test(text) };
        const readKeep = use.runs ? null : (n, target) => !CODE_EXT.test(target) || readsFile(p, target);
        if (p !== PICKER) mentionEdges(p, strings, words, true, use, text, readKeep);
        // TEST-PICK-2612: a computed load whose files can be told is a load of those files, in a source as in a test
        const loaded = computed.length ? followedLoads(text, p, computed.length, repoPaths) : new Set();
        if (!loaded) computedIn.set(p, computed[0]);
        for (const target of loaded ?? []) addDep(p, target);
        if (listsFiles(text) && LOCATES_ITSELF.test(text)) {
          treeReaderSources.add(p);
          if (listsOnlyRuntime(text)) runtimeOnlySources.add(p);
          if (listsOnlyCode(text)) codeOnlySources.add(p);
          sourceStrings.set(p, strings);
          const own = listsOwnFolder(text);
          if (own) ownFolderReaders.set(p, own.up);
        }
      }
    } else if (/\.json$/.test(p)) {
      // json: its string values, with the same rule as a source's strings (hooks.json's commands start node)
      const { strings } = scanOf(p, text);
      mentionEdges(p, strings, strings, true);
    } else if (DATA_EXT.test(p) || SHIM.test(p)) {
      // an html comment names nothing the page loads (TSP-7: "Served by scripts/orchestrator/queue-board.mjs" in the
      // board's index.html sent every change under the board server to the 60 tests that read the page)
      const t = /\.html?$/i.test(p) ? text.replace(/<!--[\s\S]*?-->/g, '') : text;
      mentionEdges(p, [t], [t]);
    }
  }
  if (deps.has(QUEUE)) for (const d of [...deps.get(QUEUE)]) if (d.startsWith(`${ORCH}/cli/`) && d !== `${ORCH}/cli/context.mjs`) deps.get(QUEUE).delete(d);

  // TSP-7 rule 1: a facade passes on only what each importer uses from it (facadeModel above). Its own edges are dropped
  // once its importers have theirs; its importers keep their edge to it, so a changed facade (FULL outside --gate,
  // FULL_OUTSIDE_GATE) still reaches every file that loads it.
  let inner = null;
  for (const f of FACADES) {
    const text = files.get(f);
    if (typeof text !== 'string') continue;
    const model = facadeModel(f, text, exists, inner);
    inner = model;
    for (const [a, bs] of [...deps]) {
      if (a === f || !bs.has(f)) continue;
      const t = files.get(a);
      const used = isCode(a) && typeof t === 'string' ? facadeUses(t, a, model, exists) : null;
      for (const m of used ?? model.all) addDep(a, m);
    }
  }
  for (const f of FACADES) if (typeof files.get(f) === 'string') deps.delete(f);

  // TSP-7 rule 2: hub modules (loaded, directly or not, by over hubShare of the source files) pass a change on only to the tests and
  // test helpers that import or name them directly, not to every source that loads them (see HUB_SHARE).
  const sources = all.filter((p) => isCode(p) && !underTests(p) && !isTest(p));
  const importers = transitiveImporters(sources, deps);
  const hubs = new Set([...importers].filter(([b, n]) => n > hubShare * sources.length && n >= hubMin && isCode(b)).map(([b]) => b));

  // Folder readers in the source: they depend on added/removed files and non-code files in their area.
  const listingChanges = changed.filter((c) => (c.status !== 'M' || !isCode(c.path)) && !isDoc(c.path));
  // Which folders: the reader's own folder and the one above it (readdirSync(HERE), path.resolve(__dirname, '..')), and
  // every folder whose name is a string or a path part in it (path.join(PLUGIN_ROOT, 'docs'), 'checks-catalog/rules').
  // An import path ('./lib/x.js') names a file to load, not a folder to list, so it does not count.
  for (const s of treeReaderSources) {
    const strings = (sourceStrings.get(s) ?? []).filter((t) => !/^\.\.?\//.test(t) && !CODE_EXT.test(t));
    const own = dirOf(s);
    for (const c of listingChanges) {
      if (area(c.path) !== area(s)) continue;
      // An added or removed code file changes only a listing of the code folders, which a source does with a path
      // from its own location (readdirSync(HERE)); a listing of a folder it was handed (a parameter, a runtime folder)
      // is about data, not about the repo's code.
      if (isCode(c.path) && !ownFolderReaders.has(s)) continue;
      // TSTL-1: a source whose every listing keeps only code files never sees a data file come or go.
      if (!isCode(c.path) && codeOnlySources.has(s)) continue;
      const d = dirOf(c.path);
      const up = ownFolderReaders.get(s);
      if (isCode(c.path) && up) {
        // the exact folders it lists: its own (0), the one above (1), ...
        if (up.some((n) => d === Array.from({ length: n }).reduce((x) => dirOf(x), own))) addDep(s, c.path);
        continue;
      }
      const named = d
        .split('/')
        .filter((x) => !GENERIC_DIRS.has(x))
        .some((x) => strings.some((t) => t === x || t.split(/[/\\]/).includes(x)));
      // TSTL-1: a source that lists only run-time folders (the user's project, a folder it was handed) reaches a
      // repo file only through a folder it names, not through its own or its parent folder.
      if (named || (!runtimeOnlySources.has(s) && (d === own || d === dirOf(own)))) addDep(s, c.path);
    }
  }

  // 3. Reverse closure from the changed files.
  const rev = new Map();
  for (const [a, bs] of deps) for (const b of bs) {
    if (!rev.has(b)) rev.set(b, new Set());
    rev.get(b).add(a);
  }
  const reason = new Map(); // affected file -> the changed file it reaches
  const queue = [];
  const parent = new Map(); // affected file -> the file it depends on one step closer to the change (for the reason)
  // Docs (md, images) outside plugin/scripts are not followed through the source (the owner's rule: a docs change
  // affects only the tests that read docs, below). Everything else starts the walk.
  const changedDocs = changedOther.filter((c) => isDoc(c.path)).map((c) => c.path);
  for (const c of changedOther) {
    if (isDoc(c.path)) continue;
    reason.set(c.path, c.path);
    queue.push(c.path);
  }
  // A source that reads a changed file's text is affected (and then everything that loads it), but reading a file
  // that is only affected through its own imports changes nothing for the reader.
  const changedSet = new Set(changedOther.filter((c) => !isDoc(c.path)).map((c) => c.path));
  for (const [a, bs] of readDeps) {
    if (reason.has(a)) continue;
    // a file it also loads is followed through the load (and the hub rule), not as text (TSP-7: require('./x.js') is
    // both a load and a name)
    const hit = [...bs].find((b) => changedSet.has(b) && !deps.get(a)?.has(b));
    if (hit) {
      reason.set(a, hit);
      parent.set(a, hit);
      queue.push(a);
    }
  }
  /**
   * Does t load h (import it, or name it in a string literal: it runs it)? A name in a comment loads nothing; for a
   * test file h that is the only way a change passes through it ("as in queueAdopt.test.ts" runs no test).
   */
  const loads = (t, h) => {
    const text = files.get(t);
    if (typeof text !== 'string' || !isCode(t)) return true;
    const { specs, strings } = scanOf(t, text);
    return specs.some((s) => resolve(t, s, exists).includes(h)) || strings.some((s) => namesIn(s).has(base(h)));
  };
  const stoppedAt = new Set(); // hubs whose source dependents were not followed (named in one line of the output)
  while (queue.length) {
    const x = queue.shift();
    for (const a of rev.get(x) ?? []) {
      if (hubs.has(x) && !underTests(a)) {
        stoppedAt.add(x);
        continue;
      }
      // TSP-7: a test file passes a change on only to a file that loads it, not to one that names it in a comment
      if (isTest(x) && !reason.has(a) && !loads(a, x)) continue;
      // PICK-GATEWAY-3: a test file is a leaf for the source. A source that names or runs a test file (a list of
      // tests to run) does not take on what that test loads: package.json -> test-phases.mjs -> test-changed.mjs ->
      // redteam/docs.test.ts -> redteam/project.ts -> cli/merge.mjs picked 18-39 tests on most merges.
      if (isTest(x) && !underTests(a) && !isTest(a)) continue;
      if (!reason.has(a)) {
        reason.set(a, reason.get(x));
        parent.set(a, x);
        queue.push(a);
      }
    }
  }
  /** The chain from an affected file to the change, short names: "a -> b -> changed". */
  const chain = (p) => {
    const out = [];
    for (let x = parent.get(p); x; x = parent.get(x)) out.push(process.env.TC_DEBUG ? x : base(x));
    return out.join(' -> ');
  };
  // A data file that names an affected file (hooks.json names the hook scripts) affects the tests and helpers that read
  // it directly, and the tests that use those helpers; a source that reads it as settings is not affected through it.
  const viaData = new Map(); // test or helper -> the data file it reads that names an affected file
  for (const [d, named] of dataDeps) {
    const hit = [...named].find((x) => reason.has(x));
    if (!hit) continue;
    for (const a of rev.get(d) ?? []) if (underTests(a) && !reason.has(a) && !viaData.has(a)) viaData.set(a, `${base(d)} names ${base(hit)}`);
  }
  // A changed doc: the tests and helpers that name it and have a path that can land on the repo's file (readsDoc: a
  // README.md written into a temp repo, or a fixture folder's docs/x.md, is the test's own file). Not code: as before.
  const codeText = (a) => isCode(a) && typeof files.get(a) === 'string';
  for (const d of changedDocs) {
    for (const a of rev.get(d) ?? []) {
      if (!underTests(a) || reason.has(a) || viaData.has(a)) continue;
      if (codeText(a) && !readsDoc(factsOf(a), files.get(a), a, d, exists)) continue;
      viaData.set(a, `reads ${d}`);
    }
  }
  // A helper passes this on to everything that depends on it. A test file passes it on only to a file that imports it or
  // names it in a string (runs it): "as in queueFocusB18.test.ts" in a comment loads nothing (loads, above).
  for (const [h, why] of [...viaData]) {
    const users = isTest(h) ? [...(rev.get(h) ?? [])].filter((t) => loads(t, h)) : [h];
    for (const u of users) for (const t of u === h ? dependents(h, rev) : [u, ...dependents(u, rev)]) if (!viaData.has(t)) viaData.set(t, `uses ${base(h)}: ${why}`);
  }

  // A computed import()/require() in an affected source file: it can load anything.
  for (const [p, word] of computedIn) {
    if (!reason.has(p)) continue;
    const text = files.get(p) ?? '';
    const hint = unreasonedSeam(text)
      ? '; its "test-pick: computed load of" marker needs a what and a (reason)'
      : seamLines(text).size
        ? '; a "test-pick: computed load of" marker covers only a bare run-time value on its line or the next (no call, literal, __dirname or path.join/resolve, and not a name assigned from one)'
        : '';
    return full(`${p} has a ${word}() with a computed argument (cannot be followed${hint})`, tests);
  }

  const why = new Map();
  for (const t of changedTests) why.set(t, 'changed');
  for (const t of tests) if (!why.has(t) && reason.has(t)) why.set(t, `depends on ${reason.get(t)}: ${chain(t)}`);
  for (const [t, w] of viaData) if (isTest(t) && !why.has(t)) why.set(t, `reads data: ${w}`);
  // A folder reader is picked for every change, except a docs-only one: then only when it can list a changed doc's folder
  // (listsDocFolder: a listing of the orchestrator's own folder never reaches plugin/docs).
  const onlyDocs = changedOther.every((c) => isDoc(c.path));
  const docStatus = new Map(changedOther.map((c) => [c.path, c.status]));
  // H10: for a change with code, a reader fits only when a changed file lies in a folder it reads (readerReach); one
  // whose folder cannot be told, or with a computed import()/require(), fits as before and is counted (unknownReaders).
  const unknownReaders = new Set();
  const reach = (h) => {
    if (!codeText(h) || computedReaders.has(h)) return 'unknown';
    return readerReach(factsOf(h), changed);
  };
  const readerFits = (h) => {
    if (onlyDocs) return !codeText(h) || changedDocs.some((d) => listsDocFolder(factsOf(h), d, docStatus.get(d)));
    const r = reach(h);
    if (r === 'unknown') unknownReaders.add(h);
    return r !== 'no';
  };
  const readerWhy = (h, text) => (unknownReaders.has(h) ? `${text} (the folder cannot be told)` : text);
  for (const t of treeReaderTests) if (isTest(t) && !why.has(t) && readerFits(t)) why.set(t, readerWhy(t, 'reads folders of the repo'));
  // A helper under __tests__ that reads folders passes that on to the tests that import it.
  for (const h of treeReaderTests) {
    if (isTest(h) || !readerFits(h)) continue;
    for (const t of dependents(h, rev)) {
      if (!isTest(t) || why.has(t)) continue;
      why.set(t, readerWhy(h, `uses ${base(h)}, which reads folders`));
      if (unknownReaders.has(h)) unknownReaders.add(t);
    }
  }
  // Non-code files (and files under __tests__ that are not tests): tests that name one of their folders. For a doc the
  // test must also have a path that can reach that folder (readsDocFolder): 'docs' is a common fixture folder name.
  for (const c of changedOther) {
    if (isCode(c.path) && !underTests(c.path)) continue;
    const parts = dirOf(c.path).split('/');
    const from = underTests(c.path) ? parts.lastIndexOf('__tests__') + 1 : 1;
    const dirs = parts.slice(from).filter((d) => !GENERIC_DIRS.has(d));
    if (!dirs.length) continue;
    const re = new RegExp(`(['"\`/])(${dirs.map(escapeRe).join('|')})(['"\`/])`);
    for (const t of tests) {
      if (why.has(t) || !re.test(files.get(t) ?? '')) continue;
      // TEST-PICKER-SPEED-1: 'guards' is a common word too, so the same rule for a guard test (GUARD_TEST)
      if ((isDoc(c.path) || GUARD_TEST.test(c.path)) && codeText(t) && !readsDocFolder(factsOf(t), files.get(t), c.path)) continue;
      why.set(t, `names the folder of ${c.path}`);
    }
  }
  const r = result([...why.keys()], tests, why, onlyDocs ? 'docs only: no code affected, running the tests that read these files' : null, maxShare);
  r.hubs = [...stoppedAt].sort();
  r.markedButRepo = markedButRepo.sort();
  // H10: the picked folder readers (tests) whose folder cannot be told, kept as before
  r.unknownReaders = [...unknownReaders].filter((t) => isTest(t) && why.get(t)?.endsWith('(the folder cannot be told)')).sort();
  r.unreasonedStops = unreasonedStops.sort();
  // PICK-PRICE-1: the full chain of each "depends on" pick, for the gate log's reason kind (reasonKind).
  r.chains = new Map();
  for (const t of r.tests) {
    if (!why.get(t)?.startsWith('depends on')) continue;
    const out = [];
    for (let x = parent.get(t); x; x = parent.get(x)) out.push(x);
    r.chains.set(t, out);
  }
  return r;
}

/**
 * TSP-7b: for each file a source loads, how many sources load it directly or through other sources (the hub count,
 * see HUB_SHARE). One walk per loaded file over the source-to-source reverse edges; a few hundred sources, so cheap.
 */
export function transitiveImporters(sources, deps) {
  const isSource = new Set(sources);
  const rev = new Map();
  for (const s of sources) for (const b of deps.get(s) ?? []) {
    if (!rev.has(b)) rev.set(b, []);
    rev.get(b).push(s);
  }
  const out = new Map();
  for (const b of rev.keys()) {
    const seen = new Set([b]);
    const stack = [b];
    while (stack.length) for (const a of rev.get(stack.pop()) ?? []) if (!seen.has(a)) seen.add(a), stack.push(a);
    seen.delete(b);
    let n = 0;
    for (const a of seen) if (isSource.has(a)) n++;
    out.set(b, n);
  }
  return out;
}

/** Every file that depends (transitively) on h: one walk over the reverse edges. */
function dependents(h, rev) {
  const seen = new Set([h]);
  const stack = [h];
  while (stack.length) {
    for (const a of rev.get(stack.pop()) ?? []) if (!seen.has(a)) seen.add(a), stack.push(a);
  }
  seen.delete(h);
  return seen;
}

/**
 * The repo files a relative specifier can mean: tried from the file's folder and each folder above it (see the head),
 * each with the usual extensions. Bare specifiers (node:fs, vitest) give nothing.
 */
function resolve(from, spec, exists) {
  if (!/^\.\.?\//.test(spec)) return [];
  const out = [];
  let dir = dirOf(from);
  for (;;) {
    const joined = path.posix.normalize(path.posix.join(dir || '.', spec));
    if (!joined.startsWith('..')) {
      for (const ext of RESOLVE_EXT) {
        if (exists(joined + ext)) {
          out.push(joined + ext);
          break;
        }
      }
    }
    if (!dir) break;
    dir = dirOf(dir);
  }
  return out;
}

function full(reason, tests) {
  return { mode: 'full', reason, tests: tests ?? [], total: tests?.length ?? 0, why: new Map() };
}

function result(picked, tests, why, note, maxShare = FULL_SHARE) {
  const sorted = [...new Set(picked)].sort();
  if (tests.length && sorted.length > maxShare * tests.length) {
    return full(`the pick is ${sorted.length} of ${tests.length} test files (over ${Math.round(maxShare * 100)} %)`, tests);
  }
  if (!sorted.length) return { mode: 'none', reason: note ?? 'no test file is affected', tests: [], total: tests.length, why };
  return { mode: 'some', reason: note ?? summary(why), tests: sorted, total: tests.length, why };
}

/** One short "why" for the headline: the counts per kind of reason. */
function summary(why) {
  const kinds = new Map();
  for (const r of why.values()) {
    const k = r === 'changed' ? 'changed' : r.startsWith('depends on') ? 'reach a changed file' : r.startsWith('names the folder') ? 'name a changed folder' : 'read folders';
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  return [...kinds].map(([k, v]) => `${v} ${k}`).join(', ');
}

// ---- The command ---------------------------------------------------------------------------------------------

/**
 * DRIVE-CASE-1 (FR-82): on Windows a lower-case drive letter (c:\prosjekter\... after a worktree switch) made vitest
 * load itself twice under two spellings of one path and fail every file with "Vitest failed to find the runner".
 * Gives the path with an upper-case drive letter on win32, unchanged elsewhere (and when it has no drive letter).
 */
export function upperDrive(p, platform = process.platform) {
  if (platform !== 'win32' || typeof p !== 'string') return p;
  return /^[a-z]:/.test(p) ? p[0].toUpperCase() + p.slice(1) : p;
}

const ROOT = upperDrive(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));

/** The package name of Ravenseat's own repository (its root package.json). */
export const DEV_REPO_NAME = 'ravenseat';

/**
 * DEVTEST-ISOLATE-1 (owner 12.12): this script, scripts/test-phases.mjs and vitest.config.mjs are Ravenseat's own dev
 * test suite, never part of the plugin. A copy in another project (an agent setting up that project's tests) must not
 * run it. Gives null in Ravenseat's repo (the package.json two levels up from the script is named `ravenseat`), else
 * one line that says why it refuses. `script` is the name in the line. Pure apart from reading that package.json.
 */
export function devRepoRefusal(root = ROOT, script = 'test-changed') {
  let name = null;
  try {
    name = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name ?? null;
  } catch {
    // error-ignored: no or broken package.json is not Ravenseat's repo, refused below
  }
  if (name === DEV_REPO_NAME) return null;
  return `${script}: refused: this is Ravenseat's own dev test script and runs only in the Ravenseat repository (package.json name "${DEV_REPO_NAME}", found ${name ? `"${name}"` : 'none'}); it is not part of the plugin, so use your project's own test command.`;
}

function git(args) {
  // core.quotepath=off: a path with non-ASCII characters comes as written, not quoted and octal-escaped.
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return r.status === 0 ? r.stdout : null;
}

/** Parses `git diff --name-status` output (renames give both sides: the old one as D, the new one as A). */
export function parseNameStatus(out) {
  const rows = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [st, a, b] = line.split('\t');
    if (st.startsWith('R') || st.startsWith('C')) {
      if (st.startsWith('R')) rows.push({ path: a, status: 'D' });
      rows.push({ path: b, status: 'A' });
    } else rows.push({ path: a, status: st[0] === 'A' || st[0] === 'D' ? st[0] : 'M' });
  }
  return rows;
}

/** The changed files against ref: committed since the merge base, plus uncommitted (tracked and new). Null on error. */
function changedFiles(ref) {
  const committed = git(['diff', '--name-status', '-M', `${ref}...HEAD`]);
  const uncommitted = git(['diff', '--name-status', '-M', 'HEAD']);
  const untracked = git(['ls-files', '--others', '--exclude-standard']);
  if (committed === null || uncommitted === null || untracked === null) return null;
  const byPath = new Map();
  for (const r of [...parseNameStatus(committed), ...parseNameStatus(uncommitted)]) byPath.set(r.path, r);
  for (const p of untracked.split('\n').filter(Boolean)) byPath.set(p, { path: p, status: 'A' });
  return [...byPath.values()];
}

/**
 * TC-CONFIG-1: the old text (at the fork point with `ref`) of each changed BEFORE_FILES file, for selectTests. A file
 * git cannot give is left out, so the pick keeps its FULL rule for it.
 */
function beforeTexts(ref, changed) {
  const out = new Map();
  const want = changed.filter((c) => c.status === 'M' && BEFORE_FILES.includes(c.path));
  if (!want.length) return out;
  const forkPoint = git(['merge-base', ref, 'HEAD'])?.trim();
  if (!forkPoint) return out;
  for (const c of want) {
    const text = git(['show', `${forkPoint}:${c.path}`]);
    if (text !== null) out.set(c.path, text);
  }
  return out;
}

/** The repo's files (tracked and new, not ignored) with the text of the ones the pick reads. */
function repoFiles() {
  const listed = git(['ls-files', '--cached', '--others', '--exclude-standard']);
  if (listed === null) return null;
  const files = new Map();
  for (const p of new Set(listed.split('\n').filter(Boolean))) {
    const abs = path.join(ROOT, p);
    if (!fs.existsSync(abs)) continue; // deleted in the work tree, not yet committed
    const wanted = CODE_EXT.test(p) || DATA_EXT.test(p) || SHIM.test(p);
    let text = null;
    if (wanted) {
      try {
        const st = fs.statSync(abs);
        if (st.isFile() && st.size < 2 * 1024 * 1024) text = fs.readFileSync(abs, 'utf8');
      } catch {
        // error-ignored: an unreadable file is kept without text (it can still be named)
      }
    }
    files.set(p, text);
  }
  return files;
}

/**
 * TC-CACHE-1: the scan cache file, in the git common dir (shared by the main checkout and every worktree, never
 * tracked). Null when git cannot tell, or with RAVENSEAT_TEST_PICK_CACHE=off (then every file is parsed).
 */
function scanCacheFile() {
  if (/^(off|0|false|no)$/i.test(process.env.RAVENSEAT_TEST_PICK_CACHE ?? '')) return null;
  const dir = String(git(['rev-parse', '--path-format=absolute', '--git-common-dir']) ?? '').trim();
  return dir ? scanCacheFileIn(dir, ownSalt()) : null;
}

/** Scan cache files kept in the folder: the current script version's and the most recently used other one. */
const SCAN_CACHE_KEEP = 2;
const SCAN_CACHE_NAME = /^test-pick-scan(-[0-9a-z]{1,8})?\.json$/;
/** A temp file a failed saveScanCache left behind (`<file>.<pid>.<ms>.tmp`). */
const SCAN_CACHE_TMP = /^test-pick-scan(-[0-9a-z]{1,8})?\.json\.\d+\.\d+\.tmp$/;
/**
 * cicd-RV4 (SCAN-SALT-1 review): a cache file (or temp file) used within this many ms is never pruned, so three or
 * more script versions in use at once (main plus two old worktrees) no longer evict each other's cache on every run,
 * and a run never deletes a file another run is reading or writing right now.
 */
export const SCAN_CACHE_GRACE_MS = 10 * 60_000;

/**
 * SCAN-SALT-1: the scan cache file for one script version (`salt`), in the git common dir `dir`. Each version has its
 * own file (the first 8 characters of the salt in the name), so a run from an older worktree, with another
 * test-changed.mjs, no longer rewrites the file the run on main reads (which then parsed every file again).
 */
export function scanCacheFileIn(dir, salt) {
  const tag = String(salt).toLowerCase().replace(/[^0-9a-z]/g, '').slice(0, 8) || 'none';
  return path.join(dir, 'ravenseat', `test-pick-scan-${tag}.json`);
}

/**
 * SCAN-SALT-1: keeps the newest SCAN_CACHE_KEEP scan cache files next to `file` (the current one always, touched so
 * that a run with only hits counts as recent use) and deletes the rest, the old unsalted test-pick-scan.json too.
 * A file used within `graceMs` is kept even past `keep`, and leftover temp files older than that are deleted.
 * Never throws: the cache is an optimization.
 */
export function pruneScanCaches(file, keep = SCAN_CACHE_KEEP, { graceMs = SCAN_CACHE_GRACE_MS, now = Date.now() } = {}) {
  const dir = path.dirname(file);
  const own = path.basename(file);
  let names;
  let tmps;
  try {
    const all = fs.readdirSync(dir);
    names = all.filter((n) => SCAN_CACHE_NAME.test(n));
    tmps = all.filter((n) => SCAN_CACHE_TMP.test(n));
  } catch {
    return; // error-ignored: no cache folder yet: nothing to prune
  }
  if (names.includes(own)) {
    try {
      const now = new Date();
      fs.utimesSync(file, now, now);
    } catch {
      // error-ignored: an untouched current file is still kept by this run; only its age is older
    }
  }
  const mtime = (n) => {
    try {
      return fs.statSync(path.join(dir, n)).mtimeMs;
    } catch {
      return 0; // error-ignored: gone since the listing: sorts last, its removal below is a no-op
    }
  };
  const others = names
    .filter((n) => n !== own && n !== 'test-pick-scan.json')
    .map((n) => ({ n, t: mtime(n) }))
    .sort((a, b) => b.t - a.t)
    .map((x) => x.n);
  const stale = (n) => now - mtime(n) > graceMs; // a gone file (mtime 0) is stale; its removal is a no-op
  const drop = [
    ...others.slice(Math.max(0, keep - 1)).filter(stale),
    ...names.filter((n) => n === 'test-pick-scan.json'),
    ...tmps.filter(stale),
  ];
  for (const n of drop) {
    try {
      fs.rmSync(path.join(dir, n), { force: true });
    } catch {
      // error-ignored: another run may hold or have removed it; the next prune tries again
    }
  }
}

/** The cache salt: this script's own text (the lexer lives here), so a change to it parses everything again. */
function ownSalt() {
  try {
    // PICK-TRIM-1: the scan is made by codeScanner.mjs, so its text is part of the salt (a scanner change parses again)
    const own = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
    return blobSha(own + fs.readFileSync(fileURLToPath(new URL('./codeScanner.mjs', import.meta.url)), 'utf8'));
  } catch {
    // error-ignored: no salt that can match: every entry is parsed again
    return `unreadable-${Date.now()}`;
  }
}

/** Is the repo `git` runs in a linked worktree? true/false, or null when git cannot tell. */
function linkedWorktree(git) {
  const out = git(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
  const [dir, common] = String(out ?? '').split(/\r?\n/).map((s) => s.trim());
  if (out == null || !dir || !common) return null;
  return path.resolve(dir) !== path.resolve(common);
}

// GATE-LOG-1 (FR-75): a run in a track worktree, a receive's gate run on a delivered tip included, wrote its row to
// that worktree's own test-runs.jsonl, so the main tree's log missed it. The row now goes to the main tree's log (the
// folder the git common dir sits in), with the task id, wherever the run is. RAVENSEAT_TEST_RUNS_LOG still names
// another file (tests).

const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;

/** The main tree's folder from the absolute git common dir (`<main>/.git`); null when it is not a `.git` folder. */
export function mainTreeRoot(commonDir) {
  const dir = String(commonDir ?? '').trim();
  if (!dir || path.basename(dir).toLowerCase() !== '.git') return null;
  return upperDrive(path.dirname(path.resolve(dir)));
}

/**
 * The task id of a run: RAVENSEAT_TASK_ID (the track launcher sets it), else the current branch `<prefix><id>`, else
 * (a detached HEAD, as in a clean gate copy) the one branch `<prefix><id>` that points at HEAD. Null when none fits.
 * `git` takes an argument list and gives stdout or null.
 */
export function taskIdFor({ git, env = process.env, prefix = 'queue/' }) {
  const given = String(env.RAVENSEAT_TASK_ID ?? '').trim();
  if (TASK_ID_RE.test(given)) return given;
  if (typeof prefix !== 'string' || !prefix) return null;
  const strip = (b) => (b.startsWith(prefix) && TASK_ID_RE.test(b.slice(prefix.length)) ? b.slice(prefix.length) : null);
  const branch = String(git(['symbolic-ref', '--quiet', '--short', 'HEAD']) ?? '').trim();
  if (branch) return strip(branch);
  const out = git(['for-each-ref', '--points-at', 'HEAD', '--format=%(refname:short)', `refs/heads/${prefix}`]);
  const ids = [...new Set(String(out ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map(strip).filter(Boolean))];
  return ids.length === 1 ? ids[0] : null;
}

/** branchPrefix from the repo's queue.config.json, default `queue/`. */
function branchPrefix() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(ROOT, 'queue.config.json'), 'utf8'))?.branchPrefix;
    return typeof p === 'string' && p ? p : 'queue/';
  } catch {
    // error-ignored: no config means the default prefix
    return 'queue/';
  }
}

let logRootMemo = null;
/** The folder whose test run log this run writes and reads: the main tree, or ROOT when git cannot tell. */
function logRoot() {
  if (logRootMemo) return logRootMemo;
  logRootMemo = mainTreeRoot(git(['rev-parse', '--path-format=absolute', '--git-common-dir'])) ?? ROOT;
  return logRootMemo;
}

/**
 * Where a --gate run stands (GT-1 items 3 and 4). `git` takes an argument list and gives stdout or null; `cfg` is the
 * config ({ baseBranch, remote }) or a function giving it (read only for a run by hand without a base).
 * @returns {{ base: string|null, run: 'own'|'evidence'|null, byHand: boolean, linked: boolean|null, note: string|null,
 *   reason: string|null }}  `note`: the line naming a base worked out by hand; `reason`: why FULL when base is null
 */
export function gateContext({ git, env = process.env, cfg }) {
  const kind = env[TD.GATE_RUN_ENV];
  const run = kind === 'own' || kind === 'evidence' ? kind : null;
  const given = String(env.QUEUE_GATE_BASE ?? '').trim() || null;
  const ctx = { base: given, run, byHand: !run && !given, linked: null, note: null, reason: null };
  // From gates.mjs: its answer stands (no base there means no own commits), never a second guess here.
  if (run) {
    if (!given) ctx.reason = 'no gate base (QUEUE_GATE_BASE) from gates.mjs: no own commits to compare';
    return ctx;
  }
  ctx.linked = linkedWorktree(git);
  if (given) return ctx;
  if (ctx.linked === null) {
    ctx.reason = 'no gate base (QUEUE_GATE_BASE), and git cannot tell whether this is a linked worktree';
    return ctx;
  }
  if (!ctx.linked) {
    ctx.reason = 'no gate base (QUEUE_GATE_BASE): the main checkout has no own commits to compare';
    return ctx;
  }
  let c = null;
  try {
    c = typeof cfg === 'function' ? cfg() : cfg;
  } catch {
    c = null;
  }
  const baseBranch = c?.baseBranch;
  if (!baseBranch) {
    ctx.reason = 'no gate base (QUEUE_GATE_BASE), and the config gives no base branch';
    return ctx;
  }
  const head = String(git(['rev-parse', 'HEAD']) ?? '').trim() || null;
  const base = TD.gateBase({ git: (...a) => git(a), head, baseBranch, remote: c.remote ?? null });
  if (!base) {
    ctx.reason = `no gate base (QUEUE_GATE_BASE): no own commits against ${baseBranch}, or git cannot find the fork point`;
    return ctx;
  }
  ctx.base = base;
  ctx.note = `test:changed: no QUEUE_GATE_BASE (a run by hand): the base is the fork point ${base.slice(0, 12)} of HEAD against ${baseBranch}, the one gates.mjs would give`;
  return ctx;
}

/**
 * The default ref of a run without one (DP-2, incident 05.12: with 169 unpushed commits, origin/main picked most of the
 * suite): the newest first-parent ancestor of HEAD with a trusted green full gate run (`newest`, lib/gateEvidence.js
 * newestGreenFull over the evidence store, which a track cannot write), else `fallback`. `git` takes an argument list
 * and gives stdout or null. Never throws. `line` is the one line saying which ref and why. Friction: none; it only
 * narrows the base to a proven commit and costs two git calls.
 * @returns {{ ref: string, line: string }}
 */
export function provenBase({ git, newest, fallback = 'origin/main', max = 1000 }) {
  let found = null;
  let why = 'no green full gate run among the ancestors of HEAD';
  try {
    const out = git(['rev-list', '--first-parent', `--max-count=${max}`, 'HEAD']);
    if (out == null) why = 'git cannot list the ancestors of HEAD';
    else found = newest(out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  } catch {
    found = null;
    why = 'the gate evidence cannot be read';
  }
  if (!found?.sha) {
    // FR-5 (05.12, 147 unpushed commits made the fallback pick the whole suite without a word): say how many commits the
    // fallback spans and how to narrow it. Always on: one line, stops nothing, costs one git call and no tokens.
    let ahead = null;
    try {
      const n = String(git(['rev-list', '--count', `${fallback}..HEAD`]) ?? '').trim();
      ahead = /^\d+$/.test(n) ? Number(n) : null;
    } catch {
      ahead = null; // error-ignored: the line just leaves the count out
    }
    const hint = ahead
      ? `; HEAD is ${ahead} commit(s) ahead of ${fallback}, so this may pick most of the suite: ` +
        'use `npm run test:changed -- HEAD~1` for the newest commit only, or `-- HEAD` for uncommitted work only'
      : '';
    return { ref: fallback, line: `test:changed: base ${fallback} (${why})${hint}` };
  }
  // Every commit the diff spans (the track commits under a merge too), not only the first-parent distance.
  const counted = String(git(['rev-list', '--count', `${found.sha}..HEAD`]) ?? '').trim();
  const back = /^\d+$/.test(counted) ? Number(counted) : found.back;
  return {
    ref: found.sha,
    line: `test:changed: base ${found.sha.slice(0, 12)}, the newest commit with a green full gate run, ${back} commit(s) back (instead of ${fallback})`,
  };
}

/** The default ref from the evidence store in the data folder (provenBase); prints its line. */
function defaultRef() {
  const p = provenBase({
    git,
    newest: (ancestors) => {
      const QC = require('../plugin/scripts/orchestrator/lib/queueConfig.js');
      const GE = require('../plugin/scripts/orchestrator/lib/gateEvidence.js');
      return GE.newestGreenFull(GE.readStore(GE.storeFile(QC.dataFolder())).entries, { ancestors, cfg: QC.config() });
    },
  });
  console.log(p.line);
  return p.ref;
}

/** The run time of the newest --gate FULL run in the run log (seconds), or null. */
export function lastFullGateSec(rows) {
  for (let i = (rows ?? []).length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r?.via === 'test:changed' && r.gate && r.mode === 'full' && !r.list && Number.isFinite(r.run_s)) return r.run_s;
  }
  return null;
}

/**
 * Does a FULL --gate pick run nothing here (exit NOT_RUN_EXIT, shown as NOT RUN)? A track's own run from gates.mjs (GT-1
 * item 4), and the same run by hand in a linked worktree (TSP-7 item 3: `node scripts/test-changed.mjs --gate` with no
 * QUEUE_GATE_RUN, often through `ravenseat heavy --`): before, it ran the whole suite for most of an hour after a NOTE.
 * Every run that records evidence (receive, merge, the main checkout, --evidence) still runs FULL.
 */
export const skipsFull = (ctx) => ctx?.run === 'own' || (!ctx?.run && ctx?.linked === true);

/**
 * The one line before a FULL --gate run (GT-1): in a track's own run, or by hand in a linked worktree, the NOT RUN line
 * (nothing runs, skipsFull); otherwise null. `lastSec` (the last full --gate run time) is named in the line when known.
 */
export function fullLine({ ctx, reason, lastSec = null }) {
  if (!skipsFull(ctx)) return null;
  const who = ctx.run === 'own' ? "this track's own quick gate runs" : 'this run by hand in a linked worktree runs';
  const took = Number.isFinite(lastSec) && lastSec > 0 ? ` (the last full run took about ${lastSec < 90 ? `${Math.round(lastSec)} s` : `${Math.round(lastSec / 60)} min`})` : '';
  return (
    `test:changed: NOT RUN: the change reaches most of the suite (${reason}), so ${who} no ` +
    `tests${took}: the full run is left to ravenseat receive (it runs the quick gate itself on the delivered tip) and the full ` +
    'suite before push. Not green and not red. Targeted tests: ravenseat heavy -- npx vitest run <files>.'
  );
}

/** The one line naming the hubs the pick stopped at (TSP-7 rule 2), or null when it stopped at none. */
export function hubLine(hubs) {
  if (!hubs?.length) return null;
  const shown = hubs.slice(0, 8).map((h) => h.replace(/^plugin\/scripts\/orchestrator\//, ''));
  const more = hubs.length > shown.length ? ` and ${hubs.length - shown.length} more` : '';
  return `test:changed: stopped at hub modules (only their direct tests and test helpers): ${shown.join(', ')}${more}; the full suite before push covers the rest`;
}

const USAGE = 'Use: npm run test:changed [-- <ref>] [--list]   (ref default: the newest commit with a green full gate run, else origin/main)\n' +
  '     node scripts/test-changed.mjs --gate [--unit-only] [--list]   (as a quick gate: the ref is QUEUE_GATE_BASE from gates.mjs)\n' +
  '     node scripts/test-changed.mjs [--gate] [--list] --files <test files>   (only these files, no pick)\n' +
  '     node scripts/test-changed.mjs --prepush [--base <ref>] [--list]   (before push: the heavy E2E and heavy red-team files the unpushed batch reaches; ref default origin/main)\n' +
  '     node scripts/test-changed.mjs --stats [--days N]   (the local test run log)';

/** The base a --prepush run reads the unpushed batch against when --base is not given. */
export const PREPUSH_BASE = 'origin/main';

/**
 * PREPUSH-1: `--prepush [--base <ref>] [--list]` from the arguments: { ref, list } or { error } for another word, a
 * missing or flag-shaped ref, or --gate / --unit-only beside it (a pre-push run is no quick gate). Pure.
 * @param {string[]} argv
 * @returns {{ ref: string, list: boolean } | { error: string }}
 */
export function prepushArgs(argv) {
  let ref = null;
  let list = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--prepush') continue;
    if (a === '--list') list = true;
    else if (a === '--base') {
      const v = argv[++i];
      if (!v || v.startsWith('-')) return { error: '--base needs a ref' };
      if (ref) return { error: '--prepush takes one base' };
      ref = v;
    } else return { error: `--prepush takes only --base <ref> and --list beside it, not ${a}` };
  }
  return { ref: ref ?? PREPUSH_BASE, list };
}

/** A test file name `--files` takes: plain path characters, never a flag, never `..`, a test file by its name. */
const FILES_ARG = /^(?!-)[\w@+./-]+$/;
const TEST_NAME = /\.test\.[cm]?[jt]sx?$/;

/**
 * QUICK-FAIL-2: `--files a b ...` from the arguments: { files } (the names after --files, once each, `\` as `/`), null
 * when there is no --files, or { error } when it has no file, a name that is not a plain test file path, or another
 * word than --gate or --list beside it (a ref would be a second answer to what runs). Pure.
 * @param {string[]} argv
 * @returns {{ files: string[] } | { error: string } | null}
 */
export function filesArg(argv) {
  const i = argv.indexOf('--files');
  if (i < 0) return null;
  const before = argv.slice(0, i).filter((a) => a !== '--gate' && a !== '--list');
  const after = argv.slice(i + 1).filter((a) => a !== '--gate' && a !== '--list');
  if (before.length) return { error: `--files takes only --gate and --list beside it, not ${before[0]}` };
  if (!after.length) return { error: '--files needs at least one test file' };
  const files = [];
  for (const a of after) {
    const f = a.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!FILES_ARG.test(f) || f.split('/').includes('..') || !TEST_NAME.test(f)) return { error: `--files takes test file paths only, not ${a}` };
    if (!files.includes(f)) files.push(f);
  }
  return { files };
}

/**
 * PICK-PRICE-1: the price lines of a final pick, and its row fields. Both estimates go in the row (est_s, the one the
 * deferral reads; est_measured_s and est_measured_n, log only). A --list run prints the estimate line (the one
 * receive's probe reads) and the measured line after it; a --gate run prints the measured line and the most costly
 * picked e2e files with why they were picked (its output is the gate log, not the agent's).
 */
function priceLines(pick, files, row, { list, gate }) {
  const measured = readFileMedians(fileTimesPath(logRoot()));
  const est = pickEstimates(pick.tests, files, measured);
  row.est_s = est.old;
  row.est_measured_s = est.measured;
  row.est_measured_n = est.known;
  const out = [];
  if (list) out.push(estimateLine(pick.tests, files, { measured }));
  if (list || gate) out.push(measuredLine(est, pick.tests.length));
  if (gate) out.push(...costlyLines(pick.tests, files, { why: pick.why, chains: pick.chains, measured }));
  return out;
}

/** The scan cache's file operations (graphRun); a test gives its own. */
const SCAN_CACHE_IO = { file: () => scanCacheFile(), load: (f) => loadScanCache(f, ownSalt()), save: (f, c) => saveScanCache(f, c), prune: (f) => pruneScanCaches(f) };

/**
 * The graph pick of a plain or --gate run with its scan cache: { pick, scanCounts }. `before` gives the old texts
 * (beforeTexts; called only when something changed). PERF-SMALL-1: with no changed file the pick is the same "none"
 * (graphPick reads no file text for it), so the cache is neither found, read, parsed, written nor pruned (measured 17.12:
 * a clean `--gate --list` read and parsed the whole cache to print 3 lines). saveScanCache already writes nothing when
 * the run parsed no file (scan_misses 0).
 */
export function graphRun({ changed, files, before = () => new Map(), gate = false, io = SCAN_CACHE_IO }) {
  const maxShare = gate ? 1 : FULL_SHARE;
  if (!changed.length) return { pick: selectTests({ changed, files, maxShare, gate, cache: null }), scanCounts: null };
  const cacheFile = io.file();
  const cache = cacheFile ? io.load(cacheFile) : null;
  const pick = selectTests({ changed, files, before: before(), maxShare, gate, cache });
  if (!cache) return { pick, scanCounts: null };
  io.save(cacheFile, cache);
  io.prune(cacheFile);
  return { pick, scanCounts: cache.stats };
}

function main(argv) {
  if (argv.includes('--stats')) return stats(argv);
  const only = filesArg(argv);
  if (only?.error) {
    console.error(`test:changed: ${only.error}`);
    console.error(USAGE);
    return 2;
  }
  // KS-S23 (review PREPUSH-1 light#2 L1): --files beside --prepush would run the files and skip the pre-push pick.
  if (only && argv.includes('--prepush')) {
    console.error('test:changed: --prepush and --files do not go together');
    console.error(USAGE);
    return 2;
  }
  if (only) return runFiles(only.files, { list: argv.includes('--list'), gate: argv.includes('--gate') });
  if (argv.includes('--prepush')) {
    const pre = prepushArgs(argv);
    if (pre.error) {
      console.error(`test:changed: ${pre.error}`);
      console.error(USAGE);
      return 2;
    }
    return prepush(pre);
  }
  const list = argv.includes('--list');
  const gate = argv.includes('--gate');
  // GL-6: changed tests, their direct unit-pool neighbors and the consistency set; no e2e fan-out (unitOnlyPick).
  const unitOnly = argv.includes('--unit-only');
  const rest = argv.filter((a) => a !== '--list' && a !== '--gate' && a !== '--unit-only');
  // --gate takes its base from gates.mjs only (QUEUE_GATE_BASE): a ref beside it would be a second, conflicting answer.
  if (rest.some((a) => a.startsWith('-')) || (gate && rest.length)) {
    console.error(USAGE);
    return 2;
  }
  const t0 = Date.now();
  // The config is read only for a run by hand without a base (queueConfig finds the main checkout's file).
  const ctx = gate
    ? gateContext({ git, env: process.env, cfg: () => require('../plugin/scripts/orchestrator/lib/queueConfig.js').config() })
    : null;
  if (ctx?.note) console.log(ctx.note);
  const gateBase = gate ? ctx.base : null;
  const ref = gate ? gateBase ?? '(none)' : rest[0] ?? defaultRef();
  // As a gate without a base (no own commits, or git cannot tell): the whole suite, without asking git.
  const noBase = gate && !gateBase;
  // A --gate run reads the files even without a base: the slow list (TSP-4) is checked against them. Not when that
  // FULL pick will run nothing (skipsFull: NOT RUN at once); the old guard `noBase && !gate` was never true, so such a
  // run read about 20 MB for nothing (test audit 11.12).
  const files = noBase && skipsFull(ctx) ? null : repoFiles();
  const changed = files && !noBase ? changedFiles(ref) : null;
  let pick;
  let scanCounts = null;
  if (noBase) pick = full(ctx.reason ?? 'no gate base (QUEUE_GATE_BASE)', []);
  else if (!files) pick = full('git cannot list the repo files', []);
  else if (!changed) pick = full(`git cannot give the change against ${ref}`, []);
  // PROC-GUARD-1: a raise-path change also runs the red-team files that import it (raiseRedteam).
  else if (unitOnly) pick = unitOnlyPick({ changed, files, raise: raiseListOf(projectConfig()) });
  // A --gate run has no share cliff (TSP-4): with the slow files out, the pick is always cheaper than everything.
  else ({ pick, scanCounts } = graphRun({ changed, files, before: () => beforeTexts(ref, changed), gate: !!gate }));
  // The quick gate skips the slow end-to-end files (TSP-4); the full gate (npm test) and CI run them.
  const skip = gate && files && !unitOnly ? slowSkips({ slow: readSlow(files.get(SLOW_LIST) ?? ''), changed, files }) : [];
  const skipLine = skip.length
    ? `test:changed: the quick gate skips ${skip.length} slow end-to-end test files (${SLOW_LIST}; the full gate and CI run them)`
    : null;
  const pickS = (Date.now() - t0) / 1000;
  const secs = pickS.toFixed(1);
  // The one log row of this run (scripts/test-runs.mjs); run fields are added after vitest. Never fails the run.
  const row = {
    time: new Date().toISOString(),
    via: 'test:changed',
    ref,
    mode: pick.mode,
    reason: pick.reason,
    picked: pick.mode === 'full' ? pick.total : pick.tests.length,
    total: pick.total,
    changed: changed?.length,
    pick_s: Math.round(pickS * 10) / 10,
    scan_hits: scanCounts?.hits,
    scan_misses: scanCounts?.misses,
    list: list || undefined,
    gate: gate || undefined,
    unit_only: unitOnly || undefined,
    slow_skipped: skip.length || undefined,
    guard_tests: pick.guards?.length || undefined,
  };
  // TEST-PICKER-SPEED-1: an edited guard test runs itself first, beside any vitest pick; a red one makes the run red.
  let guardCode = 0;
  if (pick.guards?.length && !(pick.mode === 'full' && gate && skipsFull(ctx))) {
    console.log(guardLine(pick.guards));
    if (!list) row.guard_exit = guardCode = runGuardTests(pick.guards);
  }
  const done = (code) => worseExit(guardCode, code);
  if (pick.mode === 'full') {
    // A track's own run (GT-1 item 4) or a run by hand in a linked worktree (TSP-7 item 3): nothing runs, and the run
    // ends as NOT RUN (never green, never red).
    if (gate && skipsFull(ctx)) {
      console.log(fullLine({ ctx, reason: pick.reason, lastSec: ctx.run ? null : lastFullGateSec(readRuns(logPath(logRoot()))) }));
      return logged({ ...row, mode: 'not-run' }, list ? 0 : NOT_RUN_EXIT);
    }
    console.log(`test:changed: FULL: ${pick.reason} (${secs} s)`);
    if (skipLine) console.log(skipLine);
    if (list) return logged(row, 0);
    return done(vitest(excludes(skip), row));
  }
  if (skip.length) {
    const kept = pick.tests.filter((t) => !skip.includes(t));
    pick = { ...pick, tests: kept, mode: kept.length ? 'some' : 'none' };
    row.picked = kept.length;
  }
  // H10: the quick gate leaves out the red-team files (withoutRedteam); the full gate and CI run them.
  let redLine = null;
  if (gate && !unitOnly) {
    const red = withoutRedteam(pick);
    pick = red.pick;
    if (red.left.length) {
      row.redteam_skipped = red.left.length;
      redLine = `test:changed: the quick gate leaves out ${red.left.length} red-team test files (${REDTEAM_DIR}; the full gate and CI run them)`;
    }
  }
  // CONSIST-QUICK: every --gate pick also runs the repo-wide consistency tests (CONSISTENCY_TESTS), after the slow skip.
  if (gate && !unitOnly) {
    pick = withConsistency(pick, files);
    row.picked = pick.tests.length;
    if (pick.added.length) row.consistency = pick.added.length;
  }
  // The command-line length is checked on the final list (after the consistency files) and also when nothing slow
  // was skipped; it was checked only inside the skip branch and before those files (test audit 11.12).
  if (pick.tests.length && pick.tests.join(' ').length > MAX_ARGS_CHARS) {
    // PICK-PRICE-1 (review 15.12 E): the plan, the estimate and the row show the set this run really runs (all but the
    // slow files), not the smaller pick it replaces.
    const runSet = argsFallbackTests(files, skip, pick.tests);
    console.log(`test:changed: ${runSet.length} of ${pick.total} test files: the pick of ${pick.tests.length} is too long a command line, so all but the ${skip.length} slow files run`);
    if (skipLine) console.log(skipLine);
    row.picked = runSet.length;
    row.args_fallback = pick.tests.length;
    const why = new Map(runSet.map((t) => [t, pick.why.get(t) ?? 'all but the slow files run (the pick is too long a command line)']));
    const fallback = { ...pick, tests: runSet, why };
    for (const l of priceLines(fallback, files, row, { list, gate })) console.log(l);
    if (list) return logged(row, 0);
    return done(vitest(excludes(skip), row));
  }
  for (const f of pick.markedButRepo ?? []) console.log(`test:changed: ${f} is marked "lists temp only" but one listing reaches the repo: picked as a folder reader (TSTL-1)`);
  for (const f of pick.unreasonedStops ?? []) console.log(`test:changed: ${f} has a "test-pick: stop at" marker without a (reason): it stops nothing (TSTL-2)`);
  console.log(`test:changed: ${pick.tests.length} of ${pick.total} test files (${changed.length} changed files against ${ref}; ${pick.reason}; ${secs} s)`);
  if (pick.added?.length) {
    console.log(`test:changed: the pick includes ${pick.added.length} repo-wide consistency test files (CONSISTENCY_TESTS, always in a --gate pick)`);
  }
  const hubs = hubLine(pick.hubs);
  if (hubs) console.log(hubs);
  const unknownKept = (pick.unknownReaders ?? []).filter((t) => pick.tests.includes(t));
  if (unknownKept.length) {
    console.log(`test:changed: ${unknownKept.length} folder readers kept because the folder they list cannot be told (TSTL-1, safety first)`);
  }
  if (skipLine) console.log(skipLine);
  if (redLine) console.log(redLine);
  // PROC-GUARD-1: the red-team files a raise-path change adds, with their measured cost (the added time).
  const raiseLine = raiseAddedLine(pick, files, readFileMedians(fileTimesPath(logRoot())));
  if (raiseLine) console.log(raiseLine);
  // TEST-EFF-2: the estimate before the file lines, so a probe that keeps only the head still sees it.
  const priced = priceLines(pick, files, row, { list, gate });
  if (list) {
    for (const l of priced) console.log(l);
    for (const t of pick.tests) console.log(`${t}  (${pick.why.get(t)})`);
    return logged(row, 0);
  }
  for (const l of priced) console.log(l);
  if (!pick.tests.length) return logged({ ...row, run_s: 0, exit: guardCode, tests: 0, failed: 0 }, guardCode);
  console.log(`npx vitest run ${pick.tests.join(' ')}`);
  // FIX-RERUN-1: a heavy red-team file the change itself touched runs in its own vitest run; a pick that runs nothing is refused.
  // PROC-GUARD-1: a raise-path red-team file is picked on purpose, so a heavy one runs in its own run too.
  const own = pick.tests.filter((t) => pick.why.get(t) === 'changed' || String(pick.why.get(t) ?? '').startsWith('red-team (raise path)'));
  return done(vitest(pick.tests, row, { own, explicit: true }));
}

/**
 * QUICK-FAIL-2: `--files`: one plain vitest run of exactly `files` (no pick, no slow skip, no consistency files), one
 * line before it and nothing after it, so its output is vitest's for the file rerun to read. A name that is not in the
 * repo still goes to vitest, which then finds no such file and says so. Logged as mode 'files'.
 */
function runFiles(files, { list, gate }) {
  const row = { time: new Date().toISOString(), via: 'test:changed', ref: '(files)', mode: 'files', picked: files.length, list: list || undefined, gate: gate || undefined };
  console.log(`test:changed: only the ${files.length} named test file(s), no pick: ${files.join(' ')}`);
  if (list) {
    for (const f of files) console.log(f);
    return logged(row, 0);
  }
  // TEST-PICKER-SPEED-1: vitest does not run a guard test, so a named one runs with node --test (a missing one is red).
  const guards = files.filter((f) => GUARD_TEST.test(f.replace(/\\/g, '/').replace(/^\.\//, '')));
  const rest = files.filter((f) => !guards.includes(f));
  let code = 0;
  if (guards.length) {
    console.log(guardLine(guards));
    code = runGuardTests(guards);
    if (!rest.length) return logged({ ...row, guard_tests: guards.length, exit: code }, code);
  }
  // The named files are the pick itself: a heavy red-team one runs in its own vitest run (FIX-RERUN-1).
  return worseExit(code, vitest(rest, guards.length ? { ...row, guard_tests: guards.length, guard_exit: code } : row, { own: rest, explicit: true }));
}

/**
 * PREPUSH-1: `--prepush`: the heavy E2E files and the heavy red-team files the unpushed batch (changes against `ref`,
 * default origin/main) reaches through the dependency graph (selectTests, then prepushPick); the red-team ones in a
 * vitest run of their own (vitest's heavy split). The local runs leave both out; CI runs them. A ref git cannot diff against is red (exit 2): a pre-push check never passes unread.
 * Logged as mode 'prepush', one row per run.
 */
function prepush({ ref, list }) {
  const t0 = Date.now();
  const files = repoFiles();
  const changed = files ? changedFiles(ref) : null;
  if (!files || !changed) {
    console.error(`test:changed: --prepush: git cannot give the change against ${ref}; give a base with --base <ref>`);
    return 2;
  }
  // The pick and the run read the work tree: on a dirty tree they would test something other than the committed tip.
  // A --list runs nothing, so it may look at a dirty tree. Dirty: a tracked change, or an untracked file under the source
  // folders (prepushEvidence.dirtyPaths, SOURCE_DIRS).
  const PE = require('../plugin/scripts/orchestrator/lib/prepushEvidence.js');
  const status = git(['status', '--porcelain', '--untracked-files=all']);
  const dirty = status === null ? null : PE.dirtyPaths(status);
  if (!list && (!dirty || dirty.length)) {
    console.error(dirty ? PE.dirtyLine(dirty, 'test:changed: --prepush') : 'test:changed: --prepush: git cannot read the status of the work tree');
    return 2;
  }
  // The graph pick over the whole batch, as --gate makes it (transitive, no share cliff), before any slow or red-team skip.
  const cacheFile = scanCacheFile();
  const cache = cacheFile ? loadScanCache(cacheFile, ownSalt()) : null;
  const graph = selectTests({ changed, files, before: beforeTexts(ref, changed), maxShare: 1, gate: true, cache });
  if (cache) {
    saveScanCache(cacheFile, cache);
    pruneScanCaches(cacheFile);
  }
  // KS-S23 (review PREPUSH-1 security#2 L3): no readable slow list picks 0 files and would pass green: refuse instead.
  const slow = slowTimes(files.get(SLOW_LIST) ?? '');
  if (!slow.size) {
    console.error(`test:changed: --prepush: ${SLOW_LIST} is missing, unreadable or empty, so no heavy file can be picked`);
    return 2;
  }
  const pick = prepushPick({ pick: graph, files, slow, redteamScript: redteamScriptNames(files.get('package.json')) });
  const tests = [...pick.e2e, ...pick.red];
  const pickS = Math.round((Date.now() - t0) / 100) / 10;
  const row = { time: new Date().toISOString(), via: 'test:changed', ref, mode: 'prepush', reason: graph.reason, changed: changed.length, pick_s: pickS, picked: tests.length, list: list || undefined };
  console.log(
    `test:changed: --prepush: ${pick.e2e.length} heavy e2e and ${pick.red.length} heavy red-team test files the batch reaches (graph pick ${graph.mode}; ${changed.length} changed files against ${ref}; ${pickS} s)`,
  );
  for (const t of tests) console.log(`${t}  (${pick.why.get(t)})`);
  if (list || !tests.length) return logged({ ...row, ...(list ? {} : { run_s: 0, exit: 0, tests: 0, failed: 0 }) }, 0);
  // FIX-RERUN-1's heavy split: the heavy red-team files are `own`, so they run in a vitest run of their own after the e2e one.
  return vitest(tests, row, { own: pick.red, explicit: true });
}

/** The vitest arguments that leave out the given files. */
function excludes(files) {
  return files.flatMap((f) => ['--exclude', f]);
}

/** Appends the row and gives the exit code unchanged (appendRun never throws). */
function logged(row, code) {
  let task = null;
  try {
    task = taskIdFor({ git, prefix: branchPrefix() });
  } catch {
    // error-ignored: a row without a task id is still a row
  }
  appendRun({ ...row, task: task ?? undefined }, { root: logRoot() });
  return code;
}

/** `--stats [--days N]`: the read view of the test run log. */
function stats(argv) {
  const i = argv.indexOf('--days');
  const days = i >= 0 ? Number(argv[i + 1]) : DEFAULT_DAYS;
  if (!Number.isFinite(days) || days <= 0) {
    console.error(USAGE);
    return 2;
  }
  const file = logPath(logRoot());
  for (const line of statsLines(runStats(readRuns(file), { days }), file)) console.log(line);
  if (!enabled(logRoot())) console.log('  (logging is off: RAVENSEAT_TEST_RUNS=off)');
  return 0;
}

/**
 * The vitest arguments without the heavy red-team test files: { args, heavy }. Only a named test file is dropped; an
 * `--exclude <file>` pair (a FULL run, excludes()) stays whole, since excluding a heavy file is what we want anyway.
 * Dropping only the file left a bare `--exclude` before the next flag, which vitest read as `true` and crashed in its
 * glob (TypeError: result.replace is not a function; TEST-EFF-1 fix round 1). Pure apart from heavyRedteam's read.
 */
export function withoutHeavy(args, isHeavy = (f) => heavyRedteam(f)) {
  const out = [];
  const heavy = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--exclude' && i + 1 < args.length) {
      out.push(a, args[++i]);
      continue;
    }
    if (!String(a).startsWith('-') && isHeavy(a)) heavy.push(a);
    else out.push(a);
  }
  // A run of only `--exclude` pairs is a FULL run, never "nothing left": it keeps its args even when every pair is heavy.
  return { args: out, heavy };
}

/**
 * A heavy red-team file: in __tests__/redteam, builds a whole project (imports ./project, ./merge or ./lab). The same
 * rule as RED_HEAVY in vitest.config.mjs.
 */
export function heavyRedteam(file, read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')) {
  const rel = String(file).replace(/\\/g, '/');
  if (!/__tests__\/redteam\/[^/]+\.test\.(ts|mjs)$/.test(rel)) return false;
  try {
    return /from '\.\/(project|merge|lab)'/.test(read(rel));
  } catch {
    // error-ignored: an unreadable file is not left out
    return false;
  }
}

/**
 * Runs vitest from node_modules with node itself (no shell, so no quoting or .cmd differences). Gives its exit code.
 * The counting reporter (scripts/test-run-reporter.mjs) writes the test and failed counts to a temp file named in
 * RAVENSEAT_TEST_RUN_OUT, and the row of this run gets them with the run time and exit code.
 */
function vitest(testFiles, row, { own = [], explicit = false } = {}) {
  // Owner 11.12: the heavy red-team files never run with other tests. The fast set runs before push (gates.full: npm run
  // redteam), the rest in CI only (npm run redteam:all; TC-1d, owner 12.12). FIX-RERUN-1: one the change itself touched
  // (own) runs in its own vitest run after the main one, so it is never dropped; one reached only through the graph stays out.
  const split = heavySplit(testFiles, own);
  if (split.left.length) {
    console.log(`test-changed: ${split.left.length} heavy red-team file(s) left out; they run in npm run redteam (before push) or redteam:all (CI): ${split.left.join(', ')}`);
  }
  const refused = nothingRan({ explicit, ...split });
  if (refused) {
    console.log(refused.line);
    return logged({ ...row, run_s: 0, exit: refused.exit, tests: 0, failed: 0 }, refused.exit);
  }
  if (!split.main && !split.alone.length) return 0;
  // TEST-WIDTH-1: before the environment is copied, so the vitest runs below get this run's width.
  const width = joinTestRun();
  // HEAVY-CI-1: test-changed picks the heavy E2E files itself (a --gate run skips the slow list unless the change touches
  // a file or a file it imports directly, slowSkips), so vitest.config.mjs must not leave them out a second time.
  const env = { ...process.env, RAVENSEAT_FULL_E2E: '1' };
  // Load-adaptive (scripts/test-load.mjs, testChanged.adaptLoad): fewer workers and longer timeouts on a busy machine.
  const { plan: measured, load } = measurePlan(ROOT);
  const plan = underWidth(measured, width);
  if (plan) {
    console.log(loadLine(plan));
    row = { ...row, load_cpu: load?.cpuPct ?? undefined, load_free: load?.freeMemoryPct ?? undefined, load_workers: plan.workers, load_level: plan.level };
  }
  // Fixed workers and timeouts (testChanged.workers, testChanged.testTimeoutSec; TSP-4): the owner's values, said in one line.
  const fixed = plan ? null : fixedArgs(ROOT);
  if (fixed) {
    console.log(fixedLine(fixed));
    row = { ...row, load_workers: fixed.workers ?? undefined };
  }
  const poolArgs = plan ? vitestLoadArgs(plan) : fixed?.args ?? [];
  // The run's effective workers and e2e forks (TEST-EFF-1): the same poolFor the child's vitest.config.mjs runs on these flags.
  const pool = poolFor({ argv: poolArgs, env: process.env });
  row = { ...row, workers: pool.workers ?? undefined, forks: pool.forks ?? undefined };
  const t0 = Date.now();
  let code = 0;
  const counts = { tests: undefined, failed: undefined };
  const add = (c) => {
    for (const k of ['tests', 'failed']) if (typeof c[k] === 'number') counts[k] = (counts[k] ?? 0) + c[k];
  };
  if (split.main) {
    const r = vitestOnce(split.main, poolArgs, env);
    code = r.code;
    add(r.counts);
  }
  if (split.alone.length) {
    // The red-team flag lets vitest.config.mjs keep the heavy files (WITH_REDTEAM); this run names only them.
    console.log(`test-changed: ${split.alone.length} heavy red-team file(s) the change touched run in their own vitest run: ${split.alone.join(' ')}`);
    const r = vitestOnce(split.alone, poolArgs, { ...env, RAVENSEAT_REDTEAM: '1' });
    code = worseExit(code, r.code);
    add(r.counts);
    row = { ...row, heavy_alone: split.alone.length };
  }
  return logged({ ...row, run_s: Math.round((Date.now() - t0) / 100) / 10, exit: code, tests: counts.tests, failed: counts.failed }, code);
}

/** One vitest run of `files` from node_modules with node itself: { code, counts } (counts from the counting reporter). */
function vitestOnce(files, poolArgs, env) {
  const bin = path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  let out = null;
  try {
    out = path.join(os.tmpdir(), `ravenseat-test-run-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
  } catch {
    // error-ignored: no counts then
  }
  const r = spawnSync(process.execPath, [bin, 'run', ...poolArgs, ...files], { cwd: ROOT, stdio: 'inherit', windowsHide: true, env: out ? { ...env, RAVENSEAT_TEST_RUN_OUT: out } : env });
  let counts = {};
  try {
    if (out && fs.existsSync(out)) {
      counts = JSON.parse(fs.readFileSync(out, 'utf8'));
      fs.rmSync(out, { force: true });
    }
  } catch {
    // error-ignored: the counts are optional
  }
  return { code: r.status ?? 1, counts };
}

/**
 * FIX-RERUN-1: the vitest args split by the owner's heavy red-team rule (11.12: never in one run with other tests).
 * main: the args of the ordinary run, null when a heavy file was dropped and nothing is left (a FULL run of only
 * `--exclude` pairs, or no args, keeps its main run); alone: the heavy files the change itself touched (own: changed, or
 * named by --files), which run in their own vitest run after the main one; left: the heavy files reached only through
 * the graph, which stay out (npm run redteam before push, redteam:all in CI). Pure apart from heavyRedteam's read.
 */
export function heavySplit(args, own = [], isHeavy = (f) => heavyRedteam(f)) {
  const { args: kept, heavy } = withoutHeavy(args, isHeavy);
  const mine = new Set(own);
  const alone = heavy.filter((f) => mine.has(f));
  const left = heavy.filter((f) => !mine.has(f));
  return { main: heavy.length && !kept.length ? null : kept, alone, left };
}

/** The exit code of two vitest runs: the worse one (the first that is not 0). */
export function worseExit(a, b) {
  return a !== 0 ? a : b;
}

/**
 * FIX-RERUN-1: an explicit pick (--files, or a --gate pick that was not empty) that runs no test file at all is refused:
 * { exit, line } with a non-zero exit, never a green 0. null when something runs or the run was no explicit pick (an empty
 * pick never gets here: it is the "no tests" green before vitest). Pure.
 */
export function nothingRan({ explicit, main, alone = [], left = [] }) {
  if (!explicit || main || alone.length) return null;
  return {
    exit: 1,
    line: `test:changed: REFUSED: the pick named ${left.length} test file(s) and none of them ran (heavy red-team files reached only through the graph: ${left.join(', ')}); not green. Run them with npm run redteam, or name them with --files.`,
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const refused = devRepoRefusal();
  if (refused) {
    console.error(refused);
    process.exitCode = 2;
  } else process.exitCode = main(process.argv.slice(2));
}
