// =============================================================
// clients/codex/events.js: reads the `codex exec --json` event stream of one attempt (CX-INT-1, from
// plans/codex-adapter-prototype/events.js, read line by line). Build plan B4 and B7.
//
// initial(attemptId), then reduce(state, parse(line)) per JSONL line, then finish(state, { exitCode, signal }) with the
// real process outcome. Done needs BOTH a turn.completed event and exit code 0; a finished turn is a delivery to check,
// never a verified task or leave to merge. After a terminal state a late event throws instead of reopening the attempt;
// the one exception is a turn.failed right after an `error` (CX-INT-1b, review L4), which keeps the state failed.
// Missing token use stays null (not measured); cached input is a part of input, never added on top. Unknown event
// types are counted, not dropped silently. A line over 1 MiB or bad JSON throws.
//
// Only the exec JSONL stream: the app-server stream and the private rollout files need other readers.
// CXW-2 (build plan A3): checked against one real read-only turn of codex-cli 0.179.0 (19 Dec 2026), recorded in
// tests/fixtures/clients/codex/exec-json-0.179.0-ok.jsonl. The event names and the fields read here match; the real stream adds item.id,
// item.phase, usage.cache_write_input_tokens and usage.reasoning_output_tokens, which this reader ignores. Warnings and
// log lines go to stderr, not into the stream. The adapter today (./index.js) prints a command without --json.
//
// Pure, no I/O. Called by ./index.js readOutput and lib/trackActivity.js launchedRows. Tested in
// lib/__tests__/clientCodexEvents.test.ts and, on the recorded stream, lib/__tests__/clientCodexExecFixture.test.ts.
// HN-8: agentRow(state, o) is the time log row of a launched run (thread id as agent_id, client codex). HN-8b:
// launchedRows builds it, cli/tracks.mjs appends it, and finished(state) says when the done row is due. A second real
// read-only turn (codex-cli 0.179.0, 22 Dec 2026) gave thread_id again. Tested in lib/__tests__/goneClient.test.ts.
// =============================================================
'use strict';

const MAX_LINE_BYTES = 1024 * 1024;
const TERMINAL = new Set(['completed', 'failed', 'interrupted']);

/** One JSONL line as an event object. */
function parse(line) {
  if (typeof line !== 'string' || Buffer.byteLength(line) > MAX_LINE_BYTES)
    throw new Error('Invalid or oversized event line');
  const raw = JSON.parse(line);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.type !== 'string')
    throw new Error('Invalid Codex exec event');
  return raw;
}

/** The token counts of turn.completed, or null when the event has none. */
function usage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const count = (key) => Number.isSafeInteger(raw[key]) && raw[key] >= 0;
  if (!count('input_tokens') || !count('output_tokens')) throw new Error('Invalid token usage');
  // CX-SEC-1 (audit 12.12): a turn without cached input may leave cached_input_tokens out; that is not measured (null),
  // not a broken event. A value that is there must still be a count within the input.
  if (raw.cached_input_tokens == null) return { input: raw.input_tokens, output: raw.output_tokens, cached: null };
  if (!count('cached_input_tokens')) throw new Error('Invalid token usage');
  if (raw.cached_input_tokens > raw.input_tokens) throw new Error('Cached input exceeds total input');
  return { input: raw.input_tokens, output: raw.output_tokens, cached: raw.cached_input_tokens };
}

/** The state before the first event. */
function initial(attemptId) {
  if (typeof attemptId !== 'string' || !attemptId.trim()) throw new Error('An attempt id is required');
  return {
    attemptId,
    session: null,
    state: 'pending',
    message: null,
    usage: null,
    error: null,
    failedBy: null,
    unknownEvents: 0,
  };
}

/** The next state. Once terminal, a late event cannot reopen an attempt. */
function reduce(state, event) {
  // CX-INT-1b (review L4): Codex can report a failure as an `error` event and then end the turn with turn.failed. That
  // one turn.failed closes the failure the error opened (the first message is kept); anything else still throws.
  if (state.state === 'failed' && state.failedBy === 'error' && event.type === 'turn.failed')
    return { ...state, failedBy: 'turn.failed' };
  // CX-SEC-1 (audit 12.12): Codex can send several `error` events in a row (a reconnect reports each try). A further
  // error keeps the failed state and its first message; it does not crash the reader.
  if (state.state === 'failed' && state.failedBy === 'error' && event.type === 'error') return state;
  if (TERMINAL.has(state.state)) throw new Error('Event received after terminal state');
  switch (event.type) {
    case 'thread.started': {
      if (state.session || typeof event.thread_id !== 'string' || !event.thread_id)
        throw new Error('Invalid or repeated thread start');
      return { ...state, session: event.thread_id };
    }
    case 'turn.started':
      if (!state.session || state.state !== 'pending') throw new Error('Unexpected turn start');
      return { ...state, state: 'running' };
    case 'item.started':
    case 'item.updated':
    case 'item.completed':
      if (state.state !== 'running') throw new Error('Item outside a running turn');
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
        if (typeof event.item.text !== 'string') throw new Error('Invalid agent message');
        return { ...state, message: event.item.text };
      }
      return state;
    case 'turn.completed':
      if (state.state !== 'running') throw new Error('Completion outside a running turn');
      return { ...state, state: 'completed', usage: usage(event.usage) };
    case 'turn.failed':
    case 'error':
      return {
        ...state,
        state: 'failed',
        failedBy: event.type,
        error: event.error?.message ?? event.message ?? 'Codex reported an error',
      };
    default:
      return { ...state, unknownEvents: state.unknownEvents + 1 };
  }
}

/** The final state with the process outcome: a signal is interrupted, a nonzero exit or no turn.completed is failed. */
function finish(state, { exitCode, signal = null }) {
  if (signal) return { ...state, state: 'interrupted', error: `Process interrupted (${signal})` };
  if (exitCode !== 0) return { ...state, state: 'failed', error: state.error ?? `Process exited with ${exitCode}` };
  if (state.state !== 'completed')
    return { ...state, state: 'failed', error: state.error ?? 'Stream ended without turn.completed' };
  return state;
}

/**
 * HN-8: the time log row a Codex bridge writes for this run (lib/logic/attempt.js agentRow): `agent_id` is the thread id
 * from thread.started and `client` is codex, so the gone reader compares it only with Codex ids. Throws before the
 * thread started (no id yet). The thread id field (thread_id) is confirmed by the CXW-2 recording.
 * @param {{ session: string|null }} state
 * @param {{ event: 'start'|'done', time: string, wave?: string, track?: string|null, agentType?: string }} o
 */
function agentRow(state, { event, time, wave, track = null, agentType = 'track' }) {
  if (typeof state?.session !== 'string' || !state.session) throw new Error('No Codex thread id yet');
  return require('../../logic/attempt.js').agentRow({ client: 'codex', agentId: state.session, agentType, event, time, wave, track });
}

/** HN-8b: did the stream end its turn? A bare `error` is no end: Codex sends one per reconnect and may go on. */
const finished = (state) => state?.state === 'completed' || state?.failedBy === 'turn.failed';

module.exports = { MAX_LINE_BYTES, parse, usage, initial, reduce, finish, finished, agentRow };
