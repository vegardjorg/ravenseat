// =============================================================
// testChangedUnitOnly.test.mjs: scripts/test-changed.mjs --unit-only (GL-6, unitOnlyPick) on a small fake repo.
//
// Locks: the pick is the changed test files (an e2e one too), the unit-pool files that import a changed file directly,
// and the consistency set; an e2e test that only depends on a changed source is never picked (no e2e fan-out).
// =============================================================
// The repo file names below are keys and texts of the fake repo: nothing loads or runs them (TSTL-2).
// test-pick: stop at util.js, other.js, util.test.ts, flow.test.ts, cli.test.ts, rule.test.mjs (fake repo names)
import { describe, expect, it } from 'vitest';
import { BOARD_SCRIPT, boardReaders, unitOnlyPick } from '../test-changed.mjs';
import { codeOnly, ENV_WRITE, isUnitFile } from '../test-pools.mjs';
import { codeOnly as ruleCodeOnly } from '../../eslint-rules/no-spawn-in-unit-tests.mjs';

const LIB = 'plugin/scripts/orchestrator/lib';
const UNIT = 'tests/orchestrator/lib/__tests__';
const E2E = 'tests/orchestrator/__tests__';
const CONSIST = { [`${UNIT}/settingsRegistry.test.ts`]: 'the settings registry' };

function repo() {
  return new Map([
    [`${LIB}/util.js`, 'module.exports = {};\n'],
    [`${LIB}/other.js`, "require('./util.js');\n"],
    // unit pool: imports util.js directly
    [`${UNIT}/util.test.ts`, "import { it } from 'vitest';\nconst U = require('../../../../plugin/scripts/orchestrator/lib/util.js');\n"],
    // unit pool: imports other.js only (util.js is one edge further)
    [`${UNIT}/other.test.ts`, "import { it } from 'vitest';\nconst O = require('../../../../plugin/scripts/orchestrator/lib/other.js');\n"],
    // e2e: imports util.js directly, but starts a process
    [`${E2E}/flow.test.ts`, "import { spawnSync } from 'node:child_process';\nconst U = require('../../../plugin/scripts/orchestrator/lib/util.js');\n"],
    [`${E2E}/cli.test.ts`, "import { spawnSync } from 'node:child_process';\n"],
    [`${UNIT}/settingsRegistry.test.ts`, "import { it } from 'vitest';\n"],
  ]);
}

describe('unitOnlyPick', () => {
  it('a source change picks its direct unit neighbor and the consistency set, no e2e file', () => {
    const files = repo();
    expect(isUnitFile(`${UNIT}/util.test.ts`, files.get(`${UNIT}/util.test.ts`))).toBe(true);
    expect(isUnitFile(`${E2E}/flow.test.ts`, files.get(`${E2E}/flow.test.ts`))).toBe(false);
    const pick = unitOnlyPick({ changed: [{ path: `${LIB}/util.js`, status: 'M' }], files, list: CONSIST });
    expect(pick.tests).toEqual([`${UNIT}/settingsRegistry.test.ts`, `${UNIT}/util.test.ts`]);
    expect(pick.tests.some((t) => t.startsWith(`${E2E}/`))).toBe(false);
    expect(pick.mode).toBe('some');
    expect(pick.reason).toMatch(/^--unit-only: 0 changed, 1 unit neighbors, 1 consistency/);
  });

  it('a changed e2e test file runs too, and a deleted one does not', () => {
    const pick = unitOnlyPick({
      changed: [{ path: `${E2E}/cli.test.ts`, status: 'M' }, { path: `${E2E}/gone.test.ts`, status: 'D' }],
      files: repo(),
      list: CONSIST,
    });
    expect(pick.tests).toEqual([`${E2E}/cli.test.ts`, `${UNIT}/settingsRegistry.test.ts`]);
    expect(pick.why.get(`${E2E}/cli.test.ts`)).toBe('changed');
  });

  it('a deleted source file still picks the unit tests that import it (FIX-RERUN-1)', () => {
    const files = repo();
    files.delete(`${LIB}/util.js`);
    const pick = unitOnlyPick({ changed: [{ path: `${LIB}/util.js`, status: 'D' }], files, list: CONSIST });
    expect(pick.tests).toEqual([`${UNIT}/settingsRegistry.test.ts`, `${UNIT}/util.test.ts`]);
    expect(pick.why.get(`${UNIT}/util.test.ts`)).toBe(`unit neighbor: imports ${LIB}/util.js`);
    expect(pick.tests).not.toContain(`${LIB}/util.js`);
  });
});

