'use strict';
// =============================================================
// lib/gateLogKeep.js: the one keep rule for <dataFolder>/gate-logs/ (DEVTEST-LOG-1, CLEANUP-1).
//
// WHY: gates.mjs prunes before a run's first gate log and cli/cleanupSweep.mjs sweeps the same folder; each had its own
// copy of the name pattern, the 20 runs and the days kept, and the copies already differed (CLEANUP-1 review). Both read
// this file now, so the rule lives in one place.
//
// THE RULE: a plain file named <stamp>-<pid>-<n>.log; files older than KEEP_DAYS go, and of the rest only the newest
// keepRuns runs stay (a run is the <stamp>-<pid> prefix, which sorts by time). `reserve` leaves room for runs about to
// write (gates.mjs passes 1: its own files are not written yet). QUEUE_GATE_LOG_KEEP_RUNS sets the run count (tests).
// Test: tests/orchestrator/lib/__tests__/gateLogKeep.test.ts
// =============================================================

const fs = require('node:fs');
const path = require('node:path');

/** LOG-PRUNE-1 (owner 17.12): 3 days, was 7; the newest KEEP_RUNS runs still stay inside it. */
const KEEP_DAYS = 3;
const KEEP_RUNS = 20;
const NAME = /^(\d{8}T\d{6}Z-\d+)-\d+\.log$/;

/** The run count to keep: QUEUE_GATE_LOG_KEEP_RUNS when it is a positive number, else KEEP_RUNS. */
function keepRunsOf(env = process.env) {
  const n = Number(env.QUEUE_GATE_LOG_KEEP_RUNS);
  return n > 0 ? n : KEEP_RUNS;
}

/**
 * The gate log files in `dir` ({ full, run, mtime }), plain files with the gate log name only. Never throws.
 * @param {string} dir
 */
function listGateLogs(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const files = [];
  for (const name of names) {
    const m = NAME.exec(name);
    if (!m) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.lstatSync(full);
      if (st.isFile()) files.push({ full, run: m[1], mtime: st.mtimeMs });
    } catch {
      // error-ignored: gone meanwhile
    }
  }
  return files;
}

/**
 * The verdict per file: { file, keep, reason }. Pure.
 * @param {{ full: string, run: string, mtime: number }[]} files
 * @param {{ now?: number, keepRuns?: number, reserve?: number }} [o]
 */
function verdicts(files, { now = Date.now(), keepRuns = keepRunsOf(), reserve = 0 } = {}) {
  const old = (f) => now - f.mtime > KEEP_DAYS * 86_400_000;
  const runs = [...new Set(files.filter((f) => !old(f)).map((f) => f.run))].sort().reverse();
  const kept = new Set(runs.slice(0, Math.max(0, keepRuns - reserve)));
  return files.map((file) => {
    if (old(file)) return { file, keep: false, reason: `older than ${KEEP_DAYS} days` };
    if (kept.has(file.run)) return { file, keep: true, reason: `one of the last ${keepRuns} runs, under ${KEEP_DAYS} days` };
    return { file, keep: false, reason: `not one of the last ${keepRuns} runs` };
  });
}

module.exports = { KEEP_DAYS, KEEP_RUNS, NAME, keepRunsOf, listGateLogs, verdicts };
