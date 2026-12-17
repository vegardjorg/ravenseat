// =============================================================
// mergeFlags.test.ts: the flags `ravenseat merge` knows and the --dry text (cli/merge/mergeFlags.mjs, MERGE-DRY-1).
// Pure: no process, no git. The CLI smoke test is in lib/__tests__/mergeWaitingOn.test.ts (merge --dry).
// =============================================================
import { describe, expect, it } from 'vitest';

import { dryPlanLines, MERGE_SWITCHES, unknownFlagLine, unknownFlags } from '../../../../plugin/scripts/orchestrator/cli/merge/mergeFlags.mjs';

describe('unknownFlags', () => {
  it('names a flag merge does not know (17.12: --dry merged for real), each once and in order', () => {
    expect(unknownFlags(['AUD-B3-2', '--without-fill', '--dyr'])).toEqual(['--dyr']);
    expect(unknownFlags(['X', '--allow-gaurd', '--nope', '--allow-gaurd'])).toEqual(['--allow-gaurd', '--nope']);
    expect(unknownFlags(['X', '-f'])).toEqual(['-f']);
  });

  it('passes every known switch, a value flag with its value, and --flag=value', () => {
    expect(unknownFlags(['X', ...MERGE_SWITCHES])).toEqual([]);
    expect(unknownFlags(['X', '--dry', '--without-fill'])).toEqual([]);
    // the value after a value flag is never read as a flag, even when it starts with --
    expect(unknownFlags(['X', '--scratchpad', '--odd-folder', '--done-cwd', 'C:/w'])).toEqual([]);
    expect(unknownFlags(['--batch', '--resume', '--skip', 'A', '--max', '3'])).toEqual([]);
    expect(unknownFlags(['X', '--scratchpad=C:/s', '--by', 'owner'])).toEqual([]);
    expect(unknownFlags(['X', '--colour=red'])).toEqual(['--colour=red']);
    expect(unknownFlags([])).toEqual([]);
  });

  it('the stop line says nothing was done and names the known flags', () => {
    const line = unknownFlagLine(['--dyr'], { cli: 'rs' });
    expect(line).toMatch(/^STOP: rs merge does not know --dyr; nothing was done\. Known flags: /);
    expect(line).toContain('--dry');
    expect(line).toContain('--scratchpad <value>');
    expect(line.split('\n')).toHaveLength(1);
  });
});

describe('dryPlanLines', () => {
  const base = {
    id: 'T1', status: 'review', branch: 'queue/T1', exists: true, ahead: 2, tip: 'a'.repeat(40), base: 'main', stops: [],
    drift: [], violations: [], gate: 'green at aaaaaaaaaaaa: reused, not run again', done: null, reviewItems: [],
    baseVerdict: 'green', partial: false, migr: false, withoutFill: false, cli: 'rs',
  };

  it('a clean task: the steps, no drift, no items, and that nothing is done', () => {
    const lines = dryPlanLines(base);
    expect(lines[0]).toMatch(/^DRY RUN: rs merge T1: nothing is merged, no worktree is removed, the task is not set done\.$/);
    expect(lines).toContain('  ownership: every changed file is owned (no drift)');
    expect(lines).toContain('  gates: green at aaaaaaaaaaaa: reused, not run again');
    expect(lines).toContain('  review items: none open');
    expect(lines).toContain('  steps: merge-track -> gates -> base gate -> done -> fill');
    expect(lines.at(-1)).toBe('Next: rs merge T1 without --dry runs it.');
  });

  it('stops, drift, guard paths and open items are named, and then no step would run', () => {
    const lines = dryPlanLines({
      ...base,
      stops: ['T1 waits on owner question(s) Q1.\nmore'],
      drift: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'],
      violations: [{ path: 'hooks/x.mjs', reason: 'protected' }],
      reviewItems: ['M1 tests: thing'],
      migr: true,
      withoutFill: true,
    });
    expect(lines).toContain('  would stop: T1 waits on owner question(s) Q1.');
    expect(lines.some((l) => l.includes('6 file(s) outside owned_files: a.ts, b.ts, c.ts, d.ts, e.ts and 1 more'))).toBe(true);
    expect(lines.some((l) => l.includes('merge guard: 1 protected path(s)') && l.includes('hooks/x.mjs'))).toBe(true);
    expect(lines).toContain('  review items open (they stop the merge): 1');
    expect(lines).toContain('  steps: none would run (see the stops above)');
  });

  it('a missing branch says so; migration and without-fill change the step list', () => {
    expect(dryPlanLines({ ...base, exists: false })[1]).toBe('  task: T1 status review, branch queue/T1 does not exist');
    expect(dryPlanLines({ ...base, migr: true, withoutFill: true })).toContain('  steps: merge-track -> migration push -> gates -> base gate -> done');
  });
});
