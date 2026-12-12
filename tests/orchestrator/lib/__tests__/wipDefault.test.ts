// =============================================================
// wipDefault.test.ts: WIP-DEFAULT, maxConcurrent for a new queue fits one gate slot, and `machine` and `doctor` give
// the same number (lib/machineAdvice.js suggestMaxConcurrent, lib/logic/base.js NEW_QUEUE_LIMITS).
//
// Why: DEFAULT_LIMITS.maxConcurrent 5 with one gate slot left agents waiting in the slot (stalls 08.12 and 09.12), and
// in an install `machine --measure` said 1 while doctor said about 8 (FEEDBACK.md:126).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../../../../plugin/scripts/orchestrator/lib/machineAdvice.js');
const B = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

describe('the new-queue default', () => {
  it('a new queue gets maxConcurrent 3 (one gate slot); the fallback for an existing queue stays 5', () => {
    expect(B.NEW_QUEUE_LIMITS.maxConcurrent).toBe(3);
    expect(B.NEW_QUEUE_LIMITS.maxConcurrent).toBe(M.TRACKS_PER_GATE_SLOT);
    expect(B.DEFAULT_LIMITS.maxConcurrent).toBe(5);
    // The other limits are the same as the fallback.
    expect({ ...B.NEW_QUEUE_LIMITS, maxConcurrent: 5 }).toEqual(B.DEFAULT_LIMITS);
    expect(Object.isFrozen(B.NEW_QUEUE_LIMITS)).toBe(true);
  });
});

describe('gateCap', () => {
  it('is 3 per gate slot, and null with the gate queue off', () => {
    expect(M.gateCap({})).toBe(3);
    expect(M.gateCap({ gateSlots: 2 })).toBe(6);
    expect(M.gateCap({ gateSlots: 0 })).toBe(3);
    expect(M.gateCap({ gateQueue: false, gateSlots: 2 })).toBeNull();
  });
});

describe('suggestMaxConcurrent: the one number machine and doctor show', () => {
  const machine = { memGb: 32, cores: 8 };

  it('without a measurement: the capacity, with the gate line as a note, never a cap', () => {
    const s = M.suggestMaxConcurrent({ ...machine });
    expect(s).toMatchObject({ suggested: 8, source: 'capacity', capacity: 8, gateCap: 3, measuredAt: null });
    expect(s.text).toContain('gate slot');
    expect(s.text).toContain('about 3 track(s)');
  });

  it('with a measurement on this machine: the measured figure; one from another machine is ignored', () => {
    const measured = { suggested: 1, memGb: 32, cores: 8, at: '2026-12-11T10:00:00.000Z' };
    expect(M.suggestMaxConcurrent({ ...machine, measured })).toMatchObject({ suggested: 1, source: 'measured', measuredAt: measured.at });
    expect(M.suggestMaxConcurrent({ ...machine, measured: { ...measured, memGb: 16 } }).source).toBe('capacity');
    expect(M.suggestMaxConcurrent({ ...machine, measured: { suggested: 'x', memGb: 32, cores: 8 } }).source).toBe('capacity');
  });

  it('doctor uses the same number as machine (FEEDBACK.md:126: 1 measured against about 8)', () => {
    const measured = { suggested: 1, memGb: 32, cores: 8, at: '2026-12-11T10:00:00.000Z' };
    const s = M.suggestMaxConcurrent({ ...machine, measured });
    const d = M.doctorAdvice({ ...machine, maxConcurrent: 3, measured });
    expect(d.suggested).toBe(s.suggested);
    expect(d.status).toBe('WARN');
    expect(d.message).toContain('the measured figure 1');
    expect(d.fix).toContain('limit maxConcurrent 1');
    const plain = M.doctorAdvice({ ...machine, maxConcurrent: 3 });
    expect(plain.suggested).toBe(M.suggestMaxConcurrent({ ...machine }).suggested);
    expect(plain.status).toBe('OK');
    expect(plain.note).toContain('gate slot');
  });

  it('the measured figure round-trips through the data folder', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wip-default-'));
    temporary.push(folder);
    expect(M.readMeasured(folder)).toBeNull();
    expect(M.writeMeasured(folder, { suggested: 2, memGb: 32, cores: 8, now: Date.parse('2026-12-11T10:00:00Z') })).toBe(true);
    const back = M.readMeasured(folder);
    expect(back).toEqual({ suggested: 2, memGb: 32, cores: 8, at: '2026-12-11T10:00:00.000Z' });
    expect(M.suggestMaxConcurrent({ ...machine, measured: back }).suggested).toBe(2);
  });
});
