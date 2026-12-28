// =============================================================
// sessionLogSize.js: two plain lines about the orchestrator's own session, at most one of them a day.
//
// 1. The start line (BASE-CONTEXT-1): the first model call after the newest compaction was over START_LIMIT (110k
//    tokens). It names the measured start and the largest parts the compaction carried over: a large skill body by name,
//    the summary, the kept messages. Every turn until the next compaction pays for that start.
// 2. The log line (SESSION-SIZE-WARN-1): the transcript file passed sessionLog.warnMb (default 200 MB; 0 turns it off).
//
// What it costs: the file itself costs disk space and the time to read it. What each compaction carries over (the summary,
// the kept messages, loaded skills) costs tokens on every turn. Measured 27.12.2026 in one session with 56 compactions (the
// first model call after each): the first ten started at about 81k tokens, the last ten at about 91k, flat after about
// 120 MB. So the log line names the start after the newest compaction when it can be read (LOG-SIZE-TEXT-1). A restart with continue goes on in the same session and the same
// file, so it clears nothing: in a 233 MB transcript the last call before two such restarts was 210k and 193k tokens and the
// first one after 212k and 197k, with the same skill bodies back at the next compaction. A new session (/clear, or a start
// without continue) has its own file and none of it (first call 50k to 53k in four of five). The older advice here,
// "restart with continue to keep compactions cheap", was wrong.
//
// Advice only: no dialog, no block, no refusal.
//
// Which file: only the current session's own transcript, from the hook payload's transcript_path (the brief) or the
// session id the orchestrator cursor holds (the pulse), as <transcripts folder>/<session id>.jsonl
// (clients/claude/transcript.js). Never a guess across other sessions. The brief reads only its size (stat); the
// start line and the number in the pulse's log line come from its last START_TAIL_BYTES.
//
// WHEN the start can be measured: Claude Code writes the compaction row after the SessionStart(compact) hooks have run, and
// the first call comes later still. So the brief could only see the start of the period that just ended: it gives the log
// line only (start: false), and the pulse, which the brief asks for, gives the start line. The day after
// a log line the brief gives none and leaves the day to the pulse; where no pulse runs, it gives the line every other day.
//
// The record is <dataFolder>/session-log-warn.json { day, bytes, kind, waiting, session, owner } (local date), shared by the
// pulse and the brief. When both lines are due the start line wins and `waiting` gives the log line the next day. The pulse
// prints to the model only: `owner` is then false, and hook-after-compact.mjs (PostToolUse after the pulse command) gives
// the owner the line once (ownerLine). The record holds no text to show: ownerLine builds the line again from the transcript,
// so nothing written into the file can reach the owner.
//
// Nothing here throws: a missing file, a cut row, a bad setting or a write error gives no line (or the line without the
// record). fs, tail and now are passed in, so the tests need no real transcript.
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
/** A first call after a compaction over this many tokens gives the start line: about where 250k and 300k windows cost the same. */
const START_LIMIT = 110_000;
/** How much of the end of the transcript the start line reads: a compaction period was about 4 MB (24.12.2026). */
const START_TAIL_BYTES = 8 * 1024 * 1024;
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

/** What a new session clears and a restart with continue does not; the queue resumes by itself when nothing runs. */
const NEW_SESSION = 'A new session (/clear when no task runs)';

/** A token or character count as "91k". */
const k = (n) => `${Math.round(n / 1000)}k`;

/** The plain advice line for a size in bytes; `tokens`: the measured start after the newest compaction (startTokens), when known. */
function warningLine(bytes, tokens = null) {
  return (
    `The session log is ${Math.round(bytes / MB)} MB, which costs disk space and reading time. What a compaction carries over costs tokens on every turn` +
    `${tokens > 0 ? `: the context started at about ${k(tokens)} tokens after the newest one` : ''}. ` +
    `${NEW_SESSION} drops the summary, the kept messages and the loaded skills; a restart with continue keeps them.`
  );
}

/** The end of the transcript as text (lib/trackGuard.js readTail). Throws when it cannot be read. */
function readStartTail(file) {
  return require('./trackGuard.js').readTail(file, START_TAIL_BYTES);
}

/** The characters of a row that go to the model: text, tool calls, tool results, and a message queued during a turn. */
function contentChars(E, e) {
  const queued = e.raw?.attachment?.type === 'queued_command' ? e.raw.attachment.prompt : null;
  if (queued) return E.resultText(queued).length;
  if (!e.parts) return e.text.length;
  return e.parts.reduce((n, p) => {
    if (p.kind === 'text') return n + String(p.text ?? '').length;
    if (p.kind === 'tool') return n + JSON.stringify(p.input ?? {}).length;
    return p.kind === 'result' ? n + E.resultText(p.content).length : n;
  }, 0);
}

