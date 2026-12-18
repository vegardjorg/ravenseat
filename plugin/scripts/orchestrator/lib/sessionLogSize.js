// =============================================================
// sessionLogSize.js: the restart advice when the orchestrator's own session log grows large (SESSION-SIZE-WARN-1).
//
// Why: a large session transcript keeps the base context big after every compaction (owner 18.12: about 650 MB on
// 17.12 gave about 60 compactions; a restart with continue brought the cost per merge down about 40%). So when the
// orchestrator's own transcript passes sessionLog.warnMb (default 200 MB; 0 turns it off), the pulse and the
// after-compact brief show one plain line, at most once per day:
//   "The session log is 230 MB: restart Claude Code with continue today to keep compactions cheap."
// Advice only: no dialog, no block, no refusal.
//
// Which file: only the current session's own transcript, from the hook payload's transcript_path (the brief) or the
// session id the orchestrator cursor holds (the pulse), as <transcripts folder>/<session id>.jsonl
// (clients/claude/transcript.js). Never a guess across other sessions. Only its size is read (stat), never the content.
//
// The once-per-day record is <dataFolder>/session-log-warn.json { day: "YYYY-MM-DD" } (local date), shared by the pulse
// and the brief, so the owner sees the line once a day whichever comes first. Written only when the line is shown.
//
// measure, warnOnce, pulseLines and withWarning never throw: a missing file, a bad setting or a write error gives no
// line (or the line without the record). fs and now are passed in, so the tests need no real transcript.
// Tested in tests/orchestrator/lib/__tests__/sessionLogSize.test.ts.
// =============================================================
'use strict';

const nodeFs = require('node:fs');
const path = require('node:path');

const MB = 1024 * 1024;
/** The default threshold in MB (sessionLog.warnMb). */
const DEFAULT_MB = 200;
/** The once-per-day record in the data folder. */
const STATE_FILE = 'session-log-warn.json';
/** A Claude Code session id is a uuid; anything else (a path, "..") is never joined into a file name. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;

/**
 * The threshold in bytes from the config: sessionLog.warnMb (MB, a positive number), 0 = off (returns 0). A missing,
 * negative or non-numeric value gives the default (200 MB).
 */
function thresholdBytes(config) {
  const raw = config?.sessionLog?.warnMb;
  if (raw === 0 || raw === '0') return 0;
  const mb = Number(raw);
  if (raw == null || raw === '' || !Number.isFinite(mb) || mb < 0) return DEFAULT_MB * MB;
  return mb * MB;
}

/**
 * The current session's transcript: the payload's transcript_path when given, else <transcripts folder of mainTree>/
 * <session>.jsonl for a valid session id, else null.
 * @param {{ transcript?: string|null, session?: string|null, mainTree?: string|null, dir?: string|null, host?: object }} o
 *   host: currentHost's { env, cursor } (default: this process; HN-3b)
 */
function transcriptFor({ transcript = null, session = null, mainTree = null, dir = null, host } = {}) {
  if (typeof transcript === 'string' && transcript) return transcript;
  if (typeof session !== 'string' || !SESSION_ID.test(session)) return null;
  let folder = dir;
  if (!folder) {
    if (!mainTree) return null;
    try {
      // The host session's adapter (lib/hostSession.js, HN-3b); a host without transcripts has no file, so no warning.
      folder = require('./hostSession.js').hostPart('transcripts', host)?.transcriptsDir(mainTree) ?? null;
    } catch {
      return null; // error-ignored: no folder, no file, no warning
    }
  }
  return folder ? path.join(folder, `${session}.jsonl`) : null;
}

/**
 * The size of the file against the threshold: { bytes, over, limit }. bytes is null for a missing or unreadable file
 * (then over is false); limit 0 means off (over is false). Reads only the size (stat).
 */
function measure({ file, config, fs = nodeFs } = {}) {
  const limit = thresholdBytes(config);
  let bytes = null;
  if (typeof file === 'string' && file) {
    try {
      bytes = fs.statSync(file).size;
    } catch {
      bytes = null; // error-ignored: a missing transcript gives no warning
    }
  }
  return { bytes, over: limit > 0 && bytes != null && bytes > limit, limit };
}

/** The plain advice line for a size in bytes. */
function warningLine(bytes) {
  return `The session log is ${Math.round(bytes / MB)} MB: restart Claude Code with continue today to keep compactions cheap.`;
}

/** The local date as YYYY-MM-DD. */
function dayOf(now) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * The advice line when the file is over the threshold and it has not been shown today, else null. Records the day in
 * <folder>/session-log-warn.json when it returns the line (no folder: no record, the line every time). Never throws.
 * @param {{ file?: string|null, config?: object, folder?: string|null, now?: number, fs?: object }} o
 */
function warnOnce({ file, config, folder = null, now = Date.now(), fs = nodeFs } = {}) {
  try {
    const m = measure({ file, config, fs });
    if (!m.over) return null;
    const day = dayOf(now);
    const state = folder ? path.join(folder, STATE_FILE) : null;
    if (state) {
      let seen = null;
      try {
        seen = JSON.parse(fs.readFileSync(state, 'utf8'))?.day ?? null;
      } catch {
        seen = null; // error-ignored: no record yet (or a broken one) means not shown today
      }
      if (seen === day) return null;
      try {
        fs.writeFileSync(state, JSON.stringify({ day, bytes: m.bytes }) + '\n');
      } catch {
        // error-ignored: the advice still shows; it may then show again in the next round
      }
    }
    return warningLine(m.bytes);
  } catch {
    return null; // error-ignored: advice only, never stops the pulse or the brief
  }
}

/**
 * The pulse's lines: [] or [the advice line], for the session the orchestrator cursor holds. Never throws.
 * @param {{ config?: object, folder?: string|null, session?: string|null, mainTree?: string|null, dir?: string|null,
 *   now?: number, fs?: object }} o
 */
function pulseLines({ config, folder = null, session = null, mainTree = null, dir = null, now = Date.now(), fs = nodeFs } = {}) {
  try {
    const file = transcriptFor({ session, mainTree, dir });
    const line = file ? warnOnce({ file, config, folder, now, fs }) : null;
    return line ? [line] : [];
  } catch {
    return [];
  }
}

/**
 * The brief's text with the advice line at the end when it is due, else the text unchanged. Never throws.
 * @param {string} text
 * @param {{ transcript?: string|null, session?: string|null, mainTree?: string|null, config?: object,
 *   folder?: string|null, now?: number, fs?: object }} o
 */
function withWarning(text, { transcript = null, session = null, mainTree = null, config, folder = null, now = Date.now(), fs = nodeFs } = {}) {
  try {
    const file = transcriptFor({ transcript, session, mainTree });
    const line = file ? warnOnce({ file, config, folder, now, fs }) : null;
    return line ? `${text}\n\n${line}` : text;
  } catch {
    return text;
  }
}

module.exports = {
  DEFAULT_MB,
  STATE_FILE,
  thresholdBytes,
  transcriptFor,
  measure,
  warningLine,
  dayOf,
  warnOnce,
  pulseLines,
  withWarning,
};