// TEST-CONSOLIDATE-1: a board script is loaded as text (readFileSync + new Function), never imported, so the import
// scan alone missed its tests (test audit 18.12: the Statistics layer 1 tests, now in queueBoardStatsUnit.test.ts, went red on main after a
// statistics.js change).
describe('unitOnlyPick: board scripts read as text (boardReaders)', () => {
  const BOARD = 'plugin/scripts/orchestrator/queue-board/board';
  const STATS = `${BOARD}/statistics.js`;
  const reads = (...parts) =>
    `import { it } from 'vitest';\nimport { readFileSync } from 'fs';\nconst source = readFileSync(join(__dirname, '..', '..', '..', '..', ${parts.map((x) => `'${x}'`).join(', ')}), 'utf8');\n`;
  function boardRepo() {
    const files = repo();
    files.set(STATS, 'function statTabs() {}\n');
    files.set(`${BOARD}/top.js`, 'function topBar() {}\n');
    files.set(`${UNIT}/stats.test.ts`, reads('plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'statistics.js'));
    files.set(`${UNIT}/statsPath.test.ts`, reads('plugin/scripts/orchestrator/queue-board/board/statistics.js'));
    files.set(`${UNIT}/top.test.ts`, reads('plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'top.js'));
    // names a statistics.js somewhere else (no board folder): not a board reader
    files.set(`${UNIT}/otherStats.test.ts`, reads('plugin', 'lib', 'statistics.js'));
    // names it only in a comment: not a reader
    files.set(`${UNIT}/comment.test.ts`, "import { it } from 'vitest';\n// see board/statistics.js\n");
    // an e2e test that reads it: out of the unit-only pick, as every e2e file is
    files.set(`${E2E}/statsE2e.test.ts`, `import { spawnSync } from 'node:child_process';\n${reads('plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'statistics.js')}`);
    return files;
  }

  it('a change to board/statistics.js picks the unit tests that read it, and only those', () => {
    const files = boardRepo();
    const pick = unitOnlyPick({ changed: [{ path: STATS, status: 'M' }], files, list: CONSIST });
    expect(pick.tests).toEqual([`${UNIT}/settingsRegistry.test.ts`, `${UNIT}/stats.test.ts`, `${UNIT}/statsPath.test.ts`]);
    expect(pick.why.get(`${UNIT}/stats.test.ts`)).toBe(`unit neighbor: reads ${STATS}`);
    expect(pick.reason).toMatch(/^--unit-only: 0 changed, 2 unit neighbors, 1 consistency/);
  });

  // FIX-REVIEW-1812B-1: a test that loads every board script through boardClient.ts never names one.
  it('a change to board/statistics.js picks the unit tests that load every board script through boardClient.ts', () => {
    const files = boardRepo();
    files.set(`${UNIT}/boardClient.ts`, "import { readFileSync } from 'fs';\nexport const CLIENT = 'x';\nexport const boardScripts = () => [];\n");
    files.set(`${UNIT}/allScripts.test.ts`, "import { it } from 'vitest';\nimport { CLIENT, boardScripts } from './boardClient';\n");
    files.set(`${UNIT}/inComment.test.ts`, "import { it } from 'vitest';\n// as ./boardClient does\n");
    files.set(`${E2E}/mounted.test.ts`, "import { spawnSync } from 'node:child_process';\nimport { boardScripts } from '../lib/__tests__/boardClient';\n");
    for (const status of ['M', 'D']) {
      if (status === 'D') files.delete(STATS);
      const pick = unitOnlyPick({ changed: [{ path: STATS, status }], files, list: CONSIST });
      expect(pick.tests, status).toEqual([`${UNIT}/allScripts.test.ts`, `${UNIT}/settingsRegistry.test.ts`, `${UNIT}/stats.test.ts`, `${UNIT}/statsPath.test.ts`]);
      expect(pick.why.get(`${UNIT}/allScripts.test.ts`)).toBe(`unit neighbor: reads ${STATS}`);
    }
    // A change outside the board's scripts picks none of them.
    expect(boardReaders([{ path: `${LIB}/util.js`, status: 'M' }], files).size).toBe(0);
  });

  it('boardReaders maps each reader to the changed script it reads, a deleted one too; a non-board file maps nothing', () => {
    const files = boardRepo();
    const both = boardReaders([{ path: STATS, status: 'M' }, { path: `${BOARD}/top.js`, status: 'M' }], files);
    expect([...both].sort()).toEqual([
      [`${UNIT}/stats.test.ts`, STATS],
      [`${UNIT}/statsPath.test.ts`, STATS],
      [`${UNIT}/top.test.ts`, `${BOARD}/top.js`],
    ]);
    expect([...boardReaders([{ path: STATS, status: 'D' }], files).keys()].sort()).toEqual([`${UNIT}/stats.test.ts`, `${UNIT}/statsPath.test.ts`]);
    expect(boardReaders([{ path: `${LIB}/util.js`, status: 'M' }], files).size).toBe(0);
    expect(BOARD_SCRIPT.test(STATS)).toBe(true);
    expect(BOARD_SCRIPT.test(`${BOARD}/sub/x.js`)).toBe(false);
  });
});

// cicd-RV4 (TEST-LEVEL-3 review): ENV_WRITE. The texts are built from ENV so that this file's own text has no
// env write and stays in the unit pool.
describe('ENV_WRITE: a direct process env write keeps a scripts/__tests__ file out of the unit pool', () => {
  const ENV = ['process', 'env'].join('.');
  const SCRIPT = 'scripts/__tests__/x.test.mjs';

  it.each([
    `${ENV}.X = 1;`,
    `${ENV}.X ||= '1';`,
    `${ENV}.X ??= '1';`,
    `${ENV}.X &&= '1';`,
    `${ENV}['X'] = '1';`,
    `${ENV}[key]='1';`,
    `delete ${ENV}.X;`,
    `delete ${ENV}['X'];`,
    `Object.assign(${ENV}, { X: '1' });`,
  ])('a write: %s', (text) => {
    expect(ENV_WRITE.test(text)).toBe(true);
    expect(isUnitFile(SCRIPT, text)).toBe(false);
  });

  it.each([
    `if (${ENV}.X === 1) {}`,
    `if (${ENV}.X == '1') {}`,
    `const copy = { ...${ENV} };`,
    `const v = ${ENV}.X ?? 'd';`,
    `run({ env: { ...${ENV}, X: '1' } });`,
  ])('a read or a copy: %s', (text) => {
    expect(ENV_WRITE.test(text)).toBe(false);
    expect(isUnitFile(SCRIPT, text)).toBe(true);
  });

  it('a lib test keeps its P2 rule: an env write there does not move it out of the unit pool', () => {
    expect(isUnitFile('tests/orchestrator/lib/__tests__/x.test.ts', `${ENV}.X = 1;`)).toBe(true);
  });

  it('an env write only in a comment or a string keeps a scripts/__tests__ file in the unit pool (TESTRAM-2)', () => {
    expect(isUnitFile(SCRIPT, `// ${ENV}.X = 1;\nconst t = '${ENV}.X = 1;';\n`)).toBe(true);
  });
});

// TESTRAM-2: UNIT_SIGNS counts real use only (TC-0), never a word in a comment or a string. The sign words are built
// from parts, so that this file's own text names none of them.
describe('isUnitFile: a sign only in a comment or a string is no sign', () => {
  const LIBT = 'tests/orchestrator/lib/__tests__/x.test.ts';
  const SP = ['sp', 'awn'].join('');
  const CP = ['child', 'process'].join('_');
  const DOM = ['js', 'dom'].join('');
  const HELP = ['help', 'ers'].join('');
  const unit = (text) => isUnitFile(LIBT, `import { it } from 'vitest';\n${text}\n`);

  it.each([
    `// runs ${SP}('git') in the real CLI`,
    `/* ${SP}Sync( and node:${CP} */`,
    `const why = 'the CLI calls ${SP}(';`,
    `const why = "imports 'node:${CP}'";`,
    `const t = \`a ${SP}( in a template\`;`,
    `expect(src).toMatch(/${SP}\\(/);`,
    `const src = "import { x } from 'node:${CP}'";`,
  ])('unit: %s', (text) => {
    expect(unit(text)).toBe(true);
  });

  it.each([
    `${SP}(process.execPath, ['-v']);`,
    `const r = ${SP}Sync('git', ['status']);`,
    `import { ${SP}Sync } from 'node:${CP}';`,
    `import cp from "${CP}";`,
    `const cp = require('node:${CP}');`,
    `const cp = await import('node:${CP}');`,
    `import { lab } from '../${HELP}/lab.js';`,
    `/** @vitest-environment ${DOM} */`,
    `import { JSDOM } from '${DOM}';`,
    `const t = \`\${${SP}('x')}\`;`,
    // TESTRAM-2 review security L1: an indirect specifier is a sign as on the raw text.
    `const cp = createRequire(import.meta.url)('node:${CP}');`,
    `const r = createRequire(import.meta.url);\nconst cp = r('${CP}');`,
    `const name = 'node:${CP}';\nconst cp = await import(name);`,
    // TESTRAM-2 review tests L1: hard parses. A regex literal holding a quote, then a real start.
    `const q = /'/;\n${SP}('x');`,
    `if (/["']/.test(s)) ${SP}Sync('git');`,
    `const half = a / 2; const r = ${SP}('x'); const b = c / d;`,
    `const t = \`\${'\`'}\`; ${SP}('x');`,
  ])('not unit: %s', (text) => {
    expect(unit(text)).toBe(false);
  });

  it.each([
    `const q = /'/;\nconst why = '${SP}(';`,
    `const half = a / 2; const why = "a ${SP}( word"; const b = c / d;`,
  ])('unit after a hard parse: %s', (text) => {
    expect(unit(text)).toBe(true);
  });
});

// TESTRAM-2 review tests L1: scripts/test-pools.mjs codeOnly is a copy of eslint-rules/no-spawn-in-unit-tests.mjs
// codeOnly plus the kept specifiers; on text with no specifier string the two scans give the same code.
describe('codeOnly: the pool scan and the lint rule scan agree', () => {
  const SP = ['sp', 'awn'].join('');
  it.each([
    `// a ${SP}( note\nconst a = 1;`,
    `/* block */ const s = 'x ${SP}(' + "y";`,
    `const t = \`a \${b + \`c \${d}\`} e\`; ${SP}('z');`,
    `const r = /a\\/b['"]/g; const half = x / 2;`,
    `if (a) { const o = { k: '}' }; } ${SP}Sync("q")`,
  ])('%s', (text) => {
    expect(codeOnly(text)).toBe(ruleCodeOnly(text));
  });

  it('they differ only on a kept specifier', () => {
    const text = `import x from 'vitest';\nconst y = 'vitest';`;
    expect(codeOnly(text)).toContain(`'vitest'`);
    expect(ruleCodeOnly(text)).not.toContain(`'vitest'`);
    expect(codeOnly(text).replace(`'vitest'`, `''`)).toBe(ruleCodeOnly(text));
  });
});
