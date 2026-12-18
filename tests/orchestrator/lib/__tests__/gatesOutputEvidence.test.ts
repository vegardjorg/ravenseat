// Unit tests for the pure parts of a gate run that SPLIT-GATES-1 moved out of gates.mjs (review rest cicd-RV80):
//   cli/gates/output.mjs   lines, lastTestFileIn, cpuProgress, logQuoted (only the spawned gates E2E tests covered them)
//   cli/gates/evidence.mjs fullDeltaHint (the FULL-HINT line had no test; its catch returns null, so a broken require
//                          path would lose the hint silently) and recordEvidence's windowClosed when the coverage line
//                          throws after recordRun (review security L1).
// No process, no git: lib/gateEvidence.js functions are replaced on its module object (the modules read it with
// require) and put back after each test.
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cpuProgress, lastTestFileIn, lines, logQuoted, STALL_CPU_SHARE } from '../../../../plugin/scripts/orchestrator/cli/gates/output.mjs';
import { fullDeltaHint, recordEvidence } from '../../../../plugin/scripts/orchestrator/cli/gates/evidence.mjs';

const require = createRequire(import.meta.url);
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as Record<string, unknown>;

describe('cli/gates/output.mjs pure helpers', () => {
  it('lines: git output to trimmed forward-slash paths, [] for null', () => {
    expect(lines(null)).toEqual([]);
    expect(lines(undefined)).toEqual([]);
    expect(lines('')).toEqual([]);
    expect(lines(' a\\b.js \r\nc/d.ts\n\n')).toEqual(['a/b.js', 'c/d.ts']);
  });

  it('lastTestFileIn: the last test or spec file named in a chunk, null when none', () => {
    expect(lastTestFileIn('no files here')).toBeNull();
    expect(lastTestFileIn(' ✓ tests/a.test.ts (3)\n FAIL  src\\b.spec.mjs > x\n')).toBe('src\\b.spec.mjs');
    expect(lastTestFileIn('x.test.tsx then @scope/y.spec.cjs')).toBe('@scope/y.spec.cjs');
    expect(lastTestFileIn('helper.ts and test.ts')).toBeNull();
  });

  it('cpuProgress: at least STALL_CPU_SHARE of one core between two samples; a missing or unordered sample is none', () => {
    expect(STALL_CPU_SHARE).toBe(0.05);
    expect(cpuProgress(null, { ms: 100, at: 1000 })).toBe(false);
    expect(cpuProgress({ ms: 0, at: 0 }, null)).toBe(false);
    expect(cpuProgress({ ms: 0, at: 1000 }, { ms: 500, at: 1000 })).toBe(false); // no time passed
    expect(cpuProgress({ ms: 0, at: 0 }, { ms: 50, at: 1000 })).toBe(true); // exactly 5 %
    expect(cpuProgress({ ms: 0, at: 0 }, { ms: 49, at: 1000 })).toBe(false);
  });

  it('logQuoted: a NOT COMPLETED line at a line start is quoted, leading blanks kept; elsewhere untouched', () => {
    expect(logQuoted(null)).toBe('');
    expect(logQuoted('NOT COMPLETED: x')).toBe('> NOT COMPLETED: x');
    expect(logQuoted('a\n  NOT COMPLETED: y\nb')).toBe('a\n  > NOT COMPLETED: y\nb');
    expect(logQuoted('a\rNOT COMPLETED: z')).toBe('a\r> NOT COMPLETED: z');
    expect(logQuoted('said NOT COMPLETED: here')).toBe('said NOT COMPLETED: here');
    // What the readers match after the quote: no line starts with the verdict any more.
    expect(/^NOT COMPLETED:/m.test(logQuoted('x\nNOT COMPLETED: y\r\nNOT COMPLETED: z'))).toBe(false);
  });
});

