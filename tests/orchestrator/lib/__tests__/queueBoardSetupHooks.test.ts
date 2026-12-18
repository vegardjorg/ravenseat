// =============================================================
// queueBoardSetupHooks.test.ts: the board's Setup data names the project's own hooks that may approve (HOOKS-3B).
// - queue-board/data/setup.mjs userHookPowers(config): the setupLine of lib/userHookPowers.js for config.hooks, null
//   when no hook may approve;
// - setupData(ctx).setup(): the field userHookPowers carries that line (the board's settings.js shows it as one row).
// Pure: no git, no process (temporary folders only).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const load = () => import(path.join(ORCH, 'queue-board', 'data', 'setup.mjs'));

const APPROVER = { hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/ci-ok.mjs'], may: ['approve'] }] } };
const PLAIN = { hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/lint.mjs'] }] } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-setup-hooks-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ctxFor = (CONFIG: object) => ({
  CONFIG,
  MAIN_TREE: tmp,
  BASE: 'main',
  HERE: ORCH,
  REAL: { GIT_ROOT: tmp, FOLDER: tmp },
  GIT_ROOT: tmp,
  CURSOR: path.join(tmp, 'cursor.json'),
  FOLDER: tmp,
  demoOn: false,
});

describe('userHookPowers (HOOKS-3B)', () => {
  it('a before.merge hook that may approve gives the line with its name and event', async () => {
    const { userHookPowers } = await load();
    const line = userHookPowers(APPROVER);
    expect(line).toContain('Hooks that can approve: ci-ok.mjs (before.merge; may approve)');
    expect(line).toContain('hook:<name>');
  });

  it('no hook that may approve, no hooks at all, or a broken hooks block: null', async () => {
    const { userHookPowers } = await load();
    expect(userHookPowers(PLAIN)).toBeNull();
    expect(userHookPowers({})).toBeNull();
    expect(userHookPowers({ hooks: 'nope' })).toBeNull();
  });
});

describe('setupData().setup() userHookPowers (HOOKS-3B)', () => {
  it('carries the line for a config whose hook may approve, null for one without', async () => {
    const { setupData } = await load();
    const withApprover = setupData(ctxFor(APPROVER)).setup({ tasks: [] }, { models: [] });
    expect(withApprover.userHookPowers).toMatch(/^Hooks that can approve: ci-ok\.mjs/);
    const without = setupData(ctxFor(PLAIN)).setup({ tasks: [] }, { models: [] });
    expect(without.userHookPowers).toBeNull();
  });
});
