// =============================================================
// loadSlots.test.ts: load-aware parallelism (lib/loadSlots.js, its use in lib/queueLogic.js and queue.mjs).
//
// The rule: all maxConcurrent slots at or above allSlotsFreeMemoryPct free memory (default 40), minSlots (default 1)
// at the hard load limit (minFreeMemoryPct, default 10), linear in between, rounded down; CPU optional; the lower of
// the two wins; unknown measurements never limit. The tests lock the rule where it is enforced: the pure function,
// selectNext/state/summaryView in queueLogic, and queue.mjs next/fill against a copy of a queue in a temporary folder
// with the measurement replaced by QUEUE_LOAD (vitest.config.mjs sets free=100 for every other test).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

type Load = { freeMemoryPct?: number | null; cpuPct?: number | null } | null;
type Slots = {
  active: boolean;
  slots: number;
  max: number;
  newSlots: number;
  limited: boolean;
  by: 'memory' | 'cpu' | null;
  reason: string | null;
  text: string;
};
type Settings = {
  adaptive: boolean;
  minSlots: number;
  allSlotsFreeMemoryPct: number | null;
  allSlotsCpuPct: number | null;
  minSlotsCpuPct: number | null;
};
type Task = {
  id: string;
  title: string;
  domain: string;
  class: 'K' | 'D' | 'D+' | 'U';
  status: string;
  mission?: string;
  value?: number;
};
type Queue = { tasks: Task[]; limits?: Record<string, unknown>; next_migr?: number; resolved?: string[] };

/* eslint-disable @typescript-eslint/no-require-imports */
const LS = require('../../../../plugin/scripts/orchestrator/lib/loadSlots') as {
  DEFAULTS: Settings;
  settingsFrom: (lg?: Partial<Settings> | null, env?: Record<string, string | undefined>) => Settings;
  cpuOn: (s: Settings) => boolean;
  loadSlots: (input: {
    maxSlots: number;
    running?: number;
    load?: Load;
    hardMinFreeMemoryPct?: number | null;
    settings?: Settings;
  }) => Slots;
  parseOverride: (env?: string) => { freeMemoryPct: number | null; cpuPct: number | null } | null;
  measure: (opt?: { cpu?: boolean; sampleMs?: number; env?: string }) => {
    freeMemoryPct: number | null;
    cpuPct: number | null;
  };
};
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  selectNext: (queue: Queue, now?: number, opt?: { uncommitted?: string[]; load?: Load }) => { id: string }[];
  loadSlotsFor: (queue: Queue, load: Load) => Slots;
  state: (
    queue: Queue,
    dailyUsage?: number,
    opt?: { load?: Load },
  ) => { canStart: number; loadSlots?: { slots: number; max: number; limited: boolean; text: string } };
  summaryView: (queue: Queue, opt?: { load?: Load; dailyUsage?: number }) => string[];
};
/* eslint-enable @typescript-eslint/no-require-imports */

// Settings as on Windows/Linux by default, independent of the machine (macOS turns the memory part off).
const S = (over: Partial<Settings> = {}): Settings => ({ ...LS.settingsFrom({}, {}), allSlotsFreeMemoryPct: 40, ...over });
const slots = (free: number | null, extra: Record<string, unknown> = {}) =>
  LS.loadSlots({ maxSlots: 5, load: { freeMemoryPct: free }, hardMinFreeMemoryPct: 10, settings: S(), ...extra });

