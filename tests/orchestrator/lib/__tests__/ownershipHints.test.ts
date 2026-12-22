// =============================================================
// ownershipHints.test.ts: better ownership from the start (lib/ownershipHints.js). A merged task keeps the files it
// actually changed (changed_files, set by `merge`); `add` compares a new task's owned_files with that history and names
// the files earlier tasks changed together with them, so the owner can add them before the track starts instead of
// meeting them as an ownership stop at merge.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const OH = require('../../../../plugin/scripts/orchestrator/lib/ownershipHints.js') as {
  MAX_CHANGED: number;
  changedFilesOf: (names: string[]) => string[];
  coChangeHints: (
    o: Record<string, unknown>,
    tasks: Record<string, unknown>[],
  ) => { file: string; seen: number; of: number }[];
  hintLines: (o: Record<string, unknown>, tasks: Record<string, unknown>[]) => string[];
  mechanicalAdd: (o: Record<string, unknown>) => boolean;
  MIRROR_PAIRS: { a: string[]; b: string[]; why: string }[];
  mirrorHints: (
    o: Record<string, unknown>,
    opts?: { isPluginSource?: boolean; mirrorPairs?: { a: string[]; b: string[]; why: string }[] | null },
  ) => { owned: string[]; missing: string[]; why: string }[];
  mirrorHintLine: (
    o: Record<string, unknown>,
    opts?: { ravenseat?: string; isPluginSource?: boolean; mirrorPairs?: { a: string[]; b: string[]; why: string }[] | null },
  ) => string | null;
  importsFile: (testPath: string, text: string, source: string) => boolean;
  testImporterLine: (
    o: Record<string, unknown>,
    r: { readText?: (p: string) => string | null; filesWith?: (w: string) => string[]; ravenseat?: string },
  ) => string | null;
  testImporterNote: (o: Record<string, unknown>, r: { readText: (p: string) => string | null; filesWith: (w: string) => string[] }) => string | null;
};

const done = (id: string, changed: string[]) => ({ id, status: 'done', changed_files: changed });

describe('changedFilesOf: what merge stores', () => {
  it('normalizes, removes duplicates and caps the list', () => {
    expect(OH.changedFilesOf(['a\\b.ts', './c.ts', 'a/b.ts', ''])).toEqual(['a/b.ts', 'c.ts']);
    const many = Array.from({ length: OH.MAX_CHANGED + 50 }, (_, i) => `f${i}.ts`);
    expect(OH.changedFilesOf(many)).toHaveLength(OH.MAX_CHANGED);
  });
});

describe('coChangeHints: files earlier tasks changed together with this task\'s files', () => {
  const history = [
    done('H1', ['src/route.ts', 'src/route.test.ts', 'docs/routes.md']),
    done('H2', ['src/route.ts', 'src/route.test.ts']),
    done('H3', ['src/route.ts', 'src/route.test.ts', 'other.ts']),
    done('H4', ['unrelated.ts', 'src/route.test.ts']),
    { id: 'H5', status: 'cancelled', changed_files: ['src/route.ts', 'never.ts'] },
    { id: 'H6', status: 'done' },
  ];

  it('names a file changed in at least two of the matching tasks and at least half of them', () => {
    const o = { id: 'NEW', owned_files: ['src/route.ts'] };
    expect(OH.coChangeHints(o, history)).toEqual([{ file: 'src/route.test.ts', seen: 3, of: 3 }]);
  });

  it('leaves out files the task owns already, also through a folder', () => {
    expect(OH.coChangeHints({ id: 'NEW', owned_files: ['src/'] }, history)).toEqual([]);
    expect(OH.coChangeHints({ id: 'NEW', owned_files: ['src/route.ts', 'src/route.test.ts'] }, history)).toEqual([]);
  });

  it('needs two matching tasks, and says nothing without owned_files or history', () => {
    expect(OH.coChangeHints({ id: 'NEW', owned_files: ['unrelated.ts'] }, history)).toEqual([]);
    expect(OH.coChangeHints({ id: 'NEW', owned_files: [] }, history)).toEqual([]);
    expect(OH.coChangeHints({ id: 'NEW', owned_files: ['src/route.ts'] }, [])).toEqual([]);
  });

  it('gives one readable line per task, with at most five files', () => {
    const wide = [1, 2, 3].map((i) => done(`W${i}`, ['core.ts', 'a1.ts', 'a2.ts', 'a3.ts', 'a4.ts', 'a5.ts', 'a6.ts']));
    const lines = OH.hintLines({ id: 'NEW', owned_files: ['core.ts'] }, wide);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^OWNERSHIP HINT NEW: /);
    expect(lines[0]).toContain('a1.ts (3 of 3)');
    expect(lines[0]).toContain('and 1 more');
    expect(lines[0]).toContain('ravenseat edit NEW --files');
    expect(OH.hintLines({ id: 'NEW', owned_files: ['x.ts'] }, wide)).toEqual([]);
  });
});

