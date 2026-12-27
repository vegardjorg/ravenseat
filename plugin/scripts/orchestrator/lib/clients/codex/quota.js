// =============================================================
// clients/codex/quota.js: how much of its quota Codex says is used (CLIENT-QUOTA-1).
//
// Codex writes its quota in its own session files, <Codex home>/sessions/<year>/<month>/<day>/rollout-*.jsonl, as rows
//   { timestamp, type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id, primary, secondary } } }
// with { used_percent, window_minutes, resets_at (Unix seconds) } in primary and secondary (measured 27.12.2026; not a
// public format). A window is known by window_minutes, never by those two names.
//
// The files hold whole conversations. Only percentages, window lengths and times leave this file: nothing else is kept,
// printed or logged, and no other file in Codex's home is opened. Anything unreadable or in another shape is no reading.
//
// Used by: the Codex adapter (`quota`), for lib/clientQuota.js. Tested in: lib/__tests__/clientQuota.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** How much is looked at: the newest day folders, the files in them that changed last, and the end of each. */
const DAYS = 7;
const FILES = 5;
const TAIL_BYTES = 512 * 1024;

/** The plan's own limit. A row can also be about the limit of one model, which has another id. */
const LIMIT_ID = 'codex';

/** The newest day folders under the sessions folder. */
function dayFolders(root) {
  const down = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d+$/.test(e.name))
      .map((e) => path.join(dir, e.name))
      .sort()
      .reverse();
  const out = [];
  for (const year of down(root))
    for (const month of down(year))
      for (const day of down(month)) {
        out.push(day);
        if (out.length === DAYS) return out;
      }
  return out;
}

/** The session files that changed last. */
function newestFiles(root) {
  return dayFolders(root)
    .flatMap((dir) => fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(dir, n)))
    .map((file) => ({ file, at: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.at - a.at)
    .slice(0, FILES)
    .map((x) => x.file);
}

/** The whole lines in the end of a file. */
function lastLines(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const start = Math.max(0, size - TAIL_BYTES);
    const bytes = Buffer.alloc(size - start);
    const lines = bytes.toString('utf8', 0, fs.readSync(fd, bytes, 0, bytes.length, start)).split('\n');
    return start > 0 ? lines.slice(1) : lines;
  } finally {
    fs.closeSync(fd);
  }
}

/** One window as { minutes, used, resetsAt }, or null when it has another shape. */
function windowOf(w) {
  const { used_percent: used, window_minutes: minutes, resets_at: resets } = w ?? {};
  if (!Number.isFinite(used) || used < 0 || !Number.isInteger(minutes) || minutes <= 0) return null;
  if (resets != null && !Number.isFinite(resets)) return null;
  return { minutes, used: Math.min(used, 100), resetsAt: resets == null ? null : resets * 1000 };
}

/** The reading in one line, or null. One window in an unknown shape makes the whole row unknown. */
function readingOf(line) {
  if (!line.includes('"rate_limits"')) return null;
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return null; // error-ignored: a half-written row is no reading
  }
  const limits = row?.type === 'event_msg' && row.payload?.type === 'token_count' ? row.payload.rate_limits : null;
  if (!limits || (limits.limit_id ?? LIMIT_ID) !== LIMIT_ID) return null;
  const windows = [limits.primary, limits.secondary].filter((w) => w != null).map(windowOf);
  const measured = Date.parse(row.timestamp);
  if (!Number.isFinite(measured) || !windows.length || windows.includes(null)) return null;
  return { measured, windows };
}

/** The newest reading in one file, or null. A file that cannot be read (Codex may hold it) does not hide the others. */
function readFile(file) {
  try {
    return lastLines(file).reverse().reduce((found, line) => found ?? readingOf(line), null);
  } catch {
    return null; // error-ignored: no reading from this file
  }
}

/**
 * The newest reading in the newest session files, or null.
 * @param {{ env?: NodeJS.ProcessEnv, home?: string }} [o]
 * @returns {{ measured: number, windows: { minutes: number, used: number, resetsAt: number|null }[] } | null}
 */
function read({ env, home } = {}) {
  try {
    const root = path.join(require('./setupApply.js').codexHome({ env, home }), 'sessions');
    const found = newestFiles(root).map(readFile).filter(Boolean);
    return found.sort((a, b) => b.measured - a.measured)[0] ?? null;
  } catch {
    return null; // error-ignored: no sessions folder, or a Codex home that is not a full path
  }
}

module.exports = { read };
