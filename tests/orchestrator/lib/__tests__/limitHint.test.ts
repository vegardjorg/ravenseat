// =============================================================
// limitHint.test.ts: how to change a ceiling (LG-1, lib/limitHint.js and its use in the LOAD line).
//
// A round where the memory limit cuts slots prints the exact commands once; after K limited rounds of the last N within
// the window (the load rows in the time log) one over-time hint shows, and not before; the hard stop shows it at once.
// The same helper names the commands for the maxConcurrent ceiling and the gate slots.
// =============================================================
import { describe, expect, it } from 'vitest';

type Hint = {
  parts: Array<{ kind: string; rounds: number; limited: number; sharePct: number }>;
  rounds: number;
  limited: number;
  stopped: number;
  sharePct: number;
  typicalFreePct: number | null;
  text: string;
  board: string;
};
/* eslint-disable @typescript-eslint/no-require-imports */
const MH = require('../../../../plugin/scripts/orchestrator/lib/limitHint') as {
  DEFAULT_ALL_SLOTS_PCT: number;
  ceilingLines: (kind?: string, o?: { cli?: string; queueOwn?: boolean }) => string[];
  hasChangeLines: (text: unknown) => boolean;
  limitedLines: (x: { reason: string; kind?: string; cli?: string; queueOwn?: boolean }) => string[];
  overTimeHint: (
    rows: unknown[],
    o?: { now?: number; k?: number; n?: number; windowMin?: number; withCommands?: boolean; printed?: string[]; queueOwn?: boolean },
  ) => Hint | null;
  slotsFull: (use: { available: number }, queue: unknown, blockers: (o: unknown) => string[]) => boolean;
  fullLines: (max: number) => string[];
  lowAllSlotsProblem: (x: { allSlotsPct: number | null; hardPct: number | null }) => { message: string; fix: string } | null;
  doctorRows: (x: { config?: unknown; queue?: unknown }) => Array<{ status: string; name: string; message: string }>;
};
const LS = require('../../../../plugin/scripts/orchestrator/lib/loadSlots') as {
  settingsFrom: (lg: Record<string, unknown>, env: Record<string, string>) => Record<string, unknown>;
  loadSlots: (input: Record<string, unknown>) => { limited: boolean; reason: string | null };
  loadLine: (ls: unknown, running?: number, opt?: Record<string, unknown>) => string | null;
};
/* eslint-enable @typescript-eslint/no-require-imports */

const SET = 'ravenseat settings set loadGuard.allSlotsFreeMemoryPct <n>';
const HARD = 'ravenseat limit minFreeMemoryPct <n>';

