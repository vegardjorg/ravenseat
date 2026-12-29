// =============================================================
// scripts/test-runs.mjs: the local log of test runs (test:changed and plain vitest runs), and its short read view.
//
// Why: nothing recorded the runs, so neither the pick of test:changed (how much it runs, how often FULL) nor the time a
// run takes could be judged afterwards (TC-1, 2026-11-19). One JSON line per run, in a file that never leaves the machine.
//
// Where: <dataFolder>/test-runs.jsonl, the same folder as the queue's other local logs (dataFolder in queue.config.json,
// default scripts/.queue, gitignored). It is found from the repo root, not through lib/queueConfig.js: vitest.config.mjs
// points QUEUE_ROOT at an empty temp folder, so the queue's own lookup would land there. RAVENSEAT_TEST_RUNS_LOG names
// another file (tests).
//
// A row (fields left out when not known):
//   { time (UTC ISO), via ('test:changed' | 'vitest'), ref, mode ('full' | 'some' | 'none'), reason, picked, total,
//     changed, pick_s, run_s, exit, tests, failed, failed_files, failed_file_count, workers, forks }
//   workers and forks (TEST-EFF-1): the run's effective vitest workers and e2e forks (forks left out in CI, where vitest
//   keeps its own count); test:changed sets them from its load plan, a plain vitest run gets them through withPool.
//   failed_files (the first 50) and failed_file_count: the failing test files of a red quick gate run, added to the row by
//   gates.mjs once it has read them from the output (QUICK-FAIL, FR-26): for a gate command gates.mjs names a file in
//   RAVENSEAT_GATE_ROW_OUT, and appendRun writes the log's path and the exact line to it (gateRowNote).
//   A full run's main suite (via test-phases, phase main; SUITE-OVERLOAD-1) also has pool_reason (why that many forks),
//   files_done and files_total. While it runs its row is mode 'open' (openRun), and that row stays when the run is stopped
//   from outside or by a time limit: run_s and files_done say how far it came. mode 'stopped' with overloaded: true is a
//   run that stopped itself (scripts/test-load.mjs overloadWatch). Neither is mode 'full', so no median counts them.
//   via test:changed: one row per run, --list included (no run_s and no exit then, list: true). via vitest: a plain
//   `npm test` / `vitest run` (the reporter scripts/test-run-reporter.mjs); mode full without file filters, some with.
//
// Size: over MAX_BYTES the file is cut to its newest KEEP_LINES rows (a run appends about 250 bytes).
// Off: RAVENSEAT_TEST_RUNS=off (the testRuns.log setting is retired since SETTINGS-CUT-B). A failure to log never fails a run: every
// write is in a try/catch and gives false.
//
// Read: `node scripts/test-changed.mjs --stats [--days N]` (statsLines). Tested in scripts/__tests__/testRuns.test.mjs.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Required, not imported: vitest.config.mjs loads this file, and vite's bundle of the config cannot hold a CommonJS import.
const require = createRequire(import.meta.url);

export const MAX_BYTES = 512 * 1024;
export const KEEP_LINES = 1000;
export const DEFAULT_DAYS = 14;

/** queue.config.json at the root, or {} (a missing or broken file is not this module's business). */
function rootConfig(root) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'queue.config.json'), 'utf8'));
    return cfg && typeof cfg === 'object' ? cfg : {};
  } catch {
    // error-ignored: no config means the defaults
    return {};
  }
}

/**
 * Is logging on? Always, except RAVENSEAT_TEST_RUNS=off. The testRuns.log setting is retired (SETTINGS-CUT-B): a
 * leftover value in queue.config.json changes nothing. The first argument (the root) stays for the callers.
 */
export function enabled(_root, env = process.env) {
  return String(env.RAVENSEAT_TEST_RUNS ?? '').toLowerCase() !== 'off';
}

/** The log file: RAVENSEAT_TEST_RUNS_LOG, else <root>/<dataFolder>/test-runs.jsonl. */
export function logPath(root, env = process.env) {
  if (env.RAVENSEAT_TEST_RUNS_LOG) return env.RAVENSEAT_TEST_RUNS_LOG;
  const folder = rootConfig(root).dataFolder;
  return path.join(root, typeof folder === 'string' && folder ? folder : 'scripts/.queue', 'test-runs.jsonl');
}

