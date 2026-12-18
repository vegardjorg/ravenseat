// DX-3: lib/awayStop.js, the away run's count and spend limits (pulse-check --until --max-merged / --max-spend). Pure
// logic and the pulse step with its reads and writes injected: no process, no queue folder.
import { describe, expect, it } from 'vitest';

const AS = require('../../../../plugin/scripts/orchestrator/lib/awayStop.js');

const START = '2026-12-18T00:00:00.000Z';
const T0 = Date.parse(START);
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const done = (id: string, min: number) => ({ id, status: 'done', done: at(min) });

describe('limitArgs: the two flags', () => {
  it('none given: nothing changes', () => {
    expect(AS.limitArgs({ until: T0 + 3600_000, maxMerged: null, maxSpend: null })).toEqual({});
    expect(AS.limitArgs({ until: null })).toEqual({});
  });
  it('whole merges from 1 and a spend over 0, as numbers', () => {
    expect(AS.limitArgs({ until: T0, maxMerged: '5', maxSpend: '15.5' })).toEqual({ maxMerged: 5, maxSpend: 15.5 });
    expect(AS.limitArgs({ until: T0, maxMerged: '2' })).toEqual({ maxMerged: 2, maxSpend: null });
  });
  it('a wrong value or no --until is a usage error', () => {
    expect(AS.limitArgs({ until: T0, maxMerged: '0' }).error).toMatch(/--max-merged/);
    expect(AS.limitArgs({ until: T0, maxMerged: '2.5' }).error).toMatch(/--max-merged/);
    expect(AS.limitArgs({ until: T0, maxSpend: '0' }).error).toMatch(/--max-spend/);
    expect(AS.limitArgs({ until: T0, maxSpend: 'ten' }).error).toMatch(/--max-spend/);
    expect(AS.limitArgs({ until: null, maxMerged: '2' }).error).toMatch(/need --until/);
    expect(AS.limitArgs({ until: null, maxSpend: '3' }).error).toMatch(/need --until/);
  });
});

describe('mergedSince and spentSince: only what came after the loop started', () => {
  it('counts done tasks merged at or after the start (not before, not open ones, not external)', () => {
    const queue = { tasks: [done('A', -5), done('B', 0), done('C', 10), { id: 'D', status: 'review' }, { ...done('E', 20), external: true }] };
    expect(AS.mergedSince(queue, T0)).toBe(2);
    expect(AS.mergedSince({}, T0)).toBe(0);
  });
  it('sums the measured usage events at or after the start', () => {
    const events = [{ time: at(-1), usd: 4 }, { time: at(0), usd: 1.25 }, { time: at(30), usd: 2.5 }, { time: 'bad', usd: 9 }];
    expect(AS.spentSince(events, T0)).toBeCloseTo(3.75);
    expect(AS.spentSince(null, T0)).toBe(0);
  });
});

describe('reached', () => {
  it('no limits: never stops', () => {
    expect(AS.reached({ startedAt: T0, mergedSince: 50, spentSince: 900 })).toEqual({ stop: false, reason: null });
  });
  it('the merge count at the limit stops, with the reason named', () => {
    expect(AS.reached({ startedAt: T0, mergedSince: 1, spentSince: 0, maxMerged: 2 }).stop).toBe(false);
    expect(AS.reached({ startedAt: T0, mergedSince: 2, spentSince: 0, maxMerged: 2 })).toEqual({ stop: true, reason: 'away run limit: 2 merged' });
  });
  it('the spend at or over the limit stops', () => {
    expect(AS.reached({ startedAt: T0, mergedSince: 0, spentSince: 14.99, maxSpend: 15 }).stop).toBe(false);
    const r = AS.reached({ startedAt: T0, mergedSince: 0, spentSince: 15, maxSpend: 15 });
    expect(r).toEqual({ stop: true, reason: 'away run limit: 15.00 USD spent (limit 15.00)' });
  });
  it('no start time: never stops', () => {
    expect(AS.reached({ startedAt: NaN, mergedSince: 9, spentSince: 0, maxMerged: 1 }).stop).toBe(false);
  });
});

