// =============================================================
// stuckPiggyback.test.ts: the stuck sweep's throttled run on the back of other commands (JAM-9 1b,
// lib/stuckPiggyback.js): the throttle, the cheap fixes, heavy ones left for the pulse unless it stopped, the off switch,
// and an error that is one line and never a throw. PULSE-SELF-1: the full sweep under the lock, and the board's line for
// a started loop that stopped.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PB = require('../../../../plugin/scripts/orchestrator/lib/stuckPiggyback.js') as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SW = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const NOW = Date.parse('2026-12-09T12:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

/** An in-memory memory file and deps that record. */
function rig(memory: Any = {}) {
  const store: Any = { memory };
  const calls: Any[] = [];
  const o = {
    // A folder that never exists (JAM-9d review): a gather without receiveClaims makes the piggyback read
    // <folder>/receive-claims itself, and '/data' could be a real one.
    folder: path.join(os.tmpdir(), `stuck-piggyback-none-${process.pid}`),
    env: {},
    now: NOW,
    read: () => store.memory,
    write: (_f: string, m: Any) => {
      store.memory = m;
      return true;
    },
    deps: {
      startRun: (command: string, args: string[]) => {
        calls.push([command, ...args]);
        return { id: 'run-1' };
      },
      log: () => undefined,
    },
  };
  return { store, calls, o };
}

const delivered = { deliveries: [{ id: 'A', status: 'DONE', mtimeMs: NOW - 30 * MIN }] };
const unverified = { base: { status: 'unverified', tip: 'abc1234' } };

describe('stuck piggyback', () => {
  it('runs the cheap fix, marks the throttle, and is quiet again within everyMin', () => {
    const { store, calls, o } = rig();
    const r = PB.run({ ...o, gather: () => delivered });
    expect(calls).toEqual([['receive', 'A']]);
    expect(r.lines).toEqual(['STUCK SWEEP: fixed 1 (delivered A).']);
    expect(store.memory.piggyback_at).toBe(new Date(NOW).toISOString());
    expect(Object.keys(store.memory.done)).toHaveLength(1);
    // Two minutes later: throttled, gather is not even called.
    let gathered = false;
    const again = PB.run({ ...o, now: NOW + 2 * MIN, gather: () => ((gathered = true), delivered) });
    expect(again).toMatchObject({ lines: [], ran: false });
    expect(gathered).toBe(false);
    expect(PB.due(store.memory, { now: NOW + 6 * MIN })).toBe(true);
  });

  it('a heavy fix is left for the pulse while the pulse is alive', () => {
    const { calls, o } = rig({ heartbeat: ago(10 * MIN) });
    const r = PB.run({ ...o, gather: () => unverified });
    expect(calls).toEqual([]);
    expect(r.lines).toEqual(['STUCK SWEEP: 1 stuck state(s) need a look (ravenseat pulse-check).']);
  });

  it('PULSE-SELF-1 criterion 1: a heartbeat 5 h old gives no PULSE STOPPED line, and the heavy fix still runs here', () => {
    const { calls, o } = rig({ heartbeat: ago(5 * HOUR) });
    expect(PB.run({ ...o, gather: () => unverified }).lines).toEqual(['STUCK SWEEP: fixed 1 (unverified).']);
    expect(calls).toEqual([['gates', '--full', '--evidence', '--timeout-sec', '0']]);
    expect(PB.run({ ...rig({ heartbeat: ago(5 * HOUR) }).o, gather: () => ({}) }).lines).toEqual([]);
  });

  it('nothing stuck: no line', () => {
    const { o } = rig();
    expect(PB.run({ ...o, gather: () => ({}) }).lines).toEqual([]);
  });

  it('QUEUE_STUCK_PIGGYBACK=off: nothing read, nothing run', () => {
    const { calls, o } = rig();
    const r = PB.run({ ...o, env: { QUEUE_STUCK_PIGGYBACK: 'off' }, gather: () => delivered });
    expect(r).toEqual({ lines: [], ran: false });
    expect(calls).toEqual([]);
  });

  it('an error is one line, never a throw, and the throttle is marked first', () => {
    const { store, o } = rig();
    const r = PB.run({ ...o, gather: () => { throw new Error('queue locked\nstack'); } });
    expect(r.lines).toEqual(['(stuck sweep: queue locked)']);
    expect(store.memory.piggyback_at).toBeTruthy();
  });

});

