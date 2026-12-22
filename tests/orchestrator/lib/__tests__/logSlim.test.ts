// =============================================================
// logSlim.test.ts: LOG-SLIM-1, less written to the logs that grow most, with nothing lost for their readers.
//   1. the changelog archive (lib/changelogArchive.js): a review item that changed is written once, with only the old
//      values of the fields that changed; both versions can be read back from the row alone,
//   2. undo of a review-item change (lib/logic/edit.js) works as before, also on an entry written before this change,
//   3. session rows (lib/eventRows.js, statusline.mjs saveSessionCost): the usage columns are left out while the row
//      before already has the same read; every cost figure is the same as with the columns on each row,
//   4. the usage index (lib/store/logBackend.js) is not written again when no new row belongs in it.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { saveSessionCost } from '../../../../plugin/scripts/orchestrator/statusline.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CA = require('../../../../plugin/scripts/orchestrator/lib/changelogArchive.js') as any;
const CM = require('../../../../plugin/scripts/orchestrator/lib/costMeasures.js') as any;
const ER = require('../../../../plugin/scripts/orchestrator/lib/eventRows.js') as any;
const ES = require('../../../../plugin/scripts/orchestrator/lib/eventStatistics.js') as any;
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as any;
const LB = require('../../../../plugin/scripts/orchestrator/lib/store/logBackend.js') as any;
const SX = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js') as any;
const TK = require('../../../../plugin/scripts/orchestrator/lib/timeCost.js') as any;

const T0 = Date.parse('2026-12-20T10:00:00Z');
const MIN = 60_000;
const iso = (min: number) => new Date(T0 + min * MIN).toISOString();

let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-logslim-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const readRows = (file: string): any[] =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const LONG = 'The reviewer text that fills the archive. '.repeat(20);
const item = (n: number, more: object = {}) => ({ key: `reviewer-gap#1:M${n}`, status: 'open', title: `Finding ${n}`, text: LONG, ...more });
const closed = (n: number) => item(n, { status: 'closed', disposition: { kind: 'fixed', ref: 'abc1234' }, by: 'ravenseat' });

/** Both versions of the items a change moved, from the row alone: the form before LOG-SLIM-1 and the one after it. */
function bothVersions(c: any) {
  const changed = c.changed ?? [];
  const before = changed.map(({ after, was, new: fresh }: any) => ({
    ...Object.fromEntries(Object.entries(after).filter(([k]) => !fresh.includes(k))),
    ...was,
  }));
  return { added: [...c.added, ...changed.map((x: any) => x.after)], removed: [...c.removed, ...before] };
}

