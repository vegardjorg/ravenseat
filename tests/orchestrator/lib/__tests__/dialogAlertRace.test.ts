// =============================================================
// dialogAlertRace.test.ts: the dialog alert follows the main session's guard ask, and no wait is stranded between
// the waiter's last empty look and the lock removal (RV-AUTO3, external review B4).
//
// Locks: (1) a main-session guard ask with the main session's own call open watches the MAIN transcript, also when a
// subagent has an open tool (as hook-approval-wait.mjs, PL-FINDING-9); without the ask the subagent's is watched;
// (2) a wait saved after runWaiter's empty look but before the lock goes (its hook saw a live lock and started no
// waiter) is picked up by serve: it takes the lock back and ends the wait with one row; the old flow (runWaiter, then
// remove the lock) strands it; (3) a wait left open at runWaiter's round cap is served again, and serve stays bounded
// (MAX_PASSES) when a wait file can never be removed; (4) serve stops when another waiter holds the lock.
// Pure: an in-memory store and a fake clock.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DA = require('../../../../plugin/scripts/orchestrator/lib/dialogAlert.js');

const MIN = 60_000;
const T0 = Date.parse('2026-12-11T01:00:00.000Z');

/** An in-memory store with a lock, a clock moved by sleep, and an optional hook run once just before release. */
function makeIo({ beforeRelease = null as null | ((io: any) => void), stuck = false } = {}) {
  const waits = new Map<string, any>();
  const mtimes = new Map<string, number>();
  const rows: any[] = [];
  const io: any = {
    clock: T0,
    lock: 'me' as string | null,
    acquires: 0,
    waits,
    mtimes,
    rows,
    now: () => io.clock,
    sleep: async (ms: number) => {
      io.clock += ms;
    },
    list: () => [...waits.entries()].map(([key, wait]) => ({ key, wait })),
    create: (key: string, wait: any) => {
      if (waits.has(key)) return false;
      waits.set(key, wait);
      return true;
    },
    markAlerted: (key: string, at: number) => {
      const w = waits.get(key);
      if (w) waits.set(key, { ...w, alertedAt: at });
    },
    remove: (key: string) => {
      if (!stuck) waits.delete(key);
    },
    mtimeOf: () => null,
    client: require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor('claude'),
    // The call c1 has its result once the clock is past the transcript's time.
    readFrom: (f: string) =>
      (mtimes.get(f) ?? Infinity) <= io.clock
        ? JSON.stringify({ type: 'user', timestamp: new Date(mtimes.get(f)!).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'c1' }] } })
        : '',
    endOf: () => null,
    appendRow: (row: any) => rows.push(row),
    send: () => {},
    release: () => {
      if (beforeRelease) {
        const f = beforeRelease;
        beforeRelease = null;
        f(io);
      }
      if (io.lock === 'me') io.lock = null;
    },
    acquire: () => {
      io.acquires += 1;
      if (io.lock && io.lock !== 'me') return false;
      io.lock = 'me';
      return true;
    },
  };
  return io;
}

/** What hook-dialog-alert.mjs does: save the wait, then start a waiter only when no live lock is there. */
function hookArrives(io: any, watch: string) {
  DA.startWait(io, { notification: 'permission_prompt' }, { watch, who: 'main', calls: ['c1'] });
  // The transcript moves later (the owner answers), so the wait can end.
  io.mtimes.set(watch, io.clock + 5 * MIN);
  return io.lock ? 'no waiter started' : 'waiter started';
}

describe('no stranded wait between the waiter exit and the lock removal', () => {
  it('red first: the old flow (runWaiter, then remove the lock) strands a wait saved in that gap', async () => {
    let seen = '';
    const io = makeIo({ beforeRelease: (x) => (seen = hookArrives(x, 'main.jsonl')) });
    await DA.runWaiter(io, { afterMs: 5 * MIN, pollMs: 15_000 });
    io.release();
    expect(seen).toBe('no waiter started');
    expect(io.waits.size).toBe(1); // nobody serves it
    expect(io.lock).toBeNull();
  });

  it('serve looks once more after letting go, takes the lock back and ends the wait with one row', async () => {
    let seen = '';
    const io = makeIo({ beforeRelease: (x) => (seen = hookArrives(x, 'main.jsonl')) });
    await DA.serve(io, { afterMs: 5 * MIN, pollMs: 15_000 });
    expect(seen).toBe('no waiter started');
    expect(io.waits.size).toBe(0);
    expect(io.rows).toHaveLength(1);
    expect(io.rows[0].event).toBe('dialog-wait');
    expect(io.acquires).toBe(1);
    expect(io.lock).toBeNull();
  });

  it('a wait open at the round cap is served again, and a wait that cannot be removed stays bounded', async () => {
    const io = makeIo({ stuck: true });
    DA.startWait(io, { notification: 'permission_prompt' }, { watch: 'main.jsonl', who: 'main' });
    // maxMs 1 min, poll 15 s: runWaiter ends the wait at the cap each round but the file never goes.
    await DA.serve(io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: MIN });
    expect(io.acquires).toBe(DA.MAX_PASSES - 1);
    expect(io.lock).toBeNull();
  });

  it('serve stops when another waiter holds the lock', async () => {
    const io = makeIo({
      beforeRelease: (x) => {
        hookArrives(x, 'main.jsonl');
      },
    });
    io.acquire = () => {
      io.acquires += 1;
      return false;
    };
    await DA.serve(io, { afterMs: 5 * MIN, pollMs: 15_000 });
    expect(io.acquires).toBe(1);
    expect(io.waits.size).toBe(1); // the other waiter has it
  });
});

describe('the watched transcript follows the main session guard ask', () => {
  const aw = (over: Record<string, unknown> = {}) => ({
    subagentDir: () => 'subagents',
    mainSessionPending: () => ({ at: T0 }),
    recentMainGuardAsk: () => false,
    waitingAgents: () => [{ agent_id: 'a1' }],
    promptWaits: (found: any[]) => found,
    agentFile: (dir: string, id: string) => `${dir}/agent-${id}.jsonl`,
    exists: () => true,
    ...over,
  });
  const input = { notification: 'permission_prompt', transcript: 'main.jsonl' };

  it('red first: a main-session guard ask with the main call open watches the main transcript', () => {
    expect(DA.watchedFile(input, aw({ recentMainGuardAsk: () => true }))).toEqual({ watch: 'main.jsonl', who: 'main' });
  });

  it('without the guard ask the waiting subagent is watched', () => {
    expect(DA.watchedFile(input, aw())).toEqual({ watch: 'subagents/agent-a1.jsonl', who: 'agent' });
  });

  it('a guard ask without the main call open does not take the prompt from the subagent', () => {
    expect(DA.watchedFile(input, aw({ mainSessionPending: () => null, recentMainGuardAsk: () => true }))).toEqual({
      watch: 'subagents/agent-a1.jsonl',
      who: 'agent',
    });
  });

  it('no subagent folder, no waiting agent or a missing file: the main transcript', () => {
    expect(DA.watchedFile(input, aw({ subagentDir: () => null }))).toEqual({ watch: 'main.jsonl', who: 'main' });
    expect(DA.watchedFile(input, aw({ waitingAgents: () => [] }))).toEqual({ watch: 'main.jsonl', who: 'main' });
    expect(DA.watchedFile(input, aw({ exists: () => false }))).toEqual({ watch: 'main.jsonl', who: 'main' });
    expect(DA.watchedFile({ ...input, notification: 'idle_prompt' }, aw())).toEqual({ watch: 'main.jsonl', who: 'main' });
  });
});
