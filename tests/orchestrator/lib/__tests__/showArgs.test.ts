// =============================================================
// showArgs.test.ts: lib/showArgs.js, the flag check and the plain row filter of `ravenseat show` (TOKEN-14).
//
// Why: `show --full --grep x` ignored the made-up flag and printed the whole table (review 13.12 L06). Pure logic only;
// the CLI smoke is in lib/__tests__/queueAnswer.test.ts (TOKEN-14 case).
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const SA = require('../../../../plugin/scripts/orchestrator/lib/showArgs.js');

describe('showArgError', () => {
  it('accepts the known flags, their values and no arguments', () => {
    for (const args of [[], ['--full'], ['--full', '--all'], ['--grouped', '--project', 'p'], ['--filter', 'TOKEN'], ['--ids', 'A-1,B-2', '--full'], ['--summary'], ['--json']])
      expect(SA.showArgError(args)).toBeNull();
  });
  it('leaves show <id> to info, which has its own flags', () => {
    expect(SA.showArgError(['T-1', '--field', 'status'])).toBeNull();
  });
  it('refuses an unknown flag in one line with one valid example', () => {
    const e = SA.showArgError(['--full', '--grep', 'x']);
    expect(e).toMatch(/^show: unknown flag --grep /);
    expect(e).toContain('Example: ravenseat show --filter TOKEN');
    expect(e).not.toContain('\n');
    expect(SA.showArgError(['-g'])).toMatch(/unknown flag -g/);
  });
  it('refuses a flag without its value, an empty value and a stray word', () => {
    expect(SA.showArgError(['--filter'])).toMatch(/--filter needs a value/);
    expect(SA.showArgError(['--filter', '--full'])).toMatch(/--filter needs a value/);
    expect(SA.showArgError(['--filter', '  '])).toMatch(/--filter needs a value/);
    expect(SA.showArgError(['--ids', ','])).toMatch(/--ids needs task ids/);
    expect(SA.showArgError(['--full', 'TOKEN'])).toMatch(/unexpected word "TOKEN"/);
  });
});

describe('rowFilter', () => {
  const rows = [
    { id: 'TOKEN-14', title: 'show rejects unknown flags' },
    { id: 'TOKEN-8', title: 'add rules' },
    { id: 'PERM-12C', title: 'owner said token line' },
    { id: 'OTHER-1', title: 'nothing here' },
  ];
  const ids = (f: { test: (o: unknown) => boolean }) => rows.filter((o) => f.test(o)).map((o) => o.id);
  it('is null without --filter or --ids', () => {
    expect(SA.rowFilter(['--full'])).toBeNull();
    expect(SA.rowFilter([])).toBeNull();
  });
  it('--filter matches the id or the title, any case', () => {
    const f = SA.rowFilter(['--full', '--filter', 'token']);
    expect(ids(f)).toEqual(['TOKEN-14', 'TOKEN-8', 'PERM-12C']);
    expect(f.label).toBe('--filter "token"');
  });
  it('--ids is an exact list; with --filter both must match', () => {
    expect(ids(SA.rowFilter(['--ids', 'token-8, OTHER-1']))).toEqual(['TOKEN-8', 'OTHER-1']);
    expect(ids(SA.rowFilter(['--ids', 'TOKEN-8,OTHER-1', '--filter', 'rules']))).toEqual(['TOKEN-8']);
    expect(SA.rowFilter(['--ids', 'A-1,B-2']).label).toBe('--ids A-1,B-2');
  });
  it('a filter that matches nothing gives a count line, and a cut says how much', () => {
    const f = SA.rowFilter(['--filter', 'zzzqq']);
    expect(ids(f)).toEqual([]);
    expect(SA.zeroLine(f, 4)).toBe('show: 0 of 4 row(s) match --filter "zzzqq".');
    expect(SA.cutLine(50, 50)).toBeNull();
    expect(SA.cutLine(50, 73)).toMatch(/23 more matching row\(s\) not shown \(showing 50 of 73\)/);
  });
  it('cuts at FILTER_MAX (50): exactly 50 is not cut, 51 is cut by one', () => {
    expect(SA.FILTER_MAX).toBe(50);
    expect(SA.cutLine(SA.FILTER_MAX, SA.FILTER_MAX)).toBeNull();
    expect(SA.cutLine(SA.FILTER_MAX, SA.FILTER_MAX + 1)).toMatch(/^… 1 more matching row\(s\) not shown \(showing 50 of 51\)/);
  });
});

describe('SHOW_FLAGS and idList', () => {
  it('SHOW_FLAGS is frozen and marks exactly the value flags', () => {
    expect(Object.isFrozen(SA.SHOW_FLAGS)).toBe(true);
    expect(Object.keys(SA.SHOW_FLAGS).filter((k) => SA.SHOW_FLAGS[k]).sort()).toEqual(['--filter', '--ids', '--project']);
    // Every flag show knows is accepted by the check (value flags with a value).
    for (const k of Object.keys(SA.SHOW_FLAGS)) expect(SA.showArgError(SA.SHOW_FLAGS[k] ? [k, 'A-1'] : [k]), k).toBeNull();
  });
  it('idList splits on commas and spaces and drops empties', () => {
    expect(SA.idList('A-1, B-2  C-3,,')).toEqual(['A-1', 'B-2', 'C-3']);
    expect(SA.idList('')).toEqual([]);
    expect(SA.idList(undefined)).toEqual([]);
  });
});