describe('cli/gates/evidence.mjs', () => {
  const SHA = 'a'.repeat(40);
  const BASE = 'b'.repeat(40);
  let folder: string | undefined;
  const saved: Array<[string, unknown]> = [];
  /** Replaces GE[name] for this test; afterEach puts the original back. */
  const stub = (name: string, fn: (...a: any[]) => unknown) => {
    saved.push([name, GE[name]]);
    GE[name] = fn;
  };
  beforeEach(() => {
    folder = process.env.QUEUE_FOLDER;
    process.env.QUEUE_FOLDER = path.join(os.tmpdir(), 'ravenseat-ks-s48-no-store');
  });
  afterEach(() => {
    for (const [name, fn] of saved.splice(0).reverse()) GE[name] = fn;
    if (folder === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = folder;
  });

  it('fullDeltaHint: the green line names --delta, the base and how far back; git gets the plan arguments spread', () => {
    const planArgs: any[] = [];
    const gitArgs: string[][] = [];
    stub('readStore', () => ({ version: 1, entries: [] }));
    stub('deltaPlan', (entries: unknown, o: { sha: string; cfg: unknown; git: (a: string[]) => unknown }) => {
      planArgs.push(o);
      o.git(['rev-list', 'x']);
      return { ok: true, base: BASE, back: 2, red: null };
    });
    const line = fullDeltaHint({ K: {}, start: { sha: SHA }, git: (...a: string[]) => gitArgs.push(a) && '' });
    expect(line).toBe(`FULL: delta proves this: ravenseat gates --delta (only tests and docs changed since the green full run at ${BASE.slice(0, 12)}, 2 commit(s) back). The full run goes on.`);
    expect(planArgs[0]).toMatchObject({ sha: SHA, cfg: {} });
    expect(gitArgs).toEqual([['rev-list', 'x']]);
  });

  it('fullDeltaHint: a red base says "can prove" and names the rerun', () => {
    stub('readStore', () => ({ version: 1, entries: [] }));
    stub('deltaPlan', () => ({ ok: true, base: BASE, back: 1, red: ['t/a.test.ts'] }));
    const line = fullDeltaHint({ K: {}, start: { sha: SHA }, git: () => '' });
    expect(line).toMatch(/^FULL: delta can prove this: ravenseat gates --delta \(only tests and docs changed since the red full run at b{12}, 1 commit\(s\) back; it proves the tip only if that run's failing files pass now\)/);
  });

  it('fullDeltaHint: null when deltaProof is off, the plan is not ok, or the store cannot be read', () => {
    let calls = 0;
    let plan: object = { ok: true, base: BASE, back: 1, red: null };
    stub('deltaPlan', () => {
      calls += 1;
      return plan;
    });
    stub('readStore', () => ({ version: 1, entries: [] }));
    expect(fullDeltaHint({ K: { gates: { deltaProof: false } }, start: { sha: SHA }, git: () => '' })).toBeNull();
    expect(calls).toBe(0);
    plan = { ok: false, why: 'more than tests and docs changed' };
    expect(fullDeltaHint({ K: {}, start: { sha: SHA }, git: () => '' })).toBeNull();
    expect(calls).toBe(1);
    stub('readStore', () => {
      throw new Error('unreadable');
    });
    expect(fullDeltaHint({ K: {}, start: { sha: SHA }, git: () => '' })).toBeNull();
  });

  it('recordEvidence: windowClosed stays true when the coverage line throws after recordRun (the caller forgets the window)', () => {
    let runs = 0;
    stub('setupHash', () => 'h');
    stub('entry', (x: object) => ({ ...x }));
    stub('lockWaitMs', () => 0);
    stub('recordRun', () => {
      runs += 1;
      return { recorded: true, tampered: false };
    });
    stub('coverageLine', () => {
      throw new Error('coverage broke');
    });
    const out = recordEvidence(
      { kind: 'quick', ran: ['lint'], failed: [], exit: 0, want: { wanted: true }, before: { text: '' } },
      { K: { gates: {}, branchPrefix: 'queue/' }, start: { sha: SHA, clean: true }, headNow: () => ({ sha: SHA, branch: 'main' }), trackOption: null, cleanRun: null, timedOutGates: new Set(), stalledGates: new Set(), notStarted: [] },
    );
    expect(runs).toBe(1);
    expect(out).toMatchObject({ recorded: true, tampered: false, covered: '', windowClosed: true });
  });
});
