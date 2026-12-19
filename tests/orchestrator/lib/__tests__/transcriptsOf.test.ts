// =============================================================
// transcriptsOf.test.ts (HN-2): the per-attempt transcript source. lib/clients/index.js transcriptsOf(rowOrAttempt)
// gives the transcript reader of the client a row or attempt belongs to (null when that client keeps none), and the
// SILENT and gone readers in lib/trackActivity.js (lastActivity, transcriptFinder, goneReading) use it instead of a
// Claude transcript by assumption. Pure unit tests: no process is started; adapters and readers are injected.
// =============================================================
import { describe, expect, it, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Row = Record<string, unknown>;
type Reader = {
  transcriptsDir: (mainTree: string) => string;
  findAgentTranscript: (dir: string, agentId: string) => string | null;
  sessionOfTranscript?: (p: string) => string | null;
};
/* eslint-disable @typescript-eslint/no-require-imports */
const C = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as {
  transcriptsOf: (rowOrAttempt: unknown, o?: { sourceOf?: (x: unknown) => unknown }) => Reader | null;
};
const CLAUDE_TR = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/transcript.js') as Reader;
const TA = require('../../../../plugin/scripts/orchestrator/lib/trackActivity.js') as {
  transcriptFinder: (mainTree: string, o?: { transcriptsOf?: (x: unknown) => Reader | null }) => (id: string, row?: Row | null) => string | null;
  agentsByTask: (rows: Row[], ids: string[]) => Map<string, { agents: Set<string>; lastRow: number | null; clients: Map<string, string | null> }>;
  lastActivity: (x: Row) => { ms: number | null; source: string | null };
  goneReading: (x: Row) => { gone: (Row & { id: string; sign: string })[]; unknown: Row[] };
  goneAttempts: (x: Row) => (Row & { id: string; sign: string })[];
};

const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const OLD = new Date(NOW - 60 * 60_000).toISOString(); // an hour ago, over the 20 min SILENT clock

/** A fake reader for one client: its folder is <client>-dir and every agent's file is <dir>/<agent>.jsonl. */
function reader(client: string, file: string | null = null): Reader & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    transcriptsDir: (mainTree) => `${mainTree}/${client}-dir`,
    findAgentTranscript: (dir, agentId) => {
      calls.push([dir, agentId]);
      return file;
    },
    sessionOfTranscript: () => `${client}-session`,
  };
}

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
/** A transcript file whose mtime is an hour old (the gone reader stats it). */
function staleFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn2-'));
  temporary.push(dir);
  const p = path.join(dir, 'agent-a1.jsonl');
  fs.writeFileSync(p, '{}\n');
  fs.utimesSync(p, new Date(OLD), new Date(OLD));
  return p;
}

describe('transcriptsOf: the transcript reader of the row or attempt own client', () => {
  it('a claude row and a legacy row (no client) give the Claude transcript reader', () => {
    expect(C.transcriptsOf({ client: 'claude' })).toBe(CLAUDE_TR);
    expect(C.transcriptsOf({})).toBe(CLAUDE_TR);
    expect(C.transcriptsOf(null)).toBe(CLAUDE_TR);
  });

  it('acceptance 1: a codex attempt row gives the codex transcript source, a claude row the claude one', () => {
    const codexTr = reader('codex');
    const claudeTr = reader('claude');
    const adapters: Record<string, Row> = { codex: { id: 'codex', transcripts: codexTr }, claude: { id: 'claude', transcripts: claudeTr } };
    const sourceOf = (x: unknown) => adapters[String((x as Row)?.client ?? 'claude')] ?? null;
    expect(C.transcriptsOf({ id: 'a1', client: 'codex', session_id: 'x' }, { sourceOf })).toBe(codexTr);
    expect(C.transcriptsOf({ id: 'a1', client: 'claude', session_id: 'x' }, { sourceOf })).toBe(claudeTr);
  });

  it('acceptance 2: a client without a transcript gives null (Codex and Antigravity today, an unknown client)', () => {
    expect(C.transcriptsOf({ client: 'codex' })).toBeNull();
    expect(C.transcriptsOf({ client: 'antigravity' })).toBeNull();
    expect(C.transcriptsOf({ client: 'no-such-client' })).toBeNull();
  });

  it('a capability set to false, a half surface or a lookup that throws: null', () => {
    const tr = reader('x');
    expect(C.transcriptsOf({}, { sourceOf: () => ({ capabilities: { transcripts: false }, transcripts: tr }) })).toBeNull();
    expect(C.transcriptsOf({}, { sourceOf: () => ({ transcripts: { transcriptsDir: () => 'd' } }) })).toBeNull();
    expect(
      C.transcriptsOf({}, {
        sourceOf: () => {
          throw new Error('cannot load');
        },
      }),
    ).toBeNull();
  });
});

describe('transcriptFinder: each agent through its own client', () => {
  it('reads the codex agent in the codex folder and the claude agent in the claude folder; none gives null', () => {
    const codexTr = reader('codex', '/c/codex.jsonl');
    const claudeTr = reader('claude', '/c/claude.jsonl');
    const of = (x: unknown) => {
      const c = (x as Row)?.client ?? 'claude';
      return c === 'codex' ? codexTr : c === 'claude' ? claudeTr : null;
    };
    const find = TA.transcriptFinder('/main', { transcriptsOf: of });
    expect(find('a1', { client: 'codex' })).toBe('/c/codex.jsonl');
    expect(find('a2', { client: 'claude' })).toBe('/c/claude.jsonl');
    expect(find('a3')).toBe('/c/claude.jsonl');
    expect(find('a4', { client: 'antigravity' })).toBeNull();
    expect(codexTr.calls).toEqual([['/main/codex-dir', 'a1']]);
    expect(claudeTr.calls).toEqual([
      ['/main/claude-dir', 'a2'],
      ['/main/claude-dir', 'a3'],
    ]);
  });
});

