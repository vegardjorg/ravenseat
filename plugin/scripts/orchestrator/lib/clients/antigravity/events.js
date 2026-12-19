// =============================================================
// clients/antigravity/events.js: a strict decoder and state reducer for `agy -p --output-format stream-json` (the
// headless CLI path, build plan B4).
//
// Why: in headless mode a tool that needs the user's approval can be "soft-denied" while agy still exits 0. So exit 0
// alone never means success here: finish() marks a run with a recorded soft-deny as `blocked`, and only a clean
// `result` event (one with an ok status: a result without a status fails) plus exit 0 reaches `completed`. A completed stream is a delivery, not a verified task: receive and the
// gates stay the check. The event shapes are from the prototype (2026-12-07) and still to be checked against a real
// agy run (open question A1).
//   parse(line)          one NDJSON line, capped at 1 MiB, as an object with a string `type`
//   initial(attemptId)   the state for one attempt
//   reduce(state, event) the next state; an event after a terminal state throws (a late event never reopens a run)
//   finish(state, exit)  the state reconciled with the process's exit code and signal
//   agentRow(state, o)   HN-8: the time log row a future bridge appends (conversationId as agent_id, client antigravity)
// Pure; it reads no stream and starts no process. Tested in lib/__tests__/antigravityAdapter.test.ts.
// =============================================================
'use strict';

const MAX_LINE_BYTES = 1024 * 1024;
const TERMINAL_STATES = new Set(['completed', 'blocked', 'failed', 'interrupted']);
const SOFT_DENY_RE = /\bsoft[-_\s]?den(?:y|ied)\b|requires?\s+(?:user\s+)?(?:approval|permission)|permission\s+denied/i;
/** The result statuses that count as a clean finish; any other status fails (an unknown word never completes). */
const OK_STATUSES = new Set(['ok', 'success', 'completed']);

const text = (v) => (typeof v === 'string' && v ? v : null);

function parse(line) {
  if (typeof line !== 'string' || Buffer.byteLength(line) > MAX_LINE_BYTES) {
    throw new Error('Invalid or oversized Antigravity stream-json line');
  }
  const raw = JSON.parse(line);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.type !== 'string') {
    throw new Error('Invalid Antigravity stream-json event');
  }
  return raw;
}

