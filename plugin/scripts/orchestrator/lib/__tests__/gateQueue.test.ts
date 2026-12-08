// =============================================================
// gateQueue.test.ts: the shared queue for heavy gate runs (lib/gateQueue.js).
//
// Locks: a free slot is taken, a held one is not; a slot whose process is dead or that is older than 3 hours is taken over;
// a light run or a run without history does not queue; the time budget is counted from when the check starts, not from
// when it began to wait; a waiter says once who it waits for; a queue that cannot be used fails open.
// Every test has its own temp root, so it shares nothing with the machine's real queue or with other test files.
// The two-process flow is in __tests__/gateQueueFlow.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const GQ = require('../gateQueue.js');

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
function rootDir() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-queue-unit-'));
  roots.push(r);
  return path.join(r, 'q');
}

const NOW = Date.parse('2026-11-06T12:00:00Z');
const SETUP = { enabled: true, slots: 1, heavyAfterSec: 120, root: 'x' };
const who = { project: 'demo', kind: 'quick', track: 'A' };
const alive = () => true;
const dead = () => false;

function holdSlot(root: string, holder: Record<string, unknown>, i = 0) {
  const dir = path.join(root, `slot-${i}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'holder.json'), JSON.stringify(holder));
  return dir;
}

describe('settings', () => {
  it('has the agreed defaults', () => {
    const s = GQ.setupFrom({}, {});
    expect(s).toMatchObject({ enabled: true, slots: 1, heavyAfterSec: 120 });
    expect(s.root).toContain(os.tmpdir());
    expect(s.root).toContain('ravenseat-gate-queue');
  });

  it('takes the config, and invalid values give the defaults', () => {
    expect(GQ.setupFrom({ gateQueue: { enabled: false, slots: 3, heavyAfterSec: 10 } }, {})).toMatchObject({ enabled: false, slots: 3, heavyAfterSec: 10 });
    expect(GQ.setupFrom({ gateQueue: { slots: 0, heavyAfterSec: 'x' } }, {})).toMatchObject({ slots: 1, heavyAfterSec: 120 });
  });

  it('lets the environment override enabled and the root', () => {
    expect(GQ.setupFrom({}, { QUEUE_GATE_QUEUE: 'off' }).enabled).toBe(false);
    expect(GQ.setupFrom({ gateQueue: { enabled: false } }, { QUEUE_GATE_QUEUE: 'on' }).enabled).toBe(true);
    expect(GQ.setupFrom({}, { QUEUE_GATE_QUEUE_DIR: 'C:/own' }).root).toBe('C:/own');
  });
});

describe('light or heavy', () => {
  const row = (kind: string, sec: number) => JSON.stringify({ event: 'gate', kind, duration_s: sec });

  it('reads the newest row of the same kind', () => {
    const text = [row('quick', 500), row('full', 900), row('quick', 40), row('full', 700), '{"event":"agent"}', 'not json'].join('\n');
    expect(GQ.lastDurationSec(text, 'quick')).toBe(40);
    expect(GQ.lastDurationSec(text, 'full')).toBe(700);
  });

  it('has no duration without history', () => {
    expect(GQ.lastDurationSec(null, 'quick')).toBe(null);
    expect(GQ.lastDurationSec(row('full', 900), 'quick')).toBe(null);
  });

  it('needs a slot from heavyAfterSec, and a light check or one without history runs without the queue', () => {
    expect(GQ.needsSlot({ setup: SETUP, kind: 'quick', lastSec: 120 })).toBe(true);
    expect(GQ.needsSlot({ setup: SETUP, kind: 'full', lastSec: 900 })).toBe(true);
    expect(GQ.needsSlot({ setup: SETUP, kind: 'quick', lastSec: 119 })).toBe(false);
    expect(GQ.needsSlot({ setup: SETUP, kind: 'quick', lastSec: null })).toBe(false);
  });

  it('never queues when off or for another kind', () => {
    expect(GQ.needsSlot({ setup: { ...SETUP, enabled: false }, kind: 'full', lastSec: 900 })).toBe(false);
    expect(GQ.needsSlot({ setup: SETUP, kind: 'precheck', lastSec: 900 })).toBe(false);
  });
});

describe('the time budget', () => {
  it('runs from the start it is given (gates.mjs gives when the run was asked for, so a wait counts: GQ-1)', () => {
    expect(GQ.budgetDeadline(NOW, 60)).toBe(NOW + 60_000);
  });

  it('has no deadline without a budget', () => {
    expect(GQ.budgetDeadline(NOW, 0)).toBe(null);
    expect(GQ.budgetDeadline(NOW, Number.NaN)).toBe(null);
  });
});

describe('stale slots', () => {
  const held = { pid: 42, started: new Date(NOW - 60_000).toISOString() };

  it('is held while the process lives and is young', () => {
    expect(GQ.staleReason(held, { now: NOW, alive })).toBe(null);
  });

  it('is stale when the process is gone', () => {
    expect(GQ.staleReason(held, { now: NOW, alive: dead })).toMatch(/42 is gone/);
  });

  it('is stale after 3 hours even when the pid lives (a pid can be reused)', () => {
    const justUnder = { pid: 42, started: new Date(NOW - 3 * 3_600_000 + 1000).toISOString() };
    const over = { pid: 42, started: new Date(NOW - 3 * 3_600_000 - 1000).toISOString() };
    expect(GQ.staleReason(justUnder, { now: NOW, alive })).toBe(null);
    expect(GQ.staleReason(over, { now: NOW, alive })).toMatch(/3 hours/);
  });

  it('gives a slot without a holder file a minute to be written', () => {
    expect(GQ.staleReason(null, { now: NOW, mtimeMs: NOW - 5000 })).toBe(null);
    expect(GQ.staleReason(null, { now: NOW, mtimeMs: NOW - 120_000 })).toMatch(/no readable holder/);
  });
});

describe('tryAcquire and release', () => {
  it('takes a free slot and records who holds it', () => {
    const root = rootDir();
    const r = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
    expect(r.ok).toBe(true);
    const holder = JSON.parse(fs.readFileSync(path.join(root, 'slot-0', 'holder.json'), 'utf8'));
    expect(holder).toMatchObject({ pid: 7, project: 'demo', kind: 'quick', track: 'A', started: new Date(NOW).toISOString() });
  });

  it('refuses when the slot is held, and names the holder', () => {
    const root = rootDir();
    expect(GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive }).ok).toBe(true);
    const r = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 8, alive });
    expect(r.ok).toBe(false);
    expect(r.holders).toHaveLength(1);
    expect(r.holders[0].pid).toBe(7);
  });

  it('uses the next slot when there are more', () => {
    const root = rootDir();
    expect(GQ.tryAcquire({ root, slots: 2, who, now: NOW, pid: 7, alive }).ok).toBe(true);
    const second = GQ.tryAcquire({ root, slots: 2, who, now: NOW, pid: 8, alive });
    expect(second.ok).toBe(true);
    expect(second.slot.dir).toMatch(/slot-1$/);
    expect(GQ.tryAcquire({ root, slots: 2, who, now: NOW, pid: 9, alive }).ok).toBe(false);
  });

  it('takes over a slot whose process is dead', () => {
    const root = rootDir();
    holdSlot(root, { pid: 111, started: new Date(NOW - 1000).toISOString() });
    const r = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive: (p: number) => p !== 111 });
    expect(r.ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'slot-0', 'holder.json'), 'utf8')).pid).toBe(7);
    // Nothing is left beside the slot.
    expect(fs.readdirSync(root)).toEqual(['slot-0']);
  });

  it('takes over a slot older than 3 hours, even with a living pid', () => {
    const root = rootDir();
    holdSlot(root, { pid: 111, started: new Date(NOW - 4 * 3_600_000).toISOString() });
    expect(GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive }).ok).toBe(true);
  });

  it('treats a holder with its own pid as a leftover (a reused pid)', () => {
    const root = rootDir();
    holdSlot(root, { pid: 7, started: new Date(NOW - 1000).toISOString() });
    expect(GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive }).ok).toBe(true);
  });

  it('does not take away a slot that changed after it was judged stale', () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 111, started: new Date(NOW).toISOString() });
    const seenBefore = { text: 'something else', holder: null, mtimeMs: NOW };
    expect(GQ.takeOver(dir, seenBefore, { pid: 7, now: NOW })).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'holder.json'), 'utf8')).pid).toBe(111);
  });

  it('frees the slot on release, and the next one gets it', () => {
    const root = rootDir();
    const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
    expect(GQ.release(a.slot)).toBe(true);
    expect(GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 8, alive }).ok).toBe(true);
  });

  it('never releases a slot someone else took over', () => {
    const root = rootDir();
    const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
    fs.rmSync(a.slot.dir, { recursive: true });
    const b = GQ.tryAcquire({ root, slots: 1, who, now: NOW + 5, pid: 8, alive });
    expect(GQ.release(a.slot)).toBe(false);
    expect(fs.existsSync(b.slot.dir)).toBe(true);
  });

  it('release never throws on a slot that is gone, or on none', () => {
    expect(GQ.release(null)).toBe(false);
    expect(GQ.release({ dir: path.join(rootDir(), 'nothing'), holder: { pid: 1, started: 'x' } })).toBe(false);
  });
});

describe('acquireWait', () => {
  it('returns at once on a free slot', async () => {
    let waited = 0;
    const r = await GQ.acquireWait({ root: rootDir(), slots: 1, who, onWait: () => waited++, sleep: async () => {}, alive });
    expect(r.slot).toBeTruthy();
    expect(r.failedOpen).toBe(false);
    expect(waited).toBe(0);
  });

  it('polls every 3 seconds, says once who it waits for, and counts the wait', async () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 111, kind: 'full', project: 'other', started: new Date().toISOString() });
    let now = NOW;
    const pauses: number[] = [];
    const lines: unknown[][] = [];
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who,
      pid: 7,
      alive,
      now: () => now,
      onWait: (h: unknown[]) => lines.push(h),
      sleep: async (ms: number) => {
        pauses.push(ms);
        now += ms;
        if (pauses.length === 3) fs.rmSync(dir, { recursive: true });
      },
    });
    expect(r.slot).toBeTruthy();
    expect(pauses).toEqual([3000, 3000, 3000]);
    expect(lines).toHaveLength(1);
    expect(r.waitSec).toBe(9);
  });

  it('fails open when the queue folder cannot be made', async () => {
    const parent = rootDir();
    fs.mkdirSync(path.dirname(parent), { recursive: true });
    fs.writeFileSync(parent, 'a file where the folder should be');
    const r = await GQ.acquireWait({ root: path.join(parent, 'q'), slots: 1, who, sleep: async () => {}, alive });
    expect(r.slot).toBe(null);
    expect(r.failedOpen).toBe(true);
  });
});

describe('the wait line', () => {
  it('says who it waits for and that the wait counts against the budget and has an end', () => {
    const line = GQ.waitLine([{ pid: 12, kind: 'full', project: 'demo', track: 'B', started: new Date(NOW - 300_000).toISOString() }], { now: NOW, slots: 1 });
    expect(line).toContain('GATE QUEUE');
    expect(line).toContain('full gates of demo (B), pid 12, running for 5 min');
    expect(line).toContain('counts against the time budget');
    expect(line).toContain('gateQueue.maxWaitMin');
    expect(line).not.toContain('STUCK');
  });
});

// ---- GQ-1: no single run freezes the queue ----
describe('GQ-1 settings', () => {
  it('maxWaitMin 30 and stuckMin 20 by default; the config wins, invalid values give the default, 0 is off', () => {
    expect(GQ.setupFrom({}, {})).toMatchObject({ maxWaitMin: 30, stuckMin: 20 });
    expect(GQ.setupFrom({ gateQueue: { maxWaitMin: 5, stuckMin: 0 } }, {})).toMatchObject({ maxWaitMin: 5, stuckMin: 0 });
    expect(GQ.setupFrom({ gateQueue: { maxWaitMin: -1, stuckMin: 'x' } }, {})).toMatchObject({ maxWaitMin: 30, stuckMin: 20 });
  });

  it('a holder declares stuckSec (stuckMin 0: none), beside the heartbeat fields', () => {
    expect(GQ.beatFields({ staleMin: 5, stuckMin: 20 })).toEqual({ beatSec: 30, staleSec: 300, stuckSec: 1200 });
    expect(GQ.beatFields({ staleMin: 0, stuckMin: 20 })).toEqual({ stuckSec: 1200 });
    expect(GQ.beatFields({ staleMin: 5, stuckMin: 0 })).toEqual({ beatSec: 30, staleSec: 300 });
  });
});

describe('GQ-1 item 1: every wait has an end', () => {
  it('gives up at the deadline, with who held the slot, never with a slot', async () => {
    const root = rootDir();
    holdSlot(root, { pid: 111, kind: 'full', project: 'other', track: 'X', started: new Date(NOW).toISOString() });
    let now = NOW;
    const r = await GQ.acquireWait({ root, slots: 1, who, pid: 7, alive, now: () => now, deadline: NOW + 10_000, sleep: async (ms: number) => void (now += ms) });
    expect(r).toMatchObject({ slot: null, gaveUp: true, failedOpen: false });
    expect(r.waitSec).toBe(10);
    expect(r.holders.map((h: { pid: number }) => h.pid)).toEqual([111]);
  });

  it('the evidence lock (no order) gives up the same way', async () => {
    const root = rootDir();
    holdSlot(root, { pid: 111, started: new Date(NOW).toISOString() });
    let now = NOW;
    const r = await GQ.acquireWait({ root, slots: 1, who, pid: 7, alive, now: () => now, pollMs: 250, deadline: NOW + 1000, sleep: async (ms: number) => void (now += ms) });
    expect(r.gaveUp).toBe(true);
  });

  it('a free slot at once is taken even with a deadline in the past', async () => {
    const r = await GQ.acquireWait({ root: rootDir(), slots: 1, who, alive, deadline: 0, sleep: async () => {} });
    expect(r.slot).toBeTruthy();
    expect(r.gaveUp).toBe(false);
  });

  it('the give-up line is NOT COMPLETED, never red, and names the holder', () => {
    const line = GQ.giveUpLine({ what: 'a gate queue slot', holders: [{ pid: 9, track: 'PERM-3', project: 'demo' }], waitSec: 1800, because: 'x' });
    expect(line).toMatch(/^NOT COMPLETED: waited 30 min for a gate queue slot, held by PERM-3 of demo, pid 9; x\./);
    expect(line).toContain('neither green nor red (exit 3)');
    expect(line).not.toMatch(/\bRED\b/);
  });
});

describe('GQ-1 item 4: the slot count is read again', () => {
  it('a waiter started with 1 slot takes slot 2 once the config says 2', async () => {
    const root = rootDir();
    holdSlot(root, { pid: 111, started: new Date().toISOString() });
    const cfgFile = path.join(path.dirname(root), 'queue.config.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ gateQueue: { slots: 1 } }));
    const slotsNow = GQ.slotsReader(cfgFile, 1);
    let polls = 0;
    const r = await GQ.acquireWait({
      root,
      slots: slotsNow,
      who,
      pid: 7,
      alive,
      order: { cls: 'track', agingMs: 600_000 },
      sleep: async () => {
        polls++;
        if (polls === 2) {
          fs.writeFileSync(cfgFile, JSON.stringify({ gateQueue: { slots: 2 } }));
          const t = Date.now() / 1000 + 5;
          fs.utimesSync(cfgFile, t, t); // a new mtime even on a coarse clock
        }
        if (polls > 10) throw new Error('never took the second slot');
      },
    });
    expect(r.slot?.dir).toBe(path.join(root, 'slot-1'));
  });

  it('keeps the count at the start when the file has no valid value or cannot be read', () => {
    const dir = path.dirname(rootDir());
    const file = path.join(dir, 'c.json');
    fs.writeFileSync(file, '﻿{"gateQueue":{"slots":0}}');
    expect(GQ.slotsReader(file, 3)()).toBe(3);
    expect(GQ.slotsReader(path.join(dir, 'missing.json'), 2)()).toBe(2);
    fs.writeFileSync(file, '﻿{"gateQueue":{"slots":4}}');
    expect(GQ.slotsReader(file, 1)()).toBe(4);
  });
});

describe('GQ-1 item 3: a holder alive but without progress is STUCK', () => {
  const MINUTE = 60_000;
  const holder = { pid: 42, stuckSec: 20 * 60, started: new Date(NOW - 60 * MINUTE).toISOString() };

  it('silent past its stuckSec: named with pid and command; output, a new command or child CPU is progress', () => {
    const silent = { command: 'npx vitest run', commandAt: new Date(NOW - 40 * MINUTE).toISOString(), outputAt: new Date(NOW - 25 * MINUTE).toISOString() };
    expect(GQ.stuckReason(holder, silent, { now: NOW })).toMatch(/^STUCK: pid 42 is alive but has had no output and no child CPU for 25 min, command: npx vitest run$/);
    expect(GQ.stuckReason(holder, { ...silent, outputAt: new Date(NOW - 5 * MINUTE).toISOString() }, { now: NOW })).toBe(null);
    expect(GQ.stuckReason(holder, { ...silent, cpuAt: new Date(NOW - 5 * MINUTE).toISOString() }, { now: NOW })).toBe(null);
    expect(GQ.stuckReason(holder, null, { now: NOW })).toMatch(/STUCK: pid 42 .* 60 min$/);
  });

  it('a holder without stuckSec (older Ravenseat, stuckMin 0) is never STUCK', () => {
    expect(GQ.stuckReason({ pid: 42, started: new Date(NOW - 600 * MINUTE).toISOString() }, null, { now: NOW })).toBe(null);
  });

  it('the wait line names a stuck holder and says nothing is stopped; the waiter says it again when a holder turns stuck', async () => {
    const root = rootDir();
    const dir = holdSlot(root, { ...holder, started: new Date(Date.now() - 60 * MINUTE).toISOString(), kind: 'quick', project: 'demo' });
    const fresh = new Date().toISOString();
    fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({ command: 'npm test', commandAt: fresh, outputAt: fresh }));
    const lines: string[] = [];
    let polls = 0;
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who,
      pid: 7,
      alive,
      onWait: (h: object[]) => lines.push(GQ.waitLine(h, { slots: 1 })),
      deadline: Date.now() + 60_000,
      sleep: async () => {
        polls++;
        // Fresh output first, then the holder goes silent for 21 minutes.
        const at = polls === 1 ? Date.now() : Date.now() - 21 * MINUTE;
        fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({ command: 'npm test', commandAt: new Date(at).toISOString(), outputAt: new Date(at).toISOString() }));
        if (polls === 4) fs.rmSync(dir, { recursive: true });
      },
    });
    expect(r.slot).toBeTruthy();
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.at(-1)).toMatch(/STUCK: pid 42 .* 21 min, command: npm test \(nothing is stopped automatically/);
  });

  it('startProgress notes command and output in the held slot, CPU growth while silent, and stops writing once the slot is not its own', async () => {
    const root = rootDir();
    const got = GQ.tryAcquire({ root, slots: 1, who, now: NOW, alive });
    let now = NOW;
    let cpu = 0;
    const pr = GQ.startProgress(got.slot, { now: () => now, cpuOf: async () => cpu, everyMs: 60_000, writeMs: 0, timer: false });
    pr.command('npm test', 4242);
    expect(GQ.readProgress(got.slot.dir)).toMatchObject({ command: 'npm test', commandAt: new Date(NOW).toISOString(), cpuAt: null });
    now += 61_000;
    await pr.tick(); // the first sample is the baseline
    now += 60_000;
    cpu = 500; // 0.8 % of a core: a poller, not progress
    await pr.tick();
    expect(GQ.readProgress(got.slot.dir).cpuAt).toBe(null);
    now += 60_000;
    cpu = 20_500; // 20 s in a minute: work
    await pr.tick();
    expect(GQ.readProgress(got.slot.dir).cpuAt).toBe(new Date(now).toISOString());
    now += 1000;
    pr.output();
    expect(GQ.readProgress(got.slot.dir).outputAt).toBe(new Date(now).toISOString());
    // Taken over by someone else: this holder never writes into their slot.
    fs.writeFileSync(path.join(got.slot.dir, 'holder.json'), JSON.stringify({ pid: 99, started: 'x' }));
    fs.rmSync(path.join(got.slot.dir, 'progress.json'));
    now += 1000;
    pr.output();
    expect(GQ.readProgress(got.slot.dir)).toBe(null);
    pr.stop();
  });

  it('sums the CPU of a process tree and reads ps times', () => {
    const list = [
      { pid: 1, ppid: 0, cpuMs: 5 },
      { pid: 10, ppid: 1, cpuMs: 100 },
      { pid: 11, ppid: 10, cpuMs: 50 },
      { pid: 20, ppid: 2, cpuMs: 999 },
    ];
    expect(GQ.sumTree(list, 10)).toBe(150);
    expect(GQ.sumTree(list, 77)).toBe(null);
    expect(GQ.psTimeMs('01:02')).toBe(62_000);
    expect(GQ.psTimeMs('1:00:00')).toBe(3_600_000);
    expect(GQ.psTimeMs('2-00:00:01')).toBe(2 * 86_400_000 + 1000);
    expect(GQ.psTimeMs('x')).toBe(null);
  });
});

describe('GQ-1 item 2: the run mark', () => {
  it("adds this run and the store lock it holds to its parent's mark", () => {
    const first = GQ.childMark({}, { pid: 5, lock: 'L1', alive });
    expect(JSON.parse(first)).toEqual({ pids: [5], locks: ['L1'] });
    const second = GQ.childMark({ [GQ.PARENT_ENV]: first }, { pid: 6, alive });
    expect(GQ.parentMark({ [GQ.PARENT_ENV]: second }, { alive })).toEqual({ pids: [5, 6], locks: ['L1'] });
  });

  it('is no mark when unreadable or when no run in it is alive any more', () => {
    expect(GQ.parentMark({ [GQ.PARENT_ENV]: 'nonsense' }, { alive })).toBe(null);
    expect(GQ.parentMark({ [GQ.PARENT_ENV]: JSON.stringify({ pids: [5], locks: ['L1'] }) }, { alive: dead })).toBe(null);
    expect(GQ.parentMark({}, { alive })).toBe(null);
  });
});

// ---- The order among waiters: priority class, then arrival (FIFO), with aging ----
/** A waiter's ticket as joinLine writes it, with its heartbeat (the file's mtime) at `seenMs`. */
function ticket(root: string, t: { pid: number; cls: string; arrivedMs: number; seenMs?: number; track?: string }) {
  const dir = path.join(root, 'waiting');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${t.pid}-${t.arrivedMs}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: t.pid, class: t.cls, arrived: new Date(t.arrivedMs).toISOString(), project: 'demo', kind: 'quick', track: t.track ?? null }));
  const seen = (t.seenMs ?? NOW) / 1000;
  fs.utimesSync(file, seen, seen);
  return file;
}
const MIN = 60_000;

describe('the order among waiters', () => {
  it('classes come from who runs the gate: the main checkout, a received track, a track itself', () => {
    expect(GQ.priorityClass({ mainTree: true, evidence: false })).toBe('base');
    expect(GQ.priorityClass({ mainTree: true, evidence: true })).toBe('base');
    expect(GQ.priorityClass({ mainTree: false, evidence: true })).toBe('receive');
    expect(GQ.priorityClass({ mainTree: false, evidence: false })).toBe('track');
    expect(GQ.priorityClass({ mainTree: null, evidence: false })).toBe('track');
  });

  it('has an aging default of 10 minutes, and takes the config', () => {
    expect(GQ.setupFrom({}, {}).agingMin).toBe(10);
    expect(GQ.setupFrom({ gateQueue: { agingMin: 3 } }, {}).agingMin).toBe(3);
    expect(GQ.setupFrom({ gateQueue: { agingMin: -1 } }, {}).agingMin).toBe(10);
  });

  it('serves a higher class first, and the same class first come, first served', () => {
    const at = (m: number) => new Date(NOW - m * MIN).toISOString();
    const line = GQ.orderWaiters(
      [
        { pid: 1, class: 'track', arrived: at(5) },
        { pid: 2, class: 'track', arrived: at(4) },
        { pid: 3, class: 'base', arrived: at(1) },
        { pid: 4, class: 'receive', arrived: at(2) },
        { pid: 5, class: 'base', arrived: at(3) },
      ],
      { now: NOW, agingMs: 10 * MIN },
    );
    expect(line.map((t: { pid: number }) => t.pid)).toEqual([5, 3, 4, 1, 2]);
  });

  it('ages a low class: after agingMs a track waiter counts as high and keeps its place by arrival', () => {
    const at = (m: number) => new Date(NOW - m * MIN).toISOString();
    const line = GQ.orderWaiters(
      [
        { pid: 1, class: 'track', arrived: at(12) }, // aged: counts as base, and came first
        { pid: 2, class: 'base', arrived: at(1) },
        { pid: 3, class: 'track', arrived: at(5) }, // not aged yet
      ],
      { now: NOW, agingMs: 10 * MIN },
    );
    expect(line.map((t: { pid: number }) => t.pid)).toEqual([1, 2, 3]);
  });

  it("ignores a dead waiter's ticket and one whose heartbeat stopped, and removes the dead one", () => {
    const root = rootDir();
    const deadFile = ticket(root, { pid: 50, cls: 'base', arrivedMs: NOW - 5 * MIN });
    ticket(root, { pid: 51, cls: 'base', arrivedMs: NOW - 5 * MIN, seenMs: NOW - 10 * MIN }); // frozen, no heartbeat
    ticket(root, { pid: 52, cls: 'track', arrivedMs: NOW - 1 * MIN });
    const live = GQ.readLine(root, { now: NOW, alive: (p: number) => p !== 50 });
    expect(live.map((t: { pid: number }) => t.pid)).toEqual([52]);
    expect(fs.existsSync(deadFile)).toBe(false);
  });

  it('a base run that arrives after three track runs gets the next slot', async () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 111, kind: 'quick', project: 'demo', track: 'T0', started: new Date(NOW).toISOString() });
    for (const [i, pid] of [201, 202, 203].entries()) ticket(root, { pid, cls: 'track', arrivedMs: NOW - (3 - i) * MIN, track: `T${i + 1}` });
    let now = NOW;
    const lines: { holders: unknown[]; info: { position: number; ahead: unknown[] } }[] = [];
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who: { project: 'demo', kind: 'quick', track: null },
      order: { cls: 'base', agingMs: 10 * MIN },
      pid: 7,
      alive,
      now: () => now,
      onWait: (holders: unknown[], info: { position: number; ahead: unknown[] }) => lines.push({ holders, info }),
      sleep: async (ms: number) => {
        now += ms;
        fs.rmSync(dir, { recursive: true, force: true }); // the holder is done
      },
    });
    expect(r.slot).toBeTruthy();
    expect(r.slot.holder.pid).toBe(7);
    expect(lines[0].info.position).toBe(1); // first in line, behind only the holder
    // Its ticket is gone again, the three track tickets are still there.
    expect(fs.readdirSync(path.join(root, 'waiting')).sort()).toHaveLength(3);
  });

  it('a track run leaves a free slot to a waiter ahead of it, and takes it once that one is gone', async () => {
    const root = rootDir();
    const ahead = ticket(root, { pid: 300, cls: 'base', arrivedMs: NOW - MIN });
    let now = NOW;
    const pauses: number[] = [];
    const infos: { position: number; ahead: { pid: number }[] }[] = [];
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who,
      order: { cls: 'track', agingMs: 10 * MIN },
      pid: 8,
      alive,
      now: () => now,
      onWait: (_h: unknown[], info: { position: number; ahead: { pid: number }[] }) => infos.push(info),
      sleep: async (ms: number) => {
        pauses.push(ms);
        now += ms;
        if (pauses.length === 2) fs.rmSync(ahead); // the base run took its turn and left the line
      },
    });
    expect(r.slot).toBeTruthy();
    expect(pauses).toHaveLength(2);
    expect(infos).toHaveLength(1);
    expect(infos[0].position).toBe(2);
    expect(infos[0].ahead.map((t) => t.pid)).toEqual([300]);
  });

  it("a dead waiter's ticket does not block the slot", async () => {
    const root = rootDir();
    ticket(root, { pid: 400, cls: 'base', arrivedMs: NOW - MIN });
    let pauses = 0;
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who,
      order: { cls: 'track', agingMs: 10 * MIN },
      pid: 9,
      alive: (p: number) => p !== 400,
      now: () => NOW,
      sleep: async () => {
        pauses++;
      },
    });
    expect(r.slot).toBeTruthy();
    expect(pauses).toBe(0);
  });

  it('without an order the wait is as before (the evidence lock)', async () => {
    const root = rootDir();
    ticket(root, { pid: 500, cls: 'base', arrivedMs: NOW - MIN });
    const r = await GQ.acquireWait({ root, slots: 1, who, pid: 10, alive, now: () => NOW, sleep: async () => {} });
    expect(r.slot).toBeTruthy();
  });

  it('the wait line shows the place in line and who is ahead', () => {
    const line = GQ.waitLine([{ pid: 12, kind: 'full', project: 'demo', started: new Date(NOW).toISOString() }], {
      now: NOW,
      slots: 1,
      position: 2,
      ahead: [{ pid: 300, class: 'base', kind: 'quick', project: 'demo', track: null }],
    });
    expect(line).toContain('Place 2 in line');
    expect(line).toContain('ahead: base quick gates of demo');
  });
});

// GT-1 item 4: a NOT RUN row ran no tests, so its few seconds must not make the next full quick run look light.
describe('light or heavy: a NOT RUN row', () => {
  it('is skipped: the newest row that ran counts', () => {
    const ran = JSON.stringify({ event: 'gate', kind: 'quick', duration_s: 3100 });
    const notRun = JSON.stringify({ event: 'gate', kind: 'quick', duration_s: 3, ok: false, exit: 4, failed: [], not_run: ['npm run t'] });
    expect(GQ.lastDurationSec([ran, notRun].join('\n'), 'quick')).toBe(3100);
    expect(GQ.lastDurationSec(notRun, 'quick')).toBe(null);
  });
});
