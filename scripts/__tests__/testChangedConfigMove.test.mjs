// =============================================================
// testChangedConfigMove.test.mjs: scripts/test-changed.mjs selectTests on a vitest.config.mjs or scripts/test-pools.mjs
// change that only moves test files between the unit and e2e pools, and on a version-only package.json change
// (TC-CONFIG-1, PL-FINDING-116).
//
// Locks: a pool move picks the moved files plus the consistency tests and names them in the reason (A1, A4); any other
// config change (setupFiles, environment, pool options, the include globs) stays FULL with its reason (A2); a pool rule
// that loads, reads or runs anything, or changes a value the config uses outside the unit list, stays FULL (A3); a
// version-only package.json or package-lock.json change picks nothing extra (A5).
// =============================================================
// The repo file names below are keys and texts of a fake repo: nothing loads or runs them (TSTL-2).
// test-pick: stop at u1.test.ts, e1.test.ts, p1.test.mjs, p2.test.mjs, p3.test.mjs, s1.test.mjs, lib.js, lib.test.ts, picker.mjs, picker.test.ts, pools.test.ts (fake repo names)
import { describe, expect, it } from 'vitest';
import { CONSISTENCY_TESTS, poolRules, selectTests, versionOnlyChange } from '../test-changed.mjs';

const CONSIST = Object.keys(CONSISTENCY_TESTS);
const CFG = 'vitest.config.mjs';
const POOLS = 'scripts/test-pools.mjs';

/** A config in the repo's form: the unit list built from the pool rule's folders, the e2e project excluding it. */
function config({ dirs = 'LIB_TESTS, RULE_TESTS', names = 'isUnitFile, LIB_TESTS, RULE_TESTS', setup = 'tests/setup.mjs', env = 'node', pool = 'threads', unitExtra = '', e2eGlob = 'scripts/__tests__/**/*.test.{ts,mjs}' } = {}) {
  return [
    '// the fake config',
    "import fs from 'node:fs';",
    `import { ${names} } from './scripts/test-pools.mjs';`,
    'function testFilesIn(dir, test = () => true) {',
    "  return fs.readdirSync(dir).filter((f) => /\\.test\\.(ts|mjs)$/.test(f)).filter((f) => test(f, fs.readFileSync(f, 'utf8'))).map((f) => `${dir}/${f}`);",
    '}',
    `const UNIT_FILES = [${dirs}].flatMap((dir) => testFilesIn(dir, (f, text) => isUnitFile(\`\${dir}/\${f}\`, text)));`,
    'const E2E_CONCURRENT = [LIB_TESTS].flatMap((dir) => testFilesIn(dir, () => false));',
    'export default defineConfig({ test: {',
    `  setupFiles: ['${setup}'],`,
    '  projects: [',
    `    { extends: true, test: { name: 'e2e', environment: '${env}', include: ['tests/**/__tests__/**/*.test.{ts,mjs}', '${e2eGlob}'], exclude: [...UNIT_FILES${unitExtra}, ...E2E_CONCURRENT] } },`,
    `    { extends: true, test: { name: 'unit', include: [...UNIT_FILES${unitExtra}], pool: '${pool}', isolate: false, testTimeout: 5000 } },`,
    '  ],',
    '} });',
  ].join('\n');
}

const POOLS_OLD = [
  '// the fake pool rule',
  "export const LIB_TESTS = 'tests/lib/__tests__';",
  "export const RULE_TESTS = 'eslint-rules';",
  'export const UNIT_SIGNS = /SPAWNS/;',
  'const TEST_FILE = /^[^/]+\\.test\\.(ts|mjs)$/;',
  'export function isUnitFile(file, text) {',
  '  const p = String(file);',
  '  if (p.startsWith(`${LIB_TESTS}/`) && TEST_FILE.test(p.slice(LIB_TESTS.length + 1))) return !UNIT_SIGNS.test(text);',
  '  return false;',
  '}',
].join('\n');

