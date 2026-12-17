// PRECHECK-GUARDS-2: a track's precheck also runs the guard tests (npm run test:guards) when the branch changed a guard
// file (the gate class raise list), and never when it did not. Unit level: precheckMode with a fake runShell, no process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { guardTestCheck, precheckMode } from '../../../../plugin/scripts/orchestrator/cli/gates/precheck.mjs';

const RAISE = ['plugin/scripts/orchestrator/hook-*.mjs', 'plugin/scripts/orchestrator/lib/*guard*.js'];
const SCRIPTS = { 'test:guards': 'node scripts/test-phases.mjs --guards', lint: 'eslint .' };

describe('guardTestCheck', () => {
  it('gives the guard test check for a changed guard file', () => {
    const c = guardTestCheck({ files: ['plugin/scripts/orchestrator/lib/pushGuard.js'], gates: { raisePaths: RAISE }, scripts: SCRIPTS });
    expect(c?.command).toBe('npm run test:guards');
    expect(c?.hit.path).toBe('plugin/scripts/orchestrator/lib/pushGuard.js');
    expect(c?.name).toContain('pushGuard.js');
  });

  it('gives null when no guard file changed', () => {
    expect(guardTestCheck({ files: ['plugin/scripts/orchestrator/lib/catalog.js', 'README.md'], gates: { raisePaths: RAISE }, scripts: SCRIPTS })).toBeNull();
  });

  it('gives null without a test:guards script, or when gates.precheck already runs it', () => {
    const files = ['plugin/scripts/orchestrator/hook-push-guard.mjs'];
    expect(guardTestCheck({ files, gates: { raisePaths: RAISE }, scripts: { lint: 'eslint .' } })).toBeNull();
    expect(guardTestCheck({ files, gates: { raisePaths: RAISE }, scripts: null })).toBeNull();
    expect(guardTestCheck({ files, gates: { raisePaths: RAISE }, scripts: SCRIPTS, checks: [{ command: 'npm run test:guards' }] })).toBeNull();
  });
});

describe('precheckMode with the guard tests', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  /** precheckMode in a temp folder with these changed files; gives the shell commands it ran. */
  async function run(files: string[]) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'precheck-guards-'));
    dirs.push(cwd);
    fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: SCRIPTS }));
    const ran: string[] = [];
    const K = { root: cwd, gates: { precheck: [{ name: 'lint', command: 'npm run lint' }], raisePaths: RAISE } };
    // The precheck lines go to console.log; kept quiet here (a plain swap: vi.spyOn moves a file to the E2E pool).
    const log = console.log;
    console.log = () => {};
    const exit = await precheckMode({
      args: [],
      cwd,
      K,
      logFile: null,
      changed: () => ({ base: 'main', files }),
      runShell: async (command: string) => {
        ran.push(command);
        return { status: 0, out: '' };
      },
      writeGateLog: () => null,
      logRun: () => {},
      logCommand: () => {},
    }).finally(() => {
      console.log = log;
    });
    return { exit, ran };
  }

  it('runs the guard tests when the branch changed a guard file', async () => {
    const { exit, ran } = await run(['plugin/scripts/orchestrator/lib/mergeGuard.js']);
    expect(exit).toBe(0);
    expect(ran).toEqual(['npm run lint', 'npm run test:guards']);
  });

  it('never runs them when no guard file changed', async () => {
    const { exit, ran } = await run(['plugin/scripts/orchestrator/lib/catalog.js']);
    expect(exit).toBe(0);
    expect(ran).toEqual(['npm run lint']);
  });
});