describe('1. the changelog archive', () => {
  it('writes a closed review item once, with the old values of the changed fields, and both versions read back', () => {
    const change = { id: 'T-1', field: 'review_items', before: [item(1), item(2)], after: [closed(1), item(2)] };
    const out = CA.compactChange(change);
    expect(out).toEqual({
      id: 'T-1',
      field: 'review_items',
      added: [],
      removed: [],
      changed: [{ after: closed(1), was: { status: 'open' }, new: ['disposition', 'by'] }],
    });
    expect(bothVersions(out)).toEqual({ added: [closed(1)], removed: [item(1)] });
    expect(JSON.stringify(out).split(LONG).length - 1).toBe(1); // the long text once, not twice
  });

  it('a field the change took away comes back too, and new and removed items stay in added and removed', () => {
    const change = { id: 'T-1', field: 'review_items', before: [closed(1), item(2)], after: [item(1), item(3)] };
    const out = CA.compactChange(change);
    expect(out.added).toEqual([item(3)]);
    expect(out.removed).toEqual([item(2)]);
    expect(bothVersions(out)).toEqual({ added: [item(3), item(1)], removed: [item(2), closed(1)] });
  });

  it('an item without a key, or a key that is there twice, is written whole as before', () => {
    const noKey = CA.compactChange({ id: 'T', field: 'f', before: [{ a: 1 }], after: [{ a: 2 }] });
    expect(noKey).toEqual({ id: 'T', field: 'f', added: [{ a: 2 }], removed: [{ a: 1 }] });
    const twice = CA.compactChange({ id: 'T', field: 'f', before: [item(1)], after: [closed(1), item(1, { status: 'x' })] });
    expect(twice).not.toHaveProperty('changed');
    expect(twice.removed).toEqual([item(1)]);
  });

  it('the statistics read the same from a row in the old form and in the new one', () => {
    const changes = [{ id: 'T-1', field: 'review_items', before: [item(1)], after: [closed(1)] }];
    const entry = { nr: 9, at: iso(30), by: 'owner', action: 'review-item', changes };
    const old = { ...entry, changes: [{ id: 'T-1', field: 'review_items', added: [closed(1)], removed: [item(1)] }] };
    const queue = { tasks: [{ id: 'T-1', status: 'done', started: iso(0), done: iso(60), class: 'K' }], changelog: [] };
    const read = (rows: object[], sub: string) => {
      const folder = path.join(dir, sub);
      fs.mkdirSync(folder);
      fs.writeFileSync(CA.archiveFile(folder), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
      const joined = CA.statisticsQueue(folder, queue, { from: T0 });
      expect(joined.archive).toMatchObject({ rows: 1, error: null });
      return ES.rightFirstTime(queue.tasks, joined.queue, null);
    };
    const written = read([CA.compactEntry(entry)], 'new');
    expect(written).toEqual(read([old], 'old'));
    expect(written).toEqual(read([entry], 'whole'));
  });
});

describe('2. undo of a review-item change', () => {
  const start = () => ({ tasks: [{ id: 'T-1', status: 'review', project: null, review_items: [item(1), item(2)] }], projects: {}, changelog: [] as any[] });

  it('takes the change back after the same entry was written to the archive', () => {
    const queue: any = start();
    const before = L.cloneJson({ tasks: queue.tasks, projects: queue.projects });
    queue.tasks[0].review_items = [closed(1), item(2)];
    const entry = L.logChange(queue, { by: 'ravenseat', action: 'review-item', changes: L.bulkDiff(before, queue), now: iso(1) });
    CA.appendDropped(dir, [entry]);
    // The entry the queue holds keeps the whole before and after: only the archive's copy is slim.
    expect(queue.changelog[0].changes[0]).toMatchObject({ before: [item(1), item(2)], after: [closed(1), item(2)] });
    expect(readRows(CA.archiveFile(dir))[0].changes[0].changed).toHaveLength(1);
    expect(L.undoEntry(queue, { by: 'owner', now: iso(2) }).error).toEqual([]);
    expect(queue.tasks[0].review_items).toEqual([item(1), item(2)]);
  });

  it('takes back an entry written before this change (the stored form, literal)', () => {
    const queue: any = start();
    queue.tasks[0].review_items = [item(1), closed(2)];
    queue.changelog = [
      { nr: 41, at: iso(0), by: 'ravenseat', action: 'review-item', changes: [{ id: 'T-1', field: 'review_items', before: [item(1), item(2)], after: [item(1), closed(2)] }] },
    ];
    expect(L.undoEntry(queue, { by: 'owner', now: iso(2) }).error).toEqual([]);
    expect(queue.tasks[0].review_items).toEqual([item(1), item(2)]);
    expect(queue.changelog[0].undone).toMatchObject({ by: 'owner' });
  });
});

const USAGE = ['tokens', 'own_usd', 'cost_by_kind', 'model_turns', 'cache_expiry', 'cache_expiry_usd', 'active_s', 'cache_read_after_5m', 'pulse', 'usage_at'];

describe('3. session rows', () => {
  const asst = (id: string, min: number) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: iso(min),
      message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 10_000, output_tokens: 20_000, cache_read_input_tokens: 400_000 }, content: [{ type: 'text', text: 'Done.' }] },
    });
  const setUsage = (session: string, turns: number, min: number) => {
    const file = path.join(dir, ER.SESSION_USAGE_FILE);
    const state = ER.readSessionUsage(file);
    const usage = TK.sessionUsageStep(null, Array.from({ length: turns }, (_, i) => asst(`m${i}`, i)));
    state.sessions[session] = { file: 'x', offset: turns, usage, time: iso(min) };
    fs.writeFileSync(file, JSON.stringify(state));
    return state.sessions[session];
  };

  /**
   * Runs the status line's own save over three days for the orchestrator and another session. `slim`: the rows it wrote;
   * `full`: the rows as they were written before (every row with the columns of the read at that moment).
   */
  function run() {
    const log = path.join(dir, 'times.jsonl');
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), JSON.stringify({ session_id: 'ORCH' }));
    const full: any[] = [];
    const usage: Record<string, any> = {};
    let turns = 0;
    for (let i = 0; i < 45; i++) {
      const min = i * 90;
      const session = i % 9 === 8 ? 'OTHER' : 'ORCH';
      // The transcript is read at subagent starts and stops only: about every third row has a new read.
      if (i % 3 === 0) usage[session] = setUsage(session, ++turns, min - 1);
      const input = { session_id: session, model: { id: 'claude-opus-5-5' }, cost: { total_cost_usd: 1 + i * 2, total_duration_ms: min * MIN } };
      expect(saveSessionCost(dir, input, { now: T0 + min * MIN, log })).toBe(true);
      const reading = ER.sessionReading(input, T0 + min * MIN);
      full.push(ER.sessionRow({ reading, orchestrator: session === 'ORCH', trigger: 'statusline', usage: usage[session] ?? null }));
    }
    return { slim: readRows(log), full };
  }

  it('leaves the usage columns out while the read is the same, and writes them again with the next read', () => {
    const { slim, full } = run();
    expect(slim).toHaveLength(full.length);
    const withUsage = slim.filter((r) => 'own_usd' in r);
    expect(withUsage.length).toBeLessThan(full.filter((r) => 'own_usd' in r).length / 2);
    // Each read is in the log once per session, with the values the old rows had.
    const reads = (rows: any[]) => [...new Set(rows.filter((r) => r.usage_at).map((r) => JSON.stringify([r.session_id, ...USAGE.map((k) => r[k])])))];
    expect(reads(slim)).toEqual(reads(full));
    expect(withUsage).toHaveLength(reads(full).length);
    // The other columns are on every row, as before.
    const rest = (r: any) => Object.fromEntries(Object.entries(r).filter(([k]) => !USAGE.includes(k)));
    expect(slim.map(rest)).toEqual(full.map(rest));
  });

  it('gives the same cost and usage figures as rows with the columns on each one, in every window', () => {
    const { slim, full } = run();
    const events = [{ time: iso(100), usd: 3, type: 'track', agent: 'a1' }];
    let withCost = 0;
    for (const [a, b] of [[-60, 5000], [0, 1440], [700, 1500], [1441, 2880], [2000, 2100], [91, 179]]) {
      const w = { from: T0 + a * MIN, to: T0 + b * MIN };
      const split = CM.orchestratorSplit({ rows: slim, events, ...w, merged: 3 });
      expect(split).toEqual(CM.orchestratorSplit({ rows: full, events, ...w, merged: 3 }));
      if (split.usd > 0) withCost++;
      expect(ES.sessionCosts(slim, w)).toEqual(ES.sessionCosts(full, w));
      expect(ES.ownCosts(slim, w)).toEqual(ES.ownCosts(full, w));
      expect(ES.orchestrationOverhead({ rows: slim, events, ...w, merged: 3, trackUsd: 5 })).toEqual(
        ES.orchestrationOverhead({ rows: full, events, ...w, merged: 3, trackUsd: 5 }),
      );
    }
    expect(withCost).toBeGreaterThan(3); // the windows do hold cost, so equal is not 0 = 0
    const now = T0 + 5000 * MIN;
    expect(SX.statistics({ tasks: [] }, [], { now, sessionRows: slim }).costPerDay).toEqual(SX.statistics({ tasks: [] }, [], { now, sessionRows: full }).costPerDay);
  });

  it('a row that could not be appended does not count as written: the next row has the columns', () => {
    setUsage('ORCH', 2, 0);
    const input = (usd: number) => ({ session_id: 'ORCH', cost: { total_cost_usd: usd } });
    expect(saveSessionCost(dir, input(1), { now: T0, log: null as any })).toBe(false);
    const log = path.join(dir, 'times.jsonl');
    expect(saveSessionCost(dir, input(3), { now: T0 + MIN, log })).toBe(true);
    expect(readRows(log)[0]).toHaveProperty('own_usd');
  });

  it('a state file from before this change still gives a row with the columns', () => {
    setUsage('ORCH', 2, 0);
    const file = path.join(dir, ER.SESSION_FILE);
    fs.writeFileSync(file, JSON.stringify({ sessions: { ORCH: { session_id: 'ORCH', usd: 4, time: iso(0), logged_usd: 4, logged_at: iso(0) } } }));
    expect(ER.sessionRowFromState(ER.readSessionState(file), 'ORCH', { trigger: 'end' })).toMatchObject({ usd: 4, model_turns: 2, usage_at: iso(0) });
  });

  it('rows with no usage columns at all read as unknown, never as zero cost', () => {
    const rows = [1, 5].map((usd, i) => ({ event: 'session', session_id: 'S', time: iso(i), usd, orchestrator: true, trigger: 'statusline' }));
    const w = { from: T0 - MIN, to: T0 + 60 * MIN };
    expect(CM.orchestratorSplit({ rows, ...w })).toMatchObject({ sessions: 0, share_pct: null });
    expect(CM.orchestratorSplitLines(CM.orchestratorSplit({ rows, ...w }), 'x')[0]).toContain('no token columns');
    expect(ES.ownCosts(rows, w).has('S')).toBe(false);
    expect(ES.orchestrationOverhead({ rows, ...w })).toMatchObject({ own_known: false, usd: 5 });
  });
});

