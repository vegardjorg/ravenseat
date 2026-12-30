// =============================================================
// clients/acp/events.js: reads what an agent says over the Agent Client Protocol (ACP v1) for the two runners
// (lib/clientRunner.js, lib/reviewerStart.js). Made for every ACP agent; an adapter uses readEvent as its own.
//
// ./transport.js holds the connection. It gives one small event per step and the agent's own updates, and keeps the final
// text with collect(). What an agent sends can be anything, so the log gets kinds and numbers only, never text or a title.
// Protocol: https://agentclientprotocol.com/protocol/v1/ (read 2026-12-30). No I/O here. Tested in
// lib/__tests__/acpTransport.test.ts.
// =============================================================
'use strict';

/** The tool kinds that change files. A shell command (`execute`) is not one: a reviewer needs git diff. */
const EDITS = new Set(['edit', 'delete', 'move']);

/** The most text that is kept of one answer; a real report is a small part of it. */
const MAX_TEXT = 4 * 1024 * 1024;

const word = (v) => String(v ?? 'unknown').slice(0, 40);

/** Does the content of a tool call show a change to a file? */
const showsDiff = (content) => [content].flat().some((c) => c?.type === 'diff');

/**
 * What must be remembered of one session: the kind of each tool call, and the text. The final text is what the agent said
 * after its last tool call, or the last text before it when it said nothing more. Thoughts are never in it.
 */
function collect() {
  const kinds = new Map();
  let now = '';
  let last = '';
  let message = null;
  return {
    /** Notes a tool call or an update of one. A call that was once said to change files, or showed a diff, stays one that does. */
    tool(u) {
      const isNew = !kinds.has(u.toolCallId);
      const kind = showsDiff(u.content) && !EDITS.has(u.kind) ? 'edit' : u.kind;
      if (isNew || (typeof kind === 'string' && !EDITS.has(kinds.get(u.toolCallId)))) kinds.set(u.toolCallId, kind ?? null);
      return isNew;
    },
    kindOf: (id) => kinds.get(id) ?? null,
    /** A new tool call ends the text before it. An update of a known one does not: it can come late, after the answer began. */
    toolStarted() {
      if (now.trim()) last = now;
      now = '';
    },
    say(u) {
      if (u.content?.type !== 'text' || typeof u.content.text !== 'string') return;
      // Two messages have no line break between them in the stream, and a RESULT line must begin a line.
      if (now && u.messageId != null && message != null && u.messageId !== message) now += '\n\n';
      message = u.messageId ?? message;
      if (now.length < MAX_TEXT) now += u.content.text;
    },
    text: () => (now.trim() ? now : last),
  };
}

/** The model or the effort an agent says it uses: the current value of that option, or null. */
function valueIn(options, what, id = null) {
  const o = optionOf(options, what, id);
  return typeof o?.currentValue === 'string' && o.currentValue ? o.currentValue : null;
}

const NAMES = Object.freeze({
  model: { category: 'model', ids: ['model'] },
  effort: { category: 'thought_level', ids: ['effort', 'reasoning_effort', 'thought_level'] },
});

/**
 * The session's option for the model or the effort: the one with the id the adapter names, else by category, else by its
 * usual id, since the category is only a hint and can be missing.
 */
function optionOf(options, what, id = null) {
  const list = (Array.isArray(options) ? options : []).filter((o) => o && typeof o.id === 'string');
  if (id) return list.find((o) => o.id === id) ?? null;
  const { category, ids } = NAMES[what];
  return list.find((o) => o.category === category) ?? list.find((o) => ids.includes(o.id)) ?? null;
}

/** The cost in dollars, or null: not reported, or in another unit (credits, another currency). */
function costOf(cost) {
  return cost?.currency === 'USD' && Number.isFinite(cost.amount) && cost.amount >= 0 ? cost.amount : null;
}

/** `inUse`: what ./transport.js says of the options, since only it knows the ids the adapter names and what was in use before. */
function readUpdate(u, inUse) {
  const log = { kind: word(u?.sessionUpdate) };
  switch (u?.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk':
      return { log, work: true };
    case 'tool_call':
    case 'tool_call_update':
      return { log: { ...log, ...(typeof u.kind === 'string' ? { item: word(u.kind) } : {}) }, work: true };
    case 'usage_update': {
      // How full the context is, not what was used up: v1 has no token counts, so `usage` stays unknown.
      const count = (v) => (Number.isFinite(v) ? v : null);
      return { log: { ...log, used: count(u.used), size: count(u.size) }, cost: costOf(u.cost) };
    }
    case 'config_option_update':
      return { log, ...inUse };
    default:
      return { log };
  }
}

/**
 * One event of ./transport.js as the runners read it (the header of lib/clientRunner.js). Only a turn that ended by itself
 * (end_turn) and has a text is a success. An adapter can put a better `failure` in place of this one by the words in `error`.
 * @param {object} raw
 */
function readEvent(raw) {
  switch (raw?.type) {
    case 'session':
      return { log: { kind: 'session' }, session: raw.sessionId, ...raw.inUse };
    case 'config':
      return { log: { kind: 'config' }, ...raw.inUse };
    case 'prompt':
      return { log: { kind: 'prompt' }, prompted: true };
    case 'permission':
      return { log: { kind: 'permission' }, permission: raw.answer };
    case 'update':
      return readUpdate(raw.update, raw.inUse);
    case 'end': {
      const ended = raw.stopReason === 'end_turn';
      const success = ended && Boolean(raw.text?.trim());
      const failure = success ? null : ended ? 'no-final-message' : raw.failure ?? null;
      return {
        log: { kind: 'end', stop: raw.stopReason ? word(raw.stopReason) : null, skipped: raw.skipped ?? 0, ...(failure ? { failure } : {}) },
        finished: true,
        success,
        text: raw.text ?? null,
        failure,
        ...(raw.error ? { error: raw.error } : {}),
      };
    }
    default:
      return { log: { kind: word(raw?.type) } };
  }
}

module.exports = { EDITS, showsDiff, collect, optionOf, valueIn, readEvent };
