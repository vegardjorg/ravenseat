// =============================================================
// stuckPiggyback.test.ts: the stuck sweep's throttled run on the back of other commands (JAM-9 1b,
// lib/stuckPiggyback.js): the throttle, the cheap fixes, heavy ones left for the pulse unless it stopped, the watchdog
// line, the off switch, and an error that is one line and never a throw.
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

  it('the pulse stopped: the watchdog line, and the heavy fix runs here', () => {
    const { calls, o } = rig({ heartbeat: ago(2 * 3_600_000) });
    const r = PB.run({ ...o, gather: () => unverified });
    expect(calls).toEqual([['gates', '--full', '--evidence', '--timeout-sec', '0']]);
    expect(r.lines[0]).toMatch(/^PULSE STOPPED: the pulse has not run for 2 h; this command ran the safe fixes itself\. Next: start the recurring check again/);
    expect(r.lines[1]).toMatch(/^STUCK SWEEP: fixed 1 \(unverified\)/);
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

  it('the board line: only when the pulse has stopped', () => {
    expect(PB.boardLine('/x', { now: NOW, read: () => ({ heartbeat: ago(2 * 3_600_000) }) })).toBe(
      'Pulse stopped: the pulse has not run for 2 h; start the recurring check again (ravenseat pulse-check)',
    );
    // No heartbeat yet (no full sweep has ever run) is not a stopped pulse.
    expect(PB.boardLine('/x', { now: NOW, read: () => ({}) })).toBe(null);
    expect(PB.boardLine('/x', { now: NOW, read: () => ({ heartbeat: ago(MIN) }) })).toBe(null);
    expect(PB.boardLine('/x', { now: NOW, read: () => { throw new Error('x'); } })).toBe(null);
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
