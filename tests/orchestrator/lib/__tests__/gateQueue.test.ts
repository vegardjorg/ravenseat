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

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const GQ = require('../../../../plugin/scripts/orchestrator/lib/gateQueue.js');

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

  it('reads the rows of the same kind: the longest of the recent ones', () => {
    const text = [row('quick', 500), row('full', 900), row('quick', 40), row('full', 700), '{"event":"agent"}', 'not json'].join('\n');
    expect(GQ.lastDurationSec(text, 'quick')).toBe(500);
    expect(GQ.lastDurationSec(text, 'full')).toBe(900);
  });

  // GL-1 (time log 12.12): one 14 s red test-phases run after a 2,260 s full run switched the queue off; 41 overlaps.
  it('one short run never opens the gate; only a window of light runs does', () => {
    const heavyThenShort = [row('full', 2260), row('full', 14)].join('\n');
    expect(GQ.needsSlot({ setup: SETUP, kind: 'full', lastSec: GQ.lastDurationSec(heavyThenShort, 'full') })).toBe(true);
    const eightLight = [row('full', 2260), ...Array.from({ length: 8 }, () => row('full', 30))].join('\n');
    expect(GQ.lastDurationSec(eightLight, 'full')).toBe(30);
  });

  it('counts only runs that ran to their end: no time-out or stall, no fail-fast or NOT RUN commands', () => {
    const cut = JSON.stringify({ event: 'gate', kind: 'full', duration_s: 5000, timed_out: true });
    const failFast = JSON.stringify({ event: 'gate', kind: 'full', duration_s: 9000, not_run: ['npm run redteam'] });
    expect(GQ.lastDurationSec([row('full', 300), cut, failFast].join('\n'), 'full')).toBe(300);
    expect(GQ.lastDurationSec(cut, 'full')).toBe(null);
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

  // AUDIT-QUEUE-1 (G1). The order is forced: release reads its own identity right after it has read the holder, so a
  // getter there runs exactly between the check and the removal.
  const interrupted = (slot: { dir: string; holder: { pid: number; started: string } }, between: () => void) => {
    let done = false;
    return {
      dir: slot.dir,
      holder: {
        pid: slot.holder.pid,
        get started() {
          if (!done) {
            done = true;
            between();
          }
          return slot.holder.started;
        },
      },
    };
  };
  const holderPid = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'holder.json'), 'utf8')).pid;

  it('red first: a slot taken over between the check and the removal of release is still there afterwards', () => {
    const root = rootDir();
    const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
    const take = () => GQ.tryAcquire({ root, slots: 1, who, now: NOW + 5, pid: 8, alive: (p: number) => p !== 7 });
    let b = { ok: false };
    GQ.release(interrupted(a.slot, () => (b = take())));
    if (!b.ok) b = take(); // the guard kept it out in between: it gets the slot on its next round
    expect(b.ok).toBe(true);
    expect(fs.existsSync(a.slot.dir)).toBe(true);
    expect(holderPid(a.slot.dir)).toBe(8);
    expect(fs.readdirSync(root)).toEqual(['slot-0']);
  });

  it('red first: a new holder that came without the guard (an older version) is put back, not removed', () => {
    const root = rootDir();
    const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
    const swap = () => holdSlot(root, { pid: 8, started: new Date(NOW + 5).toISOString() });
    expect(GQ.release(interrupted(a.slot, swap))).toBe(false);
    expect(fs.existsSync(a.slot.dir)).toBe(true);
    expect(holderPid(a.slot.dir)).toBe(8);
    expect(fs.readdirSync(root)).toEqual(['slot-0']);
  });

  it('a dead guard never keeps a slot from being released, old or just left', () => {
    for (const ageMs of [120_000, 0]) {
      const root = rootDir();
      const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
      const guard = `${a.slot.dir}.takeover`;
      fs.mkdirSync(guard);
      const at = (Date.now() - ageMs) / 1000;
      fs.utimesSync(guard, at, at);
      expect(GQ.release(a.slot)).toBe(true);
      expect(fs.existsSync(a.slot.dir)).toBe(false);
      // A young guard may belong to a live taker, so it is left; an old one is removed.
      expect(fs.existsSync(guard)).toBe(ageMs === 0);
    }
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

  // REDTEAM-RETRY-1: `ravenseat heavy` prints its output only at the end, so the output file of its wait-mode run stood
  // still and the pulse named a live run STUCK. runLife gives that file the time of the last output.
  it('a run whose log was just written is not called stuck; a run with no output for the whole limit is', () => {
    const W = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js');
    const PR = require('../../../../plugin/scripts/orchestrator/lib/pulseRuns.js');
    const S = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js');
    const data = rootDir();
    fs.mkdirSync(data, { recursive: true });
    const folder = W.runsFolder(data);
    fs.mkdirSync(folder, { recursive: true });
    const now = Date.now();
    const old = new Date(now - 26 * MINUTE);
    const file = (ext: string) => path.join(folder, `heavy-abc123${ext}`);
    // No startedAt: a time before this machine's boot, or before this process on Linux, reads as a reused pid, and a CI
    // machine is younger than 26 minutes.
    fs.writeFileSync(file('.json'), JSON.stringify({ id: 'heavy-abc123', command: 'heavy', what: 'ravenseat heavy', args: ['--', 'npx'], pid: process.pid, runnerPid: process.pid }));
    fs.writeFileSync(file('.pid'), String(process.pid));
    for (const ext of ['.out', '.err']) fs.writeFileSync(file(ext), '');
    for (const ext of ['.json', '.pid', '.out', '.err']) fs.utimesSync(file(ext), old, old);
    const stuck = () => S.detect({ now, tasks: [], runs: PR.runFacts(data, now) }).filter((f: { state: string }) => f.state === 'stuckRun');
    expect(stuck()).toHaveLength(1);
    expect(stuck()[0].text).toMatch(/no output for 26 min/);
    GQ.runLife({ env: { [GQ.WAIT_CREDIT_ENV]: file('.wait') }, now: () => now })();
    expect(fs.readFileSync(file('.out'), 'utf8')).toBe('');
    expect(stuck()).toEqual([]);
  });

  it('runLife writes at most once in 15 s, and does nothing outside a wait-mode run or without its file', () => {
    const touched: number[] = [];
    let now = NOW;
    const life = GQ.runLife({ env: { [GQ.WAIT_CREDIT_ENV]: 'x.wait' }, now: () => now, touch: (_f: string, t: Date) => touched.push(t.getTime()) });
    life();
    now += 14_000;
    life();
    now += 1_000;
    life();
    expect(touched).toEqual([NOW, NOW + 15_000]);
    GQ.runLife({ env: {}, touch: () => { throw new Error('never'); } })();
    const gone = path.join(rootDir(), 'gone');
    GQ.runLife({ env: { [GQ.WAIT_CREDIT_ENV]: `${gone}.wait` } })();
    expect(fs.existsSync(`${gone}.out`)).toBe(false);
  });

  it('EX-S10 (GQ-1 review L1): progress.json holds the command with its secrets removed, never the token itself', () => {
    const root = rootDir();
    const got = GQ.tryAcquire({ root, slots: 1, who, now: NOW, alive });
    const pr = GQ.startProgress(got.slot, { now: () => NOW, cpuOf: async () => 0, writeMs: 0, timer: false });
    pr.command('API_TOKEN=fake-secret123abc npm test -- --password=fake-pw-value https://fake-user:fake-pass@example.test/x?key=fake-k', 1);
    const text = fs.readFileSync(path.join(got.slot.dir, 'progress.json'), 'utf8');
    for (const s of ['fake-secret123abc', 'fake-pw-value', 'fake-pass', 'fake-k']) expect(text).not.toContain(s);
    expect(GQ.readProgress(got.slot.dir).command).toMatch(/npm test/);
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

  it('psTimeMs reads a macOS time, with a fraction of a second (MACOS-CI-1)', () => {
    expect(GQ.psTimeMs('0:03.42')).toBe(3420);
    expect(GQ.psTimeMs('  0:03.42 ')).toBe(3420);
    expect(GQ.psTimeMs('123:45.07')).toBe(123 * 60_000 + 45_070);
    expect(GQ.psTimeMs('1:00:00.5')).toBe(3_600_500);
    // The decimal sign follows the locale.
    expect(GQ.psTimeMs('0:03,42')).toBe(3420);
    for (const bad of ['0:03.', '0:03.4.2', '03.42', '0:03.x']) expect(GQ.psTimeMs(bad), bad).toBe(null);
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

// ---- LH-T2 (lock and hang audit 07.12: LH-2, LH-15, fast lane) ----
const iso = (ms: number) => new Date(ms).toISOString();
const touch = (file: string, ms: number) => fs.utimesSync(file, ms / 1000, ms / 1000);

describe('LH-2: the evidence lock has a heartbeat, and a live beating holder is never taken over', () => {
  it('the lock holder declares the beat and no age ceiling; aged 3 h 1 min (or 7 h) while beating it is held', () => {
    const fields = GQ.beatFields({ staleMin: 5, stuckMin: 20 }, { liveKept: true });
    expect(fields).toMatchObject({ beatSec: 30, staleSec: 300, ceilingSec: 0 });
    const holder = { pid: 42, started: iso(NOW - (3 * 3_600_000 + 60_000)), ...fields };
    expect(GQ.staleReason(holder, { now: NOW, alive, mtimeMs: NOW - 10_000 })).toBe(null);
    expect(GQ.staleReason({ ...holder, started: iso(NOW - 7 * 3_600_000) }, { now: NOW, alive, mtimeMs: NOW - 10_000 })).toBe(null);
    // A holder that stopped beating, or whose process is gone, is still stale.
    expect(GQ.staleReason(holder, { now: NOW, alive, mtimeMs: NOW - 301_000 })).toMatch(/heartbeat stopped/);
    expect(GQ.staleReason(holder, { now: NOW, alive: dead, mtimeMs: NOW })).toMatch(/is gone/);
    // The gate slot keeps its 6 hour ceiling (no ceilingSec declared).
    const slotHolder = { pid: 42, started: iso(NOW - 7 * 3_600_000), ...GQ.beatFields({ staleMin: 5 }) };
    expect(GQ.staleReason(slotHolder, { now: NOW, alive, mtimeMs: NOW - 10_000 })).toMatch(/6 hours/);
  });

  it('LH-T2c: a lock holder with a budget-based ceiling is held while it beats under it and stale past it, in minutes', () => {
    // gates.mjs: 3 x budgetSec + 600; a budget of 600 s gives 2400 s (40 min).
    const fields = GQ.beatFields({ staleMin: 5 }, { liveKept: true, ceilingSec: 3 * 600 + 600 });
    expect(fields).toEqual({ beatSec: 30, staleSec: 300, ceilingSec: 2400 });
    const holder = { pid: 42, started: iso(NOW - 39 * 60_000), ...fields };
    expect(GQ.staleReason(holder, { now: NOW, alive, mtimeMs: NOW - 10_000 })).toBe(null);
    expect(GQ.staleReason({ ...holder, started: iso(NOW - 41 * 60_000) }, { now: NOW, alive, mtimeMs: NOW - 10_000 })).toBe(
      'it is older than 40 min',
    );
    // From 2 hours the ceiling is said in hours.
    const long = { ...holder, ...GQ.beatFields({ staleMin: 5 }, { liveKept: true, ceilingSec: 3 * 3600 + 600 }), started: iso(NOW - 4 * 3_600_000) };
    expect(GQ.staleReason(long, { now: NOW, alive, mtimeMs: NOW - 10_000 })).toBe('it is older than 3 hours');
    // No budget, or a nonsense ceiling: 0, never taken by age while it beats.
    expect(GQ.beatFields({ staleMin: 5 }, { liveKept: true, ceilingSec: 0 }).ceilingSec).toBe(0);
    expect(GQ.beatFields({ staleMin: 5 }, { liveKept: true, ceilingSec: Number.NaN }).ceilingSec).toBe(0);
    // A gate slot (no liveKept) never carries a ceiling, even when one is passed.
    expect(GQ.beatFields({ staleMin: 5 }, { ceilingSec: 2400 })).not.toHaveProperty('ceilingSec');
  });

  it('repro R3: a waiter on a live beating lock holder ends at its deadline after 3 h 1 min, never with the lock', async () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 42, kind: 'full', project: 'demo', started: iso(NOW), ...GQ.beatFields({ staleMin: 5 }, { liveKept: true }) });
    const file = path.join(dir, 'holder.json');
    let now = NOW;
    touch(file, now);
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who,
      pid: 7,
      alive,
      now: () => now,
      pollMs: 60_000,
      deadline: NOW + 3 * 3_600_000 + 60_000,
      sleep: async (ms: number) => {
        now += ms;
        touch(file, now); // the holder beats
      },
    });
    expect(r.slot).toBe(null);
    expect(r.gaveUp).toBe(true);
    expect(r.holders[0]).toMatchObject({ pid: 42 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).pid).toBe(42);
  });
});

describe('LH-15: a holder that loses its slot learns it at its next beat', () => {
  it('checks at each beat that holder.json is still its own; on loss it says why once and stops beating', () => {
    const root = rootDir();
    const r = GQ.tryAcquire({ root, slots: 1, who, pid: 7, now: NOW, alive });
    const lost: string[] = [];
    const b = GQ.startBeat(r.slot, { timer: false, onLost: (why: string) => lost.push(why) });
    b.tick();
    expect(lost).toEqual([]);
    expect(b.stopped()).toBe(false);
    // The laptop slept 10 min: a waiter judged the slot silent and took it; a new holder now has it.
    fs.rmSync(r.slot.dir, { recursive: true });
    holdSlot(root, { pid: 8, started: iso(NOW + 600_000) });
    b.tick();
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatch(/pid 8/);
    expect(b.stopped()).toBe(true);
    b.tick();
    expect(lost).toHaveLength(1);
    // A slot that is simply gone is a loss too.
    const r2 = GQ.tryAcquire({ root: rootDir(), slots: 1, who, pid: 7, now: NOW, alive });
    const lost2: string[] = [];
    const b2 = GQ.startBeat(r2.slot, { timer: false, onLost: (why: string) => lost2.push(why) });
    fs.rmSync(r2.slot.dir, { recursive: true });
    b2.tick();
    expect(lost2).toHaveLength(1);
  });

  it('a waiter whose clock jumped 10 min does not take over a holder that beats again within one beat interval', async () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 42, kind: 'full', project: 'demo', started: iso(NOW - 900_000), ...GQ.beatFields({ staleMin: 5 }) });
    const file = path.join(dir, 'holder.json');
    touch(file, NOW - 600_000); // silent for 10 min as the waiter sees it right after resume
    let now = NOW;
    let polls = 0;
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who,
      pid: 7,
      alive,
      now: () => now,
      deadline: NOW + 60_000,
      sleep: async (ms: number) => {
        now += ms;
        if (++polls === 2) touch(file, now); // the holder wakes too and beats on its own timer
        else if (polls > 2) touch(file, now);
      },
    });
    expect(r.slot).toBe(null);
    expect(r.gaveUp).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).pid).toBe(42);
  });

  it('a holder that stays silent is taken over once two looks are a beat interval apart', async () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 42, started: iso(NOW - 900_000), ...GQ.beatFields({ staleMin: 5 }) });
    touch(path.join(dir, 'holder.json'), NOW - 600_000);
    let now = NOW;
    const r = await GQ.acquireWait({ root, slots: 1, who, pid: 7, alive, now: () => now, deadline: NOW + 120_000, sleep: async (ms: number) => void (now += ms) });
    expect(r.slot).toBeTruthy();
    expect(r.waitSec).toBeGreaterThanOrEqual(30);
    expect(r.waitSec).toBeLessThan(40);
  });
});

