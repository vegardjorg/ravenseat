// =============================================================
// clients/antigravity/quota.js: how much of its quota Antigravity says is used (CLIENT-QUOTA-1).
//
// `agy usage --json` answers it (measured 27.12.2026 with agy 1.6.4: exit 0, 5 to 9 seconds, 0 tokens; it sends no prompt
// to a model). The answer has command.data.groups[], each { name, buckets[] }, a bucket being
//   { id, window: "weekly" | "5h", remaining_fraction: 0 to 1, reset_time (can be missing) }.
// Ravenseat starts Gemini models there, so the group "Gemini Models" is the one that counts.
//
// The call is slow, so the last answer is kept in the data folder for ten minutes, as percentages and times only. A call that
// failed is kept as failed for five, so fill does not wait up to 15 seconds for it each time (SPARE-CLIENT-1). The functions are async, so nothing can wait for the call inside the queue lock, which only runs synchronous code.
//
// Used by: the Antigravity adapter (`quota`), for lib/clientQuota.js. Tested in: lib/__tests__/clientQuota.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The kept answer in the data folder: { measured, windows }, or { failed } with the time of a call that gave none. */
const FILE = 'antigravity-quota.json';
const KEEP_MS = 10 * 60 * 1000;
const KEEP_FAILED_MS = 5 * 60 * 1000;
/** The hard limit on the call. */
const TIMEOUT_MS = 15_000;

const GROUP = 'Gemini Models';
const MINUTES = { '5h': 300, weekly: 10_080 };

/** One bucket as { minutes, used, resetsAt }, or null when it has another shape. */
function windowOf(b) {
  const minutes = Object.hasOwn(MINUTES, b?.window ?? '') ? MINUTES[b.window] : null;
  const left = b?.remaining_fraction;
  if (!minutes || !Number.isFinite(left) || left < 0 || left > 1) return null;
  const resetsAt = b.reset_time == null ? null : Date.parse(b.reset_time);
  if (resetsAt !== null && !Number.isFinite(resetsAt)) return null;
  return { minutes, used: Math.round((1 - left) * 1000) / 10, resetsAt };
}

/** The windows in what `agy usage --json` printed, or null for any other shape. */
function parse(text) {
  const answer = require('../../stateFile.js').parseJson(text);
  const groups = answer?.status === 'SUCCESS' ? answer.command?.data?.groups : null;
  const buckets = Array.isArray(groups) ? groups.find((g) => g?.name === GROUP)?.buckets : null;
  const windows = Array.isArray(buckets) ? buckets.map(windowOf) : [];
  return windows.length && !windows.includes(null) ? windows : null;
}

/**
 * Runs `agy usage --json` and gives what it printed. Rejects when agy is not found, fails or takes too long. It runs in the
 * temp folder, so a project's own agy settings and hooks do not take part.
 */
async function runUsage({
  env = process.env,
  execFile = require('node:child_process').execFile,
  find = (bin, o) => require('../../advReview.js').findProgram(bin, o),
  program = () => require('./index.js').programPath({ env }),
} = {}) {
  const found = find(program(), { env });
  if (!found) throw new Error('agy was not found');
  return new Promise((resolve, reject) => {
    const o = { encoding: 'utf8', timeout: TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true, env, cwd: os.tmpdir() };
    execFile(found.command, [...found.pre, 'usage', '--json'], o, (e, out) => (e ? reject(e) : resolve(out)));
  });
}

/** The kept answer while it is new enough: a reading, { failed } for a call that gave none, or null. */
function kept(folder, now) {
  try {
    const { measured, windows, failed } = require('../../stateFile.js').parseJson(fs.readFileSync(path.join(folder, FILE), 'utf8'));
    const within = (at, ms) => Number.isFinite(at) && at <= now && now - at < ms;
    if (within(failed, KEEP_FAILED_MS)) return { failed };
    const good = (w) => Number.isFinite(w?.used) && Number.isFinite(w.minutes) && (w.resetsAt === null || Number.isFinite(w.resetsAt));
    return within(measured, KEEP_MS) && windows.length && windows.every(good) ? { measured, windows } : null;
  } catch {
    return null; // error-ignored: nothing kept, so agy is asked
  }
}

/** Keeps an answer for the next call. */
function keep(folder, answer) {
  try {
    if (folder) require('../../store/fileBackend.js').writeJson(path.join(folder, FILE), answer);
  } catch {
    // error-ignored: not kept, so the next call asks agy again
  }
}

/**
 * The reading, from the kept answer or from agy itself, or null when it cannot be had.
 * @param {{ folder?: string|null, now?: number, env?: NodeJS.ProcessEnv, run?: () => Promise<string> }} [o] folder: the data folder
 * @returns {Promise<{ measured: number, windows: { minutes: number, used: number, resetsAt: number|null }[] } | null>}
 */
async function read({ folder = null, now = Date.now(), env = process.env, run = () => runUsage({ env }) } = {}) {
  const before = folder ? kept(folder, now) : null;
  if (before) return before.failed ? null : before;
  let windows;
  try {
    windows = parse(await run());
  } catch {
    windows = null; // error-ignored: agy is missing, signed out, too slow or printed no JSON: not known
  }
  const reading = windows && { measured: now, windows };
  keep(folder, reading ?? { failed: now });
  return reading;
}

module.exports = { FILE, KEEP_MS, KEEP_FAILED_MS, TIMEOUT_MS, runUsage, read };