/**
 * Appends one row (undefined and null fields left out) and cuts the file when it grows past maxBytes. Gives true when
 * the row was written. Never throws.
 */
export function appendRun(row, { root, env = process.env, file = null, maxBytes = MAX_BYTES, keepLines = KEEP_LINES } = {}) {
  try {
    if (!enabled(root, env)) return false;
    const target = file ?? logPath(root, env);
    const clean = Object.fromEntries(Object.entries(withPool(row, env)).filter(([, v]) => v !== undefined && v !== null));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.appendFileSync(target, JSON.stringify(clean) + '\n');
    gateRowNote(target, clean, env);
    if (fs.statSync(target).size > maxBytes) {
      const lines = fs.readFileSync(target, 'utf8').split('\n').filter((l) => l.trim());
      fs.writeFileSync(target, lines.slice(-keepLines).join('\n') + '\n');
    }
    return true;
  } catch {
    // error-ignored: the log is a convenience; a run must never fail because of it
    return false;
  }
}

/** Room an open row keeps for its numbers to grow (openRun writes it over in place). */
const OPEN_ROW_ROOM = 60;

/**
 * SUITE-OVERLOAD-1: the row of a full run that has not ended. A gate at its time limit kills the whole process tree
 * (taskkill /T /F on Windows), so nothing can be written then; the row is therefore in the log from the start (mode
 * 'open', `open`: its id) and update(fields) writes it over in place, in the same number of bytes, so a row another run
 * appends meanwhile is never lost. close() blanks it (readers skip a blank line), after which the ended run's own row
 * stands alone. A row that is gone (the log was cut or removed) is appended again. Off in CI and with
 * RAVENSEAT_TEST_RUNS=off. update and close give true when written and never throw.
 */
export function openRun(row, { root, env = process.env, file = null } = {}) {
  const id = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let cur = { time: new Date().toISOString(), ...row, open: id };
  let target = null;
  const add = () => {
    const line = JSON.stringify(cur);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.appendFileSync(target, `${line}${' '.repeat(OPEN_ROW_ROOM)}\n`);
    return true;
  };
  /** Writes `text` over the open row: true when written, false when it does not fit, null when the row is not there. */
  const over = (text) => {
    const buf = fs.existsSync(target) ? fs.readFileSync(target) : Buffer.alloc(0);
    const at = buf.indexOf(`"open":"${id}"`);
    const end = at < 0 ? -1 : buf.indexOf(10, at);
    if (end < 0) return null;
    const start = buf.lastIndexOf(10, at) + 1;
    const out = Buffer.from(text);
    if (out.length > end - start) return false;
    const fd = fs.openSync(target, 'r+');
    try {
      // Another run may have cut the log since the read above (appendRun), and then other rows stand at this place.
      const now = Buffer.alloc(end - start);
      fs.readSync(fd, now, 0, now.length, start);
      if (!now.equals(buf.subarray(start, end))) return null;
      fs.writeSync(fd, Buffer.concat([out, Buffer.alloc(end - start - out.length, 32)]), 0, end - start, start);
    } finally {
      fs.closeSync(fd);
    }
    return true;
  };
  const safe = (fn) => {
    try {
      return target ? fn() : false;
    } catch {
      return false; // error-ignored: the log is a convenience; a run must never fail because of it
    }
  };
  if (enabled(root, env) && !env.CI) target = file ?? logPath(root, env);
  safe(add);
  return {
    update: (fields) =>
      safe(() => {
        cur = { ...cur, ...fields, time: new Date().toISOString() };
        return over(JSON.stringify(cur)) ?? add();
      }),
    close: () => {
      const done = safe(() => over('') === true);
      target = null;
      return done;
    },
  };
}

/**
 * TEST-EFF-1: a plain vitest run's row (via 'vitest', a run with run_s) gets the run's effective workers and e2e forks
 * from RAVENSEAT_TEST_POOL ("<workers>/<forks>", set by vitest.config.mjs in the same process; forks empty in CI). A row
 * that names them already (test:changed sets its own), or any other row, is unchanged. Pure.
 */