// PULSE-SELF-1: the board names a stopped pulse only for a loop somebody started (rescue on, pulse-check --until).
describe('the board line: a started loop that stopped', () => {
  const line = (heartbeat: string | undefined, loops: Any[], more: Any = {}) =>
    PB.boardLine('/x', { now: NOW, read: () => ({ heartbeat }), loops: () => loops, ...more });
  const loop = (more: Any = {}) => ({ started: ago(6 * HOUR), until: ago(-4 * HOUR), everyMin: 5, ...more });
  const STOPPED = 'Pulse stopped: the pulse has not run for 5 h; the next ravenseat orchestrator pulse does the check itself';

  it('no loop was started: no line, however old the heartbeat is', () => {
    expect(line(ago(5 * HOUR), [])).toBe(null);
  });

  it('a started loop whose pulse stopped is named, also after its end time; one that runs or ran to its end is not', () => {
    expect(line(ago(5 * HOUR), [loop()])).toBe(STOPPED);
    expect(line(ago(5 * HOUR), [loop({ until: ago(HOUR) })])).toBe(STOPPED);
    expect(line(ago(MIN), [loop()])).toBe(null);
    expect(line(ago(HOUR + 4 * MIN), [loop({ until: ago(HOUR) })])).toBe(null);
    expect(line(ago(5 * HOUR), [loop({ until: 'x' })])).toBe(STOPPED);
  });

  it('a loop that was started and never ticked counts from its start, not from an older heartbeat', () => {
    expect(line(undefined, [loop({ started: ago(3 * HOUR) })])).toMatch(/has not run for 3 h/);
    expect(line(ago(5 * HOUR), [loop({ started: ago(MIN) })])).toBe(null);
  });

  it('a loop with a longer interval than the setting is late only after twice its own', () => {
    expect(line(ago(3 * HOUR), [loop({ everyMin: 120 })])).toBe(null);
    expect(line(ago(5 * HOUR), [loop({ everyMin: 120 })])).toBe(STOPPED);
  });

  it('stuck.pulseStale off, or a file that cannot be read: no line', () => {
    expect(line(ago(5 * HOUR), [loop()], { cfg: { stuck: { pulseStale: false } } })).toBe(null);
    expect(line(ago(5 * HOUR), [], { loops: () => { throw new Error('x'); } })).toBe(null);
  });
});

