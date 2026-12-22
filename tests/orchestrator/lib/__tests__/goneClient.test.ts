// =============================================================
// goneClient.test.ts (HN-8): session and agent ids per client. Time log rows carry `client` (hook-time.mjs hookRow, the
// Codex and Antigravity event readers' agentRow, all through lib/logic/attempt.js agentRow; a row without one is the
// legacy client), and the gone reader (lib/logic/attempt.js goneAgent, lib/trackActivity.js goneReading) and
// deriveRunning compare ids within one client only. Pure unit tests: no process is started.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hookRow } from '../../../../plugin/scripts/orchestrator/hook-time.mjs';

type Row = Record<string, unknown>;
type Attempt = Row & { id: string; state: string; round: number };
type Gone = { agent: string | null; quietMs: number; sign: string } | null;
/* eslint-disable @typescript-eslint/no-require-imports */
const AT = require('../../../../plugin/scripts/orchestrator/lib/logic/attempt.js') as {
  goneAgent: (o: Row) => Gone;
  clientIdOf: (x: unknown) => string | null;
  reserve: (attempts: Attempt[] | undefined, o: Row) => { attempts: Attempt[] };
  deriveRunning: (attempts: Attempt[] | undefined, rows: Row[], o: { taskId: string }) => { attempts: Attempt[]; changed: boolean };
};
const TA = require('../../../../plugin/scripts/orchestrator/lib/trackActivity.js') as {
  goneReading: (x: Row) => { gone: (Row & { id: string; sign: string })[]; unknown: Row[] };
};
const CX = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/events.js') as {
  initial: (id: string) => Row;
  reduce: (s: Row, e: Row) => Row;
  agentRow: (s: Row, o: Row) => Row;
};
const AG = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/events.js') as {
  initial: (id: string) => Row;
  reduce: (s: Row, e: Row) => Row;
  agentRow: (s: Row, o: Row) => Row;
};
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const OLD = NOW - 60 * 60_000; // an hour quiet, over the 20 min SILENT clock
const OLD_ISO = new Date(OLD).toISOString();
const RECENT_ISO = new Date(NOW - 60_000).toISOString();
const quiet = { session: 'shared-id', mtimeMs: OLD };
const attempt = (client?: string): Attempt => ({ id: 'a1', state: 'running', round: 0, session_id: 'agent-1', ...(client ? { client } : {}) });
const gone = (o: Row) => AT.goneAgent({ transcript: quiet, lastRowMs: OLD, now: NOW, quietMin: 20, ...o });

const temporary: string[] = [];
afterAll(() => temporary.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
/** A transcript file whose mtime is an hour old (goneReading stats it). */
function staleFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn8-'));
  temporary.push(dir);
  const p = path.join(dir, 'agent-1.jsonl');
  fs.writeFileSync(p, '{}\n');
  fs.utimesSync(p, new Date(OLD), new Date(OLD));
  return p;
}