describe('loadSlots (pure rule)', () => {
  it('all slots at or above allSlotsFreeMemoryPct, minSlots at the hard limit, linear and rounded down between', () => {
    expect(slots(80).slots).toBe(5);
    expect(slots(40).slots).toBe(5);
    expect(slots(40).limited).toBe(false);
    // 1 + floor(4 * (25 - 10) / 30) = 3
    expect(slots(25).slots).toBe(3);
    // 1 + floor(4 * 8 / 30) = 2
    expect(slots(18).slots).toBe(2);
    expect(slots(10).slots).toBe(1);
    expect(slots(2).slots).toBe(1); // below the hard limit: the floor (the hard guard stops starts separately)
    expect(slots(39.9).slots).toBe(4);
  });

  it('the reason says how many of how many and why', () => {
    const r = slots(18);
    expect(r.limited).toBe(true);
    expect(r.by).toBe('memory');
    expect(r.reason).toBe('2 of 5 slots: free memory 18 % (all slots from 40 %)');
    expect(r.text).toBe(r.reason);
    expect(slots(90).text).toBe('5 of 5 slots');
    expect(slots(90).reason).toBeNull();
  });

  it('new slots = effective slots minus the agents already running, never negative', () => {
    expect(slots(18, { running: 0 }).newSlots).toBe(2);
    expect(slots(18, { running: 1 }).newSlots).toBe(1);
    expect(slots(18, { running: 4 }).newSlots).toBe(0);
    expect(slots(90, { running: 3 }).newSlots).toBe(2);
  });

  it('the floor is never 0, and never above maxConcurrent', () => {
    expect(slots(1, { settings: S({ minSlots: 0 }) }).slots).toBe(1);
    expect(slots(1, { settings: S({ minSlots: 3 }) }).slots).toBe(3);
    expect(slots(1, { maxSlots: 2, settings: S({ minSlots: 3 }) }).slots).toBe(2);
    expect(slots(1, { maxSlots: 0 }).slots).toBe(0);
  });

  it('unknown or no measurement never limits; adaptive off gives the fixed max', () => {
    expect(slots(null).slots).toBe(5);
    expect(LS.loadSlots({ maxSlots: 5, load: null, settings: S() })).toMatchObject({ slots: 5, active: false });
    expect(slots(12, { settings: S({ adaptive: false }) })).toMatchObject({ slots: 5, active: false, limited: false });
    expect(slots(12, { settings: S({ allSlotsFreeMemoryPct: null }) }).slots).toBe(5);
  });

  it('without a hard limit the memory ramp starts at 0 %', () => {
    // 1 + floor(4 * 20 / 40) = 3
    expect(slots(20, { hardMinFreeMemoryPct: null }).slots).toBe(3);
    expect(slots(0, { hardMinFreeMemoryPct: null }).slots).toBe(1);
  });

  it('CPU: only with both thresholds; all slots at or below allSlotsCpuPct, floor at minSlotsCpuPct; the lower wins', () => {
    const cpu = S({ allSlotsCpuPct: 60, minSlotsCpuPct: 95 });
    expect(LS.cpuOn(cpu)).toBe(true);
    expect(LS.cpuOn(S())).toBe(false);
    expect(LS.cpuOn(S({ allSlotsCpuPct: 90, minSlotsCpuPct: 60 }))).toBe(false);
    const at = (free: number, busy: number | null, s = cpu) =>
      LS.loadSlots({ maxSlots: 5, load: { freeMemoryPct: free, cpuPct: busy }, hardMinFreeMemoryPct: 10, settings: s });
    expect(at(90, 50).slots).toBe(5);
    expect(at(90, 99).slots).toBe(1);
    // 1 + floor(4 * (95 - 80) / 35) = 2
    const r = at(90, 80);
    expect(r.slots).toBe(2);
    expect(r.by).toBe('cpu');
    expect(r.reason).toBe('2 of 5 slots: CPU 80 % busy (all slots at or below 60 %)');
    // Memory lower than CPU: memory is the reason.
    expect(at(12, 70).by).toBe('memory');
    // CPU set but not measured, or CPU off: only memory counts.
    expect(at(90, null).slots).toBe(5);
    expect(at(90, 99, S()).slots).toBe(5);
  });
});