// PULSE-SELF-1: the full sweep under the lock, for `orchestrator pulse` (beat) and pulse-check.
describe('the full sweep', () => {
  /** The rig with the arguments of a full sweep that always writes the heartbeat. */
  const pulse = (memory: Any = {}) => {
    const r = rig(memory);
    return { ...r, o: { ...r.o, beat: true, lock: null } };
  };

  it('writes the heartbeat and does the safe fix once', () => {
    const { store, calls, o } = pulse({ heartbeat: ago(5 * HOUR) });
    const r = PB.full({ ...o, gather: () => delivered });
    expect(calls).toEqual([['receive', 'A']]);
    expect(r.lines.concat(r.items).join('\n')).toMatch(/FIXED delivered A/);
    expect(store.memory.heartbeat).toBe(new Date(NOW).toISOString());
    PB.full({ ...o, now: NOW + MIN, gather: () => delivered });
    expect(calls).toHaveLength(1);
    expect(store.memory.heartbeat).toBe(new Date(NOW + MIN).toISOString());
  });

  it('nothing stuck: the heartbeat only with beat, or when the memory file is there', () => {
    const none = pulse();
    PB.full({ ...none.o, gather: () => ({}) });
    expect(none.store.memory.heartbeat).toBe(new Date(NOW).toISOString());
    const manual = pulse();
    PB.full({ ...manual.o, beat: false, gather: () => ({}) });
    expect(manual.store.memory).toEqual({});
  });

  it('two pulses at once: the second waits for the lock, gets it, and repeats no fix', () => {
    const { calls, o } = pulse();
    const first = { ...o, gather: () => delivered };
    // The lock waits up to 1500 ms: the first pulse ends inside that wait, and then the second goes through.
    const second = PB.full({ ...first, lock: { take: () => (PB.full(first), true), give: () => undefined } });
    expect(calls).toEqual([['receive', 'A']]);
    expect(second.acted).toEqual([]);
  });

  it('two pulses at once: a lock still held after the wait is said, and nothing is read or fixed', () => {
    const { store, calls, o } = pulse({ heartbeat: ago(5 * HOUR) });
    let gathered = false;
    const r = PB.full({ ...o, lock: { take: () => false, give: () => undefined }, gather: () => ((gathered = true), delivered) });
    expect(r.lines).toEqual(['(stuck sweep: another command holds stuck-sweep.json; skipped this pulse)']);
    expect([gathered, calls, store.memory.heartbeat]).toEqual([false, [], ago(5 * HOUR)]);
  });

  it('the sweep fails: the heartbeat is written, the earlier fixes are kept, and the line says what was not done', () => {
    const { store, o } = pulse({ done: { 'delivered:B:1': ago(MIN) } });
    let given = 0;
    const r = PB.full({ ...o, lock: { take: () => true, give: () => (given += 1) }, gather: () => { throw new Error('git broke\nstack'); } });
    expect(r.lines).toEqual(['(stuck sweep: git broke; the stuck states were not checked or fixed this pulse)']);
    expect(store.memory).toEqual({ done: { 'delivered:B:1': ago(MIN) }, heartbeat: new Date(NOW).toISOString() });
    expect(given).toBe(1);
  });

  it('a sweep over its time starts no more fixes, names them, and the next pulse does them', () => {
    const { store, calls, o } = pulse();
    let t = NOW;
    const two = { ...delivered, base: { status: 'unverified', tip: 'abc1234' } };
    const slow = { ...o.deps, startRun: (command: string, args: string[]) => ((t += 60_000), o.deps.startRun(command, args)) };
    const r = PB.full({ ...o, deps: slow, clock: () => t, gather: () => two });
    expect(calls).toEqual([['receive', 'A']]);
    expect(r.items.join('\n')).toMatch(/^STUCK unverified: .*\(not done: the sweep ran out of time, the next pulse does it\)/m);
    expect(store.memory.heartbeat).toBe(new Date(NOW).toISOString());
    PB.full({ ...o, now: NOW + MIN, gather: () => two });
    expect(calls.map((c) => c[0])).toEqual(['receive', 'gates']);
  });

  it('the pulse names each state left and its next command in one line, never pulse-check, and a second pulse prints no more', () => {
    const { o } = pulse();
    const two = { ...delivered, base: { status: 'unverified', tip: 'abc1234' } };
    const off = { stuck: { unverified: false } };
    const first = PB.pulseLines(PB.full({ ...o, cfg: off, gather: () => two }));
    expect(first).toEqual([
      expect.stringMatching(/^FIXED delivered A: /),
      expect.stringMatching(/^STUCK SWEEP: 1 stuck state\(s\) need a look: \(1\) unverified: .*\. Next: \S/),
    ]);
    const second = PB.pulseLines(PB.full({ ...o, cfg: off, now: NOW + MIN, gather: () => two }));
    expect(second).toEqual([expect.stringMatching(/^STUCK SWEEP: 2 stuck state\(s\) need a look: \(1\) .*; \(2\) /)]);
    expect([...first, ...second].join('\n')).not.toMatch(/pulse-check/);
    expect(PB.pulseLines({ items: [], lines: ['STUCK cancelledDep W: settled before the sweep acted.'] })).toEqual([]);
  });

  it('a memory that cannot be written is said', () => {
    const { o } = pulse();
    expect(PB.full({ ...o, write: () => false, gather: () => ({}) }).lines).toEqual([
      '(stuck sweep: stuck-sweep.json could not be written; the next pulse may repeat a fix)',
    ]);
  });
});

