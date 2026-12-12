// =============================================================
// machineSample.test.ts: the periodic machine sample (S9, lib/machineSample.js) the board server writes while it runs.
//
// Locks: off by default (0, missing or not a number writes nothing); a sample is a `load` row with command "sample"
// (free memory, CPU, running tracks, no slots, never stopped); the interval is read on every tick, so a change in the
// gear takes effect without a restart; a failing measure or append never throws; the CPU reading does not block.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MS = require('../../../../plugin/scripts/orchestrator/lib/machineSample.js');
const C = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

const MIN = 60_000;

describe('machine sample (S9)', () => {
  it('the default is off: STANDARD has metrics.machineSampleMin 0', () => {
    expect(C.STANDARD.metrics.machineSampleMin).toBe(0);
    expect(MS.minutesFrom({ metrics: {} })).toBe(0);
    expect(MS.minutesFrom({ metrics: { machineSampleMin: 'x' } })).toBe(0);
    expect(MS.minutesFrom({ metrics: { machineSampleMin: -3 } })).toBe(0);
    expect(MS.minutesFrom({ metrics: { machineSampleMin: 5 } })).toBe(5);
    expect(MS.minutesFrom(null)).toBe(0);
  });

  it('sampleRow is a load row with command "sample" and no slots or stop', () => {
    const r = MS.sampleRow({ time: '2026-11-20T10:00:00.000Z', load: { freeMemoryPct: 42.5, cpuPct: 17 }, running: 2 });
    expect(r).toMatchObject({
      time: '2026-11-20T10:00:00.000Z',
      event: 'load',
      command: 'sample',
      free_memory_pct: 42.5,
      cpu_pct: 17,
      running: 2,
      slots: null,
      stopped: false,
    });
    expect(JSON.stringify(r).length).toBeLessThan(250);
  });

  it('writes one row per interval, reads the interval on every tick, writes nothing while 0', async () => {
    let minutes = 0;
    let now = 0;
    const rows: { command: string }[] = [];
    const s = MS.startMachineSample({
      minutes: () => minutes,
      measure: async () => ({ freeMemoryPct: 50, cpuPct: 10 }),
      append: (r: { command: string }) => rows.push(r),
      running: () => 1,
      now: () => now,
      schedule: () => ({ unref() {} }),
    });
    await s.tick();
    expect(rows).toHaveLength(0);
    minutes = 5;
    now = 1 * MIN;
    await s.tick(); // the first tick after it is turned on samples
    expect(rows).toHaveLength(1);
    now = 4 * MIN;
    await s.tick();
    expect(rows).toHaveLength(1);
    now = 6 * MIN;
    await s.tick();
    expect(rows).toHaveLength(2);
    minutes = 0;
    now = 60 * MIN;
    await s.tick();
    expect(rows).toHaveLength(2);
    s.stop();
  });

  it('a failing measure or append never throws', async () => {
    const s = MS.startMachineSample({
      minutes: () => 1,
      measure: async () => {
        throw new Error('no');
      },
      append: () => {
        throw new Error('no');
      },
      now: () => 0,
      schedule: () => ({ unref() {} }),
    });
    await expect(s.tick()).resolves.toBe(false);
    const t = MS.startMachineSample({
      minutes: () => {
        throw new Error('no config');
      },
      measure: async () => ({ freeMemoryPct: 1, cpuPct: 1 }),
      append: () => true,
      now: () => 0,
      schedule: () => ({ unref() {} }),
    });
    await expect(t.tick()).resolves.toBe(false);
  });

  it('measureLoad gives free memory and CPU without blocking the thread', async () => {
    const m = await MS.measureLoad({ sampleMs: 20 });
    expect(typeof m.freeMemoryPct === 'number' || m.freeMemoryPct === null).toBe(true);
    expect(typeof m.cpuPct === 'number' || m.cpuPct === null).toBe(true);
  });
});

