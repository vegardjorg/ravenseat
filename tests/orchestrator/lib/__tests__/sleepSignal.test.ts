// =============================================================
// sleepSignal.test.ts: the sleep rows of the time log (plugin/scripts/orchestrator/lib/sleepSignal.js).
//
// Proves with a fake clock and an injected system record that a late timer writes a row only for the part the system
// says was sleep, and that a timer a busy machine delayed writes none. No process is started.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
type Any = any;
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const { sleepSignal } = require(`${LIB}/sleepSignal.js`) as Any;
const { findGaps } = require(`${LIB}/timeGaps.js`) as Any;
const { osSleeps } = require(`${LIB}/sleepGap.js`) as Any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const MIN = 60_000;
const T0 = Date.parse('2026-12-22T04:00:00Z');
const at = (min: number) => T0 + min * MIN;
const iso = (min: number) => new Date(at(min)).toISOString();
const sleep = (from: number, to: number, more: Any = {}) => ({ start: at(from), end: at(to), ...more });

/** A watcher on a fake clock (minutes after T0) that starts at its first tick; `record` is what the system answers. */
function watcher(record: (from: number) => Any[] | null) {
  let now = 0;
  let beat: (() => void) | null = null;
  const w = {
    rows: [] as Any[],
    reads: 0,
    tick(min: number) {
      now = at(min);
      beat ??= sleepSignal({
        now: () => now,
        append: (row: Any) => w.rows.push(row),
        sleeps: ({ from }: { from: number }) => {
          w.reads++;
          return record(from);
        },
      }) as () => void;
      beat();
    },
  };
  return w;
}
const spans = (rows: Any[]) => rows.map((r) => [(Date.parse(r.from) - T0) / MIN, (Date.parse(r.to) - T0) / MIN]);

describe('sleepSignal', () => {
  it('a late timer and a sleep in the system record: one row with that stretch, however many beats follow', () => {
    const w = watcher(() => [sleep(32, 134)]);
    for (const m of [31.5, 134.5, 135, 135.5, 136, 140]) w.tick(m);
    expect(w.rows).toEqual([{ schema_v: 1, time: iso(134.5), event: 'sleep', from: iso(32), to: iso(134) }]);
    expect(w.reads).toBe(1);
  });

  it('a timer delayed by a busy machine never counts as sleep', () => {
    // The system knows of no sleep; it cannot be asked; the only sleep was before the delay.
    for (const record of [() => [], () => null, () => [sleep(-120, -60)]]) {
      const w = watcher(record);
      for (const m of [0.5, 60, 60.5, 61, 61.5]) w.tick(m);
      expect(w.reads).toBeGreaterThan(0);
      expect(w.rows).toEqual([]);
    }
  });

  it('a screen that was off on a busy machine (standby without sleep) is no sleep', () => {
    const event = (id: number, min: number, slept?: boolean) =>
      `<Event><System><EventID>${id}</EventID><TimeCreated SystemTime='${iso(min)}'/></System><EventData>` +
      `${slept === undefined ? '' : `<Data Name='SleepEntered'>${slept}</Data>`}</EventData></Event>`;
    const read = (slept: boolean) => (from: number) =>
      osSleeps({ from, platform: 'win32', exec: () => event(506, 5) + event(507, 55, slept) });
    const awake = watcher(read(false));
    const asleep = watcher(read(true));
    for (const m of [5, 56, 56.5, 57]) [awake, asleep].forEach((w) => w.tick(m));
    expect(awake.rows).toEqual([]);
    expect(spans(asleep.rows)).toEqual([[5, 55]]);
  });

  it('a timer that is on time never asks the system', () => {
    const w = watcher(() => [sleep(0, 100)]);
    for (let m = 0.5; m < 20; m += 0.5) w.tick(m);
    w.tick(23); // 3.5 minutes late: below the limit
    expect([w.reads, w.rows.length]).toEqual([0, 0]);
  });

  it('only the part inside the late stretch counts, and never more than the time slept', () => {
    // It still ran at 35, three minutes after the system noted the start.
    const cut = watcher(() => [sleep(32, 134)]);
    for (const m of [35, 134.5]) cut.tick(m);
    expect(spans(cut.rows)).toEqual([[35, 134]]);
    const short = watcher(() => [sleep(32, 134, { maxMs: 40 * MIN })]);
    for (const m of [31.5, 134.5]) short.tick(m);
    expect(spans(short.rows)).toEqual([[32, 72]]);
  });

  it('a wake the system logs a moment later is found at a later beat, then the reading stops', () => {
    let logged = false;
    const w = watcher(() => (logged ? [sleep(32, 134)] : [{ start: at(32), open: true }]));
    for (const m of [31.5, 134.5]) w.tick(m);
    expect(w.rows).toEqual([]);
    logged = true;
    for (const m of [135, 135.5, 136]) w.tick(m);
    expect(spans(w.rows)).toEqual([[32, 134]]);
    expect(w.reads).toBe(2);
  });

  it('two sleeps in one late stretch, the last one logged later: a row for each, none twice', () => {
    let logged = false;
    const w = watcher(() => [sleep(10, 40), logged ? sleep(42, 90) : { start: at(42), open: true }]);
    for (const m of [9.5, 90.5]) w.tick(m);
    logged = true;
    for (const m of [91, 91.5, 92]) w.tick(m);
    expect(spans(w.rows)).toEqual([[10, 40], [42, 90]]);
  });

  it('a clock that went back starts over', () => {
    const w = watcher(() => [sleep(0, 100)]);
    for (const m of [100, 10, 10.5, 11]) w.tick(m);
    expect(w.rows).toEqual([]);
  });

  it('two watchers that see the same sleep give one gap, also inside a running agent', () => {
    const board = watcher(() => [sleep(32, 134)]);
    const wait = watcher(() => [sleep(32, 134)]);
    for (const m of [32.2, 134.1]) board.tick(m);
    for (const m of [32.4, 134.6]) wait.tick(m);
    const agent = [{ time: iso(18), event: 'start', agent_id: 'a1' }, { time: iso(150), event: 'done', agent_id: 'a1' }];
    expect([board.rows.length, wait.rows.length]).toEqual([1, 1]);
    expect(findGaps([...agent, ...board.rows, ...wait.rows])).toEqual([{ from: at(32.2), to: at(134) }]);
    expect(findGaps(agent)).toEqual([]);
  });
});
