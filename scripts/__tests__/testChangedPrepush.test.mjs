// =============================================================
// testChangedPrepush.test.mjs: the --prepush pick of scripts/test-changed.mjs (PREPUSH-1) on a small fake repo (no git,
// no disk, no process).
//
// Why (owner 15.12): the local full gate leaves out the heavy E2E files (slow-e2e.json, median 45 s or more) and the
// heavy red-team files, and two pushes went red in CI on exactly such files (queueCloudTracks-collect.test.ts on the slow
// list, redteam:all). --prepush picks those files when the unpushed batch touches them directly, and nothing else.
// =============================================================
// The repo file names below are keys and texts of the fake repo: nothing loads or runs them.
// test-pick: stop at cloud.js, other.js, project.ts, merge.js (fake repo names)
import { describe, expect, it } from 'vitest';
import { HEAVY_E2E_SEC, prepushArgs, prepushPick, PREPUSH_BASE, redteamScriptNames, unitOnlyPick, withoutRedteam } from '../test-changed.mjs';

const LIB = 'plugin/scripts/orchestrator/lib';
const SLOW_E2E = 'tests/orchestrator/lib/__tests__/queueCloudTracks-collect.test.ts';
const LIGHT_SLOW = 'tests/orchestrator/lib/__tests__/lightSlow.test.ts';
const OTHER_SLOW = 'tests/orchestrator/__tests__/otherSlow.test.ts';
const PLAIN = 'tests/orchestrator/lib/__tests__/cloud.test.ts';
const RT = 'tests/orchestrator/__tests__/redteam';
const RED_HEAVY = `${RT}/rt40-merge.test.ts`;
const RED_LISTED = `${RT}/rt18-push-hook.test.ts`;
const RED_OTHER = `${RT}/rt41-other.test.ts`;

// A process call in the fake slow test, so the pools read it as e2e; built at run time so this file stays a unit file.
const E2E_SIGN = ['spawn', 'Sync', '(x);\n'].join('');

/** The fake repo: path -> text. */
function repo() {
  return new Map([
    [`${LIB}/cloud.js`, 'module.exports = {};\n'],
    [`${LIB}/other.js`, 'module.exports = {};\n'],
    [`${LIB}/merge.js`, 'module.exports = {};\n'],
    [SLOW_E2E, E2E_SIGN + "import C from '../../../../plugin/scripts/orchestrator/lib/cloud.js';\n"],
    [LIGHT_SLOW, "import C from '../../../../plugin/scripts/orchestrator/lib/cloud.js';\n"],
    [OTHER_SLOW, "import O from '../../../plugin/scripts/orchestrator/lib/other.js';\n"],
    [PLAIN, "import C from '../../../../plugin/scripts/orchestrator/lib/cloud.js';\n"],
    [`${RT}/project.ts`, 'export const x = 1;\n'],
    [RED_HEAVY, "import { project } from './project';\nimport M from '../../../../plugin/scripts/orchestrator/lib/merge.js';\n"],
    [RED_LISTED, "import { project } from './project';\nimport M from '../../../../plugin/scripts/orchestrator/lib/merge.js';\n"],
    [RED_OTHER, "import { project } from './project';\n"],
  ]);
}

const slow = new Map([
  [SLOW_E2E, 272],
  [LIGHT_SLOW, HEAVY_E2E_SEC - 1],
  [OTHER_SLOW, 120],
]);
const changedOf = (...paths) => paths.map((p) => ({ path: p, status: 'M' }));

describe('prepushPick (PREPUSH-1)', () => {
  it('a batch that changes a file a heavy slow-list test imports picks that test in --prepush, and the K --gate pick does not', () => {
    const files = repo();
    const changed = changedOf(`${LIB}/cloud.js`);
    const pre = prepushPick({ changed, files, slow });
    expect(pre.e2e).toEqual([SLOW_E2E]);
    expect(pre.why.get(SLOW_E2E)).toMatch(/imports plugin\/scripts\/orchestrator\/lib\/cloud\.js/);
    // The K class's quick gate (--gate --unit-only) never reaches the e2e file.
    expect(unitOnlyPick({ changed, files, list: {} }).tests).not.toContain(SLOW_E2E);
  });

  it('never the broad set: a plain test, a light slow-list file (the full gate runs them) and an untouched heavy file stay out', () => {
    const pre = prepushPick({ changed: changedOf(`${LIB}/cloud.js`), files: repo(), slow });
    expect(pre.e2e).not.toContain(PLAIN);
    expect(pre.e2e).not.toContain(LIGHT_SLOW);
    expect(pre.e2e).not.toContain(OTHER_SLOW);
    expect(pre.red).toEqual([]);
  });

  it('a changed heavy file is picked itself; a deleted one is not', () => {
    expect(prepushPick({ changed: changedOf(OTHER_SLOW), files: repo(), slow }).e2e).toEqual([OTHER_SLOW]);
    const gone = repo();
    gone.delete(OTHER_SLOW);
    expect(prepushPick({ changed: [{ path: OTHER_SLOW, status: 'D' }], files: gone, slow }).e2e).toEqual([]);
  });

  it('a heavy red-team file that imports a changed file is picked on its own list, which --gate leaves out', () => {
    const files = repo();
    const changed = changedOf(`${LIB}/merge.js`);
    const pre = prepushPick({ changed, files, slow, redteamScript: [RED_LISTED] });
    expect(pre.red).toEqual([RED_HEAVY]);
    expect(pre.e2e).toEqual([]);
    // --gate drops a red-team file the change did not touch itself (withoutRedteam).
    const why = new Map([[RED_HEAVY, `imports ${LIB}/merge.js`]]);
    expect(withoutRedteam({ mode: 'some', tests: [RED_HEAVY], why }).left).toEqual([RED_HEAVY]);
  });

  it('a change to the red-team helper picks every heavy file that imports it, except the npm run redteam list', () => {
    const pre = prepushPick({ changed: changedOf(`${RT}/project.ts`), files: repo(), slow, redteamScript: [RED_LISTED] });
    expect(pre.red).toEqual([RED_HEAVY, RED_OTHER]);
  });
});

describe('prepushArgs and redteamScriptNames', () => {
  it('reads --base and --list, with origin/main as the default base', () => {
    expect(prepushArgs(['--prepush'])).toEqual({ ref: PREPUSH_BASE, list: false });
    expect(prepushArgs(['--base', 'origin/dev', '--prepush', '--list'])).toEqual({ ref: 'origin/dev', list: true });
  });

  it('refuses a missing base, a second base and other words', () => {
    expect(prepushArgs(['--prepush', '--base'])).toHaveProperty('error');
    expect(prepushArgs(['--prepush', '--base', '--list'])).toHaveProperty('error');
    expect(prepushArgs(['--prepush', '--base', 'a', '--base', 'b'])).toHaveProperty('error');
    expect(prepushArgs(['--prepush', '--gate'])).toHaveProperty('error');
  });

  it('takes the red-team paths of scripts.redteam and nothing on bad text', () => {
    const pkg = JSON.stringify({ scripts: { redteam: `vitest run ${RED_LISTED} tests\\orchestrator\\__tests__\\redteam\\b.test.ts` } });
    expect(redteamScriptNames(pkg)).toEqual([RED_LISTED, `${RT}/b.test.ts`]);
    expect(redteamScriptNames('not json')).toEqual([]);
    expect(redteamScriptNames(null)).toEqual([]);
  });
});
