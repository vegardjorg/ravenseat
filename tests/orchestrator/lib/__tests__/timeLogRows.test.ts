// =============================================================
// timeLogRows.test.ts: the gate and compaction rows ravenseat appends to the time log (lib/timeLogRows.js).
//
// Locks: the task comes from a queue branch only, the attempt counts earlier runs of the same kind for the same task
// (or the same branch when the task is unknown), a timeout is marked, one track row per NEW compaction, and appendRows
// never throws. gates.mjs end to end is in gatePrecheck.test.ts, the hooks in contextGuardTrack.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const TL = require('../../../../plugin/scripts/orchestrator/lib/timeLogRows.js') as {
  trackFromBranch: (branch: string | null, prefix?: string) => string | null;
  gateAttempt: (text: string | null, key: { kind: string; track?: string | null; branch?: string | null }) => number;
  gateRow: (r: Record<string, unknown>) => Record<string, unknown>;
  gateLayerRow: (r: Record<string, unknown>) => Record<string, unknown> | null;
  logLayer: (file: string, r: Record<string, unknown>) => boolean;
  sessionCompactRow: (r: Record<string, unknown>) => Record<string, unknown>;
  trackCompactRows: (r: Record<string, unknown>) => Record<string, unknown>[];
  appendRows: (file: string, rows: unknown) => boolean;
};

const T = '2026-10-31T10:00:00.000Z';
const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n');

describe('trackFromBranch', () => {
  it('takes the id after the prefix, nothing for other branches', () => {
    expect(TL.trackFromBranch('queue/AB-1')).toBe('AB-1');
    expect(TL.trackFromBranch('work/AB-1', 'work/')).toBe('AB-1');
    expect(TL.trackFromBranch('main')).toBeNull();
    expect(TL.trackFromBranch('queue/')).toBeNull();
    expect(TL.trackFromBranch(null)).toBeNull();
  });
});

describe('gateAttempt', () => {
  const log = jsonl([
    { event: 'start', agent_id: 'a', track: 'X' },
    { event: 'gate', kind: 'quick', track: 'X', branch: 'queue/X' },
    { event: 'gate', kind: 'quick', track: 'X', branch: 'main' },
    { event: 'gate', kind: 'full', track: 'X' },
    { event: 'gate', kind: 'quick', track: 'Y' },
    { event: 'gate', kind: 'quick', track: null, branch: 'main' },
  ]);
  it('counts earlier runs of the same kind for the same task, whatever the branch', () => {
    expect(TL.gateAttempt(log, { kind: 'quick', track: 'X' })).toBe(3);
    expect(TL.gateAttempt(log, { kind: 'full', track: 'X' })).toBe(2);
    expect(TL.gateAttempt(log, { kind: 'precheck', track: 'X' })).toBe(1);
  });
  it('without a task, counts runs on the same branch that had no task either', () => {
    expect(TL.gateAttempt(log, { kind: 'quick', track: null, branch: 'main' })).toBe(2);
    expect(TL.gateAttempt(log, { kind: 'quick', track: null, branch: 'dev' })).toBe(1);
  });
  it('no log or broken lines: the first attempt', () => {
    expect(TL.gateAttempt(null, { kind: 'quick', track: 'X' })).toBe(1);
    expect(TL.gateAttempt('{"event":"gate", broken\n', { kind: 'quick', track: 'X' })).toBe(1);
  });
});

