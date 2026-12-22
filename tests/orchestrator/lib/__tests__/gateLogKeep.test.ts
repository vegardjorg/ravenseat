// gateLogKeep.test.ts: lib/gateLogKeep.js, the one keep rule for gate-logs/ that gates.mjs pruneGateLogs and
// cli/cleanupSweep.mjs gateLogRule both use (CLEANUP-1 review: the two copies differed). Pure verdicts, plus the list
// read of a temporary folder; no process starts.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const GK = require('../../../../plugin/scripts/orchestrator/lib/gateLogKeep.js');

const NOW = Date.parse('2026-12-16T12:00:00Z');
const DAY = 86_400_000;
const file = (run: string, n: number, ageMs = 0) => ({ full: `/x/${run}-${n}.log`, run, mtime: NOW - ageMs });
const run = (i: number) => `20261216T${String(100000 + i)}Z-1`;

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('gateLogKeep verdicts', () => {
  it('keeps the newest keepRuns runs under 3 days; older files and older runs go, each with its reason', () => {
    const files = [file(run(1), 1), file(run(2), 1), file(run(2), 2), file(run(3), 1), file(run(4), 1, 4 * DAY)];
    const v = GK.verdicts(files, { now: NOW, keepRuns: 2 });
    const kept = v.filter((x: { keep: boolean }) => x.keep).map((x: { file: { full: string } }) => x.file.full);
    expect(kept).toEqual([`/x/${run(2)}-1.log`, `/x/${run(2)}-2.log`, `/x/${run(3)}-1.log`]);
    expect(v.find((x: { file: { run: string } }) => x.file.run === run(1)).reason).toBe('not one of the last 2 runs');
    expect(v.find((x: { file: { run: string } }) => x.file.run === run(4)).reason).toBe('older than 3 days');
  });

  it('KEEP_DAYS is the 3-day edge: a file just under it stays, one just past it goes', () => {
    expect(GK.KEEP_DAYS).toBe(3);
    const edge = GK.KEEP_DAYS * DAY;
    const v = GK.verdicts([file(run(1), 1, edge - 1), file(run(2), 1, edge + 1)], { now: NOW, keepRuns: 5 });
    expect(v.map((x: { keep: boolean }) => x.keep)).toEqual([true, false]);
  });

  it('reserve leaves room for the run about to write (gates.mjs keeps one run fewer than the sweep)', () => {
    const files = [file(run(1), 1), file(run(2), 1), file(run(3), 1)];
    const keptRuns = (reserve: number) =>
      GK.verdicts(files, { now: NOW, keepRuns: 2, reserve }).filter((x: { keep: boolean }) => x.keep).map((x: { file: { run: string } }) => x.file.run);
    expect(keptRuns(0)).toEqual([run(2), run(3)]);
    expect(keptRuns(1)).toEqual([run(3)]);
  });

  it('keepRunsOf reads QUEUE_GATE_LOG_KEEP_RUNS only when it is a positive number', () => {
    expect(GK.keepRunsOf({})).toBe(GK.KEEP_RUNS);
    expect(GK.keepRunsOf({ QUEUE_GATE_LOG_KEEP_RUNS: '3' })).toBe(3);
    expect(GK.keepRunsOf({ QUEUE_GATE_LOG_KEEP_RUNS: '0' })).toBe(GK.KEEP_RUNS);
    expect(GK.keepRunsOf({ QUEUE_GATE_LOG_KEEP_RUNS: 'x' })).toBe(GK.KEEP_RUNS);
  });

  it('listGateLogs lists plain files with the gate log name only; a missing folder gives []', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gatelogs-'));
    made.push(dir);
    fs.writeFileSync(path.join(dir, `${run(1)}-1.log`), 'x');
    fs.writeFileSync(path.join(dir, 'notes.log'), 'x');
    fs.mkdirSync(path.join(dir, `${run(2)}-1.log`));
    const files = GK.listGateLogs(dir);
    expect(files.map((f: { run: string }) => f.run)).toEqual([run(1)]);
    expect(GK.listGateLogs(path.join(dir, 'missing'))).toEqual([]);
  });
});
