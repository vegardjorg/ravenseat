// =============================================================
// timeGaps.test.ts: the quiet stretches of the time log (plugin/scripts/orchestrator/lib/timeGaps.js).
//
// Proves that a stretch with no row of any kind and nothing running is found and taken out of a time span, and that a
// running agent or a test run is never taken for a machine that slept.
// =============================================================
import { describe, it, expect } from 'vitest';

type Row = Record<string, unknown>;
type Gap = { from: number; to: number };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const G = require('../../../../plugin/scripts/orchestrator/lib/timeGaps') as {
  GAP_MIN: number;
  OPEN_RUN_MAX_MIN: number;
  activityRow: (r: Row) => Row;
  findGaps: (rows: Row[] | null | undefined) => Gap[];
  gapMinutes: (from: number, to: number, gaps: Gap[]) => number;
};

const T0 = Date.parse('2026-12-22T04:00:00Z');
/** The ISO time `min` minutes after T0. */
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const row = (min: number, extra: Row = {}): Row => ({ time: at(min), event: 'session', ...extra });
/** The gaps as [from, to] in minutes after T0. */
const found = (rows: Row[]) => G.findGaps(rows).map((g) => [(g.from - T0) / 60_000, (g.to - T0) / 60_000]);

describe('findGaps', () => {
  it('no log rows: no gap', () => {
    expect(G.findGaps([])).toEqual([]);
    expect(G.findGaps(null)).toEqual([]);
    expect(G.findGaps(undefined)).toEqual([]);
    expect(found([row(0)])).toEqual([]);
  });

  it('a 100 minute stretch with no row is a gap; exactly the limit is not', () => {
    expect(found([row(0), row(100)])).toEqual([[0, 100]]);
    expect(found([row(0), row(G.GAP_MIN)])).toEqual([]);
    expect(found([row(0), row(G.GAP_MIN + 1)])).toEqual([[0, G.GAP_MIN + 1]]);
  });

  it('any kind of row ends a gap, also one without an event', () => {
    expect(found([row(0), { time: at(15) }, row(30, { event: 'permission-prompt' }), row(45)])).toEqual([]);
  });

  it('a long quiet run of an agent is never a gap', () => {
    const start = row(0, { event: 'start', agent_id: 'a1' });
    const done = row(180, { event: 'done', agent_id: 'a1', duration_s: 10_800, active_s: 60 });
    expect(found([start, done])).toEqual([]);
    // The start row is lost: the length on the done row covers the run.
    expect(found([row(0), done])).toEqual([]);
    // Another agent's end inside the run does not end it.
    expect(found([start, row(5, { event: 'start', agent_id: 'a2' }), row(6, { event: 'done', agent_id: 'a2' }), done])).toEqual([]);
  });

  it('an agent that went on after its done row, with no new start row, was running in between', () => {
    const rows = [row(0, { event: 'start', agent_id: 'a1' }), row(10, { event: 'done', agent_id: 'a1' }), row(120, { event: 'done', agent_id: 'a1' })];
    expect(found(rows)).toEqual([]);
    // With a new start row the stretch between the two runs is quiet.
    expect(found([...rows.slice(0, 2), row(110, { event: 'start', agent_id: 'a1' }), rows[2]])).toEqual([[10, 110]]);
  });

  it('an agent with no end row counts as running for a fixed time after its last row, not for ever', () => {
    const start = row(0, { event: 'start', agent_id: 'gone' });
    const max = G.OPEN_RUN_MAX_MIN;
    expect(found([start, row(max)])).toEqual([]);
    expect(found([start, row(max + 200)])).toEqual([[max, max + 200]]);
    // A later row of the same agent moves the limit.
    expect(found([start, row(max, { event: 'guard-deny', agent_id: 'gone' }), row(max + 200)])).toEqual([]);
  });

  it('a long test run is never a gap: its row comes at the end with its length', () => {
    expect(found([row(0), row(100, { event: 'gate', duration_s: 6_000 })])).toEqual([]);
    // Only the part before the run is quiet.
    expect(found([row(0), row(100, { event: 'gate', duration_s: 1_800 })])).toEqual([[0, 70]]);
  });

  it('the length of a main session is its whole life, not a run', () => {
    expect(found([row(0), row(100, { duration_s: 360_000 })])).toEqual([[0, 100]]);
  });

  it('rows out of order and rows with an unreadable time make no false gap', () => {
    expect(found([row(100), row(0), { time: 'not a time' }, { event: 'load' }, row(90)])).toEqual([[0, 90]]);
  });

  it('activityRow keeps what findGaps reads and nothing else', () => {
    const full = row(100, { event: 'gate', agent_id: 'a1', duration_s: 60, errors: { x: 'text' } });
    expect(G.activityRow(full)).toEqual({ time: at(100), event: 'gate', agent_id: 'a1', duration_s: 60 });
    const rows = [row(0), row(100, { event: 'gate', duration_s: 1_800, note: 'x' })];
    expect(G.findGaps(rows.map(G.activityRow))).toEqual(G.findGaps(rows));
  });
});

