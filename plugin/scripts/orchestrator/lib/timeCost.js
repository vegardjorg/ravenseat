// =============================================================
// timeCost.js: correct measurement of agent usage. See docs/orchestration.md.
//
// Pure logic, no I/O. Used by:
//   hook-time.mjs   analyzeTranscript(): the numbers in the "done" row per agent (the lines streamed by the caller)
//   cli/tracks.mjs, the board   transcriptDigest(): the numbers plus the two rows the text readers need (TM-1)
//   log-time.mjs   --show (deduplicated) and --cost [--day]: usage per agent type and total
//   queue.mjs         dailyUsage() for the budget guard in `next`
// Tested in lib/__tests__/timeCost.test.ts.
//
// WHY DEDUPLICATION: hook-time writes a "done" row every time an agent stops, and the rows are CUMULATIVE (the whole
// transcript is analyzed again). An agent resumed with SendMessage therefore gets several rows, and a naive sum
// counts the same usage several times (well over double in practice).
// Here every row gives only the GROWTH since the previous row for the same agent, so the sum over all rows = last row
// per agent, and the usage is split correctly by day when an agent runs past midnight.
//
// UNIT: "API-equivalent USD" with the list prices per model family in PRICE_TABLE (Opus 5.5: input $4, output $20,
// cache read $0.20, cache write 5 min $5 and 1 h $8 per MTok). The subscription quota is not in dollars, but is weighted
// by the same pattern, so the shares and trends are what matter. A done row has `byModel` (tokens and cost per model);
// its cost is the sum over the models. Older rows without byModel are priced by their one `model`.
//
// RUN SETTINGS (TIMELOG-FIELDS-1): a row also records the agent's `effort`, `compaction_window` and `cache_ttl` when they
// are known (rowSettings, pure; runSettingsFor reads the agent definition and the Claude Code settings files, the one
// part here with file reads), and leaves them out when not, so `ravenseat cost --by-model --split effort`
// (lib/costMeasures.js splitBy) groups by a recorded value instead of 'unrecorded'.
// =============================================================
'use strict';

/**
 * The list prices per model family, USD per million tokens (MTok). ONE place for prices; users override them with
 * `prices` in queue.config.json (see priceFor).
 * SOURCE: the model pricing table on https://platform.claude.com/docs/en/about-claude/pricing (the page of 2026-12-22;
 * every row and version here checked against it). Cache writes cost 1.25x the input price (5 min TTL) and 2x (1 h TTL);
 * cache reads have their own price per model. Not modelled: the Haiku 5.5 long-prompt tier (above 100K prompt tokens
 * $0.50 / $2.50), fast mode, batch discounts and US-only inference (1.1x). Models the page does not list: set `prices`.
 * The first entry whose `match` hits the model id (lowercase, so "claude-opus-5-5[1m]" and "us.anthropic.claude-..."
 * hit too) applies, so the specific versions come before their family.
 * F3 (0w W3, 2026-11-17): Fable 5.2 / Mythos 5.2 ($8 / $40, cache reads $0.20) and Sonnet 5.5 (cache reads $0.10) fell
 * under their family rows before and were priced at Fable 5's $10 / $50 with $1 cache reads and Sonnet 5's $0.20, so
 * their cost was overstated. Fable 5 / Mythos 5 keep $1 (the family row), Fable 5.1 / Mythos 5.1 keep $0.25.
 * COST-OPUS56-1: `versions` = the versions a row is the list price for; any other version that hits the row gets its price
 * as a guess (`known: false`), so a new model never passes for a priced one. The `(?!\d)` keeps a date out of the
 * version: "claude-fable-5-20260101" is Fable 5, not 5.2.
 */
