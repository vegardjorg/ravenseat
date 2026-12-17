// =============================================================
// cli/autonomy.mjs: `ravenseat autonomy`, what the automatic steps decided and why (AUTONOMY-LOG-1, owner 16.12).
//
//   ravenseat autonomy [--task <id>] [--since <30m|2h|1d|ISO>] [--skips] [--json] [--max <n>]
//
// Why: an automatic step (receive, defer, wire, fix, hold, unblock) that did not act left no trace. This reads the
// decision log <dataFolder>/auto-transitions.log.jsonl (lib/autonomyLog.js) and shows the decisions newest first, one
// line each with the reason (skips) or the run and outcome (acts), after three lines on the switch, the state file
// (auto-transitions.json parses or not: a broken file stops every automatic step) and the short lock (who holds it).
// --skips: only the declines with a reason. --json: { mode, state, lock, log_error, total, decisions }.
// Read-only. Exit codes: 0, 2 on a usage error.
//
// Used by: queue.mjs (dispatch). Tested in: tests/orchestrator/lib/__tests__/autonomyLog.test.ts (the report is pure).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { a, CONFIG, FOLDER, require } from './context.mjs';

const AL = require('./lib/autonomyLog.js');
const AU = require('./lib/autonomy.js');

/** A lock older than this is stale (lib/autonomy.js LOCK_STALE_MS). */
const LOCK_STALE_MS = AU.LOCK_STALE_MS;

/** The lock file's holder, or null when there is none. */
function lockHolder(now) {
  const file = path.join(FOLDER, 'auto-transitions.lock');
  try {
    const st = fs.statSync(file);
    let j = {};
    try {
      j = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
    } catch {
      j = {}; // error-ignored: a lock being written; the holder is shown as unknown
    }
    return { pid: j.pid ?? null, at: j.at ?? new Date(st.mtimeMs).toISOString(), stale: now - st.mtimeMs >= LOCK_STALE_MS };
  } catch {
    return null; // error-ignored: no lock file, so the lock is free
  }
}

export function cmdAutonomy() {
  const now = Date.now();
  const opts = AL.parseAutonomyArgs(a.slice(1), now);
  if (opts.error) {
    console.error(`ravenseat autonomy: ${opts.error}. ${AL.USE}`);
    process.exitCode = 2;
    return;
  }
  const entries = AU.readState(FOLDER);
  const state = { file: path.join(FOLDER, AU.STATE_FILE), parses: entries != null, entries: entries == null ? null : entries.length };
  let rows = [];
  let logError = null;
  try {
    rows = AL.readRows(FOLDER);
  } catch (e) {
    logError = String(e?.message ?? e).split('\n')[0];
  }
  const r = AL.autonomyReport({ rows, mode: AU.modeOf(CONFIG), state, lock: lockHolder(now), opts, logError });
  console.log(r.json ? JSON.stringify(r.json, null, 2) : r.text);
  process.exitCode = 0;
}
