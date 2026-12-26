// =============================================================
// testChanged.test.mjs: the pick of scripts/test-changed.mjs on a small fake repo (no git, no disk).
//
// Why: the pick decides which tests run after a change, so a hole in it lets a broken change through quietly. These
// tests pin each way a test can depend on a file (import, process by script name, command word through queue.mjs,
// helper, text read, data file, folder reader) and each rule that falls back to the whole suite.
// =============================================================
// The repo file names below are keys and texts of the fake repo: nothing loads or runs them (TSTL-2). The real files
// this test uses are test-changed.mjs (imported and started) and queue.mjs (read through a relative URL, still followed).
// test-pick: stop at queue.mjs, context.mjs, merge.mjs, view.mjs, wiring.mjs, tracks.mjs, gates.mjs (fake repo names)
// test-pick: stop at base.js, projectRoot.js, queueLogic.js, settings.js, turnTools.js, setup.mjs, test-env.mjs (fake repo names)
// test-pick: stop at project.ts, projectRoot.test.ts, hooks.json, index.html, package.json, package-lock.json (fake repo names)
// test-pick: stop at vitest.config.mjs, README.md, CHANGELOG.md, guide.md, costs.md (fake repo names)
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  codeOnly,
  listsRepoFolders,
  blobSha,
  CONSISTENCY_TESTS,
  commandMap,
  GRAPH_CACHE_VERSION,
  loadScanCache,
  saveScanCache,
  scanCache,
  filesArg,
  fullLine,
  gateContext,
  globToRegex,
  graphRun,
  heavySplit,
  HUB_SHARE,
  hubLine,
  isDoc,
  lastFullGateSec,
  listsOnlyCode,
  listsOnlyRuntime,
  lex,
  NOT_RUN_EXIT,
  nothingRan,
  parseNameStatus,
  pathValue,
  provenBase,
  pickEstimates,
  raiseAddedLine,
  raiseListOf,
  raiseRedteam,
  readConfig,
  REDTEAM_PICK_MAX,
  unitOnlyPick,
  readSlow,
  runWords,
  scanCode,
  seamLines,
  selectTests,
  skipsFull,
  SLOW_LIST,
  slowSkips,
  stopAt,
  testListings,
  transitiveImporters,
  unreasonedSeam,
  withConsistency,
  withoutHeavy,
  worseExit,
} from '../test-changed.mjs';

const O = 'plugin/scripts/orchestrator';

describe('withoutHeavy: heavy red-team files leave the vitest args without breaking them (TEST-EFF-1 fix round 1)', () => {
  const HEAVY = 'tests/orchestrator/__tests__/redteam/rt15-hanging-gate.test.ts';
  const isHeavy = (f) => f === HEAVY;
  it('a FULL run keeps every --exclude pair whole, so no bare --exclude reaches vitest', () => {
    const args = ['--exclude', 'a.test.ts', '--exclude', HEAVY, '--exclude', 'b.test.ts'];
    const r = withoutHeavy(args, isHeavy);
    expect(r.args).toEqual(args);
    expect(r.heavy).toEqual([]);
    for (let i = 0; i < r.args.length; i += 2) {
      expect(r.args[i]).toBe('--exclude');
      expect(r.args[i + 1]).not.toMatch(/^-/);
    }
  });
  it('a named heavy test file is left out and reported', () => {
    expect(withoutHeavy(['a.test.ts', HEAVY], isHeavy)).toEqual({ args: ['a.test.ts'], heavy: [HEAVY] });
    expect(withoutHeavy([HEAVY], isHeavy)).toEqual({ args: [], heavy: [HEAVY] });
  });
});

describe('heavySplit: a heavy red-team file the change touched runs alone, never vanishes (FIX-RERUN-1)', () => {
  const HEAVY = 'tests/orchestrator/__tests__/redteam/permissionRules.test.ts';
  const GRAPH = 'tests/orchestrator/__tests__/redteam/rt15-hanging-gate.test.ts';
  const isHeavy = (f) => f === HEAVY || f === GRAPH;
  it('a changed heavy file runs in its own run after the main one; a graph-only heavy file stays out', () => {
    expect(heavySplit(['a.test.ts', HEAVY, GRAPH], [HEAVY], isHeavy)).toEqual({ main: ['a.test.ts'], alone: [HEAVY], left: [GRAPH] });
  });
  it('a pick of only a changed heavy file has no main run, and the heavy run alone', () => {
    expect(heavySplit([HEAVY], [HEAVY], isHeavy)).toEqual({ main: null, alone: [HEAVY], left: [] });
  });
  it('a FULL run (only --exclude pairs, or no args) keeps its main run', () => {
    expect(heavySplit([], [], isHeavy)).toEqual({ main: [], alone: [], left: [] });
    expect(heavySplit(['--exclude', HEAVY], [], isHeavy)).toEqual({ main: ['--exclude', HEAVY], alone: [], left: [] });
  });
  it('the exit code of the two runs is the worse one', () => {
    expect(worseExit(0, 0)).toBe(0);
    expect(worseExit(0, 1)).toBe(1);
    expect(worseExit(1, 0)).toBe(1);
    expect(worseExit(2, 1)).toBe(2);
  });
});

describe('nothingRan: an explicit pick that runs no file is refused, never green (FIX-RERUN-1)', () => {
  const GRAPH = 'tests/orchestrator/__tests__/redteam/rt15-hanging-gate.test.ts';
  it('an all-heavy pick reached only through the graph is refused with a non-zero exit and a line', () => {
    const r = nothingRan({ explicit: true, main: null, alone: [], left: [GRAPH] });
    expect(r.exit).not.toBe(0);
    expect(r.line).toMatch(/REFUSED/);
    expect(r.line).toContain(GRAPH);
  });
  it('a run that runs something, or a run that was not an explicit pick, is not refused', () => {
    expect(nothingRan({ explicit: true, main: ['a.test.ts'], alone: [], left: [GRAPH] })).toBe(null);
    expect(nothingRan({ explicit: true, main: null, alone: [GRAPH], left: [] })).toBe(null);
    expect(nothingRan({ explicit: false, main: null, alone: [], left: [GRAPH] })).toBe(null);
  });
});

/** The fake repo: path -> text (null for a file whose text is never read, like an image). */
function repo(extra = {}) {
  const files = {
    'vitest.config.mjs': [
      "export default defineConfig({ test: {",
      "  include: ['plugin/**/__tests__/**/*.test.{ts,mjs}'],",
      "  setupFiles: ['plugin/setup.mjs'],",
      '} });',
    ].join('\n'),
    'package.json': '{}',
    'plugin/setup.mjs': '',
    'README.md': null,
    'plugin/docs/guide.md': null,
    [`${O}/queue.mjs`]: [
      "import { command } from './cli/context.mjs';",
      "if (command === 'merge') {",
      "  await (await import('./cli/merge.mjs')).cmdMerge();",
      "} else if (command === 'show' || command === 'info') {",
      "  (await import('./cli/view.mjs')).cmdShow();",
      '} else {',
      "  console.log('Use: queue <merge|show>');",
      '}',
    ].join('\n'),
    [`${O}/cli/context.mjs`]: "export const command = process.argv[2];",
    // cli modules resolve require('./lib/...') from queue.mjs's folder (createRequire), one folder up
    [`${O}/cli/merge.mjs`]: "const U = require('./lib/util.js');\nexport function cmdMerge() {}",
    [`${O}/cli/view.mjs`]: 'export function cmdShow() {}',
    [`${O}/lib/util.js`]: "'use strict';\nmodule.exports = { x: 1 };",
    [`${O}/lib/other.js`]: "'use strict';\nmodule.exports = {};",
    // a hook script that loads util
    [`${O}/hook-guard.mjs`]: "import { createRequire } from 'node:module';\nconst U = createRequire(import.meta.url)('./lib/util.js');",
    // a library that reads the hook's text (no process): depends on that text only
    [`${O}/lib/hookList.js`]: "const fs = require('fs');\nconst t = fs.readFileSync(path.join(__dirname, '..', 'hook-guard.mjs'), 'utf8');",
    // reads hooks.json as settings, and starts processes (git), so its names are followed as what it runs
    [`${O}/lib/settings.js`]: "const fs = require('fs');\nconst h = JSON.parse(fs.readFileSync('hooks.json', 'utf8'));\nspawnSync('git', ['status']);",
    'plugin/hooks/hooks.json': '{ "hooks": [{ "command": "node \\"${ROOT}/scripts/orchestrator/hook-guard.mjs\\"" }] }',
    // tests
    [`${O}/lib/__tests__/util.test.ts`]: "import U from '../util.js';\nit('x', () => {});",
    [`${O}/lib/__tests__/other.test.ts`]: "import O from '../other.js';",
    [`${O}/lib/__tests__/hookList.test.ts`]: "import H from '../hookList.js';",
    [`${O}/lib/__tests__/settings.test.ts`]: "import S from '../settings.js';",
    [`${O}/__tests__/mergeFlow.test.ts`]: "const Q = path.join(DIR, 'queue.mjs');\nrun(Q, ['merge', '--task', 'A']);",
    [`${O}/__tests__/showFlow.test.ts`]: "const Q = path.join(DIR, 'queue.mjs');\nrun(Q, ['show']);",
    [`${O}/__tests__/hook.test.ts`]: "spawnSync(process.execPath, [path.join(DIR, 'hook-guard.mjs')]);",
    [`${O}/__tests__/helper.ts`]: "export const HOOK = path.join(DIR, 'hook-guard.mjs');",
    [`${O}/__tests__/viaHelper.test.ts`]: "import { HOOK } from './helper';",
    [`${O}/__tests__/hooksJson.test.ts`]: "const h = read(path.join(PLUGIN, 'hooks', 'hooks.json'));",
    [`${O}/__tests__/readme.test.ts`]: "expect(read('README.md')).toContain('x');",
    ...extra,
  };
  return new Map(Object.entries(files));
}

const pick = (paths, files = repo(), opts = {}) =>
  selectTests({ changed: paths.map((p) => (typeof p === 'string' ? { path: p, status: 'M' } : p)), files, ...opts });
const names = (r) => r.tests.map((t) => t.slice(t.lastIndexOf('/') + 1));

describe('the pick: import graph and process graph', () => {
  it('a changed library picks its importers, the tests that start a script loading it, and helpers that name one', () => {
    const r = pick([`${O}/lib/util.js`], repo(), { maxShare: 1 });
    expect(r.mode).toBe('some');
    expect(names(r)).toEqual(
      expect.arrayContaining(['util.test.ts', 'hook.test.ts', 'viaHelper.test.ts', 'mergeFlow.test.ts']),
    );
    // show runs cli/view.mjs, which does not load util; the other library has its own test
    expect(names(r)).not.toContain('showFlow.test.ts');
    expect(names(r)).not.toContain('other.test.ts');
  });

  it('a changed cli module picks only the tests that name queue.mjs together with one of its command words', () => {
    const r = pick([`${O}/cli/view.mjs`]);
    expect(names(r)).toEqual(['showFlow.test.ts']);
    const m = pick([`${O}/cli/merge.mjs`]);
    expect(names(m)).toEqual(['mergeFlow.test.ts']);
  });

  it('a library that reads a script as text depends on that text, not on what the script loads', () => {
    // util changes what hook-guard loads, not hook-guard's text: hookList (reads the text) is not affected
    expect(names(pick([`${O}/lib/util.js`], repo(), { maxShare: 1 }))).not.toContain('hookList.test.ts');
    // hook-guard's own text changed: hookList is
    expect(names(pick([`${O}/hook-guard.mjs`], repo(), { maxShare: 1 }))).toContain('hookList.test.ts');
  });

  it('a data file that names a script is followed for the test that reads it, not for a source reading it as settings', () => {
    const r = pick([`${O}/hook-guard.mjs`], repo(), { maxShare: 1 });
    expect(names(r)).toContain('hooksJson.test.ts');
    expect(names(r)).not.toContain('settings.test.ts');
  });

  it('a script changed only picks the tests that start it (and their helpers)', () => {
    const r = pick([`${O}/hook-guard.mjs`], repo(), { maxShare: 1 });
    expect(names(r)).toEqual(expect.arrayContaining(['hook.test.ts', 'viaHelper.test.ts']));
    expect(names(r)).not.toContain('mergeFlow.test.ts');
  });

  it('a changed test file is picked itself, and only test files changed gives just those', () => {
    const r = pick([`${O}/lib/__tests__/other.test.ts`]);
    expect(r.mode).toBe('some');
    expect(names(r)).toEqual(['other.test.ts']);
  });

  it('a deleted file is still followed by its name', () => {
    const files = repo();
    files.delete(`${O}/hook-guard.mjs`);
    const r = pick([{ path: `${O}/hook-guard.mjs`, status: 'D' }], files, { maxShare: 1 });
    expect(names(r)).toEqual(expect.arrayContaining(['hook.test.ts', 'viaHelper.test.ts']));
  });

  it('a test or helper that lists a folder of the repo is picked for a change in that folder (H10)', () => {
    const files = repo({ [`${O}/__tests__/scan.test.ts`]: "for (const f of fs.readdirSync(path.join(__dirname, '..'))) check(f);" });
    expect(names(pick([`${O}/hook-guard.mjs`], files, { maxShare: 1 }))).toContain('scan.test.ts');
    expect(names(pick([{ path: `${O}/lib/new.js`, status: 'A' }], files, { maxShare: 1 }))).toContain('scan.test.ts');
    // a flat listing of the orchestrator folder shows lib/ by name only: a changed file in it is not seen
    expect(names(pick([`${O}/lib/other.js`], files))).not.toContain('scan.test.ts');
  });
});

