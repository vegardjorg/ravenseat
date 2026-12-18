// =============================================================
// clearHolder.js (CLEAR-WINDOW-3): only the session that holds the orchestrator role continues after /clear.
//
// WHY: a /clear starts a new session id, so the SessionStart(clear) payload cannot say which session cleared. Inside the
// clear window (lib/clearWindow.js) a /clear in a SECOND main session of the same project could therefore take over
// orchestrator.json (CLEAR-WINDOW-2 security#1:L1). Claude Code runs SessionEnd with reason `clear` for the OLD session
// right before SessionStart(clear) of the new one, and that payload carries the old session id. hook-after-compact.mjs
// records it here (<dataFolder>/clear-end.json); SessionStart(clear) then continues only when the newest record, under
// CLEAR_END_MAX_MS old and from the same project cwd, names the session the cursor holds. Any other clear gets one hint
// line (who holds the role, how to take it over on purpose) and changes nothing. Owner decision 18.12 on
// Q-CLEAR-WINDOW-TAKEOVER.
//
// Exports:
//   CLEAR_END_FILE, CLEAR_END_MAX_MS
//   clearHolder({ cursor, ended, now, cwd })  may this clear continue as the holder (pure)
//   holderHint({ holder, cli })                the one hint line for a clear from another session (pure)
//   recordClearEnd(folder, { session, cwd, now })  write the SessionEnd(clear) record
//   readClearEnd(folder)                       the record, or null
//   consumeClearEnd(folder)                    remove the record (a record is used once)
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const CLEAR_END_FILE = 'clear-end.json';
/** SessionEnd(clear) runs just before SessionStart(clear); an older record is from another clear. */
const CLEAR_END_MAX_MS = 30_000;

/** Two paths the same after resolving (case-insensitive on Windows); false when either is missing. Pure. */
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const n = (p) => {
    const r = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return n(a) === n(b);
}

/**
 * May this SessionStart(clear) continue as the orchestrator? With no holder in the cursor there is no role to take,
 * so it continues as before CLEAR-WINDOW-3 ({ allow: true, holder: null }). With a holder it continues only when
 * `ended` (the SessionEnd(clear) record) names exactly that session, is at most CLEAR_END_MAX_MS old (not in the
 * future) and comes from the same cwd. The new session's own id is never compared: it is always new after a clear.
 * Fails closed: a missing, stale or malformed record is a clear from another session. Pure.
 * @returns {{ allow: boolean, holder: string|null }}
 */
function clearHolder({ cursor, ended, now = Date.now(), cwd = null } = {}) {
  const holder = cursor && typeof cursor === 'object' && typeof cursor.session_id === 'string' && cursor.session_id ? cursor.session_id : null;
  if (!holder) return { allow: true, holder: null };
  if (!ended || typeof ended !== 'object' || ended.session !== holder) return { allow: false, holder };
  const age = Number.isFinite(ended.at) && Number.isFinite(now) ? now - ended.at : NaN;
  if (!(age >= 0 && age <= CLEAR_END_MAX_MS)) return { allow: false, holder };
  if (!samePath(ended.cwd, cwd)) return { allow: false, holder };
  return { allow: true, holder };
}

/** The hint for a /clear in a session that does not hold the role. One line; the id is shortened. Pure. */
function holderHint({ holder, cli = 'ravenseat' } = {}) {
  const id = typeof holder === 'string' && holder ? holder.slice(0, 8) : 'another session';
  return (
    `[hook-after-compact] /clear: the orchestrator role is held by session ${id}, so this session does not resume the ` +
    `queue and nothing was changed. To take the role over on purpose, run \`${cli} orchestrator pulse\` in this session.`
  );
}

/** Writes the SessionEnd(clear) record. Throws on a write error (the hook fails open). */
function recordClearEnd(folder, { session, cwd = null, now = Date.now() } = {}) {
  if (typeof session !== 'string' || !session) return;
  require('./store/fileBackend.js').writeText(
    path.join(folder, CLEAR_END_FILE),
    JSON.stringify({ session, cwd: typeof cwd === 'string' ? cwd : null, at: now }) + '\n',
    { mkdir: true },
  );
}

/** The SessionEnd(clear) record, or null when it is missing or unreadable. */
function readClearEnd(folder) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(folder, CLEAR_END_FILE), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** Removes the record, so one SessionEnd(clear) lets at most one SessionStart(clear) continue. */
function consumeClearEnd(folder) {
  fs.rmSync(path.join(folder, CLEAR_END_FILE), { force: true });
}

module.exports = {
  CLEAR_END_FILE,
  CLEAR_END_MAX_MS,
  clearHolder,
  holderHint,
  recordClearEnd,
  readClearEnd,
  consumeClearEnd,
};
