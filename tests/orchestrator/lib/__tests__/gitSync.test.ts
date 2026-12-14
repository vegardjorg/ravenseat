// =============================================================
// gitSync.test.ts: the pure part of `ravenseat sync` (lib/gitSync.js), with no git and no process.
//
// Locks: the plan from the two counts (up to date, fast-forward, merge after a trial); the trial merge's NUL-separated
// output (clean, conflicts with the paths, a git that cannot run it); the merge message carries the orchestrator
// trailer push-check reads; the base health reset after a sync (current cleared, a red kept, one `synced` history entry,
// the green history kept for the next check's base); the report and the conflict stop lines.
// The sync itself against temporary repos: tests/orchestrator/__tests__/queueSync.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */
const GS = require('../../../../plugin/scripts/orchestrator/lib/gitSync.js') as any;
const BH = require('../../../../plugin/scripts/orchestrator/lib/baseHealth.js') as any;
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/commits.js') as any;

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const T = 'c'.repeat(40);

describe('syncPlan', () => {
  it('nothing behind is up to date, whatever is unpushed', () => {
    expect(GS.syncPlan({ behind: 0, ahead: 0 })).toBe('up-to-date');
    expect(GS.syncPlan({ behind: 0, ahead: 4 })).toBe('up-to-date');
    expect(GS.syncPlan()).toBe('up-to-date');
  });
  it('behind with nothing unpushed is a fast-forward; with unpushed work a merge', () => {
    expect(GS.syncPlan({ behind: 2, ahead: 0 })).toBe('fast-forward');
    expect(GS.syncPlan({ behind: 2, ahead: 3 })).toBe('merge');
  });
});

describe('parseCount: a failed rev-list is never 0', () => {
  it('a whole number is the count', () => {
    expect(GS.parseCount('0')).toBe(0);
    expect(GS.parseCount(' 12\n')).toBe(12);
  });
  it('null (git failed), empty or other output is null, so sync stops instead of calling the base up to date', () => {
    expect(GS.parseCount(null)).toBeNull();
    expect(GS.parseCount(undefined)).toBeNull();
    expect(GS.parseCount('')).toBeNull();
    expect(GS.parseCount('fatal: bad revision')).toBeNull();
    expect(GS.parseCount('-1')).toBeNull();
  });
});

describe('the shared constants are the owners\' own', () => {
  it('the trailer is lib/logic/commits.js ORCHESTRATOR_TRAILER and the history cap lib/baseHealth.js HISTORY_MAX', () => {
    expect(GS.ORCHESTRATOR_TRAILER).toBe(C.ORCHESTRATOR_TRAILER);
    expect(GS.HISTORY_MAX).toBe(BH.HISTORY_MAX);
  });
});

describe('parseMergeTree', () => {
  it('exit 0 is clean with the tree', () => {
    expect(GS.parseMergeTree(`${T}\0`, 0)).toEqual({ ok: true, clean: true, tree: T, conflicts: [] });
  });
  it('exit 1 names each conflicting path once, also one with spaces', () => {
    expect(GS.parseMergeTree(`${T}\0lib/a.js\0docs/b c.md\0lib/a.js\0`, 1)).toEqual({
      ok: true, clean: false, tree: T, conflicts: ['lib/a.js', 'docs/b c.md'],
    });
  });
  it('any other exit, or no tree, is an error (git without merge-tree --write-tree)', () => {
    expect(GS.parseMergeTree('', 129)).toMatchObject({ ok: false });
    expect(GS.parseMergeTree('usage: git merge-tree', 1).error).toMatch(/2\.38/);
  });
});

describe('mergeMessage', () => {
  it('names the refs and carries the orchestrator trailer push-check and external read', () => {
    const m = GS.mergeMessage({ remoteRef: 'origin/main', base: 'main', behind: 2, ahead: 3 });
    expect(m.split('\n')[0]).toBe('Merge origin/main into main (ravenseat sync)');
    expect(m).toContain('2 commit(s) not in main; main had 3 unpushed');
    expect(C.hasOrchestratorTrailer(m)).toBe(true);
  });
});