describe('a limited round prints the commands (LG-1)', () => {
  const settings = { ...LS.settingsFrom({ topProcesses: false }, {}), allSlotsFreeMemoryPct: 15 };
  const limited = LS.loadSlots({ maxSlots: 4, running: 0, load: { freeMemoryPct: 12 }, hardMinFreeMemoryPct: 10, settings });

  it('the LOAD line names both commands, once', () => {
    expect(limited.limited).toBe(true);
    const line = LS.loadLine(limited, 0)!;
    expect(line).toContain(SET);
    expect(line).toContain('lower = more slots at low free memory');
    expect(line).toContain(HARD);
    expect(line.split(SET).length - 1).toBe(1);
    // show cuts each line at 110 characters; the commands must survive that.
    for (const l of line.split('\n')) expect(l.length).toBeLessThanOrEqual(110);
  });

  it('no limit, no line and no commands', () => {
    const open = LS.loadSlots({ maxSlots: 4, running: 0, load: { freeMemoryPct: 30 }, hardMinFreeMemoryPct: 10, settings });
    expect(LS.loadLine(open, 0)).toBeNull();
  });

  it('limitedLines is the shared message (the gate queue reuses it); the queue\'s own value names the limit command', () => {
    const lines = MH.limitedLines({ reason: '2 of 4 slots: free memory 12 % (all slots from 15 %)' });
    expect(lines[0]).toBe('limited: 2 of 4 slots: free memory 12 % (all slots from 15 %).');
    expect(lines.join('\n')).toContain(SET);
    expect(lines.join('\n')).toContain(HARD);
    expect(MH.hasChangeLines(lines.join('\n'))).toBe(true);
    expect(MH.hasChangeLines('LOAD: 2 of 4 slots')).toBe(false);
    const own = MH.limitedLines({ reason: 'x', queueOwn: true }).join('\n');
    expect(own).toContain('ravenseat limit allSlotsFreeMemoryPct <n>');
    expect(own).not.toContain(SET);
  });

  it('the other ceilings: maxConcurrent and the gate slots name their commands', () => {
    // SLOT-COUNT-1: one line with the command; the longer text is for `ravenseat explain`.
    expect(MH.fullLines(4)).toEqual(['All 4 slots are taken (more: ravenseat limit maxConcurrent <n>).']);
    expect(MH.ceilingLines('maxConcurrent').join('\n')).toContain('Review tasks being merged hold a slot; ones being received or that wait (SET ASIDE lines) do not.');
    expect(MH.ceilingLines('gateSlots').join('\n')).toContain('ravenseat settings set gateQueue.slots <n>');
    for (const k of ['memory', 'maxConcurrent', 'gateSlots'])
      for (const l of MH.ceilingLines(k)) expect(`  ${l}`.length).toBeLessThanOrEqual(110);
  });

  it('slotsFull: every slot taken and a ready task waits; not when the waiting ones are blocked or a slot is free', () => {
    const q = { tasks: [{ id: 'A', status: 'waiting' }, { id: 'B', status: 'running' }] };
    expect(MH.slotsFull({ available: 0 }, q, () => [])).toBe(true);
    expect(MH.slotsFull({ available: 0 }, q, () => ['waiting on X'])).toBe(false);
    expect(MH.slotsFull({ available: 1 }, q, () => [])).toBe(false);
  });
});

