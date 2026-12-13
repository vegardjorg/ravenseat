// =============================================================
// testChangedReaders.test.mjs: the --gate pick's red-team rule and the folder reader rule of scripts/test-changed.mjs
// (H10, owner 13.12: slower tests are hotfixes) on a small fake repo (no git, no disk, no process).
//
// Why: the EX-S7 quick gate picked 151 of 625 files for 5 changed files and ran 262 s. A change to the red-team helper
// (redteam/project.ts) pulled about 40 red-team files into the quick gate, and every test that lists any repo folder was
// picked for every change (85 "read folders"). Locks:
//   - under --gate the red-team files leave the pick (withoutRedteam); a changed red-team test and the consistency
//     tests stay; the full gate (test-phases, npm run redteam) and CI run the rest;
//   - a folder reader is picked only when a changed file lies in a folder it lists (or reads below a listed folder);
//   - a reader whose folder cannot be told is still picked, and counted (unknownReaders).
// =============================================================
// The repo file names below are keys and texts of the fake repo: nothing loads or runs them (TSTL-2).
// test-pick: stop at project.ts, util.js, a.json, index.js, vitest.config.mjs (fake repo names)
import { describe, expect, it } from 'vitest';
import { CONSISTENCY_TESTS, selectTests, withConsistency, withoutRedteam } from '../test-changed.mjs';

const O = 'plugin/scripts/orchestrator';
const RT = 'tests/orchestrator/__tests__/redteam';
const LIBT = 'tests/orchestrator/lib/__tests__';
const HERMETIC = `${RT}/hermeticEnv.test.ts`;

function repo(extra = {}) {
  return new Map(
    Object.entries({
      'vitest.config.mjs': "export default defineConfig({ test: {\n  include: ['tests/orchestrator/**/__tests__/**/*.test.{ts,mjs}'],\n} });",
      [`${O}/lib/util.js`]: "'use strict';\nmodule.exports = {};",
      'plugin/agents/a.json': '{}',
      [`${RT}/project.ts`]: 'export function project() { return 1; }',
      [`${RT}/rt01.test.ts`]: "import { project } from './project';\nit('x', () => project());",
      [`${RT}/rt02.test.ts`]: "import { project } from './project';\nit('y', () => project());",
      [HERMETIC]: "import { project } from './project';\nit('z', () => project());",
      // a test outside redteam/ that uses the helper: it stays in the pick
      'tests/orchestrator/__tests__/flow.test.ts': "import { project } from './redteam/project';\nit('f', () => project());",
      ...extra,
    }),
  );
}
const pick = (paths, files) =>
  selectTests({ changed: paths.map((p) => (typeof p === 'string' ? { path: p, status: 'M' } : p)), files, maxShare: 1 });
const names = (r) => r.tests.map((t) => t.slice(t.lastIndexOf('/') + 1));

describe('--gate: the red-team files leave the quick gate (owner: the red team runs only as its own step)', () => {
  it('a red-team helper change picks no red-team file but the consistency ones', () => {
    const files = repo();
    const graph = pick([`${RT}/project.ts`], files);
    // the graph still reaches them (a dev run without --gate keeps them)
    expect(names(graph)).toEqual(expect.arrayContaining(['rt01.test.ts', 'rt02.test.ts', 'flow.test.ts']));
    const r = withoutRedteam(graph);
    expect(r.left).toEqual([HERMETIC, `${RT}/rt01.test.ts`, `${RT}/rt02.test.ts`]);
    const gate = withConsistency(r.pick, files);
    const red = gate.tests.filter((t) => t.startsWith(`${RT}/`));
    expect(red.every((t) => t in CONSISTENCY_TESTS)).toBe(true);
    expect(gate.tests).toContain('tests/orchestrator/__tests__/flow.test.ts');
  });

  it('a red-team test the change itself touched stays; a FULL pick is returned as it is', () => {
    const r = withoutRedteam(pick([`${RT}/project.ts`, `${RT}/rt01.test.ts`], repo()));
    expect(r.pick.tests).toContain(`${RT}/rt01.test.ts`);
    expect(r.left).not.toContain(`${RT}/rt01.test.ts`);
    const full = { mode: 'full', reason: 'x', tests: [`${RT}/rt01.test.ts`], total: 1, why: new Map() };
    expect(withoutRedteam(full)).toEqual({ pick: full, left: [] });
  });
});

describe('folder readers: picked only for a change in a folder they read (H10)', () => {
  const ROOT = "const ROOT = path.join(__dirname, '..', '..', '..', '..');\n";
  const readers = () =>
    repo({
      // lists plugin/agents only (flat)
      [`${LIBT}/agentsReader.test.ts`]: `${ROOT}for (const f of fs.readdirSync(path.join(ROOT, 'plugin', 'agents'))) check(f);`,
      // walks the orchestrator folder down into subfolders
      [`${LIBT}/orchWalker.test.ts`]: `${ROOT}function walk(d) { for (const e of fs.readdirSync(d)) walk(path.join(d, e)); }\nwalk(path.join(ROOT, 'plugin', 'scripts', 'orchestrator'));`,
      // lists the orchestrator folder flat, then reads a file below each entry
      [`${LIBT}/listThenRead.test.ts`]: `${ROOT}const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');\nfor (const d of fs.readdirSync(ORCH)) read(path.join(ORCH, d, 'index.js'));`,
      // a folder it cannot tell: kept (safety first) and counted
      [`${LIBT}/unknownReader.test.ts`]: 'const HERE = __dirname;\nfunction walk(d) { return fs.readdirSync(d); }\nwalk(somewhere());',
    });

  it('a change in a narrow folder does not pick a reader of an unrelated folder', () => {
    const r = pick([`${O}/lib/util.js`], readers());
    expect(names(r)).not.toContain('agentsReader.test.ts');
    expect(names(r)).toEqual(expect.arrayContaining(['orchWalker.test.ts', 'listThenRead.test.ts']));
  });

  it('a change in the folder a reader lists picks it', () => {
    expect(names(pick(['plugin/agents/a.json'], readers()))).toContain('agentsReader.test.ts');
    // added under a flat-listed folder's subfolder: still only the folder's own listing and walkers see it
    expect(names(pick([{ path: 'plugin/agents/b.json', status: 'A' }], readers()))).toContain('agentsReader.test.ts');
  });

  it('a reader whose folder cannot be told is still picked, and counted', () => {
    const r = pick([`${O}/lib/util.js`], readers());
    expect(names(r)).toContain('unknownReader.test.ts');
    expect(r.unknownReaders).toEqual([`${LIBT}/unknownReader.test.ts`]);
    expect(r.why.get(`${LIBT}/unknownReader.test.ts`)).toMatch(/cannot be told/);
  });

  it("a `let root = ''` placeholder a beforeAll fills with a temp folder is not a repo listing", () => {
    const files = readers();
    files.set(
      `${LIBT}/placeholder.test.ts`,
      "const HERE = __dirname;\nlet root = '';\nbeforeAll(() => {\n  root = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));\n});\nit('t', () => expect(fs.readdirSync(root)).toEqual([]));",
    );
    expect(names(pick([`${O}/lib/util.js`], files))).not.toContain('placeholder.test.ts');
  });

  it('git ls-files reads the whole repo: picked for any change', () => {
    const files = readers();
    files.set(`${LIBT}/lsFiles.test.ts`, "const HERE = __dirname;\nconst out = git(['ls-files']);");
    expect(names(pick([`${O}/lib/util.js`], files))).toContain('lsFiles.test.ts');
  });
});