describe('the pick: docs', () => {
  it('a docs-only change runs only the tests that read the changed file', () => {
    const r = pick(['README.md']);
    expect(r.reason).toMatch(/docs only/);
    expect(names(r)).toEqual(['readme.test.ts']);
  });

  it('a doc no test reads gives no tests', () => {
    const r = pick(['plugin/docs/guide.md']);
    expect(r.mode).toBe('none');
    expect(r.tests).toEqual([]);
  });

  it('a test that names the folder of a changed doc reads it', () => {
    const files = repo({ [`${O}/__tests__/docsRead.test.ts`]: "const t = read(path.join(PLUGIN, 'docs', name + '.md'));" });
    expect(names(pick(['plugin/docs/guide.md'], files))).toEqual(['docsRead.test.ts']);
  });

  // TC-1: tests write a README.md fixture into a temp repo, and a helper that does so spread the pick to every test using
  // it (196 of 388 files for a docs-only change). Only a path that can land on the repo's own file counts.
  const fixtureWriter = [
    "const ORCH = path.join(__dirname, '..');",
    "const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'q-'));",
    "fs.writeFileSync(path.join(repo, 'README.md'), 'start\\n');",
    "g(['add', '--', 'README.md']);",
    "expect(lockGaps(['README.md'])).toEqual([]);",
    "spawnSync(process.execPath, [path.join(ORCH, 'hook-guard.mjs')]);",
  ].join('\n');

  it('a test that writes the doc base name into a temp repo is not picked for the repo doc', () => {
    const files = repo({ [`${O}/__tests__/fixture.test.ts`]: fixtureWriter });
    expect(names(pick(['README.md'], files))).toEqual(['readme.test.ts']);
  });

  it('a helper that writes the fixture does not spread the doc to the tests using it', () => {
    const files = repo({
      [`${O}/__tests__/project.ts`]: fixtureWriter,
      [`${O}/__tests__/usesProject.test.ts`]: "import { project } from './project';",
    });
    expect(names(pick(['README.md'], files))).toEqual(['readme.test.ts']);
  });

  it('the readers of the repo doc are still picked: a root-like base, a repo-relative path, a relative path', () => {
    const files = repo({
      // ROOT computed from __dirname up to the repo root
      [`${O}/lib/__tests__/rootJoin.test.ts`]: "const ROOT = join(__dirname, '..', '..', '..', '..', '..');\nreadFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');",
      // a docs folder from __dirname and a list of names read through it
      [`${O}/lib/__tests__/docsList.test.ts`]: "const docs = path.resolve(__dirname, '..', '..', '..', '..', 'docs');\nfor (const f of ['guide.md', 'costs.md']) fs.readFileSync(path.join(docs, f), 'utf8');",
      [`${O}/__tests__/repoPath.test.ts`]: "const t = read('plugin/docs/costs.md');",
      [`${O}/__tests__/relative.test.ts`]: "const t = fs.readFileSync(new URL('../../../../README.md', import.meta.url), 'utf8');",
      // a root-like name the file does not define (imported): cannot tell, so it counts
      [`${O}/__tests__/importedRoot.test.ts`]: "import { PLUGIN_ROOT } from './paths';\nread(path.join(PLUGIN_ROOT, 'docs', 'costs.md'));",
      'CHANGELOG.md': null,
      'plugin/docs/costs.md': null,
    });
    expect(names(pick(['CHANGELOG.md'], files))).toEqual(['rootJoin.test.ts']);
    expect(names(pick(['plugin/docs/costs.md'], files))).toEqual(['importedRoot.test.ts', 'repoPath.test.ts', 'docsList.test.ts']);
    expect(names(pick(['README.md'], files))).toEqual(['readme.test.ts', 'relative.test.ts']);
  });

  it('a path from __dirname that lands on another folder (a fixture) does not count', () => {
    const files = repo({
      [`${O}/__tests__/fixtureDir.test.ts`]: "const FIX = path.join(__dirname, 'fixtures');\nconst t = fs.readFileSync(path.join(FIX, 'README.md'), 'utf8');",
    });
    expect(names(pick(['README.md'], files))).toEqual(['readme.test.ts']);
  });

  it('a test that names docs for a fixture folder is not picked for every docs change', () => {
    const files = repo({
      [`${O}/__tests__/fixtureDocs.test.ts`]: "const repo = mk();\nfs.mkdirSync(path.join(repo, 'docs'));\nexpect(types(['docs/a.txt'])).toBe(1);",
      [`${O}/__tests__/docsDir.test.ts`]: "const DOCS = path.join(__dirname, '..', '..', '..', 'docs');\nfor (const f of list) read(path.join(DOCS, f));",
    });
    expect(names(pick(['plugin/docs/guide.md'], files))).toEqual(['docsDir.test.ts']);
  });

  it('a folder reader is picked for a doc only when it can list the doc folder', () => {
    const files = repo({
      [`${O}/__tests__/scanOrch.test.ts`]: "for (const f of fs.readdirSync(path.join(__dirname, '..'))) check(f);",
      [`${O}/__tests__/scanDocs.test.ts`]: "for (const f of fs.readdirSync(path.join(__dirname, '..', '..', '..', 'docs'))) check(f);",
      [`${O}/__tests__/scanAll.test.ts`]: "const out = git(['ls-files']);\nconst HERE = __dirname;",
      // walkers: the folder comes from the calls that hand it over (a recursive call adds nothing)
      [`${O}/__tests__/walkOrch.test.ts`]: "const ORCH = join(__dirname, '..');\nfunction walk(d) { for (const e of readdirSync(d)) walk(join(d, e)); }\nwalk(ORCH);",
      [`${O}/__tests__/walkRoot.test.ts`]: "const ROOT = join(__dirname, '..', '..', '..', '..');\nfunction walk(d) { for (const e of readdirSync(d)) out.push(...walk(join(d, e))); }\nwalk(ROOT);",
    });
    files.set(`${O}/__tests__/flatPlugin.test.ts`, "const pluginRoot = path.join(__dirname, '..', '..', '..');\nconst before = fs.readdirSync(pluginRoot);");
    files.set(`${O}/__tests__/otherFolder.test.ts`, "import { CLIENT } from './paths';\nconst f = fs.readdirSync(path.join(CLIENT, 'board')).filter(Boolean);");
    const r = names(pick(['plugin/docs/guide.md'], files));
    expect(r).toEqual(['scanAll.test.ts', 'scanDocs.test.ts', 'walkRoot.test.ts']);
    // a flat listing of a folder above the doc sees it only when it is added or removed
    expect(names(pick([{ path: 'plugin/docs/new.md', status: 'A' }], files))).toContain('flatPlugin.test.ts');
    // a code change picks the readers of its folder (H10): git ls-files and the walkers above it, not a flat listing
    // of the folder above it nor one of plugin/docs
    const code = names(pick([`${O}/lib/other.js`], files));
    expect(code).toEqual(expect.arrayContaining(['scanAll.test.ts', 'walkOrch.test.ts', 'walkRoot.test.ts']));
    expect(code).not.toContain('scanOrch.test.ts');
    expect(code).not.toContain('scanDocs.test.ts');
  });
});

describe('pathValue: what a path expression points at', () => {
  const at = (src, expr, file = `${O}/lib/__tests__/a.test.ts`) => pathValue(src, expr, file);
  it('follows __dirname, import.meta and consts built from them', () => {
    expect(at("const ROOT = join(__dirname, '..', '..');", 'ROOT')).toEqual({ k: 'path', p: O });
    expect(at('', "path.resolve(__dirname, '..', 'x.md')")).toEqual({ k: 'path', p: `${O}/lib/x.md` });
    expect(at('', "fileURLToPath(new URL('../b.md', import.meta.url))")).toEqual({ k: 'path', p: `${O}/lib/b.md` });
    expect(at('', "path.join(process.cwd(), 'README.md')")).toEqual({ k: 'path', p: 'README.md' });
    expect(at("const D = join(__dirname, '..');", 'join(D, name)')).toEqual({ k: 'tail', p: `${O}/lib` });
  });
  it('a temp folder is not the repo; an unknown upper-case root is "cannot tell"', () => {
    expect(at("const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'x'));", "path.join(repo, 'README.md')")).toBe(null);
    expect(at('', "path.join(p.repo, 'README.md')")).toBe(null);
    expect(at('', "path.join(REPO_ROOT, 'README.md')")).toEqual({ k: 'unknown', lits: ['README.md'] });
  });
});

describe('the pick: FULL', () => {
  for (const f of ['vitest.config.mjs', 'package.json', 'package-lock.json', 'scripts/test-env.mjs', `${O}/queue.mjs`, `${O}/lib/queueLogic.js`, `${O}/cli/context.mjs`, 'plugin/setup.mjs']) {
    it(`${f} changed gives FULL with a reason`, () => {
      const r = pick([f]);
      expect(r.mode).toBe('full');
      expect(r.reason).toMatch(/changed/);
      expect(r.tests.length).toBe(r.total);
    });
  }

  // A file the pick has no rule for (not code, data, a shim or a doc) can change how every test runs: .gitattributes
  // (line endings), .npmrc and .nvmrc (the install and the node version), .gitignore (what git lists). It cannot tell.
  for (const f of ['.gitattributes', '.npmrc', '.nvmrc', '.gitignore', 'LICENSE', 'plugin/tools/settings.toml']) {
    it(`${f} changed (a file type the pick has no rule for) gives FULL with a reason`, () => {
      const r = pick([f, `${O}/lib/other.js`]);
      expect(r.mode).toBe('full');
      expect(r.reason).toContain(f);
      expect(r.tests.length).toBe(r.total);
    });
  }

  it('an unknown file type under a __tests__ or fixtures folder keeps the folder rule (not FULL)', () => {
    const files = repo({ [`${O}/__tests__/data/case.bin`]: null, [`${O}/__tests__/dataRead.test.ts`]: "read(path.join(__dirname, 'data', 'case.bin'));" });
    const r = pick([`${O}/__tests__/data/case.bin`], files);
    expect(r.mode).toBe('some');
    expect(names(r)).toContain('dataRead.test.ts');
  });

  it('a computed import() in an affected source file gives FULL (it cannot be followed)', () => {
    const files = repo({ [`${O}/lib/loader.js`]: "const U = require('./util.js');\nmodule.exports = (n) => import(n);" });
    const r = pick([`${O}/lib/util.js`], files);
    expect(r.mode).toBe('full');
    expect(r.reason).toMatch(/loader\.js.*computed/);
  });

  it('a computed require() in a file the change does not reach does not', () => {
    const files = repo({ [`${O}/lib/loader.js`]: 'module.exports = (n) => require(n);' });
    expect(pick([`${O}/lib/other.js`], files).mode).toBe('some');
  });

  it('PICK-SEAM-1: a computed require() with a reasoned "computed load of" marker is not a computed load', () => {
    const same = "const U = require('./util.js');\nconst TR = require(treeRun); // test-pick: computed load of the tree-run path (the tee's caller passes it on argv)";
    const above = "const U = require('./util.js');\n  // test-pick: computed load of a worker seam (a test hands the table module)\n  const t = d.x ? require(d.x).t : U;";
    for (const text of [same, above]) {
      const r = pick([`${O}/lib/util.js`], repo({ [`${O}/lib/loader.js`]: text }), { maxShare: 1 });
      expect(r.mode).toBe('some');
    }
  });

  it('PICK-SEAM-1: an unreasoned marker, one without a what, or one two lines away still gives FULL', () => {
    const cases = [
      "const U = require('./util.js');\nconst TR = require(x); // test-pick: computed load of the tree-run path",
      "const U = require('./util.js');\nconst TR = require(x); // test-pick: computed load of (a reason)",
      "const U = require('./util.js');\n// test-pick: computed load of a path (from argv)\n\nconst TR = require(x);",
      "const U = require('./util.js');\nconst A = require(a); // test-pick: computed load of a path (from argv)\nconst B = require(b);",
    ];
    for (const text of cases) {
      const r = pick([`${O}/lib/util.js`], repo({ [`${O}/lib/loader.js`]: text }), { maxShare: 1 });
      expect(r.mode).toBe('full');
      expect(r.reason).toMatch(/loader\.js.*computed/);
    }
    const r = pick([`${O}/lib/util.js`], repo({ [`${O}/lib/loader.js`]: cases[0] }), { maxShare: 1 });
    expect(r.reason).toMatch(/needs a what and a \(reason\)/);
  });

  it('PICK-SEAM-1: a marker with no what, or with no reason, exempts nothing and is reported', () => {
    const noWhat = 'const TR = require(x); // test-pick: computed load of (from argv)';
    const noReason = 'const TR = require(x); // test-pick: computed load of the tree-run path';
    for (const text of [noWhat, noReason]) {
      expect(seamLines(text).size).toBe(0);
      expect(unreasonedSeam(text)).toBe(true);
      expect(scanCode(text).computed).toEqual(['require']);
      expect(scanCode(text).seamed).toEqual([]);
    }
    expect(unreasonedSeam('const TR = require(x); // test-pick: computed load of a path (from argv)')).toBe(false);
  });

  it('PICK-SEAM-1: the marker never covers a load that can point into the repo (a literal, __dirname, path.join/resolve)', () => {
    const marker = ' // test-pick: computed load of a plugin (argv)';
    const cases = [
      'require(path.join(__dirname, n))',
      'require(path.resolve(n))',
      'require(`./plugins/${n}.js`)',
      "require(n + '.js')",
      'require(__dirname + n)',
      'import(new URL(n, import.meta.url).href)',
      // r2: a call inside the argument (a helper can build a repo path), and a name assigned from a repo-bound value
      'require(libPath(n))',
      'require(pluginPath(n).file)',
      'require(fromJoin)',
      'require(fromTpl)',
      'require(fromUrl)',
      // KS-S7 (review L1): the value on the line after the "="
      'require(fromNext)',
    ];
    const pre =
      "const fromJoin = path.join(__dirname, n);\nlet fromTpl;\nfromTpl = `./p/${n}`;\nconst fromUrl = new URL(n, import.meta.url);\n" +
      'const fromNext =\n  path.join(__dirname, n);\n';
    for (const load of cases) {
      const r = pick([`${O}/lib/util.js`], repo({ [`${O}/lib/loader.js`]: `const U = require('./util.js');\n${pre}const P = ${load};${marker}` }), { maxShare: 1 });
      expect(r.mode, load).toBe('full');
      expect(r.reason).toMatch(/covers only a bare run-time value/);
    }
  });

  it('PICK-SEAM-1: a name from argv or a plain value still passes the marker', () => {
    const marker = ' // test-pick: computed load of a path (argv)';
    for (const text of [
      `const [a, treeRun] = process.argv.slice(1);\nconst TR = require(treeRun);${marker}`,
      `const p = process.argv[2];\nconst TR = require(p);${marker}`,
      `const TR = require(opts.mod);${marker}`,
    ]) {
      const r = pick([`${O}/lib/util.js`], repo({ [`${O}/lib/loader.js`]: `const U = require('./util.js');\n${text}` }), { maxShare: 1 });
      expect(r.mode, text).toBe('some');
    }
  });

  it('PICK-SEAM-1: the marker is for source files only: a marked test still loads any file (computed reader)', () => {
    const marked = "const m = require(name); // test-pick: computed load of a fixture (a test seam)\nit('x', () => m());";
    const files = repo({ [`${O}/__tests__/dyn.test.ts`]: marked });
    expect(names(pick([`${O}/hook-guard.mjs`], files, { maxShare: 1 }))).toContain('dyn.test.ts');
    expect(scanCode(marked).seamed).toEqual(['require']);
  });

  it('B8-4: the Codex and Antigravity bridges load their policy through a seam the picker honours (no FULL)', () => {
    const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    for (const client of ['codex', 'antigravity']) {
      const text = fs.readFileSync(path.join(repoRoot, O, 'lib', 'clients', client, 'bridge.cjs'), 'utf8');
      const scan = scanCode(text);
      expect(scan.computed, client).toEqual([]);
      expect(scan.seamed, client).toEqual(['require']);
      expect(unreasonedSeam(text), client).toBe(false);
    }
  });

  it('the env seam import(pathToFileURL(path.resolve(process.env.X)).href) is not a computed import', () => {
    const files = repo({ [`${O}/lib/util.js`]: 'const m = await import(pathToFileURL(path.resolve(process.env.QUEUE_X)).href);' });
    expect(pick([`${O}/lib/util.js`], files, { maxShare: 1 }).mode).toBe('some');
  });

  it('a pick over 60 % of the test files gives FULL', () => {
    const r = pick([`${O}/lib/util.js`], repo(), { maxShare: 0.2 });
    expect(r.mode).toBe('full');
    expect(r.reason).toMatch(/over 20 %/);
  });

  it('a config whose include list cannot be read gives FULL', () => {
    const files = repo({ 'vitest.config.mjs': 'export default {}' });
    const r = pick([`${O}/lib/other.js`], files);
    expect(r.mode).toBe('full');
    expect(r.reason).toMatch(/include/);
  });
});