/** The line numbers [boundary, first call] of the newest compaction in `lines` with the parsed rows, or null. */
function newestStart(lines, E) {
  let b = lines.length - 1;
  let row = null;
  for (; b >= 0; b--) {
    if (!lines[b].includes(E.MARK.compactionQuoted)) continue;
    row = E.entry(E.parse(lines[b]));
    if (row.compaction && !row.sidechain) break;
  }
  if (b < 0) return null;
  for (let i = b + 1; i < lines.length; i++) {
    if (!lines[i].includes(E.MARK.usage) || !lines[i].includes(E.MARK.assistant)) continue;
    const e = E.entry(E.parse(lines[i]));
    if (e.kind !== 'assistant' || !e.usage || e.synthetic || e.apiError || e.sidechain) continue;
    return { from: b, to: i, row, usage: e.usage };
  }
  return null;
}

/** The input tokens of a call, cached ones too. */
const inputTokens = (usage) => (usage.input || 0) + (usage.cacheRead || 0) + (usage.cacheWritten || 0);

/** The input tokens of the first real call after the newest compaction in the text, or null when it cannot be told. Pure. */
function startTokens(text, { host } = {}) {
  const E = require('./hostSession.js').hostPart('entries', host);
  if (!E || typeof E.parse !== 'function') return null;
  const s = newestStart(String(text ?? '').split('\n'), E);
  return s ? inputTokens(s.usage) : null;
}

/** The log line with the measured start in it; a transcript that cannot be read gives the line without the number. */
function logLine(bytes, file, tail) {
  let tokens = null;
  try {
    tokens = startTokens(tail(file));
  } catch {
    tokens = null; // error-ignored: the line still says what the size costs
  }
  return warningLine(bytes, tokens);
}

/**
 * The start line for transcript text, or null: the newest compaction, the input tokens of the first real call after it
 * (over `limit`), and the largest parts it carried over. No compaction in the text, no call after it yet, or a row that
 * cannot be read gives null. Kept messages are named only when every one of them is in the text. Pure.
 * @param {string} text @param {{ limit?: number, now?: number, host?: object }} [o] now: a compaction on another day is
 *   named with its date; host: as in transcriptFor; a host whose rows cannot
 *   be read gives null
 */
function startLine(text, { limit = START_LIMIT, now = Date.now(), host } = {}) {
  const E = require('./hostSession.js').hostPart('entries', host);
  if (!E || typeof E.parse !== 'function') return null;
  const lines = String(text ?? '').split('\n');
  const s = newestStart(lines, E);
  if (!s) return null;
  const tokens = inputTokens(s.usage);
  if (!(tokens > limit)) return null;
  const period = lines.slice(s.from + 1, s.to);
  // The large skills as OUTPUT-REPEAT-1 names them, with the name reduced to plain characters (a foreign skill wrote it).
  const parts = require('./contextGuard.js')
    .largeForeignSkills(period.join('\n'))
    .map(({ name, chars }) => [`skill ${name.replace(/\s+/g, ' ').replace(/[^\w:.@/ -]/g, '').slice(0, 60)}`, chars]);
  const summary = period.filter((l) => l.includes('"isCompactSummary"')).map((l) => E.entry(E.parse(l))).find((e) => e.compactSummary);
  if (summary) parts.push(['summary', contentChars(E, summary)]);
  const kept = keptChars(lines.slice(0, s.from), s.row.raw?.compactMetadata?.preservedMessages?.uuids, E);
  if (kept) parts.push(['kept messages', kept]);
  const largest = parts.filter(([, n]) => n >= 1000).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const day = s.row.at == null || dayOf(s.row.at) === dayOf(now) ? '' : ` on ${dayOf(s.row.at)}`;
  const at = s.row.at == null ? '' : `${day} at ${new Date(s.row.at).toTimeString().slice(0, 5)}`;
  return (
    `After the compaction${at} the context started at about ${k(tokens)} tokens (over ${k(limit)}), and every turn pays for that. ` +
    (largest.length ? `Largest parts: ${largest.map(([name, n]) => `${name} (${k(n)} characters)`).join(', ')}. ` : '') +
    `${NEW_SESSION} starts ${largest.length ? 'without them' : 'smaller'}.`
  );
}

/** The characters of the kept messages (the uuids the compaction row lists), or 0 unless all of them are in `lines`. */
function keptChars(lines, uuids, E) {
  if (!Array.isArray(uuids) || !uuids.length) return 0;
  const left = new Set(uuids);
  let n = 0;
  for (let i = lines.length - 1; i >= 0 && left.size; i--) {
    // The row's own uuid field first, so a large row that is not kept is not parsed.
    const own = [...lines[i].matchAll(/"uuid":"([^"]+)"/g)].some((m) => left.has(m[1]));
    if (!own) continue;
    const raw = E.parse(lines[i]);
    if (left.delete(raw?.uuid)) n += contentChars(E, E.entry(raw));
  }
  return left.size ? 0 : n;
}

/** The local date as YYYY-MM-DD. */
function dayOf(now) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The local date of the day before `now` (by the calendar, so a 23 or 25 hour day counts as one). */
function dayBefore(now) {
  const d = new Date(now);
  return dayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1));
}

