// =============================================================
// clientCodexExecFixture.test.ts: the event reader (lib/clients/codex/events.js) on a real `codex exec --json` stream
// (CXW-2, build plan A3). The fixture is stdout of one read-only turn with codex-cli 0.179.0 (19.12.2026), thread id
// replaced by a placeholder; stderr (warnings, MCP log lines) is not part of the stream.
//
// Locks: (1) every fixture line parses and the reader ends completed with the thread id, the final message and the
// token counts; (2) every recorded event type is a known one (unknownEvents counts event types, not fields; the extra
// fields item.id, item.phase, cache_write_input_tokens and reasoning_output_tokens pass only because the full read
// does not throw); (3) usage.cached_input_tokens and the agent message read as absent (null) when the stream leaves them
// out (the whole usage object: clientCodexEvents.test.ts); (4) the required fields throw when missing: thread_id,
// item.text of an agent message, input_tokens. Pure and offline.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const events = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/events.js');

const FIXTURE = join(__dirname, '../../../fixtures/clients/codex/exec-json-0.179.0-ok.jsonl');
const lines = readFileSync(FIXTURE, 'utf8').split(/\r?\n/).filter((l) => l.trim());

type State = { state: string; usage: unknown; message: string | null; unknownEvents: number; session: string | null };

const feed = (list: string[]): State => list.reduce((s: State, l) => events.reduce(s, events.parse(l)), events.initial('a1'));

describe('the Codex exec event reader on a recorded 0.179.0 stream', () => {
  it('reads the recorded run to a completed attempt', () => {
    expect(lines.map((l) => JSON.parse(l).type)).toEqual(['thread.started', 'turn.started', 'item.completed', 'turn.completed']);
    const state = events.finish(feed(lines), { exitCode: 0 });
    expect(state.state).toBe('completed');
    expect(state.session).toBe('00000000-0000-7000-8000-000000000000');
    expect(state.message).toBe('ok');
    expect(state.usage).toEqual({ input: 12647, output: 5, cached: 9728 });
    expect(state.unknownEvents).toBe(0);
    // The recorded thread id reaches the time log row as the agent id.
    expect(events.agentRow(state, { event: 'done', time: '2026-12-19T10:00:00.000Z', track: 'A' })).toMatchObject({
      agent_id: '00000000-0000-7000-8000-000000000000',
      client: 'codex',
    });
  });

  it('reads fields the reader uses as absent when the stream leaves them out', () => {
    const noCache = lines.map((l) => {
      const e = JSON.parse(l);
      if (e.type === 'turn.completed') delete e.usage.cached_input_tokens;
      return JSON.stringify(e);
    });
    expect(feed(noCache).usage).toEqual({ input: 12647, output: 5, cached: null });
    const noMessage = lines.filter((l) => JSON.parse(l).type !== 'item.completed');
    expect(events.finish(feed(noMessage), { exitCode: 0 }).message).toBeNull();
  });

  it('throws when a required field is missing from a fixture line (thread_id, item.text, input_tokens)', () => {
    const without = (type: string, drop: (e: ReturnType<typeof JSON.parse>) => void) =>
      lines.map((l) => {
        const e = JSON.parse(l);
        if (e.type === type) drop(e);
        return JSON.stringify(e);
      });
    expect(() => feed(without('thread.started', (e) => delete e.thread_id))).toThrow(/thread start/);
    expect(() => feed(without('item.completed', (e) => delete e.item.text))).toThrow(/agent message/);
    expect(() => feed(without('turn.completed', (e) => delete e.usage.input_tokens))).toThrow(/token usage/);
  });
});
