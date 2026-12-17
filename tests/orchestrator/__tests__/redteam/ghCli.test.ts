// =============================================================
// redteam/ghCli.test.ts: the GitHub CLI in a queue agent's hands (GH-0, roadmap 1e), the hook case.
//
// Why: the network guard stopped curl and wget, but not `gh`. A misled track could run `gh gist create`, `gh api -X POST`,
// `gh issue create` or `gh auth token` with the owner's login: data out of the machine, or actions as the owner. The
// pure rules (assess() on strings) are in tests/orchestrator/lib/__tests__/ghCliRules.test.ts (REDTEAM-UNIT-1); this file
// keeps only the case that runs the real hook-push-guard.mjs against a seeded queue. gh never runs.
// =============================================================
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from '../helpers/seedQueue';

describe('the main session and a GitHub write (gh-write, approvals.ask)', () => {
  const gh = (...w: string[]) => ['gh', ...w].join(' ');
  it('the hook: a main session gh write asks (denied in bypassPermissions), with approvals.ask off too; a read passes', () => {
    const hook = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-ghwrite-'));
    try {
      const folder = path.join(root, 'q');
      seedQueue(folder, { projects: {} });
      const file = path.join(root, 'queue.config.json');
      const run = (command: string, config: object = {}, permission_mode = 'default') => {
        fs.writeFileSync(file, JSON.stringify(config));
        const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: file };
        const payload = { tool_name: 'Bash', tool_input: { command }, cwd: root, permission_mode };
        const r = spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), encoding: 'utf8', env });
        const out = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
        return out ? `${out.permissionDecision}: ${out.permissionDecisionReason}` : null;
      };
      const create = gh('issue', 'create', '-t', 'x');
      expect(run(create)).toMatch(/^ask: .*only if the owner asked for this post/);
      expect(run(create, {}, 'bypassPermissions')).toMatch(/^deny: /);
      expect(run(gh('issue', 'view', '4'))).toBeNull();
      // Round 5 (owner decision): the GitHub write asks with approvals.ask off too, and is still denied where no one
      // sees the dialog.
      expect(run(create, { approvals: { ask: false } })).toMatch(/^ask: .*only if the owner asked for this post/);
      expect(run(create, { approvals: { ask: false } }, 'dontAsk')).toMatch(/^deny: /);
      expect(run(gh('issue', 'view', '4'), { approvals: { ask: false } })).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
