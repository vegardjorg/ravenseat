// =============================================================
// gatePaths.test.ts: gate rows with an optional paths list (ECO-4, lib/gatePaths.js, read by gates.mjs).
//
// Locks: (1) a --quick row with paths runs only when a changed file matches one of them, otherwise it is skipped with
// the line 'skipped: no change under <paths>'; a row without paths always runs; (2) the full gate and the delta push
// proof run every row, paths or not; (3) unknown changed files run every row (fail closed); (4) the config check:
// paths is a non-empty list of strings, cmd a non-empty string. Unit level: no process, no git.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const GP = require('../../../../plugin/scripts/orchestrator/lib/gatePaths.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const LIST = [
  'npm run lint',
  { cmd: 'npm --prefix apps/web test', paths: ['apps/web/**', 'packages/ui/'] },
  { cmd: 'npm --prefix apps/api test', paths: ['apps/api/'] },
  { cmd: 'npm run typecheck' },
];
const rows = () => GP.rowsOf(LIST, 'gates.quick').rows;

describe('rowsOf', () => {
  it('reads strings and { cmd, paths } rows; a row without paths always runs', () => {
    const r = GP.rowsOf([...LIST, '  ', ''], 'gates.quick');
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { cmd: 'npm run lint', paths: null },
      { cmd: 'npm --prefix apps/web test', paths: ['apps/web/**', 'packages/ui/'] },
      { cmd: 'npm --prefix apps/api test', paths: ['apps/api/'] },
      { cmd: 'npm run typecheck', paths: null },
    ]);
  });

  it('names a paths list that is empty, not a list or holds a non-string, and a row without cmd', () => {
    expect(GP.rowProblem({ cmd: 'x', paths: [] })).toMatch(/non-empty list of strings/);
    expect(GP.rowProblem({ cmd: 'x', paths: 'apps/web/**' })).toMatch(/non-empty list of strings/);
    expect(GP.rowProblem({ cmd: 'x', paths: ['apps/web/', 3] })).toMatch(/only non-empty strings/);
    expect(GP.rowProblem({ cmd: 'x', paths: [' '] })).toMatch(/only non-empty strings/);
    expect(GP.rowProblem({ paths: ['a/'] })).toMatch(/needs "cmd"/);
    expect(GP.rowProblem(42)).toMatch(/command string or/);
    expect(GP.rowProblem('npm test')).toBeNull();
    const r = GP.rowsOf(['npm test', { cmd: 'x', paths: [] }], 'gates.quick');
    expect(r.rows).toEqual([{ cmd: 'npm test', paths: null }]);
    expect(r.errors).toEqual(['gates.quick: "paths" of the gate row "x" must be a non-empty list of strings']);
  });
});