describe('settingsFrom and the measurement', () => {
  it('defaults, config values and QUEUE_LOAD_ADAPTIVE (wins over the config)', () => {
    const d = LS.settingsFrom({}, {});
    expect(d).toMatchObject({ adaptive: true, minSlots: 1, allSlotsCpuPct: null, minSlotsCpuPct: null });
    expect(LS.settingsFrom({ adaptive: false }, {}).adaptive).toBe(false);
    expect(LS.settingsFrom({ adaptive: false }, { QUEUE_LOAD_ADAPTIVE: 'on' }).adaptive).toBe(true);
    expect(LS.settingsFrom({}, { QUEUE_LOAD_ADAPTIVE: 'off' }).adaptive).toBe(false);
    expect(LS.settingsFrom({}, { QUEUE_LOAD_ADAPTIVE: 'maybe' }).adaptive).toBe(true);
    expect(LS.settingsFrom({ allSlotsFreeMemoryPct: null }, {}).allSlotsFreeMemoryPct).toBeNull();
    expect(LS.settingsFrom({ allSlotsFreeMemoryPct: 55, minSlots: 2.7 }, {})).toMatchObject({
      allSlotsFreeMemoryPct: 55,
      minSlots: 2,
    });
    expect(LS.settingsFrom({ minSlots: -1 }, {}).minSlots).toBe(1);
  });

  it('QUEUE_LOAD gives free and cpu; the real measurement is a percentage; CPU only when asked', () => {
    expect(LS.parseOverride('free=12.5,cpu=80')).toEqual({ freeMemoryPct: 12.5, cpuPct: 80 });
    expect(LS.parseOverride('free=30,x=1')).toEqual({ freeMemoryPct: 30, cpuPct: null });
    expect(LS.parseOverride('')).toBeNull();
    expect(LS.measure({ env: 'free=7' })).toEqual({ freeMemoryPct: 7, cpuPct: null });
    const m = LS.measure({ env: '' });
    expect(m.freeMemoryPct).toBeGreaterThan(0);
    expect(m.freeMemoryPct).toBeLessThanOrEqual(100);
    expect(m.cpuPct).toBeNull();
    const c = LS.measure({ env: '', cpu: true, sampleMs: 50 });
    expect(c.cpuPct === null || (c.cpuPct >= 0 && c.cpuPct <= 100)).toBe(true);
  });
});

// ---- FL-10: whose load it is (the queue's tracks or other programs), an estimate from what the queue knows ----------

/* eslint-disable @typescript-eslint/no-require-imports */
const LA = require('../../../../plugin/scripts/orchestrator/lib/loadSlots') as {
  loadAttribution: (x: { running?: number; freeMemoryPct?: number | null; memGb?: number | null; trackGb?: number | null }) => {
    queueGb: number;
    usedGb: number;
    mostly: 'queue' | 'outside';
    text: string;
  } | null;
  loadSlots: (input: Record<string, unknown>) => Slots & { whose?: string };
  loadLine: (ls: unknown, running?: number) => string | null;
};
const MA = require('../../../../plugin/scripts/orchestrator/lib/machineAdvice') as { TRACK_GB: number };
/* eslint-enable @typescript-eslint/no-require-imports */