/** The day record, or null (none yet, or a broken one: not shown today). */
function readRecord(folder, fs) {
  try {
    const j = require('./stateFile.js').parseJson(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch {
    return null; // error-ignored: no record means not shown today
  }
}

/**
 * The line that is due and has not been shown today, else null: the start line first, then the log line; the log line
 * first on the day after a start line that it had to wait for. Records the day in <folder>/session-log-warn.json when it
 * returns a line (no folder: no record, the line every time). Never throws.
 * @param {{ file?: string|null, config?: object, folder?: string|null, now?: number, fs?: object,
 *   tail?: (file: string) => string, session?: string|null, owner?: boolean, start?: boolean }} o
 *   owner: the caller shows the line to the owner itself (the brief); false = the pulse, see ownerLine
 *   start: false = the log line only (the brief, which runs before the new period has a call)
 */
function warnOnce({ file, config, folder = null, now = Date.now(), fs = nodeFs, tail = readStartTail, session = null, owner = true, start: withStart = true } = {}) {
  try {
    const day = dayOf(now);
    const seen = folder ? readRecord(folder, fs) : null;
    if (seen?.day === day) return null;
    // The day after a log line is the pulse's: the brief would take it from a start line only the pulse can see. An older
    // log line means no pulse came, so the brief gives it again.
    if (!withStart && seen?.kind === 'log' && seen.day === dayBefore(now)) return null;
    const m = measure({ file, config, fs });
    if (m.bytes == null) return null;
    let start = null;
    let text = null; // the tail is read once, also when it cannot be read
    const tailOnce = (f) => {
      if (text === null) {
        text = '';
        text = String(tail(f) ?? '');
      }
      return text;
    };
    if (withStart && !(seen?.waiting === true && m.over)) {
      try {
        start = startLine(tailOnce(file), { now });
      } catch {
        start = null; // error-ignored: a transcript that cannot be read gives no start line
      }
    }
    if (!start && !m.over) return null;
    const line = start ?? (withStart ? logLine(m.bytes, file, tailOnce) : warningLine(m.bytes));
    if (folder) {
      try {
        const record = { day, bytes: m.bytes, kind: start ? 'start' : 'log', waiting: Boolean(start) && m.over, session, owner };
        fs.writeFileSync(path.join(folder, STATE_FILE), JSON.stringify(record) + '\n');
      } catch {
        // error-ignored: the advice still shows; it may then show again in the next round
      }
    }
    return line;
  } catch {
    return null; // error-ignored: advice only, never stops the pulse or the brief
  }
}

/**
 * The line the pulse printed today for this session and the owner has not been given yet, else null; marks it as given.
 * The record says only which line it was: the text is built again from the transcript `file`. A record that cannot be
 * written gives null, so the owner never gets the line at every pulse. Never throws.
 * @param {{ file?: string|null, config?: object, folder?: string|null, session?: string|null, now?: number, fs?: object,
 *   tail?: (file: string) => string }} o
 */
function ownerLine({ file, config, folder = null, session = null, now = Date.now(), fs = nodeFs, tail = readStartTail } = {}) {
  try {
    const r = folder && session ? readRecord(folder, fs) : null;
    if (!r || r.owner !== false || r.session !== session || r.day !== dayOf(now)) return null;
    let line = null;
    if (r.kind === 'start') line = startLine(tail(file), { now });
    else if (r.kind === 'log') {
      const m = measure({ file, config, fs });
      line = m.over ? logLine(m.bytes, file, tail) : null;
    }
    if (!line) return null;
    fs.writeFileSync(path.join(folder, STATE_FILE), JSON.stringify({ ...r, owner: true }) + '\n');
    return line;
  } catch {
    return null; // error-ignored: advice only
  }
}

/**
 * The pulse's lines: [] or [the line that is due], for the session the orchestrator cursor holds. Never throws.
 * @param {{ config?: object, folder?: string|null, session?: string|null, mainTree?: string|null, dir?: string|null,
 *   now?: number, fs?: object }} o
 */
function pulseLines({ config, folder = null, session = null, mainTree = null, dir = null, now = Date.now(), fs = nodeFs } = {}) {
  try {
    const file = transcriptFor({ session, mainTree, dir });
    const line = file ? warnOnce({ file, config, folder, now, fs, session, owner: false }) : null;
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
    const line = file ? warnOnce({ file, config, folder, now, fs, start: false }) : null;
    return line ? `${text}\n\n${line}` : text;
  } catch {
    return text;
  }
}

module.exports = {
  DEFAULT_MB,
  STATE_FILE,
  START_LIMIT,
  START_TAIL_BYTES,
  thresholdBytes,
  transcriptFor,
  measure,
  warningLine,
  readStartTail,
  startTokens,
  startLine,
  dayOf,
  warnOnce,
  ownerLine,
  pulseLines,
  withWarning,
};