describe('FAST LANE: a small targeted run never waits behind quick or full gates', () => {
  const setup = (gateQueue: Record<string, unknown> = {}) => GQ.setupFrom({ gateQueue }, { QUEUE_GATE_QUEUE_DIR: path.join(os.tmpdir(), 'fast-lane-x') });

  it('has the defaults fastSlots 1, fastMaxFiles 5, fastMaxMin 5; 0 slots turns the lane off', () => {
    expect(setup()).toMatchObject({ fastSlots: 1, fastMaxFiles: 5, fastMaxMin: 5 });
    expect(setup({ fastSlots: 0, fastMaxFiles: 2, fastMaxMin: 1 })).toMatchObject({ fastSlots: 0, fastMaxFiles: 2, fastMaxMin: 1 });
    expect(setup({ fastSlots: -1, fastMaxFiles: 'x', fastMaxMin: 0 })).toMatchObject({ fastSlots: 1, fastMaxFiles: 5, fastMaxMin: 5 });
  });

  it('a vitest run naming a few test files is fast; a suite, a filter, many files, a chain or watch mode is not', () => {
    const s = setup();
    const fast = (words: string[], env = {}) => GQ.heavyLane(words, s, env).fast;
    expect(fast(['npx', 'vitest', 'run', 'a.test.ts', 'lib/__tests__/b.test.ts'])).toBe(true);
    expect(fast(['npx vitest run a.test.ts --reporter=dot'])).toBe(true);
    expect(fast(['node', 'node_modules/vitest/vitest.mjs', 'run', 'x.spec.mjs'])).toBe(true);
    expect(fast(['npm', 'test'])).toBe(false);
    expect(fast(['npx', 'vitest', 'run'])).toBe(false);
    expect(fast(['npx', 'vitest', 'run', 'lib'])).toBe(false);
    expect(fast(['npx', 'vitest', 'a.test.ts'])).toBe(false);
    expect(fast(['npx', 'vitest', 'run', '--watch', 'a.test.ts'])).toBe(false);
    expect(fast(['npx', 'vitest', 'run', ...['1', '2', '3', '4', '5', '6'].map((n) => `t${n}.test.ts`)])).toBe(false);
    expect(fast(['npx vitest run a.test.ts && npm test'])).toBe(false);
    expect(fast(['npx', 'vitest', 'run', 'a.test.ts'], { QUEUE_FAST_LANE: 'off' })).toBe(false);
    expect(GQ.heavyLane(['npx', 'vitest', 'run', 'a.test.ts'], setup({ fastSlots: 0 }), {}).fast).toBe(false);
  });

  it('red first: a short heavy run starts at once while every gate slot is held; a suite still waits', async () => {
    const root = rootDir();
    const s = { ...setup(), root };
    const dir = holdSlot(root, { pid: 42, kind: 'quick', project: 'other', started: new Date().toISOString(), ...GQ.beatFields(s) });
    touch(path.join(dir, 'holder.json'), Date.now());
    const short = GQ.heavyLane(['npx', 'vitest', 'run', 'a.test.ts'], s, {});
    expect(short).toMatchObject({ fast: true, slots: 1, maxMs: 5 * 60_000 });
    expect(short.root).not.toBe(root);
    const order = { cls: 'track', agingMs: 600_000 };
    const got = await GQ.acquireWait({ root: short.root, slots: short.slots, who, order, pid: 7, alive, deadline: Date.now() + 50, sleep: async () => {} });
    expect(got.slot).toBeTruthy();
    GQ.release(got.slot);
    const suite = GQ.heavyLane(['npm', 'test'], s, {});
    expect(suite).toMatchObject({ fast: false, root, slots: 1, maxMs: null });
    const waited = await GQ.acquireWait({ root: suite.root, slots: suite.slots, who, order, pid: 7, alive, deadline: Date.now() + 50, sleep: async () => {} });
    expect(waited.slot).toBe(null);
    expect(waited.gaveUp).toBe(true);
  });

  it('a fast run that runs past fastMaxMin is ended with a clear message; a normal one has no cap', async () => {
    const said: string[] = [];
    let ended = 0;
    const cap = GQ.startLaneCap({ fast: true, maxMs: 20, maxMin: 5 }, { onOver: () => ended++, say: (l: string) => said.push(l) });
    await new Promise((r) => setTimeout(r, 80));
    expect(ended).toBe(1);
    expect(cap.overran()).toBe(true);
    expect(said[0]).toMatch(/FAST LANE: .*longer than gateQueue\.fastMaxMin \(5 min\).*ended.*QUEUE_FAST_LANE=off/);
    const none = GQ.startLaneCap({ fast: false, maxMs: null }, { onOver: () => ended++, say: (l: string) => said.push(l) });
    await new Promise((r) => setTimeout(r, 30));
    expect(none.overran()).toBe(false);
    expect(ended).toBe(1);
    const now = GQ.startLaneCap({ ...GQ.NOW_LANE, maxMs: 20 }, { onOver: () => ended++, say: (l: string) => said.push(l) });
    await new Promise((r) => setTimeout(r, 80));
    expect([ended, now.overran(), said[1]]).toEqual([2, true, GQ.NOW_LANE.over]);
    cap.stop();
    none.stop();
  });
});