describe('goneAgent compares session ids within one client (HN-8)', () => {
  it('acceptance 1: goneAgent never compares a codex id with a claude id', () => {
    const codex = attempt('codex');
    // A claude session that ended (a legacy string, a row without client, a claude row) never ends a codex agent.
    expect(gone({ attempt: codex, ended: ['shared-id'] })).toBeNull();
    expect(gone({ attempt: codex, ended: [{ session_id: 'shared-id', client: null }] })).toBeNull();
    expect(gone({ attempt: codex, ended: [{ session_id: 'shared-id', client: 'claude' }] })).toBeNull();
    // A claude orchestrator session bound after the codex agent's last sign is no new session for it.
    expect(gone({ attempt: codex, cursor: { session_id: 'orch-2', session_id_time: NOW } })).toBeNull();
    expect(gone({ attempt: codex, cursor: { session_id: 'orch-2', session_id_time: NOW, host: 'claude' } })).toBeNull();
    // And the other way: a codex session never ends or replaces a claude agent.
    for (const claude of [attempt('claude'), attempt()]) {
      expect(gone({ attempt: claude, ended: [{ session_id: 'shared-id', client: 'codex' }] })).toBeNull();
      expect(gone({ attempt: claude, cursor: { session_id: 'orch-2', session_id_time: NOW, host: 'codex' } })).toBeNull();
    }
  });

  it('within one client the session signs still speak', () => {
    expect(gone({ attempt: attempt('codex'), ended: [{ session_id: 'shared-id', client: 'codex' }] })).toMatchObject({ sign: 'session-ended' });
    expect(gone({ attempt: attempt('codex'), cursor: { session_id: 'orch-2', session_id_time: NOW, host: 'codex' } })).toMatchObject({
      sign: 'new-session',
    });
    // An attempt and a row without a client are both the legacy client, as before.
    expect(gone({ attempt: attempt(), ended: ['shared-id'] })).toMatchObject({ sign: 'session-ended', agent: 'agent-1' });
    expect(gone({ attempt: attempt('claude'), ended: [{ session_id: 'shared-id' }] })).toMatchObject({ sign: 'session-ended' });
    expect(gone({ attempt: attempt(), cursor: { session_id: 'orch-2', session_id_time: NOW } })).toMatchObject({ sign: 'new-session' });
  });

  it('an attempt of a client no adapter has compares no session at all', () => {
    expect(AT.clientIdOf({ client: 'nope' })).toBeNull();
    expect(gone({ attempt: attempt('nope'), ended: ['shared-id', { session_id: 'shared-id', client: 'nope' }] })).toBeNull();
    expect(gone({ attempt: attempt('nope'), cursor: { session_id: 'orch-2', session_id_time: NOW, host: 'nope' } })).toBeNull();
  });
});

describe('goneReading reads rows per client (HN-8)', () => {
  const codexTask = {
    id: 'T',
    status: 'running',
    attempts: [
      { id: 'a1', client: 'codex', state: 'running', round: 0, reserved: OLD_ISO, started: OLD_ISO, session_id: 'thr-1', launched: { at: OLD_ISO, pid: 4242, mode: 'local' } },
    ],
  };
  const base = { now: NOW, quietMin: 20, find: () => null, readBeat: () => null, alive: () => false };
  const startRow = (over: Row) => ({ time: RECENT_ISO, wave: 'w', track: 'T', event: 'start', agent_id: 'thr-1', agent_type: 'track', ...over });
  const goneOf = (rows: Row[]) => TA.goneReading({ ...base, tasks: [codexTask], rows });

  it("a claude row with the codex agent's id is no sign of life for it; a codex row is", () => {
    const claudeRow = goneOf([startRow({ client: 'claude' })]);
    expect(claudeRow.gone).toHaveLength(1);
    expect(claudeRow.gone[0]).toMatchObject({ id: 'T', attempt: 'a1', sign: 'launched-dead', by: 'pid' });
    const codexRow = goneOf([startRow({ client: 'codex' })]);
    expect(codexRow.gone).toEqual([]);
  });

  it('an attempt of a client no adapter has takes every row as a sign of life: it only ever holds a GONE back', () => {
    const task = { ...codexTask, attempts: [{ ...codexTask.attempts[0], client: 'nope' }] };
    const read = (rows: Row[]) => TA.goneReading({ ...base, tasks: [task], rows });
    expect(read([]).gone).toHaveLength(1);
    expect(read([startRow({ client: 'claude' })]).gone).toEqual([]);
  });

  it("a codex session's end row never ends a claude attempt whose transcript has the same session id", () => {
    const claudeTr = {
      transcriptsDir: () => 'dir',
      findAgentTranscript: () => null,
      sessionOfTranscript: () => 'shared-id',
    };
    const stale = staleFile();
    const tasks = [{ id: 'T', status: 'running', attempts: [{ id: 'a1', client: 'claude', state: 'running', round: 0, reserved: OLD_ISO, started: OLD_ISO, session_id: 'agent-1' }] }];
    const read = (client: string | null) =>
      TA.goneReading({
        ...base,
        tasks,
        find: () => stale,
        transcriptsOf: () => claudeTr,
        rows: [{ event: 'session', trigger: 'end', session_id: 'shared-id', time: OLD_ISO, client }],
      });
    expect(read('codex').gone).toEqual([]);
    expect(read(null).gone[0]).toMatchObject({ id: 'T', sign: 'session-ended', agent: 'agent-1' });
  });
});