export function withPool(row, env = process.env) {
  if (row?.via !== 'vitest' || !Number.isFinite(row.run_s) || row.workers != null) return row;
  const m = /^(\d+)?\/(\d+)?$/.exec(String(env.RAVENSEAT_TEST_POOL ?? ''));
  if (!m) return row;
  return { ...row, workers: m[1] ? Number(m[1]) : undefined, forks: m[2] ? Number(m[2]) : undefined };
}

/**
 * QUICK-FAIL (FR-26): under a gate command (RAVENSEAT_GATE_ROW_OUT, set by gates.mjs), the log's path and the row's exact
 * line, one JSON line in that file, so gates.mjs can add the run's failing test files to this row once it knows them
 * (lib/deltaClass.js addRunRowFields). Never throws: a gate that gets no note only leaves the row without them.
 */
export function gateRowNote(target, row, env = process.env) {
  const out = env.RAVENSEAT_GATE_ROW_OUT;
  if (!out) return false;
  try {
    fs.appendFileSync(out, JSON.stringify({ file: path.resolve(target), line: JSON.stringify(row) }) + '\n');
    return true;
  } catch {
    // error-ignored: the note is a convenience, like the log
    return false;
  }
}

/** The rows of a log file ([] when it is missing); a line that does not parse is skipped. */
export function readRuns(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    // error-ignored: no log yet
    return [];
  }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // error-ignored: a torn line (two runs writing at once) is skipped
    }
  }
  return rows;
}

const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * The numbers over the last `days` days: runs (not --list), the full/some/none split, the median picked share (picked /
 * total over test:changed runs that ran, FULL counting as 100 %), the median run time per mode and overall, and the runs
 * that failed. Pure.
 */
export function runStats(rows, { days = DEFAULT_DAYS, now = Date.now() } = {}) {
  const from = now - days * 86_400_000;
  const inWindow = rows.filter((r) => {
    const t = Date.parse(r?.time);
    return Number.isFinite(t) && t >= from && t <= now + 60_000;
  });
  // SUITE-OVERLOAD-1: a full run without an end (mode open) or stopped on overload is no run time and no result.
  const noEnd = (r) => r.mode === 'open' || r.mode === 'stopped';
  const unfinished = inWindow.filter(noEnd).length;
  const runs = inWindow.filter((r) => !r.list && !noEnd(r));
  const split = { full: 0, some: 0, none: 0 };
  for (const r of runs) if (r.mode in split) split[r.mode]++;
  const via = {};
  for (const r of runs) via[r.via ?? '?'] = (via[r.via ?? '?'] ?? 0) + 1;
  const tc = runs.filter((r) => r.via === 'test:changed' && Number(r.total) > 0);
  const share = median(tc.map((r) => (r.mode === 'full' ? 1 : Number(r.picked) / Number(r.total))));
  const secs = (m) => median(runs.filter((r) => (!m || r.mode === m) && Number.isFinite(r.run_s)).map((r) => r.run_s));
  return {
    days,
    runs: runs.length,
    lists: inWindow.length - runs.length - unfinished,
    unfinished,
    split,
    via,
    medianShare: share,
    medianRunS: secs(null),
    medianRunSByMode: { full: secs('full'), some: secs('some') },
    medianPickS: median(runs.map((r) => r.pick_s)),
    failedRuns: runs.filter((r) => Number.isFinite(r.exit) && r.exit !== 0).length,
  };
}

