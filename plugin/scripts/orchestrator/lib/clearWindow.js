// =============================================================
// clearWindow.js (CLEAR-WINDOW-1): the clear window after a push.
//
// WHY: compaction stays the default for the orchestrator session. At a natural cut (right after a push of the base
// branch, with nothing active or in review) a very large session log is better cleared than compacted again, so the
// push output ends with one line that offers /clear. A plugin cannot run /clear: the line only offers it, and the owner
// types it. The fresh session then gets the same resume text as after a compaction (hook-after-compact.mjs, SessionStart
// with source clear), read from handover.json and queue.json, but only inside the window: the last push under 1 h ago, or
// a window that was offered and not used yet.
//
//   CLEAR_WINDOW_BYTES  the threshold (150 MB), a constant
//   offerClear          the offer line or null (pure)
//   workCounts          active (running, picked) and review counts from queue.json (pure)
//   isBasePush          did this shell call push the base branch (pure)
//   outputText          the text of a tool response (pure)
//   clearResume         may a SessionStart(clear) resume, and from which session (pure)
//   recordPush/markUsed/readState  the state file <dataFolder>/clear-window.json (family small-state)
//
// Used by hook-after-compact.mjs (PostToolUse on the shell tools, and SessionStart clear).
// Tested in tests/orchestrator/lib/__tests__/clearWindow.test.ts and tests/orchestrator/__tests__/afterCompactSessions-e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The session log size over which the clear window is offered (owner 17.12: "after 150mb log"). */
const CLEAR_WINDOW_BYTES = 150 * 1024 * 1024;
/** A clear this soon after the last push resumes without an offer. */
const RESUME_AFTER_PUSH_MS = 60 * 60 * 1000;
/** An offered window that is not used goes stale after this long. */
const OFFER_MAX_MS = 24 * 60 * 60 * 1000;
/** The state file in the data folder (lib/store/families.js, family small-state). */
const STATE_FILE = 'clear-window.json';

const ACTIVE = new Set(['running', 'picked']);

/** A count from a number or a list; null when unknown. */
function count(v) {
  if (Array.isArray(v)) return v.length;
  return Number.isInteger(v) && v >= 0 ? v : null;
}

/**
 * The offer line after a successful push, or null: only over CLEAR_WINDOW_BYTES and with nothing active or in review.
 * An unknown size or count gives no line (the offer is a convenience, never a guess). Pure.
 */
function offerClear({ transcriptBytes, active, review } = {}) {
  if (!Number.isFinite(transcriptBytes) || transcriptBytes <= CLEAR_WINDOW_BYTES) return null;
  const a = count(active);
  const r = count(review);
  if (a !== 0 || r !== 0) return null;
  const mb = Math.round(transcriptBytes / (1024 * 1024));
  return (
    `Clear window: the session log is ${mb} MB and the queue is empty; type /clear now if you want a fresh context. ` +
    'The queue resumes from handover.json.'
  );
}

/** Active (running, picked) and review counts of a queue; nulls when the queue cannot be read. Pure. */
function workCounts(queue) {
  if (!queue || !Array.isArray(queue.tasks)) return { active: null, review: null };
  let active = 0;
  let review = 0;
  for (const t of queue.tasks) {
    if (!t || typeof t !== 'object') continue;
    if (ACTIVE.has(t.status)) active++;
    else if (t.status === 'review') review++;
  }
  return { active, review };
}