// LH-T2b (verify-locks 08.12): the stale-slot takeover, release and the fast-lane file names.
describe('LH-T2b: one takeover at a time, a busy release is tried again, a bare .test.ts is no file', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('red first: a waiter late with its takeover never moves the fresh slot of the one that took it first', () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 111, started: new Date(NOW - 1000).toISOString() });
    // Waiter B judged the dead holder stale ...
    const seenByB = GQ.readSlot(dir);
    // ... but waiter A took the slot over first.
    const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive: (p: number) => p !== 111 });
    expect(a.ok).toBe(true);
    // A third waiter C gets the name in the moment B's rename has moved A's slot away.
    const realRename = fs.renameSync;
    let first = true;
    vi.spyOn(fs, 'renameSync').mockImplementation((from: fs.PathLike, to: fs.PathLike) => {
      realRename(from, to);
      if (first && String(from) === dir) {
        first = false;
        holdSlot(root, { pid: 9, started: new Date(NOW).toISOString() });
      }
    });
    expect(GQ.takeOver(dir, seenByB, { pid: 8, now: NOW + 1 })).toBe(false);
    vi.restoreAllMocks();
    // A still holds slot-0 (no second heavy run on it), and nothing is left beside it.
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'holder.json'), 'utf8')).pid).toBe(7);
    expect(fs.readdirSync(root)).toEqual(['slot-0']);
  });

  it("a takeover under way elsewhere is left alone; a dead taker's guard is removed and the slot taken next round", () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 111, started: new Date(NOW - 1000).toISOString() });
    const guard = `${dir}.takeover`;
    fs.mkdirSync(guard);
    const deadOnly = (p: number) => p !== 111;
    expect(GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive: deadOnly }).ok).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'holder.json'), 'utf8')).pid).toBe(111);
    // The taker died in it: two minutes old.
    const old = (Date.now() - 120_000) / 1000;
    fs.utimesSync(guard, old, old);
    expect(GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive: deadOnly }).ok).toBe(false);
    expect(fs.existsSync(guard)).toBe(false);
    expect(GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive: deadOnly }).ok).toBe(true);
    expect(fs.readdirSync(root)).toEqual(['slot-0']);
  });

  it('red first: a release Windows refuses for a moment (EBUSY) is tried again and frees the slot', () => {
    const root = rootDir();
    const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
    const realRm = fs.rmSync;
    let refused = 0;
    vi.spyOn(fs, 'rmSync').mockImplementation((p: fs.PathLike, o?: fs.RmOptions) => {
      if (refused < 2) {
        refused++;
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      }
      realRm(p, o);
    });
    expect(GQ.release(a.slot)).toBe(true);
    vi.restoreAllMocks();
    expect(refused).toBe(2);
    expect(fs.existsSync(a.slot.dir)).toBe(false);
  });

  // AUDIT-QUEUE-1: the slot is given back by the rename, so that is what a busy folder refuses (the removal after it only
  // clears a leftover name).
  it('a release that stays refused gives up after a few tries and never throws; refused twice only, it frees the slot', () => {
    for (const refusals of [Infinity, 2]) {
      const root = rootDir();
      const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
      const realRename = fs.renameSync;
      let refused = 0;
      vi.spyOn(fs, 'renameSync').mockImplementation((from: fs.PathLike, to: fs.PathLike) => {
        if (refused < refusals) {
          refused++;
          throw Object.assign(new Error('busy'), { code: 'EPERM' });
        }
        realRename(from, to);
      });
      const freed = GQ.release(a.slot);
      vi.restoreAllMocks();
      expect(freed).toBe(refusals === 2);
      expect(refused).toBe(refusals === 2 ? 2 : 5);
      expect(fs.readdirSync(root)).toEqual(refusals === 2 ? [] : ['slot-0']);
    }
  });

  it('a removal that stays refused after the rename never throws, and the slot is free all the same', () => {
    const root = rootDir();
    const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
    vi.spyOn(fs, 'rmSync').mockImplementation(() => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    const freed = GQ.release(a.slot);
    vi.restoreAllMocks();
    expect(freed).toBe(true);
    expect(fs.readdirSync(root)).toEqual([expect.stringMatching(/^slot-0\.released-/)]);
    expect(GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 8, alive }).ok).toBe(true);
  });

  it.each([
    ['red first: with the guard, a holder.json that is busy after the rename is still ours, so the slot is freed', false],
    ['without the guard the same busy holder.json may be another run\'s, so the slot is put back', true],
  ])('%s', (_name, guardTaken) => {
    const root = rootDir();
    const a = GQ.tryAcquire({ root, slots: 1, who, now: NOW, pid: 7, alive });
    if (guardTaken) fs.mkdirSync(`${a.slot.dir}.takeover`);
    const realRead = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (String(p).includes('.released-')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return realRead(p, o as BufferEncoding);
    }) as typeof fs.readFileSync);
    const freed = GQ.release(a.slot);
    vi.restoreAllMocks();
    expect(freed).toBe(!guardTaken);
    expect(fs.existsSync(a.slot.dir)).toBe(guardTaken);
  });

  it('red first: a bare .test.ts (a filter for the whole suite) is not a targeted run', () => {
    expect(GQ.isTargetedRun(['npx', 'vitest', 'run', '.test.ts'], 5)).toBe(false);
    expect(GQ.isTargetedRun(['npx', 'vitest', 'run', 'lib/.test.ts'], 5)).toBe(false);
    expect(GQ.isTargetedRun(['npx', 'vitest', 'run', '.spec.mjs'], 5)).toBe(false);
    expect(GQ.isTargetedRun(['npx', 'vitest', 'run', 'a.test.ts', 'lib\\__tests__\\b.test.ts'], 5)).toBe(true);
  });
});