const fmtS = (s) => (s === null ? '-' : s >= 120 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`);

/** The read view as lines. */
export function statsLines(stats, file) {
  const out = [`Test runs, last ${stats.days} days (${file}):`];
  const noEnd = stats.unfinished ? [`  no end: ${stats.unfinished} full run(s) stopped early, stopped from outside or still running (not counted in the rest)`] : [];
  if (!stats.runs) {
    out.push(`  no runs logged${stats.lists ? ` (${stats.lists} --list picks)` : ''}`, ...noEnd);
    return out;
  }
  const via = Object.entries(stats.via).map(([k, v]) => `${v} ${k}`).join(', ');
  out.push(`  runs ${stats.runs}: full ${stats.split.full}, some ${stats.split.some}, none ${stats.split.none} (${via})${stats.lists ? `; ${stats.lists} --list picks not counted` : ''}`);
  out.push(`  median picked share (test:changed, FULL as 100 %): ${stats.medianShare === null ? '-' : `${Math.round(stats.medianShare * 100)} %`}`);
  out.push(`  median run time: ${fmtS(stats.medianRunS)} (full ${fmtS(stats.medianRunSByMode.full)}, some ${fmtS(stats.medianRunSByMode.some)}); median pick time ${stats.medianPickS === null ? '-' : `${stats.medianPickS.toFixed(1)} s`}`);
  out.push(`  failed runs: ${stats.failedRuns}`, ...noEnd);
  return out;
}

// ---- Per-file times and the slow list proposal (TEST-EFF-3) -------------------------------------------------------------
// Why: scripts/slow-e2e.json (the files the quick gate skips, TSP-4) was measured once, on 07.12, and went stale: 25 files
// with a last run of 30 s or more were missing (Codex review 12.12). So every local full run of the main suite
// (scripts/test-phases.mjs, never in CI: CI timings are another machine's) writes one row of per-file times to
// <dataFolder>/test-file-times.jsonl, and `node scripts/test-runs.mjs --propose-slow` proposes the list from the median
// of each file's last 5 representative runs: complete (every file ended) and not overloaded (free memory 20 % or more in
// every sample: the start, every 5 s during the run and the end; review 12.12: start and end alone missed a dip in the
// middle). It prints the proposal and how it differs from the list; `--write` applies it, which the owner or the
// orchestrator does (the list changes what the quick gate runs). RAVENSEAT_TEST_FILE_TIMES_LOG names another file
// (tests).

export const FILE_TIMES_KEEP = 30;
export const PROPOSE_RUNS = 5;
/**
 * The proposal's default threshold: HEAVY_E2E_SEC of scripts/test-changed.mjs (45 s, HEAVY-CI-1), the line a local run
 * leaves heavy files out at. Not imported (test-changed imports this file); pinned equal in heavyCiSplit.test.ts.
 */
export const PROPOSE_THRESHOLD_SEC = 45;
export const OVERLOAD_FREE_PCT = 20;
const SLOW_FILE = 'scripts/slow-e2e.json';

/** How often freeMemorySampler reads the free memory during a run. */
export const FREE_SAMPLE_MS = 5000;

/**
 * Reads the free memory (`read`, in %) now and every `everyMs` until stop(), so a dip in the middle of a run counts for
 * the overload mark (review 12.12: start and end alone let it pass). stop() ends the timer, takes the last reading and
 * gives [start, lowest during the run, end] (the middle left out when no reading came between); count() is the number
 * of readings. The timer never keeps the process alive. `timers` is for tests.
 */
export function freeMemorySampler({ read, everyMs = FREE_SAMPLE_MS, timers = { setInterval, clearInterval } } = {}) {
  const sample = () => {
    try {
      const v = Number(read());
      return Number.isFinite(v) ? v : null;
    } catch {
      return null; // error-ignored: a missed reading only weakens the mark
    }
  };
  let n = 0;
  const take = () => {
    const v = sample();
    if (v != null) n++;
    return v;
  };
  const start = take();
  let low = null;
  const timer = timers.setInterval(() => {
    const v = take();
    if (v != null && (low == null || v < low)) low = v;
  }, everyMs);
  timer?.unref?.();
  let result = null;
  return {
    stop() {
      if (result) return result;
      timers.clearInterval(timer);
      const end = take();
      result = [start, low, end].filter((v) => v != null);
      return result;
    },
    count: () => n,
  };
}

/** The per-file times log: RAVENSEAT_TEST_FILE_TIMES_LOG, else beside test-runs.jsonl. */
export function fileTimesPath(root, env = process.env) {
  if (env.RAVENSEAT_TEST_FILE_TIMES_LOG) return env.RAVENSEAT_TEST_FILE_TIMES_LOG;
  return path.join(path.dirname(logPath(root, { ...env, RAVENSEAT_TEST_RUNS_LOG: '' })), 'test-file-times.jsonl');
}

/**
 * One run's row of per-file times from vitest's files (`filepath`, `result.duration` in ms, as vitest's results cache
 * keeps them), with the repo-relative path. `complete`: every file has a result in a final state (pass, fail or skip):
 * a run stopped part way leaves files without one. `overloaded`: the lowest of the free memory values in `freePct`
 * (freeMemorySampler: start, lowest during the run, end) under OVERLOAD_FREE_PCT; `free_samples` says how many readings
 * that lowest value came from. `leftOut`: the heavy E2E files the run left out (HEAVY-CI-1, vitest.config.mjs); a run
 * without them is never complete (`heavy_left_out` says why), so --propose-slow never drops them for want of new rows.
 * Pure.
 */
export function fileTimesRow(files, { root, now = new Date(), runS = null, exit = null, freePct = [], samples = null, leftOut = 0 } = {}) {
  const times = {};
  const partial = Number(leftOut) > 0;
  let complete = Array.isArray(files) && files.length > 0 && !partial;
  for (const f of files ?? []) {
    const state = f?.result?.state;
    if (!['pass', 'fail', 'skip', 'todo'].includes(state)) complete = false;
    const ms = Number(f?.result?.duration);
    if (!f?.filepath || !Number.isFinite(ms) || ms < 0) continue;
    times[path.relative(root, f.filepath).replace(/\\/g, '/')] = Math.round(ms / 100) / 10;
  }
  const known = freePct.map(Number).filter((n) => Number.isFinite(n));
  const minFree = known.length ? Math.round(Math.min(...known)) : null;
  return {
    time: now.toISOString(),
    complete,
    heavy_left_out: partial ? Number(leftOut) : undefined,
    overloaded: minFree != null && minFree < OVERLOAD_FREE_PCT,
    min_free_pct: minFree ?? undefined,
    free_samples: samples ?? undefined,
    run_s: runS ?? undefined,
    exit: exit ?? undefined,
    files: times,
  };
}

/** The checked-in slow list (scripts/slow-e2e.json), or null when it is missing or broken. */
function readSlowList(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, SLOW_FILE), 'utf8')); // node-safety-ok: a checked-in file --write makes without a BOM
  } catch {
    return null; // error-ignored: no list; --propose-slow then adds everything
  }
}

/**
 * SLOW-LIST-FRESH-1: one warning line naming the files the slow list misses though their measured median is at or over
 * the threshold, or null (none missing, or no readable list). A file made after the list was measured runs in every
 * local suite until someone runs --propose-slow, which also needs whole runs; so a local run that left the listed files
 * out counts here, since the file itself did run in it. Overloaded and stopped runs do not. Only ever a warning.
 */
export function slowListWarning(rows, current, { exists = null } = {}) {
  if (!Array.isArray(current?.files)) return null;
  const listed = new Set(current.files.map((f) => f?.file));
  const usable = (rows ?? []).filter((r) => r?.complete === true || Number(r?.heavy_left_out) > 0).map((r) => ({ ...r, complete: true, heavy_left_out: 0 }));
  const missed = proposeSlow(usable, { exists }).files.filter((f) => !listed.has(f.file));
  if (!missed.length) return null;
  return (
    `test-runs: warning: ${SLOW_FILE} misses ${missed.length} file(s) measured at ${PROPOSE_THRESHOLD_SEC} s or more: ` +
    `${missed.map((f) => `${f.file} (${f.medianSec} s)`).join(', ')}. See node scripts/test-runs.mjs --propose-slow.`
  );
}

/**
 * Appends a per-file times row and keeps the newest `keep` rows, then says through `warn` when the slow list misses a
 * slow file (slowListWarning). Gives true when written. Never throws.
 */
export function appendFileTimes(row, { root, env = process.env, file = null, keep = FILE_TIMES_KEEP, warn = console.log } = {}) {
  try {
    if (!enabled(root, env) || env.CI) return false;
    const target = file ?? fileTimesPath(root, env);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const clean = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined && v !== null));
    fs.appendFileSync(target, JSON.stringify(clean) + '\n');
    const lines = fs.readFileSync(target, 'utf8').split('\n').filter(Boolean);
    if (lines.length > keep) fs.writeFileSync(target, lines.slice(-keep).join('\n') + '\n');
    try {
      const line = slowListWarning(readRuns(target), readSlowList(root), { exists: (f) => fs.existsSync(path.join(root, f)) });
      if (line) warn(line);
    } catch {
      // error-ignored: the row is written; a warning that cannot be made or shown never fails a run
    }
    return true;
  } catch {
    // error-ignored: the log is a convenience; a run must never fail because of it
    return false;
  }
}

/**
 * The slow list proposal: each file's median over its last `runs` representative rows (complete, not overloaded),
 * listed when it is `thresholdSec` or more, slowest first. A file needs `minRuns` such rows (default: 3, or fewer when
 * there are fewer representative rows in all). Gives { files: [{ file, medianSec, runs }], used, skipped: { incomplete,
 * overloaded, partial }, gone, kept }. `exists` (file -> boolean, optional): a file it says is gone (deleted or renamed,
 * review 12.12) is left out and named in `gone`, since its old rows stay in the log until they age out. `current` (the
 * list's files, optional): a listed file with no representative row, or fewer than `minRuns` (OPT-1), is kept at its
 * listed median (named in `kept`), never dropped for want of a measurement (HEAVY-CI-1: a local run leaves the heavy
 * files out; an old complete:true row from before heavy_left_out may lack them too). A row that left heavy
 * files out (`heavy_left_out`) is never representative, also an old one without complete:false. Pure apart from `exists`.
 */
export function proposeSlow(rows, { runs = PROPOSE_RUNS, thresholdSec = PROPOSE_THRESHOLD_SEC, minRuns = null, exists = null, current = null } = {}) {
  const ordered = [...(rows ?? [])].filter((r) => r && typeof r.files === 'object').sort((a, b) => String(a.time).localeCompare(String(b.time)));
  const partial = (r) => Number(r.heavy_left_out) > 0;
  const skipped = {
    incomplete: ordered.filter((r) => !r.complete && !partial(r)).length,
    overloaded: ordered.filter((r) => r.complete && !partial(r) && r.overloaded).length,
    partial: ordered.filter(partial).length,
  };
  const good = ordered.filter((r) => r.complete === true && !r.overloaded && !partial(r));
  const need = minRuns ?? Math.min(3, Math.max(1, good.length));
  const per = new Map();
  for (const r of good) for (const [f, s] of Object.entries(r.files)) if (Number.isFinite(s)) per.set(f, [...(per.get(f) ?? []), s]);
  const listed = new Map((Array.isArray(current) ? current : []).filter((f) => f?.file).map((f) => [f.file, f]));
  const files = [];
  const gone = [];
  const kept = [];
  for (const [file, all] of per) {
    if (typeof exists === 'function' && !exists(file)) {
      gone.push(file);
      continue;
    }
    const last = all.slice(-runs);
    if (last.length < need) {
      // OPT-1: too few rows to judge a listed file keeps it at its listed median (an old complete:true row written
      // before heavy_left_out existed may have left it out: such a row gives the file no time, so it only counts less).
      if (listed.has(file)) {
        kept.push(file);
        files.push({ file, medianSec: Number(listed.get(file).medianSec) || 0, runs: last.length });
      }
      continue;
    }
    const m = median(last);
    if (m >= thresholdSec) files.push({ file, medianSec: Math.round(m), runs: last.length });
  }
  if (good.length) {
    for (const f of listed.values()) {
      if (per.has(f.file) || files.some((x) => x.file === f.file)) continue;
      if (typeof exists === 'function' && !exists(f.file)) {
        if (!gone.includes(f.file)) gone.push(f.file);
        continue;
      }
      kept.push(f.file);
      files.push({ file: f.file, medianSec: Number(f.medianSec) || 0, runs: 0 });
    }
  }
  files.sort((a, b) => b.medianSec - a.medianSec || a.file.localeCompare(b.file));
  return { files, used: good.length, skipped, gone: gone.sort(), kept: kept.sort() };
}

/** What the proposal changes in the current list: { added, removed, changed: [{ file, from, to }] } (changed: 25 % or more). Pure. */
export function slowDiff(current, proposed) {
  const now = new Map((current?.files ?? []).map((f) => [f.file, f.medianSec]));
  const next = new Map((proposed ?? []).map((f) => [f.file, f.medianSec]));
  const added = [...next.keys()].filter((f) => !now.has(f));
  const removed = [...now.keys()].filter((f) => !next.has(f));
  const changed = [...next.keys()]
    .filter((f) => now.has(f) && Math.abs(next.get(f) - now.get(f)) >= 0.25 * Math.max(1, now.get(f)))
    .map((f) => ({ file: f, from: now.get(f), to: next.get(f) }));
  return { added, removed, changed };
}

/** The proposed slow-e2e.json text (the current `about` kept, `measured` and `thresholdSec` set). Pure. */
export function slowListText(current, proposal, { thresholdSec = PROPOSE_THRESHOLD_SEC, today = new Date().toISOString().slice(0, 10), runs = PROPOSE_RUNS } = {}) {
  const about =
    `End-to-end test files whose median run time was ${thresholdSec} s or more over the last ${runs} representative local full runs ` +
    `(complete, not overloaded; node scripts/test-runs.mjs --propose-slow, TEST-EFF-3). The quick gate (test-changed --gate) skips them unless the file ` +
    'itself or a file it imports directly changed; the full gate (npm test) and CI always run them.';
  return `${JSON.stringify({ about: current?.about && /--propose-slow/.test(current.about) ? current.about : about, measured: today, thresholdSec, files: proposal.files.map(({ file, medianSec }) => ({ file, medianSec })) }, null, 2)}\n`;
}

/** `--propose-slow [--runs N] [--threshold S] [--write]`: the proposal as lines, and the text --write would write. */
export function proposeSlowLines({ root, env = process.env, runs = PROPOSE_RUNS, thresholdSec = PROPOSE_THRESHOLD_SEC } = {}) {
  const file = fileTimesPath(root, env);
  const rows = readRuns(file);
  const current = readSlowList(root);
  const exists = (f) => fs.existsSync(path.join(root, f));
  const p = proposeSlow(rows, { runs, thresholdSec, exists, current: current?.files ?? null });
  const d = slowDiff(current, p.files);
  const lines = [
    `Slow list proposal (${SLOW_FILE}) from ${file}: ${p.used} representative full run(s) (${p.skipped.incomplete} incomplete, ${p.skipped.overloaded} overloaded and ${p.skipped.partial} without the heavy E2E files left out), median of each file's last ${runs}, ${thresholdSec} s or more.`,
  ];
  if (!p.used)
    lines.push('  no representative run yet: a local full run with every file (RAVENSEAT_FULL_E2E=1 node scripts/test-phases.mjs) writes one; nothing is proposed.');
  else {
    lines.push(`  ${p.files.length} file(s) proposed; ${d.added.length} added, ${d.removed.length} removed, ${d.changed.length} with a changed median.`);
    if (p.gone.length) lines.push(`  ${p.gone.length} file(s) no longer in the repo left out: ${p.gone.join(', ')}`);
    if (p.kept.length) lines.push(`  ${p.kept.length} listed file(s) with too few representative runs kept at their listed median.`);
    for (const f of d.added) lines.push(`  + ${f} (${p.files.find((x) => x.file === f).medianSec} s)`);
    for (const f of d.removed) lines.push(`  - ${f}`);
    for (const c of d.changed) lines.push(`  ~ ${c.file}: ${c.from} s -> ${c.to} s`);
  }
  // Also names a slow file with too few whole runs for the proposal above.
  const warning = slowListWarning(rows, current, { exists });
  if (warning) lines.push(warning);
  return { lines, text: p.used ? slowListText(current, p, { thresholdSec, runs }) : null, proposal: p, diff: d };
}

// The command line (only when this file is run, never on import): --propose-slow.
if (require('../plugin/scripts/orchestrator/lib/projectRoot.js').startedAs(import.meta.url)) {
  const argv = process.argv.slice(2);
  const num = (name, d) => {
    const i = argv.indexOf(name);
    const n = i >= 0 ? Number(argv[i + 1]) : NaN;
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  if (argv[0] !== '--propose-slow') {
    console.error('use: node scripts/test-runs.mjs --propose-slow [--runs N] [--threshold S] [--write]');
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = proposeSlowLines({ root, runs: num('--runs', PROPOSE_RUNS), thresholdSec: num('--threshold', PROPOSE_THRESHOLD_SEC) });
  for (const l of r.lines) console.log(l);
  if (argv.includes('--write') && r.text) {
    fs.writeFileSync(path.join(root, SLOW_FILE), r.text);
    console.log(`Written: ${SLOW_FILE}.`);
  } else if (r.text) console.log(`Apply with --write (the owner or the orchestrator: the list changes what the quick gate skips).`);
}
