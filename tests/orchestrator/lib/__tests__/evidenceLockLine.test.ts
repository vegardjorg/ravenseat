// =============================================================
// evidenceLockLine.test.ts: the line for a project's evidence lock (EVLOCK-FAIR-1, owner 14.12).
//
// Seen 14.12: a merge's gate waited for the evidence lock; when the holder let go, a receive that started later took it
// first (whoever polled first won) while the merge held the merge lock, and the pulse said "0 waiting".
// Locks: a merge's gate goes first in the lock's line, then the others by arrival; a receive that asks after a merge
// does not get the lock first, and takes it once the merge is gone; a dead waiter's ticket blocks nothing. The GATE
// QUEUE line names each lock waiter (task, kind, wait time) and the holder; the STUCK line of a quiet run that waits
// for the lock names the lock and its holder; the heartbeat line says how long, who holds it and the place in line.
// Unit level: temp folders only, no process is started.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const GQ = require('../../../../plugin/scripts/orchestrator/lib/gateQueue.js');
const V = require('../../../../plugin/scripts/orchestrator/lib/gateQueueView.js');
const SW = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
function lockRoot() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'evlock-line-'));
  roots.push(r);
  return path.join(r, 'gate-evidence.json.lock');
}

const NOW = Date.now();
const MIN = 60_000;
const alive = () => true;

/** A waiter's ticket in the lock's line, as acquireWait writes it (merge: the merge-first ticket of a merge's gate). */
function ticket(root: string, t: { pid: number; arrivedMs: number; merge?: boolean; track: string }) {
  const order = GQ.evidenceLockOrder({ merge: t.merge === true });
  const file = GQ.joinLine(
    root,
    {
      project: 'demo',
      kind: 'quick',
      track: t.track,
      ...(t.merge ? { merge: true } : {}),
      class: order.cls,
      pid: t.pid,
      arrived: new Date(t.arrivedMs).toISOString(),
      prio: order.prio,
    },
    { now: NOW },
  );
  expect(file).toBeTruthy();
  return file as string;
}

function holdLock(root: string, pid: number, track: string) {
  const r = GQ.tryAcquire({ root, slots: 1, who: { project: 'demo', kind: 'quick', track }, pid, alive });
  expect(r.ok).toBe(true);
  return r.slot;
}

describe('the order of the evidence lock line', () => {
  it('a merge goes first, then the others by arrival', () => {
    const tickets = [
      { pid: 3, class: 'receive', prio: 'fifo', arrived: new Date(NOW - 9 * MIN).toISOString() },
      { pid: 2, class: 'receive', prio: 'fifo', arrived: new Date(NOW - 12 * MIN).toISOString() },
      { pid: 1, class: 'base', prio: 'merge-first', arrived: new Date(NOW - 1 * MIN).toISOString(), merge: true },
      { pid: 4, class: 'receive', prio: 'fifo', arrived: new Date(NOW - 2 * MIN).toISOString() },
    ];
    const agingMs = GQ.evidenceLockOrder({}).agingMs;
    expect(GQ.orderWaiters(tickets, { now: NOW, agingMs }).map((t: { pid: number }) => t.pid)).toEqual([1, 2, 3, 4]);
    expect(GQ.evidenceLockOrder({ merge: true })).toMatchObject({ prio: 'merge-first', cls: 'base' });
    expect(GQ.evidenceLockOrder({ merge: false })).toMatchObject({ prio: 'fifo' });
  });
});

describe('a receive that asks after a merge (14.12: TIDY-LOCK-1 took the lock ahead of GIT-SYNC-1)', () => {
  it('before (no order): the receive took the lock as soon as it was free, ahead of the waiting merge', async () => {
    const root = lockRoot();
    ticket(root, { pid: 200, arrivedMs: NOW - 14 * MIN, merge: true, track: 'GIT-SYNC-1' });
    const r = await GQ.acquireWait({ root, slots: 1, who: { kind: 'quick', track: 'TIDY-LOCK-1' }, pid: 300, alive, now: () => NOW, sleep: async () => {} });
    expect(r.slot).toBeTruthy();
    GQ.release(r.slot);
  });

  it('now: the receive does not get the lock while the merge waits, and takes it once the merge is through', async () => {
    const root = lockRoot();
    const holder = holdLock(root, 100, 'HOLDER');
    const merge = ticket(root, { pid: 200, arrivedMs: NOW - 14 * MIN, merge: true, track: 'GIT-SYNC-1' });
    let now = NOW;
    let polls = 0;
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who: { project: 'demo', kind: 'quick', track: 'TIDY-LOCK-1' },
      order: GQ.evidenceLockOrder({ merge: false }),
      pid: 300,
      alive,
      now: () => now,
      pollMs: 250,
      sleep: async (ms: number) => {
        now += ms;
        polls++;
        if (polls === 1) GQ.release(holder); // the holder lets go: the lock is free
        if (polls === 5) GQ.leaveLine(merge); // the merge took its turn and left the line
        if (polls < 5) expect(fs.existsSync(path.join(root, 'slot-0'))).toBe(false); // nobody took it meanwhile
      },
    });
    expect(polls).toBe(5);
    expect(r.slot).toBeTruthy();
    expect(r.slot.holder.pid).toBe(300);
    GQ.release(r.slot);
  });

  it('a merge that arrives after a waiting receive still goes first', async () => {
    const root = lockRoot();
    ticket(root, { pid: 300, arrivedMs: NOW - 20 * MIN, track: 'TIDY-LOCK-1' });
    let polls = 0;
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who: { project: 'demo', kind: 'quick', track: 'GIT-SYNC-1', merge: true },
      order: GQ.evidenceLockOrder({ merge: true }),
      pid: 200,
      alive,
      now: () => NOW,
      sleep: async () => {
        polls++;
      },
    });
    expect(polls).toBe(0);
    expect(r.slot.holder).toMatchObject({ pid: 200, merge: true });
    GQ.release(r.slot);
  });

  it("a dead merge's ticket blocks nothing", async () => {
    const root = lockRoot();
    ticket(root, { pid: 200, arrivedMs: NOW - MIN, merge: true, track: 'GIT-SYNC-1' });
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who: { kind: 'quick', track: 'TIDY-LOCK-1' },
      order: GQ.evidenceLockOrder({ merge: false }),
      pid: 300,
      alive: (p: number) => p !== 200,
      now: () => NOW,
      sleep: async () => {
        throw new Error('it should not wait');
      },
    });
    expect(r.slot).toBeTruthy();
    GQ.release(r.slot);
  });
});