describe("deriveRunning takes the worker's own id (HN-8)", () => {
  const T0 = '2026-12-19T10:00:00.000Z';
  const CAPS = { sandbox: false, hooks: false };
  const reserved = () => AT.reserve([], { client: 'codex', role: 'track', round: 0, baseSha: 'abc', now: T0, capabilities: CAPS, scratch: '/s', taskId: 'T' }).attempts;
  const thread = CX.reduce(CX.initial('a1'), { type: 'thread.started', thread_id: 'thr-9' });

  it("a claude agent's row with the codex task's label does not run the codex attempt; the codex thread's row does", () => {
    const claude = { time: '2026-12-19T10:01:00.000Z', track: 'T', event: 'start', agent_id: 'agent-x', agent_type: 'track', client: 'claude' };
    expect(AT.deriveRunning(reserved(), [claude], { taskId: 'T' }).attempts[0].state).toBe('reserved');
    const codex = CX.agentRow(thread, { event: 'start', time: '2026-12-19T10:01:00.000Z', wave: 'w', track: 'T' });
    expect(AT.deriveRunning(reserved(), [claude, codex], { taskId: 'T' }).attempts[0]).toMatchObject({ state: 'running', session_id: 'thr-9' });
  });

  it('a codex row does not run a claude attempt or one without a client; a row without a client runs both', () => {
    const row = { time: '2026-12-19T10:01:00.000Z', track: 'T', event: 'start', agent_id: 'agent-x', agent_type: 'track' };
    for (const client of ['claude', undefined]) {
      const own = reserved().map((x: Row) => ({ ...x, client }));
      expect(AT.deriveRunning(own, [{ ...row, client: 'codex' }], { taskId: 'T' }).attempts[0].state, String(client)).toBe('reserved');
      expect(AT.deriveRunning(own, [row], { taskId: 'T' }).attempts[0].state, String(client)).toBe('running');
    }
  });
});

describe('the rows carry client (HN-8)', () => {
  it('hook-time keeps the old columns first and adds client', () => {
    const row = hookRow({ client: 'claude', input: { agent: { id: 'agent-123456789abc', type: 'ravenseat:track' } }, event: 'start', wave: 'w', time: RECENT_ISO });
    expect(Object.keys(row)).toEqual(['schema_v', 'time', 'wave', 'track', 'event', 'agent_id', 'agent_type', 'client']);
    expect(row).toMatchObject({ track: 'agent-123456', agent_id: 'agent-123456789abc', agent_type: 'track', client: 'claude' });
    expect(AT.clientIdOf(row)).toBe('claude');
  });

  it('the codex row carries the thread id, the antigravity row the conversationId; neither before the id is known', () => {
    const o = { event: 'done', time: RECENT_ISO, wave: 'w', track: 'T' };
    const cx = CX.agentRow(CX.reduce(CX.initial('a1'), { type: 'thread.started', thread_id: 'thr-1' }), o);
    expect(cx).toMatchObject({ agent_id: 'thr-1', client: 'codex', event: 'done', track: 'T', agent_type: 'track' });
    const ag = AG.agentRow(AG.reduce(AG.initial('a1'), { type: 'init', conversation_id: 'conv-1' }), o);
    expect(ag).toMatchObject({ agent_id: 'conv-1', client: 'antigravity', event: 'done', track: 'T' });
    expect(() => CX.agentRow(CX.initial('a1'), o)).toThrow(/thread id/);
    expect(() => AG.agentRow(AG.initial('a1'), o)).toThrow(/conversationId/);
  });
});
