// =============================================================
// testChangedUnitOnly.test.mjs: scripts/test-changed.mjs --unit-only (GL-6, unitOnlyPick) on a small fake repo.
//
// Locks: the pick is the changed test files (an e2e one too), the unit-pool files that import a changed file directly,
// and the consistency set; an e2e test that only depends on a changed source is never picked (no e2e fan-out).
// =============================================================
// The repo file names below are keys and texts of the fake repo: nothing loads or runs them (TSTL-2).
// test-pick: stop at util.js, other.js, util.test.ts, flow.test.ts, cli.test.ts, rule.test.mjs (fake repo names)
import { describe, expect, it } from 'vitest';
import { unitOnlyPick } from '../test-changed.mjs';
import { ENV_WRITE, isUnitFile } from '../test-pools.mjs';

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
});
