// =============================================================
// cli/idleOk.mjs: `ravenseat idle-ok --reason "<why>"` (STALL-WAKE-1, owner 16.12).
//
// Why: pulse-check says `STALL <n> min: ...` when the queue's fingerprint has not changed for stall.minutes while work
// could run (lib/stallFingerprint.js). When that idle is correct (the owner holds the work, a planned wait), the model
// answers with this command: it marks the fingerprint pulse-check stored last as a correct idle, so no STALL line comes
// until the fingerprint changes. Each mark is one row { at, fp, reason, by } in <dataFolder>/stall-idle-ok.log.jsonl
// (rotated to .1 past 256 KB, KS-S30).
// Writes only <dataFolder>/stall-fingerprint.json and that log. Exit codes: 0, 2 on a usage error or no fingerprint yet.
//
// Used by: queue.mjs (dispatch). Tested in: tests/orchestrator/lib/__tests__/stallFingerprint.test.ts (markIdle is pure)
// and idleOk.test.ts (appendIdleRow: the row, the rotation, never throws).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { a, CLI, FOLDER, require } from './context.mjs';

const SF = require('./lib/stallFingerprint.js');

const USE = 'Use: ravenseat idle-ok --reason "<why this idle is correct>"';

/** The arguments after the command word: { reason } or { error }. */
export function parseIdleOkArgs(args) {
  let reason = null;
  for (let i = 0; i < args.length; i += 1) {
    const x = args[i];
    if (x === '--reason') {
      const v = args[i + 1];
      if (v == null || v.startsWith('--')) return { error: '--reason needs a value' };
      reason = v;
      i += 1;
    } else return { error: x.startsWith('-') ? `unknown flag ${x}` : `unexpected argument "${x}"` };
  }
  if (!String(reason ?? '').trim()) return { error: '--reason "<why>" is required' };
  return { reason };
}

/** The stored counter state, or null when there is none or it cannot be read. */
export function readStallState(folder = FOLDER) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, SF.STATE_FILE), 'utf8'));
  } catch {
    return null; // error-ignored: no state yet (or a broken one): the counter starts a new period
  }
}

/** Writes the counter state atomically (lib/store/fileBackend.js writeText). Never throws; false when it failed. */
export function writeStallState(state, folder = FOLDER) {
  try {
    require('./lib/store/fileBackend.js').writeText(path.join(folder, SF.STATE_FILE), `${JSON.stringify(state)}\n`, { json: true });
    return true;
  } catch {
    return false; // error-ignored: the caller says so (idle-ok) or the next pulse writes it again
  }
}

/**
 * KS-S30 (cicd-RV46 L2): appends one row to the idle-ok log, rotating it to `.1` first (one older file kept, as
 * lib/autonomyLog.js does) when it would pass SF.IDLE_LOG_MAX_BYTES. Never throws: the mark holds without its row.
 */
export function appendIdleRow(row, folder = FOLDER) {
  try {
    const file = path.join(folder, SF.IDLE_LOG);
    const text = `${JSON.stringify(row)}\n`;
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      size = 0; // error-ignored: no log yet
    }
    if (SF.idleLogRotates(size, Buffer.byteLength(text))) require('./lib/stateFile.js').renameWithRetry(file, `${file}.1`);
    fs.appendFileSync(file, text);
    return true;
  } catch {
    return false; // error-ignored: the mark holds; only its log row is missing
  }
}

export function cmdIdleOk() {
  const opts = parseIdleOkArgs(a.slice(1));
  if (opts.error) {
    console.error(`ravenseat idle-ok: ${opts.error}. ${USE}`);
    process.exitCode = 2;
    return;
  }
  const by = process.env.QUEUE_SESSION ? `session ${process.env.QUEUE_SESSION}` : `pid ${process.pid}`;
  const r = SF.markIdle(readStallState(), { reason: opts.reason, now: Date.now(), by });
  if (r.error) {
    console.error(`ravenseat idle-ok: ${r.error}. ${USE}`);
    process.exitCode = 2;
    return;
  }
  if (!writeStallState(r.state)) {
    console.error(`ravenseat idle-ok: could not write ${path.join(FOLDER, SF.STATE_FILE)}; nothing was marked.`);
    process.exitCode = 1;
    return;
  }
  appendIdleRow(r.row);
  console.log(`IDLE OK: fingerprint ${r.state.fp} marked as a correct idle ("${r.row.reason}"). No STALL line until it changes. ${CLI} pulse-check speaks again when something moves.`);
  process.exitCode = 0;
}