// TEST-LEVEL-3's shape: a new folder in the rule, a folder list for the config, and a helper in the rule's body
const POOLS_NEW = [
  '// the fake pool rule, with the script tests',
  "export const LIB_TESTS = 'tests/lib/__tests__';",
  "export const SCRIPT_TESTS = 'scripts/__tests__';",
  "export const RULE_TESTS = 'eslint-rules';",
  'export const SIGN_DIRS = [LIB_TESTS, SCRIPT_TESTS];',
  'export const UNIT_SIGNS = /SPAWNS/;',
  'const TEST_FILE = /^[^/]+\\.test\\.(ts|mjs)$/;',
  'const inDir = (p, dir) => p.startsWith(`${dir}/`) && TEST_FILE.test(p.slice(dir.length + 1));',
  'export function isUnitFile(file, text) {',
  '  const p = String(file);',
  '  if (inDir(p, LIB_TESTS) || inDir(p, SCRIPT_TESTS)) return !UNIT_SIGNS.test(text);',
  '  return false;',
  '}',
].join('\n');

const NEW_CFG = config({ dirs: '...SIGN_DIRS, RULE_TESTS', names: 'isUnitFile, LIB_TESTS, RULE_TESTS, SIGN_DIRS' });

function repo({ cfg = NEW_CFG, pools = POOLS_NEW, extra = {} } = {}) {
  const files = {
    [CFG]: cfg,
    [POOLS]: pools,
    'tests/setup.mjs': '',
    'package.json': '{ "name": "x", "version": "1.1.0" }',
    'scripts/lib.js': 'module.exports = {};\n',
    'tests/lib/__tests__/u1.test.ts': "import { it } from 'vitest';\n",
    'tests/lib/__tests__/e1.test.ts': "import { it } from 'vitest';\n// SPAWNS\n",
    'tests/lib/__tests__/lib.test.ts': "import L from '../../../scripts/lib.js';\n",
    'scripts/__tests__/p1.test.mjs': "import { it } from 'vitest';\n",
    'scripts/__tests__/p2.test.mjs': "import { it } from 'vitest';\n",
    'scripts/__tests__/p3.test.mjs': "import { it } from 'vitest';\n",
    'scripts/__tests__/s1.test.mjs': "import { it } from 'vitest';\n// SPAWNS\n",
    ...Object.fromEntries(CONSIST.map((p) => [p, "import { it } from 'vitest';\n"])),
    ...extra,
  };
  return new Map(Object.entries(files));
}

const pick = (paths, { files = repo(), before = {} } = {}) =>
  selectTests({ changed: paths.map((p) => ({ path: p, status: 'M' })), files, before: new Map(Object.entries(before)), maxShare: 1 });
const MOVED = ['scripts/__tests__/p1.test.mjs', 'scripts/__tests__/p2.test.mjs', 'scripts/__tests__/p3.test.mjs'];