describe('the parts', () => {
  it('commandMap reads the dispatch block: command word to cli module', () => {
    const { map, ok } = commandMap(repo().get(`${O}/queue.mjs`));
    expect(ok).toBe(true);
    expect([...map.get('merge')]).toEqual([`${O}/cli/merge.mjs`]);
    expect([...map.get('info')]).toEqual([`${O}/cli/view.mjs`]);
    expect(map.has('Use')).toBe(false);
  });

  it('the dispatch block of the real queue.mjs maps every branch', async () => {
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../plugin/scripts/orchestrator/queue.mjs', import.meta.url), 'utf8');
    const { map, unmapped } = commandMap(text);
    // The one branch without a command word is the catch-all for a plugin's own command (PLUGIN-CMD-1: `command &&
    // command !== 'help'`): any word may reach it, so every file that names queue.mjs reaching it is right. Any other
    // unmapped branch fails here.
    expect([...unmapped]).toEqual([`${O}/cli/pluginCommand.mjs`]);
    // merge also loads cli/pulseCheck.mjs: the JAM-9d stuck-sweep piggyback branch (merge --plan) comes before the
    // command branches since HOTFIX-1211, and it is a real dependency of the merge command.
    // cli/update.mjs too: UPGRADE-AUTO-1 runs setup --upgrade after the first merge that follows a plugin update.
    expect([...map.get('merge')].sort()).toEqual([`${O}/cli/merge.mjs`, `${O}/cli/pulseCheck.mjs`, `${O}/cli/update.mjs`]);
    expect([...map.get('wiring')]).toEqual([`${O}/cli/wiring.mjs`]);
    // every import('./cli/x.mjs') in the file is in the map, or is the catch-all above
    const imported = new Set([...text.matchAll(/import\('\.\/(cli\/[\w-]+\.mjs)'\)/g)].map((m) => `${O}/${m[1]}`));
    const mapped = new Set([...map.values(), unmapped].flatMap((s) => [...s]));
    expect([...imported].filter((m) => !mapped.has(m))).toEqual([]);
  });

  it('scanCode: literal imports and requires, not comments; computed ones are reported', () => {
    const s = scanCode(
      [
        "// require('./commented.js')",
        "import a from './a.js';",
        "export * from './b.js';",
        "const c = require('./c.js');",
        'const d = await import(`./d.mjs`);',
        'const e = require(name);',
        "const re = /require\\('x'\\)/;",
        'obj.require(z);',
      ].join('\n'),
    );
    expect(s.specs).toEqual(['./a.js', './b.js', './c.js', './d.mjs']);
    expect(s.computed).toEqual(['require']);
  });

  it('lex: a template literal gives its text and the strings inside ${}', () => {
    const s = scanCode("const cmd = `node ${path.join(HERE, 'gates.mjs')} --task X`;");
    expect(s.strings).toEqual(expect.arrayContaining(['node ', 'gates.mjs', ' --task X']));
    expect(lex('a / b / c').filter((t) => t.t === 'regex')).toEqual([]);
  });

  it('readConfig and globToRegex follow the vitest include list', () => {
    const c = readConfig(repo().get('vitest.config.mjs'));
    expect(c.setupFiles).toEqual(['plugin/setup.mjs']);
    const re = globToRegex(c.include[0]);
    expect(re.test('plugin/x/__tests__/a.test.ts')).toBe(true);
    expect(re.test('plugin/x/__tests__/deep/a.test.mjs')).toBe(true);
    expect(re.test('plugin/x/__tests__/helper.ts')).toBe(false);
    expect(readConfig('nothing here')).toBe(null);
  });

  it('--gate: the base is QUEUE_GATE_BASE from gates.mjs; without it the whole suite (FULL), never a guess', () => {
    const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-changed.mjs');
    // As gates.mjs runs it (QUEUE_GATE_RUN set): no base stays FULL. A run by hand works out its own base (GT-1 item 3).
    const env = { ...process.env, RAVENSEAT_TEST_RUNS: 'off', QUEUE_GATE_RUN: 'evidence' };
    delete env.QUEUE_GATE_BASE;
    const none = spawnSync(process.execPath, [SCRIPT, '--gate', '--list'], { encoding: 'utf8', env });
    expect(none.status).toBe(0);
    expect(none.stdout).toMatch(/FULL: no gate base \(QUEUE_GATE_BASE\)/);
    const bogus = spawnSync(process.execPath, [SCRIPT, '--gate', '--list'], { encoding: 'utf8', env: { ...env, QUEUE_GATE_BASE: 'no-such-ref-x' } });
    expect(bogus.status).toBe(0);
    expect(bogus.stdout).toMatch(/FULL: git cannot give the change against no-such-ref-x/);
    // --gate takes its base from the environment only: a ref beside it is a usage error.
    expect(spawnSync(process.execPath, [SCRIPT, '--gate', 'main', '--list'], { encoding: 'utf8', env }).status).toBe(2);
  });

  it('parseNameStatus: a rename gives the old path as deleted and the new one as added', () => {
    expect(parseNameStatus('M\ta.js\nR100\told.js\tnew.js\nA\tb.js\n')).toEqual([
      { path: 'a.js', status: 'M' },
      { path: 'old.js', status: 'D' },
      { path: 'new.js', status: 'A' },
      { path: 'b.js', status: 'A' },
    ]);
  });
});

// ---- GT-1 (incident 04.12): a track's quick gate ran the whole suite twice past its budget, then once more by hand ----
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-changed.mjs');
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];

/** A temp repo (branch main) with a linked worktree on branch t; `own` adds a commit of its own in the worktree. */
function repoWithWorktree({ own = true } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'test-changed-wt-'));
  const repo = path.join(folder, 'repo');
  const wt = path.join(folder, 'wt');
  fs.mkdirSync(repo);
  const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...ID, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  g(repo, 'add', '--', 'a.txt');
  g(repo, 'commit', '-q', '-m', 'start');
  g(repo, 'worktree', 'add', '-q', '-b', 't', wt);
  if (own) {
    fs.writeFileSync(path.join(wt, 'b.txt'), 'b\n');
    g(wt, 'add', '--', 'b.txt');
    g(wt, 'commit', '-q', '-m', 'own');
  }
  const gitIn = (cwd) => (args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    return r.status === 0 ? r.stdout : null;
  };
  const cleanup = () => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return { repo, wt, fork: g(repo, 'rev-parse', 'main'), gitIn, cleanup };
}

describe('GT-1: --gate by hand works out its base (item 3)', () => {
  const cfg = { baseBranch: 'main', remote: null };

  it('a linked worktree with own commits: the fork point gates.mjs would use, and it says so', () => {
    const p = repoWithWorktree();
    try {
      const c = gateContext({ git: p.gitIn(p.wt), env: {}, cfg });
      expect(c).toMatchObject({ base: p.fork, byHand: true, linked: true, run: null });
      expect(c.note).toContain(`fork point ${p.fork.slice(0, 12)}`);
      expect(c.note).toContain('main');
    } finally {
      p.cleanup();
    }
  });

  it('no own commits, or the main checkout: FULL as before, with the reason; a run from gates.mjs never works it out', () => {
    const p = repoWithWorktree({ own: false });
    try {
      const none = gateContext({ git: p.gitIn(p.wt), env: {}, cfg });
      expect(none).toMatchObject({ base: null, linked: true });
      expect(none.reason).toMatch(/no gate base \(QUEUE_GATE_BASE\): no own commits against main/);
      const main = gateContext({ git: p.gitIn(p.repo), env: {}, cfg });
      expect(main).toMatchObject({ base: null, linked: false });
      expect(main.reason).toMatch(/no gate base \(QUEUE_GATE_BASE\)/);
      const viaGates = gateContext({ git: p.gitIn(p.wt), env: { QUEUE_GATE_RUN: 'own' }, cfg });
      expect(viaGates).toMatchObject({ base: null, byHand: false, run: 'own' });
      const given = gateContext({ git: p.gitIn(p.wt), env: { QUEUE_GATE_BASE: 'abc' }, cfg });
      expect(given).toMatchObject({ base: 'abc', byHand: false });
    } finally {
      p.cleanup();
    }
  });

  it('git cannot tell: FULL with the reason', () => {
    const c = gateContext({ git: () => null, env: {}, cfg });
    expect(c.base).toBe(null);
    expect(c.reason).toMatch(/git cannot tell/);
  });
});

describe("GT-1: a FULL pick in a track says so first (item 2), and a track's own gate run runs none (item 4)", () => {
  it('by hand in a linked worktree: NOT RUN like the own run (TSP-7 item 3), with the last full gate time when the log has it', () => {
    const p = repoWithWorktree({ own: false });
    try {
      const ctx = gateContext({ git: p.gitIn(p.wt), env: {}, cfg: { baseBranch: 'main' } });
      expect(skipsFull(ctx)).toBe(true);
      const line = fullLine({ ctx, reason: 'the pick is 529 of 576 test files (over 60 %)', lastSec: 3120 });
      expect(line).toMatch(/^test:changed: NOT RUN: /);
      expect(line).toContain('this run by hand in a linked worktree runs no tests');
      expect(line).toContain('the last full run took about 52 min');
      expect(line).toContain('ravenseat receive');
      expect(line).not.toMatch(/will run the whole suite/);
      expect(fullLine({ ctx, reason: 'x', lastSec: null })).not.toContain('last full run');
      expect(skipsFull({ ...ctx, run: 'own' })).toBe(true);
      expect(skipsFull({ ...ctx, run: 'evidence' })).toBe(false);
      // The main checkout: no line.
      const main = gateContext({ git: p.gitIn(p.repo), env: {}, cfg: { baseBranch: 'main' } });
      expect(fullLine({ ctx: main, reason: 'x', lastSec: null })).toBe(null);
      // A run from gates.mjs that records evidence (receive, merge, the main checkout, --evidence): no line.
      expect(fullLine({ ctx: { ...ctx, byHand: false, run: 'evidence' }, reason: 'x', lastSec: null })).toBe(null);
    } finally {
      p.cleanup();
    }
  });

  it('the last full gate time: the newest --gate FULL row that ran', () => {
    const rows = [
      { via: 'test:changed', gate: true, mode: 'full', run_s: 3000 },
      { via: 'test:changed', gate: true, mode: 'some', run_s: 20 },
      { via: 'test:changed', gate: true, mode: 'full', list: true },
      { via: 'test:changed', mode: 'full', run_s: 10 },
    ];
    expect(lastFullGateSec(rows)).toBe(3000);
    expect(lastFullGateSec([])).toBe(null);
  });

  it("a track's own run from gates.mjs (QUEUE_GATE_RUN=own) with a FULL pick runs no tests and ends as not run", () => {
    const env = { ...process.env, RAVENSEAT_TEST_RUNS: 'off', QUEUE_GATE_RUN: 'own' };
    delete env.QUEUE_GATE_BASE;
    // The time limit: should the code start the whole suite, the test stops it instead of running for an hour.
    const r = spawnSync(process.execPath, [SCRIPT, '--gate'], { encoding: 'utf8', env, timeout: 60_000 });
    expect(r.stdout).toMatch(/test:changed: NOT RUN: /);
    expect(r.stdout).toContain('ravenseat receive');
    expect(r.stdout).toContain('full suite before push');
    expect(r.stdout).not.toMatch(/FULL:/);
    expect(r.status).toBe(NOT_RUN_EXIT);
  }, 90_000);

  it('it still runs FULL where it must: a run that records evidence (receive, merge, the main checkout, --evidence) and npm run test:changed', () => {
    const env = { ...process.env, RAVENSEAT_TEST_RUNS: 'off' };
    delete env.QUEUE_GATE_BASE;
    const evidence = spawnSync(process.execPath, [SCRIPT, '--gate', '--list'], { encoding: 'utf8', env: { ...env, QUEUE_GATE_RUN: 'evidence' } });
    expect(evidence.status).toBe(0);
    expect(evidence.stdout).toMatch(/FULL: no gate base/);
    expect(evidence.stdout).not.toMatch(/NOT RUN/);
    // npm run test:changed (no --gate): the own-run switch does not apply, whatever the environment says.
    const plain = spawnSync(process.execPath, [SCRIPT, 'no-such-ref-x', '--list'], { encoding: 'utf8', env: { ...env, QUEUE_GATE_RUN: 'own' } });
    expect(plain.status).toBe(0);
    expect(plain.stdout).toMatch(/FULL: git cannot give the change against no-such-ref-x/);
    expect(plain.stdout).not.toMatch(/NOT RUN/);
  });
});

describe('isDoc: md files under plugin/scripts are data, whatever the case of the path (dp1 r1 #5)', () => {
  it('a doc outside plugin/scripts, data inside it in any case', () => {
    expect(isDoc('docs/a.md')).toBe(true);
    for (const p of ['plugin/scripts/orchestrator/review/pack.md', 'Plugin/Scripts/orchestrator/review/pack.md', 'PLUGIN/SCRIPTS/x.md'])
      expect(isDoc(p), p).toBe(false);
  });
});