describe('AUD-B2-2: a busy holder.json is no loss and no free slot; a reused pid holds nothing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const busy = () => Object.assign(new Error('busy'), { code: 'EBUSY' });

  it('red first (4a): a beat whose touch stays busy does not end the run; the next beat goes on', () => {
    const root = rootDir();
    const r = GQ.tryAcquire({ root, slots: 1, who, pid: 7, now: NOW, alive });
    const lost: string[] = [];
    const b = GQ.startBeat(r.slot, { timer: false, onLost: (why: string) => lost.push(why) });
    vi.spyOn(fs, 'utimesSync').mockImplementation(() => {
      throw busy();
    });
    b.tick();
    vi.restoreAllMocks();
    expect(lost).toEqual([]);
    expect(b.stopped()).toBe(false);
    b.tick();
    expect(lost).toEqual([]);
  });

  it('red first (4b): a holder.json Windows holds busy counts as held, never as a slot without a holder', () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 42, started: iso(NOW) });
    const realRead = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (String(p).endsWith('holder.json')) throw busy();
      return realRead(p, o as BufferEncoding);
    }) as typeof fs.readFileSync);
    // Later than CREATING_MS after the folder was made: an unreadable holder used to read as "no readable holder".
    const later = Date.now() + 2 * 60_000;
    expect(GQ.readSlot(dir)).toMatchObject({ unreadable: true, holder: null });
    expect(GQ.heldBy(root, 1, { now: later, alive })).toHaveLength(1);
    expect(GQ.tryAcquire({ root, slots: 1, who, now: later, pid: 7, alive }).ok).toBe(false);
    vi.restoreAllMocks();
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'holder.json'), 'utf8')).pid).toBe(42);
  });

  it('red first (review M1): a holder.json that stays unreadable and untouched past the stale limit is taken over', () => {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 42, started: iso(NOW) });
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(path.join(dir, 'holder.json'), old, old);
    fs.utimesSync(dir, old, old);
    const realRead = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (String(p).endsWith('holder.json')) throw busy();
      return realRead(p, o as BufferEncoding);
    }) as typeof fs.readFileSync);
    const now = Date.now();
    expect(GQ.heldBy(root, 1, { now, alive })).toHaveLength(0);
    expect(GQ.tryAcquire({ root, slots: 1, who, now, pid: 7, alive }).ok).toBe(true);
    vi.restoreAllMocks();
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'holder.json'), 'utf8')).pid).toBe(7);
  });

  it('red first (8d): by default a holder whose start is before the last boot is stale, though its pid runs now', () => {
    const beforeBoot = iso(Date.now() - os.uptime() * 1000 - 24 * 3_600_000);
    const now = Date.now();
    expect(GQ.staleReason({ pid: process.pid, started: beforeBoot }, { now })).toMatch(/is gone/);
    // The same live pid with its true start still holds (no heartbeat fields: the 3 hour rule).
    const ownStart = iso(Date.now() - process.uptime() * 1000);
    expect(GQ.staleReason({ pid: process.pid, started: ownStart }, { now })).toBe(null);
  });
});