describe('TASKQ-HINTS-1: the mirror-file hint', () => {
  const O = 'plugin/scripts/orchestrator/';
  it('has at most 10 pairs, each with a reason', () => {
    expect(OH.MIRROR_PAIRS.length).toBeGreaterThan(0);
    expect(OH.MIRROR_PAIRS.length).toBeLessThanOrEqual(10);
    for (const p of OH.MIRROR_PAIRS) expect(p.why.length).toBeGreaterThan(10);
  });
  it('prints one line with a ready --files fix when the task owns one side and not the other', () => {
    const o = { id: 'M1', owned_files: [`${O}cli/tasks.mjs`, `${O}lib/mergeGuard.js`] };
    const line = OH.mirrorHintLine(o, { ravenseat: 'rs' });
    expect(line).toBe(
      `MIRROR HINT M1: ${O}lib/mergeGuard.js without ${O}lib/controlFiles.js (both keep a list of guarded paths (the merge ` +
        `guard and the control-file write guard)); ${O}cli/tasks.mjs without ${O}cli/taskEdit.mjs (the add and the edit path run ` +
        `the same task checks). If the change reaches them, own them now: rs edit M1 --files ${O}cli/tasks.mjs,${O}lib/mergeGuard.js,` +
        `${O}lib/controlFiles.js,${O}cli/taskEdit.mjs`,
    );
    // Either side of a pair counts: the batch side names the solo side's files.
    expect(OH.mirrorHints({ id: 'M2', owned_files: [`${O}lib/batchMerge.js`] })).toEqual([
      { owned: [`${O}lib/batchMerge.js`], missing: [`${O}merge-track.mjs`, `${O}cli/merge/mergeSteps.mjs`], why: expect.any(String) },
    ]);
  });
  it('autonomi-RV14: hooks.json names the queue settings and setupSources.js, and setupSources.js names hooks.json', () => {
    expect(OH.mirrorHints({ id: 'M6', owned_files: ['plugin/hooks/hooks.json'] })[0].missing).toEqual([
      'plugin/settings.queue.json',
      `${O}lib/setupSources.js`,
    ]);
    expect(OH.mirrorHints({ id: 'M6', owned_files: [`${O}lib/setupSources.js`] })[0].missing).toEqual(['plugin/hooks/hooks.json']);
  });
  it('failure path: no hint when the other side is owned, read, shared or inside an owned folder', () => {
    const own = [`${O}cli/tasks.mjs`];
    expect(OH.mirrorHintLine({ id: 'M3', owned_files: [...own, `${O}cli/taskEdit.mjs`] })).toBeNull();
    expect(OH.mirrorHintLine({ id: 'M3', owned_files: own, reads: [`${O}cli/taskEdit.mjs`] })).toBeNull();
    expect(OH.mirrorHintLine({ id: 'M3', owned_files: own, shared_patch: [`${O}cli/`] })).toBeNull();
    expect(OH.mirrorHintLine({ id: 'M3', owned_files: [O, 'plugin/hooks/'] })).toBeNull();
    expect(OH.mirrorHintLine({ id: 'M3', owned_files: ['src/other.ts'] })).toBeNull();
  });
  it('names vitest.config.mjs for a new RAVENSEAT_/QUEUE_/CLAUDE_ variable, not for one only mentioned', () => {
    const o = { id: 'M4', owned_files: ['lib/x.js'], mission: 'Read a new env variable RAVENSEAT_SLOW_MS in lib/x.js.' };
    expect(OH.mirrorHints(o)[0]).toMatchObject({ owned: ['RAVENSEAT_SLOW_MS'], missing: ['vitest.config.mjs'] });
    expect(OH.mirrorHints({ ...o, mission: 'QUEUE_FOLDER points at the queue.' })).toEqual([]);
    expect(OH.mirrorHints({ ...o, reads: ['vitest.config.mjs'] })).toEqual([]);
  });
  it('failure path: a mechanical add gets no mirror line', () => {
    for (const by of ['base gate', 'ci watch', 'ravenseat review-item']) {
      expect(OH.mechanicalAdd({ added_by: by })).toBe(true);
      expect(OH.mirrorHintLine({ id: 'M5', added_by: by, owned_files: [`${O}cli/tasks.mjs`] })).toBeNull();
    }
    expect(OH.mechanicalAdd({ added_by: 'orchestrator-1512' })).toBe(false);
  });
});