describe('DP-2: the default ref is the newest commit with a green full gate run', () => {
  const H = 'a'.repeat(40);
  const P = 'b'.repeat(40);
  const Q = 'c'.repeat(40);
  const fakeGit = (answers) => (args) => {
    const key = args.join(' ');
    for (const [k, v] of Object.entries(answers)) if (key.startsWith(k)) return v;
    return null;
  };

  it('names the proven base and how many commits back it is', () => {
    const git = fakeGit({ 'rev-list --first-parent': `${H}\n${P}\n${Q}\n`, 'rev-list --count': '7\n' });
    const r = provenBase({ git, newest: (ancestors) => (ancestors.includes(P) ? { sha: P, back: 1 } : null) });
    expect(r.ref).toBe(P);
    expect(r.line).toContain(P.slice(0, 12));
    expect(r.line).toMatch(/green full gate/);
    expect(r.line).toMatch(/7 commit\(s\) back/);
  });

  it('falls back to origin/main and says why when no ancestor has one, or the store or git cannot answer', () => {
    const git = fakeGit({ 'rev-list --first-parent': `${H}\n` });
    const none = provenBase({ git, newest: () => null });
    expect(none.ref).toBe('origin/main');
    expect(none.line).toMatch(/origin\/main/);
    expect(none.line).toMatch(/no green full gate/);
    expect(provenBase({ git: () => null, newest: () => ({ sha: P, back: 0 }) }).ref).toBe('origin/main');
    expect(
      provenBase({
        git,
        newest: () => {
          throw new Error('no store');
        },
      }).ref,
    ).toBe('origin/main');
  });

  it('FR-5: the origin/main fallback says how many commits it spans and how to narrow it', () => {
    const git = fakeGit({ 'rev-list --first-parent': `${H}\n`, 'rev-list --count origin/main..HEAD': '147\n' });
    const r = provenBase({ git, newest: () => null });
    expect(r.ref).toBe('origin/main');
    expect(r.line).toMatch(/HEAD is 147 commit\(s\) ahead of origin\/main/);
    expect(r.line).toMatch(/-- HEAD~1/);
    // git cannot count: the line stays as it was, without a made-up number.
    const quiet = provenBase({ git: fakeGit({ 'rev-list --first-parent': `${H}\n` }), newest: () => null });
    expect(quiet.line).not.toMatch(/ahead of/);
    // Nothing unpushed: no hint.
    const even = provenBase({ git: fakeGit({ 'rev-list --first-parent': `${H}\n`, 'rev-list --count origin/main..HEAD': '0' }), newest: () => null });
    expect(even.line).not.toMatch(/ahead of/);
  });
});

describe('TSP-7: a one-file change in lib/ no longer reaches most of the suite', () => {
  // GQ-1's shape: lib/projectRoot.js, loaded by most sources, picked 436 of 542 tests through every module that reads a
  // setting. A hub passes a change on only to the tests and test helpers that import it directly.
  const hubRepo = () =>
    repo({
      [`${O}/lib/projectRoot.js`]: "'use strict';\nmodule.exports = { root: () => '.' };",
      [`${O}/lib/util.js`]: "'use strict';\nconst R = require('./projectRoot.js');\nmodule.exports = { x: 1 };",
      [`${O}/lib/other.js`]: "'use strict';\nconst R = require('./projectRoot.js');\nmodule.exports = {};",
      [`${O}/lib/settings.js`]: "const R = require('./projectRoot.js');\nspawnSync('git', ['status']);",
      [`${O}/lib/__tests__/projectRoot.test.ts`]: "import R from '../projectRoot.js';",
    });

  it('a changed hub picks only its direct tests, and the pick names the hub it stopped at', () => {
    const r = pick([`${O}/lib/projectRoot.js`], hubRepo(), { maxShare: 1, hubShare: 0.2, hubMin: 3 });
    expect(names(r)).toContain('projectRoot.test.ts');
    expect(names(r)).not.toContain('util.test.ts');
    expect(names(r)).not.toContain('mergeFlow.test.ts');
    expect(r.hubs).toEqual([`${O}/lib/projectRoot.js`]);
    expect(hubLine(r.hubs)).toMatch(/^test:changed: stopped at hub modules .*lib\/projectRoot\.js/);
    expect(hubLine([])).toBe(null);
    // under the share it is no hub: every importer's tests, as before
    const all = pick([`${O}/lib/projectRoot.js`], hubRepo(), { maxShare: 1, hubShare: 1 });
    expect(names(all)).toEqual(expect.arrayContaining(['projectRoot.test.ts', 'util.test.ts', 'other.test.ts', 'mergeFlow.test.ts']));
    expect(all.hubs).toEqual([]);
  });

  it('TSP-7b: a hub is counted by every source that loads it, directly or through other sources', () => {
    // base.js has two direct importers (under hubMin), but six sources stand on it through them
    const files = repo({
      [`${O}/lib/base.js`]: "'use strict';\nmodule.exports = {};",
      [`${O}/lib/mid1.js`]: "const B = require('./base.js');",
      [`${O}/lib/mid2.js`]: "const B = require('./base.js');",
      [`${O}/lib/top1.js`]: "const M = require('./mid1.js');",
      [`${O}/lib/top2.js`]: "const M = require('./mid1.js');",
      [`${O}/lib/top3.js`]: "const M = require('./mid2.js');",
      [`${O}/lib/top4.js`]: "const M = require('./mid2.js');",
      [`${O}/lib/__tests__/base.test.ts`]: "import B from '../base.js';",
      [`${O}/lib/__tests__/mid1.test.ts`]: "import M from '../mid1.js';",
      [`${O}/lib/__tests__/top3.test.ts`]: "import T from '../top3.js';",
    });
    const r = pick([`${O}/lib/base.js`], files, { maxShare: 1, hubShare: 0.2, hubMin: 3 });
    expect(r.hubs).toEqual([`${O}/lib/base.js`]);
    expect(names(r)).toContain('base.test.ts');
    expect(names(r)).not.toContain('mid1.test.ts');
    expect(names(r)).not.toContain('top3.test.ts');
    expect(transitiveImporters([`${O}/a.js`, `${O}/b.js`, `${O}/c.js`], new Map([[`${O}/a.js`, new Set([`${O}/b.js`])], [`${O}/b.js`, new Set([`${O}/c.js`])]])).get(`${O}/c.js`)).toBe(2);
    expect(HUB_SHARE).toBe(0.1); // the owner's TSP-7b answer, 09.12
  });

  it('never fewer than the tests that import a changed file directly', () => {
    const files = hubRepo();
    files.set(`${O}/lib/__tests__/both.test.ts`, "import U from '../util.js';\nimport R from '../projectRoot.js';");
    const r = pick([`${O}/lib/projectRoot.js`, `${O}/lib/util.js`], files, { maxShare: 1, hubShare: 0.2, hubMin: 3 });
    expect(names(r)).toEqual(expect.arrayContaining(['projectRoot.test.ts', 'util.test.ts', 'both.test.ts']));
  });

  // TOK-1's shape: only lib/turnTools.js changed, and 531 of 586 tests were picked: every command module imports
  // cli/context.mjs, which loads it (and lib/queueLogic.js, which re-exports the logic/ modules).
  const facadeRepo = () =>
    repo({
      [`${O}/cli/context.mjs`]: [
        "import { createRequire } from 'node:module';",
        'const require = createRequire(import.meta.url);',
        "export const TT = require('./lib/turnTools.js');",
        "export const L = require('./lib/queueLogic.js');",
        'export const command = process.argv[2];',
      ].join('\n'),
      [`${O}/lib/queueLogic.js`]: [
        "'use strict';",
        "const { a } = require('./logic/a.js');",
        "const { b } = require('./logic/b.js');",
        'module.exports = { a, b };',
      ].join('\n'),
      [`${O}/lib/logic/a.js`]: "'use strict';\nmodule.exports = { a: () => 1 };",
      [`${O}/lib/logic/b.js`]: "'use strict';\nmodule.exports = { b: () => 2 };",
      [`${O}/lib/turnTools.js`]: "'use strict';\nmodule.exports = { turns: () => 0 };",
      [`${O}/cli/merge.mjs`]: "import { L } from './context.mjs';\nexport function cmdMerge() { return L.a(); }",
      [`${O}/cli/view.mjs`]: "import { TT } from './context.mjs';\nexport function cmdShow() { return TT.turns(); }",
      [`${O}/lib/__tests__/logicA.test.ts`]: "const L = require('../queueLogic.js') as { a: () => number };\nit('a', () => L.a());",
    });

  it('a test that starts queue.mjs depends on the modules its command uses through cli/context.mjs, not all of them', () => {
    const t = pick([`${O}/lib/turnTools.js`], facadeRepo(), { maxShare: 1, hubShare: 1 });
    expect(names(t)).toContain('showFlow.test.ts');
    expect(names(t)).not.toContain('mergeFlow.test.ts');
    const b = pick([`${O}/lib/logic/b.js`], facadeRepo(), { maxShare: 1, hubShare: 1 });
    expect(names(b)).not.toContain('mergeFlow.test.ts');
    expect(names(b)).not.toContain('showFlow.test.ts');
    expect(names(b)).not.toContain('logicA.test.ts');
    const a = pick([`${O}/lib/logic/a.js`], facadeRepo(), { maxShare: 1, hubShare: 1 });
    expect(names(a)).toEqual(expect.arrayContaining(['mergeFlow.test.ts', 'logicA.test.ts']));
    expect(names(a)).not.toContain('showFlow.test.ts');
  });

  // PICK-QUICK-NOFULL-1: the dispatch and the two facades are modelled by the graph (the command map, the facade rule),
  // so a --gate pick (maxShare 1) follows it; npm run test:changed (the share cliff) keeps them FULL.
  for (const f of [`${O}/queue.mjs`, `${O}/lib/queueLogic.js`, `${O}/cli/context.mjs`]) {
    it(`${f.slice(O.length + 1)} changed: a --gate pick goes through the graph, without --gate it stays FULL`, () => {
      const g = pick([f], facadeRepo(), { maxShare: 1, hubShare: 1 });
      expect(g.mode).toBe('some');
      expect(names(g)).not.toContain('other.test.ts');
      expect(g.tests.length).toBeLessThan(g.total);
      const n = pick([f], facadeRepo());
      expect(n.mode).toBe('full');
      expect(n.reason).toMatch(/changed/);
    });
  }

  it('a changed queue.mjs in a --gate pick reaches the tests that start it', () => {
    const g = pick([`${O}/queue.mjs`], facadeRepo(), { maxShare: 1, hubShare: 1 });
    expect(names(g)).toEqual(expect.arrayContaining(['mergeFlow.test.ts', 'showFlow.test.ts']));
    const l = pick([`${O}/lib/queueLogic.js`], facadeRepo(), { maxShare: 1, hubShare: 1 });
    expect(names(l)).toContain('logicA.test.ts');
  });

  it('a relative name in a source means the file it resolves to, not every file with that base name', () => {
    const files = repo({
      [`${O}/cli/tracks.mjs`]: 'export const t = 1;',
      [`${O}/board/data/tracks.mjs`]: 'export const d = 1;',
      [`${O}/lib/runner.js`]: "const r = spawnSync('node', ['x']);\nconst p = path.join(__dirname, './tracks.mjs');",
      [`${O}/lib/__tests__/runner.test.ts`]: "import R from '../runner.js';",
      [`${O}/lib/tracks.mjs`]: 'export const l = 1;',
    });
    expect(names(pick([`${O}/board/data/tracks.mjs`], files, { maxShare: 1, hubShare: 1 }))).not.toContain('runner.test.ts');
    expect(names(pick([`${O}/lib/tracks.mjs`], files, { maxShare: 1, hubShare: 1 }))).toContain('runner.test.ts');
  });

  it('a name in an html comment loads nothing', () => {
    const files = repo({
      [`${O}/board/index.html`]: '<!-- Served by scripts/orchestrator/hook-guard.mjs -->\n<div></div>',
      [`${O}/__tests__/page.test.ts`]: "const html = read(path.join(DIR, 'board', 'index.html'));",
    });
    expect(names(pick([`${O}/hook-guard.mjs`], files, { maxShare: 1, hubShare: 1 }))).not.toContain('page.test.ts');
    files.set(`${O}/board/index.html`, '<script src="hook-guard.mjs"></script>');
    expect(names(pick([`${O}/hook-guard.mjs`], files, { maxShare: 1, hubShare: 1 }))).toContain('page.test.ts');
  });
});

describe('TSP-4: the quick gate skips the slow end-to-end files', () => {
  const slow = [`${O}/lib/__tests__/util.test.ts`, `${O}/__tests__/mergeFlow.test.ts`, `${O}/__tests__/gone.test.ts`];
  const ch = (...paths) => paths.map((p) => ({ path: p, status: 'M' }));

  it('skips every listed file that exists when neither it nor a file it imports directly changed', () => {
    expect(slowSkips({ slow, changed: ch(`${O}/lib/other.js`), files: repo() })).toEqual([slow[0], slow[1]]);
    expect(slowSkips({ slow, changed: null, files: repo() })).toEqual([slow[0], slow[1]]);
  });

  it('keeps a listed file whose own text changed, or that imports a changed file directly', () => {
    expect(slowSkips({ slow, changed: ch(`${O}/lib/util.js`), files: repo() })).toEqual([slow[1]]);
    expect(slowSkips({ slow, changed: ch(`${O}/__tests__/mergeFlow.test.ts`), files: repo() })).toEqual([slow[0]]);
  });

  it('reads the list file, and an unreadable list skips nothing', () => {
    expect(readSlow(JSON.stringify({ files: [{ file: 'a.test.ts', medianSec: 40 }, { medianSec: 3 }] }))).toEqual(['a.test.ts']);
    expect(readSlow('not json')).toEqual([]);
    expect(readSlow('')).toEqual([]);
  });

  it('a --gate pick has no share cliff: maxShare 1 keeps a large pick as a pick', () => {
    const changed = [`${O}/lib/util.js`, `${O}/lib/other.js`, `${O}/lib/settings.js`, `${O}/lib/hookList.js`, `${O}/hook-guard.mjs`];
    expect(pick(changed).mode).toBe('full');
    expect(pick(changed, repo(), { maxShare: 1 }).mode).toBe('some');
  });

  it(`the real list (${SLOW_LIST}): every entry exists, is a test file, and was measured at 30 s or more`, () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const list = JSON.parse(fs.readFileSync(path.join(root, SLOW_LIST), 'utf8'));
    expect(list.files.length).toBeGreaterThan(0);
    for (const f of list.files) {
      expect(fs.existsSync(path.join(root, f.file)), f.file).toBe(true);
      expect(f.file).toMatch(/\.test\.(ts|mjs)$/);
      expect(f.medianSec, f.file).toBeGreaterThanOrEqual(Math.max(5, list.thresholdSec));
    }
    expect(new Set(list.files.map((f) => f.file)).size).toBe(list.files.length);
  });
});

