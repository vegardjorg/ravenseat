// =============================================================
// trackGuard.js: pure logic for the track hooks and shared transcript reading. See docs/orchestration.md.
//
// WHY: a large part of the track cost accrues when the track context is large, and the cap was only a rule the agent
// had to remember. Read hygiene (excerpts of large files, do not re-read files that are loaded automatically) is in the mission,
// but is only partly followed: agents read CLAUDE.md with Read even though Claude Code loads it automatically, and read
// large files whole instead of in excerpts. Hooks are deterministic; instructions are advice.
//
// Used by:
//   hook-context.mjs       (the main sessions; uses lastContext + readTail from here)
//   hook-track-context.mjs  (PostToolUse: contextGuard for the track agents)
//   hook-read-guard.mjs       (PreToolUse Read: readGuard for the track and review agents)
//
// The agent type: Claude Code puts `agent_id` and `agent_type` in the hook input when the hook fires inside a subagent
// (hook-time.mjs reads the same fields on SubagentStart). In the main session the fields are missing, and the guards do nothing.
//
// The read guard can be extended per project in queue.config.json, the `readGuard` field (all optional):
//   agentTypes   extra agent types the guard applies to (in addition to track, track-d and every reviewer and helper
//                agent in the setup, lib/queueHelpers.js allReviewerTypes)
//   autoLoaded   extra files that are loaded automatically and must not be read whole (file name, or path relative to the root)
//   largeFiles   glob patterns (relative to the root, e.g. "db/migrations/*.sql") for files that must be read in excerpts
//                when they exceed maxLines; migrations.folder/*.sql is included automatically when it is set
//   maxLines   the limit for largeFiles (default 300)
//   blockLines  all text files over this many lines are read in excerpts (default 2000)
//   outline     the hook adds the file's outline to a large-file or long-file denial (default true; lib/readOutline.js)
//
// The functions here do no I/O beyond readTail/readHeader/subagentTranscript/countCompactionsFrom/cachedCompactions
// (several take fs functions passed in), so they can be tested (lib/__tests__/trackGuard.test.ts,
// lib/__tests__/compactCount.test.ts).
// =============================================================

const fs = require('node:fs');
const path = require('node:path');

/**
 * The client adapter (0w W2b1): the transcript rows (its entries) and the subagent file names (its transcripts) are
 * its format. Asked on first use, so the read guard pays only for what it calls.
 * HN-3b (form P, plans/host-neutral-2026-12.md): the readers also take the adapter as a `client` option, so a Codex or
 * Antigravity bridge passes its own; the Claude hooks pass none and get this default: the hook surface client
 * (lib/clients/hookSurface.js hookClient, HN-10 round 2), never the host, so the guards read their own payload under
 * any host. A passed adapter without transcripts or entries reads nothing.
 */
const defaultClient = () => require('./clients/hookSurface.js').hookClient();

/** Agent types the context guard applies to (the queue's track agents). */
const CONTEXT_TYPES = new Set(['track', 'track-d']);
/** Agent types readGuard applies to by default (track + the review agents in the template). */
const READ_TYPES = new Set(['track', 'track-d', 'reviewer', 'reviewer-security']);
/**
 * Every agent the plugin ships (plugin/agents/<name>.md, the file names). All of them are queue agents: the network,
 * push, queue CLI and write guards apply to each (review M2: `ask` and `reviewer-area` have Bash and read a track's
 * transcript tail, exactly where injected text sits). lib/__tests__/trackGuard.test.ts compares the list with the folder,
 * so a new agent file cannot be left out.
 */