describe('the over-time hint after K limited rounds, not before (LG-1)', () => {
  const NOW = Date.parse('2026-12-07T12:00:00Z');
  const row = (minAgo: number, extra: Record<string, unknown> = {}) => ({
    time: new Date(NOW - minAgo * 60_000).toISOString(),
    event: 'load',
    command: 'fill',
    free_memory_pct: 30,
    limited_by: null,
    stopped: false,
    ...extra,
  });
  const cut = (minAgo: number, free = 12, command = 'fill') => row(minAgo, { limited_by: 'memory', free_memory_pct: free, command });

  it('2 limited rounds of 6: no hint; the 3rd: the hint with share, typical free memory and the commands', () => {
    const two = [row(50), row(40), row(30), cut(20, 11), row(10), cut(5, 13, 'pulse')];
    expect(MH.overTimeHint(two, { now: NOW })).toBeNull();
    const three = [...two.slice(1), cut(1, 12)];
    const h = MH.overTimeHint(three, { now: NOW })!;
    expect(h).toMatchObject({ rounds: 6, limited: 3, stopped: 0, sharePct: 50, typicalFreePct: 12 });
    expect(h.text).toContain('slots were cut in 3 of the last 6 rounds (50 %');
    expect(h.text).toContain('typical free memory 12 %');
    expect(h.text).toContain(SET);
    expect(h.text).toContain(HARD);
    expect(h.text).toContain('Nothing is changed automatically');
    expect(h.board).toContain('slots cut in 3 of the last 6 rounds');
    expect(h.board).toContain(SET);
  });

  it('rounds outside the window, start and sample rows, and --over-load rows do not count', () => {
    const rows = [cut(90), cut(80), cut(70), row(5, { command: 'start', limited_by: 'memory' }), row(4, { command: 'sample', limited_by: 'memory' }), cut(3)];
    expect(MH.overTimeHint(rows, { now: NOW })).toBeNull();
    expect(MH.overTimeHint([cut(3), cut(2), { ...cut(1), override: true }], { now: NOW })).toBeNull();
  });

  it('only the last N rounds count', () => {
    const rows = [cut(50), cut(45), cut(40), row(30), row(25), row(20), row(15), row(10), row(5)];
    expect(MH.overTimeHint(rows, { now: NOW })).toBeNull();
  });

  it('the hard stop shows the hint at once', () => {
    const h = MH.overTimeHint([row(10), row(5, { stopped: true, free_memory_pct: 8 })], { now: NOW })!;
    expect(h.stopped).toBe(1);
    expect(h.text).toContain('hard stop (minFreeMemoryPct) stopped new starts in 1');
  });

  it('commands printed this round are left out (once per round)', () => {
    const rows = [cut(3), cut(2), cut(1)];
    expect(MH.overTimeHint(rows, { now: NOW, withCommands: false })!.text).not.toContain(SET);
    expect(MH.overTimeHint(rows, { now: NOW, printed: ['memory'] })!.text).not.toContain(SET);
  });

  it('maxConcurrent full in K rounds, and gate runs that waited for a slot, give their own part', () => {
    expect(MH.overTimeHint([row(3, { full: true }), row(2, { full: true })], { now: NOW })).toBeNull();
    const full = MH.overTimeHint([row(3, { full: true }), row(2, { full: true }), row(1, { full: true })], { now: NOW })!;
    expect(full.parts.map((p) => p.kind)).toEqual(['maxConcurrent']);
    // SLOT-COUNT-1: fill and pulse print no over-time lines for the slots; the board keeps its short form.
    expect(full.text).toBe('');
    expect(full.board).toContain('ravenseat limit maxConcurrent <n>');
    const gate = (minAgo: number, wait: number) => ({ time: new Date(NOW - minAgo * 60_000).toISOString(), event: 'gate', wait_sec: wait });
    expect(MH.overTimeHint([gate(3, 120), gate(2, 5), gate(1, 90)], { now: NOW })).toBeNull();
    const g = MH.overTimeHint([gate(4, 120), gate(3, 60), gate(2, 5), gate(1, 90)], { now: NOW })!;
    expect(g.parts).toEqual([{ kind: 'gateSlots', rounds: 4, limited: 3, sharePct: 75 }]);
    expect(g.text).toContain('ravenseat settings set gateQueue.slots <n>');
  });
});

describe('the shipped default and the doctor check (LG-1)', () => {
  it('the default all-slots line is 15, above the hard limit of 10', () => {
    expect(MH.DEFAULT_ALL_SLOTS_PCT).toBe(15);
    expect(MH.lowAllSlotsProblem({ allSlotsPct: MH.DEFAULT_ALL_SLOTS_PCT, hardPct: 10 })).toBeNull();
  });

  it('doctor warns when allSlots is at or below the hard limit, not above; the queue\'s own values win', () => {
    expect(MH.lowAllSlotsProblem({ allSlotsPct: 10, hardPct: 10 })!.message).toContain('at or below the hard limit');
    expect(MH.lowAllSlotsProblem({ allSlotsPct: 8, hardPct: 10 })).not.toBeNull();
    expect(MH.lowAllSlotsProblem({ allSlotsPct: null, hardPct: 10 })).toBeNull();
    expect(MH.lowAllSlotsProblem({ allSlotsPct: 15, hardPct: null })).toBeNull();
    const config = { loadGuard: { minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 15 } };
    expect(MH.doctorRows({ config, queue: { limits: {} } })).toEqual([]);
    expect(MH.doctorRows({ config, queue: { limits: { allSlotsFreeMemoryPct: 9 } } })[0]).toMatchObject({ status: 'WARN', name: 'memoryLimit' });
  });
});
