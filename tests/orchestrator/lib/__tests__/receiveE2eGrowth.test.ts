// =============================================================
// receiveE2eGrowth.test.ts: AUDIT-1812C-CORE-1 (M2, audit 18.12). receive started scripts/e2e-growth.mjs on every
// delivery, from the tree receive ran in (ROOT). Now (cli/merge/receive.mjs e2eGrowthRun) it starts it only when the
// delivery's changed names include a test file, and runs the main tree's script in the main tree.
// Unit level: the pure decision with a handed-in exists(); no process is started.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';

const load = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
const MAIN = path.resolve('/fake-main-tree');
const SCRIPT = path.join(MAIN, 'scripts', 'e2e-growth.mjs');
const always = () => true;

describe('M2: the E2E growth check runs only with test files, from the main tree', () => {
  it('no run (no spawn) when the delivery changes no test file', async () => {
    const { e2eGrowthRun } = await load();
    let asked = 0;
    const exists = () => {
      asked++;
      return true;
    };
    expect(e2eGrowthRun(['src/a.ts', 'README.md', 'scripts/e2e-growth.mjs', 'tests/fixtures/data.json'], { root: MAIN, exists })).toBeNull();
    expect(e2eGrowthRun([], { root: MAIN, exists })).toBeNull();
    expect(e2eGrowthRun(null, { root: MAIN, exists })).toBeNull();
    // Not even the file system is asked.
    expect(asked).toBe(0);
  });

  it('a test file in the delivery: the main tree\'s script, run in the main tree', async () => {
    const { e2eGrowthRun } = await load();
    for (const f of ['tests/a.test.ts', 'src/__tests__/b.spec.mjs', 'x/c.test.cjs', 'd.test.jsx'])
      expect(e2eGrowthRun(['src/a.ts', f], { root: MAIN, exists: always }), f).toEqual({ script: SCRIPT, cwd: MAIN });
  });

  it('receive and scripts/e2e-growth.mjs agree on what a test file is (receive keeps its own copy of the rule)', async () => {
    const { e2eGrowthRun } = await load();
    const { isTestFile } = await import('../../../../scripts/e2e-growth.mjs');
    for (const f of ['a.test.ts', 'a.spec.tsx', 'a.test.mjs', 'a.spec.cjs', 'a.test.js', 'a.test.mtsx', 'a.test.json', 'test.ts', 'a.tests.ts', 'a.test.ts.snap'])
      expect(e2eGrowthRun([f], { root: MAIN, exists: always }) !== null, f).toBe(isTestFile(f));
  });

  it('no run when the main tree has no such script, or the main tree is not known', async () => {
    const { e2eGrowthRun } = await load();
    const seen: string[] = [];
    expect(e2eGrowthRun(['a.test.ts'], { root: MAIN, exists: (p: string) => (seen.push(p), false) })).toBeNull();
    expect(seen).toEqual([SCRIPT]);
    expect(e2eGrowthRun(['a.test.ts'], { root: '', exists: always })).toBeNull();
  });
});