describe('TASKQ-HINTS-1: the direct test importers', () => {
  const tree: Record<string, string> = {
    'lib/plan.js': 'module.exports = {};\n',
    'lib/__tests__/plan.test.ts': "const P = require('../plan.js');\n",
    'lib/__tests__/flow.test.ts': "import { x } from '../plan';\n",
    'tests/b.test.ts': "const P = require('../lib/plan.js');\n",
    'tests/a.test.ts': "const P = require('../lib/plan.js');\n",
    'tests/other.test.ts': "const P = require('../lib/planner.js'); // plan\n",
    'tests/owned.test.ts': "const P = require('../lib/plan.js');\n",
    'cli/run.mjs': "import P from '../lib/plan.js';\n",
  };
  const readText = (p: string) => tree[p] ?? null;
  const filesWith = (w: string) => Object.keys(tree).filter((p) => tree[p].includes(w));
  const o = { id: 'I1', owned_files: ['lib/plan.js', 'tests/owned.test.ts'] };

  it('names the test files that import an owned source directly, by name, without the owned or the <stem>.test one', () => {
    expect(OH.testImporterLine(o, { readText, filesWith, ravenseat: 'rs' })).toBe(
      'NOTE: I1: test files that import its owned source files directly and the task does not own: lib/__tests__/flow.test.ts, ' +
        'tests/a.test.ts, tests/b.test.ts. If the change breaks what they test: rs edit I1 --add-files ' +
        'lib/__tests__/flow.test.ts,tests/a.test.ts,tests/b.test.ts',
    );
  });
  it('shows at most six, with "and N more"', () => {
    const many: Record<string, string> = { 'lib/plan.js': '' };
    for (let i = 1; i <= 8; i++) many[`tests/t${i}.test.ts`] = "require('../lib/plan.js')";
    const line = OH.testImporterLine(
      { id: 'I2', owned_files: ['lib/plan.js'] },
      { readText: (p) => many[p] ?? null, filesWith: () => Object.keys(many) },
    );
    expect(line).toContain('tests/t6.test.ts and 2 more.');
    expect(line).not.toContain('tests/t7.test.ts,');
  });
  it('resolves the specifier, so a similar name is no importer; quiet without readers or for a mechanical add', () => {
    expect(OH.importsFile('tests/other.test.ts', tree['tests/other.test.ts'], 'lib/plan.js')).toBe(false);
    expect(OH.importsFile('lib/__tests__/flow.test.ts', tree['lib/__tests__/flow.test.ts'], 'lib/plan.js')).toBe(true);
    // autonomi-RV14: a mock call and require.resolve name the module too.
    for (const text of [
      "vi.mock('../lib/plan.js', () => ({}))",
      "vi.doMock('../lib/plan')",
      "await vi.importActual<typeof P>('../lib/plan.js')",
      "jest.mock('../lib/plan.js')",
      "require.resolve('../lib/plan.js')",
    ])
      expect(OH.importsFile('tests/m.test.ts', text, 'lib/plan.js'), text).toBe(true);
    expect(OH.importsFile('tests/m.test.ts', "note.mock('../lib/plan.js')", 'lib/plan.js')).toBe(false);
    expect(OH.testImporterLine(o, {})).toBeNull();
    expect(OH.testImporterLine({ ...o, added_by: 'ci watch' }, { readText, filesWith })).toBeNull();
    expect(OH.testImporterLine({ ...o, reads: ['tests/', 'lib/__tests__/'] }, { readText, filesWith })).toBeNull();
  });
  it('failure path: a test file the caller NOTE already names is not named again (one line per file)', () => {
    const t2: Record<string, string> = {
      'lib/plan.js': 'function buildPlan() {}\nmodule.exports = { buildPlan };\n',
      'tests/calls.test.ts': "const { buildPlan } = require('../lib/plan.js');\nbuildPlan();\n",
      'tests/quiet.test.ts': "const P = require('../lib/plan.js');\n",
    };
    const r = { readText: (p: string) => t2[p] ?? null, filesWith: (w: string) => Object.keys(t2).filter((p) => t2[p].includes(w)) };
    const task = { id: 'I3', owned_files: ['lib/plan.js'], mission: 'Make buildPlan skip parked tasks.' };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks.js');
    expect(SC.callerHintLine(task, r)).toContain('tests/calls.test.ts');
    const note = OH.testImporterNote(task, r);
    expect(note).toContain('tests/quiet.test.ts');
    expect(note).not.toContain('tests/calls.test.ts');
    // Without the caller NOTE (the mission names no export) the importer line names both.
    const plain = OH.testImporterNote({ ...task, mission: 'x' }, r);
    expect(plain).toContain('tests/calls.test.ts');
  });

  it('CONTEXTPACK-CALLERS-1: BYO repos (isPluginSource: false) skip built-in Ravenseat MIRROR_PAIRS and vitest.config.mjs, and honor custom mirrorPairs', () => {
    const o = { id: 'B1', owned_files: ['plugin/scripts/orchestrator/cli/tasks.mjs'], mission: 'Add new RAVENSEAT_X env var.' };
    expect(OH.mirrorHints(o, { isPluginSource: false })).toEqual([]);
    const custom = [{ a: ['src/schema.ts'], b: ['src/validators.ts'], why: 'schema and validators change together' }];
    const hit = OH.mirrorHints({ id: 'B2', owned_files: ['src/schema.ts'] }, { isPluginSource: false, mirrorPairs: custom });
    expect(hit).toEqual([{ owned: ['src/schema.ts'], missing: ['src/validators.ts'], why: 'schema and validators change together' }]);
  });
});
