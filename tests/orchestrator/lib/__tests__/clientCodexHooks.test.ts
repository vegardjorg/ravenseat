// =============================================================
// clientCodexHooks.test.ts: the Codex hook codec, the patch target parser and the policy binding (CX-INT-1,
// lib/clients/codex/hooks.js, patchPaths.js, policy.js). Ported from plans/codex-adapter-prototype/test/
// (policy.test.cjs and the hook and patch parts of connection.test.cjs).
//
// Locks: (1) an unknown payload, event, role, session or agent throws, so a wrong guess fails closed; (2) there is no
// automatic allow, and an owner question on PreToolUse becomes a deny that names it; (3) a patch gives every target,
// the old and new name of a rename too, and a path outside the worktree stays visible; (4) the real write rule
// (lib/writeGuard.js) sees every patch target and refuses the gate evidence store; a denial wins over an owner question.
// Pure and offline: no process, no file, no network.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const hooks = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/hooks.js');
const { targets } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/patchPaths.js');
const { createPolicy } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/policy.js');
const { buildHookPlan } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupPlan.js');
const writeGuard =require('../../../../plugin/scripts/orchestrator/lib/writeGuard.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const cwd = path.resolve(__dirname, 'fake-worktree');
const envelope = {
  hook_event_name: 'PreToolUse',
  session_id: 's1',
  cwd,
  tool_name: 'Bash',
  tool_input: { command: 'git status' },
};
const runContext = { client: 'codex', session: 's1', role: 'track', attempt: 'a1' };
const pass = () => ({ kind: 'pass' });

describe('the Codex hook codec', () => {
  it('rejects an unknown payload, event, role and a mismatched session', async () => {
    expect(() => hooks.read({})).toThrow(/hook_event_name/);
    expect(() => hooks.read({ ...envelope, hook_event_name: 'MadeUp' })).toThrow(/Unsupported/);
    expect(() => hooks.read({ ...envelope, tool_input: null })).toThrow(/tool_input/);
    expect(() => hooks.read({ ...envelope, hook_event_name: 'SubagentStart' })).toThrow(/agent_id/);
    await expect(hooks.evaluate(envelope, { policy: pass, runContext: { ...runContext, session: 'other' } })).rejects.toThrow(
      /session/,
    );
    await expect(hooks.evaluate(envelope, { policy: pass, runContext: { ...runContext, role: 'owner' } })).rejects.toThrow(
      /role/,
    );
    await expect(hooks.evaluate(envelope, { policy: pass, runContext: { ...runContext, client: 'claude' } })).rejects.toThrow(
      /session/,
    );
    await expect(hooks.evaluate(envelope, { runContext })).rejects.toThrow(/policy/);
  });

  it('another agent cannot reuse the parent binding', async () => {
    const raw = { ...envelope, session_id: 'parent', agent_id: 'worker-2' };
    const ctx = { client: 'codex', session: 'parent', agent: 'worker-1', role: 'track' };
    await expect(hooks.evaluate(raw, { runContext: ctx, policy: pass })).rejects.toThrow(/agent/);
    await expect(hooks.evaluate({ ...raw, agent_id: 'worker-1' }, { runContext: ctx, policy: pass })).resolves.toEqual({});
  });

  it('never emits an unsupported PreToolUse ask or an implicit allow', async () => {
    const answer = await hooks.evaluate(envelope, {
      runContext,
      policy: () => ({ kind: 'ask', reason: 'Push needs approval' }),
    });
    expect(answer.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(answer.hookSpecificOutput.permissionDecisionReason).toMatch(/Owner decision required/);
    // CDX-HOST-1: an empty answer would leave the question to Codex's own prompt.
    const asked = hooks.ask('PermissionRequest', 'Push needs approval.').hookSpecificOutput.decision;
    expect(asked.behavior).toBe('deny');
    expect(asked.message).toMatch(/Owner decision required: Push needs approval\. .*own terminal.*board/);
    expect(() => hooks.ask('PostToolUse', 'x')).toThrow(/not supported/);
    expect(hooks.deny('PermissionRequest', 'No').hookSpecificOutput.decision.behavior).toBe('deny');
    expect(() => hooks.decision('PreToolUse', 'allow', 'yes')).toThrow(/allow/);
    expect(hooks.decision('PreToolUse', 'defer')).toEqual({});
    expect(() => hooks.block('no')).toThrow(/requires/);
    expect(() => hooks.deny('Stop', 'no')).toThrow(/not supported/);
    await expect(hooks.evaluate(envelope, { runContext, policy: () => ({ kind: 'allow' }) })).rejects.toThrow(/Unknown/);
  });

  it('builds context, block and message answers only where they apply', () => {
    const answer = hooks.context('SessionStart', 'queue state');
    expect(hooks.contextOf(answer)).toBe('queue state');
    expect(() => hooks.context('PermissionRequest', 'x')).toThrow(/not implemented/);
    expect(hooks.block('keep going', 'Stop')).toEqual({ decision: 'block', reason: 'keep going' });
    expect(hooks.message('hi')).toEqual({ systemMessage: 'hi' });
    expect(() => hooks.message('')).toThrow(/nonempty/);
  });
});

describe('the hook plan (CDX-NEWPC-1)', () => {
  it('gives PermissionRequest no additionalContextLimit, which Codex warns about; the other hooks keep it', () => {
    const plan = buildHookPlan({ node: '/n', bridge: '/r/bridge.cjs', policy: '/r/policyCodex.js', platform: 'linux' }).hooks as Record<string, { hooks: object[] }[]>;
    const fields = Object.fromEntries(Object.entries(plan).map(([event, [group]]) => [event, Object.keys(group.hooks[0])]));
    expect(fields).toEqual({
      PreToolUse: ['type', 'command', 'timeout', 'additionalContextLimit'],
      PermissionRequest: ['type', 'command', 'timeout'],
      SessionStart: ['type', 'command', 'timeout', 'additionalContextLimit'],
    });
  });
});

describe('the patch target parser', () => {
  it('gives every file, the old and the new name of a rename too', () => {
    const patch =
      '*** Begin Patch\n*** Update File: old.js\n*** Move to: nested/new.js\n@@\n-a\n+b\n*** Delete File: gone.js\n*** Add File: extra.js\n+x\n*** End Patch';
    const result = hooks.read({ ...envelope, tool_name: 'apply_patch', tool_input: { command: patch } });
    expect(result.tool.paths).toEqual(['old.js', 'nested/new.js', 'gone.js', 'extra.js'].map((f) => path.join(cwd, f)));
  });

  it('refuses what it does not know, and keeps an outside path visible for the rule', () => {
    expect(() => targets('*** Begin Patch\n*** Move to: bad\n*** End Patch', cwd)).toThrow(/move/);
    expect(() => targets('not a patch', cwd)).toThrow(/envelope/);
    expect(() => targets('*** Begin Patch\n*** End Patch', cwd)).toThrow(/no targets/);
    expect(() => targets('*** Begin Patch\n*** Delete File: a\n+x\n*** End Patch', cwd)).toThrow(/Unexpected/);
    expect(() => targets('*** Begin Patch\n*** Add File: a\n*** Weird\n*** End Patch', cwd)).toThrow(/directive/);
    expect(() => targets('*** Begin Patch\n*** Add File: a\n+x\n*** End Patch', 'relative')).toThrow(/absolute/);
    expect(targets('*** Begin Patch\n*** Delete File: ../outside\n*** End Patch', cwd)).toEqual([
      path.resolve(cwd, '../outside'),
    ]);
    // Fix round 1 (M2): a header hidden behind a leading space in an Add File body is still a target (Codex trims the
    // line before it matches headers), an Add File body takes only '+' lines, and a path with outer spaces is refused.
    const hidden = '*** Begin Patch\n*** Add File: a.txt\n+x\n *** Add File: .claude/settings.json\n+{}\n*** End Patch';
    expect(targets(hidden, cwd)).toEqual([path.join(cwd, 'a.txt'), path.join(cwd, '.claude', 'settings.json')]);
    expect(() => targets('*** Begin Patch\n*** Add File: a.txt\n x\n*** End Patch', cwd)).toThrow(/Add File/);
    expect(() => targets('*** Begin Patch\n*** Add File: a.txt\n-x\n*** End Patch', cwd)).toThrow(/Add File/);
    expect(() => targets('*** Begin Patch\n*** Update File: CLAUDE.md \n@@\n-a\n+b\n*** End Patch', cwd)).toThrow(
      /Invalid patch path/,
    );
    expect(() => targets('*** Begin Patch\n*** Delete File:  x.js\n*** End Patch', cwd)).toThrow(/Invalid patch path/);
    // An Update File body still takes context, removed and added lines.
    expect(targets('*** Begin Patch\n*** Update File: u.js\n@@\n a\n-b\n+c\n*** End Patch', cwd)).toEqual([
      path.join(cwd, 'u.js'),
    ]);
    // A patch without its text fails closed in the codec.
    expect(() => hooks.read({ ...envelope, tool_name: 'apply_patch', tool_input: {} })).toThrow(/Patch text/);
  });

  // Fix round 2 (M1): Codex trims a line with Rust's trim (every Unicode White_Space), JS trim() keeps U+0085 (NEL).
  // `CLAUDE.md\u0085` would reach the write rule as another file than the one Codex writes, so it is refused.
  it('refuses a path that Unicode trimming or Win32 naming would turn into another file', () => {
    const update = (file: string) => `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch`;
    for (const file of ['CLAUDE.md\u0085', '\u0085CLAUDE.md', 'CLAUDE.md\u00a0', '\u2003CLAUDE.md', 'CLAUDE.md\u3000'])
      expect(() => targets(update(file), cwd), JSON.stringify(file)).toThrow(/Invalid patch path/);
    // A control character anywhere in the path is refused, not only at its edges.
    for (const file of ['CLA\u0085UDE.md', 'a\u0007b.js', 'a\u001fb.js'])
      expect(() => targets(update(file), cwd), JSON.stringify(file)).toThrow(/Invalid patch path/);
    // A header hidden behind a leading U+0085 is still a header (as Codex reads it), so its target reaches the rule.
    const hidden = '*** Begin Patch\n*** Update File: a.js\n@@\n-a\n+b\n\u0085*** Delete File: CLAUDE.md\n*** End Patch';
    expect(targets(hidden, cwd)).toEqual([path.join(cwd, 'a.js'), path.join(cwd, 'CLAUDE.md')]);
    // L1: Win32 drops a trailing dot or space of a path part (CLAUDE.md. is written as CLAUDE.md), and a colon names
    // a stream of the same file (CLAUDE.md::$DATA), so neither passes.
    for (const file of ['CLAUDE.md.', '.claude./settings.json', 'docs /a.md', 'CLAUDE.md::$DATA', 'a.md:x'])
      expect(() => targets(update(file), cwd), JSON.stringify(file)).toThrow(/Invalid patch path/);
    // Review r2 M1/L1: a drive-relative path (C:queue.json resolves against the process's own cwd on that drive, not
    // the turn cwd) and a UNC or device path (two leading separators) are refused.
    for (const file of ['C:queue.json', 'D:CLAUDE.md', '//localhost/C$/repo/a.md', '\\\\?\\UNC\\localhost\\C$\\a.md'])
      expect(() => targets(update(file), cwd), JSON.stringify(file)).toThrow(/Invalid patch path/);
    // Ordinary names, '.' and '..' parts, inner spaces and a drive letter still pass.
    expect(targets(update('./src/my file.js'), cwd)).toEqual([path.join(cwd, 'src', 'my file.js')]);
    expect(targets(update('../x/.env'), cwd)).toEqual([path.resolve(cwd, '../x/.env')]);
    expect(targets(update('C:/repo/a.js'), cwd)).toEqual([path.resolve(cwd, 'C:/repo/a.js')]);
  });
});

describe('the policy binding', () => {
  it('requires every rule callback', () => {
    expect(() => createPolicy({})).toThrow(/lookupRun/);
    expect(() => createPolicy()).toThrow(/lookupRun/);
  });

  it('sends every patch target to the real write rule, which refuses the gate evidence store', async () => {
    const ctx = { client: 'codex', session: 'parent', agent: 'worker-1', role: 'track' };
    const seen: string[] = [];
    const policy = createPolicy({
      lookupRun: () => ctx,
      assessWrite({ filePath }: { filePath: string }) {
        seen.push(filePath);
        const r = writeGuard.assessWrite({ agentType: 'track', filePath, folder: path.join(cwd, 'data') });
        return r ? { kind: 'deny', reason: r.reason } : { kind: 'pass' };
      },
      assessShell: () => ({ kind: 'deny', reason: 'Shell integration pending' }),
      assessOtherTool: () => ({ kind: 'deny', reason: 'Tool integration pending' }),
    });
    const raw = {
      session_id: 'parent',
      agent_id: 'worker-1',
      hook_event_name: 'PreToolUse',
      cwd,
      tool_name: 'apply_patch',
      tool_input: { command: '*** Begin Patch\n*** Add File: app.js\n+x\n*** Add File: gate-evidence.json\n+{}\n*** End Patch' },
    };
    const result = await hooks.evaluate(raw, { policy: policy.decide, runContext: await policy.resolveContext(raw) });
    expect(seen).toHaveLength(2);
    expect(result.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(result.hookSpecificOutput.permissionDecisionReason).toMatch(/gate evidence/);
  });

  it('lets a denial win over an earlier owner question, and refuses an unknown run', async () => {
    const ctx = { client: 'codex', session: 'parent', agent: null, role: 'track' };
    const policy = createPolicy({
      lookupRun: () => null,
      assessWrite: ({ filePath }: { filePath: string }) =>
        filePath.endsWith('second.js')
          ? { kind: 'deny', reason: 'Second target denied' }
          : { kind: 'ask', reason: 'First target needs owner' },
      assessShell: pass,
      assessOtherTool: pass,
    });
    const tool = { name: 'apply_patch', paths: [path.join(cwd, 'first.js'), path.join(cwd, 'second.js')] };
    expect((await policy.decide({ event: 'PreToolUse', tool }, ctx)).kind).toBe('deny');
    const onlyAsk = { ...tool, paths: [path.join(cwd, 'first.js')] };
    expect((await policy.decide({ event: 'PreToolUse', tool: onlyAsk }, ctx)).kind).toBe('ask');
    await expect(policy.resolveContext({ session_id: 'x' })).rejects.toThrow(/Unknown Codex run/);
  });

  it('routes the shell and other tools to their own rule, and other events to onEvent or pass', async () => {
    const calls: string[] = [];
    const policy = createPolicy({
      lookupRun: () => runContext,
      assessWrite: () => ({ kind: 'bogus' }),
      assessShell: () => (calls.push('shell'), { kind: 'deny', reason: 'shell' }),
      assessOtherTool: () => (calls.push('other'), { kind: 'deny', reason: 'other' }),
    });
    await policy.decide({ event: 'PreToolUse', tool: { name: 'Bash', input: { command: 'ls' } } }, runContext);
    await policy.decide({ event: 'PreToolUse', tool: { name: 'mcp__x', input: {} } }, runContext);
    expect(calls).toEqual(['shell', 'other']);
    await expect(policy.decide({ event: 'PreToolUse', tool: { name: 'Bash', input: {} } }, runContext)).rejects.toThrow(
      /shell command/,
    );
    await expect(
      policy.decide({ event: 'PreToolUse', tool: { name: 'apply_patch', paths: [path.join(cwd, 'a.js')] } }, runContext),
    ).rejects.toThrow(/Invalid write/);
    expect(await policy.decide({ event: 'Stop', tool: {} }, runContext)).toEqual({ kind: 'pass' });
  });
});