describe('TC-CONFIG-1 A1/A4: a change that only moves test files between unit and e2e', () => {
  it("TEST-LEVEL-3's shape (config and pool rule) picks the 3 moved files plus the consistency tests, not FULL", () => {
    const r = pick([CFG, POOLS], { before: { [CFG]: config(), [POOLS]: POOLS_OLD } });
    expect(r.mode).toBe('some');
    expect(r.tests).toEqual([...MOVED, ...CONSIST].sort());
    for (const m of MOVED) expect(r.why.get(m)).toMatch(/unit and e2e/);
  });

  it('the reason line names the moved files (A4)', () => {
    const r = pick([CFG, POOLS], { before: { [CFG]: config(), [POOLS]: POOLS_OLD } });
    for (const m of MOVED) expect(r.reason).toContain(m.slice(m.lastIndexOf('/') + 1));
    expect(r.reason).toMatch(/unit and e2e/);
  });

  it("the pool rule's change reaches the tests that load it directly, not the tests of a source that loads it", () => {
    const extra = {
      'scripts/picker.mjs': "import { isUnitFile } from './test-pools.mjs';\n",
      'tests/lib/__tests__/picker.test.ts': "import P from '../../../scripts/picker.mjs';\n// SPAWNS\n",
      'tests/other/__tests__/pools.test.ts': "import { isUnitFile } from '../../../scripts/test-pools.mjs';\n",
    };
    const r = pick([CFG, POOLS], { files: repo({ extra }), before: { [CFG]: config(), [POOLS]: POOLS_OLD } });
    expect(r.tests).toContain('tests/other/__tests__/pools.test.ts');
    expect(r.why.get('tests/other/__tests__/pools.test.ts')).toMatch(/directly/);
    expect(r.tests).not.toContain('tests/lib/__tests__/picker.test.ts');
  });

  it('a literal test path added to the unit list and the e2e exclude picks that file', () => {
    const before = { [CFG]: config() };
    const cfg = config({ unitExtra: ", 'scripts/__tests__/p2.test.mjs'" });
    const r = pick([CFG], { files: repo({ cfg, pools: POOLS_OLD }), before });
    expect(r.mode).toBe('some');
    expect(r.tests).toEqual(['scripts/__tests__/p2.test.mjs', ...CONSIST].sort());
  });

  it('a comment-only config change moves nothing and runs the consistency tests', () => {
    const r = pick([CFG], { files: repo({ cfg: `${config()}\n// a note`, pools: POOLS_OLD }), before: { [CFG]: config() } });
    expect(r.mode).toBe('some');
    expect(r.tests).toEqual([...CONSIST].sort());
  });

  it('the rest of the change is still picked by the graph', () => {
    const r = pick([CFG, POOLS, 'scripts/lib.js'], { before: { [CFG]: config(), [POOLS]: POOLS_OLD } });
    expect(r.tests).toContain('tests/lib/__tests__/lib.test.ts');
    expect(r.tests).toEqual(expect.arrayContaining(MOVED));
  });

  it('without the old text (no git, or a caller that gives none) the config stays FULL as before', () => {
    expect(pick([CFG]).mode).toBe('full');
  });

  it('hotfix 13.12 P1-9 (red first): the pool rule without its old text is FULL too, never a graph pick', () => {
    const r = pick([POOLS]);
    expect(r.mode).toBe('full');
    expect(r.reason).toMatch(/test-pools\.mjs/);
  });

  it('hotfix 13.12 P1-9 (red first): a literal test path outside the pool include/exclude lists stays FULL', () => {
    const cfg = config({ setup: "tests/setup.mjs', 'scripts/__tests__/p2.test.mjs" });
    const r = pick([CFG], { files: repo({ cfg, pools: POOLS_OLD }), before: { [CFG]: config() } });
    expect(r.mode).toBe('full');
    expect(r.reason).toMatch(/changed beyond the unit\/e2e file lists/);
  });
});

describe('TC-CONFIG-1 A2: any other config change stays FULL with its reason', () => {
  const cases = {
    setupFiles: { setup: 'tests/other-setup.mjs' },
    environment: { env: 'jsdom' },
    'a pool option': { pool: 'forks' },
    'the e2e include globs': { e2eGlob: 'bench/**/*.test.mjs' },
  };
  for (const [what, opts] of Object.entries(cases)) {
    it(`${what}`, () => {
      const cfg = config(opts);
      const r = pick([CFG], { files: repo({ cfg, pools: POOLS_OLD }), before: { [CFG]: config() } });
      expect(r.mode).toBe('full');
      expect(r.reason).toMatch(/vitest\.config\.mjs changed beyond the unit\/e2e file lists/);
    });
  }

  it('a timeout number changed', () => {
    const cfg = config().replace('testTimeout: 5000', 'testTimeout: 9000');
    const r = pick([CFG], { files: repo({ cfg, pools: POOLS_OLD }), before: { [CFG]: config() } });
    expect(r.mode).toBe('full');
  });
});