/** Token use in the queue's names; throws on a negative or non-integer count, or more cached than input. */
function parseUsage(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid usage object');
  const input = raw.input_tokens ?? raw.inputTokens ?? raw.promptTokenCount;
  const output = raw.output_tokens ?? raw.outputTokens ?? raw.candidatesTokenCount;
  const cached = raw.cached_input_tokens ?? raw.cachedInputTokens ?? raw.cachedContentTokenCount ?? 0;
  for (const [label, value] of Object.entries({ input, output, cached })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid token count for ${label}`);
  }
  if (cached > input) throw new Error('Cached input tokens exceed total input tokens');
  return { input, output, cached };
}

function detectSoftDeny(event) {
  if (event.soft_denied === true || event.softDenied === true || event.decision === 'soft_deny' || event.status === 'soft_denied') {
    return text(event.reason) ?? 'Tool soft-denied in headless mode';
  }
  const said = [event.warning, event.error, event.reason, event.step?.error, event.step?.status]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
  return said && SOFT_DENY_RE.test(said) ? said : null;
}

function initial(attemptId) {
  if (typeof attemptId !== 'string' || !attemptId.trim()) throw new Error('An attemptId is required');
  return {
    attemptId,
    session: null,
    cwd: null,
    permissionMode: null,
    state: 'pending',
    message: null,
    usage: null,
    softDenied: [],
    error: null,
    unknownEvents: 0,
  };
}

/** The next state for one event. Once terminal, a late event throws. */
function reduce(state, event) {
  if (TERMINAL_STATES.has(state.state)) throw new Error('Event received after terminal state');

  switch (event.type) {
    case 'init': {
      if (state.state !== 'pending') throw new Error('Repeated or out-of-order init event');
      const mode = event.permission_mode ?? event.permissionMode;
      return {
        ...state,
        session: text(event.conversation_id ?? event.conversationId ?? event.session_id) ?? state.session,
        cwd: text(event.cwd) ?? state.cwd,
        permissionMode: typeof mode === 'string' ? mode : state.permissionMode,
        state: 'running',
      };
    }

    case 'step_update': {
      if (state.state !== 'running') throw new Error('step_update outside a running session');
      const nextSession = text(event.conversation_id ?? event.conversationId);
      if (nextSession && state.session && nextSession !== state.session) throw new Error('Mismatched conversation_id inside stream');
      const denyNote = detectSoftDeny(event);
      return {
        ...state,
        session: state.session ?? nextSession,
        usage: event.usage !== undefined ? parseUsage(event.usage) : state.usage,
        message: typeof event.text === 'string' ? event.text : typeof event.message === 'string' ? event.message : state.message,
        softDenied: denyNote ? [...state.softDenied, denyNote] : state.softDenied,
      };
    }

    case 'result': {
      if (state.state !== 'running') throw new Error('result outside a running session');
      const usage = event.usage !== undefined ? parseUsage(event.usage) : state.usage;
      const denyNote = detectSoftDeny(event);
      const softDenied = denyNote ? [...state.softDenied, denyNote] : state.softDenied;
      // AG-INT-1b (review L4): a missing or empty status is no status, never a silent "ok".
      const status = typeof event.status === 'string' && event.status.trim() ? event.status.trim().toLowerCase() : null;
      const errMsg = text(event.error) ?? text(event.error?.message);
      const message = typeof event.result === 'string' ? event.result : typeof event.text === 'string' ? event.text : state.message;

      if (errMsg || ['error', 'failed', 'failure'].includes(status)) {
        return { ...state, state: 'failed', message, usage, softDenied, error: errMsg ?? `CLI result status: ${status}` };
      }
      if (softDenied.length > 0 || status === 'blocked' || status === 'soft_denied') {
        return { ...state, state: 'blocked', message, usage, softDenied, error: softDenied[0] ?? 'Headless run was soft-denied and needs approval' };
      }
      if (status === null) {
        return { ...state, state: 'failed', message, usage, softDenied, error: 'CLI result event without a status' };
      }
      if (!OK_STATUSES.has(status)) {
        return { ...state, state: 'failed', message, usage, softDenied, error: `Unknown CLI result status: ${status}` };
      }
      return { ...state, state: 'completed', message, usage, softDenied };
    }

    case 'error': {
      const msg = text(event.error) ?? text(event.error?.message) ?? text(event.message) ?? 'Antigravity CLI reported an error';
      return { ...state, state: 'failed', error: msg };
    }

    default:
      return { ...state, unknownEvents: state.unknownEvents + 1 };
  }
}

/** The state reconciled with the process's exit: a signal interrupts, a non-zero exit fails, a soft-deny blocks. */
function finish(state, { exitCode, signal = null }) {
  if (signal) return { ...state, state: 'interrupted', error: `Process interrupted (${signal})` };
  if (exitCode !== 0) return { ...state, state: 'failed', error: state.error ?? `Process exited with ${exitCode}` };
  if (state.softDenied.length > 0 || state.state === 'blocked') {
    return { ...state, state: 'blocked', error: state.error ?? `Headless run exited 0 after soft-deny: ${state.softDenied[0]}` };
  }
  if (state.state !== 'completed') {
    return { ...state, state: 'failed', error: state.error ?? 'Stream ended without a completed result event' };
  }
  return state;
}

/**
 * HN-8: the time log row an Antigravity bridge writes for this run (lib/logic/attempt.js agentRow): `agent_id` is the
 * conversationId from the init or step_update event and `client` is antigravity, so the gone reader compares it only with
 * Antigravity ids. Throws before the stream named a conversation. The field is the prototype's, still to be seen in a
 * real run (open question A1).
 * @param {{ session: string|null }} state
 * @param {{ event: 'start'|'done', time: string, wave?: string, track?: string|null, agentType?: string }} o
 */
function agentRow(state, { event, time, wave, track = null, agentType = 'track' }) {
  if (typeof state?.session !== 'string' || !state.session) throw new Error('No Antigravity conversationId yet');
  return require('../../logic/attempt.js').agentRow({ client: 'antigravity', agentId: state.session, agentType, event, time, wave, track });
}

module.exports = { parse, parseUsage, initial, reduce, finish, agentRow };