// FEEDBACK #67: the memory guard names what uses the memory: the top processes by memory (at most 5), from a fake list
// here (never the real tasklist or ps); a failing call gives no list and stops nothing.
describe('topProcesses and the Top memory line (#67)', () => {
  const TP = require('../../../../plugin/scripts/orchestrator/lib/loadSlots') as {
    parseProcessList: (text: string, platform: string) => Array<{ name: string; pid: number; mb: number }>;
    topProcesses: (x: Record<string, unknown>) => Array<{ name: string; pid: number; mb: number }> | null;
    topLines: (list: unknown) => string[];
    loadLine: (ls: unknown, running?: number, opt?: Record<string, unknown>) => string | null;
    settingsFrom: (lg: Record<string, unknown>, env: Record<string, string>) => Record<string, unknown>;
  }; // eslint-disable-line @typescript-eslint/no-require-imports
  // tasklist /fo csv /nh: the memory field's thousands separator follows the locale (comma, dot, space, no-break space).
  const WIN = [
    '"System Idle Process","0","Services","0","8 K"',
    '"tsc.exe","4120","Console","1","3,812,345 K"',
    '"tsc.exe","5230","Console","1","3.790.100 K"',
    '"node.exe","77","Console","1","512 000 K"',
    '"Code.exe","900","Console","1","1 024 000 K"',
    '"chrome.exe","901","Console","1","2,048,000 K"',
    '"svchost.exe","902","Services","0","20,480 K"',
    'garbage line',
  ].join('\r\n');
  const PS = ['  4120 3812345 /usr/bin/tsc', '    77  512000 node', 'bad', '  901 2048000 chrome'].join('\n');

  it('parses tasklist (any thousands separator) and ps; lines it cannot read are left out', () => {
    const w = TP.parseProcessList(WIN, 'win32');
    expect(w).toHaveLength(7);
    expect(w[1]).toEqual({ name: 'tsc.exe', pid: 4120, mb: 3723 });
    expect(w.find((p) => p.pid === 77)?.mb).toBe(500);
    expect(TP.parseProcessList(PS, 'linux')).toEqual([
      { name: 'tsc', pid: 4120, mb: 3723 },
      { name: 'node', pid: 77, mb: 500 },
      { name: 'chrome', pid: 901, mb: 2000 },
    ]);
  });

  it('the top five by memory, largest first, from the command for the platform', () => {
    const calls: string[][] = [];
    const run = (cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      return WIN;
    };
    const top = TP.topProcesses({ platform: 'win32', run })!;
    expect(top.map((p) => p.pid)).toEqual([4120, 5230, 901, 900, 77]);
    expect(calls[0][0]).toBe('tasklist');
    TP.topProcesses({ platform: 'darwin', run: (cmd: string, args: string[]) => (calls.push([cmd, ...args]), PS) });
    expect(calls[1][0]).toBe('ps');
  });

  it('fail-open: a throwing call, empty output or a faked measurement (QUEUE_LOAD) gives no list', () => {
    expect(TP.topProcesses({ platform: 'win32', run: () => { throw new Error('no tasklist'); } })).toBeNull();
    expect(TP.topProcesses({ platform: 'linux', run: () => '' })).toBeNull();
    expect(TP.topProcesses({ platform: 'win32', fake: 'free=5' })).toBeNull();
    expect(TP.topLines(null)).toEqual([]);
  });

  it('the LOAD line names them under it, each line within 110 characters; loadGuard.topProcesses false drops it', () => {
    const top = TP.topProcesses({ platform: 'win32', run: () => WIN });
    expect(TP.topLines(top)[0]).toMatch(/^Top memory now: tsc\.exe 3723 MB \(pid 4120\), tsc\.exe 3701 MB \(pid 5230\), /);
    const S2 = (over: Record<string, unknown>) => ({ ...TP.settingsFrom(over, {}), allSlotsFreeMemoryPct: 40 });
    expect(TP.settingsFrom({}, {}).topProcesses).toBe(true);
    const on = LA.loadSlots({ maxSlots: 5, running: 2, load: { freeMemoryPct: 18 }, hardMinFreeMemoryPct: 10, settings: S2({}) });
    const line = TP.loadLine(on, 2, { top })!;
    expect(line).toContain('\n  Top memory now: tsc.exe 3723 MB (pid 4120)');
    expect(line).toContain('node.exe 500 MB (pid 77)');
    for (const l of line.split('\n')) expect(l.length).toBeLessThanOrEqual(110);
    const off = LA.loadSlots({ maxSlots: 5, running: 2, load: { freeMemoryPct: 18 }, hardMinFreeMemoryPct: 10, settings: S2({ topProcesses: false }) });
    expect(TP.loadLine(off, 2, { top })).not.toContain('Top memory');
    const STD = (require('../../../../plugin/scripts/orchestrator/lib/queueConfig') as { STANDARD: { loadGuard: Record<string, unknown> } }).STANDARD; // eslint-disable-line @typescript-eslint/no-require-imports
    expect(STD.loadGuard.topProcesses).toBe(true);
  });

  it('the gate run LOAD line names them too', () => {
    const GL = require('../../../../plugin/scripts/orchestrator/lib/gateLoad.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const top = TP.topProcesses({ platform: 'win32', run: () => WIN });
    expect(GL.loadLine({ red: true, minFreePct: 4, limitPct: 10, top })).toContain('Top memory now: tsc.exe 3723 MB (pid 4120)');
    expect(GL.loadLine({ red: true, minFreePct: 4, limitPct: 10, top: null })).not.toContain('Top memory');
  });
});

describe('loadAttribution and the LOAD line (FL-10)', () => {
  // 32 GB, 18 % free: about 26.2 GB in use.
  const at = (running: number, extra: Record<string, unknown> = {}) =>
    LA.loadAttribution({ running, freeMemoryPct: 18, memGb: 32, trackGb: 0.7, ...extra });

  it('reuses the per-track estimate from machineAdvice (0.1 GB agent + 0.6 GB quick check)', () => {
    expect(MA.TRACK_GB).toBeCloseTo(0.7);
  });

  it('load mostly from outside the queue: 2 tracks of about 0.7 GB against 26 GB in use', () => {
    const a = at(2)!;
    expect(a.mostly).toBe('outside');
    expect(a.queueGb).toBeCloseTo(1.4);
    expect(a.usedGb).toBeCloseTo(26.2);
    expect(a.text).toContain("the queue's 2 tracks use about 1.4 GB of 26.2 GB in use");
    expect(a.text).toContain('most is outside the queue');
    expect(a.text.match(/estimate/g)?.length).toBe(1);
  });

  it('load mostly from the queue: 30 tracks of 0.7 GB on a 32 GB machine', () => {
    const a = at(30)!;
    expect(a.mostly).toBe('queue');
    expect(a.text).toContain("most is the queue's");
  });

  it('no track running: all of it is outside the queue', () => {
    const a = at(0)!;
    expect(a.mostly).toBe('outside');
    expect(a.queueGb).toBe(0);
    expect(a.text).toContain('no queue track runs');
    expect(a.text).toContain('outside the queue');
  });

  it('the estimate unknown (no total memory or no per-track figure): no attribution, the line unchanged', () => {
    expect(at(2, { memGb: null })).toBeNull();
    expect(at(2, { trackGb: null })).toBeNull();
    expect(at(2, { freeMemoryPct: null })).toBeNull();
    const plain = LA.loadSlots({ maxSlots: 5, running: 2, load: { freeMemoryPct: 18 }, hardMinFreeMemoryPct: 10, settings: S() });
    expect(plain.whose).toBeUndefined();
    expect(plain.reason).toBe('2 of 5 slots: free memory 18 % (all slots from 40 %)');
    expect(LA.loadLine(plain, 2)).not.toContain('Whose');
  });

  it('loadSlots and the LOAD line carry the attribution when total memory is known', () => {
    const ls = LA.loadSlots({ maxSlots: 5, running: 2, load: { freeMemoryPct: 18, memGb: 32 }, hardMinFreeMemoryPct: 10, settings: S() });
    expect(ls.reason).toBe('2 of 5 slots: free memory 18 % (all slots from 40 %)');
    expect(ls.whose).toContain("the queue's 2 tracks use about 1.4 GB");
    const line = LA.loadLine(ls, 2)!;
    expect(line).toContain(`\n  Whose: ${ls.whose}`);
    // show cuts each line at 110 characters; the attribution must survive that.
    for (const l of line.split('\n')) expect(l.length).toBeLessThanOrEqual(110);
  });

  it('a hint that fits the cause: one short clause, never a question (FL-10 item 2)', () => {
    const out = at(2) as unknown as { hint: string };
    const queue = at(30) as unknown as { hint: string };
    const none = at(0) as unknown as { hint: string };
    expect(out.hint).toBe('close other programs or wait');
    expect(none.hint).toBe('close other programs or wait');
    expect(queue.hint).toBe('wait for a track to finish');
    for (const h of [out.hint, queue.hint]) expect(h).not.toContain('?');
    const ls = LA.loadSlots({ maxSlots: 5, running: 2, load: { freeMemoryPct: 18, memGb: 32 }, hardMinFreeMemoryPct: 10, settings: S() });
    const line = LA.loadLine(ls, 2)!;
    expect(line).toContain('\n  Close other programs or wait.');
    for (const l of line.split('\n')) expect(l.length).toBeLessThanOrEqual(110);
  });

  it('loadGuard.labelOutside: on by default; off gives the line of before exactly (FL-10 item 3)', () => {
    const SA = (over: Record<string, unknown>) => ({ ...LS.settingsFrom(over as never, {}), allSlotsFreeMemoryPct: 40 });
    expect((LS.settingsFrom({}, {}) as unknown as { labelOutside: boolean }).labelOutside).toBe(true);
    expect((LS.settingsFrom({ labelOutside: false } as never, {}) as unknown as { labelOutside: boolean }).labelOutside).toBe(false);
    const input = { maxSlots: 5, running: 2, hardMinFreeMemoryPct: 10 };
    const off = LA.loadSlots({ ...input, load: { freeMemoryPct: 18, memGb: 32 }, settings: SA({ labelOutside: false }) });
    const before = LA.loadSlots({ ...input, load: { freeMemoryPct: 18 }, settings: SA({}) });
    expect(off.whose).toBeUndefined();
    expect(off).toEqual(before);
    expect(LA.loadLine(off, 2)).toBe(LA.loadLine(before, 2));
    const STD = (require('../../../../plugin/scripts/orchestrator/lib/queueConfig') as { STANDARD: { loadGuard: Record<string, unknown> } }).STANDARD; // eslint-disable-line @typescript-eslint/no-require-imports
    expect(STD.loadGuard.labelOutside).toBe(true);
  });

  it('the hard load guard ("THE MACHINE IS FULL") says whose load it is too, and not without the total memory', () => {
    const G = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as { loadGuard: (q: unknown, l: unknown) => { stop: boolean; message?: string } }; // eslint-disable-line @typescript-eslint/no-require-imports
    const q = {
      tasks: [{ id: 'R0', title: 'R', domain: 'd', class: 'K', status: 'running', mission: 'm' }],
      limits: { maxConcurrent: 4, maxDPlus: 2, maxPerDomain: 7, maxDb: 6, minFreeMemoryPct: 10 },
      resolved: [],
    };
    const full = G.loadGuard(q, { freeMemoryPct: 4, memGb: 32 });
    expect(full.stop).toBe(true);
    expect(full.message).toContain("\n  Whose: the queue's 1 track uses about 0.7 GB of 30.7 GB in use (estimate)");
    expect(G.loadGuard(q, { freeMemoryPct: 4 }).message).not.toContain('Whose');
  });

  it('QUEUE_LOAD can give the total memory (mem=<GB>); without it the override stays as before', () => {
    expect(LS.parseOverride('free=18,mem=32')).toEqual({ freeMemoryPct: 18, cpuPct: null, memGb: 32 });
    expect(LS.parseOverride('free=18')).toEqual({ freeMemoryPct: 18, cpuPct: null });
    const m = LS.measure({ env: '' }) as { memGb?: number | null };
    expect(m.memGb).toBeGreaterThan(0);
  });
});

// ---- queueLogic: selectNext, state and show use the slot count when a measurement is given ----------------------

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  ...extra,
});
const darwin = process.platform === 'darwin'; // the memory ramp is off there by default
const four = (running = 0): Queue => ({
  tasks: [
    ...['A', 'B', 'C', 'D'].map((id) => task(id)),
    ...Array.from({ length: running }, (_, i) => task(`R${i}`, { status: 'running' })),
  ],
  // The all-slots line pinned at 40 (outside macOS) so the numbers below do not move with the shipped default (LG-1: 15).
  limits: { maxConcurrent: 4, maxDPlus: 2, maxPerDomain: 7, maxDb: 6, minFreeMemoryPct: 10, ...(darwin ? {} : { allSlotsFreeMemoryPct: 40 }) },
  resolved: [],
});

