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
//   - a computed load in a source file whose files can be told is a load of those files (TEST-PICK-2612). The four real
//     sources that gave false FULL picks are read from disk; one whose files cannot be told stays FULL.
// =============================================================
// The repo file names below are keys and texts of the fake repo: nothing loads or runs them (TSTL-2).
// test-pick: stop at project.ts, util.js, a.json, index.js, vitest.config.mjs, worktreeSetup.js, queueLogic.js, index.mjs, tabs.mjs, task.mjs (fake repo names)
import fs from 'node:fs';
import path from 'node:path';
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

describe('TEST-PICK-2612: a computed load in a source file is followed when its files can be told', () => {
  const REPO = path.resolve(import.meta.dirname, '..', '..');
  const QA = 'tools/board-qa';
  const HOOK = 'plugin/docs/queue/hooks-examples/slack/index.mjs';
  /** The fake repo with these sources, a test that loads `source`, and one that loads nothing of it. */
  const withSource = (source, extra) =>
    repo({
      ...extra,
      [`${LIBT}/loads.test.ts`]: `import * as S from '../../../../${source}';\nit('s', () => S);`,
      [`${LIBT}/apart.test.ts`]: "it('a', () => 1);",
    });
  const real = (p) => ({ [p]: fs.readFileSync(path.join(REPO, p), 'utf8') });
  const followed = (changed, files, label) => {
    const r = pick([changed], files);
    expect(r.mode, `${label ?? changed}: ${r.reason}`).toBe('some');
    expect(names(r), label).toContain('loads.test.ts');
    expect(names(r), label).not.toContain('apart.test.ts');
  };

  it('configSchema.js: a change of worktreeSetup.js picks its tests', () => {
    const src = `${O}/lib/configSchema.js`;
    followed(`${O}/lib/worktreeSetup.js`, withSource(src, { ...real(src), [`${O}/lib/worktreeSetup.js`]: '' }));
  });

  it('precheck-guards.mjs: the packages of the installed vitest are outside the repo', () => {
    const src = 'scripts/precheck-guards.mjs';
    followed(src, withSource(src, real(src)));
  });

  it('seed-demo.mjs: a change of queueLogic.js picks its tests', () => {
    const src = `${QA}/seed-demo.mjs`;
    followed(`${O}/lib/queueLogic.js`, withSource(src, { ...real(src), [`${O}/lib/queueLogic.js`]: '' }));
  });

  it('qa.mjs: playwright is outside the repo, and a flow file (also a removed one) is a file it loads', () => {
    const src = `${QA}/qa.mjs`;
    const files = withSource(src, { ...real(src), [HOOK]: '', [`${QA}/flows/tabs.mjs`]: '', [`${QA}/flows/task.mjs`]: '' });
    followed(src, files);
    followed(`${QA}/flows/tabs.mjs`, files);
    files.delete(`${QA}/flows/tabs.mjs`);
    expect(names(pick([{ path: `${QA}/flows/tabs.mjs`, status: 'D' }], files))).toContain('loads.test.ts');
  });

  // Each text is a source that also loads util.js, the changed file.
  const src = `${O}/lib/loader.mjs`;
  const loader = (text) => withSource(src, { [src]: `import './util.js';\n${text}`, [`${O}/lib/flows/task.mjs`]: '' });
  const HERE = 'const HERE = path.dirname(fileURLToPath(import.meta.url));\n';
  const REQ = 'const req = createRequire(import.meta.url);\n';
  const loop = ({ dir = "path.join(HERE, 'flows')", list = 'fs.readdirSync(dir)', body = '', arg = 'path.join(dir, f)' } = {}) =>
    `${HERE}async function go() {\n  const dir = ${dir};\n  for (const f of ${list}) {\n    ${body}await import(pathToFileURL(${arg}).href);\n  }\n}`;

  it('the small forms: a template end, a resolved package, one side of a ternary, a loop over a folder', () => {
    const texts = [
      'const U = await import(`${LIB}/lib/util.js`);',
      `${REQ}const C = await import(pathToFileURL(req.resolve('@scope/pkg')).href);`,
      `${REQ}const C = req(1), D = require(require.resolve('chai/package.json'));`,
      "const C = await import(a?.b ? path.join(LIB, 'lib', 'util.js') : 'chai');",
      loop(),
      loop({ list: "fs.readdirSync(dir).filter((x) => x.endsWith('.mjs')).sort()" }),
    ];
    for (const text of texts) followed(`${O}/lib/util.js`, loader(text), text);
  });

  it('a load that is really computed, or whose written-out end no file has, still gives the full pick', () => {
    const known = "const K = await import(path.join(LIB, 'lib', 'util.js'));\n";
    const texts = {
      name: 'await import(file);',
      'name beside a known load': `${known}await import(file);`,
      'name at the end': "await import(path.join(LIB, 'lib', file));",
      'part of a name': 'await import(`${LIB}/lib/${n}util.js`);',
      'no such file': "await import(path.join(LIB, 'lib', 'not-here.js'));",
      'no such file beside a known load': `${known}await import(path.join(LIB, 'lib', 'not-here.js'));`,
      'one side of a ternary': "await import(a ? file : 'chai');",
      'a nullish default': "await import(file ?? 'chai');",
      'a repo path, not a package': "await import(pathToFileURL(path.resolve('chai')).href);",
      'a computed package': `${REQ}await import(req.resolve(name));`,
      'a relative path': `${REQ}await import(req.resolve('./' + name));`,
      'a written-out relative path': `${REQ}await import(req.resolve('./gone.js'));`,
      'a resolver from elsewhere': "export const f = (req) => import(req.resolve('chai'));",
      'a resolver set twice': `let req = createRequire(import.meta.url);\nreq = other;\nawait import(req.resolve('chai'));`,
      'a value taken from the resolver': "const req = createRequire(import.meta.url).other;\nawait import(req.resolve('chai'));",
      'a changed name in the loop': loop({ list: "fs.readdirSync(dir).map((x) => '../' + x)" }),
      'a list from elsewhere': loop({ list: 'names' }),
      'another folder than the listed one': loop({ list: 'fs.readdirSync(other)' }),
      'a listing below the folder': loop({ list: 'fs.readdirSync(dir, { recursive: true })' }),
      'the name bound again': loop({ body: 'const g = (f) => f; ' }),
      'a folder that cannot be told': loop({ dir: 'process.argv[2]' }),
      'a folder without files': loop({ dir: "path.join(HERE, 'none')" }),
      'a load after the loop': `${loop({ body: 'if (x) ' })}\nconst dir = HERE;\nawait import(path.join(dir, f));`,
    };
    for (const [label, text] of Object.entries(texts)) {
      const r = pick([`${O}/lib/util.js`], loader(text));
      expect(r.mode, label).toBe('full');
      expect(r.reason, label).toMatch(/loader\.mjs has a import\(\) with a computed argument/);
    }
  });
});