const PLUGIN_AGENT_TYPES = Object.freeze([
  'ask',
  'researcher', // the orchestrator's narrow helper for analysis and research outside a task (never commits or pushes)
  'reviewer',
  'reviewer-area',
  'reviewer-challenger',
  'reviewer-design',
  'reviewer-docs',
  'reviewer-light',
  'reviewer-gap',
  'reviewer-security',
  'reviewer-tests',
  'track',
  'track-d',
  'triage',
]);
/** The types queueAgentTypes always holds, config or not (AUD-B3-7: its fast path for these). */
const BUILT_IN_TYPES = new Set([...READ_TYPES, ...PLUGIN_AGENT_TYPES]);
/** Files Claude Code loads automatically (or that belong to memory), and that must not be read whole again. */
const AUTO_LOADED = Object.freeze(['CLAUDE.md', 'CLAUDE.local.md', 'MEMORY.md']);

/** Default context threshold for tracks (tokens). Overridden with TRACK_CONTEXT_WARNING. */
const TRACK_THRESHOLD = 280_000;
/** A file in largeFiles over this many lines must be read in excerpts. Overridden with READ_GUARD_MAX_LINES. */
const MAX_LINES = 300;
/** Any text file over this many lines must be read in excerpts (Read only takes the first 2000 lines anyway). */
const BLOCK_LINES = 2000;

const TAIL_BYTES = 4 * 1024 * 1024; // the last usage count is at the end of the transcript

/**
 * Context size from the last assistant message with `usage` in the transcript (JSONL text), or null.
 *
 * After a compaction (`/compact` or automatic) a `compact_boundary` row sits AFTER the last usage row,
 * because the compaction call itself is not logged as an assistant message. The last usage row is then the size BEFORE
 * the compaction (e.g. 346k), and the guard gave a false notice, or stopped the first message after /compact when the
 * old value was above the stop limit. If we hit the boundary before a usage row, the size is unknown until the next answer:
 * return null (no action). The next assistant answer has the correct, small value.
 * @param {string} text @param {{ client?: object }} [o] the adapter (default: the default client)
 */
function lastContext(text, { client = defaultClient() } = {}) {
  const E = client?.entries;
  // AUDIT-1812E-AFTER-1: a client without a transcript reader (Codex, Antigravity today): the size is unknown.
  if (!E || typeof E.parse !== 'function') return null;
  const lines = String(text || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    // A plain text check on the quoted field, as before: an escaped quote in a message's text does not match.
    if (l.includes(E.MARK.compactionQuoted)) return null;
    if (!l.includes(E.MARK.usage)) continue;
    const o = E.parse(l);
    if (o === undefined) continue; // the first line in the tail may be cut in the middle; skip it
    const e = E.entry(o);
    const u = e.usage;
    // AUD-B5-2: a synthetic API error row (429/529) carries usage 0; it is no context size, so look further back.
    if (e.kind !== 'assistant' || !u || e.synthetic || e.apiError) continue;
    return (u.input || 0) + (u.cacheRead || 0) + (u.cacheWritten || 0);
  }
  return null;
}

