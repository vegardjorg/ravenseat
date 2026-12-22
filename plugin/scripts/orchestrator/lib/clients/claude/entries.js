// =============================================================
// clients/claude/entries.js: one Claude Code transcript row (a JSONL line) as the event the core reads (roadmap 0w
// W2b1; the facts are transcript.entryTypes, transcript.usage, transcript.handback, transcript.compactBoundary and
// transcript.apiError in ./facts.js).
//
// entry(raw)  the event of a parsed row:
//   { kind, type, subtype, at, timestamp, model, usage, parts, tools, handback, compaction, apiError, hasMessage,
//     messageId, synthetic, thinking, text, meta, notification, version, cwd, raw }
//     kind        'assistant' | 'user' | 'system' for the row types the queue reads, 'unknown' for anything else (the
//                 2.1.317 request rows api-request, api-request-blob and api-request-shape, snapshots, a non-object
//                 line); type keeps the row's own type
//     at          Date.parse(timestamp), or null when that is not a number; timestamp is the value as written
//     model       message.model; usage = usage(message.usage)
//     parts       message.content in order, or null when it is not a list:
//                   { kind: 'text', text } | { kind: 'tool', id, name, input, handback } |
//                   { kind: 'result', id, isError, content } | { kind: 'other', type }
//                 a tool the queue does not know (a REPL call from Code Mode, say) is a plain 'tool' part
//     tools       the 'tool' parts; handback = the last SubagentHandback message in the row, or null
//     compaction  true for the compaction row (system, compact_boundary)
//     apiError    { kind: 'rate_limit'|'overloaded'|'other', form: 'entry'|'system', status, code } or null (below)
//   The fields the cost reading needs (lib/timeCost.js analyzeTranscript, 0w W2b2):
//     hasMessage  the row has a message (an API error in the system form has none)
//     messageId   message.id: the streamed lines of one model turn share it
//     synthetic   message.model is '<synthetic>' (an API error entry, never a model turn)
//     thinking    message.usage.output_tokens_details.thinking_tokens as written (undefined on older versions)
//     text        the message text: the content string, or the text of the blocks joined with a space ('' for none)
//     meta        isMeta is true (a system reminder, no real prompt)
//     sidechain   isSidechain is true (a subagent's row in the parent transcript)
//     compactSummary  isCompactSummary is true (the summary a compaction writes as a user row; U5 compactRestore)
//     notification  a background task notification (origin.kind, turnOrigin, or the text when they are missing)
//     version, cwd  the Claude Code version and the working directory, or null when not a non-empty string
//     toolsUsed   a result row's toolUseResult.toolsUsed (the tools a REPL call's code used, C3), or null (assumed field,
//                 see toolsUsedOf)
//     agentId     the row's agentId (a subagent transcript's rows carry it), or null (TOKEN-12 checks it)
// agentTypeOf(meta)  the bare agent type in a parsed agent-<id>.meta.json, or null (TOKEN-12)
// usage(raw)  { input, output, cacheRead, cacheWritten, cache5m, cache1h, raw }, or null for a falsy value
// resultText(content)  the text of a tool_result's content (a string, or text blocks; other blocks add nothing)
// parse(line) JSON.parse, or undefined for a line that is not JSON (a half line at the cut, a line being written)
// isSystemMessage(text)  the text is one Claude Code queues by itself (<task-notification>, <agent-message>,
//             <teammate-message>), never the owner's (TOKEN-1: the input queue's enqueue rows carry no origin field)
// scheduledPrompts(raw)  the prompt texts a parsed row shows are scheduled: a user row with turnOrigin "scheduled", or
//             the prompt of a CronCreate call; [] for anything else (a queued cron prompt has no marker of its own)
// isLoopPrompt(text)  the text is a Ravenseat loop prompt (it runs `pulse-check --until`): scheduled whatever the tail holds
// MARK        the strings a reader may look for in a line before it parses it (a cheap pre-check, never a decision)
//
// THE API ERROR, in both forms (F1):
//   entry   the form read until 2.1.317: an entry with isApiErrorMessage, or model '<synthetic>' with error; apiErrorStatus
//           is the HTTP status, error the short code, and the content text says "API Error: 529 Overloaded ...".
//   system  2.1.317+: { type: 'system', subtype: 'api_error', error, retryInMs, retryAttempt, maxRetries }. What error
//           holds is not confirmed (only the field names were seen): a string is taken as the code, an object gives
//           status (error.status), the code (error.error.type, error.type or error.code) and text (error.message,
//           error.error.message). W3 fixtures confirm it.
//   Kind: 429, rate limit or the usage limit code (usage_limit_reached) is rate_limit, 529 or overloaded is overloaded,
//   anything else other. The status, the code AND the text are matched, since a version may lack some of them. The
//   text is only matched, never kept. The usage limit code is a rate limit in both forms (W2b2): the entry form
//   carries the 429 with it, the system form may have only the code.
//
// The values are passed on as Claude Code wrote them (no number checks), so each reader adds them up exactly as it did
// before the move; a reader that needs a check makes it. entry() never throws, whatever the row.
//
// Pure, no requires: the hooks that read a transcript tail load it (with the registry) and nothing else.
// Used through the adapter (lib/clients/claude/index.js entries; the core asks clientFor().entries). Tested in
// lib/__tests__/claudeEntries.test.ts and, for the readers, transcriptReadersCompat.test.ts.
// =============================================================
'use strict';