describe('queueLogic with the load', () => {
  it('selectNext opens fewer slots under load, all without a measurement or with enough memory', () => {
    expect(L.selectNext(four()).length).toBe(4);
    expect(L.selectNext(four(), Date.now(), { load: { freeMemoryPct: 90 } }).length).toBe(4);
    // 1 + floor(3 * 10 / 30) = 2 of 4
    expect(L.selectNext(four(), Date.now(), { load: { freeMemoryPct: 20 } }).length).toBe(darwin ? 4 : 2);
    // One already runs: 2 slots minus 1 = 1 new.
    expect(L.selectNext(four(1), Date.now(), { load: { freeMemoryPct: 20 } }).length).toBe(darwin ? 3 : 1);
  });

  it('loadSlotsFor uses maxConcurrent, running agents and the queue\'s hard limit', () => {
    if (darwin) return;
    const r = L.loadSlotsFor(four(1), { freeMemoryPct: 20 });
    expect(r).toMatchObject({ slots: 2, max: 4, newSlots: 1, limited: true });
    // A higher hard limit moves the bottom of the ramp: 1 + floor(3 * 5 / 15) = 2 at 30 % with a 25 % limit.
    const q = four();
    q.limits!.minFreeMemoryPct = 25;
    expect(L.loadSlotsFor(q, { freeMemoryPct: 30 }).slots).toBe(2);
  });

  it('state has loadSlots with the reason; show prints a LOAD line only when limited', () => {
    if (darwin) return;
    const t = L.state(four(), 0, { load: { freeMemoryPct: 20 } });
    expect(t.canStart).toBe(2);
    expect(t.loadSlots).toMatchObject({ slots: 2, max: 4, limited: true });
    expect(t.loadSlots!.text).toBe('2 of 4 slots: free memory 20 % (all slots from 40 %)');
    expect(L.state(four(), 0, { load: { freeMemoryPct: 90 } }).loadSlots).toMatchObject({ limited: false });
    expect(L.state(four(), 0).loadSlots).toBeUndefined();
    const show = L.summaryView(four(), { load: { freeMemoryPct: 20 }, dailyUsage: 0 }).join('\n');
    expect(show).toContain('LOAD: 2 of 4 slots: free memory 20 %');
    expect(show).toMatch(/STARTABLE NOW \(2;/);
    expect(L.summaryView(four(), { load: { freeMemoryPct: 90 }, dailyUsage: 0 }).join('\n')).not.toContain('LOAD:');
  });

  it('the LOAD line says it is "now", not capacity, that other programs use the memory, and names the setting (#17)', () => {
    if (darwin) return;
    const show = L.summaryView(four(), { load: { freeMemoryPct: 20 }, dailyUsage: 0 }).join('\n');
    expect(show).toContain('\n  Now (what free memory allows at this moment), not capacity: other programs use the memory.\n');
    // LG-1: the setting is named as the exact commands that change it (lib/limitHint.js changeLines).
    expect(show).toContain('\n  Change: ravenseat settings set loadGuard.allSlotsFreeMemoryPct <n> (lower = more slots at low free memory).\n');
    expect(show).toContain('\n  Hard stop: ravenseat limit minFreeMemoryPct <n> (no new starts below it).');
    // Each line fits the 110 characters show cuts at, so nothing of the reason is lost.
    expect(show.split('\n').filter((l) => l.endsWith('…'))).toEqual([]);
  });

  it('a ready task that waits only on the load gets that as its blocker, in state and show (finding #40)', () => {
    if (darwin) return;
    const WAIT = 'ready, waiting on the load guard (free memory 20 %, all slots from 40 %)';
    // 2 running, 2 of 4 slots at 20 %: no new slot, so every ready task waits on the load.
    const t = L.state(four(2), 0, { load: { freeMemoryPct: 20 } });
    expect(t.canStart).toBe(0);
    expect(t.blocked.map((b: { blockers: string[] }) => b.blockers)).toEqual([[WAIT], [WAIT], [WAIT], [WAIT]]);
    // One new slot: the task that starts is not blocked, the other three wait on the load.
    expect(L.state(four(1), 0, { load: { freeMemoryPct: 20 } }).blocked.map((b: { blockers: string[] }) => b.blockers[0])).toEqual([WAIT, WAIT, WAIT]);
    const show = L.summaryView(four(2), { load: { freeMemoryPct: 20 }, dailyUsage: 0 }).join('\n');
    expect(show).toContain(`STARTABLE NOW (0):\n  ${WAIT}: A, B, C, D`);
    // The hard load guard says it too (4 %: below the idle floor of 5 %, so it stops also with none running, IN-14).
    const full = L.state(four(), 0, { load: { freeMemoryPct: 4 } });
    expect(full.blocked[0].blockers[0]).toBe('ready, waiting on the load guard (free memory 4 %, below the minimum 10 %: the machine is full)');
  });
});

// ---- queue.mjs next and fill against a copy -----------------------------------------------------------------------

describe('queue.mjs: load-aware next and fill', () => {
  const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
  const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
  const temporary: string[] = [];
  afterAll(() => temporary.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

  function setup() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-loadslots-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    seedQueue(folder, { tasks: four().tasks, limits: four().limits, extra: { next_migr: 100 } });
    // Fixed settings so the test is the same on every platform.
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ loadGuard: { minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 40 } }));
    fs.mkdirSync(path.join(folder, 'docs'));
    fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
    const run = (args: string[], load: string, extra: Record<string, string> = {}) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          QUEUE_FOLDER: folder,
          QUEUE_CONFIG: configFile,
          QUEUE_ROOT: folder,
          QUEUE_GIT: repo,
          QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
          QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
          QUEUE_LOAD: load,
          ...extra,
        },
      });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const running = () =>
      (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue).tasks.filter(
        (x) => x.status === 'running',
      ).length;
    return { folder, run, running, scratch: path.join(folder, 'scratch') };
  }

  it('next proposes 2 of 4 at 20 % free memory and says why; QUEUE_LOAD_ADAPTIVE=off gives all 4', () => {
    const { run } = setup();
    const r = run(['next'], 'free=20');
    expect(r.code).toBe(0);
    expect(r.out).toContain('LOAD: 2 of 4 slots: free memory 20 % (all slots from 40 %)');
    expect(r.out.split('\n').filter((l) => /^[A-D] /.test(l)).length).toBe(2);
    const off = run(['next'], 'free=20', { QUEUE_LOAD_ADAPTIVE: 'off' });
    expect(off.out).not.toContain('LOAD:');
    expect(off.out.split('\n').filter((l) => /^[A-D] /.test(l)).length).toBe(4);
    const free = run(['next'], 'free=60');
    expect(free.out).not.toContain('LOAD:');
    expect(free.out.split('\n').filter((l) => /^[A-D] /.test(l)).length).toBe(4);
  });

  it('fill starts 2 under load, then none while they run, and --over-load starts the rest', () => {
    const { run, running, scratch } = setup();
    const f = run(['fill', '--scratchpad', scratch], 'free=20');
    expect(f.error).toBe('');
    expect(f.code).toBe(0);
    expect(f.out).toContain('LOAD: 2 of 4 slots');
    expect(running()).toBe(2);
    const again = run(['fill', '--scratchpad', scratch], 'free=20');
    expect(again.out).toMatch(/Nothing can start now/);
    expect(again.out).toContain('LOAD: 2 of 4 slots');
    expect(running()).toBe(2);
    expect(run(['fill', '--scratchpad', scratch, '--over-load'], 'free=20').code).toBe(0);
    expect(running()).toBe(4);
    // Three fills, each running make-queue-common and make-mission: slow on a loaded machine.
  }, 180_000);

  it('state shows loadSlots; limit shows the slots now', () => {
    const { run } = setup();
    const s = JSON.parse(run(['state'], 'free=20').out) as { loadSlots?: { text: string } };
    expect(s.loadSlots?.text).toBe('2 of 4 slots: free memory 20 % (all slots from 40 %)');
    expect(run(['limit'], 'free=20').out).toContain('slots now: 2 of 4 slots: free memory 20 %');
  });
});