describe('the pick: listings that cannot see the repo (TSTL-1)', () => {
  it('testListings sorts each listing call by its base folder: the repo, a temp folder, or unknown', () => {
    expect(testListings("fs.readdirSync(path.join(__dirname, '..'));")).toMatchObject({ repo: [expect.any(String)], unknown: [] });
    expect(testListings("fs.readdirSync('lib');").repo).toHaveLength(1);
    const temp = testListings("const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x'));\nfs.readdirSync(dir);");
    expect(temp).toMatchObject({ repo: [], unknown: [], temp: 1 });
    expect(testListings("function walk(d) { return fs.readdirSync(d); }").unknown).toEqual(['d']);
  });

  it('a test that locates itself but lists only a temp folder it made is not picked for every change', () => {
    const body = "const HERE = __dirname;\nconst dir = fs.mkdtempSync(path.join(os.tmpdir(), 't'));\nexpect(fs.readdirSync(dir)).toEqual([]);";
    const files = repo({ [`${O}/__tests__/tmpList.test.ts`]: body });
    expect(names(pick([`${O}/lib/other.js`], files))).not.toContain('tmpList.test.ts');
  });

  it('the "lists temp only" marker turns an unknown listing into temp, and never hides a repo listing', () => {
    const marker = '// test-pick: lists temp only\n';
    const walk = "const HERE = __dirname;\nfunction walk(d) { return fs.readdirSync(d); }\n";
    const files = repo({
      [`${O}/__tests__/walkTmp.test.ts`]: marker + walk,
      [`${O}/__tests__/walkBare.test.ts`]: walk,
      [`${O}/__tests__/walkRepo.test.ts`]: marker + walk + "fs.readdirSync(path.join(__dirname, '..'));",
    });
    const r = pick([`${O}/lib/other.js`], files);
    expect(names(r)).not.toContain('walkTmp.test.ts');
    expect(names(r)).toEqual(expect.arrayContaining(['walkBare.test.ts', 'walkRepo.test.ts']));
    expect(r.markedButRepo).toEqual([`${O}/__tests__/walkRepo.test.ts`]);
  });

  it('a source whose listings keep only code files does not see an added data file; one without the filter does', () => {
    const src = (filter) =>
      `const fs = require('fs');\nconst path = require('path');\nmodule.exports = () => fs.readdirSync(path.join(__dirname, '..'))${filter};`;
    const files = repo({
      [`${O}/lib/codeLister.js`]: src(".filter((f) => f.endsWith('.mjs'))"),
      [`${O}/lib/anyLister.js`]: src(''),
      [`${O}/__tests__/codeLister.test.ts`]: "import list from '../lib/codeLister.js';",
      [`${O}/__tests__/anyLister.test.ts`]: "import list from '../lib/anyLister.js';",
      [`${O}/bounds.json`]: '{}',
    });
    const got = names(pick([{ path: `${O}/bounds.json`, status: 'A' }], files, { maxShare: 1 }));
    expect(got).toContain('anyLister.test.ts');
    expect(got).not.toContain('codeLister.test.ts');
  });

  it('listsOnlyCode and listsOnlyRuntime read the listing calls of a source', () => {
    expect(listsOnlyCode("for (const f of fs.readdirSync(path.resolve(__dirname, '..')))\n  if (f.endsWith('.mjs')) add(f);")).toBe(true);
    expect(listsOnlyCode("fs.readdirSync(HERE).filter((f) => f.endsWith('.json'));")).toBe(false);
    expect(listsOnlyRuntime("const untracked = git('ls-files', '--others', '--exclude-standard');")).toBe(true);
    expect(listsOnlyRuntime("items = fs.readdirSync(path.join(root, rel));\n// status, ls-files")).toBe(true);
    expect(listsOnlyRuntime("fs.readdirSync(path.resolve(__dirname, '..'));")).toBe(false);
    expect(listsOnlyRuntime("execFileSync('git', ['ls-files', '-z']);")).toBe(false);
  });
});

describe('the pick: no comment edges between test files, and the "stop at" marker (TSTL-2)', () => {
  const pickHook = (files) => pick([`${O}/hook-guard.mjs`], files, { maxShare: 1, hubShare: 1 });

  it('a test file named only in a comment is no edge: nothing reaches the commenter through it', () => {
    // a helper reads hooks.json (names hook-guard.mjs); a test imports the helper; another test says "as in" that test
    const files = repo({
      [`${O}/__tests__/hooksHelper.ts`]: "export const h = read(path.join(PLUGIN, 'hooks', 'hooks.json'));",
      [`${O}/__tests__/useHooks.test.ts`]: "import { h } from './hooksHelper';",
      [`${O}/__tests__/asIn.test.ts`]: "// the same wiring as useHooks.test.ts\nit('x', () => {});",
      [`${O}/__tests__/runsIt.test.ts`]: "run(path.join(DIR, 'useHooks.test.ts'));",
    });
    const r = pickHook(files);
    expect(names(r)).toContain('useHooks.test.ts');
    expect(names(r)).not.toContain('asIn.test.ts');
    // named in a string literal it is still an edge (the file may run it)
    expect(names(r)).toContain('runsIt.test.ts');
  });

  it('a chain of comment, comment, fixture string: the marker stops the fixture string, the comments give no edge', () => {
    const files = repo({
      [`${O}/__tests__/guardRules.test.ts`]: [
        '// test-pick: stop at hook-guard.mjs (the guard only judges this command text; nothing runs it)',
        "expect(judge('node /c/r/hook-guard.mjs --x')).toBe('deny');",
      ].join('\n'),
      [`${O}/__tests__/guardWiring.test.ts`]: "// guardRules.test.ts has the decisions one by one\nit('x', () => {});",
      [`${O}/__tests__/wiringHelper.ts`]: '// the same reading as guardWiring.test.ts\nexport const x = 1;',
      [`${O}/__tests__/usesWiring.test.ts`]: "import { x } from './wiringHelper';",
    });
    const r = pickHook(files);
    expect(names(r)).not.toContain('guardRules.test.ts');
    expect(names(r)).not.toContain('guardWiring.test.ts');
    expect(names(r)).not.toContain('usesWiring.test.ts');
    // the tests that start the script are still picked
    expect(names(r)).toEqual(expect.arrayContaining(['hook.test.ts', 'viaHelper.test.ts']));
    expect(r.unreasonedStops).toEqual([]);
  });

  it('the marker is fail closed: no reason does nothing (and is said), an import is always followed, a string is no marker', () => {
    const cmd = "\nexpect(judge('node /c/r/hook-guard.mjs --x')).toBe('deny');";
    const files = repo({
      [`${O}/__tests__/noReason.test.ts`]: `// test-pick: stop at hook-guard.mjs${cmd}`,
      [`${O}/__tests__/imports.test.ts`]: "// test-pick: stop at hook-guard.mjs (only judged)\nimport G from '../hook-guard.mjs';",
      [`${O}/__tests__/inString.test.ts`]: `const fixture = '// test-pick: stop at hook-guard.mjs (x)';${cmd}`,
      [`${O}/__tests__/other.test.ts`]: `// test-pick: stop at lib/util.js (only judged)${cmd}`,
    });
    const r = pickHook(files);
    expect(names(r)).toEqual(expect.arrayContaining(['noReason.test.ts', 'imports.test.ts', 'inString.test.ts', 'other.test.ts']));
    expect(r.unreasonedStops).toEqual([`${O}/__tests__/noReason.test.ts`]);
    expect(stopAt('// test-pick: stop at a.mjs, lib/b.js (why)\n  // test-pick: stop at c.mjs\nx')).toEqual({ names: ['a.mjs', 'lib/b.js'], unreasoned: 1 });
  });

  it('a stop at queue.mjs drops its command words too; product sources are followed as before', () => {
    const files = repo({
      [`${O}/__tests__/mergeRules.test.ts`]: "// test-pick: stop at queue.mjs (judged text)\nexpect(judge(`node ${Q} merge`)).toBe('x');\nconst Q = 'queue.mjs';",
      [`${O}/lib/runsHook.js`]: "// test-pick: stop at hook-guard.mjs (a source never stops)\nspawnSync('node', ['hook-guard.mjs']);",
      [`${O}/lib/__tests__/runsHook.test.ts`]: "import R from '../runsHook.js';",
    });
    expect(names(pick([`${O}/cli/merge.mjs`], files, { maxShare: 1, hubShare: 1 }))).not.toContain('mergeRules.test.ts');
    expect(names(pickHook(files))).toContain('runsHook.test.ts');
  });
});

describe('CONSIST-QUICK: every --gate pick runs the repo-wide consistency tests', () => {
  const list = { [`${O}/__tests__/readme.test.ts`]: 'the readme check', [`${O}/__tests__/gone.test.ts`]: 'a file that is not there' };

  it('a some pick gets every listed file that exists, once, with its reason; the rest of the pick stays', () => {
    const r = withConsistency(pick([`${O}/lib/other.js`]), repo(), list);
    expect(r.mode).toBe('some');
    expect(r.tests).toEqual([`${O}/__tests__/readme.test.ts`, `${O}/lib/__tests__/other.test.ts`]);
    expect(r.added).toEqual([`${O}/__tests__/readme.test.ts`]);
    expect(r.why.get(`${O}/__tests__/readme.test.ts`)).toBe('consistency: the readme check (always in a --gate pick)');
    expect(r.why.get(`${O}/lib/__tests__/other.test.ts`)).toBeTruthy();
    // already picked: not added twice
    const again = withConsistency(r, repo(), list);
    expect(again.added).toEqual([]);
    expect(again.tests).toEqual(r.tests);
  });

  it('a none pick (only docs changed) becomes a some pick of the consistency tests; a full pick is left as it is', () => {
    const none = pick(['plugin/docs/guide.md']);
    expect(none.mode).toBe('none');
    const r = withConsistency(none, repo(), list);
    expect(r.mode).toBe('some');
    expect(names(r)).toEqual(['readme.test.ts']);
    const full = pick(['package.json']);
    expect(withConsistency(full, repo(), list)).toEqual({ ...full, added: [] });
  });

  it('the real list: every entry exists, is a test file the vitest config includes, and has a reason', () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const config = readConfig(fs.readFileSync(path.join(root, 'vitest.config.mjs'), 'utf8'));
    const res = config.include.map(globToRegex);
    const entries = Object.entries(CONSISTENCY_TESTS);
    expect(entries.length).toBeGreaterThan(0);
    for (const [f, why] of entries) {
      expect(fs.existsSync(path.join(root, f)), f).toBe(true);
      expect(res.some((r) => r.test(f)), f).toBe(true);
      expect(why, f).toMatch(/\S/);
    }
  });

  it('--gate --list on this repo lists every consistency test', () => {
    const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-changed.mjs');
    const env = { ...process.env, RAVENSEAT_TEST_RUNS: 'off', QUEUE_GATE_RUN: 'evidence', QUEUE_GATE_BASE: 'HEAD' };
    const r = spawnSync(process.execPath, [SCRIPT, '--gate', '--list'], { encoding: 'utf8', env });
    expect(r.status).toBe(0);
    // A dirty tree that touches a FULL file runs everything anyway; otherwise the list names each consistency test.
    if (/test:changed: FULL:/.test(r.stdout)) return;
    const listed = new Set(r.stdout.split(/\r?\n/).map((l) => l.split('  (')[0]));
    for (const f of Object.keys(CONSISTENCY_TESTS)) expect(listed.has(f), f).toBe(true);
  });
});