// GQ-PRIO (FR-78: a base check after a merge waited 13+ min behind three track heavy runs that had aged into base).
describe('GQ-PRIO: gateQueue.priority', () => {
  const at = (m: number) => new Date(NOW - m * MIN).toISOString();
  const pids = (line: { pid: number }[]) => line.map((t) => t.pid);

  it('defaults to classes (the order as before), takes merge-first and fifo, and refuses anything else', () => {
    expect(GQ.PRIORITIES).toEqual(['classes', 'merge-first', 'fifo']);
    expect(GQ.setupFrom({}, {}).priority).toBe('classes');
    expect(GQ.setupFrom({ gateQueue: { priority: 'merge-first' } }, {}).priority).toBe('merge-first');
    expect(GQ.setupFrom({ gateQueue: { priority: 'fifo' } }, {}).priority).toBe('fifo');
    expect(GQ.setupFrom({ gateQueue: { priority: 'MERGE' } }, {}).priority).toBe('classes');
  });

  it('merge-first: a base or receive run goes before a track run that has aged, unlike classes', () => {
    const tickets = (prio?: string) => [
      { pid: 1, class: 'track', arrived: at(14), ...(prio ? { prio } : {}) },
      { pid: 2, class: 'track', arrived: at(13), ...(prio ? { prio } : {}) },
      { pid: 3, class: 'receive', arrived: at(2), ...(prio ? { prio } : {}) },
      { pid: 4, class: 'base', arrived: at(1), ...(prio ? { prio } : {}) },
    ];
    expect(pids(GQ.orderWaiters(tickets(), { now: NOW, agingMs: 10 * MIN }))).toEqual([1, 2, 4, 3]);
    expect(pids(GQ.orderWaiters(tickets('merge-first'), { now: NOW, agingMs: 10 * MIN }))).toEqual([4, 3, 1, 2]);
  });

  it('fifo: arrival alone decides, whatever the class', () => {
    const line = GQ.orderWaiters(
      [
        { pid: 1, class: 'base', arrived: at(1), prio: 'fifo' },
        { pid: 2, class: 'track', arrived: at(3), prio: 'fifo' },
        { pid: 3, class: 'receive', arrived: at(2), prio: 'fifo' },
      ],
      { now: NOW, agingMs: 10 * MIN },
    );
    expect(pids(line)).toEqual([2, 3, 1]);
  });

  it('a track ticket that says merge-first gains nothing: only the base and receive classes go first', () => {
    expect(GQ.effectiveRank({ class: 'track', prio: 'merge-first', arrived: at(1) }, { now: NOW, agingMs: 10 * MIN })).toBe(GQ.CLASSES.track);
    expect(GQ.effectiveRank({ class: 'base', prio: 'merge-first', arrived: at(1) }, { now: NOW })).toBeLessThan(GQ.CLASSES.base);
  });

  // Acceptance 1: a merge run queued after a track run gets the slot first with merge-first, second with fifo.
  async function mergeAfterTrack(prio: string) {
    const root = rootDir();
    const dir = holdSlot(root, { pid: 111, kind: 'quick', project: 'demo', track: 'T0', started: new Date(NOW).toISOString() });
    const trackTicket = path.join(root, 'waiting', `801-${NOW - MIN}.json`);
    fs.mkdirSync(path.dirname(trackTicket), { recursive: true });
    fs.writeFileSync(trackTicket, JSON.stringify({ pid: 801, class: 'track', arrived: at(1), prio, project: 'demo', kind: 'heavy', track: 'T1' }));
    let now = NOW;
    const infos: { position: number }[] = [];
    let polls = 0;
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who: { project: 'demo', kind: 'quick', track: null },
      order: { cls: 'receive', agingMs: 10 * MIN, prio },
      pid: 7,
      alive,
      now: () => now,
      onWait: (_h: unknown[], info: { position: number }) => infos.push(info),
      sleep: async (ms: number) => {
        now += ms;
        polls++;
        if (fs.existsSync(trackTicket)) fs.utimesSync(trackTicket, now / 1000, now / 1000); // the track waiter still polls
        if (polls === 1) fs.rmSync(dir, { recursive: true, force: true }); // the holder is done
        if (polls === 3) fs.rmSync(trackTicket); // the track run took its turn and left
      },
    });
    return { got: !!r.slot, position: infos[0]?.position, polls };
  }

  it('acceptance: merge-first gives the merge run the slot first, fifo second', async () => {
    expect(await mergeAfterTrack('merge-first')).toMatchObject({ got: true, position: 1, polls: 1 });
    expect(await mergeAfterTrack('fifo')).toMatchObject({ got: true, position: 2, polls: 3 });
  });

  it('the wait line says the order of its mode', () => {
    const base = { now: NOW, slots: 1, position: 2, ahead: [] };
    expect(GQ.waitLine([], { ...base, prio: 'merge-first' })).toContain('always go before track runs (gateQueue.priority merge-first)');
    expect(GQ.waitLine([], { ...base, prio: 'fifo' })).toContain('first come, first served (gateQueue.priority fifo)');
    expect(GQ.waitLine([], base)).toContain('base runs go before track runs');
  });
});

