// =============================================================
// mergeFlags.test.ts: the flags `ravenseat merge` knows and the --dry text (cli/merge/mergeFlags.mjs, MERGE-DRY-1).
// Pure: no process, no git. The CLI smoke test is in lib/__tests__/mergeWaitingOn.test.ts (merge --dry).
// =============================================================
import { describe, expect, it } from 'vitest';

import { dryPlanLines, MERGE_SWITCHES, parseMergeArgs, unknownFlagLine, unknownFlags } from '../../../../plugin/scripts/orchestrator/cli/merge/mergeFlags.mjs';

describe('unknownFlags', () => {
  it('names a flag merge does not know (17.12: --dry merged for real), each once and in order', () => {
    expect(unknownFlags(['AUD-B3-2', '--without-fill', '--dyr'])).toEqual(['--dyr']);
    expect(unknownFlags(['X', '--allow-gaurd', '--nope', '--allow-gaurd'])).toEqual(['--allow-gaurd', '--nope']);
    expect(unknownFlags(['X', '-f'])).toEqual(['-f']);
  });

  it('passes every known switch and a value flag with its value', () => {
    expect(unknownFlags(['X', ...MERGE_SWITCHES])).toEqual([]);
    expect(unknownFlags(['X', '--dry', '--without-fill'])).toEqual([]);
    // the value after a value flag is never read as a flag
    expect(unknownFlags(['X', '--scratchpad', 'C:/s', '--done-cwd', 'C:/w', '--by', 'owner'])).toEqual([]);
    expect(unknownFlags([])).toEqual([]);
  });

  // KS-S38 (cicd-RV65): a flag hidden as a flag value passed the check while cli/merge.mjs read it from the raw list.
  it('refuses a flag value that is missing or starts with -', () => {
    expect(unknownFlags(['T', '--without-fill', '--by', '--plan'])).toEqual(['--by --plan', '--plan']);
    expect(unknownFlags(['T', '--scratchpad', '--resume'])).toEqual(['--scratchpad --resume']);
    expect(unknownFlags(['T', '--scratchpad', '--odd-folder'])).toEqual(['--scratchpad --odd-folder', '--odd-folder']);
    expect(unknownFlags(['T', '--by'])).toEqual(['--by (no value)']);
  });
});

describe('parseMergeArgs (KS-S38: the hold and the route come from the parsed flags)', () => {
  it('merge T --without-fill --by --plan is refused and never passes the merge hold', () => {
    const p = parseMergeArgs(['T', '--without-fill', '--by', '--plan']);
    expect(p.batch).toBe(false);
    expect(p.holdExempt).toBe(false);
    expect(p.bad.length).toBeGreaterThan(0);
  });

  it('merge --batch --dry is refused (the batch reads no --dry and would merge for real)', () => {
    const p = parseMergeArgs(['--batch', 'A', 'B', '--dry']);
    expect(p.batch).toBe(true);
    expect(p.bad).toEqual(['--dry']);
    expect(unknownFlagLine(p.bad, { cli: 'rs', batch: true })).toMatch(/^STOP: rs merge --batch does not know --dry; nothing was done\./);
  });

  it('a batch --plan and a --resume pass the hold; a solo --plan or a hidden --batch does not', () => {
    expect(parseMergeArgs(['--batch', '--plan', '--json', 'A', 'B'])).toMatchObject({ batch: true, plan: true, holdExempt: true, bad: [], ids: ['A', 'B'] });
    expect(parseMergeArgs(['--batch', '--resume', '--skip', 'A'])).toMatchObject({ batch: true, holdExempt: true, bad: [] });
    expect(parseMergeArgs(['--batch', '--max', '3'])).toMatchObject({ batch: true, holdExempt: false, bad: [] });
    expect(parseMergeArgs(['T', '--resume'])).toMatchObject({ batch: false, holdExempt: true, bad: [] });
    expect(parseMergeArgs(['T', '--plan'])).toMatchObject({ batch: false, holdExempt: false, bad: ['--plan'] });
    expect(parseMergeArgs(['T', '--by', '--batch']).bad).toContain('--by --batch');
    expect(parseMergeArgs(['--batch', '--max', '--plan']).bad).toContain('--max --plan');
  });

  // Fix round 1 (security M1): the code reads `a.includes('--dry')`, so `--dry=1` would pass the check and merge for real.
  it('refuses every --flag=value form, --dry=1 included', () => {
    expect(unknownFlags(['X', '--dry=1'])).toEqual(['--dry=1']);
    expect(unknownFlags(['X', '--scratchpad=C:/s', '--allow-guard=yes'])).toEqual(['--scratchpad=C:/s', '--allow-guard=yes']);
    expect(unknownFlags(['X', '--colour=red'])).toEqual(['--colour=red']);
  });

  // Fix round 1 (security M2): cli/merge.mjs lets --plan past the merge hold, so a solo `merge T --plan` merged for real.
  it('refuses the batch-only flags on a solo merge', () => {
    for (const f of ['--batch', '--plan', '--json', '--auto-batch-run', '--batch-stop', '--skip', '--max']) expect(unknownFlags(['T', f])).toEqual([f]);
    expect(unknownFlags(['T', '--plan', '--json'])).toEqual(['--plan', '--json']);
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