// JAM-9d: read-only commands never act; work already on main is never received; a busy lock skips the run.
describe('stuck piggyback (JAM-9d)', () => {
  it('a read-only run (show) reports the delivery but starts no receive, and leaves the acting throttle alone', () => {
    const { store, calls, o } = rig();
    const r = PB.run({ ...o, readOnly: true, gather: () => delivered });
    expect(calls).toEqual([]);
    expect(r.acted).toEqual([]);
    expect(r.lines.join(' ')).toMatch(/1 stuck state\(s\) need a look/);
    expect(store.memory.piggyback_at).toBeUndefined();
    expect(store.memory.report_at).toBe(new Date(NOW).toISOString());
    // The next acting command (fill) still runs and acts.
    PB.run({ ...o, now: NOW + MIN, gather: () => delivered });
    expect(calls).toEqual([['receive', 'A']]);
  });

  it('a delivery whose branch has no commits over the base gets a "set done?" line, never a receive', () => {
    const { calls, o } = rig();
    const r = PB.run({ ...o, gather: () => ({ deliveries: [{ id: 'A', status: 'DONE', mtimeMs: NOW - 30 * MIN, ahead: 0 }] }) });
    expect(calls).toEqual([]);
    expect(r.acted).toEqual([]);
    // ahead unknown (null) or > 0: the receive as before.
    PB.run({ ...o, now: NOW + 6 * MIN, gather: () => ({ deliveries: [{ id: 'B', status: 'DONE', mtimeMs: NOW - 30 * MIN, ahead: 2 }] }) });
    expect(calls).toEqual([['receive', 'B']]);
  });

  it('FR-62: a live receive claim (a foreground receive waiting for the lane) counts as received', () => {
    const { calls, o } = rig();
    const r = PB.run({ ...o, gather: () => ({ ...delivered, receiveClaims: ['A'] }) });
    expect(calls).toEqual([]);
    expect(r.acted).toEqual([]);
    // A claim of another id also takes the one receive per sweep (the receive lane is busy).
    const other = rig();
    const r2 = PB.run({ ...other.o, gather: () => ({ ...delivered, receiveClaims: ['B'] }) });
    expect(other.calls).toEqual([]);
    expect(r2.lines.join(' ')).toMatch(/need a look/);
  });

  it('FR-62: receiveClaimIds reads the live claims in <folder>/receive-claims and skips dead or broken ones', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jam9d-'));
    try {
      expect(SW.receiveClaimIds(dir)).toEqual([]);
      fs.mkdirSync(path.join(dir, 'receive-claims'));
      fs.writeFileSync(path.join(dir, 'receive-claims', 'p--A.json'), JSON.stringify({ pid: 101, id: 'A', started: null }));
      fs.writeFileSync(path.join(dir, 'receive-claims', 'p--B.json'), JSON.stringify({ pid: 202, id: 'B', started: null }));
      fs.writeFileSync(path.join(dir, 'receive-claims', 'p--C.json'), '{broken');
      expect(SW.receiveClaimIds(dir, { alive: (h: Any) => h.pid === 101 })).toEqual(['A']);
      // The piggyback reads them itself when gather does not give them.
      fs.writeFileSync(path.join(dir, 'receive-claims', 'p--A.json'), JSON.stringify({ pid: process.pid, id: 'A' }));
      const { calls, o } = rig();
      PB.run({ ...o, folder: dir, lock: null, gather: () => delivered });
      expect(calls).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('liveReceiveCount: runs and claims, one id counted once', () => {
    const runs = [{ running: true, command: 'receive', track: 'A', args: ['A'] }, { running: false, command: 'receive', track: 'B' }];
    expect(SW.liveReceiveCount(runs)).toBe(1);
    expect(SW.liveReceiveCount(runs, ['A'])).toBe(1);
    expect(SW.liveReceiveCount(runs, ['A', 'C'])).toBe(2);
    expect(SW.liveReceiveCount([], ['C'])).toBe(1);
  });

  it('a lock held by another run skips this run without reading the memory', () => {
    const { calls, o } = rig();
    let read = false;
    const r = PB.run({ ...o, read: () => ((read = true), {}), lock: { take: () => false, give: () => undefined }, gather: () => delivered });
    expect(r).toMatchObject({ lines: [], ran: false });
    expect(read).toBe(false);
    expect(calls).toEqual([]);
  });
});