/** The pulse step with an in-memory queue, loop state and time log. */
function harness({ tasks = [] as object[], events = [] as object[], loop = { started: START, until: at(600), ticks: 1 } as Record<string, unknown> | null, drain = null as object | null } = {}) {
  const state = { queue: { tasks: [...tasks], ...(drain ? { drain } : {}) } as Record<string, unknown>, loop, edits: 0, loopWrites: 0 };
  const deps = {
    folder: 'X',
    now: T0 + 120 * 60_000,
    read: () => JSON.parse(JSON.stringify(state.queue)),
    edit: (fn: (q: Record<string, unknown>) => unknown) => { state.edits += 1; return fn(state.queue); },
    rows: () => [],
    usageEvents: () => events,
    readLoop: () => state.loop,
    writeLoop: (_f: string, s: Record<string, unknown>) => { state.loopWrites += 1; state.loop = s; return true; },
  };
  return { state, deps };
}

describe('pulseStep: the pulse sets the drain once when a limit is reached', () => {
  it('acceptance 1: --max-merged 2 drains once after the second merge since the start, with the reason', () => {
    const { state, deps } = harness({ tasks: [done('OLD', -30), done('A', 10)] });
    const args = { until: T0 + 600 * 60_000, maxMerged: 2, maxSpend: null };
    expect(AS.pulseStep(args, deps)).toBeNull(); // one merge since the start
    expect(state.queue.drain).toBeUndefined();
    expect(state.edits).toBe(0);
    (state.queue.tasks as object[]).push(done('B', 20)); // the second merge
    const r = AS.pulseStep(args, deps);
    expect(r?.reason).toBe('away run limit: 2 merged');
    expect(r?.line).toMatch(/^AWAY RUN LIMIT: away run limit: 2 merged\./);
    expect(state.queue.drain).toMatchObject({ reason: 'away run limit: 2 merged', by: 'away-run' });
    expect(state.edits).toBe(1);
    // Once: the owner resumes (the drain is lifted) and a third merge lands; the same loop drains no more.
    delete state.queue.drain;
    (state.queue.tasks as object[]).push(done('C', 30));
    expect(AS.pulseStep(args, deps)).toBeNull();
    expect(state.queue.drain).toBeUndefined();
    expect(state.edits).toBe(1);
  });
  it('acceptance 2: measured spend since the start at or over --max-spend drains', () => {
    const { state, deps } = harness({ events: [{ time: at(-10), usd: 50 }, { time: at(5), usd: 6 }, { time: at(50), usd: 4 }] });
    const r = AS.pulseStep({ until: T0 + 600 * 60_000, maxMerged: null, maxSpend: 10 }, deps);
    expect(r?.reason).toBe('away run limit: 10.00 USD spent (limit 10.00)');
    expect(state.queue.drain).toMatchObject({ reason: 'away run limit: 10.00 USD spent (limit 10.00)' });
    expect(state.loop).toMatchObject({ limit_drained: { reason: 'away run limit: 10.00 USD spent (limit 10.00)' } });
  });
  it('the pulse wiring: args.awayStop = pulseStep(...) carries the AWAY RUN LIMIT display line the pulse prints, once', () => {
    // As the two WIRE lines in cli/pulseCheck.mjs use it: the step's result on args, its line pushed after the drain line.
    const printed = (args: Record<string, unknown>, deps: object) => {
      args.awayStop = AS.pulseStep(args, deps);
      const lines: string[] = [];
      const r = args.awayStop as { line?: string } | null;
      if (r?.line) lines.push(r.line);
      return lines;
    };
    const merged = harness({ tasks: [done('A', 10), done('B', 20)] });
    const mArgs = { until: T0 + 600 * 60_000, maxMerged: 2, maxSpend: null };
    expect(printed(mArgs, merged.deps)).toEqual(['AWAY RUN LIMIT: away run limit: 2 merged. The queue is drained: nothing new starts, running work finishes.']);
    expect(printed(mArgs, merged.deps)).toEqual([]); // the next tick: said once
    const spend = harness({ events: [{ time: at(5), usd: 12.345 }] });
    expect(printed({ until: T0, maxMerged: null, maxSpend: 12 }, spend.deps)).toEqual([
      'AWAY RUN LIMIT: away run limit: 12.35 USD spent (limit 12.00). The queue is drained: nothing new starts, running work finishes.',
    ]);
    expect(printed({ until: T0, maxMerged: null, maxSpend: null }, harness().deps)).toEqual([]);
  });
  // cicd-RV96 (KS-S43 gap#2 L1): the WIRE lines are applied now, so the real pulseCheck.mjs is pinned, not a rebuilt
  // copy: it parses the flags, sets args.awayStop from pulseStep, and prints its line after the drain line. A
  // pulse-level run would be a spawned CLI (an end-to-end test), so the source is read here instead.
  it('pulseCheck.mjs parses the flags, stores pulseStep on args.awayStop and prints its line after the drain line', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const src: string = fs.readFileSync(path.join(__dirname, '../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs'), 'utf8');
    expect(src).toMatch(/require\('\.\/lib\/awayStop\.js'\)\.limitArgs\(out\)/);
    expect(src).toMatch(/args\.awayStop = require\('\.\/lib\/awayStop\.js'\)\.pulseStep\(args, \{[^}]*read[^}]*edit[^}]*rows:/);
    const drainAt = src.indexOf('if (drain) lines.push(drain);');
    const awayAt = src.indexOf('if (args.awayStop?.line) lines.push(args.awayStop.line);');
    expect(drainAt).toBeGreaterThan(0);
    expect(awayAt).toBeGreaterThan(drainAt);
    // The display line goes in `lines` only, never in the items (so never in the exit code).
    expect(src).not.toMatch(/items\.push\(args\.awayStop/);
  });
  it('acceptance 2: under the limit nothing changes', () => {
    const { state, deps } = harness({ events: [{ time: at(-10), usd: 50 }, { time: at(5), usd: 6 }] });
    expect(AS.pulseStep({ until: T0, maxMerged: null, maxSpend: 10 }, deps)).toBeNull();
    expect([state.edits, state.loopWrites]).toEqual([0, 0]);
  });
  it('acceptance 2: without the flags nothing is read and nothing changes', () => {
    let reads = 0;
    const { state, deps } = harness({ tasks: [done('A', 10), done('B', 20), done('C', 30)], events: [{ time: at(5), usd: 999 }] });
    const counted = { ...deps, read: () => { reads += 1; return deps.read(); }, readLoop: () => { reads += 1; return deps.readLoop(); } };
    expect(AS.pulseStep({ until: T0 + 600 * 60_000, maxMerged: null, maxSpend: null }, counted)).toBeNull();
    expect(AS.pulseStep({ until: null }, counted)).toBeNull();
    expect([reads, state.edits, state.loopWrites]).toEqual([0, 0, 0]);
    expect(state.queue.drain).toBeUndefined();
  });
  it('a queue the owner already drained keeps its own reason and start; the loop is still marked', () => {
    const owner = { since: at(1), reason: 'owner said stop', by: 'owner' };
    const { state, deps } = harness({ tasks: [done('A', 10), done('B', 20)], drain: owner });
    const r = AS.pulseStep({ until: T0, maxMerged: 2, maxSpend: null }, deps);
    expect(r?.reason).toBe('away run limit: 2 merged');
    expect(state.queue.drain).toEqual(owner);
    expect(state.loop).toMatchObject({ limit_drained: { reason: 'away run limit: 2 merged' } });
  });
  it('no loop, an ended loop or a read that fails: nothing changes (the time limit still ends the loop)', () => {
    for (const loop of [null, { started: START, until: at(600), ended: { at: at(5), why: 'x' } }, { until: at(600) }]) {
      const { state, deps } = harness({ tasks: [done('A', 10), done('B', 20)], loop });
      expect(AS.pulseStep({ until: T0, maxMerged: 1, maxSpend: null }, deps)).toBeNull();
      expect(state.edits).toBe(0);
    }
    const { state, deps } = harness();
    expect(AS.pulseStep({ until: T0, maxMerged: 1, maxSpend: null }, { ...deps, read: () => { throw new Error('EBUSY'); } })).toBeNull();
    expect(state.edits).toBe(0);
  });
});