/** Reads the last `bytes` of a file as text (a transcript can be hundreds of MB). */
function readTail(filePath, bytes = TAIL_BYTES) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const st = fs.fstatSync(fd);
    const len = Math.min(st.size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** The short tail lastContextFromFile tries first: the last usage row is almost always in it. */
const SHORT_TAIL_BYTES = 256 * 1024;

/**
 * lastContext of a transcript file, read cheaply (AUD-B5-2): a 256 KB tail first, and the full TAIL_BYTES read only when
 * that tail gives null and the file is larger than it. Same value as lastContext(readTail(file)) in both cases (a
 * compaction boundary in the short tail is also the first stop in the long one). Throws what readTail throws.
 * @param {string} filePath
 * @param {{ short?: number, long?: number, client?: object }} [o] client: the adapter (default: the default client)
 */
function lastContextFromFile(filePath, { short = SHORT_TAIL_BYTES, long = TAIL_BYTES, client } = {}) {
  const n = lastContext(readTail(filePath, short), { client });
  if (n !== null) return n;
  if (fs.statSync(filePath).size <= short) return null;
  return lastContext(readTail(filePath, long), { client });
}

/** Reads the first `bytes` of a file as text (the mission is at the top of the transcript). */
function readHeader(filePath, bytes = 64 * 1024) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const st = fs.fstatSync(fd);
    const len = Math.min(st.size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Path to the SUBAGENT's own transcript. The session transcript in the hook input is the main session's even when the hook
 * fires inside a subagent; the subagent's lives in `<session-folder>/<session id>/subagents/agent-<agent id>.jsonl`
 * (the same file SubagentStop gives as the agent's transcript). Returns null when it does not exist, so the guard
 * never measures the main session's context by mistake.
 * @param {object|null} input the hook payload as the adapter's hooks.read gives it (0w W2b1; was the raw payload)
 * @param {(p: string) => boolean} [exists]
 * @param {{ client?: object }} [o] the adapter (default: the default client); one without transcripts gives null
 */
function subagentTranscript(input, exists = fs.existsSync, { client = defaultClient() } = {}) {
  if (!input || !input.agent?.id) return null;
  const TR = client?.transcripts;
  if (!TR) return null;
  const id = String(input.agent.id);
  const candidates = [];
  if (input.agent.transcript) candidates.push(String(input.agent.transcript));
  const tp = input.transcript ? String(input.transcript) : '';
  if (tp) {
    // the session transcript may already point to the subagent's file
    if (path.basename(tp) === TR.agentFileName(id)) candidates.push(tp);
    const folder = path.dirname(tp);
    const session = input.session ? String(input.session) : path.basename(tp, '.jsonl');
    candidates.push(TR.agentTranscriptPath(folder, session, id));
  }
  for (const k of candidates) {
    try {
      if (exists(k)) return k;
    } catch {
      // try the next
    }
  }
  return null;
}

/** Bytes read per step when counting compactions; memory stays bounded even for a first read of a huge transcript. */
const COUNT_CHUNK = 8 * 1024 * 1024;

/**
 * The number of compactions (`compact_boundary` rows, contextGuard.countCompactions) in a transcript, counted
 * INCREMENTALLY: `prev` is the byte position and count from the previous call, and only the bytes after `pos` are read.
 * Only whole lines are counted (up to the last newline), so a row that is being written is counted on the next call.
 * If the file has shrunk below `pos` (a new file with the same name) counting starts over from 0.
 *
 * WHY: an orchestrator session is compacted instead of rotated, so its transcript grows to 100+ MB. Reading and decoding
 * all of it on every message cost seconds and could hit the hook's 10 s timeout (the notice then vanished silently).
 *
 * @param {string} filePath
 * @param {{ pos?: number, n?: number }} [prev]
 * @param {{ fsImpl?: typeof fs, chunk?: number, count?: (text: string) => number, client?: object }} [o]
 *   fsImpl/chunk can be replaced in tests (to see how many bytes are read); count defaults to contextGuard.countCompactions
 *   with `client` (the adapter, default: the default client).
 * @returns {{ pos: number, n: number, read: number }} read = bytes read in this call
 */
function countCompactionsFrom(filePath, prev = {}, o = {}) {
  const f = o.fsImpl ?? fs;
  const chunk = o.chunk ?? COUNT_CHUNK;
  // Lazy: contextGuard pulls in queueLogic, which the read guard (also a user of this file) does not need.
  const count = o.count ?? ((text) => require('./contextGuard.js').countCompactions(text, { client: o.client ?? defaultClient() }));
  let pos = Number.isFinite(prev.pos) && prev.pos >= 0 ? prev.pos : 0;
  let n = Number.isFinite(prev.n) && prev.n >= 0 ? prev.n : 0;
  const fd = f.openSync(filePath, 'r');
  let read = 0;
  try {
    const size = f.fstatSync(fd).size;
    if (size < pos) {
      pos = 0;
      n = 0;
    }
    // carry = the start of a line that continues in the next chunk (not counted yet).
    let carry = Buffer.alloc(0);
    let at = pos;
    while (at < size) {
      const len = Math.min(chunk, size - at);
      const buf = Buffer.alloc(len);
      const got = f.readSync(fd, buf, 0, len, at);
      if (got <= 0) break;
      read += got;
      at += got;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, got)]) : buf.subarray(0, got);
      const end = data.lastIndexOf(0x0a); // 0x0a is never part of a multibyte character in UTF-8
      if (end < 0) {
        carry = data;
        continue;
      }
      n += count(data.subarray(0, end).toString('utf8'));
      pos += end + 1;
      carry = data.subarray(end + 1);
    }
    return { pos, n, read };
  } finally {
    f.closeSync(fd);
  }
}