/** The model Claude Code writes on an API error entry (no model turn). */
const SYNTHETIC_MODEL = '<synthetic>';
/** The tool a subagent delivers its report with (input.message is the report). */
const HANDBACK_TOOL = 'SubagentHandback';
/** The row types the queue reads; anything else is 'unknown'. */
const KNOWN = new Set(['assistant', 'user', 'system']);

/**
 * Strings to look for in a raw line before parsing it. A pre-check only: the parsed event decides.
 *   compaction  the compaction subtype; quoted ("compact_boundary") it only matches the field, not escaped text
 *   usage       the usage field name, quoted
 *   assistant   the assistant type, quoted
 *   toolUse     the tool call block type
 */
const MARK = Object.freeze({
  compaction: 'compact_boundary',
  compactionQuoted: '"compact_boundary"',
  usage: '"usage"',
  assistant: '"assistant"',
  toolUse: 'tool_use',
});

/** A parsed line, or undefined when the line is not JSON. */
function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return undefined; // a half line: the reader skips it
  }
}

/** The usage of one API call in the core's names, values as written; null for a falsy value. */
function usage(raw) {
  if (!raw) return null;
  return {
    input: raw.input_tokens,
    output: raw.output_tokens,
    cacheRead: raw.cache_read_input_tokens,
    cacheWritten: raw.cache_creation_input_tokens,
    cache5m: raw.cache_creation?.ephemeral_5m_input_tokens,
    cache1h: raw.cache_creation?.ephemeral_1h_input_tokens,
    raw,
  };
}

/** The text of a tool_result's content: a string, or the text blocks joined; images and other blocks add nothing. */
function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b === 'string' ? b : typeof b?.text === 'string' ? b.text : '')).join('');
}

/** The message text: the content string, or every block's text joined with a space (a block without text adds ''). */
function messageText(m) {
  if (typeof m?.content === 'string') return m.content;
  return Array.isArray(m?.content) ? m.content.map((c) => c?.text ?? '').join(' ') : '';
}

/**
 * Is this row a background task notification? Claude Code marks one with origin.kind "task-notification" or
 * turnOrigin "task_notification"; without those fields only the text tells: it starts with <task-notification>, or
 * reads "Background command ... completed" (or failed, killed).
 */
function isNotification(r, text) {
  if (r?.origin?.kind === 'task-notification' || r?.turnOrigin === 'task_notification') return true;
  return /^\s*<task-notification>/.test(text) || /^\s*Background command\b[^\n]*\b(?:completed|failed|killed)\b/i.test(text);
}