describe('the fix task for a red base goes ahead of the slots (test round 2: M14)', () => {
  const base = (over: Record<string, unknown> = {}) => task('BASE-1', { added_by: 'base gate', value: 10, ...over });
  const review = (id: string) => task(id, { status: 'review' });
  const queue = (tasks: unknown[], max = 2) => ({ tasks, limits: { maxConcurrent: max, maxDPlus: 2, maxPerDomain: 7, maxDb: 6, minFreeMemoryPct: 10 }, resolved: [] });
  it('deliveries that cannot merge hold every slot: the fix task still starts, and nothing else does', () => {
    const ids = L.selectNext(queue([review('R0'), review('R1'), task('A'), base()]) as never).map((v) => v.id);
    expect(ids).toEqual(['BASE-1']);
  });
  it('also when the load has closed the slots, and for the fix task from the CI watch', () => {
    const q = queue([task('A'), base()], 5);
    if (!darwin) expect(L.selectNext(q as never, Date.now(), { load: { freeMemoryPct: 11 } }).map((v) => v.id)).toContain('BASE-1');
    const ci = queue([review('R0'), review('R1'), task('CI-1', { added_by: 'ci watch' })]);
    expect(L.selectNext(ci as never).map((v) => v.id)).toEqual(['CI-1']);
  });
  it('an ordinary task of the same value still waits for a slot', () => {
    const q = queue([review('R0'), review('R1'), task('A', { value: 10 })]);
    expect(L.selectNext(q as never)).toEqual([]);
  });
});