describe('GQ-PRIO: the slot wait and the time budget', () => {
  // U2 (audit P1-4): with the default classes a long slot wait ate --timeout-sec and the gate stopped before it ran.
  it('every priority: the budget starts after the wait (budgetAfterWait), the default classes too', () => {
    expect(GQ.budgetAfterWait(GQ.setupFrom({ gateQueue: { priority: 'merge-first' } }, {}))).toBe(true);
    expect(GQ.budgetAfterWait(GQ.setupFrom({}, {}))).toBe(true);
    expect(GQ.budgetAfterWait(GQ.setupFrom({ gateQueue: { priority: 'fifo' } }, {}))).toBe(true);
  });

  // Acceptance 2: a long slot wait is never reported red by the budget.
  it('acceptance: a long wait under budgetAfterWait ends at maxWaitMin, never at the budget, and gives up NOT COMPLETED', async () => {
    const runT0 = NOW - 20 * MIN; // the run was asked for 20 min ago; its budget (15 min) is long gone
    const e = GQ.waitEnd({ runT0, budgetSec: 900, maxWaitMin: 30, now: NOW, afterWait: true });
    expect(e).toEqual({ end: NOW + 30 * MIN, by: 'maxWait' });
    // Without it the budget, counted from the run's start, ends the wait at once (as before).
    expect(GQ.waitEnd({ runT0, budgetSec: 900, maxWaitMin: 30, now: NOW })).toEqual({ end: runT0 + 900_000, by: 'budget' });
    const root = rootDir();
    holdSlot(root, { pid: 111, kind: 'full', project: 'other', track: 'X', started: new Date(NOW).toISOString() });
    let now = NOW;
    const r = await GQ.acquireWait({ root, slots: 1, who, pid: 7, alive, now: () => now, deadline: e.end, sleep: async (ms: number) => void (now += ms) });
    expect(r).toMatchObject({ slot: null, gaveUp: true });
    expect(r.waitSec).toBe(30 * 60);
    const line = GQ.giveUpLine({ what: 'a gate queue slot', holders: r.holders, waitSec: r.waitSec, because: 'the wait reached gateQueue.maxWaitMin (30 min)' });
    expect(line).toMatch(/^NOT COMPLETED: waited 30 min/);
    expect(line).not.toMatch(/\bRED\b|budget/);
  });

  it('with maxWaitMin 0 and budgetAfterWait the wait still has an end: the budget from the wait start', () => {
    expect(GQ.waitEnd({ runT0: NOW - 20 * MIN, budgetSec: 600, maxWaitMin: 0, now: NOW, afterWait: true })).toEqual({ end: NOW + 600_000, by: 'budget' });
    expect(GQ.waitEnd({ runT0: NOW, budgetSec: 0, maxWaitMin: 0, now: NOW, afterWait: true })).toEqual({ end: null, by: null });
  });

  // V2 (review P1-9): a parent's kill cap counted maxWaitMin once and 0 as no wait, so a run that waited the budget (maxWaitMin
  // 0), or for the slot, the evidence lock and the slot again, was killed while it still kept its own rules.
  it('longestWaitSec: maxWaitMin 0 waits up to the budget, and a run can wait three times', () => {
    expect(GQ.RUN_WAITS).toBe(3);
    expect(GQ.longestWaitSec(GQ.setupFrom({ gateQueue: { maxWaitMin: 0 } }, {}), 600)).toBe(3 * 600);
    expect(GQ.longestWaitSec(GQ.setupFrom({ gateQueue: { maxWaitMin: 30 } }, {}), 600)).toBe(3 * 30 * 60);
    expect(GQ.longestWaitSec(GQ.setupFrom({}, {}), 900)).toBe(3 * GQ.DEFAULTS.maxWaitMin * 60);
  });

  it('doctor says the mode and whether the wait counts against the budget', () => {
    expect(GQ.priorityText(GQ.setupFrom({}, {}))).toMatch(/^gateQueue\.priority classes: .*does not count against the time budget/);
    expect(GQ.priorityText(GQ.setupFrom({ gateQueue: { priority: 'merge-first' } }, {}))).toMatch(/^gateQueue\.priority merge-first: .*does not count against the time budget/);
    expect(GQ.priorityText(GQ.setupFrom({ gateQueue: { priority: 'fifo' } }, {}))).toContain('first come, first served');
  });

  it('the wait line says the wait is apart from the budget', () => {
    expect(GQ.waitLine([], { now: NOW, slots: 1, afterWait: true })).toContain('does not count against the time budget');
    expect(GQ.waitLine([], { now: NOW, slots: 1 })).toContain('The wait counts against the time budget');
  });
});

// MERGE-REUSE-1 (owner 13.12): BATCH-S19's merge was killed by the wait mode's hard cap (6300 s, lib/waitMode.js) that
// counted the time it queued for the gate slot. acquireWait credits every real wait to the wait-mode run it belongs to
// (the file in WAIT_CREDIT_ENV), so the run's cap counts gate time, not time queued.
describe('MERGE-REUSE-1: a wait for the slot is credited to the wait-mode run', () => {
  const creditFile = () => path.join(path.dirname(rootDir()), 'run.wait');

  it('a wait that gave up after 10 s is credited 10 s, while it waits; creditSec sums the file', async () => {
    const root = rootDir();
    const file = creditFile();
    holdSlot(root, { pid: 111, started: new Date(NOW).toISOString() });
    let now = NOW;
    const env = { [GQ.WAIT_CREDIT_ENV]: file };
    // What the runner would read at each poll: the credit grows during the wait, not only at its end.
    const seen: number[] = [];
    const sleep = async (ms: number) => {
      seen.push(GQ.creditSec(file));
      now += ms;
    };
    const r = await GQ.acquireWait({ root, slots: 1, who, pid: 7, alive, env, now: () => now, deadline: NOW + 10_000, sleep });
    expect(r.gaveUp).toBe(true);
    expect(seen).toEqual([0, 3, 6, 9]);
    expect(GQ.creditSec(file)).toBe(10);
    expect(GQ.creditWait(5_500, { env })).toBe(true);
    expect(GQ.creditSec(file)).toBe(15.5);
  });

  it('a slot that was free at once credits nothing; no run file in the environment credits nothing', async () => {
    const file = creditFile();
    const r = await GQ.acquireWait({ root: rootDir(), slots: 1, who, alive, env: { [GQ.WAIT_CREDIT_ENV]: file }, sleep: async () => {} });
    expect(r.slot).toBeTruthy();
    expect(fs.existsSync(file)).toBe(false);
    expect(GQ.creditWait(60_000, { env: {} })).toBe(false);
    expect(GQ.creditWait(GQ.CREDIT_MIN_MS - 1, { env: { [GQ.WAIT_CREDIT_ENV]: file } })).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('creditSec: a missing file is 0, a line that is not a whole number of ms is skipped', () => {
    const file = creditFile();
    expect(GQ.creditSec(file)).toBe(0);
    expect(GQ.creditSec(null)).toBe(0);
    fs.writeFileSync(file, '2000\nx\n-500\n1500\n\n');
    expect(GQ.creditSec(file)).toBe(3.5);
  });
});

describe('FIXUSER-4 (FR-72): a receive supersedes its task own queued run', () => {
  const ticket = (root: string, t: Record<string, unknown>) =>
    // Arrived after the waiter under test, so it never stands ahead of it.
    GQ.joinLine(root, { project: 'demo', kind: 'quick', arrived: new Date(Date.now() + 3_600_000).toISOString(), ...t }, { now: Date.now() });

  it('a receive joining the line marks the same task own waiter, never another task, project or class', async () => {
    const root = rootDir();
    const mine = ticket(root, { pid: 7, track: 'A', class: 'track' });
    const other = ticket(root, { pid: 8, track: 'B', class: 'track' });
    const elsewhere = ticket(root, { pid: 9, track: 'A', class: 'track', project: 'other' });
    const receive = ticket(root, { pid: 10, track: 'A', class: 'receive' });
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who,
      pid: 99,
      order: { cls: 'receive', agingMs: 600_000 },
      alive,
      sleep: async () => {},
    });
    expect(r.slot).toBeTruthy();
    GQ.release(r.slot);
    expect(GQ.supersededBy(mine)).toMatchObject({ by: 99, track: 'A' });
    expect([other, elsewhere, receive].map((f) => GQ.supersededBy(f))).toEqual([null, null, null]);
    // It keeps no place in line until it leaves.
    expect(GQ.readLine(root, { alive }).map((t: { pid: number }) => t.pid).sort()).toEqual([10, 8, 9].sort());
  });

  it('the superseded waiter leaves at its next look, without a slot, and its ticket and mark are gone', async () => {
    const root = rootDir();
    holdSlot(root, { pid: 111, kind: 'quick', project: 'demo', track: 'X', started: new Date().toISOString() });
    let looks = 0;
    const r = await GQ.acquireWait({
      root,
      slots: 1,
      who,
      pid: 7,
      order: { cls: 'track', agingMs: 600_000 },
      alive,
      sleep: async () => {
        looks++;
        GQ.supersedeTrackWaiters(root, { project: 'demo', track: 'A', by: 99 }, { alive });
      },
    });
    expect(looks).toBe(1);
    expect(r).toMatchObject({ slot: null, gaveUp: false, failedOpen: false, superseded: { by: 99 } });
    expect(fs.readdirSync(path.join(root, 'waiting'))).toEqual([]);
    const line = GQ.supersededLine(r.superseded, 'A');
    expect(line).toMatch(/^SUPERSEDED: ravenseat receive runs the quick gates of A .*\(pid 99\)/);
    expect(line).toContain('neither green nor red (exit 3)');
  });

  it('two clones with one name: only the waiter with the same root key is marked (an older ticket without one still is)', () => {
    const root = rootDir();
    const twin = ticket(root, { pid: 7, track: 'A', class: 'track', root_key: 'clone-2' });
    const mine = ticket(root, { pid: 8, track: 'A', class: 'track', root_key: 'clone-1' });
    const legacy = ticket(root, { pid: 9, track: 'A', class: 'track' });
    const marked = GQ.supersedeTrackWaiters(root, { project: 'demo', rootKey: 'clone-1', track: 'A', by: 99 }, { alive });
    expect(marked.map((t: { pid: number }) => t.pid).sort()).toEqual([8, 9]);
    expect(GQ.supersededBy(twin)).toBeNull();
    expect(GQ.supersededBy(mine)).toMatchObject({ by: 99 });
    expect(GQ.supersededBy(legacy)).toMatchObject({ by: 99 });
  });

  it('a dead waiter or a missing line marks nothing', () => {
    const root = rootDir();
    expect(GQ.supersedeTrackWaiters(root, { project: 'demo', track: 'A', by: 1 })).toEqual([]);
    ticket(root, { pid: 7, track: 'A', class: 'track' });
    expect(GQ.supersedeTrackWaiters(root, { project: 'demo', track: 'A', by: 1 }, { alive: dead })).toEqual([]);
  });
});