describe('findGaps with sleep rows', () => {
  const sleep = (from: unknown, to: unknown, logged = 135): Row => row(logged, { event: 'sleep', from, to });
  // The night of 22.12: an agent started 04:18 and wrote again at 06:15; the machine slept from 04:32 to 06:14.
  const agent = [row(18, { event: 'start', agent_id: 'a1' }), row(135, { event: 'guard-deny', agent_id: 'a1' }), row(150, { event: 'done', agent_id: 'a1' })];

  it('a sleep row takes out exactly that stretch, also inside a running agent', () => {
    expect(found([...agent, sleep(at(32), at(134))])).toEqual([[32, 134]]);
    // A test run over the sleep, and a sleep shorter than a quiet gap must be.
    expect(found([row(0), row(150, { event: 'gate', duration_s: 9_000 }), sleep(at(32), at(134))])).toEqual([[32, 134]]);
    expect(found([...agent, sleep(at(32), at(40))])).toEqual([[32, 40]]);
    // The board passes the small rows.
    expect(G.findGaps([...agent, sleep(at(32), at(134))].map(G.activityRow))).toHaveLength(1);
  });

  it('the same log without the sleep row gives no gap inside a running agent', () => {
    expect(found(agent)).toEqual([]);
  });

  it('two rows of the same sleep, and a quiet stretch around it, count once', () => {
    expect(found([...agent, sleep(at(32), at(134)), sleep(at(32.5), at(133.5))])).toEqual([[32, 134]]);
    expect(found([row(0), row(150), sleep(at(32), at(134))])).toEqual([[0, 150]]);
    expect(found([...agent, sleep(at(100), at(120)), sleep(at(32), at(60))])).toEqual([[32, 60], [100, 120]]);
  });

  it('a sleep row that cannot be read, or that ends before it starts, gives no gap', () => {
    for (const [from, to] of [[undefined, at(134)], ['x', at(134)], [at(32), null], [at(134), at(32)]])
      expect(found([...agent, sleep(from, to)])).toEqual([]);
  });
});

describe('gapMinutes', () => {
  const gaps = G.findGaps([row(0), row(100), row(110), row(150)]);
  const ms = (min: number) => T0 + min * 60_000;

  it('counts only the part of each gap inside the span', () => {
    expect(G.gapMinutes(ms(-60), ms(200), gaps)).toBe(140);
    expect(G.gapMinutes(ms(50), ms(120), gaps)).toBe(60);
    expect(G.gapMinutes(ms(100), ms(110), gaps)).toBe(0);
    expect(G.gapMinutes(ms(0), ms(200), [])).toBe(0);
  });

  it('the clock moved back: never a negative time, and never more than the span', () => {
    expect(G.gapMinutes(ms(100), ms(0), gaps)).toBe(0);
    expect(G.gapMinutes(ms(20), ms(30), gaps)).toBe(10);
    // Rows logged after the clock went back overlap the earlier ones.
    const back = G.findGaps([row(0), row(60), row(10), row(20), row(65)]);
    for (const g of back) expect(g.to).toBeGreaterThan(g.from);
  });
});