describe('4. the usage index', () => {
  const done = (agent: string, min: number) => ({ time: iso(min), event: 'done', agent_id: agent, tokens: { input: 100, output: 10 } });

  it('is not written again when the new rows do not belong in it, and still gives the same events', () => {
    const log = path.join(dir, 'times.jsonl');
    const now = T0 + 60 * MIN;
    LB.append(log, done('a1', 0));
    const first = LB.usageEventsOf(log, { now });
    const side = LB.sidecarOf(log, 'usage');
    const saved = fs.readFileSync(side, 'utf8');
    LB.append(log, { time: iso(1), event: 'load', slots: 3 });
    LB.append(log, { time: iso(2), event: 'session', session_id: 'S', usd: 1 });
    expect(LB.usageEventsOf(log, { now })).toEqual(first);
    expect(fs.readFileSync(side, 'utf8')).toBe(saved);
    // The next done row is folded in, after the rows skipped above, and the index is written up to the end.
    LB.append(log, done('a2', 3));
    expect(LB.usageEventsOf(log, { now }).map((e: any) => e.agent).sort()).toEqual(['a1', 'a2']);
    expect(JSON.parse(fs.readFileSync(side, 'utf8')).size).toBe(fs.statSync(log).size);
  });

  it('is written when the rows outside it add up, so the part read again stays small', () => {
    const log = path.join(dir, 'times.jsonl');
    LB.append(log, done('a1', 0));
    LB.indexOf(log, LB.USAGE);
    fs.appendFileSync(log, `${JSON.stringify({ time: iso(1), event: 'load', note: 'x'.repeat(LB.REREAD_MAX) })}\n`);
    LB.indexOf(log, LB.USAGE);
    expect(JSON.parse(fs.readFileSync(LB.sidecarOf(log, 'usage'), 'utf8')).size).toBe(fs.statSync(log).size);
  });
});
