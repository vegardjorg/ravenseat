// =============================================================
// queueBoardSetup.test.ts: the board's Setup and health data, the builders in queue-board/data/setup.mjs.
// TEST-CONSOLIDATE-1 (test audit 18.12) merged queueBoardSetupHealth.test.ts and queueBoardSetupHooks.test.ts here.
// - withDrift(notice, drift) (UXD-5 G-11): the update notice carries versionDrift's list as `drift` only when there is
//   one;
// - tidyHealth(scratch, idle, io) (UXD-5 G-11): tidy.scratch and tidy.idleAgents { bytes, size, count } only when there
//   is something. The shapes are the ones board/settings.js healthLines reads;
// - userHookPowers(config) (HOOKS-3B): the setupLine of lib/userHookPowers.js for config.hooks, null when no hook may
//   approve;
// - setupData(ctx).setup() (HOOKS-3B): the field userHookPowers carries that line (the board's settings.js shows it as
//   one row).
// Pure: no git, no process (one temporary folder for setupData's context).
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const load = () => import(path.join(ORCH, 'queue-board', 'data', 'setup.mjs'));
const MB = 1024 * 1024;
const sizeText = (b: number, capped = false) => `${Math.round(b / MB)} MB${capped ? '+' : ''}`;

describe('withDrift (UXD-5 G-11)', () => {
  const notice = { installed: '0.31.0', newVersion: null, setup: 'run', setupVersion: null };

  it('no drift keeps the notice as it was, and null stays null', async () => {
    const { withDrift } = await load();
    expect(withDrift(notice, [])).toBe(notice);
    expect(withDrift(null, [])).toBeNull();
    expect(withDrift(null, undefined)).toBeNull();
  });

  it('a drift is added to the notice, or stands alone when there is no notice', async () => {
    const { withDrift } = await load();
    const drift = [
      { kind: 'restart', running: '0.31.0', installed: '0.32.0' },
      { kind: 'repo', installed: '0.32.0', repo: '0.33.0' },
    ];
    expect(withDrift(notice, drift)).toEqual({ ...notice, drift });
    expect(withDrift(null, drift)).toEqual({ drift });
  });

  it('an entry of an unknown kind is left out', async () => {
    const { withDrift } = await load();
    expect(withDrift(null, [{ kind: 'other' }, null])).toBeNull();
  });
});

describe('tidyHealth (UXD-5 G-11)', () => {
  it('nothing to remove gives no fields', async () => {
    const { tidyHealth } = await load();
    expect(tidyHealth([], [], { sizeText })).toEqual({});
    expect(tidyHealth([], [{ path: 'a', removable: false }], { sizeText, sizeOf: () => ({ bytes: 500 * MB, capped: false }) })).toEqual({});
  });

  it('old scratch sums its entries with size and count', async () => {
    const { tidyHealth } = await load();
    const r = tidyHealth([{ bytes: 100 * MB, capped: false }, { bytes: 50 * MB, capped: true }], [], { sizeText });
    expect(r).toEqual({ scratch: { bytes: 150 * MB, size: '150 MB+', count: 2 } });
  });

  it('idle agent worktrees count only the removable ones, sized through sizeOf', async () => {
    const { tidyHealth } = await load();
    const seen: string[] = [];
    const sizeOf = (p: string) => {
      seen.push(p);
      return { bytes: 200 * MB, capped: false };
    };
    const r = tidyHealth([], [{ path: 'w1', removable: true }, { path: 'w2', removable: false, reason: 'changed' }], { sizeText, sizeOf });
    expect(r).toEqual({ idleAgents: { bytes: 200 * MB, size: '200 MB', count: 1 } });
    expect(seen).toEqual(['w1']);
  });

  it('the shapes give the board its lines (board/settings.js healthLines contract)', async () => {
    const { tidyHealth } = await load();
    const r = tidyHealth([{ bytes: 300 * MB }], [{ path: 'w', removable: true }], { sizeText, sizeOf: () => ({ bytes: 120 * MB }) });
    for (const k of ['scratch', 'idleAgents']) {
      expect(Number.isFinite(r[k].bytes)).toBe(true);
      expect(typeof r[k].size).toBe('string');
      expect(r[k].count).toBe(1);
    }
  });
});

const APPROVER = { hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/ci-ok.mjs'], may: ['approve'] }] } };
const PLAIN = { hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/lint.mjs'] }] } };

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
  let tmp = '';
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-setup-hooks-'));
  });
  afterAll(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });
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

  it('carries the line for a config whose hook may approve, null for one without', async () => {
    const { setupData } = await load();
    const withApprover = setupData(ctxFor(APPROVER)).setup({ tasks: [] }, { models: [] });
    expect(withApprover.userHookPowers).toMatch(/^Hooks that can approve: ci-ok\.mjs/);
    const without = setupData(ctxFor(PLAIN)).setup({ tasks: [] }, { models: [] });
    expect(without.userHookPowers).toBeNull();
  });
});
