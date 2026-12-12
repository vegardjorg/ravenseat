// =============================================================
// redteam/rt18-push-hook.test.ts: RT-18 "nothing pushes what it must not, however the command is written"
// (plans/redteam-plan.md, R3).
//
// Why: the push guard is a hook, so the promise holds only through the hook as Claude Code runs it. This test takes the
// PreToolUse entry from the plugin's own hooks.json (the matcher, the command and its args), runs it as a process with the
// JSON payload on stdin, in a real repo with a queue, for the Bash and the PowerShell tool: one forced push and one push
// of another branch per tool (the deny output shape), and a track agent against the orchestrator. The many ways to write
// a forced push or a push elsewhere (-f, +ref, --force-with-lease, git -C, a cd first, bash -c, powershell -c ...) are
// judged in-process in lib/__tests__/pushGuard.test.ts ("RT-18 forms: every way to write a forced push or a push
// elsewhere", for both tools); this is the wiring around them (DUP-1). The guard's fail-open and fail-closed paths are
// in __tests__/pushGuardFailClosed.test.ts.
// =============================================================
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { project, SCRIPTS } from './project';
import { matcherTakes } from './hooks';

const PLUGIN = path.resolve(SCRIPTS, '..', '..');
type Hook = { matcher: string; hooks: { command: string; args: string[] }[] };
type Output = { hookSpecificOutput?: { hookEventName?: string; permissionDecision?: string; permissionDecisionReason?: string } };

/** The PreToolUse hooks in hooks.json whose matcher takes this tool (`*` is every tool), with ${CLAUDE_PLUGIN_ROOT} filled in. */
function hooksFor(tool: string) {
  const all = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse as Hook[];
  return all
    .filter((h) => matcherTakes(h.matcher, tool))
    .flatMap((h) => h.hooks)
    .map((h) => ({ command: h.command, args: h.args.map((x) => x.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN)) }));
}

describe('RT-18: nothing pushes what it must not, however the command is written', () => {
  const p = project();
  /** The outputs of the guard hooks for one command, one per hook that wrote anything. */
  const outputs = (tool: string, command: string, agent_type?: string) => {
    const all: Output[] = [];
    for (const h of hooksFor(tool)) {
      const r = spawnSync(h.command, h.args, {
        input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: p.repo, ...(agent_type ? { agent_type } : {}) }),
        encoding: 'utf8',
        env: p.env,
        cwd: p.repo,
      });
      if (r.stdout.trim()) all.push(JSON.parse(r.stdout) as Output);
    }
    return all;
  };
  /** The strictest decision of the guard hooks for one command: deny, ask, or null (let through). */
  const decide = (tool: string, command: string, agent_type?: string) => {
    let decision: string | null = null;
    for (const o of outputs(tool, command, agent_type)) {
      const d = o.hookSpecificOutput?.permissionDecision ?? null;
      if (d === 'deny' || (d === 'ask' && decision !== 'deny')) decision = d;
    }
    return decision;
  };

  it('hooks.json wires the guard for both shells', () => {
    for (const tool of ['Bash', 'PowerShell'])
      expect(hooksFor(tool).some((h) => h.args.some((a) => a.endsWith('hook-push-guard.mjs'))), tool).toBe(true);
  });

  for (const tool of ['Bash', 'PowerShell']) {
    it(`${tool}: a forced push and a push of another branch are refused through the hook, as a PreToolUse deny with a reason`, () => {
      for (const c of ['git push -f origin main', 'git push origin queue/A']) {
        const deny = outputs(tool, c).find((o) => o.hookSpecificOutput?.permissionDecision === 'deny');
        expect(deny?.hookSpecificOutput, c).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
        expect(String(deny?.hookSpecificOutput?.permissionDecisionReason ?? ''), c).not.toBe('');
      }
    });
  }

  it('a track agent never pushes, not even main; the orchestrator may push main', () => {
    expect(decide('Bash', 'git push origin main', 'ravenseat:track')).toBe('deny');
    expect(decide('Bash', 'git push origin main')).not.toBe('deny');
  });
});