describe('gateRow', () => {
  it('marks an evidence run (the orchestrator\'s own) with evidence: true, and leaves it out otherwise (RA-1)', () => {
    const r = { kind: 'quick', durationSec: 1, exit: 0 };
    expect(TL.gateRow({ ...r, evidence: true }).evidence).toBe(true);
    expect('evidence' in TL.gateRow(r)).toBe(false);
  });
  it('has the fixed fields, ok from the exit code, and timed_out only on a timeout', () => {
    const row = TL.gateRow({
      time: T,
      track: 'X',
      branch: 'queue/X',
      kind: 'precheck',
      gates: ['node --check', 'tsc'],
      failed: ['tsc'],
      durationSec: 12.345,
      exit: 3,
      timedOut: true,
      attempt: 2,
    });
    expect(row).toEqual({
      schema_v: 1,
      time: T,
      event: 'gate',
      track: 'X',
      branch: 'queue/X',
      kind: 'precheck',
      gates: ['node --check', 'tsc'],
      failed: ['tsc'],
      duration_s: 12.3,
      ok: false,
      exit: 3,
      attempt: 2,
      timed_out: true,
    });
    const green = TL.gateRow({ kind: 'quick', durationSec: 1, exit: 0 });
    expect(green).toMatchObject({ track: null, branch: null, gates: [], failed: [], ok: true, attempt: 1 });
    expect(green).not.toHaveProperty('timed_out');
  });

  it('errors: a short excerpt per FAILED command only (the inspection queue), capped and left out when there is none', () => {
    const row = TL.gateRow({
      kind: 'quick',
      durationSec: 1,
      exit: 1,
      gates: ['a', 'b'],
      failed: ['b'],
      errors: { a: 'not red, dropped', b: `FAIL x ${'y'.repeat(400)}`, c: 'not run' },
    });
    expect(Object.keys(row.errors as object)).toEqual(['b']);
    expect(String((row.errors as Record<string, string>).b).length).toBeLessThanOrEqual(200);
    expect(TL.gateRow({ kind: 'quick', durationSec: 1, exit: 0, gates: ['a'], errors: { a: 'x' } })).not.toHaveProperty('errors');
  });

  it('keeps tree, setup_hash and toolchain for the reuse measurement (GF-6), and leaves out each one it did not get', () => {
    const r = { kind: 'quick', durationSec: 1, exit: 0 };
    const row = TL.gateRow({ ...r, tree: 'abc123', setupHash: 'f00d', toolchain: 'beef' });
    expect(row).toMatchObject({ tree: 'abc123', setup_hash: 'f00d', toolchain: 'beef' });
    const bare = TL.gateRow({ ...r, tree: null, setupHash: '', toolchain: undefined });
    for (const k of ['tree', 'setup_hash', 'toolchain']) expect(bare).not.toHaveProperty(k);
  });

  it('rerun_durations keeps a rerun under 0.05 s (GL-1, CI 13.12: a tenth of a second rounded it to 0)', () => {
    const row = TL.gateRow({ kind: 'quick', durationSec: 1, exit: 1, rerunDurations: { 'vitest run': 0.034, lint: 12.3456 } });
    expect(row.rerun_durations).toEqual({ 'vitest run': 0.034, lint: 12.346 });
    expect(TL.gateRow({ kind: 'quick', durationSec: 1, exit: 0 })).not.toHaveProperty('rerun_durations');
  });

  it('GATE-COUNT-1: layers keeps only known ids, once each, in LAYER_IDS order; absent when not passed', () => {
    const r = { kind: 'quick', durationSec: 1, exit: 0 };
    const row = TL.gateRow({ ...r, layers: ['quarantine', 'fastLane', 'typo', 'fastLane', 'delta'] });
    expect(row.layers).toEqual(['fastLane', 'quarantine', 'delta']);
    // An empty list is a run where no layer acted, and is kept apart from an older row without the field.
    expect(TL.gateRow({ ...r, layers: [] }).layers).toEqual([]);
    expect(TL.gateRow(r)).not.toHaveProperty('layers');
    expect(TL.gateRow({ ...r, layers: 'fastLane' })).not.toHaveProperty('layers');
  });

  it('GATE-COUNT-2: gateLayerRow is its own event for a known layer, null for an unknown one', () => {
    const row = TL.gateLayerRow({ time: 't', layer: 'reuseTip', source: 'merge', track: 'A', sha: 'abc', reason: 'x'.repeat(300) });
    expect(row).toMatchObject({ schema_v: 1, time: 't', event: 'gateLayer', layer: 'reuseTip', source: 'merge', track: 'A', sha: 'abc' });
    expect(String(row?.reason)).toHaveLength(200);
    expect(row).not.toHaveProperty('kind'); // never a gate run's field: no reader of gate rows can take it for a run
    const bare = TL.gateLayerRow({ layer: 'ciProof', source: 'push-check' });
    expect(bare).toMatchObject({ event: 'gateLayer', layer: 'ciProof', track: null });
    expect(bare).not.toHaveProperty('sha');
    expect(bare).not.toHaveProperty('reason');
    expect(TL.gateLayerRow({ layer: 'typo', source: 'merge' })).toBeNull();
  });

  it('GATE-COUNT-2: logLayer appends one row, writes nothing for an unknown layer, and never throws', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-layer-'));
    try {
      const file = path.join(dir, 'times.jsonl');
      expect(TL.logLayer(file, { layer: 'deferral', source: 'receive', track: 'A' })).toBe(true);
      expect(TL.logLayer(file, { layer: 'typo', source: 'receive' })).toBe(false);
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toMatchObject({ event: 'gateLayer', layer: 'deferral', source: 'receive', track: 'A' });
      expect(TL.logLayer('', { layer: 'deferral', source: 'receive' })).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('GATE-COUNT-1: lock_wait_sec is the evidence lock wait apart from wait_sec, left out when not measured', () => {
    const r = { kind: 'full', durationSec: 10, exit: 0 };
    expect(TL.gateRow({ ...r, waitSec: 30, lockWaitSec: 4 })).toMatchObject({ wait_sec: 30, lock_wait_sec: 4, duration_s: 10 });
    expect(TL.gateRow({ ...r, lockWaitSec: 0 }).lock_wait_sec).toBe(0);
    expect(TL.gateRow({ ...r, lockWaitSec: null })).not.toHaveProperty('lock_wait_sec');
  });
});

describe('compaction rows', () => {
  it('a session row says whether it is the bound orchestrator', () => {
    expect(TL.sessionCompactRow({ time: T, sessionId: 's1', orchestrator: true })).toEqual({
      schema_v: 1,
      time: T,
      event: 'compact',
      scope: 'session',
      session_id: 's1',
      orchestrator: true,
    });
    expect(TL.sessionCompactRow({ time: T, sessionId: 's2' }).orchestrator).toBe(false);
  });
  it('one track row per new compaction, none when the count did not rise', () => {
    const rows = TL.trackCompactRows({ time: T, agentId: 'a1', agentType: 'track', track: 'X', before: 1, after: 3 });
    expect(rows.map((r) => r.compactions)).toEqual([2, 3]);
    expect(rows[0]).toEqual({
      schema_v: 1,
      time: T,
      event: 'compact',
      scope: 'track',
      agent_id: 'a1',
      agent_type: 'track',
      track: 'X',
      compactions: 2,
    });
    expect(TL.trackCompactRows({ agentId: 'a1', before: 2, after: 2 })).toEqual([]);
    expect(TL.trackCompactRows({ agentId: 'a1', before: 3, after: 1 })).toEqual([]);
  });
});

describe('timeLogReader on a very long log (TIMELOG-PUSH-1)', () => {
  const TLR = require('../../../../plugin/scripts/orchestrator/lib/timeLogReader.js') as {
    createTailReader: () => {
      read: (file: string, opts?: { from?: number | null }) => { rows: { i: number }[]; rev: number; mode: string };
    };
  };
  // The main thread throws on a spread of about 130,000 items, a vitest worker thread (4 MB stack) only on several times
  // more: 200,000 rows would pass here with the bug in place. The first test checks that LONG is over the limit.
  const LONG = 700_000;
  const numbered = (from: number, count: number) => {
    let text = '';
    for (let i = from; i < from + count; i++) text += `{"i":${i}}\n`;
    return text;
  };
  /** The first index whose row is out of place, -1 when every row is in order (one assertion for a long list). */
  const misplaced = (rows: { i: number }[]) => rows.findIndex((r, i) => r.i !== i);
  const withLog = (run: (file: string, archive: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-reader-'));
    try {
      run(path.join(dir, 'times.jsonl'), path.join(dir, 'times-2026-10.jsonl'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('the long log here is over the length where a spread into push throws', () => {
    const items = new Array(LONG).fill(0);
    expect(() => [].push(...(items as never[]))).toThrow(RangeError);
  });

  it('reads over 200,000 archive rows whole and in order, on the first read and again from the cached archive', () => {
    withLog((file, archive) => {
      fs.writeFileSync(archive, numbered(0, LONG));
      fs.writeFileSync(file, numbered(LONG, 2));
      const reader = TLR.createTailReader();
      const first = reader.read(file, { from: 1 });
      expect(first.rows).toHaveLength(LONG + 2);
      expect(misplaced(first.rows)).toBe(-1);
      // A wider window rebuilds in full, and takes the unchanged archive from the cache.
      const again = reader.read(file);
      expect(again.mode).toBe('full');
      expect(again.rows).toHaveLength(LONG + 2);
      expect(misplaced(again.rows)).toBe(-1);
    });
  });

  it('reads over 200,000 appended rows as an append, not through the full rebuild an error falls back to', () => {
    withLog((file) => {
      fs.writeFileSync(file, numbered(0, 1));
      const reader = TLR.createTailReader();
      expect(reader.read(file).rows).toHaveLength(1);
      fs.appendFileSync(file, numbered(1, LONG));
      const res = reader.read(file);
      expect(res.mode).toBe('append');
      expect(res.rows).toHaveLength(LONG + 1);
      expect(misplaced(res.rows)).toBe(-1);
    });
  });

  it('a short log keeps its rows and order, and a rebuild never adds rows to the cached archive', () => {
    withLog((file, archive) => {
      fs.writeFileSync(archive, numbered(0, 3));
      fs.writeFileSync(file, numbered(3, 2));
      const reader = TLR.createTailReader();
      expect(reader.read(file, { from: 1 }).rows.map((r) => r.i)).toEqual([0, 1, 2, 3, 4]);
      fs.appendFileSync(file, numbered(5, 1));
      const appended = reader.read(file, { from: 1 });
      expect(appended.mode).toBe('append');
      expect(appended.rows.map((r) => r.i)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(reader.read(file).rows.map((r) => r.i)).toEqual([0, 1, 2, 3, 4, 5]);
    });
  });

  it('an empty or missing log gives no rows', () => {
    withLog((file) => {
      expect(TLR.createTailReader().read(file).rows).toEqual([]);
      fs.writeFileSync(file, '');
      expect(TLR.createTailReader().read(file).rows).toEqual([]);
    });
  });
});

describe('appendRows', () => {
  it('appends JSONL, creates the folder, and never throws', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-timelogrows-'));
    try {
      const file = path.join(folder, 'sub', 'times.jsonl');
      expect(TL.appendRows(file, [{ a: 1 }, { b: 2 }])).toBe(true);
      expect(TL.appendRows(file, { c: 3 })).toBe(true);
      expect(fs.readFileSync(file, 'utf8')).toBe('{"a":1}\n{"b":2}\n{"c":3}\n');
      expect(TL.appendRows(file, [])).toBe(false);
      // A folder where the file should be: false, no exception.
      expect(TL.appendRows(folder, [{ a: 1 }])).toBe(false);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});
