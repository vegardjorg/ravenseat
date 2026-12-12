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
import { CONSISTENCY_TESTS, SLOW_LIST, upperDrive } from './test-changed.mjs';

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
