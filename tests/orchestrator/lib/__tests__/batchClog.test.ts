// =============================================================
// batchClog.test.ts: a batch merge that gives no verdict never clogs the queue (lib/batchMerge.js, lib/batchSlots.js).
//
// WHY: on 22.12 an automatic batch of five tasks hit the gate's 60 minute limit with nothing red. One more task became
// ready, so the once-memory (keyed on every ready task) no longer matched and the same five started again; 14 finished
// tasks stood still for over 90 minutes. Locks: the memory holds the tasks that were packed, a time limit falls back to
// single merges, the estimate counts the runs that hit the limit, a batch that cannot fit is not started, a running batch
// is measured against its estimate, and a stop ends only the batch's own processes.
//
// Pure rules and temp folders with injected processes: no process is started or ended here. The commands themselves
// (pulse-check, merge --batch, merge --batch-stop) are in batchMergeAudit2.e2e.test.ts.
// =============================================================

import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
const BS = require('../../../../plugin/scripts/orchestrator/lib/batchSlots.js');

const BASE = '1'.repeat(40);
const MOVED = '2'.repeat(40);
const NOW = Date.parse('2026-12-22T03:00:00.000Z');
const FIVE = ['A', 'B', 'C', 'D', 'E'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const tempFolder = () => {
  const f = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batchclog-'));
  temporary.push(f);
  return f;
};

/** One entry of the memory's `runs`, as `merge --batch` writes it. */
const ranOn = (end: string, ids: string[] = FIVE, x: Record<string, unknown> = {}) => ({
  base: BM.autoKey([], BASE).slice(1), ids, end, kind: 'full', pid: 101, started: new Date(NOW - 3_600_000).toISOString(), ...x,
});
const decide = (ready: string[], memory: unknown, x: Record<string, unknown> = {}) =>
  BM.autoBatchDecision({ threshold: 3, ready, base: BASE, memory, ...x });

describe('the memory of a batch that did not land', () => {
  it('criterion 1: a batch that ended without landing is not started again on that head when more tasks become ready', () => {
    for (const end of ['no-verdict', 'running', 'not-landed', 'timeout', 'stopped', 'red']) {
      const memory = { key: BM.autoKey(FIVE, BASE), runs: [ranOn(end)] };
      const d = decide([...FIVE, 'F'], memory);
      expect(d.start, `${end}: the same five and one more`).toBe(false);
      // Another base head is a new start: the memory is about this head only.
      expect(decide([...FIVE, 'F'], memory, { base: MOVED }).start, `${end}: on a new head`).toBe(true);
    }
  });

  it('criterion 1: fresh tasks over the threshold still batch, without the ones that were in the run with no verdict', () => {
    const memory = { key: BM.autoKey(FIVE, BASE), runs: [ranOn('no-verdict')] };
    const fresh = ['F', 'G', 'H', 'I'];
    const d = decide([...FIVE, ...fresh], memory);
    expect(d).toMatchObject({ start: true, state: 'start', ids: fresh, key: BM.autoKey(fresh, BASE) });
    expect(BS.decide({ threshold: 3, ready: [...FIVE, ...fresh], base: BASE, memory }).ids).toEqual(fresh);
  });

  it('a real red keeps its behaviour: with the culprit out of the ready tasks the rest may batch again', () => {
    const memory = { key: BM.autoKey(FIVE, BASE), runs: [ranOn('red')] };
    expect(decide(['A', 'B', 'C', 'D'], memory)).toMatchObject({ start: true, state: 'start' });
    expect(decide(FIVE, memory)).toMatchObject({ start: false, state: 'once' });
  });

  it('criterion 1 with merge.maxTracks: no small batch takes a task from a run with no verdict on this head', () => {
    const memory = { runs: [ranOn('no-verdict', ['A', 'B'])] };
    const d = BS.decide({ maxTracks: 2, ready: ['A', 'B', 'C', 'D'], base: BASE, memory });
    expect(d).toMatchObject({ start: true, ids: ['C', 'D'] });
    expect(BS.decide({ maxTracks: 2, ready: ['A', 'B', 'C'], base: BASE, memory })).toMatchObject({ start: false, state: 'single' });
  });

  it('criterion 2: after a time limit no batch starts on that head, and the line names single merges of the ready tasks', () => {
    const memory = { runs: [ranOn('timeout', FIVE, { gate_s: 3601 })] };
    const ready = [...FIVE, 'F', 'G', 'H', 'I', 'J'];
    for (const d of [decide(ready, memory), BS.decide({ threshold: 3, ready, base: BASE, memory }), BS.decide({ maxTracks: 2, ready, base: BASE, memory })]) {
      expect(d).toMatchObject({ start: false, state: 'single' });
      expect(d.why).toMatch(/time limit/);
      expect(d.ids).toEqual(ready);
    }
    // Under the threshold too: two tasks left after the time limit still get the single merges named.
    expect(decide(['F', 'G'], memory)).toMatchObject({ start: false, state: 'single' });
    const line = BM.singleMergesLine({ ready: ['F', 'G', 'H'], why: 'it hit the time limit', cli: 'rs' });
    expect(line).toContain('rs merge F --wait');
    expect(line).toMatch(/then the same for G H/);
    expect(line).not.toContain('--batch');
  });

  it('criterion 2: under autonomy safe one clean task merges by itself after a time limit', () => {
    const tip = 'b'.repeat(40);
    const task = { id: 'A', status: 'review', class: 'K', gate_check: { ok: true, tip } };
    const one = (batch: string) => BM.autoOneDecision({ mode: 'safe', batch, candidates: [{ id: 'A', task, tip, gate: 'green' }], base: BASE });
    expect(one('single')).toMatchObject({ start: true, id: 'A' });
    expect(one('once')).toMatchObject({ start: false, state: 'batch' });
  });

  it('the run writes its packed tasks before the gate, so a killed run is known, and a start keeps what earlier runs left', () => {
    const folder = tempFolder();
    BM.writeAutoMemory(folder, { key: 'k@1', ids: FIVE });
    const t = BM.batchRunTracker(folder, { base: BASE, kind: 'full', estSec: 1200, pid: 101, now: () => NOW });
    t.packed(['A', 'B']);
    t.gateStarts();
    expect(BM.readAutoMemory(folder)).toMatchObject({ key: 'k@1', runs: [{ ids: ['A', 'B'], end: 'running', gates: 1, est_s: 1200, pid: 101 }] });
    // The pulse's next start, and a memory given back ({}), keep the runs.
    BM.writeAutoMemory(folder, { key: 'k2@1', ids: ['F'] });
    BM.writeAutoMemory(folder, {});
    expect(BM.readAutoMemory(folder).runs).toHaveLength(1);
    t.end({ landed: [], noVerdict: true });
    expect(BM.readAutoMemory(folder).runs[0].end).toBe('no-verdict');
    // A run that landed leaves nothing behind.
    t.landed();
    expect(BM.readAutoMemory(folder).runs).toBeUndefined();
  });

  it('BATCH-FAST-1: a landing drops the time limits of earlier batches only when its own gate ran, a reused one keeps them', () => {
    const limit = ranOn('timeout', ['X', 'Y'], { gate_s: 3601, kind: 'quick', pid: 99 });
    const after = (gated: boolean) => {
      const folder = tempFolder();
      BM.writeAutoMemory(folder, { runs: [limit] });
      const t = BM.batchRunTracker(folder, { base: BASE, kind: 'quick', pid: 101, now: () => NOW });
      t.begin(['A', 'B']);
      if (gated) t.gateStarts();
      t.end({ landed: ['A', 'B'] });
      t.landed();
      return BM.readAutoMemory(folder).runs;
    };
    expect(after(false)).toEqual([limit]);
    expect(after(true)).toBeUndefined();
  });

  it('a gate stopped at its time budget or cut off by its bound ends the run as a time limit, a stall does not', () => {
    const end = (code: number | null, out: string) => {
      const folder = tempFolder();
      let clock = NOW;
      const t = BM.batchRunTracker(folder, { base: BASE, kind: 'full', estSec: null, pid: 101, now: () => clock });
      t.packed(FIVE);
      t.gateStarts();
      clock += 3_600_000;
      t.gateEnded(BM.gateVerdict({ code, out }));
      t.end({ landed: [], noVerdict: true });
      return BM.readAutoMemory(folder).runs[0];
    };
    expect(end(1, 'TIMEOUT: 1 of 3 gate(s) --full stopped at the time budget (3600 s)')).toMatchObject({ end: 'timeout', gate_s: 3600 });
    expect(end(null, '')).toMatchObject({ end: 'timeout' });
    expect(end(3, 'BATCH GATE CUT OFF: the gate ran past its bound of 10800 s; its tree was ended (no verdict)')).toMatchObject({ end: 'timeout' });
    expect(end(3, 'NOT COMPLETED: waited for a slot')).toMatchObject({ end: 'no-verdict' });
  });

  it('a run that ended before its gate starts once, also when an earlier batch of other tasks gave no verdict on this head', () => {
    const folder = tempFolder();
    // X and Y ran by hand with no verdict and are not ready now; the pulse starts C D E F, which ends before any gate.
    BM.writeAutoMemory(folder, { runs: [ranOn('no-verdict', ['X', 'Y'])] });
    const ready = ['C', 'D', 'E', 'F'];
    const first = decide(ready, BM.readAutoMemory(folder));
    expect(first.start).toBe(true);
    BM.startMemory(folder, { key: first.key, ids: ready });
    expect(decide(ready, BM.readAutoMemory(folder)), 'the next pulse').toMatchObject({ start: false, state: 'once' });
    // One more task is one more start; back at the first set, that one was tried already.
    const more = decide([...ready, 'G'], BM.readAutoMemory(folder));
    BM.startMemory(folder, { key: more.key, ids: [...ready, 'G'] });
    expect(decide(ready, BM.readAutoMemory(folder)), 'back at the first set').toMatchObject({ start: false, state: 'once' });
  });

  it('every way a batch run can end without landing: none starts again by itself on the same head, alone or with one more task ready', () => {
    type Tracker = { begin: (ids: string[]) => void; packed: (ids: string[]) => void; gateStarts: () => void; gateEnded: (v: unknown) => void; end: (r: unknown) => void };
    const gate = (t: Tracker, verdict: unknown = {}) => { t.packed(FIVE); t.gateStarts(); t.gateEnded(verdict); };
    const ends: Record<string, { run: (t: Tracker, folder: string) => void; end: string }> = {
      'its process died while it packed': { run: () => {}, end: 'running' },
      'nothing could be packed': { run: (t) => t.end({ landed: [] }), end: 'no-verdict' },
      'its process died in the gate': { run: (t) => gate(t), end: 'running' },
      'the gate gave no verdict': { run: (t) => { gate(t); t.end({ noVerdict: true }); }, end: 'no-verdict' },
      'the gate hit the time limit': { run: (t) => { gate(t, { timeout: true }); t.end({ noVerdict: true }); }, end: 'timeout' },
      'the gate was red with no culprit': { run: (t) => { gate(t); t.end({}); }, end: 'red' },
      'green, but it did not land': { run: (t) => { gate(t); t.end({ landed: FIVE }); }, end: 'not-landed' },
      'it was stopped': { run: (t, folder) => { gate(t); BM.noteStopped(folder, [{ pid: 101 }], NOW); }, end: 'stopped' },
    };
    for (const [name, { run, end }] of Object.entries(ends)) {
      const folder = tempFolder();
      const first = decide(FIVE, null);
      BM.startMemory(folder, { key: first.key, ids: FIVE });
      const t = BM.batchRunTracker(folder, { base: BASE, kind: 'full', pid: 101, now: () => NOW });
      t.begin(FIVE);
      run(t, folder);
      const memory = BM.readAutoMemory(folder);
      expect(memory.runs, name).toMatchObject([{ ids: FIVE, end }]);
      for (const m of [memory, { runs: memory.runs }]) // started by the pulse, and by hand (no key)
        for (const ready of [FIVE, [...FIVE, 'F']]) {
          expect(decide(ready, m).start, `${name}: ${ready.join(' ')}`).toBe(false);
          const small = BS.decide({ maxTracks: 2, ready, base: BASE, memory: m });
          expect(small.start, `${name}, merge.maxTracks 2: ${ready.join(' ')}`).toBe(false);
        }
    }
  });

  it('batchHold: which tasks a run holds back on its head, and heldOutWhy names them', () => {
    const hold = (runs: unknown[], ready: string[], base = BASE) => {
      const h = BM.batchHold({ runs }, base, ready);
      return { ...h, out: [...h.out] };
    };
    expect(hold([ranOn('no-verdict', ['A', 'B'])], ['A', 'C'])).toEqual({ all: null, out: ['A', 'B'], noVerdict: true });
    // None of its tasks is ready now: it says nothing about the ones that are.
    expect(hold([ranOn('no-verdict', ['A', 'B'])], ['C', 'D']).noVerdict).toBe(false);
    // A red run holds its tasks only while all of them are ready.
    expect(hold([ranOn('red', ['A', 'B'])], ['A', 'B', 'C'])).toEqual({ all: null, out: ['A', 'B'], noVerdict: false });
    expect(hold([ranOn('red', ['A', 'B'])], ['B', 'C']).out).toEqual([]);
    expect(hold([ranOn('timeout', ['A', 'B'])], ['C']).all).toBe("the batch of A B hit the gate's time limit on this base head");
    expect(hold([ranOn('stopped', ['A', 'B'])], ['C']).all).toBe('the batch of A B was stopped on this base head');
    expect(hold([ranOn('timeout', ['A', 'B'])], ['A'], MOVED)).toEqual({ all: null, out: [], noVerdict: false });
    expect(BM.heldOutWhy(['A', 'B'])).toBe('A B ran in a batch that did not land on this base head');
  });

  it('failure path: an unreadable memory gives one start, whose written memory stops the next pulse', () => {
    const folder = tempFolder();
    fs.writeFileSync(path.join(folder, 'auto-batch.json'), '{ half a file');
    expect(BM.readAutoMemory(folder)).toBeNull();
    const first = decide(FIVE, BM.readAutoMemory(folder));
    expect(first.start).toBe(true);
    expect(BM.startMemory(folder, { key: first.key, ids: FIVE })).toBe(true);
    expect(decide(FIVE, BM.readAutoMemory(folder))).toMatchObject({ start: false, state: 'once' });
  });

  it('failure path: a memory that cannot be read back after it is written starts nothing', () => {
    const folder = tempFolder();
    // A file in the data folder's place: the write fails, on any system.
    const notFolder = path.join(folder, 'file.txt');
    fs.writeFileSync(notFolder, 'x');
    expect(BM.startMemory(notFolder, { key: 'k@1', ids: FIVE })).toBe(false);
    // Written, but another content is read back.
    const other = tempFolder();
    expect(BM.startMemory(other, { key: 'k@1' }, { read: () => null })).toBe(false);
  });
});

describe('the time estimate of the batch gate', () => {
  const LINT = 'npm run lint';
  const SUITE = 'node scripts/test-phases.mjs';
  const suite = (time: string, picked: number, run_s: number) => ({ time, via: 'test-phases', phase: 'main', mode: 'full', picked, run_s });
  const total = (time: string, n: number) => ({ time, via: 'test:changed', mode: 'some', gate: true, picked: 9, total: n, run_s: 20 });
  const gateRow = (time: string, x: Record<string, unknown> = {}) => ({ time, event: 'gate', kind: 'full', durations: { [LINT]: 60 }, ...x });

  it('criterion 3: old whole-suite runs are scaled to the number of test files now', () => {
    const rows = [suite('2026-12-15T10:00:00Z', 450, 600), total('2026-12-21T10:00:00Z', 900)];
    expect(BM.runTimes(rows).F).toBe(1200);
    // A row that names no file count stays as it is, and one far under the whole suite is no whole-suite run.
    expect(BM.runTimes([{ via: 'vitest', mode: 'full', run_s: 700 }, total('2026-12-21T10:00:00Z', 900)]).F).toBe(700);
    expect(BM.runTimes([suite('2026-12-15T10:00:00Z', 900, 1000), { via: 'vitest', mode: 'full', picked: 12, run_s: 8 }]).F).toBe(1000);
  });

  it('criterion 3: a full gate that hit the time limit counts, and is the floor until a whole run completes', () => {
    const rows = [suite('2026-12-15T10:00:00Z', 900, 600)];
    const cut = gateRow('2026-12-22T01:00:00Z', { timed_out: true, duration_s: 3600, failed: [SUITE] });
    const x = { commands: [LINT, SUITE], now: NOW };
    expect(BM.runTimes(rows, { ...x, gateRows: [gateRow('2026-12-14T10:00:00Z')] }).F).toBe(660);
    expect(BM.runTimes(rows, { ...x, gateRows: [gateRow('2026-12-14T10:00:00Z'), cut] }).F).toBeGreaterThanOrEqual(3600);
    // No whole run at all: the run that hit the limit is what is known.
    expect(BM.runTimes([], { ...x, gateRows: [cut] }).F).toBeGreaterThanOrEqual(3600);
    // Whole runs that completed after it say how long it takes now: the floor is gone.
    const after = ['23', '24', '25'].map((d) => suite(`2026-12-${d}T01:00:00Z`, 900, 900));
    expect(BM.runTimes([...rows, ...after], { ...x, gateRows: [gateRow('2026-12-14T10:00:00Z'), cut] }).F).toBeLessThan(3600);
    // A day later the limit counts no more, as in batchEstimate: else no batch ever runs to measure it anew.
    const dayLater = { ...x, now: NOW + 86_400_000 };
    expect(BM.runTimes(rows, { ...dayLater, gateRows: [gateRow('2026-12-14T10:00:00Z'), cut] }).F).toBe(660);
    expect(BM.runTimes([], { ...dayLater, gateRows: [cut] }).F).toBeNull();
    // A run cut off early under a shorter limit never makes the estimate lower.
    const early = gateRow('2026-12-22T01:00:00Z', { timed_out: true, duration_s: 100, failed: [SUITE] });
    expect(BM.runTimes(rows, { ...x, gateRows: [gateRow('2026-12-14T10:00:00Z'), early] }).F).toBe(660);
  });

  it('criterion 3: a time limit of the last day counts for a batch of that gate kind and at least that size', () => {
    const memory = { runs: [ranOn('timeout', FIVE, { gate_s: 3600 })] };
    const est = (x: Record<string, unknown> = {}) => BM.batchEstimate({ kind: 'full', shares: [1, 1, 1, 1, 1], Q: 500, F: 900, memory, now: NOW, ...x });
    expect(est()).toBe(3600);
    expect(est({ shares: [1, 1] })).toBe(900);
    expect(est({ kind: 'quick' })).toBe(500);
    expect(est({ kind: 'quick', shares: [0.1, 0.2], memory: null })).toBeCloseTo(150);
    expect(est({ now: NOW + 2 * 86_400_000 })).toBe(900);
    expect(est({ F: null, memory: null })).toBeNull();
  });

  it('criterion 4: a batch whose estimate is over gates.timeoutSec is not started, and the line says why', () => {
    const over = BM.overTimeLimit({ estSec: 3850, limitSec: 3600 });
    expect(over).toMatch(/64\.2 min/);
    expect(over).toMatch(/gates\.timeoutSec/);
    expect(over).toMatch(/60\.0 min/);
    const verdict = BM.verdictLine({ ids: FIVE, cost: { pays: true, text: 'pays' }, over });
    expect(verdict).toMatch(/^SOLO A B C D E \(/);
    expect(verdict).toContain(over);
    // The automatic run reads that verdict and merges one at a time.
    const plan = { verdict: BM.verdictOf(verdict), chain: FIVE, solo: [], next: [] };
    expect(BM.autoSteps(plan, FIVE).steps.map((s: { args: string[] }) => s.args.join(' '))).toEqual(FIVE.map((id) => `merge ${id} --without-fill`));
    // At the limit is over it: a run that hit the limit measured exactly the limit. No limit or no estimate: no check.
    expect(BM.overTimeLimit({ estSec: 3600, limitSec: 3600 })).not.toBeNull();
    expect(BM.overTimeLimit({ estSec: 3599, limitSec: 3600 })).toBeNull();
    for (const limitSec of [0, null, undefined]) expect(BM.overTimeLimit({ estSec: 9999, limitSec })).toBeNull();
    expect(BM.overTimeLimit({ estSec: null, limitSec: 3600 })).toBeNull();
  });

  it('the limit is the one gates.mjs holds the batch gate to, and the line names the setting it comes from', () => {
    const limit = (kind: string, gates: Record<string, unknown> = {}, baseGate: Record<string, unknown> = { timeoutSec: 900 }) => BM.gateLimit({ gates, baseGate }, kind);
    expect(limit('full', { timeoutSec: 3600 })).toEqual({ limitSec: 3600, setting: 'gates.timeoutSec' });
    // The defaults (gates.timeoutSec null, baseGate.timeoutSec 900): a full batch estimated at 50 minutes is over it.
    expect(limit('full', { timeoutSec: null })).toEqual({ limitSec: 900, setting: 'baseGate.timeoutSec' });
    expect(BM.overTimeLimit({ estSec: 3000, ...limit('full') })).toBe('one gate run takes about 50.0 min, and baseGate.timeoutSec stops it at 15.0 min');
    // 0 is the owner's "no limit", not a missing value.
    expect(limit('full', { timeoutSec: 0 }).limitSec).toBe(0);
    // A quick gate's budget grows with its pick up to the ceiling (lib/gateBudget.js), unless the owner fixed it.
    expect(limit('quick')).toEqual({ limitSec: 5400, setting: 'gates.budgetCeilingSec' });
    expect(limit('quick', { budgetCeilingSec: 7200 }).limitSec).toBe(7200);
    expect(limit('quick', { dynamicBudget: false })).toEqual({ limitSec: 900, setting: 'baseGate.timeoutSec' });
    expect(limit('quick', { timeoutSec: 3600 })).toEqual({ limitSec: 3600, setting: 'gates.timeoutSec' });
    expect(limit('quick', {}, { timeoutSec: 6000 })).toEqual({ limitSec: 6000, setting: 'baseGate.timeoutSec' });
  });
});

describe('a running batch against its estimate', () => {
  const lock = { pid: 101, at: new Date(NOW).toISOString() };
  const progress = (min: number, x: Record<string, unknown> = {}) =>
    BM.batchProgress({ lock, memory: { runs: [ranOn('running', ['A', 'B'], { started: new Date(NOW - min * 60_000).toISOString(), est_s: 1200, gates: 1, ...x })] }, now: NOW, cli: 'rs' });

  it('criterion 6: the line says how long the batch has gone against its estimate, and ACTION over 1.5 times it', () => {
    const calm = progress(29);
    expect(calm.text).toMatch(/A B .*29 min.*estimate of 20 min/);
    expect(calm.action).toBeNull();
    expect(progress(30).action).toBeNull();
    const late = progress(31);
    expect(late.action).toMatch(/^ACTION /);
    expect(late.action).toContain('31 min');
    expect(late.action).toContain('rs merge --batch-stop');
  });

  it('a culprit search gets one estimate per gate run, and a run without an estimate gives no ACTION', () => {
    expect(progress(31, { gates: 2 }).action).toBeNull();
    expect(progress(61, { gates: 2 }).action).not.toBeNull();
    const none = progress(500, { est_s: null });
    expect(none.text).toMatch(/no estimate/);
    expect(none.action).toBeNull();
    // A lock whose run wrote nothing (it is still packing), and no lock at all.
    expect(BM.batchProgress({ lock, memory: null, now: NOW, cli: 'rs' })).toBeNull();
    expect(BM.batchProgress({ lock: null, memory: { runs: [ranOn('running')] }, now: NOW, cli: 'rs' })).toBeNull();
  });
});

describe('merge --batch-stop (injected processes)', () => {
  type Proc = { startMs: number };
  /** A folder with the locks of a running batch, and a fake process table the stop reads and ends. */
  const world = ({ procs = {} as Record<number, Proc>, auto = null as number | null, batch = null as number | null, merge = 'free' as 'free' | 'held', state = null as unknown } = {}) => {
    const folder = tempFolder();
    const at = new Date(NOW).toISOString();
    if (auto) fs.writeFileSync(path.join(folder, 'auto-batch.lock'), JSON.stringify({ pid: auto, at, started: at, key: BM.autoKey(FIVE, BASE) }));
    if (batch) fs.writeFileSync(path.join(folder, BM.BATCH_RUN_LOCK), JSON.stringify({ pid: batch, at, started: at, key: 'A B C D E' }));
    const table = new Map(Object.entries(procs).map(([pid, p]) => [Number(pid), p]));
    const killed: number[] = [];
    const calls: string[] = [];
    const stop = (x: Record<string, unknown> = {}) =>
      BM.stopBatch({
        folder, now: NOW, cli: 'rs', base: 'main', goneMs: 0, pause: () => {},
        takeMerge: () => {
          calls.push('take');
          return merge === 'held' ? { held: 'merge --batch (pid 7 on h)' } : { release: () => calls.push('release') };
        },
        readState: () => state,
        startTimeOf: (pid: number) => table.get(pid)?.startMs ?? NaN,
        identity: { isAlive: (pid: number) => table.has(pid), uptime: 10_000_000, zombie: null, startTimeOf: () => NaN },
        kill: (pid: number, { stillOurs }: { stillOurs: () => boolean }) => {
          if (!stillOurs()) return false;
          killed.push(pid);
          table.delete(pid);
          return true;
        },
        ...x,
      });
    const left = () => ['auto-batch.lock', BM.BATCH_RUN_LOCK].filter((f) => fs.existsSync(path.join(folder, f)));
    return { folder, stop, killed, calls, left, table };
  };
  const before = { startMs: NOW - 5000 };

  it('criterion 5: it ends the batch the locks name and nothing else, frees both locks and holds the base head', () => {
    const w = world({ procs: { 11: before, 12: before, 99: before }, auto: 11, batch: 12 });
    BM.writeAutoMemory(w.folder, { key: BM.autoKey(FIVE, BASE), runs: [ranOn('running', FIVE, { pid: 12 })] });
    const r = w.stop();
    expect(r.code).toBe(0);
    expect(w.killed).toEqual([11, 12]);
    expect([...w.table.keys()]).toEqual([99]);
    expect(w.left()).toEqual([]);
    // The merge lock is held around the stop, so the batch cannot start landing, and is given back.
    expect(w.calls).toEqual(['take', 'release']);
    expect(r.lines.join('\n')).toMatch(/STOPPED .*main is as it was/);
    // The pulse does not start it again on this head.
    expect(decide([...FIVE, 'F'], BM.readAutoMemory(w.folder))).toMatchObject({ start: false, state: 'single' });
  });

  it('a stop before the first gate holds the head too: the tasks come from the lock', () => {
    const w = world({ procs: { 11: before }, auto: 11 });
    expect(w.stop().code).toBe(0);
    expect(decide([...FIVE, 'F'], BM.readAutoMemory(w.folder))).toMatchObject({ start: false, state: 'single' });
  });

  it('the stop promises no new batch only when it could note the stop', () => {
    // Started by hand, stopped before it wrote its run: no key and no entry, so nothing holds the head.
    const w = world({ procs: { 12: before }, batch: 12 });
    const text = w.stop().lines.join('\n');
    expect(text).toMatch(/STOPPED/);
    expect(text).not.toMatch(/No new batch starts/);
    expect(text).toMatch(/could not be noted/);
    expect(text).toContain('rs merge <id> --wait');
    const noted = world({ procs: { 12: before }, batch: 12 });
    BM.batchRunTracker(noted.folder, { base: BASE, kind: 'full', pid: 12, now: () => NOW }).begin(FIVE);
    expect(noted.stop().lines.join('\n')).toMatch(/No new batch starts by itself/);
    expect(decide([...FIVE, 'F'], BM.readAutoMemory(noted.folder))).toMatchObject({ start: false, state: 'single' });
  });

  it('failure path: a dead batch process with its lock left: the lock is cleared and the line says so', () => {
    const w = world({ batch: 12 });
    const r = w.stop();
    expect(r.code).toBe(0);
    expect(w.killed).toEqual([]);
    expect(w.left()).toEqual([]);
    expect(r.lines.join('\n')).toMatch(/pid 12.*(no longer runs|not running).*lock.*cleared/i);
  });

  it('a pid that now belongs to a newer process is never ended; one whose start time is not known is left alone', () => {
    const reused = world({ procs: { 12: { startMs: NOW + 600_000 } }, batch: 12 });
    expect(reused.stop({ now: NOW + 900_000 }).code).toBe(0);
    expect(reused.killed).toEqual([]);
    expect(reused.left()).toEqual([]);
    const unknown = world({ procs: { 12: { startMs: NaN } }, batch: 12 });
    const r = unknown.stop();
    expect(r.code).toBe(1);
    expect(unknown.killed).toEqual([]);
    expect(unknown.left()).toEqual([BM.BATCH_RUN_LOCK]);
    expect(r.lines.join('\n')).toMatch(/start time/);
  });

  it('failure path: a stop while the batch lands is refused: nothing is ended and no lock is touched', () => {
    for (const x of [{ merge: 'held' as const }, { state: { task: '--batch' } }]) {
      const w = world({ procs: { 12: before }, batch: 12, ...x });
      const r = w.stop();
      expect(r.code).toBe(1);
      expect(r.lines.join('\n')).toMatch(/^NOT STOPPED/);
      expect(w.killed).toEqual([]);
      expect(w.left()).toEqual([BM.BATCH_RUN_LOCK]);
    }
  });

  it('a process that outlives the stop keeps its lock, and no batch at all is said', () => {
    const w = world({ procs: { 12: before }, batch: 12 });
    const r = w.stop({ kill: () => true });
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/still runs/);
    expect(w.left()).toEqual([BM.BATCH_RUN_LOCK]);
    expect(w.calls).toEqual(['take', 'release']);
    expect(world().stop()).toMatchObject({ code: 0, lines: [expect.stringMatching(/No batch is running/)] });
  });
});