/**
 * TOKEN-1: a message Claude Code queues by itself, not the owner: a background task done (<task-notification>), a
 * subagent's hand-back (<agent-message ...>) or a teammate's message. The input queue's enqueue rows carry only the
 * text, so the leading tag is all that tells.
 */
const SYSTEM_MESSAGE = /^\s*<(?:task-notification|agent-message|teammate-message)\b/;
function isSystemMessage(text) {
  return typeof text === 'string' && SYSTEM_MESSAGE.test(text);
}

/**
 * H12: a scheduled loop prompt known by its text alone: Ravenseat's away loop and rescue pulse prompts run
 * `pulse-check --until` (lib/ownerWait.js isLoopPrompt, the same rule), so they are known even when the CronCreate row
 * or the scheduled turn has left the transcript tail. Any other prompt text stays unknown (the caller is cautious).
 */
function isLoopPrompt(text) {
  return typeof text === 'string' && /pulse-check\b[^\n]*--until\b/.test(text);
}

/**
 * The scheduled prompt texts a row shows: the text of a turnOrigin "scheduled" user row, or each CronCreate prompt.
 * HN-5: this is Claude Code's scheduled-turn rule (form C), the counterpart of ./index.js scheduleLines (/loop,
 * CronCreate). Another host says what its scheduled turn looks like in its own `entries`; Codex and Antigravity have none
 * yet, so a host-session reader (lib/hostSession.js hostPart('entries')) finds no scheduled turn there.
 */
function scheduledPrompts(r) {
  if (!r || typeof r !== 'object') return [];
  if (r.type === 'user' && r.turnOrigin === 'scheduled') {
    const text = messageText(r.message);
    return text ? [text] : [];
  }
  if (r.type === 'assistant' && Array.isArray(r.message?.content)) {
    return r.message.content
      .filter((c) => c?.type === 'tool_use' && c.name === 'CronCreate' && typeof c.input?.prompt === 'string' && c.input.prompt)
      .map((c) => c.input.prompt);
  }
  return [];
}

/** A non-empty string, or null. */
const nonEmpty = (x) => (typeof x === 'string' && x ? x : null);

/** One content block as a part. */
function part(c) {
  const type = c?.type;
  if (type === 'text') return { kind: 'text', text: c.text };
  if (type === 'tool_use') {
    const handback = c.name === HANDBACK_TOOL && c.input?.message ? c.input.message : null;
    return { kind: 'tool', id: c.id, name: c.name, input: c.input, handback };
  }
  if (type === 'tool_result') return { kind: 'result', id: c.tool_use_id, isError: c.is_error, content: c.content };
  return { kind: 'other', type };
}

/** The codes that mean a rate limit: the short code, and the usage limit (the system form may carry only that). */
const RATE_LIMIT_CODES = new Set(['rate_limit', 'usage_limit_reached']);

/** 429 / rate limit / usage limit, 529 / overloaded, anything else. */
function errorKind(status, code, text) {
  if (status === 429 || RATE_LIMIT_CODES.has(code) || /\b429\b|rate[ _-]?limit/i.test(text)) return 'rate_limit';
  if (status === 529 || code === 'overloaded' || /\b529\b|overloaded/i.test(text)) return 'overloaded';
  return 'other';
}

/** The API error a row reports in either form, or null. */
function apiErrorOf(r) {
  if (r?.type === 'system' && r.subtype === 'api_error') {
    const e = r.error;
    const obj = e && typeof e === 'object' ? e : null;
    const status = Number(obj?.status ?? r.status);
    const rawCode = typeof e === 'string' ? e : (obj?.error?.type ?? obj?.type ?? obj?.code);
    const code = typeof rawCode === 'string' ? rawCode : '';
    const text = [code, obj?.message, obj?.error?.message].filter((x) => typeof x === 'string').join(' ');
    return { kind: errorKind(status, code, text), form: 'system', status, code };
  }
  // The entry form, matched on any row as before the move (the callers only ask for assistant rows).
  const m = r?.message;
  if (!r?.isApiErrorMessage && !(m?.model === SYNTHETIC_MODEL && r?.error)) return null;
  const content = Array.isArray(m?.content) ? m.content : [];
  const text = [typeof m?.content === 'string' ? m.content : '', ...content.map((c) => c?.text ?? '')].join(' ');
  const status = Number(r.apiErrorStatus);
  const code = String(r.error ?? '');
  return { kind: errorKind(status, code, text), form: 'entry', status, code };
}