describe('QUICK-FAIL-2: --files runs only the named test files, and the quick gate declares that form', () => {
  const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-changed.mjs');
  const TF = createRequire(import.meta.url)('../../plugin/scripts/orchestrator/lib/trackFlaky.js');
  const A = 'tests/orchestrator/lib/__tests__/a.test.ts';
  const B = 'scripts/__tests__/b.test.mjs';

  it('filesArg: the names after --files, once each; --gate and --list may stand beside it; anything else is an error', () => {
    expect(filesArg(['--gate'])).toBe(null);
    expect(filesArg(['--gate', '--files', A, B, A])).toEqual({ files: [A, B] });
    expect(filesArg(['--files', `.\\${B.replace(/\//g, '\\')}`, '--list'])).toEqual({ files: [B] });
    expect(filesArg(['--files'])).toMatchObject({ error: expect.stringContaining('at least one') });
    expect(filesArg(['origin/main', '--files', A])).toMatchObject({ error: expect.stringContaining('origin/main') });
    for (const bad of ['--bail', '../x.test.ts', 'lib/a.ts', 'a.test.ts;rm', '$(x).test.ts'])
      expect(filesArg(['--files', bad]), bad).toMatchObject({ error: expect.stringContaining('test file paths only') });
  });

  it('--files --list: no pick, exactly the named files; a bad name is a usage error', () => {
    const env = { ...process.env, RAVENSEAT_TEST_RUNS: 'off', QUEUE_GATE_RUN: 'own' };
    delete env.QUEUE_GATE_BASE;
    const r = spawnSync(process.execPath, [SCRIPT, '--gate', '--list', '--files', A, B], { encoding: 'utf8', env, timeout: 60_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('test:changed: only the 2 named test file(s), no pick');
    expect(r.stdout.trim().split(/\r?\n/).slice(1)).toEqual([A, B]);
    expect(r.stdout).not.toMatch(/NOT RUN|FULL:|consistency/);
    const bad = spawnSync(process.execPath, [SCRIPT, '--gate', '--files', '--bail'], { encoding: 'utf8', env, timeout: 60_000 });
    expect(bad.status).toBe(2);
  });

  it('declaredWrapper: the repo quick gate declares --files, and its file rerun runs only the red files', () => {
    const read = (rel) => {
      try {
        return fs.readFileSync(path.join(path.dirname(SCRIPT), '..', rel), 'utf8');
      } catch {
        return null;
      }
    };
    const gate = 'node scripts/test-changed.mjs --gate';
    expect(TF.declaredWrapper(gate, read)).toBe('--files');
    expect(TF.fileRerunCommand(gate, [A, B], null, read)).toBe(`${gate} --files ${A} ${B}`);
    // Without a reader, or with a script that declares nothing: no command for only its files, as before.
    expect(TF.fileRerunCommand(gate, [A], null)).toBe(null);
    expect(TF.declaredWrapper('node scripts/test-load.mjs', read)).toBe(null);
    // Never shell text, a path out of the repo, a command that already has the flag, or an unsafe file name.
    const yes = () => '// gate-file-rerun: --files\n';
    expect(TF.declaredWrapper('node w.mjs --gate', yes)).toBe('--files');
    for (const c of ['node w.mjs && rm -rf x', 'node ../w.mjs', 'node w.mjs --files a.test.ts', 'node -e w.mjs', 'npx w.mjs', 'node w.mjs | tee'])
      expect(TF.declaredWrapper(c, yes), c).toBe(null);
    expect(TF.declaredWrapper('node w.mjs', () => '  // gate-file-rerun: --files\n')).toBe(null);
    expect(TF.declaredWrapper('node w.mjs', () => "const s = '// gate-file-rerun: --files';\n")).toBe(null);
    expect(TF.fileRerunCommand('node w.mjs', ['a.test.ts; rm x'], null, yes)).toBe(null);
    // A plain vitest gate is unchanged by the reader.
    expect(TF.fileRerunCommand('npx vitest run', [A], null, yes)).toBe(`npx vitest run ${A}`);
  });
});

describe('PLF-27: a spread of literal lists beside queue.mjs is read, not taken as "any word"', () => {
  // kickstart.mjs: [QUEUE_PATH, 'add', '--file', f, ...(approved ? ['--approved'] : [])] made every one-word string in
  // the file a command word ('next' in step.state !== 'next' -> cli/run.mjs), and through it hook-push-guard.mjs picked
  // every change to gates.mjs and prepare-track.mjs.
  // the command comes from a name (cmd), so the list's words and its spread are read as before; a one-word literal
  // right after queue.mjs fixes the command (PICK-GATEWAY-3, below)
  const kick = (spread, head = "cmd, 'show'") =>
    repo({
      [`${O}/cli/kick.mjs`]: [
        "const Q = fileURLToPath(new URL('../queue.mjs', import.meta.url));",
        `spawnSync(process.execPath, [Q, ${head}, '--file', f, ${spread}]);`,
        "if (step.state !== 'merge') x();",
      ].join('\n'),
      [`${O}/lib/__tests__/kick.test.ts`]: "import K from '../../cli/kick.mjs';",
    });
  const picks = (files, changed) => names(pick([changed], files, { maxShare: 1, hubShare: 1 }));

  it('a word elsewhere in the file is no command word when the spread holds only literal lists', () => {
    expect(picks(kick("...(approved ? ['--approved'] : [])"), `${O}/cli/merge.mjs`)).not.toContain('kick.test.ts');
    expect(picks(kick("...['--approved']"), `${O}/cli/merge.mjs`)).not.toContain('kick.test.ts');
    // the words in the list beside queue.mjs still count
    expect(picks(kick("...(approved ? ['--approved'] : [])"), `${O}/cli/view.mjs`)).toContain('kick.test.ts');
    // and a command word inside the spread too
    expect(picks(kick("...(a ? ['merge'] : [])"), `${O}/cli/merge.mjs`)).toContain('kick.test.ts');
  });

  it('any other spread still takes every one-word string (safety first)', () => {
    expect(picks(kick('...args'), `${O}/cli/merge.mjs`)).toContain('kick.test.ts');
    expect(picks(kick('...(a ? extra : [])'), `${O}/cli/merge.mjs`)).toContain('kick.test.ts');
    expect(picks(kick("...(a ? ['--x', b] : [])"), `${O}/cli/merge.mjs`)).toContain('kick.test.ts');
    expect(picks(kick("...(a?.b ? ['--x'] : c ? ['y'] : [])"), `${O}/cli/merge.mjs`)).toContain('kick.test.ts');
  });

  it('runWords: the words of a literal spread, null for any other', () => {
    const w = (s) => runWords(`spawnSync(node, ['queue.mjs', cmd, 'add', ${s}]);`);
    expect([...w("...(ok ? ['--approved'] : [])")]).toEqual(['add']);
    expect([...w("...(ok ? ['next', '--x',] : ['done'])")].sort()).toEqual(['add', 'done', 'next']);
    expect([...w('...(((ok)) ? [] : [])')]).toEqual(['add']);
    expect(w('...args')).toBe(null);
    expect(w("...(ok ? ['a'] : more)")).toBe(null);
    expect(w("...(ok) ? ['a'] : (['b'])")).toBe(null);
    expect(w('...[`${x}`]')).toBe(null);
  });
});

describe('PICK-PATHWORD-1: a folder name in a path.join/resolve argument list is not a command word', () => {
  // path.resolve(__dirname, '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs') ran the 'orchestrator' command, so
  // 322 tests depended on cli/orchestrator.mjs and its imports; here the folder is called merge
  const flow = (body) => repo({ [`${O}/__tests__/folderFlow.test.ts`]: body });
  const picks = (files, changed) => names(pick([changed], files, { maxShare: 1, hubShare: 1 }));

  it('a one-word path part is no command word; the same word run as a command still is', () => {
    const viaResolve = "const Q = path.resolve(__dirname, '..', 'merge', 'queue.mjs');\nrun(Q, ['show']);";
    const viaJoin = "const Q = join(HERE, 'merge', 'queue.mjs');\nrun(Q, ['show']);";
    expect(picks(flow(viaResolve), `${O}/cli/merge.mjs`)).not.toContain('folderFlow.test.ts');
    expect(picks(flow(viaJoin), `${O}/cli/merge.mjs`)).not.toContain('folderFlow.test.ts');
    // the command it does run still picks it
    expect(picks(flow(viaResolve), `${O}/cli/view.mjs`)).toContain('folderFlow.test.ts');
    // q('merge') and a list after queue.mjs still run merge
    const q = "const Q = path.resolve(__dirname, '..', 'merge', 'queue.mjs');\nconst q = (...a) => run(Q, a);\nq('merge', 'A');";
    expect(picks(flow(q), `${O}/cli/merge.mjs`)).toContain('folderFlow.test.ts');
    expect(picks(flow("const Q = path.join(DIR, 'queue.mjs');\nrun(Q, ['merge']);"), `${O}/cli/merge.mjs`)).toContain('folderFlow.test.ts');
  });

  it('scanCode: words leave out the whole one-word arguments of join and resolve only', () => {
    const s = scanCode("path.join(A, 'orchestrator', x('start'), ['next'], 'a' + b);\nq('merge');\nresolve(D, 'show');");
    expect(s.strings).toEqual(['orchestrator', 'start', 'next', 'a', 'merge', 'show']);
    expect(s.words).toEqual(['start', 'next', 'a', 'merge']);
  });
});

describe('PICK-GATEWAY-3: labels, the picker itself and test files are not dependency edges', () => {
  const picks = (files, changed) => names(pick([changed], files, { maxShare: 1, hubShare: 1 }));

  it('a fixed command word after queue.mjs: a spread after it gives no command word', () => {
    // gates.mjs: [Q, 'finding', ..., ...(projects.length === 1 ? ['--project', projects[0]] : [])] made every one-word
    // string a command word ('external' in modeOf(K) === 'external' -> cli/cloud.mjs -> cli/merge.mjs)
    const gatesLike = [
      "const Q = fileURLToPath(new URL('./queue.mjs', import.meta.url));",
      "spawnSync(node, [Q, 'finding', '--detail', d, ...(p.length === 1 ? ['--project', p[0]] : [])]);",
      "if (modeOf(K) === 'external') x();",
    ].join('\n');
    expect([...runWords(gatesLike)]).toEqual(['finding']);
    expect([...runWords("spawnSync(node, ['queue.mjs', 'add', ...args]);")]).toEqual(['add']);
    // the command not fixed: as before (a spread before the command word, a flag or a name first)
    expect(runWords("spawnSync(node, ['queue.mjs', ...pre, 'add']);")).toBe(null);
    expect(runWords("spawnSync(node, ['queue.mjs', '--json', ...args]);")).toBe(null);
    expect(runWords("spawnSync(node, ['queue.mjs', cmd, ...args]);")).toBe(null);
  });

  it('the pick: a spread after a fixed command word reaches only that command', () => {
    const PLF = (spread) =>
      repo({
        [`${O}/cli/kick.mjs`]: [
          "const Q = fileURLToPath(new URL('../queue.mjs', import.meta.url));",
          `spawnSync(process.execPath, [Q, 'show', '--file', f, ${spread}]);`,
          "if (step.state !== 'merge') x();",
        ].join('\n'),
        [`${O}/lib/__tests__/kick.test.ts`]: "import K from '../../cli/kick.mjs';",
      });
    for (const spread of ["...(a ? ['--x', b] : [])", '...args']) {
      expect(picks(PLF(spread), `${O}/cli/merge.mjs`)).not.toContain('kick.test.ts');
      expect(picks(PLF(spread), `${O}/cli/view.mjs`)).toContain('kick.test.ts');
    }
  });

  it('a source that reads files but only names a code file as a label does not depend on it', () => {
    const files = repo({
      // queueBoard.js: QUEUE_HOOKS names every hook for a settings.json check, it never reads a hook file
      [`${O}/lib/board.js`]: [
        "const fs = require('fs');",
        "const HOOKS = [{ file: 'hook-guard.mjs', what: 'guard' }];",
        "const s = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude', 'settings.json'), 'utf8'));",
      ].join('\n'),
      [`${O}/lib/__tests__/board.test.ts`]: "import B from '../board.js';",
      // a table of names it reads from its own folder: a read call reaches them (kept)
      [`${O}/lib/table.js`]: "const fs = require('fs');\nfor (const f of ['hook-guard.mjs']) fs.readFileSync(path.join(__dirname, '..', f), 'utf8');",
      [`${O}/lib/__tests__/table.test.ts`]: "import T from '../table.js';",
    });
    const r = picks(files, `${O}/hook-guard.mjs`);
    expect(r).not.toContain('board.test.ts');
    expect(r).toEqual(expect.arrayContaining(['hookList.test.ts', 'table.test.ts', 'hook.test.ts']));
    // a named data file is still a read edge (a source that names one mostly reads it)
    const j = repo({
      [`${O}/lib/cat.js`]: "const fs = require('fs');\nconst NAMES = ['recipes.json'];\nconst t = NAMES.map((n) => fs.readFileSync(n));",
      [`${O}/recipes.json`]: '{}',
      [`${O}/lib/__tests__/cat.test.ts`]: "import C from '../cat.js';",
    });
    expect(picks(j, `${O}/recipes.json`)).toContain('cat.test.ts');
  });

  it("the picker's own file depends only on what it imports", () => {
    const text = "import x from './test-load.mjs';\nspawnSync(process.execPath, [path.join(HERE, 'hook-guard.mjs')]);";
    const files = repo({
      'scripts/test-changed.mjs': text,
      'scripts/test-load.mjs': 'export default 1;',
      'scripts/other.mjs': text,
      [`${O}/__tests__/picker.test.ts`]: "import P from '../../../../scripts/test-changed.mjs';",
      [`${O}/__tests__/other.test.ts`]: "import P from '../../../../scripts/other.mjs';",
    });
    const r = picks(files, `${O}/lib/util.js`);
    expect(r).not.toContain('picker.test.ts');
    expect(r).toContain('other.test.ts'); // the same text in another source still runs the hook
    expect(picks(files, 'scripts/test-load.mjs')).toContain('picker.test.ts');
  });

  it('a test file is a leaf for a source: a source that names it does not take on what it loads', () => {
    const files = repo({
      [`${O}/lib/phases.js`]: "spawnSync('npx', ['vitest', 'run', 'tests/orchestrator/__tests__/mergeFlow.test.ts']);",
      [`${O}/lib/__tests__/phases.test.ts`]: "import P from '../phases.js';",
      // a helper under __tests__ that runs a test file still passes it on (it is test code, not a source)
      [`${O}/__tests__/runFlow.ts`]: "export const run = () => spawnSync('npx', ['vitest', 'run', 'mergeFlow.test.ts']);",
      [`${O}/__tests__/viaRunFlow.test.ts`]: "import { run } from './runFlow';",
    });
    const r = picks(files, `${O}/cli/merge.mjs`);
    expect(r).toContain('mergeFlow.test.ts');
    expect(r).not.toContain('phases.test.ts');
    expect(r).toContain('viaRunFlow.test.ts');
  });
});

// TC-CACHE-1: the scan of each code file (its import specifiers and string literals) is cached on disk, keyed by the
// file's path and its git blob sha; every edge is still built from the current files on each run.
describe('the scan cache (TC-CACHE-1)', () => {
  // the files the pick scans: code and json (a json file's string values are scanned the same way)
  const codeCount = (files) => [...files].filter(([p, t]) => /\.(js|mjs|cjs|ts|tsx|json)$/.test(p) && typeof t === 'string').length;
  const same = (a, b) => {
    expect(a.mode).toBe(b.mode);
    expect(a.tests).toEqual(b.tests);
    expect([...(a.why ?? [])]).toEqual([...(b.why ?? [])]);
  };

  it('blobSha is the git blob sha of the text', () => {
    // `git hash-object` of an empty file and of "hello\n"
    expect(blobSha('')).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    expect(blobSha('hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });

  it('a second run over unchanged files parses nothing and picks the same tests', () => {
    const files = repo();
    const plain = pick([`${O}/lib/util.js`], files, { maxShare: 1 });
    const first = scanCache(null, 'salt');
    same(pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: first }), plain);
    expect(first.stats.misses).toBe(codeCount(files));
    const second = scanCache(JSON.parse(JSON.stringify(first.toJSON())), 'salt');
    same(pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: second }), plain);
    expect(second.stats.misses).toBe(0);
    expect(second.stats.hits).toBeGreaterThanOrEqual(codeCount(files));
  });

  it('a changed file invalidates only its own entry', () => {
    const files = repo();
    const first = scanCache(null, 'salt');
    pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: first });
    files.set(`${O}/lib/other.js`, "'use strict';\nmodule.exports = { changed: true };");
    const second = scanCache(first.toJSON(), 'salt');
    pick([`${O}/lib/other.js`], files, { maxShare: 1, cache: second });
    expect(second.stats.misses).toBe(1);
  });

  it('a stale cache never drops a test: a file whose text changed is parsed again', () => {
    const files = repo();
    const old = scanCache(null, 'salt');
    // other.test.ts does not import util.js yet
    expect(names(pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: old }))).not.toContain('other.test.ts');
    // same path, new text: now it imports util.js; the cached scan of the old text must not be used
    files.set(`${O}/lib/__tests__/other.test.ts`, "import O from '../other.js';\nimport U from '../util.js';");
    const next = scanCache(JSON.parse(JSON.stringify(old.toJSON())), 'salt');
    expect(names(pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: next }))).toContain('other.test.ts');
    expect(next.stats.misses).toBe(1);
  });

  it('a cache from another version of the script, or with a broken entry, is parsed again (when unsure, parse)', () => {
    const files = repo();
    const first = scanCache(null, 'salt-a');
    pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: first });
    const other = scanCache(first.toJSON(), 'salt-b');
    pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: other });
    expect(other.stats.hits).toBe(0);
    // a broken entry under the right sha: not trusted, parsed again
    const data = JSON.parse(JSON.stringify(first.toJSON()));
    const util = `${O}/lib/__tests__/util.test.ts`;
    for (const e of data.entries[util]) e.scan = { specs: 'nope' };
    const broken = scanCache(data, 'salt-a');
    expect(names(pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: broken }))).toContain('util.test.ts');
    expect(broken.stats.misses).toBe(1);
    for (const bad of [null, 'x', [], { version: 0 }, { version: GRAPH_CACHE_VERSION, salt: 'salt-a', entries: [] }]) {
      const c = scanCache(bad, 'salt-a');
      pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: c });
      expect(c.stats.hits).toBe(0);
    }
  });

  it('saves to disk, merges with a concurrent writer, and reads a broken file as empty', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-cache-'));
    try {
      const file = path.join(dir, 'graph.json');
      const files = repo();
      const a = loadScanCache(file, 'salt');
      pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: a });
      expect(saveScanCache(file, a)).toBe(true);
      // another run (another worktree) with one file at other text writes in between: both texts stay cached
      const b = loadScanCache(file, 'salt');
      const otherFiles = repo({ [`${O}/lib/other.js`]: 'module.exports = { b: 1 };' });
      pick([`${O}/lib/other.js`], otherFiles, { maxShare: 1, cache: b });
      expect(b.stats.misses).toBe(1);
      expect(saveScanCache(file, b)).toBe(true);
      const c = loadScanCache(file, 'salt');
      pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: c });
      expect(c.stats.misses).toBe(0);
      const d = loadScanCache(file, 'salt');
      pick([`${O}/lib/other.js`], otherFiles, { maxShare: 1, cache: d });
      expect(d.stats.misses).toBe(0);
      // nothing new parsed: nothing to write
      expect(saveScanCache(file, d)).toBe(false);
      fs.writeFileSync(file, '{ broken');
      const e = loadScanCache(file, 'salt');
      pick([`${O}/lib/util.js`], files, { maxShare: 1, cache: e });
      expect(e.stats.hits).toBe(0);
      expect(loadScanCache(path.join(dir, 'missing.json'), 'salt').stats.hits).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // PERF-SMALL-1: a clean `--gate --list` read and parsed the whole cache to print 3 lines (5.2 s measured 17.12).
  it('no changed file: the same pick, and the cache is never found, read, written or pruned', () => {
    const files = repo();
    const calls = [];
    const io = {
      file: () => (calls.push('file'), '/fake/cache.json'),
      load: () => (calls.push('load'), scanCache(null, 'salt')),
      save: () => calls.push('save'),
      prune: () => calls.push('prune'),
    };
    for (const gate of [true, false]) {
      calls.length = 0;
      const before = () => {
        calls.push('before');
        return new Map();
      };
      const r = graphRun({ changed: [], files, before, gate, io });
      expect(calls).toEqual([]);
      expect(r.scanCounts).toBeNull();
      // the pick the run made before the early exit: selectTests with the cache over the same empty change
      const cached = pick([], files, { maxShare: gate ? 1 : undefined, gate, cache: scanCache(null, 'salt') });
      same(r.pick, cached);
      expect(r.pick.reason).toBe(cached.reason);
      expect(r.pick.total).toBe(cached.total);
    }
    // a change still uses the cache, once each
    calls.length = 0;
    const r = graphRun({ changed: [{ path: `${O}/lib/util.js`, status: 'M' }], files, gate: true, io });
    expect(calls).toEqual(['file', 'load', 'save', 'prune']);
    expect(r.scanCounts?.misses).toBeGreaterThan(0);
  });
});