describe('SILENT reader: lastActivity asks for each agent with its own client', () => {
  it('agentsByTask keeps the client of each agent (the newest row that names one; none is null)', () => {
    const rows = [
      { agent_id: 'c1', track: 'T', time: OLD, client: 'codex' },
      { agent_id: 'c1', track: 'T', time: OLD },
      { agent_id: 'k1', track: 'T', time: OLD },
    ];
    const x = TA.agentsByTask(rows, ['T']).get('T');
    expect(x?.clients.get('c1')).toBe('codex');
    expect(x?.clients.get('k1')).toBeNull();
  });

  it('a codex agent without a transcript source gives no transcript sign; a claude agent still does', () => {
    const seen: Row[] = [];
    const stale = staleFile();
    const find = (id: string, row: Row) => {
      seen.push({ id, client: row?.client ?? null });
      return row?.client === 'codex' ? null : stale;
    };
    const agents = { agents: new Set(['c1', 'k1']), lastRow: null, clients: new Map([['c1', 'codex'], ['k1', null]]) };
    const r = TA.lastActivity({ branch: 'queue/T', agents, findTranscript: find });
    expect(seen).toEqual([
      { id: 'c1', client: 'codex' },
      { id: 'k1', client: null },
    ]);
    expect(r.source).toBe('transcript');
    const codexOnly = { agents: new Set(['c1']), lastRow: null, clients: new Map([['c1', 'codex']]) };
    expect(TA.lastActivity({ branch: 'queue/T', agents: codexOnly, findTranscript: find })).toEqual({ ms: null, source: null });
  });
});

describe('gone reader: goneReading per attempt client', () => {
  const task = (attempt: Row) => ({
    id: 'T',
    status: 'running',
    attempts: [{ id: 'a1', state: 'running', round: 0, reserved: OLD, started: OLD, session_id: 'agent-a1', ...attempt }],
  });
  const ended = [{ event: 'session', trigger: 'end', session_id: 'claude-session', time: OLD }];
  const base = { rows: ended, now: NOW, quietMin: 20, readBeat: () => null, alive: () => false };

  it('acceptance 2: a codex attempt without a launch sign is unknown, never gone, even with an ended session', () => {
    const calls: unknown[] = [];
    const find = (...a: unknown[]) => {
      calls.push(a);
      return staleFile();
    };
    const tasks = [task({ client: 'codex' })];
    const r = TA.goneReading({ ...base, tasks, find });
    expect(r.gone).toEqual([]);
    expect(r.unknown).toEqual([{ id: 'T', attempt: 'a1', agent: 'agent-a1', client: 'codex', why: 'no-transcript' }]);
    expect(calls).toEqual([]);
    expect(TA.goneAttempts({ ...base, tasks, find })).toEqual([]);
  });

  it('a launched codex attempt whose pid died is gone through the launch sign (no transcript needed), not unknown', () => {
    const calls: unknown[] = [];
    const find = (...a: unknown[]) => {
      calls.push(a);
      return null;
    };
    const tasks = [task({ client: 'codex', launched: { at: OLD, pid: 4242, mode: 'local' } })];
    const r = TA.goneReading({ ...base, tasks, find });
    expect(r.unknown).toEqual([]);
    expect(r.gone).toHaveLength(1);
    expect(r.gone[0]).toMatchObject({ id: 'T', attempt: 'a1', sign: 'launched-dead', by: 'pid', pid: 4242 });
    expect(calls).toEqual([]);
    // A live pid: nothing to say from the launch, no transcript to read: unknown.
    const live = TA.goneReading({ ...base, tasks, find, alive: () => true });
    expect(live.gone).toEqual([]);
    expect(live.unknown).toMatchObject([{ id: 'T', client: 'codex', why: 'no-transcript' }]);
  });

  it('a claude attempt reads its transcript through the claude reader and is gone when its session ended', () => {
    const claudeTr = reader('claude');
    const stale = staleFile();
    const got: unknown[][] = [];
    const find = (agentId: string, attempt: Row, tr: unknown) => {
      got.push([agentId, attempt.client, tr === claudeTr]);
      return stale;
    };
    const of = (x: unknown) => ((x as Row)?.client === 'codex' ? null : claudeTr);
    const r = TA.goneReading({ ...base, tasks: [task({ client: 'claude' })], find, transcriptsOf: of });
    expect(got).toEqual([['agent-a1', 'claude', true]]);
    expect(r.unknown).toEqual([]);
    expect(r.gone).toHaveLength(1);
    expect(r.gone[0]).toMatchObject({ id: 'T', attempt: 'a1', agent: 'agent-a1', sign: 'session-ended' });
  });

  it('a codex attempt with a transcript source (a later adapter) is read through the codex reader', () => {
    const codexTr = reader('codex');
    const stale = staleFile();
    const of = (x: unknown) => ((x as Row)?.client === 'codex' ? codexTr : null);
    const find = (_id: string, _a: Row, tr: Reader) => (tr === codexTr ? stale : null);
    // HN-8: the codex session's end row carries its client; a row without one is a claude session.
    const rows = [{ event: 'session', trigger: 'end', session_id: 'codex-session', time: OLD, client: 'codex' }];
    const r = TA.goneReading({ ...base, rows, tasks: [task({ client: 'codex' })], find, transcriptsOf: of });
    expect(r.unknown).toEqual([]);
    expect(r.gone[0]).toMatchObject({ id: 'T', sign: 'session-ended' });
  });
});
