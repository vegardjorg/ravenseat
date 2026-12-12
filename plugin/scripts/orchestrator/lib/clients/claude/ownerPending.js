'use strict';
// =============================================================
// ownerPending.js: is there a message from the owner that the main session has not answered yet? (OWNER-FIRST, owner
// 11.12: "spørsmål mellom oppgaver fanges"; the queue ran on for 20 min while the owner's questions waited.)
//
// Reads the tail of the session transcript (JSON lines) and compares two times:
//   - the newest owner message: a `user` entry or a mid-turn `queued_command` attachment whose origin.kind is "human",
//     or a queued prompt still waiting (a `queue-operation` enqueue with no dequeue/remove after it);
//   - the newest assistant text (an assistant entry with a non-empty text block), which is what the owner reads.
// Owner message newer than the last assistant text, or a queued prompt still waiting: pending. The hook
// (hook-owner-first.mjs) then denies the next queue step until the session has written to the owner.
// Pure: no file access; the hook passes the text.
// =============================================================

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => (c && c.type === 'text' ? c.text || '' : c && c.type === 'image' ? '[image]' : ''))
    .join(' ');
}

// A queued message older than this, never taken (a restart or a compact can drop the dequeue), no longer holds steps.
// U3 (audit 12.12 P0-2.4): was 60 min. A real queued message comes in as soon as the turn ends, and the deny itself
// says to end the turn, so 10 min is long enough; a lost dequeue no longer locks the queue commands for an hour. A
// message that has come in (a queued_command attachment or a new owner turn) also takes the queued entries before it.
const QUEUED_MAX_MS = 10 * 60 * 1000;

function ownerPending(jsonlText, { now = Date.now() } = {}) {
  let lastOwner = null; // { at, text }
  let lastAnswerAt = '';
  const queued = [];
  // V1 (P1-2): the entries a dequeue took that no queued_command attachment has matched yet. The attachment of a
  // dequeued message takes its own entry here, so it never takes the next message still waiting in `queued`.
  const taken = [];
  for (const line of String(jsonlText || '').split('\n')) {
    if (!line || line[0] !== '{') continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // the first line of a tail read is usually cut
    }
    const at = e.timestamp || '';
    if (e.type === 'queue-operation') {
      if (e.operation === 'enqueue') queued.push({ at, text: typeof e.content === 'string' ? e.content : '[message]' });
      else if (e.operation === 'dequeue') {
        const q = queued.shift();
        if (q) taken.push(q);
      } else if (e.operation === 'remove') queued.shift();
      continue;
    }
    if (e.isSidechain) continue;
    if (e.type === 'user' && e.origin && e.origin.kind === 'human' && !e.isCompactSummary) {
      lastOwner = { at, text: textOf(e.message && e.message.content) };
      // A new owner turn has taken everything queued before it.
      while (queued.length && !(Date.parse(queued[0].at) > Date.parse(at))) queued.shift();
      taken.length = 0;
    } else if (
      e.type === 'attachment' &&
      e.attachment &&
      e.attachment.type === 'queued_command' &&
      ((e.attachment.origin && e.attachment.origin.kind === 'human') || e.attachment.humanTurn === true)
    ) {
      lastOwner = { at: e.attachment.timestamp || at, text: textOf(e.attachment.prompt) };
      // A message that came in mid-turn was taken from the input queue: drop the oldest queued entry at or before it
      // (its dequeue may be lost; self-heal instead of holding steps until the cap). V1 (P1-2): only when no dequeue took
      // it already: a dequeued entry with the same text, else the oldest dequeued one, is this message's.
      const ti = taken.findIndex((q) => q.text === lastOwner.text);
      if (ti >= 0) taken.splice(ti, 1);
      else if (taken.length) taken.shift();
      else {
        const qi = queued.findIndex((q) => q.text === lastOwner.text);
        const inAt = Date.parse(at || lastOwner.at);
        const firstAt = queued.length ? Date.parse(queued[0].at) : NaN;
        if (qi >= 0) queued.splice(qi, 1);
        else if (Number.isFinite(inAt) && Number.isFinite(firstAt) && firstAt <= inAt) queued.shift();
      }
    } else if (e.type === 'assistant' && e.message && Array.isArray(e.message.content)) {
      if (e.message.content.some((c) => c && c.type === 'text' && String(c.text || '').trim())) lastAnswerAt = at;
    }
  }
  // A time that does not parse never holds steps (NaN compared with anything is false, which kept such an entry forever).
  const live = queued.filter((q) => {
    const t = Date.parse(q.at);
    return Number.isFinite(t) && now - t <= QUEUED_MAX_MS;
  });
  if (live.length) return { pending: true, waiting: true, at: live[0].at, text: live.map((q) => q.text).join(' / ') };
  const ownerMs = lastOwner ? Date.parse(lastOwner.at) : NaN;
  const answerMs = lastAnswerAt ? Date.parse(lastAnswerAt) : -Infinity;
  if (lastOwner && Number.isFinite(ownerMs) && ownerMs > answerMs) return { pending: true, waiting: false, at: lastOwner.at, text: lastOwner.text };
  return { pending: false };
}