/** The event of a parsed transcript row (see the header). Never throws. */
function entry(raw) {
  const r = raw && typeof raw === 'object' ? raw : null;
  const type = r?.type;
  const m = r?.message;
  const content = m?.content;
  const parts = Array.isArray(content) ? content.map(part) : null;
  const tools = parts ? parts.filter((p) => p.kind === 'tool') : [];
  let handback = null;
  for (const t of tools) if (t.handback) handback = t.handback;
  const at = r ? Date.parse(r.timestamp) : NaN;
  const text = messageText(m);
  const thinking = m?.usage?.output_tokens_details?.thinking_tokens;
  return {
    kind: typeof type === 'string' && KNOWN.has(type) ? type : 'unknown',
    type: type ?? null,
    subtype: r?.subtype ?? null,
    at: Number.isFinite(at) ? at : null,
    timestamp: r?.timestamp,
    model: m?.model,
    usage: usage(m?.usage),
    parts,
    tools,
    handback,
    compaction: type === 'system' && r.subtype === 'compact_boundary',
    apiError: r ? apiErrorOf(r) : null,
    hasMessage: !!m,
    messageId: m?.id,
    synthetic: m?.model === SYNTHETIC_MODEL,
    thinking,
    text,
    meta: r?.isMeta === true,
    sidechain: r?.isSidechain === true,
    compactSummary: r?.isCompactSummary === true,
    notification: r ? isNotification(r, text) : false,
    version: nonEmpty(r?.version),
    cwd: nonEmpty(r?.cwd),
    toolsUsed: toolsUsedOf(r),
    agentId: nonEmpty(r?.agentId),
    raw,
  };
}

/**
 * TOKEN-12: the bare agent type in a subagent's meta file (agent-<id>.meta.json next to its transcript, as cli/cost.mjs
 * reads it): agentType without the Ravenseat plugin prefix ("ravenseat:triage" gives "triage"), lower case, or null when
 * the parsed meta has none. Another plugin's prefix stays ("otherplugin:triage" is not "triage"; review of TOKEN-12): an
 * agent of the same name from another plugin never passes the role check. The triage import fails closed on null.
 */
const OWN_PREFIX = 'ravenseat:';
function agentTypeOf(meta) {
  const t = meta && typeof meta === 'object' ? meta.agentType : null;
  const low = typeof t === 'string' ? t.trim().toLowerCase() : '';
  const bare = low.startsWith(OWN_PREFIX) ? low.slice(OWN_PREFIX.length).trim() : low;
  return bare || null;
}

/**
 * The tool names a REPL call's code used (C3, Code Mode): toolUseResult.toolsUsed on the result row, as strings, or
 * null when the row has none or it is not a list. The field is documented for the REPL tool_response a PostToolUse hook
 * gets (code.claude.com/docs/en/code-mode); that Claude Code writes the same object as the row's toolUseResult is
 * ASSUMED (the field holds a tool's structured result for other tools), so absence is the normal case.
 */
function toolsUsedOf(r) {
  const tu = r?.toolUseResult;
  if (!tu || typeof tu !== 'object' || !Array.isArray(tu.toolsUsed)) return null;
  return tu.toolsUsed.filter((x) => typeof x === 'string' && x);
}

module.exports = { SYNTHETIC_MODEL, HANDBACK_TOOL, MARK, parse, usage, resultText, entry, isSystemMessage, isLoopPrompt, scheduledPrompts, agentTypeOf };
