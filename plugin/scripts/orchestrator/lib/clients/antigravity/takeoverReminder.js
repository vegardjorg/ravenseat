// =============================================================
// clients/antigravity/takeoverReminder.js: when an Antigravity conversation is due the line "run ravenseat takeover".
//
// Why: Antigravity has no hook after a compaction, so nothing brings the queue's state back as hook-after-compact.mjs does
// for Claude Code. PreInvocation runs before every model call, and Antigravity's hooks doc says to keep a small state file
// so that a line is given once. ./policyAntigravity.js asks here on that event and sends the text.
//
// Due once for a conversation this project has not seen, and once for each compaction after that. Mark first, then
// remind: a state file that cannot be written gives no line, never the same one before every model call.
// A compaction is a row of type CHECKPOINT in the transcript the payload names (transcriptPath). That is seen in
// transcripts on disk (2026-12-24), not documented; if the format changes, the line for a new session is all that is left.
// Only rows after the last mark are read, and nothing of them is kept but the count.
// Known limit: two conversations that mark at the same moment can lose one mark, which gives that one a second line.
// Tested in lib/__tests__/antigravityHost.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** One small JSON in the data folder: { sessions: { <conversationId>: { at, size, run? } } } (lib/store/families.js small-state). */
const STATE_FILE = 'antigravity-takeover.json';
/**
 * The conversations kept, newest first; an older one that comes back is reminded again. The queue's own runs are counted
 * apart, as many again: builders and reviewers come and go, and must not push the orchestrator out.
 */
const KEEP = 50;
/** The most of a transcript read for one call; of a longer new part, the end. */
const READ_MAX = 16 * 1024 * 1024;
/** A quote inside a row's text is escaped there, so text that names the type does not match. */
const COMPACTED = /"type"\s*:\s*"CHECKPOINT"/;

/** `compaction` is also what a Codex session gets, on its SessionStart hook (../codex/policyCodex.js): name no client in it. */
const TEXT = Object.freeze({
  session:
    'Ravenseat: this project runs a work queue. If this conversation is its orchestrator, run `ravenseat takeover` before ' +
    'anything else: it gives the running tasks and the next step. This is said once per conversation.',
  compaction:
    'Ravenseat: this conversation was compacted. If it is the orchestrator of the work queue, run `ravenseat takeover` again ' +
    'now and trust what it says over the summary. This is said once per compaction.',
});

/** The transcript's size, and whether a compaction row stands after `from`. No transcript: size 0, none. */
function transcriptSince(file, from) {
  if (!file) return { size: 0, compacted: false };
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (e) {
    if (e?.code === 'ENOENT') return { size: 0, compacted: false }; // not written yet at the first model call
    throw e;
  }
  try {
    const { size } = fs.fstatSync(fd);
    if (from === null) return { size, compacted: false };
    const start = Math.max(size < from ? 0 : from, size - READ_MAX);
    const bytes = Buffer.alloc(size - start);
    const read = fs.readSync(fd, bytes, 0, bytes.length, start);
    return { size, compacted: COMPACTED.test(bytes.toString('utf8', 0, read)) };
  } finally {
    fs.closeSync(fd);
  }
}

/** The marks, newest first by time; a missing or broken file is no marks. */
function sessionsIn(file) {
  try {
    const { sessions } = require('../../stateFile.js').parseJson(fs.readFileSync(file, 'utf8'));
    return sessions && typeof sessions === 'object' && !Array.isArray(sessions) ? sessions : {};
  } catch {
    return {}; // error-ignored: no file yet, or a broken one; the write below replaces it
  }
}

/**
 * The line this model call is due, or null. Throws when the state cannot be read or written: the caller gives no line.
 * @param {{ conversationId: string, transcript: string|null, folder: string, isRun: () => boolean, now?: () => Date }} o
 *   folder: the queue's data folder; isRun: is this conversation a queue agent (asked only for one that is not marked)
 * @returns {string|null}
 */
function takeoverLine({ conversationId, transcript, folder, isRun, now = () => new Date() }) {
  const file = path.join(folder, STATE_FILE);
  const sessions = sessionsIn(file);
  const mark = Object.hasOwn(sessions, conversationId) ? sessions[conversationId] : null;
  if (mark?.run) return null;
  const { size, compacted } = transcriptSince(transcript, mark ? Number(mark.size) || 0 : null);
  if (mark && !compacted) return null;
  const run = !mark && isRun();
  const rest = Object.entries(sessions)
    .filter(([id]) => id !== conversationId)
    .sort(([, a], [, b]) => String(b?.at).localeCompare(String(a?.at)));
  const all = [[conversationId, { at: now().toISOString(), size, ...(run && { run: true }) }], ...rest];
  const kept = [false, true].flatMap((runs) => all.filter(([, m]) => Boolean(m?.run) === runs).slice(0, KEEP));
  require('../../store/fileBackend.js').writeText(file, `${JSON.stringify({ sessions: Object.fromEntries(kept) })}\n`, { mkdir: false });
  if (run) return null;
  return mark ? TEXT.compaction : TEXT.session;
}

module.exports = { takeoverLine, STATE_FILE, TEXT };