// The queue steps the guard holds back: they start or move work, so they wait until the owner has been answered.
// Reads (show, info, pulse, changelog), owner records (resolve, undo) and gates are not steps.
// ravenseat.mjs: the vendored install (`node scripts/orchestrator/ravenseat.mjs fill`).
const STEP = /\b(?:ravenseat(?:\.mjs)?|queue\.mjs)["']?\s+(fill|start|merge|receive|resume|approve|triage|batch\s+pack|wait)\b/;
function isQueueStep(command) {
  const m = STEP.exec(String(command || ''));
  return m ? m[1].replace(/\s+/g, ' ') : null;
}

// An Agent call that starts queue work: a track, a reviewer or triage (plugin-scoped or bare).
function isQueueAgent(subagentType) {
  return /^(?:ravenseat:)?(?:track(?:-d)?|reviewer(?:-[a-z]+)?|triage)$/.test(String(subagentType || ''));
}

function denyReason(p, step) {
  const quote = String(p.text || '').replace(/\s+/g, ' ').slice(0, 300);
  return (
    `OWNER FIRST: ${p.waiting ? 'a queued message (from the owner or a scheduled prompt) is waiting to be read' : 'the owner wrote at ' + p.at + ' and has no answer yet'}` +
    ` ("${quote}"). ${step} waits: ${p.waiting ? 'end this turn so the message comes in, then answer it' : 'answer the owner in plain text first'}.` +
    ' A queue the owner stopped stays stopped until they say otherwise.'
  );
}

/**
 * OWNER-ACK (owner 11.12): a message from the owner that has come in (not one still waiting in the input queue) gets
 * a visible receipt before any other tool call: one line of text that says it was received and what happens with it.
 * Owner: "Now I send in questions and there is no confirmation that you have seen them."
 *
 * ACK-HOOK-3 (owner 12.12: every receipt seen twice): Claude Code writes the text of the current assistant message to
 * the transcript only after PreToolUse (FR-86; the 12.12 transcript had 30+ denies whose message held a receipt line
 * stamped after the owner's message, so the line was not in the file when the hook read it). The hook therefore cannot
 * tell "receipt, then tool call" from "tool call alone", and denies the first call for a message once either way. The
 * reason says so: a receipt already written in this message counts, so the call is repeated without writing it again.
 */
function ackReason(p, tool) {
  const quote = String(p.text || '').replace(/\s+/g, ' ').slice(0, 300);
  return (
    `OWNER ACK: the owner wrote at ${p.at} ("${quote}") and the transcript shows no receipt yet. If this message already` +
    ` has a line to the owner before ${tool || 'this tool call'}, it counts (the hook cannot see text from the current` +
    ' message): do NOT write it again, just repeat the call. Otherwise write one line to the owner first: that the message' +
    ' is received and what you do with it now (answer, or when). This reminder comes once per owner message.'
  );
}

module.exports = { ownerPending, isQueueStep, isQueueAgent, denyReason, ackReason };
