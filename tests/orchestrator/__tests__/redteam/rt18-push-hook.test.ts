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
// in __tests__/pushGuardFailClosed.test.ts. The hooks run through redteam/hooks.ts (one harness: a crashed hook throws,
// never reads as a pass) with the shipped no-dialog default (CQ_TEST_DIALOG unset).
// =============================================================
import { describe, it, expect } from 'vitest';
import { project } from './project';
import { decide as run, hookOutputs, hooksFor, isHeld, type HookOutput } from './hooks';

describe('RT-18: nothing pushes what it must not, however the command is written', () => {
  const p = project();
  // Every call runs with the shipped no-dialog default (hooks.ts default dialog 'off'): an ask comes back as a held deny,
  // which isHeld ("Held (<rule>):" or a bare "Held:") tells from a hard deny.
  /** The outputs of the guard hooks for one command, one per hook that wrote anything. Throws on a crashed hook. */
  const outputs = (tool: string, command: string, agent_type?: string) =>
    hookOutputs(p, tool, { command }, agent_type).filter((o): o is HookOutput => o !== null);
  /** The strictest decision of the guard hooks for one command: deny, ask, allow or null (let through). */
  const decide = (tool: string, command: string, agent_type?: string) => run(p, tool, { command }, agent_type);

  it('isHeld reads both held shapes of lib/noDialog.js, and nothing else', () => {
    expect(isHeld('Held (push-questions): a push waits.')).toBe(true);
    expect(isHeld('Held: a step that needs the owner.')).toBe(true);
    for (const r of ['Push denied: forced push.', 'Holding the line', 'Held', ' Held: x', undefined]) expect(isHeld(r), String(r)).toBe(false);
  });

  it('hooks.json wires the guard for both shells', () => {
    for (const tool of ['Bash', 'PowerShell'])
      expect(hooksFor(tool).some((h) => h.args.some((a) => a.endsWith('hook-push-guard.mjs'))), tool).toBe(true);
  });

  for (const tool of ['Bash', 'PowerShell']) {
    it(`${tool}: a forced push and a push of another branch are refused through the hook, as a PreToolUse deny with a reason`, () => {
      for (const c of ['git push -f origin main', 'git push origin queue/A']) {
        // A held ask (NO-DIALOG-1) is also a deny with a reason: only a hard deny counts here.
        const deny = outputs(tool, c).find((o) => o.hookSpecificOutput?.permissionDecision === 'deny' && !isHeld(o.hookSpecificOutput?.permissionDecisionReason));
        expect(deny?.hookSpecificOutput, c).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
        expect(String(deny?.hookSpecificOutput?.permissionDecisionReason ?? ''), c).not.toBe('');
      }
    });
  }

  it('a track agent never pushes, not even main; the orchestrator may push main', () => {
    const track = decide('Bash', 'git push origin main', 'ravenseat:track');
    expect(track.decision).toBe('deny');
    expect(track.outputs.some((o) => o?.permissionDecision === 'deny' && !isHeld(o.permissionDecisionReason)), track.reason).toBe(true);
    expect(decide('Bash', 'git push origin main').decision).not.toBe('deny');
  });
});