const PRICE_TABLE = [
  { family: 'fable-5-2', match: /(?:fable|mythos)-5-2(?!\d)/, versions: ['5-2'], input: 8, output: 40, cache_read: 0.2 },
  { family: 'fable-5-1', match: /(?:fable|mythos)-5-1(?!\d)/, versions: ['5-1'], input: 10, output: 50, cache_read: 0.25 },
  { family: 'fable', match: /fable|mythos/, versions: ['5'], input: 10, output: 50, cache_read: 1 },
  { family: 'opus-5-6', match: /opus-5-6(?!\d)/, versions: ['5-6'], input: 4, output: 20, cache_read: 0.2 },
  { family: 'opus-5-5', match: /opus-5-5(?!\d)/, versions: ['5-5'], input: 4, output: 20, cache_read: 0.2 },
  { family: 'opus-4-1', match: /opus-4(?:-1)?(?!\d|-\d{1,2}(?!\d))/, versions: ['4-1', '4'], input: 15, output: 75, cache_read: 1.5 },
  { family: 'opus', match: /opus/, versions: ['5', '4-8', '4-7', '4-6', '4-5'], input: 5, output: 25, cache_read: 0.5 },
  { family: 'sonnet-5-6', match: /sonnet-5-6(?!\d)/, versions: ['5-6'], input: 2, output: 10, cache_read: 0.1 },
  { family: 'sonnet-5-5', match: /sonnet-5-5(?!\d)/, versions: ['5-5'], input: 2, output: 10, cache_read: 0.1 },
  { family: 'sonnet-5', match: /sonnet-5/, versions: ['5'], input: 2, output: 10, cache_read: 0.2 },
  { family: 'sonnet', match: /sonnet/, versions: ['4-6', '4-5', '4'], input: 3, output: 15, cache_read: 0.3 },
  { family: 'haiku-5', match: /haiku-5/, versions: ['5-5'], input: 0.1, output: 0.5, cache_read: 0.01 },
  { family: 'haiku', match: /haiku/, versions: ['4-5'], input: 1, output: 5, cache_read: 0.1 },
];
/** A model id, or a `prices` key, as the table matches it: lowercase, a version's dot as a dash ("opus-5.6" is "opus-5-6"). */
const plainId = (id) => String(id ?? '').toLowerCase().replace(/\./g, '-');
/** The version in a model id ("5-6", "5"), without a date or suffix after it; null when the id has none. */
function versionOf(id) {
  const m = /(?:opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(plainId(id));
  return m ? (m[2] ? `${m[1]}-${m[2]}` : m[1]) : null;
}
/** The cache write factors on the input price (the same for every model). */
const CACHE_WRITE_FACTOR = { '5m': 1.25, '1h': 2 };
/** A full price from a table entry or an override: the cache write prices follow the input price unless given. */
function fullPrice(p) {
  // A number, or null when the value is missing or not a number.
  const num = (x) => (x != null && Number.isFinite(Number(x)) ? Number(x) : null);
  const input = num(p.input) ?? 0;
  return {
    input,
    output: num(p.output) ?? 0,
    cache_read: num(p.cache_read) ?? 0,
    cache_5m: num(p.cache_5m) ?? input * CACHE_WRITE_FACTOR['5m'],
    cache_1h: num(p.cache_1h) ?? input * CACHE_WRITE_FACTOR['1h'],
  };
}
const DEFAULT_MODEL = 'claude-opus-5-5';
/** The price of DEFAULT_MODEL by name (kept for older readers: PRICES[DEFAULT_MODEL]). */
const PRICES = { [DEFAULT_MODEL]: fullPrice(PRICE_TABLE.find((p) => p.family === 'opus-5-5')) };

// The `prices` override from queue.config.json: { "<model id or part of it>": { input, output, cache_read, cache_5m?,
// cache_1h? } }. Read lazily, and again after setPriceOverrides(undefined), which the board calls when the config file has
// changed (queue-board/data/statistics.mjs usage). Fail open (no config = the table).
let priceOverrides;
function overrides() {
  if (priceOverrides === undefined) {
    try {
      const C = require('./queueConfig.js');
      // With a root the file is read now: without one, config() gives what this process read first.
      const p = C.config({ root: C.config().root }).prices;
      priceOverrides = p && typeof p === 'object' ? p : null;
    } catch {
      priceOverrides = null; // error-ignored: prices fall back to the table
    }
  }
  return priceOverrides;
}
/** Sets the price overrides (null = only the table; undefined = read queue.config.json again on next use). */
function setPriceOverrides(o) {
  priceOverrides = o === undefined ? undefined : o && typeof o === 'object' ? o : null;
}

/**
 * The price for a model id: an override (exact id first, then the longest key the id contains), else the first table
 * entry that matches (`known: false` when the entry does not list the id's version), else DEFAULT_MODEL's price with
 * `known: false`. A cost with `known: false` is "assumed".
 * @returns {{ price: { input: number, output: number, cache_read: number, cache_5m: number, cache_1h: number },
 *   family: string, known: boolean }}
 */
function priceFor(model) {
  const id = plainId(model);
  const o = overrides();
  if (o && id) {
    const keys = Object.keys(o).filter((k) => !k.startsWith('_') && o[k] && typeof o[k] === 'object');
    const exact = keys.find((k) => plainId(k) === id);
    const part = exact ?? keys.filter((k) => id.includes(plainId(k))).sort((a, b) => b.length - a.length)[0];
    if (part) return { price: fullPrice(o[part]), family: part, known: true };
  }
  const hit = id ? PRICE_TABLE.find((p) => p.match.test(id)) : null;
  if (hit) return { price: fullPrice(hit), family: hit.family, known: hit.versions.includes(versionOf(id)) };
  return { price: PRICES[DEFAULT_MODEL], family: 'opus-5-5', known: false };
}

/**
 * The pseudo model Claude Code writes on its own API error entries (not a real model; never priced or counted). Kept
 * for older readers; analyzeTranscript asks the adapter (entries.entry().synthetic, the same value).
 */
const SYNTHETIC_MODEL = '<synthetic>';

/** The time zone "day" is computed in: the machine's own (set the TZ environment variable to use another). */
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The cache lifetime per type (s). A pause longer than this before a turn = the cache expired and was written again. */
const CACHE_TTL_S = { '5m': 300, '1h': 3600 };

/**
 * Price for a set of tokens. Older rows have only `cache_written` (the sum): subagents have a 5 minute cache
 * (the investigation, section 2.1), so the sum is then priced as 5 min. Newer rows have `cache_written_5m` and `cache_written_1h`.
 * @returns {number} USD
 */
function costUsd(tokens, model) {
  if (!tokens) return 0;
  const p = priceFor(model).price;
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  let s5 = tokens.cache_written_5m;
  let s1 = tokens.cache_written_1h;
  if (s5 == null && s1 == null) {
    s5 = n(tokens.cache_written);
    s1 = 0;
  } else {
    s5 = n(s5);
    s1 = n(s1);
    // Writes not split by type (older API responses) count as 5 min.
    const undivided = n(tokens.cache_written) - s5 - s1;
    if (undivided > 0) s5 += undivided;
  }
  return (
    (n(tokens.input) * p.input +
      n(tokens.output) * p.output +
      n(tokens.cache_read) * p.cache_read +
      s5 * p.cache_5m +
      s1 * p.cache_1h) /
    1e6
  );
}

/**
 * PC-1: the cost of a token set split by kind (input, output, cache read, cache write), by the same rules as costUsd
 * (the 5 min and 1 h writes at their own prices; writes without a split count as 5 min), so the four parts add up to
 * costUsd(tokens, model).
 * @returns {{ input: number, output: number, cache_read: number, cache_write: number }} USD
 */
function costByKind(tokens, model) {
  const t = tokens ?? {};
  return {
    input: costUsd({ input: t.input }, model),
    output: costUsd({ output: t.output }, model),
    cache_read: costUsd({ cache_read: t.cache_read }, model),
    cache_write: costUsd(
      { cache_written: t.cache_written, cache_written_5m: t.cache_written_5m, cache_written_1h: t.cache_written_1h },
      model,
    ),
  };
}

/**
 * The cost of a done row (or anything with tokens, model and byModel): the sum over `byModel` when the row has it (each
 * model at its own price), else the row's tokens at the price of its one `model` (older rows).
 * @returns {number} USD
 */
function costOf(r) {
  if (!r) return 0;
  const by = r.byModel && typeof r.byModel === 'object' ? Object.entries(r.byModel) : [];
  if (by.length) return by.reduce((s, [m, v]) => s + costUsd(v?.tokens, m), 0);
  return costUsd(r.tokens, r.model ?? undefined);
}

/** True when some model in the row has no price of its own (priced as its family or as DEFAULT_MODEL). */
function costAssumed(r) {
  const by = r?.byModel && typeof r.byModel === 'object' ? Object.keys(r.byModel) : [];
  if (by.length) return by.some((m) => !priceFor(m).known);
  return !!r?.model && !priceFor(r.model).known;
}

/**
 * Track id from the agent's mission (first user messages in the transcript): `prompt-<ID>.md` or "track <ID>"/"TRACK <ID>".
 * The ids in the queue can have hyphens and dots and start with a letter (A-1, alpha-2b); a regex that only takes
 * [A-Za-z0-9]+ or "TRACK <digits...>" would log such tracks with the agent id instead.
 * @returns {string|null}
 */
function trackFromText(text) {
  const t = String(text ?? '');
  const clean = (s) => s.replace(/[._-]+$/, '');
  const file = t.match(/prompt-([A-Za-z0-9][A-Za-z0-9._-]*?)\.md\b/);
  if (file) return clean(file[1]);
  // The reviewer's mission is "Read <scratchpad>\rev-<ID>\reviewer-<type>.md ..." (queue.mjs receive). Without this rule
  // the reviewers are logged with the agent id, and the review cost and the FINDINGS lines go missing.
  // The reviewer is now started with the CONTENT of that file (dispatch.sameTurnBlock), which names the package
  // "<scratchpad>\rev-<ID>\00-package.md".
  const rev = t.match(/(?:^|[\\/\s])rev-([A-Za-z0-9][A-Za-z0-9._-]*?)[\\/]+(?:reviewer-|00-package\.md)/);
  if (rev) return clean(rev[1]);
  // EFF-0a: the queue's own start messages (dispatch.trackMessage "You are track <id> in the work queue",
  // queueTriage.triageMessage "... for track <id> in the work queue", results.reviewerPrompt "... for track <id> (class")
  // also for an id that starts with a lowercase letter, which the general rule below leaves out on purpose.
  const own = t.match(/\btrack\s+([A-Za-z0-9][A-Za-z0-9._-]{0,40}?)\s+(?:in the work queue\b|\(class\b)/);
  if (own) return clean(own[1]);
  const word = t.match(/\b(?:TRACK|[Tt]rack)\s+([A-Z0-9][A-Za-z0-9._-]{1,40})/);
  if (word) return clean(word[1]);
  return null;
}

/**
 * The build agents (the agents that do the track itself): `track` for K and U, `track-d` for D and D+ (queueLogic.agentTypeFor).
 * A role map that only knows `track` loses the phase split for D and D+.
 */
const BUILD_AGENT_TYPES = ['track', 'track-d'];
const isBuildAgent = (type) => BUILD_AGENT_TYPES.includes(type);

/** The default idle threshold (minutes) for active time: a gap longer than this between two entries is not work. */
const IDLE_GAP_MIN = 5;

/** An empty token set (the fields of `tokens` in a done row). */
const emptyTokens = () => ({
  input: 0,
  output: 0,
  cache_read: 0,
  cache_written: 0,
  cache_written_5m: 0,
  cache_written_1h: 0,
});

// The client adapter's row reader (its entries, lib/clients/claude/entries.js for Claude): every transcript field
// timeCost reads (usage, content blocks, API errors, message id, model, version, cwd, the mission text) comes through
// it (0w W2b2), so a format change is fixed in one place. With no client named it is the host's reader (HN-10,
// lib/hostSession.js hostClient), asked per call so a takeover by another host is seen; null when the host has none
// (Codex and Antigravity today) or the host id is unknown: the callers say "not measured".
const rowsOf = (a) => (a?.entries && typeof a.entries.parse === 'function' && typeof a.entries.entry === 'function' ? a.entries : null);
const E = () => rowsOf(require('./hostSession.js').hostClient());

/**
 * The row reader of the client a row, attempt or agent belongs to (form S in plans/host-neutral-2026-12.md, HN-3a).
 * `client` is the record itself (its `client` field) or the client id. WHY: a mixed history (Claude rows next to Codex
 * or Antigravity rows) must be read with each row's own adapter, never in Claude's format by assumption.
 *   undefined           the host's reader (E() above, HN-10): null for a host without one.
 *   null, '', no field  the legacy source (lib/clients/index.js source): rows written before the field existed.
 *   an id               that client's `entries`; null when the id is unknown, the adapter has no `entries` (Codex and
 *                       Antigravity today) or sets capabilities.entries false: the caller says "not measured".
 * Never throws.
 * @param {string|null|undefined|{ client?: string|null }} client
 * @param {{ sourceOf?: (rowOrId: unknown) => object|null }} [o] sourceOf: the adapter lookup (default source; tests)
 * @returns {object|null}
 */
function entriesFor(client, { sourceOf = null } = {}) {
  if (client === undefined && !sourceOf) return E();
  try {
    const a = (sourceOf ?? require('./clients/index.js').source)(client ?? null);
    if (!a || a.capabilities?.entries === false) return null;
    return rowsOf(a);
  } catch {
    return null; // error-ignored: an adapter that cannot load has no rows the core can read
  }
}

/**
 * Adds one turn's API usage (as the client wrote it) to a token set (the same rules for the total and each model).
 * `rows` is the reader of the turn's client (entriesFor); the default reader when left out.
 */
function addUsage(tokens, u, rows = E()) {
  if (rows) addCounts(tokens, rows.usage(u)); // no reader (a host without one): nothing added, never Claude's names
}

/** Adds a usage in the adapter's names (entries.usage) to a token set. */
function addCounts(tokens, n) {
  const written = n.cacheWritten ?? 0;
  const five = n.cache5m;
  const hour = n.cache1h;
  tokens.input += n.input ?? 0;
  tokens.output += n.output ?? 0;
  tokens.cache_read += n.cacheRead ?? 0;
  tokens.cache_written += written;
  // Without a split (older API responses) the write counts as 5 min, as for subagents.
  tokens.cache_written_5m += five ?? (hour == null ? written : 0);
  tokens.cache_written_1h += hour ?? 0;
}

/**
 * The kind of an API error row in a transcript, or null when the row is not one. Claude Code wrote a failed API call
 * as an assistant entry (isApiErrorMessage, the HTTP status, a short code, model "<synthetic>" and "API Error: 529
 * Overloaded ..." as text), and since 2.1.317 also as a system api_error row (F1). Both forms are read by the client
 * host's adapter (its entries, lib/clients/claude/entries.js, 0w W2b1): 429, rate limit or the usage limit code
 * (usage_limit_reached, in both forms since W2b2) -> rate_limit, 529 or overloaded -> overloaded, anything else -> other.
 * A host without a reader gives null.
 * @returns {'rate_limit'|'overloaded'|'other'|null}
 */
function apiErrorKind(r) {
  return E()?.entry(r).apiError?.kind ?? null;
}

// ---- Output split (COST-ORCH-1): thinking, text and tool call arguments ------------------------------------------

/** The characters of one turn, kept per message id (a streamed message spans several rows). */
function charsOf(map, id) {
  let c = map.get(id);
  if (!c) map.set(id, (c = { text: 0, tool: 0, seen: new Set() }));
  return c;
}

/** Adds the text blocks of one assistant row to its turn (a block repeated on a later row of the message counts once). */
function addOutputChars(map, id, parts) {
  for (const p of parts ?? []) {
    if (p?.kind !== 'text' || typeof p.text !== 'string' || !p.text) continue;
    const c = charsOf(map, id);
    const key = `${p.text.length}:${p.text.slice(0, 64)}`;
    if (c.seen.has(key)) continue;
    c.seen.add(key);
    c.text += p.text.length;
  }
}

/** Adds one tool call's arguments (as JSON) to its turn; the caller counts each tool_use id once. */
function addToolChars(map, id, input) {
  let n = 0;
  try {
    n = JSON.stringify(input ?? {}).length;
  } catch {
    n = 0; // error-ignored: an argument that cannot be written as JSON adds nothing
  }
  charsOf(map, id).tool += n;
}

/**
 * Adds one turn's output to `split` ({ text, tool } in tokens): the output minus the turn's known thinking, divided by
 * the characters of its text blocks and tool arguments (none: all text).
 */
function splitOutput(split, output, thinking, chars) {
  const out = Number(output) || 0;
  const think = thinking != null && Number.isFinite(Number(thinking)) ? Math.min(out, Number(thinking)) : 0;
  const visible = Math.max(0, out - think);
  const text = chars?.text ?? 0;
  const tool = chars?.tool ?? 0;
  if (text + tool > 0) {
    split.text += (visible * text) / (text + tool);
    split.tool += (visible * tool) / (text + tool);
  } else split.text += visible;
}

/**
 * Computes usage from an agent transcript (JSONL). Streamed messages can span several lines with the same
 * message.id; they are counted once (last usage wins, first timestamp gives the turn's time).
 * Everything comes from this one pass over the text (the hook must stay fast):
 *   byModel     { <model>: { turns, tokens, cost_usd } } per real model; cost_usd (the total) is their sum, each model
 *               at its own price. `model` is the most used one (kept for older readers).
 *   tools       { <tool name>: { calls, errors } }; errors = tool_result blocks with is_error for a call of that tool.
 *   api_errors  { rate_limit, overloaded, other } from the API error entries (apiErrorKind); they are not model turns.
 *   active_s    duration_s minus the gaps longer than `idleGapMin` minutes between two consecutive timestamped
 *               entries; idle_gaps = the number of such gaps.
 *   thinking_tokens  the sum of usage.output_tokens_details.thinking_tokens over the turns that report it, and
 *               thinking_turns how many did. null (not 0) when no turn reports it: older Claude Code versions and
 *               other clients do not, and an unknown must not pull a median toward zero (lib/costMeasures.js).
 *   cc_version  the Claude Code version on the last entry that carries `version` (the version the agent ended on).
 *   cache_read_after_5m  ONLY with { outputSplit: true }: the cache read tokens of the turns that came more than 5 min
 *               after the previous turn (the reads only a 1 h cache keeps; experiment F-CACHE-TTL-1).
 *   output_split  ONLY with { outputSplit: true } (hook-time.mjs asks for it; the other readers' result is unchanged).
 *               COST-ORCH-1: output tokens split into { thinking, text, tool_args }, null without turns. thinking is
 *               thinking_tokens (null when unknown); the rest of each turn's output is split between its text blocks and
 *               its tool call arguments by their characters (an ESTIMATE: the API reports only the total). A turn without
 *               a thinking figure has its whole output split that way, and a turn with neither counts as text.
 *   detail     ONLY with { detail: true } (ravenseat cost, lib/turnTools.js; the hook never asks for it, so its rows are
 *               unchanged): { turns, resultChars, cwd }. turns = one entry per model turn in order: { ts, model, usage,
 *               calls: [{ id, name, input }], origin: 'user'|'notification'|null, prompt: number }, where origin and
 *               prompt are the kind and the number of the last real prompt before the turn (a system reminder, isMeta,
 *               and a user entry with only tool results are no prompt; a background task notification is
 *               'notification', see isNotification). resultChars = tool_use id -> the characters of its tool_result
 *               text. cwd = the working directory the entries record most often. replTools = REPL tool_use id -> the
 *               tool names its code used (the result row's toolsUsed, C3 Code Mode), only for a REPL call whose
 *               result row has that list (an assumed transcript field: absent is the normal case).
 * `text` is the whole JSONL text OR an iterable of its lines (TM-1: the hook and the CLI pass
 * lib/clients/claude/transcript.js readLines, so a transcript is streamed, never held whole). `onEntry(line, row, entry)`
 * is called once per parsed row (transcriptDigest uses it to keep the rows it needs in the same pass).
 * `client` (HN-3a, form S): the row, attempt or client id the transcript belongs to; it is read with that client's reader
 * (entriesFor). Left out: the default reader, as before. A client without a reader gives the result of an empty
 * transcript with `measured: false` and cost_usd null (not measured, never Claude's figures).
 * @param {string|Iterable<string>} text
 * @param {{ idleGapMin?: number, detail?: boolean, outputSplit?: boolean,
 *   onEntry?: (line: string, row: object, entry: object) => void, client?: unknown,
 *   sourceOf?: (rowOrId: unknown) => object|null }} [option]
 */
function analyzeTranscript(text, option = {}) {
  const { client, sourceOf = null, ...rest } = option ?? {};
  const rows = entriesFor(client, { sourceOf });
  // No reader: the empty result (no row is read, so no reader is needed for it).
  if (!rows) return { ...analyzeRows([], null, { ...rest, onEntry: null }), measured: false, cost_usd: null };
  return analyzeRows(text, rows, rest);
}

/** analyzeTranscript with the reader chosen (`rows`: the client's entries). */
function analyzeRows(text, rows, { idleGapMin = IDLE_GAP_MIN, detail = false, outputSplit = false, onEntry = null } = {}) {
  const idleMs = (Number(idleGapMin) > 0 ? Number(idleGapMin) : IDLE_GAP_MIN) * 60_000;
  const turns = new Map(); // message.id -> { usage, ts, model }
  const tool = new Set();
  const toolName = new Map(); // tool_use id -> tool name
  const tools = {};
  const errorSeen = new Set();
  const apiErrors = { rate_limit: 0, overloaded: 0, other: 0 };
  let first = null;
  let last = null;
  let previousEntry = null;
  let idleMsSum = 0;
  let idleGaps = 0;
  let firstChange = null;
  let callForChange = 0;
  let trackFromMission = null;
  let missionOpen = true; // false from the agent's first answer on (see the user rows below)
  let ccVersion = null;
  // detail only: the prompt the next turns answer, the result sizes and the working directories seen.
  let origin = null;
  let promptNo = 0;
  const resultChars = {};
  const replTools = {};
  const cwds = new Map();
  // COST-ORCH-1: the characters of each turn's visible output (text blocks, tool call arguments), for output_split.
  const outChars = new Map(); // message.id -> { text, tool, seen: Set }
  for (const line of linesOf(text)) {
    if (!line.trim()) continue;
    const r = rows.parse(line);
    if (r === undefined) continue; // a half line
    // The row in the adapter's terms; nothing below reads the raw row.
    const e = rows.entry(r);
    if (onEntry) onEntry(line, r, e);
    const ts = e.timestamp ? (e.at ?? NaN) : NaN;
    // TIMECOST-FIRST-TS-1: Claude Code 2.1.347+ writes non-message metadata rows (snapshots, attachments, queue ops)
    // carrying old parent-session timestamps before or between turns. Only real messages anchor `first`, and
    // non-message rows older than the current clock are ignored, while in-session progress/system heartbeats still
    // advance `last` and `previousEntry` so long test runs do not look like idle gaps.
    if (!Number.isNaN(ts)) {
      if (first === null) {
        if (e.hasMessage) {
          first = ts;
          last = ts;
          previousEntry = ts;
        }
      } else if (e.hasMessage || ts >= previousEntry) {
        if (last === null || ts > last) last = ts;
        // Active time: a long gap between two consecutive entries is idle (a stalled run, a wait, a sleep).
        if (previousEntry !== null && ts - previousEntry > idleMs) {
          idleMsSum += ts - previousEntry;
          idleGaps++;
        }
        if (previousEntry === null || ts > previousEntry) previousEntry = ts;
      }
    }
    // Claude Code writes its version on every entry; the last one is the version the agent ended on. Kept to tell a
    // change on the client or model side (a jump in thinking per turn on one version) from a change in the work.
    if (e.version) ccVersion = e.version;
    if (detail && e.cwd) cwds.set(e.cwd, (cwds.get(e.cwd) ?? 0) + 1);
    if (!e.hasMessage) {
      // A row without a message can still be an API error: the 2.1.317+ system api_error row (F1). Not a model turn.
      if (e.apiError?.form === 'system') apiErrors[e.apiError.kind]++;
      continue;
    }
    const parts = e.parts ?? [];
    if (e.kind === 'user') {
      // EFF-0a: only the mission (the user rows before the agent's first answer) names the task. A later message (a
      // SendMessage, a notification, a pasted report that says "track X") would GUESS a task for an agent with none.
      if (!trackFromMission && missionOpen) trackFromMission = trackFromText(e.text);
      if (detail) {
        for (const p of parts)
          if (p.kind === 'result' && p.id && !(p.id in resultChars)) resultChars[p.id] = rows.resultText(p.content).length;
        // C3: the tools a REPL call's code used, from the result row (assumed field; none = nothing kept).
        if (e.toolsUsed)
          for (const p of parts)
            if (p.kind === 'result' && p.id && toolName.get(p.id) === 'REPL' && !(p.id in replTools)) replTools[p.id] = e.toolsUsed;
        // A real prompt (not a system reminder, not only tool results) starts what the next turns answer.
        const onlyResults = parts.length > 0 && parts.every((p) => p.kind === 'result');
        if (!e.meta && !onlyResults) {
          promptNo++;
          origin = e.notification ? 'notification' : 'user';
        }
      }
      for (const p of parts) {
        if (p.kind !== 'result' || p.isError !== true) continue;
        if (p.id) {
          if (errorSeen.has(p.id)) continue;
          errorSeen.add(p.id);
        }
        const name = toolName.get(p.id) ?? 'unknown';
        tools[name] ??= { calls: 0, errors: 0 };
        tools[name].errors++;
      }
      continue;
    }
    if (e.kind !== 'assistant') continue;
    missionOpen = false;
    if (e.apiError) {
      apiErrors[e.apiError.kind]++;
      continue;
    }
    const id = e.messageId;
    if (id && e.usage && !e.synthetic) {
      const earlier = turns.get(id);
      turns.set(id, {
        usage: e.usage,
        thinking: e.thinking,
        ts: earlier?.ts ?? (Number.isNaN(ts) ? null : ts),
        model: e.model ?? earlier?.model ?? null,
        ...(detail
          ? { calls: earlier?.calls ?? [], origin: earlier ? earlier.origin : origin, prompt: earlier ? earlier.prompt : promptNo }
          : {}),
      });
    }
    if (id) addOutputChars(outChars, id, parts);
    for (const p of e.tools) {
      if (!p.id || tool.has(p.id)) continue;
      tool.add(p.id);
      if (id) addToolChars(outChars, id, p.input);
      const name = String(p.name ?? 'unknown');
      toolName.set(p.id, name);
      if (detail && id) turns.get(id)?.calls?.push({ id: p.id, name, input: p.input ?? {} });
      tools[name] ??= { calls: 0, errors: 0 };
      tools[name].calls++;
      if (firstChange === null) {
        if (['Edit', 'Write', 'NotebookEdit'].includes(p.name)) firstChange = ts;
        else callForChange++;
      }
    }
  }
  const tokens = emptyTokens();
  const byModel = {};
  const context = [];
  const models = new Map();
  let cacheExpiry = 0;
  let cacheExpiryUsd = 0;
  let previousTs = null;
  let thinking = 0;
  let thinkingTurns = 0;
  const split = { text: 0, tool: 0 };
  let readAfter5m = 0;
  let wrote1h = false;
  let wrote5m = false;
  for (const [turnId, { usage: u, thinking: think, ts, model }] of turns) {
    splitOutput(split, u.output ?? 0, think, outChars.get(turnId));
    // Thinking is part of output_tokens; the detail is only there on newer responses (absent = unknown, not 0).
    if (think != null && Number.isFinite(Number(think))) {
      thinking += Number(think);
      thinkingTurns++;
    }
    const written = u.cacheWritten ?? 0;
    const read = u.cacheRead ?? 0;
    const hour = u.cache1h;
    // TIMELOG-FIELDS-1: the cache TTL the turns actually wrote (a 1 h write anywhere makes it 1h).
    if ((hour ?? 0) > 0) wrote1h = true;
    else if ((u.cache5m ?? (hour == null ? written : 0)) > 0) wrote5m = true;
    addCounts(tokens, u);
    // A turn without a model id is priced as DEFAULT_MODEL (as before) and kept under that name.
    const key = model ?? DEFAULT_MODEL;
    byModel[key] ??= { turns: 0, tokens: emptyTokens(), cost_usd: 0 };
    byModel[key].turns++;
    addCounts(byModel[key].tokens, u);
    context.push((u.input ?? 0) + read + written);
    if (model) models.set(model, (models.get(model) ?? 0) + 1);
    // Cache expiry: the turn came after a pause longer than the cache lifetime and wrote more than it read (the whole context
    // was written again). The investigation, section 2.1: about $2.25 per expiry for an agent at 450k, vs $0.09 for a normal turn.
    const ttl = (hour ?? 0) > 0 ? CACHE_TTL_S['1h'] : CACHE_TTL_S['5m'];
    if (ts !== null && previousTs !== null && ts - previousTs > ttl * 1000 && written > read) {
      cacheExpiry++;
      // S8, PC-5: what the expiry cost EXTRA: the cache write of this turn at the turn's model price, minus the cache
      // read the turn would have paid for the same tokens with a warm cache (the reads and output were paid anyway).
      // 200k at 5 min on Opus 5.5: $1.00 written, $0.04 it would have read, so $0.96 extra. Without a split the write
      // counts as 5 min, as in addCounts.
      const five = u.cache5m ?? (hour == null ? written : 0);
      const write = costUsd({ cache_written: written, cache_written_5m: five, cache_written_1h: hour ?? 0 }, key);
      cacheExpiryUsd += Math.max(0, write - costUsd({ cache_read: written }, key));
    }
    // F-CACHE-TTL-1: the cache read of a turn more than 5 min after the previous one (a read only a 1 h cache keeps).
    if (ts !== null && previousTs !== null && ts - previousTs > CACHE_TTL_S['5m'] * 1000) readAfter5m += read;
    if (ts !== null) previousTs = ts;
  }
  let costSum = 0;
  for (const [name, v] of Object.entries(byModel)) {
    const c = costUsd(v.tokens, name);
    costSum += c;
    v.cost_usd = Math.round(c * 10000) / 10000;
  }
  const sorted = [...context].sort((x, y) => x - y);
  const model = [...models.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const duration = first !== null && last !== null ? Math.round((last - first) / 1000) : null;
  return {
    duration_s: duration,
    active_s: duration != null ? Math.max(0, Math.round((last - first - idleMsSum) / 1000)) : null,
    idle_gaps: idleGaps,
    toolCall: tool.size,
    modelTurns: turns.size,
    tokens,
    model,
    byModel,
    tools,
    api_errors: apiErrors,
    cache_expiry: cacheExpiry,
    cache_expiry_usd: Math.round(cacheExpiryUsd * 10000) / 10000,
    thinking_tokens: thinkingTurns ? thinking : null,
    thinking_turns: thinkingTurns,
    ...(outputSplit
      ? {
          output_split: turns.size
            ? { thinking: thinkingTurns ? thinking : null, text: Math.round(split.text), tool_args: Math.round(split.tool) }
            : null,
          cache_read_after_5m: readAfter5m,
          // TIMELOG-FIELDS-1: left out when no turn wrote the cache (unknown, not a guess).
          ...(wrote1h || wrote5m ? { cache_ttl: wrote1h ? '1h' : '5m' } : {}),
        }
      : {}),
    cc_version: ccVersion,
    cost_usd: Math.round(costSum * 100) / 100,
    context: context.length
      ? {
          start: context[0],
          median: sorted[Math.floor(sorted.length / 2)],
          end: context[context.length - 1],
        }
      : null,
    first_change_s:
      firstChange !== null && first !== null
        ? Math.round((firstChange - first) / 1000)
        : null,
    call_for_first_change: firstChange !== null ? callForChange : null,
    track: trackFromMission,
    ...(detail
      ? {
          detail: {
            turns: [...turns.values()].map((x) => ({
              ts: x.ts,
              model: x.model,
              // The usage as Claude Code wrote it (turnTools and ravenseat cost read these turns).
              usage: x.usage.raw,
              calls: x.calls ?? [],
              origin: x.origin ?? null,
              prompt: x.prompt ?? 0,
            })),
            resultChars,
            replTools,
            cwd: [...cwds.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
          },
        }
      : {}),
  };
}

/** The lines of a transcript given as text (split) or as an iterable of lines (a stream, passed on as it is). */
function linesOf(text) {
  if (text != null && typeof text !== 'string' && typeof text[Symbol.iterator] === 'function') return text;
  return String(text).split('\n');
}

/**
 * One streamed pass over a transcript for the readers that used to hold it whole (cli/tracks.mjs, the board; TM-1):
 * { stat, text, lines }. stat = analyzeTranscript; text = a small JSONL with only the rows the text readers use: the first
 * user row with a message (logic/results.js firstUserMessage, missionNamesTask, the mission's track label) and the
 * last assistant row with an answer, a non-empty text part or a handback (results.js lastAnswer, parseFindings). Both
 * readers give the same result on this text as on the whole transcript. lines = the rows read (0: an empty or
 * missing file, the caller treats it as no transcript).
 * @param {string|Iterable<string>} lines
 * `client` and `sourceOf` as in analyzeTranscript (HN-3a): a client without a reader gives lines 0 (no transcript).
 * @param {{ idleGapMin?: number, client?: unknown, sourceOf?: (rowOrId: unknown) => object|null }} [option]
 */
function transcriptDigest(lines, { idleGapMin = IDLE_GAP_MIN, client, sourceOf = null } = {}) {
  let firstUser = null;
  let lastAnswer = null;
  let n = 0;
  const onEntry = (line, r, e) => {
    n++;
    if (firstUser === null && r?.type === 'user' && r.message) firstUser = line;
    if (e.kind === 'assistant' && e.parts?.some((p) => (p.kind === 'text' && String(p.text ?? '').trim()) || (p.kind === 'tool' && p.handback)))
      lastAnswer = line;
  };
  const stat = analyzeTranscript(lines, { idleGapMin, onEntry, client, sourceOf });
  return { stat, text: [firstUser, lastAnswer].filter((x) => x !== null).join('\n'), lines: n };
}

/**
 * Is this user entry a background task notification? The adapter decides (entries.entry().notification: the origin
 * fields, or the text when they are missing). A host without a reader gives false.
 */
function isNotification(r) {
  return E()?.entry(r).notification ?? false;
}

// ---- Main session usage, read in steps (COST-ORCH-1) -------------------------------------------------------------
//
// WHY: the main (orchestrator) session's cost was only in the status line's `session` rows (USD, no tokens), so its
// split by kind and its pulse turns lived only in the transcript, which Claude Code deletes after cleanupPeriodDays.
// A main transcript grows for days (hundreds of MB), so it is read in steps from a saved byte offset
// (lib/eventRows.js updateSessionUsage) and the counts are kept in a small JSON state. The rules are analyzeTranscript's:
// a streamed message spans several rows with one message id and its LAST usage counts (the open message stays
// `pending` until another id or a prompt comes, also across steps), a turn after a pause longer than its cache lifetime
// that wrote more than it read is a cache expiry, and active time leaves out gaps longer than idleGapMin.
// Pulse turns: a prompt matching PULSE_PROMPT starts one, and it lasts until the next real prompt; it is "OK only"
// when its last answer text matches PULSE_OK. Its USD is the turns it covers (the measured method of 10.12,
// scratchpad tok/pulse-cost.mjs).

/** A queue pulse prompt: the owner's "Queue pulse ..." loop or `ravenseat rescue on`'s "Rescue pulse: ..." (leading tags skipped). */
const PULSE_PROMPT = /^(?:\s*<[^>]+>)*\s*(?:Queue|Rescue) pulse\b/i;
/** A pulse answer that is only OK: "Pulse HH:MM: OK" (docs/pulse-checklist.md) or a bare "OK". */
const PULSE_OK = /^\s*(?:Pulse \d{1,2}:\d{2}:\s*)?OK\.?\s*$/i;

/** An empty step state (JSON only: it is saved between hook calls). */
function emptySessionUsage() {
  return {
    tokens: emptyTokens(),
    byModel: {},
    turns: 0,
    cache_expiry: 0,
    cache_expiry_usd: 0,
    active_s: 0,
    last_at: null,
    last_turn_at: null,
    pending: null,
    prompt: null,
    pulse: { turns: 0, ok_turns: 0, usd: 0, ok_usd: 0 },
    cache_read_after_5m: 0,
  };
}

/** The numbers of an adapter usage, for the state (no raw object). */
const usageCounts = (u) => ({
  input: u?.input ?? 0,
  output: u?.output ?? 0,
  cacheRead: u?.cacheRead ?? 0,
  cacheWritten: u?.cacheWritten ?? 0,
  cache5m: u?.cache5m ?? null,
  cache1h: u?.cache1h ?? null,
});

/** Counts the pending message as a turn (tokens, model, expiry, the open prompt's USD). Mutates `s`. */
function commitPending(s) {
  const p = s.pending;
  if (!p) return;
  s.pending = null;
  const u = p.usage;
  const key = p.model ?? DEFAULT_MODEL;
  addCounts(s.tokens, u);
  s.byModel[key] ??= emptyTokens();
  addCounts(s.byModel[key], u);
  s.turns++;
  const one = emptyTokens();
  addCounts(one, u);
  const usd = costUsd(one, key);
  const written = u.cacheWritten ?? 0;
  const hour = u.cache1h;
  const ttl = (hour ?? 0) > 0 ? CACHE_TTL_S['1h'] : CACHE_TTL_S['5m'];
  if (p.at != null && s.last_turn_at != null && p.at - s.last_turn_at > ttl * 1000 && written > (u.cacheRead ?? 0)) {
    s.cache_expiry++;
    const five = u.cache5m ?? (hour == null ? written : 0);
    const write = costUsd({ cache_written: written, cache_written_5m: five, cache_written_1h: hour ?? 0 }, key);
    s.cache_expiry_usd += Math.max(0, write - costUsd({ cache_read: written }, key));
  }
  if (p.at != null && s.last_turn_at != null && p.at - s.last_turn_at > CACHE_TTL_S['5m'] * 1000)
    s.cache_read_after_5m = (s.cache_read_after_5m ?? 0) + (u.cacheRead ?? 0);
  if (p.at != null) s.last_turn_at = p.at;
  if (s.prompt) {
    s.prompt.usd += usd;
    if (s.prompt.pulse) s.pulse.usd += usd;
  }
}

/** Closes the open prompt (an OK-only pulse is counted now) and opens the next one. Mutates `s`. */
function nextPrompt(s, pulse) {
  commitPending(s);
  const open = s.prompt;
  if (open?.pulse && open.ok) {
    s.pulse.ok_turns++;
    s.pulse.ok_usd += open.usd;
  }
  s.prompt = { pulse, usd: 0, ok: false };
  if (pulse) s.pulse.turns++;
}

/**
 * One step: the state after the given transcript rows (an iterable of JSONL lines, the rows after the last step).
 * Never mutates `prev`; a broken or missing state starts empty.
 * @param {object|null} prev  emptySessionUsage() or an earlier result
 * @param {Iterable<string>} lines
 * `client` and `sourceOf` as in analyzeTranscript (HN-3a): a session of a client without a reader stays at `prev`
 * (nothing read, nothing guessed).
 * @param {{ idleGapMin?: number, client?: unknown, sourceOf?: (rowOrId: unknown) => object|null }} [o]
 */
function sessionUsageStep(prev, lines, { idleGapMin = IDLE_GAP_MIN, client, sourceOf = null } = {}) {
  const s = prev && typeof prev === 'object' && prev.tokens ? JSON.parse(JSON.stringify(prev)) : emptySessionUsage();
  const idleMs = (Number(idleGapMin) > 0 ? Number(idleGapMin) : IDLE_GAP_MIN) * 60_000;
  const rows = entriesFor(client, { sourceOf });
  if (!rows) return s;
  for (const line of linesOf(lines)) {
    if (!line.trim()) continue;
    const r = rows.parse(line);
    if (r === undefined) continue;
    const e = rows.entry(r);
    const at = e.timestamp ? (e.at ?? NaN) : NaN;
    if (!Number.isNaN(at)) {
      if (s.last_at != null && at > s.last_at && at - s.last_at <= idleMs) s.active_s += (at - s.last_at) / 1000;
      if (s.last_at == null || at > s.last_at) s.last_at = at;
    }
    if (!e.hasMessage) continue;
    const parts = e.parts ?? [];
    if (e.kind === 'user') {
      if (parts.length > 0 && parts.every((p) => p.kind === 'result')) continue;
      const pulse = PULSE_PROMPT.test(String(e.text ?? ''));
      // A system reminder (isMeta) is no prompt, unless it carries the pulse.
      if (pulse || !e.meta) nextPrompt(s, pulse);
      continue;
    }
    if (e.kind !== 'assistant' || e.apiError || e.synthetic) continue;
    const id = e.messageId;
    if (id && e.usage) {
      if (s.pending && s.pending.id !== id) commitPending(s);
      s.pending = {
        id,
        usage: usageCounts(e.usage),
        model: e.model ?? s.pending?.model ?? null,
        at: s.pending?.at ?? (Number.isNaN(at) ? null : at),
      };
    }
    const text = parts.filter((p) => p.kind === 'text' && String(p.text ?? '').trim()).pop();
    if (text && s.prompt) s.prompt.ok = PULSE_OK.test(text.text);
  }
  return s;
}

/**
 * The columns a `session` row keeps from a step state (the open message counted, the open prompt not yet: its pulse
 * is counted when it started, its OK when the next prompt comes). USD at list price, each model at its own price;
 * cost_by_kind adds up to own_usd.
 * @returns {{ tokens: object, own_usd: number, cost_by_kind: { input: number, output: number, cache_read: number,
 *   cache_write: number }, model_turns: number, cache_expiry: number, cache_expiry_usd: number, active_s: number,
 *   pulse: { turns: number, ok_turns: number, usd: number, ok_usd: number } }|null}
 */
function sessionUsageFields(state) {
  if (!state || typeof state !== 'object' || !state.tokens) return null;
  const s = JSON.parse(JSON.stringify(state));
  commitPending(s);
  const kind = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  for (const [m, t] of Object.entries(s.byModel)) {
    const c = costByKind(t, m);
    for (const k of Object.keys(kind)) kind[k] += c[k];
  }
  const r4 = (x) => Math.round(x * 10000) / 10000;
  const own = Object.values(kind).reduce((a, b) => a + b, 0);
  return {
    tokens: s.tokens,
    own_usd: r4(own),
    cost_by_kind: Object.fromEntries(Object.entries(kind).map(([k, v]) => [k, r4(v)])),
    model_turns: s.turns,
    cache_expiry: s.cache_expiry,
    cache_expiry_usd: r4(s.cache_expiry_usd),
    active_s: Math.round(s.active_s),
    cache_read_after_5m: s.cache_read_after_5m ?? 0,
    pulse: { turns: s.pulse.turns, ok_turns: s.pulse.ok_turns, usd: r4(s.pulse.usd), ok_usd: r4(s.pulse.ok_usd) },
  };
}

// One formatter per time zone, made on first use. Building an Intl.DateTimeFormat is slow (it loads the zone and locale
// data), and dayFor runs once per usage event: with a 150,000-row time log that was over half of `ravenseat cost`
// (review 2026-11-11). A formatter with an explicit timeZone gives the same result every time, so caching it changes no
// output. A zone Intl does not know throws (RangeError) as before and is not cached.
const DAY_FORMATS = new Map();
function dayFormat(tz) {
  let f = DAY_FORMATS.get(tz);
  if (!f) {
    // en-CA formats dates as YYYY-MM-DD.
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    DAY_FORMATS.set(tz, f);
  }
  return f;
}

/** The date (YYYY-MM-DD) an ISO timestamp has in the time zone `tz`. */
function dayFor(iso, tz = TZ) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return dayFormat(tz).format(d);
}

/** Reads JSONL text into rows; broken lines are skipped (the file is written by several processes). */
function readRows(text) {
  const out = [];
  for (const l of String(text ?? '').split('\n')) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      /* half line from a concurrent writer */
    }
  }
  return out;
}

// lib/projectRoot.js, loaded on first use (as the inline require did) and kept: bareAgentType runs once per usage event.
let projectRootLib;
const bareAgentType = (t) => (projectRootLib ??= require('./projectRoot.js')).bareAgentType(t);

/** A finite number, or null (missing or not a number). */
const num0 = (x) => (x != null && Number.isFinite(Number(x)) ? Number(x) : null);

/** The key a usage row is deduplicated on: agent_id, otherwise track + time (older manual rows). */
const agentKey = (r) => r.agent_id ?? `${r.track ?? '?'}|${r.time}`;

/**
 * The usage split into events: one per "done" row with tokens, with the GROWTH since the previous row for the same agent
 * (the rows are cumulative). The sum over all events = last row per agent.
 * `tokens` is the growth in raw tokens (input, output, cache_read, cache_written, cache_written_5m, cache_written_1h)
 * the same way, for the weekly quota model in lib/queueCapacity.js and the Statistics token mix. `byModel` (PC-1, when
 * the agent's rows have it) is the same growth per model, so the token mix can price each model and each cache write
 * type at its own price. `round` is the fix-round number when the label is `<id>-r<N>` (roundOf), else null. `model`
 * is the row's main model (the price for an event without byModel), and `cache_expiry_usd` the growth of the extra
 * cost of the turns that came after an expiry (rows from S8 on; from PC-5 the write minus the read it replaced).
 * `output_split` (COST-ORCH-1, only when the row has one) is the growth of { thinking, text, tool_args } the same way,
 * and `cache_read_after_5m` (likewise) the growth of the cache reads more than 5 min after the previous turn.
 * @returns {{ agent: string, type: string, track: string, round: number|null, time: string, day: string, usd: number, turns: number,
 *   cache_expiry: number, cache_expiry_usd: number, model: string|null, assumed: boolean, tokens: { input: number, output: number, cache_read: number,
 *   cache_written: number, cache_written_5m: number, cache_written_1h: number },
 *   byModel?: Record<string, { tokens: object }> }[]}
 */
function usageEvents(rows, tz = TZ) {
  const perAgent = new Map();
  for (const r of rows) {
    if (r?.event !== 'done' || !r.tokens) continue;
    const k = agentKey(r);
    if (!perAgent.has(k)) perAgent.set(k, []);
    perAgent.get(k).push(r);
  }
  const out = [];
  for (const [agent, list] of perAgent) {
    list.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    let previous = { usd: 0, turns: 0, expiry: 0, expiryUsd: 0 };
    // The growth of one token set against the highest seen so far (the rows are cumulative), updating `seen`.
    const grow = (tokens, seen) => {
      const growth = {};
      for (const k of Object.keys(seen)) {
        const v = Number(tokens?.[k] ?? 0) || 0;
        growth[k] = Math.max(0, v - seen[k]);
        seen[k] = Math.max(seen[k], v);
      }
      return growth;
    };
    const previousTok = emptyTokens();
    // PC-1: the highest tokens seen per model. `perModel` stays true while every row so far had byModel: a row with
    // byModel after one without would count the earlier usage again, so such an event falls back to tokens + model.
    const previousByModel = new Map();
    let perModel = true;
    // COST-ORCH-1: the output split (rows from then on), grown the same way; unknown thinking counts as 0 here.
    const previousSplit = { thinking: 0, text: 0, tool_args: 0 };
    let previousLate = 0;
    for (const r of list) {
      const growth = grow(r.tokens, previousTok);
      const split = r.output_split && typeof r.output_split === 'object' ? grow(r.output_split, previousSplit) : null;
      const late = num0(r.cache_read_after_5m);
      const lateGrowth = late == null ? null : Math.max(0, late - previousLate);
      if (late != null) previousLate = Math.max(previousLate, late);
      const hasBy = r.byModel && typeof r.byModel === 'object' && Object.keys(r.byModel).length > 0;
      perModel = perModel && hasBy;
      let byModel;
      if (perModel) {
        byModel = {};
        for (const [m, v] of Object.entries(r.byModel)) {
          if (!previousByModel.has(m)) previousByModel.set(m, emptyTokens());
          byModel[m] = { tokens: grow(v?.tokens, previousByModel.get(m)) };
        }
      }
      const now = {
        usd: costOf(r),
        turns: Number(r.modelTurns ?? 0),
        expiry: Number(r.cache_expiry ?? 0),
        expiryUsd: Number(r.cache_expiry_usd ?? 0) || 0,
      };
      out.push({
        agent,
        type: bareAgentType(r.agent_type) ?? 'unknown',
        track: r.track ?? agent,
        round: roundOf(r.track),
        time: r.time,
        day: dayFor(r.time, tz),
        usd: Math.max(0, now.usd - previous.usd),
        turns: Math.max(0, now.turns - previous.turns),
        cache_expiry: Math.max(0, now.expiry - previous.expiry),
        cache_expiry_usd: Math.max(0, Math.round((now.expiryUsd - previous.expiryUsd) * 10000) / 10000),
        model: r.model ?? null,
        assumed: costAssumed(r),
        tokens: growth,
        ...(byModel ? { byModel } : {}),
        ...(split ? { output_split: split } : {}),
        ...(lateGrowth != null ? { cache_read_after_5m: lateGrowth } : {}),
      });
      // A row without full analysis (transcript too large) can be lower than the previous one: keep the highest.
      previous = {
        usd: Math.max(previous.usd, now.usd),
        turns: Math.max(previous.turns, now.turns),
        expiry: Math.max(previous.expiry, now.expiry),
        expiryUsd: Math.max(previous.expiryUsd, now.expiryUsd),
      };
    }
  }
  return out;
}

/** Today's (or a given day's) usage in USD, all agent types. For the budget guard in queue.mjs. */
function dailyUsage(rows, day, tz = TZ) {
  return usageEvents(rows, tz)
    .filter((h) => h.day === day)
    .reduce((s, h) => s + h.usd, 0);
}

/**
 * Summary for `log-time.mjs --cost`: total, per agent type, per track and (with the queue) per risk class.
 * @param {object[]} rows
 * @param {{ day?: string|null, tz?: string, classFor?: (track: string) => string|null }} [option]
 */
function summarizeCost(rows, { day = null, tz = TZ, classFor = () => null } = {}) {
  const events = usageEvents(rows, tz).filter((h) => !day || h.day === day);
  const perType = new Map();
  const perTrack = new Map();
  const perClass = new Map();
  let total = 0;
  let assumed = false;
  for (const h of events) {
    total += h.usd;
    assumed ||= h.assumed;
    const t = perType.get(h.type) ?? { usd: 0, agents: new Set(), cache_expiry: 0 };
    t.usd += h.usd;
    t.agents.add(h.agent);
    t.cache_expiry += h.cache_expiry;
    perType.set(h.type, t);
    const s = perTrack.get(h.track) ?? { usd: 0, types: new Set(), cache_expiry: 0, turns: 0 };
    s.usd += h.usd;
    s.types.add(h.type);
    s.cache_expiry += h.cache_expiry;
    s.turns += h.turns;
    perTrack.set(h.track, s);
    const cls = classFor(h.track) ?? 'unknown';
    perClass.set(cls, (perClass.get(cls) ?? 0) + h.usd);
  }
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    day,
    total: r2(total),
    assumed,
    perType: [...perType.entries()]
      .map(([type, t]) => ({
        type,
        usd: r2(t.usd),
        agents: t.agents.size,
        cache_expiry: t.cache_expiry,
        share: total > 0 ? Math.round((t.usd / total) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.usd - a.usd),
    perTrack: [...perTrack.entries()]
      .map(([track, s]) => ({
        track,
        usd: r2(s.usd),
        types: [...s.types].sort(),
        cache_expiry: s.cache_expiry,
        turns: s.turns,
      }))
      .sort((a, b) => b.usd - a.usd),
    perClass: [...perClass.entries()]
      .map(([cls, usd]) => ({ class: cls, usd: r2(usd) }))
      .sort((a, b) => b.usd - a.usd),
  };
}

/**
 * The rows for `log-time.mjs --show`: all rows, but for every agent only the LAST "done" row (they are cumulative).
 * The order is kept.
 */
function deduplicateDone(rows) {
  const last = new Map();
  rows.forEach((r, i) => {
    if (r?.event === 'done' && r.agent_id) last.set(r.agent_id, i);
  });
  return rows.filter(
    (r, i) => !(r?.event === 'done' && r.agent_id && last.get(r.agent_id) !== i),
  );
}

/**
 * The queue's task id for a track label from the time log. Fix rounds are started as separate agents with labels such
 * as "A-1-r2" or "B-2-round2"; they belong to task A-1 / B-2.
 */
function taskIdFor(track, exists) {
  if (exists(track)) return track;
  const without = String(track).replace(ROUND_SUFFIX, '');
  return without !== track && exists(without) ? without : null;
}

/** The fix-round suffix on a track label: `-r<N>` (ravenseat resume, logic/attempt.js labelFor) or `-round<N>`. */
const ROUND_SUFFIX = /-(?:r|round)(\d+)$/i;
/**
 * The round number in a track label ("A-1-r2" -> 2), or null for a label without the suffix. The track itself is
 * always the bare id (round 0 in labelFor), so `-r1` is the first round `ravenseat resume` started, never the track.
 */
function roundOf(track) {
  const m = String(track ?? '').match(ROUND_SUFFIX);
  return m ? Number(m[1]) : null;
}

/**
 * The time the FIRST reviewer for task `id` started, from the time log rows (hook-time writes a
 * "start" row per agent). An agent belongs to the task when one of its rows has the track label `id` or a fix round of
 * it (taskIdFor); the start row can lack the label when the transcript was not written yet, so the agent's earliest
 * row applies. Only agents of `types` (the reviewer types) and only starts at or after `from` (t_receive) are counted.
 * @param {object[]} rows
 * @param {string} id
 * @param {{ types: string[], from?: string|null }} option
 * @returns {string|null} ISO-time
 */
function firstReviewStart(rows, id, { types, from = null }) {
  const isId = (s) => s === id;
  const belongsTo = new Set();
  const first = new Map();
  const type = new Map();
  for (const r of rows ?? []) {
    if (!r?.agent_id) continue;
    if (r.agent_type) type.set(r.agent_id, bareAgentType(r.agent_type));
    if (r.track && taskIdFor(r.track, isId) === id) belongsTo.add(r.agent_id);
    const t = Date.parse(r.time);
    if (Number.isNaN(t)) continue;
    const f = first.get(r.agent_id);
    if (f == null || t < f) first.set(r.agent_id, t);
  }
  const limit = from ? Date.parse(from) : NaN;
  let best = null;
  for (const agent of belongsTo) {
    if (!types.includes(type.get(agent))) continue;
    const t = first.get(agent);
    if (t == null || (!Number.isNaN(limit) && t < limit)) continue;
    if (best == null || t < best) best = t;
  }
  return best == null ? null : new Date(best).toISOString();
}

/**
 * Changed code lines (inserted + deleted) from `git diff --shortstat`, e.g.
 * " 3 files changed, 120 insertions(+), 4 deletions(-)" -> 124. Empty diff gives 0; unrecognizable text or null gives null.
 * @returns {number|null}
 */
function diffLinesFromShortstat(text) {
  if (text == null) return null;
  const t = String(text).trim();
  if (!t) return 0;
  if (!/\bfiles? changed\b/.test(t)) return null;
  const input = t.match(/(\d+) insertions?\(\+\)/);
  const out = t.match(/(\d+) deletions?\(-\)/);
  return (input ? Number(input[1]) : 0) + (out ? Number(out[1]) : 0);
}

// ---- Run settings on a time log row (TIMELOG-FIELDS-1) ------------------------------------------------------------
const EFFORT_LEVEL = /^(?:low|medium|high|xhigh|max)$/;
const CACHE_TTL = /^(?:5m|1h)$/;
const SAFE_AGENT_NAME = /^[\w.-]{1,80}$/;
const MAX_SETTINGS_BYTES = 256 * 1024;

/** One key of a markdown file's YAML frontmatter (`key: value` between the leading `---` lines), or null (pure). */
function frontmatterValue(text, key) {
  const raw = String(text ?? '');
  // A byte order mark (char code 0xFEFF) before the frontmatter is skipped.
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  if (!m) return null;
  const line = m[1].split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
  return line ? line.slice(key.length + 1).trim().replace(/^(['"])(.*)\1$/, '$2') : null;
}

const wholePositive = (v) => {
  const n = Number(v);
  return v != null && v !== '' && Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * The run settings a time log row records (pure): `effort` from the agent definition's frontmatter, else the hook
 * input's effort level, else CLAUDE_EFFORT, else `effortLevel` in the settings; `compaction_window` from
 * CLAUDE_CODE_AUTO_COMPACT_WINDOW, else the first settings file with a positive `autoCompactWindow`; `cache_ttl` from
 * the cache writes the transcript saw (analyzeTranscript with outputSplit), else `subagentPromptCacheTtl`. A field that
 * is unknown or not a valid value is left out, never guessed.
 * @param {{ agentText?: string|null, hookEffort?: string|null, env?: Record<string, string|undefined>,
 *   settings?: object[], observedTtl?: string|null }} [o] settings: the parsed settings files, highest precedence first
 * @returns {{ effort?: string, compaction_window?: number, cache_ttl?: string }}
 */
function rowSettings({ agentText = null, hookEffort = null, env = {}, settings = [], observedTtl = null } = {}) {
  const list = (Array.isArray(settings) ? settings : []).filter((s) => s && typeof s === 'object');
  const out = {};
  const effort = [frontmatterValue(agentText, 'effort'), hookEffort, env?.CLAUDE_EFFORT, ...list.map((s) => s.effortLevel)]
    .map((v) => (v == null ? '' : String(v).trim().toLowerCase()))
    .find((v) => EFFORT_LEVEL.test(v));
  if (effort) out.effort = effort;
  const window = [env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW, ...list.map((s) => s.autoCompactWindow)].map(wholePositive).find((v) => v != null);
  if (window) out.compaction_window = window;
  const ttl = [observedTtl, ...list.map((s) => s.subagentPromptCacheTtl)]
    .map((v) => (v == null ? '' : String(v).trim()))
    .find((v) => CACHE_TTL.test(v));
  if (ttl) out.cache_ttl = ttl;
  return out;
}

/**
 * rowSettings with the reads done: the agent definition (`<name>.md` in the project's .claude/agents, the user's, and
 * the plugin's own agents folder; a plugin-qualified type such as `ravenseat:track` looks in the plugin's first) and
 * the Claude Code settings files (.claude/settings.local.json, .claude/settings.json, the user's settings.json). A
 * file that is missing, too large or not valid is skipped. Never throws.
 * @param {{ agentType?: string|null, root?: string, env?: Record<string, string|undefined>, home?: string,
 *   observedTtl?: string|null, hookEffort?: string|null }} [o]
 */
function runSettingsFor({ agentType = null, root = process.cwd(), env = process.env, home = null, observedTtl = null, hookEffort = null } = {}) {
  try {
    const fs = require('node:fs');
    const path = require('node:path');
    const readSmall = (file) => {
      try {
        const st = fs.statSync(file);
        return st.isFile() && st.size <= MAX_SETTINGS_BYTES ? fs.readFileSync(file, 'utf8') : null;
      } catch {
        return null; // error-ignored: a missing or unreadable file only leaves its field out
      }
    };
    const json = (file) => {
      const t = readSmall(file);
      if (t == null) return null;
      try {
        return JSON.parse(t);
      } catch {
        return null; // error-ignored: a broken settings file is skipped, as Claude Code would show it
      }
    };
    const { claudeDir } = require('./clients/claude/folder.js');
    const userDir = home ? claudeDir(env ?? {}, home) : claudeDir(env ?? {});
    const pluginAgents = path.resolve(__dirname, '..', '..', '..', 'agents');
    const type = agentType == null ? '' : String(agentType);
    const name = type.split(':').pop();
    let agentText = null;
    if (SAFE_AGENT_NAME.test(name) && !/^\.+$/.test(name)) {
      const dirs = [path.join(root, '.claude', 'agents'), path.join(userDir, 'agents')];
      if (type.includes(':')) dirs.unshift(pluginAgents);
      else dirs.push(pluginAgents);
      for (const d of dirs) {
        agentText = readSmall(path.join(d, `${name}.md`));
        if (agentText != null) break;
      }
    }
    const settings = [
      json(path.join(root, '.claude', 'settings.local.json')),
      json(path.join(root, '.claude', 'settings.json')),
      json(path.join(userDir, 'settings.json')),
    ];
    return rowSettings({ agentText, hookEffort, env, settings, observedTtl });
  } catch {
    return {}; // error-ignored: the row is written without the fields rather than not at all
  }
}

module.exports = {
  PRICES,
  PRICE_TABLE,
  CACHE_WRITE_FACTOR,
  DEFAULT_MODEL,
  SYNTHETIC_MODEL,
  IDLE_GAP_MIN,
  TZ,
  priceFor,
  setPriceOverrides,
  costUsd,
  costByKind,
  costOf,
  costAssumed,
  apiErrorKind,
  emptyTokens,
  addUsage,
  entriesFor,
  trackFromText,
  analyzeTranscript,
  transcriptDigest,
  isNotification,
  PULSE_PROMPT,
  PULSE_OK,
  emptySessionUsage,
  sessionUsageStep,
  sessionUsageFields,
  dayFor,
  readRows,
  usageEvents,
  dailyUsage,
  summarizeCost,
  deduplicateDone,
  taskIdFor,
  roundOf,
  BUILD_AGENT_TYPES,
  isBuildAgent,
  firstReviewStart,
  diffLinesFromShortstat,
  rowSettings,
  runSettingsFor,
};