/** How many transcripts the compaction cache remembers (the most recently counted ones are kept). */
const COUNT_CACHE_MAX = 20;

/**
 * Compactions in a transcript, with the position remembered in a small JSON cache file
 * ({ "<transcript path>": { pos, n, at } }), so each call reads only what is new. Used by hook-context.mjs and
 * hook-after-compact.mjs with <dataFolder>/compact-count.json. The cache is written atomically (tmp + rename); a cache
 * that cannot be read or written only means counting from the start again. Throws when the transcript cannot be read.
 * @param {string} cacheFile
 * @param {string} transcriptPath
 * @param {{ fsImpl?: typeof fs, chunk?: number, now?: number }} [o]
 * @returns {{ n: number, read: number }}
 */
function cachedCompactions(cacheFile, transcriptPath, o = {}) {
  const f = o.fsImpl ?? fs;
  const key = path.resolve(transcriptPath);
  let cache = {};
  try {
    const parsed = JSON.parse(f.readFileSync(cacheFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cache = parsed;
  } catch {
    cache = {}; // no cache yet, or a broken one: count from the start
  }
  const prev = cache[key] ?? {};
  const r = countCompactionsFrom(transcriptPath, prev, o);
  if (r.pos !== prev.pos || r.n !== prev.n) {
    cache[key] = { pos: r.pos, n: r.n, at: o.now ?? Date.now() };
    const keep = Object.entries(cache)
      .filter(([, v]) => v && Number.isFinite(v.pos))
      .sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
      .slice(0, COUNT_CACHE_MAX);
    try {
      require('./store/fileBackend.js').writeText(cacheFile, JSON.stringify(Object.fromEntries(keep)) + '\n', { mkdir: false, fs: f });
    } catch {
      // error-ignored: without the cache the next call counts from the start (slower, same result)
    }
  }
  return { n: r.n, read: r.read };
}

const thousand = (n) => `${Math.round(n / 1000)}k`;

/**
 * Context guard: should the track agent get a message now?
 * @param {{ agentType?: string|null, context?: number|null, threshold?: number, triggered?: number[] }} a
 *   triggered = the thresholds that have already given a message for this agent.
 * @returns {null | { threshold: number, message: string }}
 */
function assessContext({ agentType, context, threshold = TRACK_THRESHOLD, triggered = [] } = {}) {
  if (!agentType || !CONTEXT_TYPES.has(agentType)) return null; // the main session and other agent types: no effect
  if (typeof context !== 'number' || !Number.isFinite(context)) return null;
  if (!(threshold > 0) || context < threshold) return null;
  if (triggered.includes(threshold)) return null; // once per threshold per agent
  return {
    threshold,
    message:
      `[contextGuard] Your context is about ${thousand(context)} tokens (guard at ${thousand(threshold)}). ` +
      'Finish the step you are on, commit, write handover.md (what is done, what remains, next command) ' +
      'and deliver PARTIAL. Every turn now costs much more than in a new track.',
  };
}

/** Normalizes a path to forward slashes, so Windows and POSIX paths are treated alike. */
const norm = (p) => String(p || '').replace(/\\/g, '/');

/** Turns a glob pattern (relative to the root) into a regular expression that matches the end of a path. */
function globToRegex(glob) {
  const g = norm(glob).replace(/^\.\//, '');
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      r += '(?:.*/)?';
      i++;
      if (g[i + 1] === '/') i++;
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`(^|/)${r}$`, 'i');
}

/**
 * The queue's own agent types: track, track-d, every agent the plugin ships (PLUGIN_AGENT_TYPES: ask, researcher, triage and
 * all reviewer-* files), the review agents in the template and every reviewer and helper agent in
 * the setup (fixed per class, the config's helpers and the custom helpers registered in queue.json with
 * `ravenseat helpers add`, lib/queueHelpers.js allReviewerTypes). Bare names, without a plugin prefix.
 * The read guard (readRules) and the network guard (pushGuard.js) use this same list. The main session (the
 * orchestrator) is never in it: its hook payload has no agent_type.
 * AUD-B3-7 (C2): with `agentType` given and its bare name one of the built-in types (READ_TYPES, PLUGIN_AGENT_TYPES), the
 * built-in set alone, without the config and queue.json read: every caller only asks whether that same type is in the
 * set (or guards a built-in type before it looks), and the full set holds it too, so the answer is the same.
 * @param {string|null} [agentType]  the hook payload's agent_type (a plugin prefix is taken off)
 * @returns {Set<string>}
 */
function queueAgentTypes(agentType = null) {
  if (typeof agentType === 'string' && BUILT_IN_TYPES.has(agentType.replace(/^.*:/, ''))) return new Set(BUILT_IN_TYPES);
  let reviewerTypes = [];
  try {
    const KK = require('./queueConfig.js');
    let queue = null;
    try {
      queue = require('./hookQueueRead.js').queueOf(KK.dataFolder());
    } catch {
      // no queue yet: the config's helpers only
    }
    reviewerTypes = require('./queueHelpers.js').allReviewerTypes(KK.config(), queue);
  } catch {
    reviewerTypes = Object.keys(require('./queueHelpers.js').CATALOG);
  }
  return new Set([...READ_TYPES, ...PLUGIN_AGENT_TYPES, ...reviewerTypes]);
}

/**
 * The read guard's rules, merged from the defaults and config().readGuard. Without arguments queue.config.json is read.
 * @param {{ agentTypes?: string[], autoLoaded?: string[], largeFiles?: string[], maxLines?: number,
 *   blockLines?: number } | null} [readGuard]
 * @param {{ folder?: string|null } | null} [migrations]
 * @param {{ agentType?: string|null }} [o]  AUD-B3-7: the type the rules are read for; a built-in one skips the queue
 *   read (queueAgentTypes), and `types` then answers has() the same for it
 */
function readRules(readGuard, migrations, { agentType = null } = {}) {
  if (readGuard === undefined || migrations === undefined) {
    const k = require('./queueConfig.js').config();
    if (readGuard === undefined) readGuard = k.readGuard ?? {};
    if (migrations === undefined) migrations = k.migrations ?? {};
  }
  const lv = readGuard || {};
  const list = (x) => (Array.isArray(x) ? x.filter((v) => typeof v === 'string' && v) : []);
  const largeOnes = list(lv.largeFiles);
  if (migrations?.folder) largeOnes.push(`${norm(migrations.folder).replace(/\/+$/, '')}/*.sql`);
  return {
    // readGuard.enabled (default true). Friction: the denials cost an agent a Grep round and an excerpt read; false lets
    // every read through (no auto-loaded floor, no line limits). privatePaths read:false is separate and stays on.
    enabled: lv.enabled !== false,
    types: new Set([...queueAgentTypes(agentType), ...list(lv.agentTypes)]),
    autoLoaded: [...AUTO_LOADED, ...list(lv.autoLoaded)],
    largeFiles: largeOnes.map(globToRegex),
    maxLines: Number(lv.maxLines) > 0 ? Number(lv.maxLines) : MAX_LINES,
    blockLines: Number(lv.blockLines) > 0 ? Number(lv.blockLines) : BLOCK_LINES,
  };
}

/** Is the path a file that is loaded automatically (CLAUDE.md in any folder, MEMORY.md, the project's own)? */
function isAutoLoaded(file, rules = readRules()) {
  const n = norm(file);
  const name = path.posix.basename(n);
  return rules.autoLoaded.some((a) => {
    const x = norm(a).replace(/^\.\//, '');
    // Without case, as the path form below: claude.md is CLAUDE.md on Windows and macOS (audit 11.12).
    if (!x.includes('/')) return name.toLowerCase() === x.toLowerCase();
    return n === x || n.toLowerCase().endsWith(`/${x.toLowerCase()}`);
  });
}

/** Is the path one of the project's large files (largeFiles, migrations.folder/*.sql) that must be read in excerpts? */
function isLargeFile(file, rules = readRules()) {
  const n = norm(file);
  return rules.largeFiles.some((re) => re.test(n));
}

const NOT_TEXT = /\.(png|jpe?g|gif|webp|bmp|pdf|ipynb)$/i;

/**
 * Read guard: should this Read be denied?
 * @param {{ agentType?: string|null, filePath?: string, offset?: number, limit?: number, countLines?: number|null,
 *   maxLines?: number, rules?: ReturnType<typeof readRules> }} a  countLines is counted by the hook when limit is missing.
 * @returns {null | { reason: string }}
 */
function assessReading({ agentType, filePath, offset, limit, countLines, maxLines, rules } = {}) {
  if (!agentType || !filePath) return null;
  const r = rules ?? readRules();
  if (r.enabled === false || !r.types.has(agentType)) return null;
  const excerpt = limit != null || offset != null;
  if (isAutoLoaded(filePath, r)) {
    // An excerpt is allowed: a track that will edit the file must have read it (Edit requires that).
    if (excerpt) return null;
    return {
      rule: 'auto-loaded',
      reason:
        `readGuard: ${path.posix.basename(norm(filePath))} is loaded automatically (CLAUDE.md files at start or the first ` +
        'time you read a file in the folder, memory at start). Do not read it again; the content is already in your ' +
        'context. If you need to edit the file, find the section with Grep and read it with offset and limit.',
    };
  }
  if (limit != null || typeof countLines !== 'number' || NOT_TEXT.test(norm(filePath)))
    return null;
  const max = maxLines ?? r.maxLines;
  // AUD-B3-6 (log review 17.12, point 3): a Read with offset and no limit reads from that line to the end; only those
  // lines count. A Read near the end of a long file was denied as if it read the whole file.
  const start = Number.isFinite(Number(offset)) && Number(offset) > 1 ? Math.floor(Number(offset)) : 1;
  const lines = Math.max(0, countLines - start + 1);
  const has = start > 1 ? `the Read takes ${lines} lines (from line ${start} of ${countLines})` : `the file has ${countLines} lines`;
  if (isLargeFile(filePath, r) && lines > max) {
    return {
      rule: 'large-file',
      reason:
        `readGuard: ${has} (max ${max} without a limit for this file type). Read in excerpts: ` +
        'Grep -n for the function, table or name you need, then Read with offset and limit around the match.',
    };
  }
  if (lines > r.blockLines) {
    return {
      rule: 'long-file',
      reason:
        `readGuard: ${has} (over ${r.blockLines}). Read in excerpts: Grep -n for what you ` +
        'need, then Read with offset and limit around the match.',
    };
  }
  return null;
}

module.exports = {
  CONTEXT_TYPES,
  READ_TYPES,
  PLUGIN_AGENT_TYPES,
  AUTO_LOADED,
  TRACK_THRESHOLD,
  MAX_LINES,
  BLOCK_LINES,
  lastContext,
  lastContextFromFile,
  readTail,
  readHeader,
  subagentTranscript,
  countCompactionsFrom,
  cachedCompactions,
  assessContext,
  readRules,
  queueAgentTypes,
  globToRegex,
  isAutoLoaded,
  isLargeFile,
  assessReading,
};