// PICK-TRIM-1: the costly false links the logged picks (PICK-PRICE-1) showed, each cut with a control that a real link
// still picks. An added file in lib/ is a change every folder reader of the orchestrator folder can see.
describe('PICK-TRIM-1: the costly false links are cut, the real ones stay', () => {
  const added = [{ path: `${O}/lib/added.js`, status: 'A' }];
  const pickAdded = (extra) => names(pick(added, repo({ [`${O}/lib/added.js`]: '', ...extra }), { maxShare: 1 }));
  const HERE = 'const HERE = __dirname;\n';
  const repoList = "expect(fs.readdirSync(path.join(__dirname, '..'))).toContain('lib');\n";

  it('codeOnly blanks string and template text, keeps ${...} code and the length', () => {
    const src = "const a = 'readdirSync(x)'; const b = `${fs.readdirSync(d)} and readdirSync(y)`;";
    const out = codeOnly(src);
    expect(out).toHaveLength(src.length);
    expect(out).not.toMatch(/readdirSync\(x\)|readdirSync\(y\)/);
    expect(out).toContain('${fs.readdirSync(d)}');
  });

  it('code a test writes into a string (a child script, node -e) is not its own listing; a listing in its code is', () => {
    const child =
      HERE +
      "const ESM = \"const require = createRequire(import.meta.url); const GE = require(lib);\";\n" +
      "const CHECK = 'node -e \"const fs=require(\\'fs\\'),d=\\'data/w\\';console.log(fs.readdirSync(d))\"';\n" +
      'const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t"));\nconst file = GE.storeFile(dir);\n' +
      'expect(fs.readdirSync(GE.runDir(file))).toEqual([]);\n';
    expect(listsRepoFolders(child)).toBe(false);
    expect(listsRepoFolders(child + repoList)).toBe(true);
    const got = pickAdded({ [`${O}/__tests__/childScript.test.ts`]: child, [`${O}/__tests__/realList.test.ts`]: child + repoList });
    expect(got).not.toContain('childScript.test.ts');
    expect(got).toContain('realList.test.ts');
  });

  // cicd-RV52 (review PICK-TRIM-1, cut 5): X.f(arg) of an imported module has the kind of its argument, on its own
  // (not only inside a child script): a temp argument cuts the link, a repo argument keeps it.
  it("an imported module's call over a temp folder is temp; over the repo it keeps the link", () => {
    const own = "const GE = require('../lib/gateEvidence.js');\n";
    const temp = HERE + own + 'const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t"));\nconst file = GE.storeFile(dir);\nexpect(fs.readdirSync(GE.runDir(file))).toEqual([]);\n';
    const repoArg = HERE + own + "expect(fs.readdirSync(GE.runDir(path.join(__dirname, '..')))).toEqual([]);\n";
    expect(listsRepoFolders(temp)).toBe(false);
    const got = pickAdded({ [`${O}/__tests__/tempCall.test.ts`]: temp, [`${O}/__tests__/repoCall.test.ts`]: repoArg });
    expect(got).not.toContain('tempCall.test.ts');
    expect(got).toContain('repoCall.test.ts');
  });

  it('the parts of a fixture destructured from a call are temp; a call handed __dirname is not', () => {
    const fixture = HERE + "const { p, scratch } = setup(false);\nconst pkg = path.join(scratch, 'rev-A');\nexpect(fs.readdirSync(pkg)).toEqual([]);\n";
    const located = HERE + 'const { root } = locate(__dirname);\nexpect(fs.readdirSync(root)).toEqual([]);\n';
    expect(testListings(fixture)).toMatchObject({ repo: [], unknown: [], temp: 1 });
    expect(listsRepoFolders(located)).toBe(true);
    const got = pickAdded({ [`${O}/__tests__/fixtureParts.test.ts`]: fixture, [`${O}/__tests__/locatedParts.test.ts`]: located });
    expect(got).not.toContain('fixtureParts.test.ts');
    expect(got).toContain('locatedParts.test.ts');
  });

  it("a helper's parameter has the kind its callers hand it: a temp folder cuts the link, the repo keeps it", () => {
    const remover =
      HERE +
      'function removeNoFollow(p) {\n  for (const name of fs.readdirSync(p)) removeNoFollow(path.join(p, name));\n}\n' +
      "export function sweep({ root = os.tmpdir() } = {}) {\n  const full = path.join(root, 'x');\n  removeNoFollow(full);\n}\n";
    const walker = HERE + "function walk(dir) { return fs.readdirSync(dir); }\nexport const all = () => walk(path.join(__dirname, '..', '..'));\n";
    expect(testListings(remover)).toMatchObject({ repo: [], unknown: [] });
    expect(testListings(walker).repo).toEqual(['dir']);
    // exported, so other files may hand it any folder: cannot tell
    expect(testListings('export function walk(d) { return fs.readdirSync(d); }\nwalk(os.tmpdir());').unknown).toEqual(['d']);
    // a ROOT from the environment or the repo is the repo, not a fixture field
    expect(testListings("const ROOT = process.env.X ? path.resolve(process.env.X) : REPO;\nfs.readdirSync(path.join(ROOT, 'lib'));").repo).toHaveLength(1);
    const got = pickAdded({
      [`${O}/__tests__/helpers/remover.ts`]: remover,
      [`${O}/__tests__/helpers/walker.ts`]: walker,
      [`${O}/__tests__/usesRemover.test.ts`]: "import { sweep } from './helpers/remover';\n",
      [`${O}/__tests__/usesWalker.test.ts`]: "import { all } from './helpers/walker';\n",
    });
    expect(got).not.toContain('usesRemover.test.ts');
    expect(got).toContain('usesWalker.test.ts');
  });

  it('a change to the pick rules no longer reaches what loads only the code scanner; a scanner change reaches both', () => {
    const files = repo({
      'vitest.config.mjs': "export default defineConfig({ test: {\n  include: ['plugin/**/__tests__/**/*.test.{ts,mjs}', 'scripts/__tests__/**/*.test.mjs'],\n} });",
      'scripts/codeScanner.mjs': 'export function scanCode(text) { return text; }',
      'scripts/test-changed.mjs': "import { scanCode } from './codeScanner.mjs';\nexport function selectTests() { return scanCode(''); }",
      'scripts/__tests__/testChanged.test.mjs': "import { selectTests } from '../test-changed.mjs';",
      [`${O}/prepare-track.mjs`]:
        "const here = path.dirname(fileURLToPath(import.meta.url));\nspawnSync('git', ['status']);\nconst file = path.resolve(here, '..', '..', '..', 'scripts', 'codeScanner.mjs');",
      [`${O}/__tests__/prepareTrack.test.ts`]: "run(path.join(DIR, 'prepare-track.mjs'), ['T']);",
    });
    const rules = names(pick(['scripts/test-changed.mjs'], files, { maxShare: 1 }));
    expect(rules).toContain('testChanged.test.mjs');
    expect(rules).not.toContain('prepareTrack.test.ts');
    const scanner = names(pick(['scripts/codeScanner.mjs'], files, { maxShare: 1 }));
    expect(scanner).toEqual(expect.arrayContaining(['testChanged.test.mjs', 'prepareTrack.test.ts']));
  });

  it('the scanner keeps its exports on test-changed.mjs, and the context pack loads it from its own file', async () => {
    const SC = await import('../codeScanner.mjs');
    expect(scanCode).toBe(SC.scanCode);
    expect(lex).toBe(SC.lex);
    const prep = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin', 'scripts', 'orchestrator', 'prepare-track.mjs'), 'utf8');
    expect(prep).toMatch(/'scripts', 'codeScanner\.mjs'/);
    expect(prep).not.toMatch(/'test-changed\.mjs'/);
    const head = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'codeScanner.mjs'), 'utf8');
    expect(head).toMatch(/scripts\/codeScanner\.mjs: the code scanner of the Ravenseat test pick/);
  });
});

describe('PROC-GUARD-1: a raise-path change also picks the red-team files that import it, and the consistency tests', () => {
  const RT = 'tests/orchestrator/__tests__/redteam';
  const UP = '../../../../plugin/scripts/orchestrator';
  const GUARD = `${O}/lib/approvalAsk.js`;
  const RAISE = [`${O}/lib/approvalAsk.js`, `${O}/hook-*.mjs`];
  const CONS = { [`${O}/__tests__/readme.test.ts`]: 'the readme check' };
  const files = () =>
    repo({
      [GUARD]: "'use strict';\nconst U = require('./util.js');",
      [`${RT}/project.ts`]: 'export const project = () => {};',
      [`${RT}/a-heavy.test.ts`]: `import { project } from './project';\nconst A = require('${UP}/lib/approvalAsk.js');`,
      [`${RT}/b-light.test.ts`]: `const A = require('${UP}/lib/approvalAsk.js');`,
      [`${RT}/c-light.test.ts`]: `const A = require('${UP}/lib/approvalAsk.js');`,
      [`${RT}/d-util.test.ts`]: `const U = require('${UP}/lib/util.js');`,
      [`${RT}/e-light.test.ts`]: `const A = require('${UP}/lib/approvalAsk.js');`,
      [`${RT}/f-none.test.ts`]: `const O = require('${UP}/lib/other.js');`,
    });
  const changed = (...p) => p.map((x) => ({ path: x, status: 'M' }));

  it('a guard change picks the importing red-team files (guard importers first, light first, at most 3) and the consistency tests', () => {
    const r = unitOnlyPick({ changed: changed(GUARD, `${O}/lib/util.js`), files: files(), list: CONS, raise: RAISE });
    expect(REDTEAM_PICK_MAX).toBe(3);
    const red = r.tests.filter((t) => t.startsWith(RT));
    expect(red).toEqual([`${RT}/b-light.test.ts`, `${RT}/c-light.test.ts`, `${RT}/e-light.test.ts`]);
    expect(r.redteamCut).toEqual([`${RT}/a-heavy.test.ts`, `${RT}/d-util.test.ts`]);
    expect(r.why.get(`${RT}/b-light.test.ts`)).toBe(`red-team (raise path): imports ${GUARD}`);
    expect(r.tests).toContain(`${O}/__tests__/readme.test.ts`);
    expect(r.reason).toContain(`3 red-team (raise path ${GUARD})`);
  });

  it('a change off the raise list, or with the raise list off (null, the default), adds no red-team file', () => {
    const off = unitOnlyPick({ changed: changed(`${O}/lib/util.js`), files: files(), list: CONS, raise: RAISE });
    expect(off.tests.filter((t) => t.startsWith(RT))).toEqual([]);
    expect(off.redteamCut).toBeUndefined();
    const none = unitOnlyPick({ changed: changed(GUARD), files: files(), list: CONS });
    expect(none.tests.filter((t) => t.startsWith(RT))).toEqual([]);
    expect(none.reason).not.toContain('red-team');
  });

  it('a red-team file the change touched is the track own test, not one of the 3; a deleted guard file hits nothing', () => {
    const r = raiseRedteam({ changed: changed(GUARD, `${RT}/b-light.test.ts`), files: files(), raise: RAISE, isHeavy: (f) => f.includes('heavy') });
    // b-light changed itself: the 3 are the other guard importers (the heavy one last in the order, still within the cap)
    expect(r.tests).toEqual([`${RT}/a-heavy.test.ts`, `${RT}/c-light.test.ts`, `${RT}/e-light.test.ts`]);
    expect(r.cut).toEqual([]);
    expect(raiseRedteam({ changed: [{ path: GUARD, status: 'D' }], files: files(), raise: RAISE }).hits).toEqual([]);
  });

  it('the raise list is gates.raisePaths when a list, else protectedPaths, else the defaults (undefined)', () => {
    expect(raiseListOf({ gates: { raisePaths: ['a/'] }, protectedPaths: ['b/'] })).toEqual(['a/']);
    expect(raiseListOf({ gates: { raisePaths: null }, protectedPaths: ['b/'] })).toEqual(['b/']);
    expect(raiseListOf(null)).toBeUndefined();
    // the defaults cover the orchestrator folder, so a guard change hits with no config at all
    expect(raiseRedteam({ changed: changed(GUARD), files: files(), raise: undefined }).hits).toEqual([GUARD]);
  });

  it('reports the added time: the count, the measured estimate of the raised files, and the cut ones; nothing when none', () => {
    const f = files();
    const r = unitOnlyPick({ changed: changed(GUARD, `${O}/lib/util.js`), files: f, list: CONS, raise: RAISE });
    const raised = r.tests.filter((t) => t.startsWith(RT));
    const measured = new Map(raised.map((t) => [t, 7]));
    const line = raiseAddedLine(r, f, measured);
    expect(line).toBe(
      `test:changed: a raise-path change adds 3 red-team test files (about ${pickEstimates(raised, f, measured).measured} s); 2 more import it (the full gate and CI run them)`,
    );
    // no measured sample: the old rule prices them, and the line still names a number of seconds
    expect(raiseAddedLine(r, f)).toMatch(/^test:changed: a raise-path change adds 3 red-team test files \(about \d+(\.\d+)? s\); 2 more/);
    // within the cap: no cut clause
    const own = { tests: [`${RT}/b-light.test.ts`], why: new Map([[`${RT}/b-light.test.ts`, `red-team (raise path): imports ${GUARD}`]]) };
    expect(raiseAddedLine(own, f)).toMatch(/adds 1 red-team test files \(about [\d.]+ s\)$/);
    // a change off the raise list adds nothing: no line
    expect(raiseAddedLine(unitOnlyPick({ changed: changed(`${O}/lib/util.js`), files: f, list: CONS, raise: RAISE }), f)).toBe(null);
  });
});

