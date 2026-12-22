/* e2e-ok: runs the Antigravity bridge with the shipped policy host as a node child process on two temp queue projects (AGW-TWO-PROJECTS-1) */
// =============================================================
// antigravityPolicyHost.e2e.test.ts: the shipped policy host (lib/clients/antigravity/policyAntigravity.js) behind the
// real bridge, with the real config and data folder reads: a queue project a run made outside never judges its call.
// The cases in full are in antigravityHooks.test.ts. Offline: no network; everything lies in a temp folder.
// =============================================================
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';

const SOURCE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

describe('antigravity policy host as a child process: two queue projects in one call', () => {
  let tmp = '';
  let orch = '';

  beforeAll(() => {
    // The bridge refuses a host in a git worktree (the checkout under test may be one), so the scripts are copied.
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-two-')));
    orch = path.join(tmp, 'plugin', 'scripts', 'orchestrator');
    for (const e of fs.readdirSync(SOURCE, { withFileTypes: true })) {
      if (e.isFile() || e.name === 'lib') fs.cpSync(path.join(SOURCE, e.name), path.join(orch, e.name), { recursive: true });
    }
    for (const project of ['project', 'made']) {
      for (const dir of ['.git', 'data', path.join('.claude', 'worktrees', 'x', '.git')]) fs.mkdirSync(path.join(tmp, project, dir), { recursive: true });
      fs.writeFileSync(path.join(tmp, project, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', dataFolder: 'data' }));
    }
  }, 60_000);
  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('cwd in the project the run made, the real worktree in workspacePaths: denied; the real worktree alone: judged by its own project', () => {
    const ag = path.join(orch, 'lib', 'clients', 'antigravity');
    const real = path.join(tmp, 'project', '.claude', 'worktrees', 'x');
    const answer = (cwd: string, file: string) => {
      const toolCall = { id: 't', name: 'write_file', args: { Path: path.join(tmp, 'project', ...file.split('/')), Content: 'x' } };
      const input = JSON.stringify({ hookEventName: 'PreToolUse', conversationId: 'conv-new', cwd, workspacePaths: [real], toolCall });
      const r = runNode(path.join(ag, 'bridge.cjs'), ['--policy', path.join(ag, 'policyAntigravity.js')], { input, cwd: tmp, env: cleanEnv({ CQ_TEST_DIALOG: undefined }), timeoutMs: 30_000 });
      expect(r.code, r.out).toBe(0);
      expect(r.stderr, r.out).toBe('');
      return JSON.parse(r.stdout) as { decision?: string; reason?: string };
    };
    const two = answer(path.join(tmp, 'made', '.claude', 'worktrees', 'x'), 'data/queue.json');
    expect(two.decision).toBe('deny');
    expect(two.reason).toContain('more than one queue project');
    expect(answer(real, 'data/queue.json').reason).toContain('Write guard: queue.json');
    expect(answer(real, '.claude/worktrees/x/src/a.js')).toEqual({});
  }, 60_000);
});