describe('FIXUSER-4 (FR-41): the detached run of a recording track gate', () => {
  const ARGS = ['--quick', '--evidence', '--cwd', 'wt', '--track', 'A'];

  it('detaches only a recording --quick run for a track, never the worker, a nested run or with QUEUE_GATE_DETACH=off', () => {
    expect(GQ.detachWanted({ args: ARGS, env: {} })).toBe(true);
    expect(GQ.detachWanted({ args: ARGS.filter((a) => a !== '--evidence'), env: {} })).toBe(false);
    expect(GQ.detachWanted({ args: ['--full', '--evidence', '--track', 'A'], env: {} })).toBe(false);
    expect(GQ.detachWanted({ args: ['--quick', '--evidence', '--track', '--log'], env: {} })).toBe(false);
    expect(GQ.detachWanted({ args: ARGS, env: { [GQ.WORKER_ENV]: 'x.json' } })).toBe(false);
    expect(GQ.detachWanted({ args: ARGS, env: {}, nested: true })).toBe(false);
    expect(GQ.detachWanted({ args: ARGS, env: { [GQ.DETACH_ENV]: 'off' } })).toBe(false);
  });

  it('one set of files per project, task and tip', () => {
    const a = GQ.runFiles('/r', { project: '/p1', track: 'A', sha: 'a'.repeat(40) });
    expect(a.mark).toMatch(/[\\/]runs[\\/]A-aaaaaaaaaaaa-[0-9a-f]{10}\.json$/);
    expect(a.out).toBe(a.mark.replace(/\.json$/, '.out'));
    expect(GQ.runFiles('/r', { project: '/p2', track: 'A', sha: 'a'.repeat(40) }).mark).not.toBe(a.mark);
    expect(GQ.runFiles('/r', { project: '/p1', track: 'A', sha: 'b'.repeat(40) }).mark).not.toBe(a.mark);
    // The scope (--cwd, --class, track range) is in the key; an empty scope keeps the old key.
    expect(GQ.runFiles('/r', { project: '/p1', track: 'A', sha: 'a'.repeat(40), scope: '' }).mark).toBe(a.mark);
    const wt = GQ.runFiles('/r', { project: '/p1', track: 'A', sha: 'a'.repeat(40), scope: '/wt\u0000K\u0000\u0000' });
    expect(wt.mark).not.toBe(a.mark);
    expect(GQ.runFiles('/r', { project: '/p1', track: 'A', sha: 'a'.repeat(40), scope: '/wt\u0000D\u0000\u0000' }).mark).not.toBe(wt.mark);
  });

  it('the worker output is opened truncated: an old file is replaced, never appended', () => {
    const dir = rootDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'x.out');
    fs.writeFileSync(file, 'old');
    const fd = GQ.openRunOutput(file);
    fs.writeSync(fd, 'new');
    fs.closeSync(fd);
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
  });

  it('GATE-LOWS-S24-1: a run output under a foreign-owned or linked folder is refused; a 0777 own folder is set to 700', () => {
    const ME = 1000;
    const dirStat = (uid: number, mode: number, link = false) => ({ uid, mode, isSymbolicLink: () => link, isDirectory: () => !link });
    const fake = (stats: Record<string, ReturnType<typeof dirStat>>, fileUid = ME) => {
      const calls = { open: 0, chmod: [] as Array<[string, number]>, closed: 0 };
      const fsx = {
        constants: fs.constants,
        lstatSync: (p: string) => {
          const s = stats[p];
          if (!s) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
          return s;
        },
        chmodSync: (p: string, m: number) => {
          calls.chmod.push([p, m]);
          stats[p] = { ...stats[p], mode: m };
        },
        openSync: () => {
          calls.open++;
          return 42;
        },
        fstatSync: () => ({ uid: fileUid }),
        closeSync: () => {
          calls.closed++;
        },
      };
      return { fsx, calls };
    };
    const root = path.join('/tmp', `ravenseat-gate-queue-${ME}`);
    const runs = path.join(root, GQ.RUNS_DIR);
    const file = path.join(runs, 'A-x.out');
    // Own folders, 700: opened.
    let f = fake({ [runs]: dirStat(ME, 0o40700), [root]: dirStat(ME, 0o40700) });
    expect(GQ.openRunOutput(file, { fs: f.fsx, uid: ME })).toBe(42);
    // The gate queue folder owned by another user (planted first in the shared temp root): refused, nothing opened.
    f = fake({ [runs]: dirStat(ME, 0o40700), [root]: dirStat(1001, 0o40700) });
    expect(() => GQ.openRunOutput(file, { fs: f.fsx, uid: ME })).toThrow(/owned by user 1001/);
    expect(f.calls.open).toBe(0);
    // A link in place of the runs folder: refused.
    f = fake({ [runs]: dirStat(ME, 0o120777, true), [root]: dirStat(ME, 0o40700) });
    expect(() => GQ.openRunOutput(file, { fs: f.fsx, uid: ME })).toThrow(/is a link/);
    // An own 0777 folder (umask 000): set to 700 first, then opened.
    f = fake({ [runs]: dirStat(ME, 0o40777), [root]: dirStat(ME, 0o40777) });
    expect(GQ.openRunOutput(file, { fs: f.fsx, uid: ME })).toBe(42);
    expect(f.calls.chmod).toEqual([[runs, 0o700], [root, 0o700]]);
    // A file another user planted while the folder was open: closed and refused.
    f = fake({ [runs]: dirStat(ME, 0o40700), [root]: dirStat(ME, 0o40700) }, 1001);
    expect(() => GQ.openRunOutput(file, { fs: f.fsx, uid: ME })).toThrow(/A-x\.out: it is owned by user 1001/);
    expect(f.calls.closed).toBe(1);
    // No user ids (Windows): no folder check.
    f = fake({});
    expect(GQ.openRunOutput(file, { fs: f.fsx, uid: null })).toBe(42);
    expect(GQ.runDirSafe(runs, { fs: f.fsx, uid: ME })).toMatch(/cannot be read \(ENOENT\)/);
  });

  it('a live run is followed; its end comes from the exit file, even when it ended before its mark was written', () => {
    const { mark } = GQ.runFiles(rootDir(), { project: '/p', track: 'A', sha: 'c'.repeat(40) });
    // The worker ended first: no mark of its own yet, only the exit file.
    expect(GQ.finishRun(mark, { pid: 7, exit: 1 })).toBe(false);
    GQ.writeRun(mark, { pid: 7, status: 'running' });
    expect(GQ.liveRun(mark, { alive })).toBeNull();
    expect(GQ.runEnd(GQ.readRun(mark), { alive, file: mark })).toEqual({ exit: 1 });
  });

  it('a running worker is live until it finishes; a worker gone without an end is not completed (exit 3)', () => {
    const { mark } = GQ.runFiles(rootDir(), { project: '/p', track: 'A', sha: 'd'.repeat(40) });
    GQ.writeRun(mark, { pid: 8, status: 'running' });
    expect(GQ.liveRun(mark, { alive })).toMatchObject({ pid: 8 });
    expect(GQ.runEnd(GQ.readRun(mark), { alive, file: mark })).toBeNull();
    expect(GQ.runEnd(GQ.readRun(mark), { alive: dead, file: mark })).toEqual({ exit: 3, lost: true });
    expect(GQ.finishRun(mark, { pid: 9, exit: 0 })).toBe(false); // another pid never writes this mark
    expect(GQ.finishRun(mark, { pid: 8, exit: 0 })).toBe(true);
    expect(GQ.readRun(mark)).toMatchObject({ status: 'done', exit: 0 });
    expect(GQ.liveRun(mark, { alive })).toBeNull();
    expect(GQ.runEnd(GQ.readRun(mark), { alive: dead, file: mark })).toEqual({ exit: 0 });
  });

  it('TEST-TEMP-TIDY-1: the four files of a finished run go after a day; one that did not end, or was used again, stays the week', () => {
    const root = rootDir();
    const DAY = 24 * 3600_000;
    const run = (track: string, status: string) => {
      const f = GQ.runFiles(root, { project: '/p', track, sha: 'f'.repeat(40) });
      GQ.writeRun(f.mark, { pid: 7, status: 'running' });
      if (status === 'done') GQ.finishRun(f.mark, { pid: 7, exit: 0 });
      fs.writeFileSync(f.out, 'GREEN');
      fs.writeFileSync(f.err, '');
      return f;
    };
    run('DONE', 'done');
    const lost = run('LOST', 'running');
    // Finished long ago, but a new worker of the same tip has just opened its output: every file of the run stays.
    const again = run('AGAIN', 'done');
    const soon = (Date.now() + 1.5 * DAY) / 1000;
    fs.utimesSync(again.out, soon, soon);
    const names = () => [...new Set(fs.readdirSync(path.dirname(lost.mark)).map((n) => n.split('-')[0]))].sort();
    expect(GQ.pruneRuns(root, { now: Date.now() + DAY / 2 })).toBe(0);
    expect(GQ.pruneRuns(root, { now: Date.now() + 2 * DAY })).toBe(4);
    expect(names()).toEqual(['AGAIN', 'LOST']);
    expect(fs.readdirSync(path.dirname(lost.mark))).toHaveLength(7);
  });

  it('a run whose mark cannot be read does not count as finished: its files stay the week', () => {
    const root = rootDir();
    const DAY = 24 * 3600_000;
    const f = GQ.runFiles(root, { project: '/p', track: 'BROKEN', sha: 'f'.repeat(40) });
    GQ.writeRun(f.mark, { pid: 7, status: 'done', exit: 0 });
    fs.writeFileSync(f.mark, '{"status":"done"');
    fs.writeFileSync(f.out, 'GREEN');
    expect(GQ.pruneRuns(root, { now: Date.now() + 2 * DAY })).toBe(0);
    expect(GQ.pruneRuns(root, { now: Date.now() + 8 * DAY })).toBe(2);
  });

  it('KS-S73: nothing is pruned through a linked runs folder, a linked root or a folder of another user', () => {
    const later = { now: Date.now() + 30 * 24 * 3600_000 };
    const withRun = () => {
      const root = rootDir();
      const { mark } = GQ.runFiles(root, { project: '/p', track: 'A', sha: 'e'.repeat(40) });
      GQ.writeRun(mark, { pid: 1, status: 'done', exit: 0 });
      return { root, mark };
    };
    const target = withRun();
    // The owner of the temp folders, as process.getuid gives it on POSIX; on Windows it is handed in, or no check runs.
    const uid = fs.lstatSync(target.root).uid;

    const linkedRuns = rootDir();
    fs.mkdirSync(linkedRuns, { recursive: true });
    fs.symlinkSync(path.join(target.root, GQ.RUNS_DIR), path.join(linkedRuns, GQ.RUNS_DIR), 'junction');
    expect(GQ.pruneRuns(linkedRuns, { ...later, uid })).toBe(0);

    const linkedRoot = path.join(linkedRuns, 'root-link');
    fs.symlinkSync(target.root, linkedRoot, 'junction');
    expect(GQ.pruneRuns(linkedRoot, { ...later, uid })).toBe(0);

    expect(GQ.pruneRuns(target.root, { ...later, uid: uid + 1 })).toBe(0);
    expect(fs.existsSync(target.mark)).toBe(true);
    // The same files under real folders of this user are pruned.
    expect(GQ.pruneRuns(target.root, { ...later, uid })).toBe(1);
  });

  it('old run files are pruned, new ones kept', () => {
    const root = rootDir();
    const { mark } = GQ.runFiles(root, { project: '/p', track: 'A', sha: 'e'.repeat(40) });
    GQ.writeRun(mark, { pid: 1, status: 'done', exit: 0 });
    expect(GQ.pruneRuns(root)).toBe(0);
    expect(GQ.pruneRuns(root, { now: Date.now() + 8 * 24 * 3600_000 })).toBe(1);
    expect(fs.existsSync(mark)).toBe(false);
  });
});
