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
import { isUnitFile } from '../test-pools.mjs';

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
});
