// =============================================================
// receiveDedupSweep.test.ts: the stuck sweep never offers a receive for an id with a live receive run (RCV-DEDUP-1 (3),
// lib/stuckSweep.js detect and act).
//
// Split from receiveDedup.test.ts (TEST-LEVEL-1): these tests are pure, so they run in the unit pool; the receive runs
// of RCV-DEDUP-1 (1) and (2) stay in receiveDedup.test.ts in the E2E fork pool.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SS = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js');

describe('RCV-DEDUP-1 (3): the stuck sweep never starts a receive for an id with a live receive run', () => {
  const now = Date.parse('2026-12-12T06:00:00Z');
  const deliveries = [{ id: 'A', mtimeMs: now - 60 * 60_000, status: 'DONE', ahead: 1 }];
  const receiveOf = (findings: { state: string; task?: string; action?: { command?: string } }[]) =>
    findings.filter((f) => f.task === 'A' && f.action?.command === 'receive');

  it('no live run: one receive for A; a live receive run of A (by track or by argument): none', () => {
    expect(receiveOf(SS.detect({ now, deliveries, runs: [] }))).toHaveLength(1);
    const byTrack = [{ running: true, command: 'receive', track: 'A', args: [] }];
    const byArg = [{ running: true, command: 'receive', track: null, args: ['A', '--scratchpad', 'x'] }];
    expect(receiveOf(SS.detect({ now, deliveries, runs: byTrack }))).toEqual([]);
    expect(receiveOf(SS.detect({ now, deliveries, runs: byArg }))).toEqual([]);
    // A finished run or a run of another command does not hold the id.
    const other = [{ running: false, command: 'receive', track: 'A', args: ['A'] }, { running: true, command: 'fill', track: 'A', args: ['A'] }];
    expect(receiveOf(SS.detect({ now, deliveries, runs: other }))).toHaveLength(1);
    // FIXUSER-4 (FR-97): a live merge run of A takes A in, so the sweep starts no receive beside it either.
    const merging = [{ running: true, command: 'merge', track: 'A', args: ['A'] }];
    expect(receiveOf(SS.detect({ now, deliveries, runs: merging }))).toEqual([]);
  });

  it('a live receive of any id counts against the one receive per sweep: act starts none', () => {
    const planned = SS.plan(SS.detect({ now, deliveries, runs: [] }), { setup: SS.setupFrom({}), memory: {} });
    const started: string[][] = [];
    const deps = { startRun: (_c: string, args: string[]) => (started.push(args), { id: 'receive-x' }) };
    const live = SS.liveReceiveCount([{ running: true, command: 'receive', track: 'B', args: ['B'] }]);
    SS.act(planned, { deps, memory: {}, now, liveReceives: live });
    expect(started).toEqual([]);
    SS.act(planned, { deps, memory: {}, now, liveReceives: 0 });
    expect(started).toEqual([['A']]);
  });
});