/** The text of a shell tool response: a string, stdout and stderr, or an output field. Pure. */
function outputText(response) {
  if (typeof response === 'string') return response;
  if (!response || typeof response !== 'object') return '';
  const parts = [response.stdout, response.stderr].filter((s) => typeof s === 'string' && s);
  if (parts.length) return parts.join('\n');
  return typeof response.output === 'string' ? response.output : '';
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * True when `command` is a git push (not a dry run) and its output shows the base branch updated (`<x> -> <base>`), with
 * no rejection or error. Another branch (a batch/ CI proof), "Everything up-to-date" or a failure is false. Pure.
 */
function isBasePush({ command, output, base = 'main' } = {}) {
  if (typeof command !== 'string' || typeof output !== 'string' || typeof base !== 'string' || !base) return false;
  if (!/\bgit\b[^\n|;&]*?\spush\b/.test(command)) return false;
  if (/(?:^|\s)(?:--dry-run|-n)(?=\s|$)/.test(command)) return false;
  if (/\[(?:remote )?rejected\]|^\s*(?:error|fatal):/m.test(output)) return false;
  return new RegExp(`->\\s+${escape(base)}(?=\\s|$)`, 'm').test(output);
}

/**
 * Two paths the same after resolving (case-insensitive on Windows); false when either is missing. Pure. Not
 * lib/projectRoot.js samePath on purpose: that one reads the disk (realpath) and treats two missing inputs as equal,
 * while clearResume must stay pure and must give no resume when a cwd is unknown.
 */
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const n = (p) => {
    const r = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return n(a) === n(b);
}

/**
 * May a SessionStart(clear) resume: the last push under 1 h ago, or an offered window not stale, and the window not used
 * yet (one clear per window). Only the session that cleared after the push may take it: the same project cwd as the
 * push, and (a clear starts a new session id and a new transcript) the same session or a transcript in the same
 * transcripts folder. `bound` is true when the queue cursor still holds the session that pushed (the orchestrator), so
 * the fresh session gets the full resume text; else only what an unbound session gets. Null: no resume. Pure.
 */
function clearResume({ record, cursor, now = Date.now(), cwd = null, session = null, transcript = null } = {}) {
  if (!record || typeof record !== 'object' || typeof record.session !== 'string' || !record.session) return null;
  if (Number.isFinite(record.usedAt)) return null;
  if (!samePath(record.cwd, cwd)) return null;
  const sameSession = typeof session === 'string' && session === record.session;
  const sameFolder =
    typeof record.transcript === 'string' && typeof transcript === 'string' && samePath(path.dirname(record.transcript), path.dirname(transcript));
  if (!sameSession && !sameFolder) return null;
  const age = (t) => (Number.isFinite(t) && t <= now ? now - t : null);
  const pushAge = age(record.pushAt);
  const offerAge = age(record.offeredAt);
  const recentPush = pushAge !== null && pushAge < RESUME_AFTER_PUSH_MS;
  const openOffer = offerAge !== null && offerAge < OFFER_MAX_MS;
  if (!recentPush && !openOffer) return null;
  return {
    bound: Boolean(cursor && cursor.session_id === record.session),
    session: record.session,
    transcript: typeof record.transcript === 'string' ? record.transcript : null,
  };
}

/**
 * FIXROUND-5M-CLAMP-1: allows the bound orchestrator itself to rebind on /clear even without a recent push when the
 * queue is idle (0 active, 0 in review). Requires a verified SessionEnd(clear) holder match (never a foreign session
 * and never without an active cursor). Pure.
 */
function idleClearResume({ cursor, holder, queue } = {}) {
  const sid = cursor && typeof cursor === 'object' && typeof cursor.session_id === 'string' && cursor.session_id ? cursor.session_id : null;
  if (!sid || !holder?.allow || holder.holder !== sid) return null;
  const counts = workCounts(queue);
  if (counts.active !== 0 || counts.review !== 0) return null;
  return { bound: true, session: sid, transcript: null, idle: true };
}

/** The state file's record, or null when it is missing or unreadable. */
function readState(folder) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function writeState(folder, record) {
  require('./store/fileBackend.js').writeText(path.join(folder, STATE_FILE), JSON.stringify(record) + '\n', { mkdir: true });
}

/** Records a push of the base branch by `session` (and the offer when one was given). A new push opens a new window. */
function recordPush(folder, { session, transcript, cwd = null, now = Date.now(), offered = false }) {
  writeState(folder, {
    session: typeof session === 'string' ? session : null,
    transcript: typeof transcript === 'string' ? transcript : null,
    cwd: typeof cwd === 'string' ? cwd : null,
    pushAt: now,
    offeredAt: offered ? now : null,
    usedAt: null,
  });
}

/** Marks the window used by a clear that resumed from it. */
function markUsed(folder, now = Date.now()) {
  const old = readState(folder);
  if (old) writeState(folder, { ...old, usedAt: now });
}

module.exports = {
  CLEAR_WINDOW_BYTES,
  RESUME_AFTER_PUSH_MS,
  OFFER_MAX_MS,
  STATE_FILE,
  offerClear,
  workCounts,
  outputText,
  isBasePush,
  clearResume,
  idleClearResume,
  samePath,
  readState,
  recordPush,
  markUsed,
};