describe('the GATE QUEUE line shows the lock waiters', () => {
  it('names the holder and each waiter with task, kind and wait time; before, it showed nothing', () => {
    const root = lockRoot();
    const slots = path.join(path.dirname(root), 'slots');
    const setup = GQ.setupFrom({}, { QUEUE_GATE_QUEUE_DIR: slots });
    const holder = holdLock(root, process.pid, 'TIDY-LOCK-0');
    ticket(root, { pid: process.pid, arrivedMs: Date.now() - 14 * MIN, merge: true, track: 'GIT-SYNC-1' });
    // Before: the slot lanes only, and nothing held there, so no line at all ("0 waiting" while a merge waited).
    expect(V.pulseLine(GQ.machineSnapshot(setup, V.snapshot), { slots: setup.slots })).toBeNull();
    const line = V.pulseLine(GQ.machineSnapshot(setup, V.snapshot, { evidenceLock: root }), { slots: setup.slots });
    expect(line).toMatch(/^GATE QUEUE: no slot held \(1 at a time\); 0 waiting; evidence lock: held by quick gates of demo \(TIDY-LOCK-0\), pid \d+, 0 min;/);
    expect(line).toMatch(/1 waiting for it \(1\. merge quick gates of demo \(GIT-SYNC-1\), pid \d+, 14 min\)\.$/);
    GQ.release(holder);
  });

  it('a lock with nobody waiting adds nothing', () => {
    expect(V.lockText({ holders: [{ pid: 1, kind: 'quick', project: 'demo' }], waiters: [] })).toBeNull();
    expect(V.pulseLine({ holders: [], waiters: [], lock: { holders: [], waiters: [] } }, { slots: 1 })).toBeNull();
  });
});

describe('the STUCK line of a run that waits for the lock', () => {
  const lock = {
    holders: [{ pid: 4242, kind: 'quick', project: 'demo', track: 'TIDY-LOCK-1' }],
    waiters: [{ position: 1, pid: 35644, kind: 'quick', project: 'demo', track: 'GIT-SYNC-1', merge: true, waitMin: 24 }],
  };
  it('names the lock and its holder', () => {
    const items = SW.detect({
      now: NOW,
      runs: [{ id: 'merge-abc', running: true, quietMs: 24 * MIN, ageMs: 30 * MIN, command: 'merge', what: 'ravenseat merge GIT-SYNC-1', track: 'GIT-SYNC-1' }],
      gate: { holders: [], waiters: [], lock },
    }).filter((x: { state: string }) => x.state === 'stuckRun');
    expect(items).toHaveLength(1);
    expect(items[0].text).toMatch(/no output for 24 min; it waits for the evidence lock of this project \(held by quick gates of demo \(TIDY-LOCK-1\), pid 4242; place 1 in line\)$/);
  });

  it('a run that does not wait for the lock keeps the plain line', () => {
    expect(V.lockWaitText(lock, 'OTHER-1')).toBeNull();
    expect(V.lockWaitText(undefined, 'GIT-SYNC-1')).toBeNull();
  });
});

describe('the heartbeat while a run waits for the lock', () => {
  it('says how long, who holds it and the place in line', () => {
    expect(GQ.lockBeatLine({ waitedMs: 3 * MIN, holders: [{ pid: 7, kind: 'quick', track: 'A-1' }], merge: true, position: 1 })).toBe(
      'EVIDENCE LOCK: still waiting after 3 min, held by quick gates of A-1, pid 7; place 1 in line; a merge gate goes first once the holder is done.',
    );
    expect(GQ.lockBeatLine({ waitedMs: MIN, holders: [], position: 2, ahead: 1 })).toBe(
      'EVIDENCE LOCK: still waiting after 1 min, free, next to be taken by a run ahead in line; place 2 in line (1 ahead).',
    );
  });

  it("goes to the wait-mode run's output file beside its credit file", () => {
    expect(GQ.waitRunOutFile({ [GQ.WAIT_CREDIT_ENV]: path.join('runs', 'merge-abc.wait') })).toBe(path.join('runs', 'merge-abc.out'));
    expect(GQ.waitRunOutFile({})).toBeNull();
  });
});