// FR-22: on 06.12 the disk hit 0 GB and tracks could not commit. The free-disk floor (loadGuard.minFreeDiskGb, default
// 5) holds new starts with one line naming free GB and the tidy command; the measurement reads free disk.
describe('the free-disk floor (FR-22)', () => {
  const LS = require('../../../../plugin/scripts/orchestrator/lib/loadSlots.js');
  const load = (freeDiskGb: number | null) => ({ freeMemoryPct: 90, cpuPct: null, freeDiskGb, diskRoot: 'C:\\' });

  it('free disk under loadGuard.minFreeDiskGb holds starts with a line naming free GB and ravenseat tidy --execute', () => {
    const settings = LS.settingsFrom({ minFreeDiskGb: 5 }, {});
    const ls = LS.loadSlots({ maxSlots: 3, running: 0, load: load(2.4), settings });
    expect(ls).toMatchObject({ limited: true, by: 'disk', slots: 0, newSlots: 0 });
    const line = LS.loadLine(ls, 0, { top: null });
    expect(line).toMatch(/THE DISK IS FULL/);
    expect(line).toMatch(/2\.4 GB free/);
    expect(line).toMatch(/below 5 GB/);
    expect(line).toMatch(/ravenseat tidy --execute/);
    // A hard floor: the adaptive switch does not turn it off.
    const off = LS.loadSlots({ maxSlots: 3, load: load(2.4), settings: LS.settingsFrom({ minFreeDiskGb: 5, adaptive: false }, {}) });
    expect(off.newSlots).toBe(0);
  });

  it('above the floor, with an unknown disk, or with the floor at 0 there is no hold', () => {
    const settings = LS.settingsFrom({ minFreeDiskGb: 5 }, {});
    expect(LS.loadSlots({ maxSlots: 3, load: load(5.1), settings })).toMatchObject({ limited: false, newSlots: 3 });
    expect(LS.loadSlots({ maxSlots: 3, load: load(null), settings })).toMatchObject({ limited: false, newSlots: 3 });
    expect(LS.loadSlots({ maxSlots: 3, load: load(1), settings: LS.settingsFrom({ minFreeDiskGb: 0 }, {}) }).newSlots).toBe(3);
    expect(LS.diskHold({ freeDiskGb: 9, minFreeDiskGb: 5 })).toBe(null);
  });

  it('the default floor is 5 GB, and diskHold gives the same line for a full gate run', () => {
    expect(LS.DEFAULTS.minFreeDiskGb).toBe(5);
    expect(LS.settingsFrom({}, {}).minFreeDiskGb).toBe(5);
    const h = LS.diskHold({ freeDiskGb: 0.3, minFreeDiskGb: 5, root: 'D:\\' });
    expect(h.line).toMatch(/0\.3 GB free on D:\\/);
    expect(h.line).toMatch(/ravenseat tidy --execute/);
  });

  it('QUEUE_LOAD disk=<GB> replaces the disk reading; an override without it reads no disk', () => {
    expect(LS.parseOverride('free=50,disk=3').freeDiskGb).toBe(3);
    expect(LS.parseOverride('free=50').freeDiskGb).toBe(undefined);
    expect(LS.measure({ env: 'free=100' }).freeDiskGb ?? null).toBe(null);
  });

  it('measure and measureLoad read free disk on the drive of the working folder', async () => {
    const m = LS.measure({ env: '' });
    expect(typeof m.freeDiskGb === 'number' || m.freeDiskGb === null).toBe(true);
    const s = await MS.measureLoad({ sampleMs: 5, env: '' });
    expect(typeof s.freeDiskGb === 'number' || s.freeDiskGb === null).toBe(true);
    expect(LS.freeDisk(process.cwd(), { statfs: () => ({ bavail: 2 * 1024 ** 2, bsize: 1024 }) })?.freeGb).toBe(2);
    expect(
      LS.freeDisk(process.cwd(), {
        statfs: () => {
          throw new Error('no');
        },
      }),
    ).toBe(null);
  });
});
