// =============================================================
// testChangedPrepush.test.mjs: the --prepush pick of scripts/test-changed.mjs (PREPUSH-1) on a small fake repo (no git,
// no disk, no process).
//
// Why (owner 15.12): the local unit and full runs leave out the heavy E2E files (slow-e2e.json, median 45 s or more) and
// the heavy red-team files, and pushes went red in CI on exactly such files, reached only through a chain of imports:
// queueCloudTracks-collect.test.ts through cli/cloud.mjs -> lib/gateEvidence.js (CI-50cb1cf), the red-team files through
// ./project (CI-ffa6b19). --prepush takes the dependency graph's pick over the batch (transitive, as --gate) and keeps
// only those heavy files.
// =============================================================
// The repo file names below are keys and texts of the fake repo: nothing loads or runs them.
// test-pick: stop at cloud.mjs, gateEvidence.js, other.js, project.ts, merge.js, vitest.config.mjs (fake repo names)
import { describe, expect, it } from 'vitest';
import {
  HEAVY_E2E_SEC,
  prepushArgs,
  prepushPick,
  PREPUSH_BASE,
  redteamScriptNames,
  selectTests,
  slowSkips,
  unitOnlyPick,
  withoutRedteam,
} from '../test-changed.mjs';

const O = 'plugin/scripts/orchestrator';
const LIB = `${O}/lib`;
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

/** The fake repo: path -> text. The slow test reaches lib/gateEvidence.js only through cli/cloud.mjs. */
function repo() {
  return new Map([
    ['vitest.config.mjs', "export default defineConfig({ test: {\n  include: ['tests/orchestrator/**/__tests__/**/*.test.{ts,mjs}'],\n} });"],
    [`${LIB}/gateEvidence.js`, "'use strict';\nmodule.exports = {};\n"],
    [`${LIB}/other.js`, "'use strict';\nmodule.exports = {};\n"],
    [`${LIB}/merge.js`, "'use strict';\nmodule.exports = {};\n"],
    [`${O}/cli/cloud.mjs`, "import GE from '../lib/gateEvidence.js';\nexport const x = GE;\n"],
    [SLOW_E2E, `${E2E_SIGN}import C from '../../../../plugin/scripts/orchestrator/cli/cloud.mjs';\n`],
    [LIGHT_SLOW, "import C from '../../../../plugin/scripts/orchestrator/cli/cloud.mjs';\n"],
    [OTHER_SLOW, "import O from '../../../plugin/scripts/orchestrator/lib/other.js';\n"],
    [PLAIN, "import GE from '../../../../plugin/scripts/orchestrator/lib/gateEvidence.js';\n"],
    [`${RT}/project.ts`, "import M from '../../../../plugin/scripts/orchestrator/lib/merge.js';\nexport const project = () => M;\n"],
    [RED_HEAVY, "import { project } from './project';\nit('x', () => project());\n"],
    [RED_LISTED, "import { project } from './project';\nit('y', () => project());\n"],
    [RED_OTHER, "import { lab } from './lab';\nit('z', () => lab());\n"],
    [`${RT}/lab.ts`, "import O from '../../../../plugin/scripts/orchestrator/lib/other.js';\nexport const lab = () => O;\n"],
  ]);
}

const slow = new Map([
  [SLOW_E2E, 272],
  [LIGHT_SLOW, HEAVY_E2E_SEC - 1],
  [OTHER_SLOW, 120],
]);
const changedOf = (...paths) => paths.map((p) => ({ path: p, status: 'M' }));
/** As prepush() does: the graph pick over the batch, then the heavy files of it. */
const prepushOf = (files, changed, redteamScript = []) =>
  prepushPick({ pick: selectTests({ changed, files, maxShare: 1 }), files, slow, redteamScript });

describe('prepushPick over the graph pick (PREPUSH-1)', () => {
  it('a heavy slow-list test reached only through a transitive import is picked (CI-50cb1cf); the K gate and the slow skip miss it', () => {
    const files = repo();
    const changed = changedOf(`${LIB}/gateEvidence.js`);
    const pre = prepushOf(files, changed);
    expect(pre.e2e).toEqual([SLOW_E2E]);
    expect(pre.why.get(SLOW_E2E)).toMatch(/heavy e2e/);
    // --gate --unit-only never reaches the e2e file, and --gate's slow skip drops it (no direct import of the change).
    expect(unitOnlyPick({ changed, files, list: {} }).tests).not.toContain(SLOW_E2E);
    expect(slowSkips({ slow: [...slow.keys()], changed, files })).toContain(SLOW_E2E);
  });

  it('never the broad set: a plain test, a light slow-list file (the full run has them) and an unreached heavy file stay out', () => {
    const pre = prepushOf(repo(), changedOf(`${LIB}/gateEvidence.js`));
    expect(pre.e2e).not.toContain(PLAIN);
    expect(pre.e2e).not.toContain(LIGHT_SLOW);
    expect(pre.e2e).not.toContain(OTHER_SLOW);
    expect(pre.red).toEqual([]);
  });

  it('a changed heavy file is picked itself', () => {
    expect(prepushOf(repo(), changedOf(OTHER_SLOW)).e2e).toEqual([OTHER_SLOW]);
  });

  it('heavy red-team files behind ./project are picked when a file below it changes (CI-ffa6b19), which --gate leaves out', () => {
    const files = repo();
    const changed = changedOf(`${LIB}/merge.js`);
    const graph = selectTests({ changed, files, maxShare: 1 });
    const pre = prepushPick({ pick: graph, files, slow, redteamScript: [RED_LISTED] });
    expect(pre.red).toEqual([RED_HEAVY]);
    expect(pre.e2e).toEqual([]);
    expect(withoutRedteam(graph).left).toContain(RED_HEAVY);
  });

  it('a FULL graph pick reaches every heavy file, except the npm run redteam list', () => {
    const files = repo();
    const pre = prepushPick({ pick: { mode: 'full', reason: 'x', tests: [], why: new Map() }, files, slow, redteamScript: [RED_LISTED] });
    expect(pre.e2e).toEqual([OTHER_SLOW, SLOW_E2E].sort());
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
