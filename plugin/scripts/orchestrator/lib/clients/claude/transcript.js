// =============================================================
// clients/claude/transcript.js: where Claude Code keeps its transcripts, and how the queue finds and reads the files
// (roadmap 0w W2a; the fact is transcriptPath.layout in ./facts.js).
//
// The layout (undocumented apart from the hook examples, confirmed 2026-11-16):
//   <claude>/projects/<slug>/<session id>.jsonl                       a main session
//   <claude>/projects/<slug>/<session id>/subagents/agent-<id>.jsonl  a subagent of that session
// where <claude> is Claude Code's folder (./folder.js claudeDir: RAVENSEAT_CLAUDE_DIR, CLAUDE_CONFIG_DIR, ~/.claude;
// GitHub issue #6) and slug is the main tree path with every character outside A-Z, a-z and 0-9 replaced by "-".
// QUEUE_TRANSCRIPTS overrides the folder (tests).
//
// slug, transcriptsDir, agentFileName, agentOfFile, agentTranscriptPath, subagentsDirOf and sessionOfTranscript are pure; findAgentTranscript,
// readAgentTranscript, listSubagents, listTranscripts, newestTranscript, readSlice, readTail and readLines read the disk and never
// throw (a read error gives null or an empty list, as the callers did before the move; readLines with strict: true is the
// one opt-in exception, OPT-11). readLines is the streaming reader
// (TM-1): a transcript is read in chunks, never whole (the guard is in lib/__tests__/transcriptMetrics.test.ts).
//
// Why one file: the core had five copies of the folder rule and four of the agent-<id>.jsonl search (cli/ask.mjs,
// cli/events.mjs, cli/tracks.mjs, hook-context.mjs, lib/trackActivity.js) and two more listings of the subagent files
// (cli/cost.mjs, lib/eventStatistics.js); when Claude Code moves the files, fix it here.
// Used through the adapter (lib/clients/claude/index.js transcripts; the core asks clientFor().transcripts). Tested in
// lib/__tests__/claudeTranscript.test.ts and, for the core's behaviour, claudeTranscriptPaths.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { claudeDir } = require('./folder.js');

/** The subagent file name: agent-<id>.jsonl (the id is everything between). */
const AGENT_FILE = /^agent-(.+)\.jsonl$/;
const SUBAGENTS = 'subagents';

/** The folder name Claude Code gives a project: every character outside A-Z, a-z and 0-9 becomes "-". */
function slug(mainTree) {
  return String(mainTree).replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * The transcripts folder of a main tree: QUEUE_TRANSCRIPTS when it is set (an empty value counts as set, as before),
 * else <the Claude folder>/projects/<slug>, where the Claude folder is RAVENSEAT_CLAUDE_DIR, CLAUDE_CONFIG_DIR or
 * <home>/.claude (./folder.js claudeDir; GitHub issue #6).
 * @param {string} mainTree
 * @param {{ env?: Record<string, string|undefined>, home?: string }} [o]
 */
function transcriptsDir(mainTree, { env = process.env, home = os.homedir() } = {}) {
  return env.QUEUE_TRANSCRIPTS ?? path.join(claudeDir(env, home), 'projects', slug(mainTree));
}

/** The file name of an agent's transcript: agent-<id>.jsonl. */
function agentFileName(agentId) {
  return `agent-${agentId}.jsonl`;
}

/** The agent id in a transcript file name (agent-<id>.jsonl), or null for another file. */
function agentOfFile(name) {
  const m = AGENT_FILE.exec(String(name ?? ''));
  return m ? m[1] : null;
}

/** <dir>/<session>/subagents/agent-<id>.jsonl */
function agentTranscriptPath(dir, session, agentId) {
  return path.join(dir, session, SUBAGENTS, agentFileName(agentId));
}

/** The subagents folder of a main session transcript: <root>/<session>.jsonl (any case) gives <root>/<session>/subagents. */
function subagentsDirOf(mainTranscript) {
  return path.join(String(mainTranscript).replace(/\.jsonl$/i, ''), SUBAGENTS);
}

/** The path to an agent's transcript: the first session folder (readdir order) that has it, or null. */
function findAgentTranscript(dir, agentId) {
  let sessions;
  try {
    sessions = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return null; // error-ignored: no transcripts folder, no transcript
  }
  for (const d of sessions) {
    const p = agentTranscriptPath(dir, d.name, agentId);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * The text of an agent's transcript, or null when it is missing, unreadable or larger than maxBytes. It holds the whole
 * file, so product code does not call it (TM-STREAM-2: cost readers stream with findAgentTranscript +
 * readLines); it stays for the client contract and reads only below maxBytes, through readSlice.
 */
function readAgentTranscript(dir, agentId, { maxBytes = Infinity } = {}) {
  try {
    const p = findAgentTranscript(dir, agentId);
    if (!p) return null;
    const size = fs.statSync(p).size;
    return size > maxBytes ? null : readSlice(p, 0, size);
  } catch {
    return null; // error-ignored: the caller falls back to the time log
  }
}

/** The subagent transcripts of one session: [{ agent, file }] in readdir order, empty without a subagents folder. */
function listSubagents(dir, session) {
  let names;
  try {
    names = fs.readdirSync(path.join(dir, session, SUBAGENTS));
  } catch {
    return []; // error-ignored: a session without subagents
  }
  const out = [];
  for (const n of names) {
    const m = AGENT_FILE.exec(n);
    if (m) out.push({ agent: m[1], file: path.join(dir, session, SUBAGENTS, n) });
  }
  return out;
}

/**
 * Every transcript in the folder, in readdir order: a main session { file, session, main: true } and, under a session
 * folder, each subagent { file, session, agent, main: false }. Empty when the folder cannot be read.
 */
function listTranscripts(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return []; // error-ignored: no transcripts folder
  }
  const out = [];
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file: path.join(dir, e.name), session: e.name.slice(0, -6), main: true });
    else if (e.isDirectory())
      for (const s of listSubagents(dir, e.name)) out.push({ file: s.file, session: e.name, agent: s.agent, main: false });
  }
  return out;
}