describe('planRows on --quick', () => {
  it('runs a paths row only when a changed file matches, and skips the other with one line', () => {
    const p = GP.planRows(rows(), { mode: 'quick', files: ['apps/web/src/App.tsx', 'README.md'] });
    expect(p.run).toEqual(['npm run lint', 'npm --prefix apps/web test', 'npm run typecheck']);
    expect(p.skipped).toEqual([{ cmd: 'npm --prefix apps/api test', paths: ['apps/api/'] }]);
    expect(p.lines).toEqual(['GATE SKIPPED npm --prefix apps/api test: skipped: no change under apps/api/']);
  });

  it('matches a folder entry, a ** glob and a deleted file the same way', () => {
    expect(GP.planRows(rows(), { mode: 'quick', files: ['packages/ui/button.tsx'] }).run).toContain('npm --prefix apps/web test');
    expect(GP.planRows(rows(), { mode: 'quick', files: ['apps/api/old.js'] }).run).toContain('npm --prefix apps/api test');
    expect(GP.fileMatches(['apps/web/**'], 'apps\\web\\deep\\x.ts')).toBe(true);
    expect(GP.fileMatches(['apps/web/**'], 'apps/webby/x.ts')).toBe(false);
    expect(GP.fileMatches(['*.sql'], 'db/migrations/001.sql')).toBe(true);
    expect(GP.fileMatches(['apps/web/'], 'apps/web/node_modules/x/index.js')).toBe(true);
  });

  it('an entry without a slash at the end or a glob covers its folder too (review M2)', () => {
    expect(GP.fileMatches(['apps/web'], 'apps/web/src/App.tsx')).toBe(true);
    expect(GP.fileMatches(['apps/web'], 'apps/web')).toBe(true);
    expect(GP.fileMatches(['apps'], 'apps/web/x.ts')).toBe(true);
    expect(GP.fileMatches(['apps/web'], 'apps/webby/x.ts')).toBe(false);
    const p = GP.planRows(GP.rowsOf([{ cmd: 'web', paths: ['apps/web'] }]).rows, { mode: 'quick', files: ['apps/web/a.ts'] });
    expect(p.run).toEqual(['web']);
  });

  it('a moved file counts at its old place: the row of the folder it left runs (review M1)', () => {
    // gates.mjs reads the list with --no-renames, so a move apps/api/x.ts -> lib/x.ts gives both paths.
    const p = GP.planRows(rows(), { mode: 'quick', files: ['apps/api/x.ts', 'lib/x.ts'] });
    expect(p.run).toContain('npm --prefix apps/api test');
  });

  it('sameRoot: only the same place in both checkouts; unknown is a doubt (review M1)', () => {
    expect(GP.sameRoot('', '')).toBe(true);
    expect(GP.sameRoot('sub/', 'sub/')).toBe(true);
    expect(GP.sameRoot('', 'apps/web/')).toBe(false);
    expect(GP.sameRoot(null, '')).toBe(false);
    expect(GP.sameRoot('', null)).toBe(false);
  });

  it('skips every paths row when the change touches none, with the paths named', () => {
    const p = GP.planRows(rows(), { mode: 'quick', files: ['docs/a.md'] });
    expect(p.run).toEqual(['npm run lint', 'npm run typecheck']);
    expect(p.lines).toEqual([
      'GATE SKIPPED npm --prefix apps/web test: skipped: no change under apps/web/**, packages/ui/',
      'GATE SKIPPED npm --prefix apps/api test: skipped: no change under apps/api/',
    ]);
  });

  it('runs every row when the changed files are unknown (fail closed), and says why', () => {
    const p = GP.planRows(rows(), { mode: 'quick', files: null, unknownReason: 'no change against the base branch to compare' });
    expect(p.run).toHaveLength(4);
    expect(p.skipped).toEqual([]);
    expect(p.lines).toEqual(['GATE PATHS not applied (no change against the base branch to compare): every gate row runs.']);
  });

  it('a list without paths rows plans as today, with no line', () => {
    const p = GP.planRows(GP.rowsOf(['a', 'b']).rows, { mode: 'quick', files: [] });
    expect(p).toEqual({ run: ['a', 'b'], skipped: [], lines: [] });
  });
});

describe('the full gate and the pre-push proof', () => {
  it.each(['full', 'delta', 'ci'])('%s runs every row, paths or not, whatever changed', (mode) => {
    const p = GP.planRows(rows(), { mode, files: ['docs/a.md'] });
    expect(p.run).toEqual(['npm run lint', 'npm --prefix apps/web test', 'npm --prefix apps/api test', 'npm run typecheck']);
    expect(p.skipped).toEqual([]);
    expect(p.lines).toEqual([]);
  });
});

describe('KS-S46 review: entries in a non-standard form, hasPaths and skipLine', () => {
  it.each(['apps//web', 'apps/./web', 'apps/web/.', './apps/web/', 'apps\\web', '/apps/web', 'apps/./web/**', 'apps//web/*.ts'])(
    'the entry %s matches a file under apps/web, so its row runs',
    (entry) => {
      expect(GP.fileMatches([entry], 'apps/web/a.ts')).toBe(true);
      const p = GP.planRows(GP.rowsOf([{ cmd: 'web', paths: [entry] }]).rows, { mode: 'quick', files: ['apps/web/a.ts'] });
      expect(p.run).toEqual(['web']);
    },
  );

  it('the normal form still tells folders apart, and ".." is not folded away', () => {
    expect(GP.fileMatches(['apps//web'], 'apps/webby/a.ts')).toBe(false);
    expect(GP.fileMatches(['apps/./web'], 'apps/api/a.ts')).toBe(false);
    expect(GP.fileMatches(['apps/../web'], 'web/a.ts')).toBe(false);
  });

  it('a changed file in a non-standard form matches too', () => {
    expect(GP.fileMatches(['apps/web/'], './apps//web/./a.ts')).toBe(true);
  });

  it('hasPaths: true only when some row carries a paths list', () => {
    expect(GP.hasPaths([{ cmd: 'a', paths: null }, { cmd: 'b', paths: ['x/'] }])).toBe(true);
    expect(GP.hasPaths([{ cmd: 'a', paths: null }])).toBe(false);
    expect(GP.hasPaths([])).toBe(false);
    expect(GP.hasPaths(undefined)).toBe(false);
  });

  it('skipLine names the command and its paths', () => {
    expect(GP.skipLine({ cmd: 'npm --prefix apps/web test', paths: ['apps/web/', 'packages/ui/'] })).toBe(
      'GATE SKIPPED npm --prefix apps/web test: skipped: no change under apps/web/, packages/ui/',
    );
  });
});