describe('syncedHealth: the base health after a sync that changed the base', () => {
  const x = { from: A, to: B, branch: 'main', mode: 'merge', remoteRef: 'origin/main', at: '2026-12-14T10:00:00.000Z' };
  it('a green verdict for the old tip is reset: no current, one synced entry, the green history kept', () => {
    const green = { tip: A, branch: 'main', status: 'green', at: '2026-12-14T09:00:00.000Z' };
    const state = GS.syncedHealth({ current: green, history: [green] }, x);
    expect(state.current).toBeNull();
    expect(state.history).toHaveLength(2);
    expect(state.history[0]).toBe(green);
    expect(state.history[1]).toMatchObject({ tip: B, status: 'synced', synced_from: A, mode: 'merge', was: { tip: A, status: 'green' } });
    // What the readers make of it: unknown at the new tip (the next merge checks first), the old green still the base.
    expect(BH.verdict(state, B)).toBe('unknown');
    expect(BH.greenBase(state, B, () => true)).toBe(green);
    expect(BH.healthLine({ state, tip: B, setup: { enabled: true }, branch: 'main' })).toMatch(/not checked yet/);
    expect(GS.healthResetLine({ state, branch: 'main' })).toMatch(/health reset/);
  });
  it('a red verdict is kept as current until a check on the new tip (a sync never clears a red)', () => {
    const red = { tip: A, branch: 'main', status: 'red', at: '2026-12-14T09:00:00.000Z', fix_task: 'X-BASE1' };
    const state = GS.syncedHealth({ current: red, history: [red] }, x);
    expect(state.current).toBe(red);
    expect(state.history.at(-1)).toMatchObject({ status: 'synced', was: { status: 'red' } });
    expect(state.history.at(-1).note).toMatch(/red verdict is kept/);
    expect(GS.healthResetLine({ state, branch: 'main' })).toMatch(/still red .*X-BASE1|X-BASE1.*still red/);
  });
  it('an empty or broken state gets the entry; the history stays at HISTORY_MAX', () => {
    expect(GS.syncedHealth(null, x)).toMatchObject({ current: null, history: [{ status: 'synced', tip: B }] });
    const many = Array.from({ length: 25 }, (_, i) => ({ tip: String(i), status: 'green' }));
    const state = GS.syncedHealth({ current: null, history: many }, x);
    expect(state.history).toHaveLength(GS.HISTORY_MAX);
    expect(state.history.at(-1).status).toBe('synced');
    expect(GS.HISTORY_MAX).toBe(BH.HISTORY_MAX);
  });
});

describe('the report lines', () => {
  it('movedLines: the fetch, both counts, the commits and the files', () => {
    const lines = GS.movedLines({
      remoteRef: 'origin/main', base: 'main', before: A, after: B, behind: 2, ahead: 1,
      commits: [{ sha: B, subject: 'bump x' }, { sha: T, subject: 'fix y' }], files: ['package.json'],
    });
    expect(lines[0]).toBe(`Fetched origin/main: ${A.slice(0, 12)} -> ${B.slice(0, 12)}.`);
    expect(lines[1]).toBe('origin/main has 2 commit(s) not in main; main has 1 not pushed.');
    expect(lines).toContain(`  ${B.slice(0, 8)}  bump x`);
    expect(lines.at(-1)).toBe('  files: package.json');
    expect(GS.movedLines({ remoteRef: 'origin/main', base: 'main', before: B, after: B })[0]).toMatch(/unchanged/);
  });
  it('conflictLines: STOP, each path, the base unchanged, never a rebase or force', () => {
    const lines = GS.conflictLines({ remoteRef: 'origin/main', base: 'main', tip: A, conflicts: ['lib/a.js', 'b.md'] });
    expect(lines[0]).toMatch(/^STOP: .*conflicts in 2 path/);
    expect(lines).toContain('  lib/a.js');
    expect(lines.join('\n')).toContain(`main is unchanged at ${A.slice(0, 12)}`);
    expect(lines.join('\n')).toMatch(/never a rebase/);
  });
});