/** The session a subagent transcript belongs to: <root>/<session>/subagents/agent-<id>.jsonl gives <session>. */
function sessionOfTranscript(p) {
  const parts = String(p ?? '').split(/[\\/]+/);
  const i = parts.lastIndexOf(SUBAGENTS);
  return i > 0 ? parts[i - 1] : null;
}

/** A file's mtime in ms, or -Infinity when it cannot be read. */
function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return -Infinity; // error-ignored: a file that went away is never the newest
  }
}

/**
 * The newest transcript in the folder, or null: the newest main session file, or a subagent file of that session when
 * one is newer (a track writes to its own file while the orchestrator waits). One stat per main session and per
 * subagent of the newest session, never a walk of every session folder (the format canary, ./canary.js).
 */
function newestTranscript(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null; // error-ignored: no transcripts folder
  }
  let best = null;
  let bestMs = -Infinity;
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
    const file = path.join(dir, e.name);
    const ms = mtimeOf(file);
    if (ms > bestMs) [best, bestMs] = [file, ms];
  }
  if (!best) return null;
  for (const s of listSubagents(dir, path.basename(best).slice(0, -6))) {
    const ms = mtimeOf(s.file);
    if (ms > bestMs) [best, bestMs] = [s.file, ms];
  }
  return best;
}

/** `length` bytes of a file from `start` as UTF-8 (a cut multibyte character only spoils one line), or null. */
function readSlice(filePath, start, length) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

/** The last `bytes` of a file: { text, fromStart, size } (fromStart = the whole file was read), or null. */
function readTail(filePath, bytes) {
  try {
    const size = fs.statSync(filePath).size;
    const start = Math.max(0, size - bytes);
    const text = readSlice(filePath, start, size - start);
    return text == null ? null : { text, fromStart: start === 0, size };
  } catch {
    return null;
  }
}

/** The chunk size readLines reads at a time. */
const LINE_CHUNK = 64 * 1024;

/**
 * The lines of a file from byte `start`, read in chunks of `chunkBytes` (TM-1, review 2026-12-10 section 6.2): a
 * generator, so only one chunk and the current line are in memory, never the whole transcript. The lines are without
 * their "\n"; a multibyte character cut by a chunk edge is kept whole (StringDecoder). A file that cannot be opened or
 * read gives no more lines (never throws, like the other readers here); the file is closed when the loop ends or breaks.
 * OPT-11: `strict: true` (the cost paths that need complete data, such as cli/cost.mjs) throws
 * instead: a file that cannot be opened, and a read error part way ("partial read"), so the caller reports the
 * transcript as unreadable and never counts a partial read as whole.
 * @param {string} filePath
 * @param {{ start?: number, chunkBytes?: number, strict?: boolean }} [o]
 * @returns {Generator<string>}
 */
function* readLines(filePath, { start = 0, chunkBytes = LINE_CHUNK, strict = false } = {}) {
  const { StringDecoder } = require('node:string_decoder');
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch (e) {
    if (strict) throw e;
    return; // error-ignored: a missing or unreadable transcript has no lines
  }
  try {
    const decoder = new StringDecoder('utf8');
    const buf = Buffer.alloc(Math.max(1, Number(chunkBytes) || LINE_CHUNK));
    let pos = Math.max(0, Number(start) || 0);
    // The pieces of the line that is not ended yet, joined once at its end: a line can be many MB (a picture, a large tool
    // result), and joining and searching it again for every chunk took minutes on a large transcript.
    let held = [];
    for (;;) {
      let n;
      try {
        n = fs.readSync(fd, buf, 0, buf.length, pos);
      } catch (e) {
        if (strict) throw new Error(`partial read of ${filePath} at byte ${pos}: ${e?.message ?? e}`, { cause: e });
        break; // error-ignored: the lines read so far stand (strict: false only)
      }
      if (n <= 0) break;
      pos += n;
      const parts = decoder.write(buf.subarray(0, n)).split('\n');
      const last = parts.pop();
      if (parts.length) {
        held.push(parts[0]);
        parts[0] = held.join('');
        held = [];
      }
      held.push(last);
      for (const l of parts) yield l;
    }
    held.push(decoder.end());
    const rest = held.join('');
    if (rest) yield rest;
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = {
  slug,
  transcriptsDir,
  agentFileName,
  agentOfFile,
  agentTranscriptPath,
  subagentsDirOf,
  findAgentTranscript,
  readAgentTranscript,
  listSubagents,
  listTranscripts,
  sessionOfTranscript,
  newestTranscript,
  readSlice,
  readTail,
  readLines,
};