describe('TEST-PICKER-SPEED-1: a reader whose folder or load can be told is picked only for what it reads', () => {
  const LIB = `const LIB = path.resolve(__dirname, '..');\n`;
  const T = `${O}/__tests__`;
  const all = (paths, extra) => pick(paths, repo(extra), { maxShare: 1 });

  it('a computed load with a literal file name depends on that file, not on every file', () => {
    const extra = {
      [`${T}/joined.test.ts`]: `${LIB}const U = require(path.join(LIB, 'lib', 'util.js'));`,
      [`${T}/templated.test.ts`]: `${LIB}const U = require(\`\${LIB}/lib/util.js\`);`,
      [`${T}/href.test.ts`]: `${LIB}const U = await import(pathToFileURL(path.join(LIB, 'lib', 'util.js')).href);`,
    };
    const mine = ['href.test.ts', 'joined.test.ts', 'templated.test.ts'];
    const other = all([`${O}/lib/other.js`], extra);
    for (const t of mine) expect(names(other)).not.toContain(t);
    expect(other.unknownReaders).toEqual([]);
    // never: the file it loads, or one that file loads, changes and the test is left out
    expect(names(all([`${O}/lib/util.js`], extra))).toEqual(expect.arrayContaining(mine));
    const deep = { ...extra, [`${O}/lib/util.js`]: "const D = require('./deep.js');", [`${O}/lib/deep.js`]: 'module.exports = {};' };
    expect(names(all([`${O}/lib/deep.js`], deep))).toEqual(expect.arrayContaining(mine));
  });

  it('a "stop at" marker never cuts a computed load with a literal file name', () => {
    const extra = { [`${T}/stopped.test.ts`]: `// test-pick: stop at util.js (a fixture name)\n${LIB}const U = require(path.join(LIB, 'lib', 'util.js'));` };
    expect(names(all([`${O}/lib/util.js`], extra))).toContain('stopped.test.ts');
  });

  it('one load that cannot be told keeps the test for every change', () => {
    const known = `${LIB}const U = require(path.join(LIB, 'lib', 'util.js'));\n`;
    const loads = {
      name: 'const X = require(file);',
      tail: "const X = require(path.join(LIB, 'lib', file));",
      part: 'const X = require(`${LIB}/lib/${name}util.js`);',
      up: 'const X = require(`${LIB}/lib/${name}`);',
      gone: "const X = require(path.join(LIB, 'lib', 'not-in-the-repo.js'));",
    };
    const extra = Object.fromEntries(Object.entries(loads).map(([n, l]) => [`${T}/${n}.test.ts`, known + l]));
    const r = all([`${O}/lib/other.js`], extra);
    expect(r.unknownReaders).toEqual(Object.keys(extra).sort());
  });

  it('a deleted file that a computed load names still picks the test', () => {
    const files = repo({ [`${T}/joined.test.ts`]: `${LIB}const U = require(path.join(LIB, 'lib', 'util.js'));` });
    files.delete(`${O}/lib/util.js`);
    expect(names(pick([{ path: `${O}/lib/util.js`, status: 'D' }], files, { maxShare: 1 }))).toContain('joined.test.ts');
  });

  it('a folder from a local function has the kind of what the function returns', () => {
    const temp = "const HERE = __dirname;\nconst temp = () => {\n  const f = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'x-')));\n  made.push(f);\n  return f;\n};\n";
    expect(testListings(`${temp}const d = temp();\nfs.readdirSync(d);`)).toMatchObject({ repo: [], unknown: [], temp: 1 });
    expect(testListings(`${temp}const lock = () => path.join(temp(), '.lock');\nfs.readdirSync(lock());`)).toMatchObject({ repo: [], unknown: [], temp: 1 });
    const kind = (body) => testListings(`${body}\nconst d = where();\nfs.readdirSync(d);`);
    expect(kind("function where() { return path.join(__dirname, '..'); }").repo).toHaveLength(1);
    expect(kind('const where = () => fs.realpathSync(ROOT);').repo).toHaveLength(1);
    // two returns: one of them the repo
    expect(kind("function where() {\n  if (x) return os.tmpdir();\n  return ROOT;\n}").repo).toHaveLength(1);
    // no return, a return of something unknown, and a parameter that has the function's name
    expect(kind('function where() { go(); }').unknown).toHaveLength(1);
    expect(kind('function where() { return pickOne(); }').unknown).toHaveLength(1);
    expect(testListings('const where = () => os.tmpdir();\nexport function f(where) { return fs.readdirSync(where()); }').unknown).toHaveLength(1);
  });

  // REVIEW-SMALL-PACK-1 (H12)
  it('a comment defines nothing: a const that is commented out does not hide the real one', () => {
    const at = (comment) => testListings(`const lib = path.join(ROOT, 'lib');\nit('b', () => {\n  ${comment}\n  expect(fs.readdirSync(lib)).toEqual([]);\n});`);
    for (const c of ['// const lib = fs.mkdtempSync(os.tmpdir());', '/* const lib = fs.mkdtempSync(os.tmpdir()); */', 'use(1); // const lib = os.tmpdir()'])
      expect(at(c), c).toMatchObject({ repo: ['lib'], temp: 0 });
    // the marks in a string, a template or a regular expression start no comment
    for (const v of ["'http://x'", '`http://x`', '/[/*]/.test(s)',"s.replace(/\\/\\/|[/*]/g, '')"]) {
      const l = testListings(`const u = ${v}; const dir = path.join(ROOT, 'lib'); /* x */ fs.readdirSync(dir);`);
      expect(l, v).toMatchObject({ repo: ['dir'], temp: 0 });
    }
  });

  it('a returned value that goes on in the next line cannot be told; one that ends there can', () => {
    const kind = (body) => testListings(`${body}\nconst d = where();\nfs.readdirSync(d);`);
    for (const body of [
      'function where(opts) {\n  return opts.dir\n    ? ROOT\n    : os.tmpdir();\n}',
      'function where() {\n  return x ? os.tmpdir()\n    : ROOT;\n}',
      'function where() {\n  return opts.dir ||\n    ROOT;\n}',
      'const where = () => opts.dir\n  ?? ROOT;',
    ])
      expect(kind(body), body).toMatchObject({ temp: 0, unknown: ['d'] });
    for (const body of ['function where() {\n  return os.tmpdir()\n}', 'function where() { return os.tmpdir() }', 'function where() {\n  return os.tmpdir() // a ? b\n}'])
      expect(kind(body), body).toMatchObject({ temp: 1, unknown: [], repo: [] });
  });

  it('a const in the same block as its use is that value, whatever the name is elsewhere in the file', () => {
    const elsewhere = "it('a', () => {\n  const d = path.join(ROOT, 'lib');\n  const e = pickOne();\n  use(d, e);\n});\n";
    const temp = 'const temp = () => {\n  const d = fs.mkdtempSync(os.tmpdir());\n  return d;\n};\n';
    const at = (body) => testListings(`${elsewhere}${temp}it('b', () => {\n${body}\n});`);
    expect(at('  const e = temp();\n  expect(fs.readdirSync(e)).toEqual([]);')).toMatchObject({ repo: [], unknown: [], temp: 1 });
    // the repo folder in its own block is still a repo read
    expect(at("  const e = path.join(ROOT, 'lib');\n  expect(fs.readdirSync(e)).toEqual([]);").repo).toEqual(['e']);
    // not that const: an arrow's or a loop's own name, a let, a const of another block
    expect(at('  const e = temp();\n  const all = names.map((e) => fs.readdirSync(e));').temp).toBe(0);
    expect(at('  const e = temp();\n  for (const e of names) fs.readdirSync(e);').temp).toBe(0);
    expect(at('  let e = temp();\n  e = pickOne();\n  fs.readdirSync(e);').temp).toBe(0);
    expect(at('  if (x) {\n    const e = temp();\n  }\n  fs.readdirSync(e);').temp).toBe(0);
  });

  it('an alias of a fixture object is that fixture;an alias of an unknown value is not', () => {
    const at = 'const HERE = __dirname;\n';
    expect(testListings(`${at}let bare;\nbare = project({});\nconst p = bare;\nfs.readdirSync(p.root);`)).toMatchObject({ repo: [], unknown: [], temp: 1 });
    expect(testListings(`${at}const p = bare;\nfs.readdirSync(p.root);`).temp).toBe(0);
  });

  it('in this repo batchMerge and reviewItemsFlow are no readers of every change; batchMerge still follows its library', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const listed = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    const files = new Map();
    for (const p of listed.split('\n').filter((x) => x && fs.existsSync(path.join(root, x)))) files.set(p, /\.(m?js|cjs|ts|json|html)$/.test(p) ? fs.readFileSync(path.join(root, p), 'utf8') : null);
    const cache = scanCache(null, 'test');
    const run = (p) => selectTests({ changed: [{ path: p, status: 'M' }], files, maxShare: 1, gate: true, cache });
    const one = run(`${O}/lib/noDialog.js`);
    expect(one.mode).toBe('some');
    // by the reason, so a real dependency one of them gets later does not make this red
    expect(one.unknownReaders.filter((t) => /\/(batchMerge|reviewItemsFlow)\.test\.ts$/.test(t))).toEqual([]);
    expect(names(run(`${O}/lib/batchMerge.js`))).toContain('batchMerge.test.ts');
  });

  it('ls-files in a test title runs nothing;in the test itself it does', () => {
    expect(testListings("it('found through git ls-files (x)', () => {});").lsFiles).toBe(false);
    expect(testListings("it('x', () => { git(['ls-files']); });").lsFiles).toBe(true);
  });
});

describe('TEST-PICKER-SPEED-1: an edited guard test (tests/guards) runs itself', () => {
  const G = 'tests/guards/gate-1.test.mjs';
  const files = (extra = {}) =>
    repo({
      [G]: "import test from 'node:test';",
      'tests/guards/gate-2.test.mjs': "import test from 'node:test';",
      [`${O}/__tests__/word.test.ts`]: "expect(kinds).toEqual(['guards', 'hooks']);",
      [`${O}/__tests__/lists.test.ts`]: "for (const f of fs.readdirSync(path.resolve(__dirname, '../../../../tests/guards'))) check(f);",
      ...extra,
    });

  it('the pick names the edited guard test, and no unrelated vitest file', () => {
    const r = pick([G], files());
    expect(r.guards).toEqual([G]);
    expect(names(r)).toEqual(['lists.test.ts']); // it reads the folder
  });

  it('a deleted guard test, a helper beside it and a lib change give no guard test', () => {
    const f = files({ 'tests/guards/helper.mjs': '' });
    expect(pick([{ path: 'tests/guards/gate-9.test.mjs', status: 'D' }, 'tests/guards/helper.mjs', `${O}/lib/other.js`], f, { maxShare: 1 }).guards).toEqual([]);
  });

  it('a FULL pick and a unit-only pick keep the edited guard test', () => {
    const full = pick([G, 'plugin/setup.mjs'], files());
    expect(full).toMatchObject({ mode: 'full', guards: [G] });
    const unit = unitOnlyPick({ changed: [{ path: G, status: 'M' }], files: files(), list: {} });
    expect(unit.guards).toEqual([G]);
  });

  it('the command runs a named guard test with node --test, and its red exit code is the run exit code', () => {
    const run = (...f) => spawnSync(process.execPath, [SCRIPT, '--files', ...f], { encoding: 'utf8', windowsHide: true, env: { ...process.env, RAVENSEAT_TEST_RUNS: 'off' } });
    const ok = run('tests/guards/gate-36.test.mjs');
    expect(ok.stdout).toContain('test:changed: 1 guard test(s) with node --test: tests/guards/gate-36.test.mjs');
    expect(ok.stdout).toMatch(/pass [1-9]/);
    expect(ok.status).toBe(0);
    expect(run('tests/guards/not-there.test.mjs').status).not.toBe(0);
  });
});
