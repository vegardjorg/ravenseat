// =============================================================
// statsDataFix.test.ts: the board's statistics data (queue-board/data/statistics.mjs, ST-DATA-1), without a server.
//
// Locks: the rows the board keeps (guard-slow with the guards, gateLayer rows and the gate fields gateHealth reads,
// the main sessions' compactions as { time, scope, orchestrator }, decision rows and ciWatch rows in a slim form, never
// failures or excerpts); the queues the statistics read (the archived changelog joined into a copy, the cost figures
// without the tasks of a client that reports no token use, with a one-line note); an empty archive, a broken archive
// line and no rate-limits file.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { slimCiWatchRow, sortTimeLogRows, statisticsQueues } from '../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CA = require('../../../../plugin/scripts/orchestrator/lib/changelogArchive.js') as any;
const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js') as any;
const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-statsfix-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('the rows the board keeps', () => {
  const all = [
    { time: ago(1), event: 'guard-slow', ms: 9000, wave: 'guard' },
    { time: ago(1), event: 'guard-deny', ms: 10, wave: 'guard' },
    { time: ago(2), event: 'gateLayer', layer: 'deferral', source: 'receive', track: 'T', reason: 'wide' },
    { time: ago(3), event: 'gate', kind: 'quick', gates: ['lint'], failed: [], duration_s: 4, flaky_files: ['x.test.ts'], layers: ['delta'], clean: true, excerpt: 'secret-ish text' },
    { time: ago(4), event: 'compact', scope: 'session', session_id: 'S1', orchestrator: true },
    { time: ago(4), event: 'compact', scope: 'track', agent_id: 'a1', track: 'T', compactions: 1 },
    { time: ago(5), event: 'decision', category: 'scope', followed: true, asked_at: ago(6), answered_at: ago(5), text: 'the question text' },
    { time: ago(6), event: 'ciWatch', sha: 'abc', verdict: 'red', runs: 2, red: 1, failures: [{ name: 'job', excerpt: 'long log' }] },
  ];
  const out = sortTimeLogRows(all);

  it('keeps guard-slow with the guards, and gateLayer rows and the gate fields among the gates', () => {
    expect(out.guards.map((r: { event: string }) => r.event)).toEqual(['guard-slow', 'guard-deny']);
    expect(out.gates.map((r: { event: string }) => r.event)).toEqual(['gateLayer', 'gate']);
    expect(out.gates[1]).toMatchObject({ flaky_files: ['x.test.ts'], layers: ['delta'], clean: true });
    expect(out.gates[1].excerpt).toBeUndefined();
  });

  it('keeps the main session compactions as { time, scope, orchestrator } next to the track ones', () => {
    expect(out.compacts).toEqual([
      { time: ago(4), scope: 'session', orchestrator: true },
      { time: ago(4), scope: 'track' },
    ]);
  });

  it('keeps decision rows and ciWatch rows slim: never the question text, failures or excerpts', () => {
    expect(out.decisions).toEqual([{ time: ago(5), event: 'decision', category: 'scope', followed: true, asked_at: ago(6), answered_at: ago(5) }]);
    const ci = out.events.find((r: { event: string }) => r.event === 'ciWatch');
    expect(ci).toEqual({ time: ago(6), event: 'ciWatch', sha: 'abc', verdict: 'red', runs: 2, red: 1 });
    expect(slimCiWatchRow({ time: ago(1), event: 'ciWatch' })).toMatchObject({ sha: null, verdict: null });
  });

  it('the guard counts on the board see the slow run', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const GL = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js');
    expect(GL.counts(out.guards, { from: NOW - 7 * 86_400_000 }).slow.count).toBe(1);
  });
});

describe('the queues the statistics read', () => {
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    class: 'K',
    status: 'done',
    title: id,
    content_min: 30,
    added_at: ago(48),
    started: ago(40),
    done: ago(20),
    cost: { usd: 2, agents: [] },
    ...extra,
  });

  it('leaves the tasks of a client that reports no token use out of the cost figures, with a one-line note', () => {
    const queue = { tasks: [task('A'), task('CX', { client: 'codex', cost: { usd: 0, agents: [] } })], changelog: [] };
    const qs = statisticsQueues(queue, { folder: dir, now: NOW });
    expect(qs.queue.tasks.map((o: { id: string }) => o.id)).toEqual(['A', 'CX']);
    expect(qs.costQueue.tasks.map((o: { id: string }) => o.id)).toEqual(['A']);
    expect(qs.notMeasuredLine).toContain('Not measured: 1 task(s)');
    // The cost per merged task on the board: CX is not a $0 merged task.
    const stat = S.statistics(qs.queue, [], { now: NOW, costQueue: qs.costQueue });
    expect(stat.keyFigures.costPerMerged.merged).toBe(1);
    expect(S.statistics(queue, [], { now: NOW }).keyFigures.costPerMerged.merged).toBe(2);
  });

  it('an empty archive: the changelog is the queue own, and nothing fails', () => {
    const queue = { tasks: [task('A')], changelog: [{ nr: 3, at: ago(1), by: 'owner', changes: [] }] };
    const qs = statisticsQueues(queue, { folder: dir, now: NOW });
    expect(qs.archive).toEqual({ rows: 0, covered: false, broken: 0, error: null });
    expect(qs.queue.changelog).toHaveLength(1);
  });

  it('a broken archive line is counted, the other owner rows are joined', () => {
    const good = { nr: 1, at: ago(30), by: 'owner', action: 'edit', changes: [{ id: 'A', field: 'title', before: 'a', after: 'b' }] };
    fs.writeFileSync(CA.archiveFile(dir), `${JSON.stringify(good)}\n{"by":"owner" broken\n`);
    const qs = statisticsQueues({ tasks: [task('A')], changelog: [] }, { folder: dir, now: NOW });
    expect(qs.archive).toMatchObject({ rows: 1, broken: 1, covered: true, error: null });
    expect(qs.queue.changelog.map((e: { nr: number }) => e.nr)).toEqual([1]);
  });

  it('no rate-limits file: no quota and no 5-hour line, the rest of the top row still shows', () => {
    const queue = { tasks: [task('A')] };
    const top = SX.sections({ queue, rows: [], observed: null, statistics: S.statistics(queue, [], { now: NOW }), now: NOW }).top;
    expect(top.quota).toBeNull();
    expect(top.fiveHour).toEqual({ state: 'empty', line: null });
    expect(top.waiting).toBeDefined();
  });
});