describe('TC-CONFIG-1 A3: a pool rule change beyond the file sets stays FULL', () => {
  const run = (pools) => pick([POOLS], { files: repo({ cfg: config(), pools }), before: { [POOLS]: POOLS_OLD } });

  it('the rule loads a module', () => {
    const r = run(`import fs from 'node:fs';\n${POOLS_OLD}`);
    expect(r.mode).toBe('full');
    expect(r.reason).toContain(POOLS);
  });

  it('the rule reads the environment', () => {
    const r = run(POOLS_OLD.replace('return false;', 'return process.env.X === "1";'));
    expect(r.mode).toBe('full');
    expect(r.reason).toContain('process');
  });

  it('the rule has a top-level statement that is not a declaration', () => {
    const r = run(`${POOLS_OLD}\nisUnitFile('a', 'b');`);
    expect(r.mode).toBe('full');
    expect(r.reason).toMatch(/not a const or function declaration/);
  });

  it('a value the config uses outside the unit list changed (LIB_TESTS feeds E2E_CONCURRENT)', () => {
    const r = run(POOLS_OLD.replace("'tests/lib/__tests__'", "'tests/lib2/__tests__'"));
    expect(r.mode).toBe('full');
    expect(r.reason).toContain('LIB_TESTS');
  });

  it('a rule change inside isUnitFile alone picks the files it moves', () => {
    const r = run(POOLS_OLD.replace('return !UNIT_SIGNS.test(text);', "return !UNIT_SIGNS.test(text) && !p.endsWith('u1.test.ts');"));
    expect(r.mode).toBe('some');
    expect(r.tests).toEqual(['tests/lib/__tests__/u1.test.ts', ...CONSIST].sort());
  });

  it('poolRules gives the values of a pure rule', () => {
    const r = poolRules(POOLS_NEW);
    expect(r.reason).toBeUndefined();
    expect(r.values.SIGN_DIRS).toEqual(['tests/lib/__tests__', 'scripts/__tests__']);
    expect(r.values.isUnitFile('scripts/__tests__/x.test.mjs', '')).toBe(true);
  });
});

describe('TC-CONFIG-1 A5 (PL-FINDING-116): a version-only package.json or package-lock.json change', () => {
  const PKG_OLD = '{ "name": "x", "version": "1.0.0", "scripts": { "test": "vitest" } }';
  const PKG_NEW = '{ "name": "x", "version": "1.1.0", "scripts": { "test": "vitest" } }';
  const LOCK_OLD = '{ "name": "x", "version": "1.0.0", "lockfileVersion": 3, "packages": { "": { "name": "x", "version": "1.0.0" } } }';
  const LOCK_NEW = '{ "name": "x", "version": "1.1.0", "lockfileVersion": 3, "packages": { "": { "name": "x", "version": "1.1.0" } } }';
  const files = repo({ extra: { 'package.json': PKG_NEW, 'package-lock.json': LOCK_NEW } });

  it('is not FULL and picks nothing extra', () => {
    const r = pick(['package.json', 'package-lock.json'], { files, before: { 'package.json': PKG_OLD, 'package-lock.json': LOCK_OLD } });
    expect(r.mode).toBe('none');
    expect(r.reason).toMatch(/only the version/);
  });

  it('beside another change gives that change its own pick', () => {
    const r = pick(['package.json', 'scripts/lib.js'], { files, before: { 'package.json': PKG_OLD } });
    expect(r.mode).toBe('some');
    expect(r.tests).toEqual(['tests/lib/__tests__/lib.test.ts']);
  });

  it('a change beyond the version stays FULL', () => {
    const r = pick(['package.json'], { files, before: { 'package.json': PKG_OLD.replace('"vitest"', '"vitest run"') } });
    expect(r.mode).toBe('full');
  });

  it('versionOnlyChange reads both files', () => {
    expect(versionOnlyChange('package.json', PKG_OLD, PKG_NEW)).toBe(true);
    expect(versionOnlyChange('package-lock.json', LOCK_OLD, LOCK_NEW)).toBe(true);
    expect(versionOnlyChange('package-lock.json', LOCK_OLD, LOCK_NEW.replace('"lockfileVersion": 3', '"lockfileVersion": 2'))).toBe(false);
    expect(versionOnlyChange('package.json', 'not json', PKG_NEW)).toBe(false);
  });
});
