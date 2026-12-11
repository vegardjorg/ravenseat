// =============================================================
// clientCodexEvents.test.ts: the `codex exec --json` event reader (CX-INT-1, lib/clients/codex/events.js). Ported from
// plans/codex-adapter-prototype/test/connection.test.cjs (the events parts).
//
// Locks: (1) done needs both turn.completed and exit code 0, a signal is interrupted; (2) a late event after a terminal
// state throws; (3) missing token use stays null and cached input is a part of input; (4) unknown event types are
// counted; (5) bad JSON and an oversized line throw. Pure and offline.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const events = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/events.js');

type State = { state: string; usage: unknown; message: string | null; unknownEvents: number; session: string | null };

const feed = (list: object[]): State =>
  list.reduce((s: State, e) => events.reduce(s, events.parse(JSON.stringify(e))), events.initial('a1'));

const run = [
  { type: 'thread.started', thread_id: 'thread-1' },
  { type: 'turn.started' },
  { type: 'item.completed', item: { type: 'agent_message', text: 'RESULT status=PARTIAL' } },
  { type: 'turn.completed' },
];

describe('the Codex exec event reader', () => {
  it('needs both the terminal event and a successful process', () => {
    const state = feed(run);
    expect(state.session).toBe('thread-1');
    expect(state.message).toBe('RESULT status=PARTIAL');
    expect(state.usage).toBeNull();
    expect(events.finish(state, { exitCode: 0 }).state).toBe('completed');
    expect(events.finish(state, { exitCode: 1 }).state).toBe('failed');
    expect(events.finish(state, { exitCode: 0, signal: 'SIGTERM' }).state).toBe('interrupted');
    expect(events.finish(events.initial('a1'), { exitCode: 0 }).state).toBe('failed');
  });

  it('refuses a late event after a terminal state, and events out of order', () => {
    const state = feed(run);
    expect(() => events.reduce(state, { type: 'turn.started' })).toThrow(/terminal/);
    expect(() => feed([{ type: 'turn.started' }])).toThrow(/turn start/);
    expect(() => feed([{ type: 'thread.started', thread_id: 't' }, { type: 'item.started' }])).toThrow(/running/);
    expect(() =>
      feed([
        { type: 'thread.started', thread_id: 't' },
        { type: 'thread.started', thread_id: 't2' },
      ]),
    ).toThrow(/repeated/);
    const failed = feed([{ type: 'thread.started', thread_id: 't' }, { type: 'error', message: 'boom' }]);
    expect(failed.state).toBe('failed');
    expect(() => events.reduce(failed, { type: 'turn.completed' })).toThrow(/terminal/);
  });

  it('counts unknown event types instead of dropping them', () => {
    const state = feed([{ type: 'thread.started', thread_id: 't' }, { type: 'something.new' }]);
    expect(state.unknownEvents).toBe(1);
  });

  it('validates token counts without turning cached input into extra input', () => {
    expect(events.usage({ input_tokens: 10, output_tokens: 2, cached_input_tokens: 7 })).toEqual({
      input: 10,
      output: 2,
      cached: 7,
    });
    expect(() => events.usage({ input_tokens: 1, output_tokens: 0, cached_input_tokens: 2 })).toThrow(/Cached/);
    expect(() => events.usage({ input_tokens: -1, output_tokens: 0, cached_input_tokens: 0 })).toThrow(/Invalid/);
    expect(events.usage(undefined)).toBeNull();
  });

  it('refuses bad JSON, a non-event and an oversized line', () => {
    expect(() => events.parse('{')).toThrow(/JSON/);
    expect(() => events.parse('[]')).toThrow(/Invalid Codex exec event/);
    expect(() => events.parse(`{"type":"x","pad":"${'a'.repeat(events.MAX_LINE_BYTES)}"}`)).toThrow(/oversized/);
    expect(() => events.initial('')).toThrow(/attempt id/);
  });
});
