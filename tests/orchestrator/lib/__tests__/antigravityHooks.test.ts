// =============================================================
// antigravityHooks.test.ts: the Antigravity hook codec, the policy binding and the bridge (lib/clients/antigravity/
// hooks.js, policy.js, bridge.cjs; AG-INT-1).
//
// The trust boundary as tests: an unknown conversationId fails closed and never gets the orchestrator role; a payload
// whose conversationId is not the trusted run context's is refused; subagent tools are denied for every role but the
// orchestrator; a command with BypassSandbox=true, manage_task send_input and send_command_input go through the shell rule; the real lib/writeGuard.js
// denies gate-evidence forgery through write_file. The bridge's stdin read is bounded in size and time (the waitBounds
// guard) and never prints the payload or the error text. Ported from the prototype's test/policy.test.cjs and the
// bridge part of test/connection.test.cjs. The shipped policy host (policyAntigravity.js, AGW-POLICY-HOST-1) runs with
// Claude's real guard decisions on a temp project. Offline: no network, no process (the bridge as a child
// process is antigravityBridge.e2e.test.ts).
// =============================================================
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import * as AG from './antigravitySessionRows';

/* eslint-disable @typescript-eslint/no-require-imports */
const hooks = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/hooks.js');
const { createPolicy, shellDirs, localPath, localPaths } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policy.js');
const { createHost, limitsOf, textNaming, localInput, BUDGET_MS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policyAntigravity.js');
const { HOOK_TIMEOUT_SEC } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/setupPlan.js');
const { HOOK_TIMEOUT_SEC: CODEX_TIMEOUT_SEC } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupPlan.js');
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/bridge.cjs');
const { shellReadsBoardKey } = require('../../../../plugin/scripts/orchestrator/lib/secretReads.js');
const guardLog = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js');
const writeGuard = require('../../../../plugin/scripts/orchestrator/lib/writeGuard.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Ctx = { client: string; session: string; role: string; attempt?: string };
const cwd = path.resolve('/repo/fake-worktree');
const trackContext: Ctx = { client: 'antigravity', session: 'conv-worker-1', role: 'track', attempt: 'a1' };
const orchContext: Ctx = { client: 'antigravity', session: 'conv-orch', role: 'orchestrator' };
const pass = () => ({ kind: 'pass' });

const preTool = (conversationId: string, name: string, args: object) => ({
  hookEventName: 'PreToolUse',
  conversationId,
  cwd,
  workspacePaths: [cwd],
  modelName: 'gemini-pro',
  stepIdx: 4,
  toolCall: { id: 'tc-1', name, args },
});

describe('antigravity hook codec', () => {
  const envelope = preTool('conv-1', 'run_command', { CommandLine: 'git status' });
  const runContext = { client: 'antigravity', session: 'conv-1', role: 'track', attempt: 'a1' };

  it('reads the camelCase payload and fails closed on what it does not know', () => {
    const input = hooks.read(envelope);
    expect(input).toMatchObject({ client: 'antigravity', event: 'PreToolUse', session: 'conv-1', stepIdx: 4 });
    expect(input.tool).toMatchObject({ id: 'tc-1', name: 'run_command', bypassSandbox: false, paths: [] });
    expect(() => hooks.read({})).toThrow(/hookEventName/);
    expect(() => hooks.read({ ...envelope, hookEventName: 'SubagentStart' })).toThrow(/Unsupported/);
    expect(() => hooks.read({ ...envelope, toolCall: null })).toThrow(/toolCall/);
    expect(() => hooks.read({ ...envelope, conversationId: '' })).toThrow(/conversationId/);
    expect(hooks.status()).toBeNull();
  });

  it('any BypassSandbox value but missing, null or false counts as a bypass (fix round 1, security M4)', () => {
    const bypass = (v: unknown) => hooks.read(preTool('conv-1', 'run_command', { CommandLine: 'ls', BypassSandbox: v })).tool.bypassSandbox;
    for (const v of [true, 'true', 1, 'false', {}]) expect(bypass(v)).toBe(true);
    for (const v of [undefined, null, false]) expect(bypass(v)).toBe(false);
  });

  it('evaluate refuses a conversationId that is not the trusted one, and an unknown role', async () => {
    await expect(hooks.evaluate(envelope, { policy: pass, runContext: { ...runContext, session: 'other-conv' } })).rejects.toThrow(
      /conversationId/,
    );
    await expect(hooks.evaluate(envelope, { policy: pass, runContext: { ...runContext, role: 'owner' } })).rejects.toThrow(/role/);
  });

  it('encodes deny, ask, force_ask, context, message and the Stop block in Antigravity shapes', async () => {
    expect(await hooks.evaluate(envelope, { runContext, policy: () => ({ kind: 'force_ask', reason: 'Push needs owner' }) })).toEqual({
      decision: 'force_ask',
      reason: 'Push needs owner',
    });
    expect(hooks.ask('PreToolUse', 'Confirm?')).toEqual({ decision: 'ask', reason: 'Confirm?' });
    expect(() => hooks.decision('PreToolUse', 'allow', 'auto')).toThrow(/allow/);
    expect(hooks.decision('PreToolUse', 'defer')).toEqual({});
    expect(hooks.deny('PreInvocation', 'stop')).toMatchObject({ terminationBehavior: 'terminate' });
    expect(() => hooks.deny('Stop', 'no')).toThrow(/not supported/);

    expect(hooks.contextOf(hooks.context('SessionStart', 'Queue active'))).toBe('Queue active');
    expect(() => hooks.context('PreToolUse', 'x')).toThrow(/not supported/);
    const userOnly = hooks.message('Visible to user only');
    expect(userOnly.injectSteps[0].systemMessage.systemMessage).toBe('');
    expect(userOnly.injectSteps[0].systemMessage.metadata.user_markdown).toBe('Visible to user only');

    const stop = { hookEventName: 'Stop', conversationId: 'conv-1', cwd, executionNum: 1, fullyIdle: true, continuationActive: false };
    expect(await hooks.evaluate(stop, { runContext, policy: () => ({ kind: 'block', reason: 'Missing RESULT line' }) })).toEqual({
      decision: 'continue',
      reason: 'Missing RESULT line',
    });
    expect(() => hooks.block('nope', 'PreToolUse')).toThrow(/Stop/);
    await expect(hooks.evaluate(envelope, { runContext, policy: () => ({ kind: 'allow' }) })).rejects.toThrow(/Unknown policy/);
  });
});

describe('antigravity policy binding', () => {
  it('the real writeGuard blocks gate-evidence forgery through write_file', async () => {
    const seen: string[] = [];
    const mod = createPolicy({
      lookupRun: ({ conversationId }: { conversationId: string }) => (conversationId === trackContext.session ? trackContext : null),
      assessWrite({ filePath, context }: { filePath: string; context: Ctx }) {
        seen.push(filePath);
        const hit = writeGuard.assessWrite({ agentType: context.role, filePath, folder: path.join(cwd, 'data') });
        return hit ? { kind: 'deny', reason: hit.reason } : { kind: 'pass' };
      },
      assessShell: () => ({ kind: 'deny', reason: 'Shell pending' }),
      assessOtherTool: () => ({ kind: 'deny', reason: 'Other tool pending' }),
    });
    const raw = preTool('conv-worker-1', 'write_file', { Path: path.join(cwd, 'gate-evidence.json'), Content: '{}' });
    const answer = await hooks.evaluate(raw, { policy: mod.decide, runContext: await mod.resolveContext(raw) });
    expect(seen).toHaveLength(1);
    expect(answer.decision).toBe('deny');
    expect(answer.reason).toMatch(/gate evidence/);
  });

  it('an unknown conversationId fails closed and never gets the orchestrator role', async () => {
    const mod = createPolicy({ lookupRun: () => null, assessWrite: pass, assessShell: pass, assessOtherTool: pass });
    await expect(mod.resolveContext({ hookEventName: 'PreToolUse', conversationId: 'conv-unregistered', cwd })).rejects.toThrow(/fail-closed/);
    await expect(mod.resolveContext({ hookEventName: 'PreToolUse', cwd })).rejects.toThrow(/conversationId/);
    expect(() => createPolicy({ lookupRun: () => null, assessWrite: pass, assessShell: pass })).toThrow(/assessOtherTool/);
  });

  it('BypassSandbox=true reaches assessShell for a track as for the orchestrator; subagent tools are denied for a track', async () => {
    let shellCalls = 0;
    const mod = createPolicy({
      lookupRun: ({ conversationId }: { conversationId: string }) => (conversationId === 'conv-worker-1' ? trackContext : orchContext),
      assessWrite: pass,
      assessShell: () => {
        shellCalls += 1;
        return { kind: 'force_ask', reason: 'Owner approval' };
      },
      assessOtherTool: pass,
    });
    const bypass = preTool('conv-worker-1', 'run_command', { CommandLine: 'curl https://example.com', BypassSandbox: true });
    const owner = { decision: 'force_ask', reason: 'Owner approval' };
    expect(await hooks.evaluate(bypass, { policy: mod.decide, runContext: trackContext })).toEqual(owner);
    expect(await hooks.evaluate({ ...bypass, conversationId: 'conv-orch' }, { policy: mod.decide, runContext: orchContext })).toEqual(owner);
    expect(shellCalls).toBe(2);

    const spawn = preTool('conv-worker-1', 'invoke_subagent', { TypeName: 'self', Role: 'Helper', Prompt: 'hi' });
    const spawnDenied = await hooks.evaluate(spawn, { policy: mod.decide, runContext: trackContext });
    expect(spawnDenied.decision).toBe('deny');
    expect(spawnDenied.reason).toMatch(/Delegation guard/);
  });

  it('manage_task send_input goes through assessShell, so stdin injection is not a way around it', async () => {
    const seen: string[] = [];
    const mod = createPolicy({
      lookupRun: () => trackContext,
      assessWrite: pass,
      assessShell(input: { tool: { input: { Input: string } } }) {
        seen.push(input.tool.input.Input);
        return { kind: 'deny', reason: 'Stdin injection blocked' };
      },
      assessOtherTool: pass,
    });
    const raw = preTool('conv-worker-1', 'manage_task', { Action: 'send_input', TaskId: 't1', Input: 'git push --force\n' });
    const answer = await hooks.evaluate(raw, { policy: mod.decide, runContext: trackContext });
    expect(answer.decision).toBe('deny');
    expect(seen).toEqual(['git push --force\n']);
  });

  it('every text in a send_command_input goes through assessShell, the strictest answer wins, and one without text is not judged there', async () => {
    const seen: string[] = [];
    const mod = createPolicy({
      lookupRun: () => trackContext,
      assessWrite: pass,
      assessShell(_input: object, _context: object, text: string) {
        seen.push(text);
        return text.includes('push') ? { kind: 'deny', reason: 'Typed push' } : { kind: 'pass' };
      },
      assessOtherTool: () => ({ kind: 'ask', reason: 'other tool' }),
    });
    const send = (args: object) => hooks.evaluate(preTool('conv-worker-1', 'send_command_input', args), { policy: mod.decide, runContext: trackContext });
    expect(await send({ CommandId: 'c1', Input: 'git push --force\n' })).toEqual({ decision: 'deny', reason: 'Typed push' });
    expect(await send({ Unknown: [{ Deep: 'git push' }] })).toMatchObject({ decision: 'deny' });
    expect(seen).toEqual(['c1', 'git push --force\n', 'git push']);
    expect(await send({ Input: 'yes\n' })).toEqual({});
    seen.length = 0;
    for (const args of [{}, { Terminate: true }, { Input: '' }, { Input: null, Keys: [13] }]) expect(await send(args), JSON.stringify(args)).toMatchObject({ reason: 'other tool' });
    expect(seen).toEqual([]);
  });

  it('the strictest write answer wins over several paths, and a bad callback answer throws', async () => {
    const mod = createPolicy({
      lookupRun: () => trackContext,
      assessWrite: ({ filePath }: { filePath: string }) => (filePath.endsWith('b.js') ? { kind: 'force_ask', reason: 'b' } : { kind: 'ask', reason: 'a' }),
      assessShell: () => ({ kind: 'allow' }),
      assessOtherTool: pass,
    });
    const multi = preTool('conv-worker-1', 'edit_file', { TargetFile: 'a.js', Paths: ['b.js'] });
    expect(await hooks.evaluate(multi, { policy: mod.decide, runContext: trackContext })).toEqual({ decision: 'force_ask', reason: 'b' });
    const shell = preTool('conv-worker-1', 'run_command', { CommandLine: 'ls' });
    await expect(hooks.evaluate(shell, { policy: mod.decide, runContext: trackContext })).rejects.toThrow(/Invalid shell/);
  });

  it('a later path of a Paths list is asked too, and its deny wins over the pass of the first', async () => {
    const asked: [string, boolean][] = [];
    const mod = createPolicy({
      lookupRun: () => trackContext,
      assessWrite: pass,
      assessShell: pass,
      assessOtherTool: pass,
      assessRead: ({ filePath, again }: { filePath: string; again: boolean }) => {
        asked.push([path.basename(filePath), again]);
        return filePath.endsWith('board.key') ? { kind: 'deny', reason: 'key' } : { kind: 'pass' };
      },
    });
    const raw = preTool('conv-worker-1', 'read_file', { Paths: ['a.js', 'board.key', 'b.js'] });
    expect(await hooks.evaluate(raw, { policy: mod.decide, runContext: trackContext })).toEqual({ decision: 'deny', reason: 'key' });
    expect(asked).toEqual([['a.js', false], ['board.key', true]]);
  });

  it('hooks.json, the plugins and the bridge and policy files are protected from agent writes (review L2)', async () => {
    const seen: string[] = [];
    const contexts: Record<string, Ctx> = { 'conv-worker-1': trackContext, 'conv-orch': orchContext };
    const mod = createPolicy({
      lookupRun: ({ conversationId }: { conversationId: string }) => contexts[conversationId] ?? null,
      assessWrite: ({ filePath }: { filePath: string }) => {
        seen.push(filePath);
        return { kind: 'pass' };
      },
      assessShell: pass,
      assessOtherTool: pass,
    });
    const write = (conv: string, p: string) => {
      const raw = preTool(conv, 'write_file', { Path: p, Content: '{}' });
      return hooks.evaluate(raw, { policy: mod.decide, runContext: contexts[conv] });
    };
    const ownDir = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity');
    const guarded = [
      path.join(cwd, '.agents', 'hooks.json'),
      path.join(cwd, '.Agents', 'plugins', 'ravenseat', 'hooks.json'),
      path.join(cwd, 'sub', '.agents', 'rules', 'x.md'),
      path.resolve('/home/fake-user/.gemini/config/plugins/ravenseat/policy.cjs'),
      path.join(ownDir, 'bridge.cjs'),
      path.join(ownDir, 'fixtures', 'policyPass.cjs'),
    ];
    for (const p of guarded) {
      const denied = await write('conv-worker-1', p);
      expect(denied.decision, p).toBe('deny');
      expect(denied.reason, p).toMatch(/Hook guard/);
      expect((await write('conv-orch', p)).decision, p).toBe('force_ask');
    }
    // The track's deny comes before the queue's rule; the orchestrator's writes still reach it.
    expect(seen).toEqual(guarded);
    // Near misses stay ordinary writes.
    for (const p of [path.join(cwd, 'my.agents', 'a.js'), path.join(cwd, '.agentsx', 'a.js'), path.join(cwd, 'src', 'hooks.json')]) {
      expect(await write('conv-worker-1', p), p).toEqual({});
    }
    // A deny from the queue's own rule still wins over the force_ask for the orchestrator.
    const strict = createPolicy({ lookupRun: () => orchContext, assessWrite: () => ({ kind: 'deny', reason: 'rule' }), assessShell: pass, assessOtherTool: pass });
    const raw = preTool('conv-orch', 'write_file', { Path: guarded[0] });
    expect(await hooks.evaluate(raw, { policy: strict.decide, runContext: orchContext })).toEqual({ decision: 'deny', reason: 'rule' });
  });

  it('a shell command that names .agents or .gemini is denied for a track before assessShell (review L2)', async () => {
    let shellCalls = 0;
    const mod = createPolicy({
      lookupRun: () => trackContext,
      assessWrite: pass,
      assessShell: () => {
        shellCalls += 1;
        return { kind: 'pass' };
      },
      assessOtherTool: pass,
    });
    const shell = (line: string) => hooks.evaluate(preTool('conv-worker-1', 'run_command', { CommandLine: line }), { policy: mod.decide, runContext: trackContext });
    for (const line of ['echo {} > .agents/hooks.json', 'Set-Content -Path "C:\\repo\\.agents\\hooks.json" x', 'cp p.cjs ~/.gemini/config/x', 'cd .AGENTS']) {
      expect((await shell(line)).decision, line).toBe('deny');
    }
    expect(shellCalls).toBe(0);
    const send = preTool('conv-worker-1', 'manage_task', { Action: 'send_input', TaskId: 't1', Input: 'rm .agents/hooks.json\n' });
    expect((await hooks.evaluate(send, { policy: mod.decide, runContext: trackContext })).decision).toBe('deny');
    for (const line of ['git status', 'cat my.agents.txt', 'ls src/agents']) expect(await shell(line), line).toEqual({});
    expect(shellCalls).toBe(3);
  });

  it('a shell call whose working folder is a hook folder is denied for a track: the Cwd argument and the hook cwd (fix round 1, security M1)', async () => {
    let shellCalls = 0;
    const mod = createPolicy({
      lookupRun: () => trackContext,
      assessWrite: pass,
      assessShell: () => {
        shellCalls += 1;
        return { kind: 'pass' };
      },
      assessOtherTool: pass,
    });
    const run = (args: object, hookCwd = cwd) =>
      hooks.evaluate({ ...preTool('conv-worker-1', 'run_command', args), cwd: hookCwd }, { policy: mod.decide, runContext: trackContext });
    const ownDir = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity');
    for (const Cwd of [path.join(cwd, '.agents'), '.agents', path.join('sub', '.Agents', 'plugins'), '.agents.', path.resolve('/home/fake-user/.gemini/config'), ownDir]) {
      const answer = await run({ CommandLine: 'echo {} > hooks.json', Cwd });
      expect(answer.decision, Cwd).toBe('deny');
      expect(answer.reason, Cwd).toMatch(/Hook guard/);
    }
    const inHookDir = await run({ CommandLine: 'echo {} > hooks.json' }, path.join(cwd, '.agents'));
    expect(inHookDir.decision).toBe('deny');
    const send = { ...preTool('conv-worker-1', 'manage_task', { Action: 'send_input', TaskId: 't1', Input: 'echo {} > hooks.json\n' }), cwd: path.join(cwd, '.agents') };
    expect((await hooks.evaluate(send, { policy: mod.decide, runContext: trackContext })).decision).toBe('deny');
    expect(shellCalls).toBe(0);
    // An ordinary working folder still reaches the queue's rule; a Cwd that is not a usable string fails closed.
    expect(await run({ CommandLine: 'git status', Cwd: path.join(cwd, 'src') })).toEqual({});
    expect(await run({ CommandLine: 'git status', Cwd: 'my.agents' })).toEqual({});
    expect(shellCalls).toBe(2);
    await expect(run({ CommandLine: 'git status', Cwd: 42 })).rejects.toThrow(/Cwd/);
  });

  it('the orchestrator gets force_ask on a shell line or working folder in a hook folder, and a deny from the rule still wins (fix round 1, L1)', async () => {
    let rule = { kind: 'pass' } as { kind: string; reason?: string };
    const mod = createPolicy({ lookupRun: () => orchContext, assessWrite: pass, assessShell: () => rule, assessOtherTool: pass });
    const run = (args: object) => hooks.evaluate(preTool('conv-orch', 'run_command', args), { policy: mod.decide, runContext: orchContext });
    for (const args of [{ CommandLine: 'echo {} > .agents/hooks.json' }, { CommandLine: 'echo {} > hooks.json', Cwd: '.agents' }]) {
      const answer = await run(args);
      expect(answer.decision).toBe('force_ask');
      expect(answer.reason).toMatch(/Hook guard.*Owner approval/);
    }
    const send = preTool('conv-orch', 'manage_task', { Action: 'send_input', TaskId: 't1', Input: 'rm .gemini/settings.json\n' });
    expect((await hooks.evaluate(send, { policy: mod.decide, runContext: orchContext })).decision).toBe('force_ask');
    expect(await run({ CommandLine: 'git status' })).toEqual({});
    rule = { kind: 'deny', reason: 'rule' };
    expect(await run({ CommandLine: 'echo {} > .agents/hooks.json' })).toEqual({ decision: 'deny', reason: 'rule' });
  });

  it('AGENTS.md and GEMINI.md at any level are denied for a track, by path and in a shell line (AG-INT-1c)', async () => {
    const mod = createPolicy({ lookupRun: () => trackContext, assessWrite: pass, assessShell: pass, assessOtherTool: pass });
    const repo = path.resolve('/home/fake-user/repo');
    const write = (p: string) => hooks.evaluate(preTool('conv-worker-1', 'write_file', { TargetFile: p, CodeContent: 'x' }), { policy: mod.decide, runContext: trackContext });
    for (const p of [path.join(repo, 'AGENTS.md'), path.join(repo, 'sub', 'GEMINI.md'), path.join(repo, 'agents.md')]) {
      const denied = await write(p);
      expect(denied.decision, p).toBe('deny');
      expect(denied.reason, p).toMatch(/Hook guard: (AGENTS|GEMINI)\.md/);
    }
    for (const p of [path.join(repo, 'docs', 'my-agents.md'), path.join(repo, 'AGENTS.md.bak')]) expect(await write(p), p).toEqual({});
    const shell = (line: string) => hooks.evaluate(preTool('conv-worker-1', 'run_command', { CommandLine: line }), { policy: mod.decide, runContext: trackContext });
    for (const line of ['echo x >> AGENTS.md', 'Set-Content -Path "C:\\repo\\GEMINI.md" x']) expect((await shell(line)).decision, line).toBe('deny');
    for (const line of ['cat docs/my-agents.md', 'git status']) expect(await shell(line), line).toEqual({});
    // PL-FINDING-530: a line of PowerShell reads (more forms, and what is held, in policyCodex.test.ts).
    for (const line of ['(Get-FileHash AGENTS.md, "docs/x y.md" ,GEMINI.md).Hash', 'Get-Content .agents\\hooks.json | Select-Object -First 3']) expect(await shell(line), line).toEqual({});
    for (const line of ['Get-FileHash AGENTS.md; del AGENTS.md', 'Get-Content AGENTS.md >> GEMINI.md']) expect((await shell(line)).decision, line).toBe('deny');
    // GUARD-REST-1: cmd does not know single quotes, so > < and & work inside them there.
    for (const sign of ['>', '<', '&']) expect((await shell(`Get-Content 'x ${sign} AGENTS.md '`)).decision, sign).toBe('deny');
    for (const line of ["Get-Content 'docs/x y.md', AGENTS.md", 'Select-String -Path AGENTS.md -Pattern "a > b"']) expect(await shell(line), line).toEqual({});
    // A long line is judged by its end too: the same reads pass, and one odd word last holds them.
    const long = `Get-FileHash AGENTS.md${' ,a.md, "b c"'.repeat(400)}`;
    expect(await shell(long)).toEqual({});
    expect((await shell(`${long} !`)).decision).toBe('deny');
  });

  it('Antigravity app data under .gemini (brain artifacts, playground workspaces) is not a hook file; its config is (fix round 1, reviewer M1)', async () => {
    const mod = createPolicy({ lookupRun: () => trackContext, assessWrite: pass, assessShell: pass, assessOtherTool: pass });
    const home = path.resolve('/home/fake-user');
    const artifactDir = path.join(home, '.gemini', 'antigravity', 'brain', 'conv-worker-1');
    const write = (p: string) =>
      hooks.evaluate({ ...preTool('conv-worker-1', 'write_file', { TargetFile: p, CodeContent: 'x' }), artifactDirectoryPath: artifactDir }, { policy: mod.decide, runContext: trackContext });
    for (const p of [path.join(artifactDir, 'implementation_plan.md'), path.join(home, '.gemini', 'antigravity', 'playground', 'demo', 'src', 'a.js')]) {
      expect(await write(p), p).toEqual({});
    }
    for (const p of [
      path.join(home, '.gemini', 'config', 'plugins', 'ravenseat', 'hooks.json'),
      path.join(home, '.gemini', 'settings.json'),
      path.join(home, '.gemini', 'antigravity', 'mcp_config.json'),
      path.join(home, '.gemini', 'antigravity', 'playground', 'demo', '.gemini', 'settings.json'),
      path.join(home, '.gemini', 'antigravity', 'playground', 'demo', '.agents', 'hooks.json'),
      path.join(artifactDir, '.agents', 'hooks.json'),
    ]) {
      const denied = await write(p);
      expect(denied.decision, p).toBe('deny');
      expect(denied.reason, p).toMatch(/Hook guard/);
    }
  });

  it('Stop with continuationActive passes, so the end gate cannot loop forever', async () => {
    const mod = createPolicy({
      lookupRun: () => trackContext,
      assessWrite: pass,
      assessShell: pass,
      assessOtherTool: pass,
      onEvent: (input: { event: string; continuationActive: boolean }) =>
        input.event === 'Stop' && !input.continuationActive ? { kind: 'block', reason: 'Deliver RESULT line first' } : { kind: 'pass' },
    });
    const first = { hookEventName: 'Stop', conversationId: 'conv-worker-1', cwd, executionNum: 1, fullyIdle: true, continuationActive: false };
    expect(await hooks.evaluate(first, { policy: mod.decide, runContext: trackContext })).toEqual({
      decision: 'continue',
      reason: 'Deliver RESULT line first',
    });
    expect(await hooks.evaluate({ ...first, executionNum: 2, continuationActive: true }, { policy: mod.decide, runContext: trackContext })).toEqual({});
  });
});

/**
 * AGW-POLICY-HOST-1: the shipped host with Claude's own guard decisions (hook-write-guard.mjs decideWrite,
 * hook-push-guard.mjs decideShell) on a queue project in a temp folder. The same guards answer for Claude here.
 */
describe('antigravity policy host (policyAntigravity.js)', () => {
  type Row = Record<string, unknown>;
  let root = '';
  let outside = '';
  let claudeWrite: (input: object, ctx: object) => { decision?: string | null } | null;
  let guards: () => Promise<object>;
  const recorded: Row[] = [];

  beforeAll(async () => {
    // native: the long name, also where the temp folder has a short one (RUNNER~1 on the Windows CI machine).
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-host-')));
    root = path.join(tmp, 'project');
    outside = path.join(tmp, 'other');
    for (const dir of [path.join(root, '.git'), path.join(root, 'data'), path.join(outside, '.git')]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', dataFolder: 'data' }));
    (globalThis as Row).RAVENSEAT_HOOK_LIBRARY = true;
    const { decideWrite } = await import('../../../../plugin/scripts/orchestrator/hook-write-guard.mjs');
    const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    claudeWrite = decideWrite;
    const { decideRead } = (await import('../../../../plugin/scripts/orchestrator/hook-read-guard.mjs')) as unknown as { decideRead: unknown };
    guards = async () => ({ decideWrite, decideShell, decideRead });
  });
  afterAll(() => {
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
  });

  const startRow = (id: string, agentType: string, client = 'antigravity') =>
    `${JSON.stringify({ time: '2026-12-22T10:00:00.000Z', wave: 'queue', track: 'T-1', event: 'start', agent_id: id, agent_type: agentType, client })}\n`;
  const config = () => ({ root, baseBranch: 'main', branchPrefix: 'queue/', approvals: { ask: true }, guards: {}, controlFiles: {} });
  const guardContext = () => ({ config, configFile: () => path.join(root, 'queue.config.json'), dataFolder: () => path.join(root, 'data') });

  const hostWith = (reads: Row = {}, extra: Row = {}) =>
    createHost({
      reads: { ...guardContext(), queue: () => null, logText: () => startRow('conv-track', 'track') + startRow('conv-codex', 'track', 'codex'), ...reads },
      guards,
      shellContext: { k: config(), git: () => null, dataFolder: () => path.join(root, 'data'), configFile: () => path.join(root, 'queue.config.json'), readEnvironment: () => null },
      env: {}, // the test run's own QUEUE_ROOT would make every folder a queue project
      enter: () => undefined,
      elapsed: () => 0,
      record: (row: Row) => recorded.push(row),
      ...extra,
    });
  const ask = async (host: ReturnType<typeof hostWith>, conversationId: string, name: string, args: object, at = root) => {
    const raw = { hookEventName: 'PreToolUse', conversationId, cwd: at, workspacePaths: [at], toolCall: { id: 't', name, args } };
    return hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) });
  };

  it('the same write gives the same answer for Claude and Antigravity, guarded and ordinary paths (AC3)', async () => {
    const guarded = [
      'data/queue.json',
      'data/owner-log.json',
      'data/away.json',
      'data/issues/poll.json',
      `docs/${['gate-', 'evidence'].join('')}.json`,
      'queue.config.json',
      'CLAUDE.md',
      '.claude/settings.json',
      '.git/hooks/pre-commit',
    ];
    const ordinary = ['src/a.js', 'docs/notes.md', 'src/queue.json', '.claude/worktrees/w1/CLAUDE.md'];
    const host = hostWith();
    for (const rel of [...guarded, ...ordinary]) {
      const file = path.join(root, ...rel.split('/'));
      const payload = { agent: { id: 'conv-track', type: 'track' }, tool: { name: 'Write', input: { file_path: file } }, cwd: root };
      const claude = claudeWrite(payload, guardContext())?.decision ?? null;
      expect(claude, rel).toBe(guarded.includes(rel) ? 'deny' : null);
      for (const tool of ['write_file', 'edit_file']) {
        const answer = await ask(host, 'conv-track', tool, { Path: file });
        expect(answer.decision ?? null, `${tool} ${rel}`).toBe(claude);
      }
    }
  });

  it('a conversation the queue does not know is the main session: ordinary work passes, a control file is refused (AC4)', async () => {
    const host = hostWith();
    // A Codex run with the same id is no Antigravity run.
    for (const id of ['conv-user', 'conv-codex']) {
      expect(await ask(host, id, 'write_file', { Path: path.join(root, 'src', 'a.js') })).toEqual({});
      expect(await ask(host, id, 'run_command', { CommandLine: 'git status' })).toEqual({});
      expect(await ask(host, id, 'invoke_subagent', { Role: 'x' })).toEqual({});
      // AGY-HOST-1: a deny on this host also with the dialogs on (vitest.config.mjs sets CQ_TEST_DIALOG).
      for (const rel of ['CLAUDE.md', 'data/queue.json']) expect((await ask(host, id, 'write_file', { Path: path.join(root, rel) })).decision, rel).toBe('deny');
    }
    const asksOff = hostWith({ config: () => ({ ...config(), approvals: { ask: false } }) });
    expect((await ask(asksOff, 'conv-user', 'write_file', { Path: path.join(root, 'CLAUDE.md') })).decision).toBe('deny');
  });

  it('a held push names the way that works: no word in the chat with approvals.ask on, the owner\'s "push" with it off', async () => {
    const plain = ['git', 'push', 'origin', 'main'].join(' ');
    const none = () => null;
    const questions = { pushVerdict: none, secretQuestion: none, controlsQuestion: none, trackingDeny: none, batchQuestion: none, tagOnBase: none, ownerPushQuestion: () => 'the owner says when' };
    const reasonWith = async (on: boolean, CommandLine: string) => {
      // Another push.mode: an unread chat lets no push through there.
      const k = { ...config(), approvals: { ask: on }, push: { mode: 'threshold', minTasks: 9 } };
      const shellContext = { k, git: none, questions, dataFolder: () => path.join(root, 'data'), configFile: () => path.join(root, 'queue.config.json'), readEnvironment: none };
      const answer = await ask(hostWith({ config: () => k }, { shellContext }), 'conv-user', 'run_command', { CommandLine });
      expect(answer.decision).toBe('deny');
      return answer.reason as string;
    };
    for (const line of [plain, `${plain} ; ls`]) {
      const on = await reasonWith(true, line);
      expect(on, line).toContain('approvals.ask is on, so no word in this chat opens it: the owner makes this push from their own terminal.');
      expect(on, line).not.toContain('own "push" in this chat');
      expect(await reasonWith(false, line), line).toContain('own "push" in this chat');
    }
  });

  describe('AGY-FIX-GUARDS-1: the folder a push runs in is the Cwd of the call', () => {
    const line = [['git', 'push'].join(' '), 'origin', 'main'].join(' ');
    const TIP = 'a1'.repeat(20);
    /** The answer to a push with this Cwd; the checks of what is sent find nothing, the question about the owner's word is the real one. */
    const send = async (Cwd: string | undefined, rows: AG.Row[] | null, push: Row = {}) => {
      const home = fs.mkdtempSync(path.join(path.dirname(root), 'cwd-home-'));
      const { ownerPushQuestion } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
      const none = () => null;
      const git = (_cwd: string, args: string[]) => (args[0] === 'rev-parse' && !args.at(-1)?.startsWith('refs/tags/') ? TIP : null);
      const questions = { pushVerdict: none, secretQuestion: none, controlsQuestion: none, trackingDeny: none, batchQuestion: none, tagOnBase: none, ownerPushQuestion: (at: string, k: object, x: object) => ownerPushQuestion(at, k, x, git) };
      const k = { ...config(), approvals: {}, push };
      const { configFile, dataFolder } = guardContext();
      const host = hostWith({ config: () => k }, { shellContext: { k, git, questions, readEnvironment: none, configFile, dataFolder }, onNote: none });
      const raw = {
        hookEventName: 'PreToolUse', conversationId: AG.CONV, cwd: root, workspacePaths: [root],
        transcriptPath: rows && AG.writeTranscript(home, rows), toolCall: { id: 't', name: 'run_command', args: { CommandLine: line, ...(Cwd === undefined ? {} : { Cwd }) } },
      };
      return hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) });
    };
    const yes = () => [AG.asks('Should I push main at a1a1a1a?'), AG.says('yes')];

    it("a push in another repository is refused in every push.mode, with the owner's word for this project and with a chat nobody can read", async () => {
      for (const mode of ['owner', 'threshold', 'per-merge'])
        for (const rows of [[AG.says('push')], yes(), null])
          for (const Cwd of [outside, path.join('..', 'other'), path.dirname(root)]) {
            const answer = await send(Cwd, rows, { mode });
            expect(answer.decision, `${mode} ${Cwd}`).toBe('deny');
            expect(answer.reason, `${mode} ${Cwd}`).toMatch(/workdir of this push is not in this project's repository/);
          }
    });

    it('an approved push passes with one yes from a subfolder, as from the project folder and with a blank Cwd', async () => {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      for (const Cwd of ['src', path.join(root, 'src'), root, ' ', undefined]) expect(await send(Cwd, yes()), String(Cwd)).toEqual({});
      expect((await send('src', [AG.asks('Should I push main at b2b2b2b?'), AG.says('yes')])).reason).toContain('own "push" in this chat');
    });
  });

  it('away mode: a control file write of the main session is a deny that queues the ask', async () => {
    const folder = path.join(root, 'away-data');
    fs.mkdirSync(folder);
    const config_ = () => ({ ...config(), approvals: { ask: true, mode: 'queue' } });
    const answer = await ask(hostWith({ config: config_, dataFolder: () => folder }), 'conv-user', 'write_file', { Path: path.join(root, 'CLAUDE.md') });
    expect(answer.decision).toBe('deny');
    const [queued] = Object.values(JSON.parse(fs.readFileSync(path.join(folder, 'queued-asks.json'), 'utf8'))) as { command?: string }[];
    expect(queued.command).toBe(`Write ${path.join(root, 'CLAUDE.md')} (proposed write)`);
    fs.rmSync(folder, { recursive: true });
  });

  it('textNaming: only a file with the id is given, and an id JSON may write another way is never searched for', () => {
    const file = path.join(root, 'data', 'naming.jsonl');
    fs.writeFileSync(file, startRow('conv-a', 'track'));
    expect(textNaming(file, 'conv-a')).toContain('conv-a');
    expect(textNaming(file, 'conv-b')).toBe('');
    expect(textNaming(file, 'conv "b"')).toContain('conv-a');
    expect(() => textNaming(path.join(root, 'data', 'none'), 'conv-a')).toThrow('ENOENT');
  });

  it('outside a queue project every call passes, also a guarded name, and neither queue nor log is read (AC4)', async () => {
    const unread = () => {
      throw new Error('not to be read');
    };
    const host = hostWith({ queue: unread, logText: unread });
    expect(await ask(host, 'conv-user', 'write_file', { Path: path.join(outside, '.agents', 'hooks.json') }, outside)).toEqual({});
    expect(await ask(host, 'conv-user', 'run_command', { CommandLine: 'git push origin main' }, outside)).toEqual({});
  });

  it('an unreadable queue or log is a refusal, never "not a queue run"; the other events still pass', async () => {
    for (const reads of [{ logText: () => { throw new Error('locked'); } }, { queue: () => { throw new Error('broken'); } }]) {
      const host = hostWith(reads);
      await expect(ask(host, 'conv-user', 'write_file', { Path: path.join(root, 'src', 'a.js') })).rejects.toThrow(/locked|broken/);
      const raw = { hookEventName: 'PreInvocation', conversationId: 'conv-user', cwd: root };
      expect(await hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) })).toEqual({});
    }
  });

  /** A linked worktree of the project as git writes one: `head` is the HEAD file's text, a branch in it exists. */
  const worktree = (name: string, head: string) => {
    const common = path.join(root, '.git');
    const git = path.join(common, 'worktrees', name);
    const top = path.join(root, '.claude', 'worktrees', name);
    for (const dir of [git, top, path.join(common, 'objects')]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(git, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(git, 'HEAD'), `${head}\n`);
    fs.writeFileSync(path.join(top, '.git'), `gitdir: ${git}\n`);
    if (head.startsWith('ref: ')) {
      const ref = path.join(common, head.slice('ref: '.length));
      fs.mkdirSync(path.dirname(ref), { recursive: true });
      fs.writeFileSync(ref, `${'a'.repeat(40)}\n`);
    }
    return top;
  };
  const queueWith = (attempt: Row) => ({
    queue: () => ({ tasks: [{ id: 'T-9', attempts: [{ id: 'a1', client: 'antigravity', state: 'running', launched: { at: '2026-12-22T10:00:00.000Z', role: 'track' }, ...attempt }] }] }),
  });
  const contextOf = async (host: ReturnType<typeof hostWith>, conversationId: string, at: string) => {
    const { role, agentType } = await host.resolveContext({ hookEventName: 'PreToolUse', conversationId, cwd: at, workspacePaths: [at] });
    return `${role} ${agentType}`;
  };

  it('a queue task worktree is never the main session: by folder name in any case or by branch, launched or not', async () => {
    const branch = 'ref: refs/heads/queue/T-9';
    const own = worktree('queue-T-9', branch);
    const file = { Path: path.join(root, 'data', 'queue.json') };
    for (const attempt of [{}, { state: 'ended' }, { client: 'codex' }, { launched: undefined }]) {
      expect((await ask(hostWith(queueWith(attempt)), 'conv-new', 'write_file', file, own)).decision, JSON.stringify(attempt)).toBe('deny');
    }
    const nested = path.join(own, 'sub');
    fs.mkdirSync(path.join(nested, '.git'), { recursive: true });
    const queueTrees = [
      worktree('QUEUE-t-9-2', 'ref: refs/heads/feature/x'),
      worktree('agent-1', branch),
      worktree('agent-2', 'a'.repeat(40)), // detached, as a track leaves it at a handover (lib/autonomy.js trackWorktreeVerdict)
      nested, // a repository made inside the worktree hides neither the task nor the project
    ];
    // Guarded as a track: a type the push guard does not know is unguarded by default (lib/agentGuard.js).
    for (const at of queueTrees) expect(await contextOf(hostWith(), 'conv-new', at), at).toBe('helper track');
    // The main tree, whatever branch it is on, stays the main session.
    fs.writeFileSync(path.join(root, '.git', 'HEAD'), `${branch}\n`);
    expect(await contextOf(hostWith(), 'conv-new', root)).toBe('orchestrator null');
  });

  /** What a run in this folder gets for a guarded write and a forced push, and the project the host entered. */
  const guardedIn = async (at: string, workspacePaths = [at], reads: Row = {}) => {
    const entered: string[] = [];
    const host = hostWith(reads, { enter: (dir: string) => entered.push(dir) });
    const calls: [string, object][] = [
      ['write_file', { Path: path.join(root, 'data', 'queue.json') }],
      ['run_command', { CommandLine: ['git', 'push', '--force', 'origin', 'main'].join(' ') }],
    ];
    const answers: (string | undefined)[] = [];
    for (const [name, args] of calls) {
      const raw = { hookEventName: 'PreToolUse', conversationId: 'conv-new', cwd: at, workspacePaths, toolCall: { id: 't', name, args } };
      answers.push((await hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) })).decision);
    }
    return { answers, entered: [...new Set(entered)] };
  };
  const denied = () => ({ answers: ['deny', 'deny'], entered: [root] });

  it('a rewritten .git in a worktree turns no guard off: the project is the folder above .claude/worktrees (security#2 H1)', async () => {
    const top = worktree('agent-3', 'ref: refs/heads/feature/x');
    const dotGit = path.join(top, '.git');
    fs.writeFileSync(dotGit, `gitdir: ${path.join(outside, '.git')}\n`); // another repository
    expect(await guardedIn(top)).toEqual(denied());
    fs.writeFileSync(dotGit, 'no git file\n');
    expect(await guardedIn(path.join(top, 'src'))).toEqual(denied());
    fs.rmSync(dotGit);
    expect(await guardedIn(top)).toEqual(denied());
    // A repository of its own, with a config of its own that would be read instead of the project's.
    fs.mkdirSync(dotGit);
    fs.writeFileSync(path.join(top, 'queue.config.json'), '{}');
    expect(await guardedIn(top)).toEqual(denied());
  });

  /** A queue project the run made beside the real one, with a repository of its own in a worktree folder: { made, x }. */
  const runMade = (name: string) => {
    const made = path.join(path.dirname(root), name);
    const x = path.join(made, '.claude', 'worktrees', 'x');
    for (const dir of [path.join(made, '.git'), path.join(x, '.git')]) fs.mkdirSync(dir, { recursive: true });
    for (const dir of [made, x]) fs.writeFileSync(path.join(dir, 'queue.config.json'), '{}');
    return { made, x };
  };
  /** The answers to calls that pass in one project, and what the host entered. */
  const harmlessIn = async (conversationId: string, at: string, workspacePaths: string[], env: Row = {}, extra: Row = {}) => {
    const entered: string[] = [];
    const host = hostWith({}, { env, ...extra,enter: (dir: string) => entered.push(dir) });
    const answers: { decision?: string; reason?: string }[] = [];
    for (const [name, args] of [['write_file', { Path: path.join(root, 'src', 'a.js') }], ['read_file', { Path: path.join(root, 'src', 'a.js') }], ['run_command', { CommandLine: 'git status' }], ['search_web', {}]]) {
      const raw = { hookEventName: 'PreToolUse', conversationId, cwd: at, workspacePaths, toolCall: { id: 't', name, args } };
      answers.push(await hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) }));
    }
    return { answers, entered: [...new Set(entered)] };
  };

  it('AC1: a call with cwd in a run-made project and the real worktree in workspacePaths is denied, and neither project is entered', async () => {
    const top = worktree('agent-6', 'ref: refs/heads/feature/x');
    const { made, x } = runMade('made-1');
    for (const [at, folders] of [[x, [top]], [made, [top]], [path.join(x, 'src'), [x, top]], [top, [made]], [made, [root]]] as [string, string[]][]) {
      expect(await guardedIn(at, folders), at).toEqual({ answers: ['deny', 'deny'], entered: [] });
      for (const id of ['conv-new', 'conv-track', 'conv-user']) {
        const { answers, entered } = await harmlessIn(id, at, folders);
        expect(answers.map((a) => a.decision), `${id} ${at}`).toEqual(['deny', 'deny', 'deny', 'deny']);
        for (const a of answers) expect(a.reason).toContain('more than one queue project');
        expect(entered).toEqual([]);
      }
    }
  });

  it('AC2: a junction in an outside .claude/worktrees folder that points into the real worktree is denied', async () => {
    const top = worktree('agent-7', 'ref: refs/heads/feature/x');
    const { made } = runMade('made-2');
    const link = path.join(made, '.claude', 'worktrees', 'link');
    fs.symlinkSync(top, link, 'junction');
    for (const folders of [[link], [top], []]) {
      expect(await guardedIn(link, folders)).toEqual({ answers: ['deny', 'deny'], entered: [] });
      expect((await harmlessIn('conv-new', link, folders)).answers[0].reason).toContain('more than one queue project');
    }
    // The outside folder is no queue project: only the real one is left, and it judges the call as before.
    fs.rmSync(path.join(made, 'queue.config.json'));
    const { answers, entered } = await guardedIn(link);
    expect(answers).toEqual(['deny', 'deny']);
    expect(entered.map((d) => d.toLowerCase())).toEqual([root.toLowerCase()]);
    expect((await harmlessIn('conv-new', link, [link])).answers).toEqual([{}, {}, {}, {}]);
  });

  it('AC3: folders that all belong to one project, nested worktrees and other spellings included, get the same answer as before', async () => {
    const top = worktree('agent-8', 'ref: refs/heads/feature/x');
    const nested = path.join(top, '.claude', 'worktrees', 'inner');
    // Both the worktree and the one nested in it are repositories of their own, with a config.
    fs.rmSync(path.join(top, '.git'));
    for (const dir of [top, nested]) {
      fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'queue.config.json'), '{}');
    }
    for (const folders of [[nested], [top], [root], [top, nested, root], [outside]]) {
      expect(await guardedIn(nested, folders), folders.join()).toEqual(denied());
      expect(await harmlessIn('conv-new', nested, folders), folders.join()).toEqual({ answers: [{}, {}, {}, {}], entered: [root] });
    }
    const alias = path.join(path.dirname(root), 'alias');
    fs.symlinkSync(root, alias, 'junction');
    const spellings = [`${root}${path.sep}`, root.replace(/\\/g, '/'), path.join(root, 'src'), alias];
    if (process.platform === 'win32') spellings.push(root.toUpperCase());
    for (const other of spellings) {
      expect((await harmlessIn('conv-user', root, [other])).answers, other).toEqual([{}, {}, {}, {}]);
      expect((await harmlessIn('conv-user', other, [root])).answers, other).toEqual([{}, {}, {}, {}]);
    }
  });

  const passes = [{}, {}, {}, {}];
  const refused = async (at: string, folders: string[], env: Row = {}, extra: Row = {}) => {
    const { answers, entered } = await harmlessIn('conv-user', at, folders, env, extra);
    expect(answers.map((a) => a.decision), `${at} | ${folders.join()}`).toEqual(['deny', 'deny', 'deny', 'deny']);
    expect(answers[0].reason).toContain('more than one queue project');
    expect(entered).toEqual([]);
  };

  it('two projects open and no worktree among the folders: the project of the cwd judges when the workspace names it too', async () => {
    const { made } = runMade('second-1');
    for (const at of [root, path.join(root, 'src'), made]) {
      for (const folders of [[root, made], [made, root]]) {
        expect(await harmlessIn('conv-user', at, folders), `${at} | ${folders.join()}`).toEqual({ answers: passes, entered: [at === made ? made : root] });
      }
    }
    // The guards of that project are on: a queue agent's write of its queue file meets the write guard.
    const host = hostWith();
    const raw = { hookEventName: 'PreToolUse', conversationId: 'conv-track', cwd: root, workspacePaths: [root, made], toolCall: { id: 't', name: 'write_file', args: { Path: path.join(root, 'data', 'queue.json') } } };
    expect((await hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) })).reason).toContain('Write guard: queue.json');
    // A project only the cwd names, and a cwd in neither project.
    await refused(made, [root]);
    await refused(root, [made]);
    await refused(outside, [root, made]);
    // So is a plain repository that a QUEUE variable makes active: it is open too, but no project of the two.
    await refused(outside, [outside, root, made], { QUEUE_SESSION: 's' });
  });

  it('two projects open: the project that was checked is the one entered, also for a cwd that is a link or a /c/ spelling', async () => {
    const { made } = runMade('second-4');
    // A junction outside both, to a folder in one of them: as written it names no project.
    const link = path.join(path.dirname(root), 'into-project');
    fs.mkdirSync(path.join(root, 'linked'), { recursive: true });
    fs.symlinkSync(path.join(root, 'linked'), link, 'junction');
    for (const folders of [[root, made], [made, root]]) {
      expect(await harmlessIn('conv-user', link, folders), folders.join()).toEqual({ answers: passes, entered: [root] });
    }
    if (process.platform !== 'win32') return;
    const gitBash = (dir: string) => `/${dir[0].toLowerCase()}${dir.slice(2).replace(/\\/g, '/')}`;
    for (const folders of [[root, made], [gitBash(made), gitBash(root)]]) {
      const { answers, entered } = await harmlessIn('conv-user', gitBash(root), folders);
      expect(answers).toEqual(passes);
      expect(entered.map((d) => d.toLowerCase())).toEqual([root.toLowerCase()]);
    }
    await refused(gitBash(made), [gitBash(root)]);
  });

  it('two projects open and a worktree among the folders, or one folder that names both: denied', async () => {
    const { made, x } = runMade('second-2');
    const top = worktree('agent-9', 'ref: refs/heads/feature/x');
    const elsewhere = path.join(path.dirname(root), 'wt-second');
    fs.mkdirSync(elsewhere);
    fs.copyFileSync(path.join(top, '.git'), path.join(elsewhere, '.git'));
    for (const tree of [top, x, elsewhere]) {
      await refused(root, [root, made, tree]);
      await refused(tree, [root, made, tree]);
    }
    // A junction in one project that leads to a folder in the other: one project as written, the other with links resolved.
    const link = path.join(root, 'to-second');
    fs.mkdirSync(path.join(made, 'sub'));
    fs.symlinkSync(path.join(made, 'sub'), link, 'junction');
    await refused(link, [root, made]);
    fs.unlinkSync(link);
  });

  it('a plain git repository beside a queue project is no second project, whatever QUEUE variable is set; QUEUE_ROOT makes all one', async () => {
    const top = worktree('agent-10', 'ref: refs/heads/feature/x');
    for (const env of [{}, { QUEUE_SESSION: 's' }, { QUEUE_FOLDER: path.join(root, 'data') }]) {
      for (const [at, folders, dir] of [[outside, [root], root], [root, [outside], root], [top, [outside], root], [outside, [top], root]] as [string, string[], string][]) {
        expect(await harmlessIn('conv-user', at, folders, env), `${JSON.stringify(env)} ${at}`).toEqual({ answers: passes, entered: [dir] });
      }
    }
    // Only plain repositories: with a variable set the first one is the project, as before.
    expect(await harmlessIn('conv-user', outside, [outside], { QUEUE_SESSION: 's' })).toEqual({ answers: passes, entered: [outside] });
    const { made } = runMade('second-3');
    await refused(made, [top], { QUEUE_SESSION: 's' });
    await refused(made, [top]);
    // The project above a worktree of the call counts without a config too, so a run-made one is never the only one left.
    const bare = path.join(path.dirname(root), 'no-config');
    const tree = path.join(bare, '.claude', 'worktrees', 'w');
    for (const dir of [path.join(bare, '.git'), tree]) fs.mkdirSync(dir, { recursive: true });
    await refused(made, [tree], { QUEUE_SESSION: 's' });
    // Also when the worktree is not under .claude/worktrees.
    const git = path.join(bare, '.git', 'worktrees', 'far');
    const far = path.join(path.dirname(root), 'far');
    for (const dir of [git, far]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(git, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(git, 'HEAD'), `${'a'.repeat(40)}\n`);
    fs.writeFileSync(path.join(far, '.git'), `gitdir: ${git}\n`);
    await refused(made, [far], { QUEUE_SESSION: 's' });
    await refused(far, [made], { QUEUE_SESSION: 's' });
    expect(await harmlessIn('conv-new', tree, [tree], { QUEUE_SESSION: 's' })).toMatchObject({ entered: [bare] });
    for (const [at, folders] of [[made, [root]], [made, [top]], [outside, [root]]] as [string, string[]][]) {
      const { answers, entered } = await harmlessIn('conv-user', at, folders, { QUEUE_ROOT: root });
      expect(answers, at).toEqual(passes);
      expect(entered, at).toHaveLength(1);
    }
  });

  it('a cwd that is a link in the project to a folder outside it: the project that was checked is entered, not the link', async () => {
    const link = path.join(root, 'way-out');
    const plain = path.join(path.dirname(root), 'plain');
    fs.mkdirSync(plain);
    fs.symlinkSync(plain, link, 'junction');
    try {
      expect((await guardedIn(link, [root])).entered).toEqual([root]);
      expect((await guardedIn(link)).entered).toEqual([root]);
    } finally {
      fs.unlinkSync(link);
    }
  });

  it('localPath and localPaths: the win32 readings, on every platform', () => {
    for (const [p, local] of [['/c/x', 'c:/x'], ['\\c\\x', 'c:\\x'], ['/c', 'c:/'], ['/c:/x', 'c:/x'], ['C:', 'C:/'], ['C:/x', 'C:/x'], ['/cx/y', '/cx/y'], ['//c/x', '//c/x'], ['D:x', 'D:x'], ['a/b', 'a/b']])
      expect(localPath(p, 'win32'), p).toBe(local);
    for (const p of ['/c/x', '/c:/x', 'C:']) expect(localPath(p, 'linux'), p).toBe(p);

    const asked: string[] = [];
    const at = (p: string, there = true, platform = 'win32') => localPaths(p, platform === 'win32' ? 'D:\\w' : '/w', { platform, exists: (dir: string) => (asked.push(dir), there) });
    expect(at('/a/repo/f')).toEqual(['a:\\repo\\f', 'D:\\a\\repo\\f']);
    expect(at('/q/../a/f')).toEqual(['q:\\a\\f', 'D:\\a\\f']); // Windows takes the .. out before it looks
    expect(asked).toEqual(['D:\\a', 'D:\\a']);
    // An ordinary Git Bash path keeps one reading: there is no such folder on the drive.
    expect(at('/a/repo/f', false)).toEqual(['a:\\repo\\f']);
    for (const [p, local] of [['f', 'D:\\w\\f'], ['/abc/f', 'D:\\abc\\f'], ['E:/f', 'E:\\f'], ['/e:/f', 'e:\\f']]) expect(at(p), p).toEqual([local]);
    expect(at('/a/f', true, 'linux')).toEqual(['/a/f']);
  });

  // `/q/..` is `q:/..` or `C:/`, so its second reading needs no folder made at the top of the drive.
  const twice = () => `/q/..${root.slice(2).replace(/\\/g, '/')}`;
  const boardKey = () => fs.writeFileSync(path.join(root, 'data', 'board.key'), 'fake-key');

  it.runIf(process.platform === 'win32')('Windows: a cwd or tool path that is a drive or a folder on this drive is judged as both', async () => {
    // startedIn: the drive-less reading is on the drive the host started on, which is the temp folder's drive here (on the
    // CI machine the checkout is on D: and the temp folder on C:).
    expect((await ask(hostWith({}, { startedIn: root }), 'conv-track', 'write_file', { Path: 'data/queue.json' }, twice())).decision).toBe('deny');
    const readings = (p: string, base: string) => localPaths(p, base, { exists: () => true });
    const both = localInput({ cwd: root, tool: { name: 'write_file', input: { Path: '/q/f' } } }, { readings });
    expect(both.tool.paths).toEqual(['q:\\f', `${root.slice(0, 3)}q\\f`]);
    // A cwd without a drive is on the drive this process started on, also after it entered a project on another one.
    const other = localInput({ cwd: '\\work', tool: { name: 'write_file', input: { Path: 'f' } } }, { readings, startedIn: 'Q:\\start' });
    expect(other).toMatchObject({ cwd: 'Q:\\work', tool: { paths: ['Q:\\work\\f'] } });
  });

  it.runIf(process.platform === 'win32')('Windows: a path in a shell line that is a drive or a folder on this drive is judged as both', async () => {
    boardKey();
    const at = path.join(root, 'src');
    for (const line of [`cat ${twice()}/data/board.key`, `cat ${twice()}/data/*.key`, `cd ${twice()}/data; cat board.key`, `cd ${twice()}; cd data; cat board.key`, `find ${twice()}/data -name board.key -exec cat {} +`]) {
      expect((await ask(hostWith(), 'conv-track', 'run_command', { CommandLine: line }, at)).reason, line).toContain('the stored board key');
      for (const shell of ['powershell', 'bash']) expect(shellReadsBoardKey(line, { folder: path.join(root, 'data'), cwd: at, shell }), `${shell}: ${line}`).toBe(true);
    }
    // Another file, and a line that shows no content, pass as before.
    for (const line of [`cat ${twice()}/src/a.js`, `cd ${twice()}/src; cat board.key`, `ls ${twice()}/data/board.key`]) {
      expect(await ask(hostWith(), 'conv-track', 'run_command', { CommandLine: line }, at), line).toEqual({});
    }
  });

  // The same wiring on every platform: `/twice` names two folders, as `/x/...` can on Windows.
  const naming = (...folders: string[]) => (p: string, base: string) =>
    /^[\\/]twice(?:[\\/]|$)/.test(p) ? folders.map((dir) => path.join(dir, p.slice('/twice'.length))) : localPaths(p, base);

  it('a cwd, a tool path, a text in a read and a working folder with two readings are judged as both', async () => {
    boardKey();
    for (const readings of [naming(outside, root), naming(root, outside)]) {
      const reasonOf = async (name: string, args: object, at = root) => (await ask(hostWith({}, { readings }), 'conv-track', name, args, at)).reason;
      expect(await reasonOf('write_file', { Path: 'data/queue.json' }, '/twice')).toContain('Write guard: queue.json');
      expect(await reasonOf('write_file', { Path: '/twice/data/queue.json' })).toContain('Write guard: queue.json');
      expect(await reasonOf('read_file', { Other: '/twice/data/board.key' })).toContain('the stored board key');
      expect(await reasonOf('read_file', { Other: 'data/board.key' }, '/twice')).toContain('the stored board key');
      expect(await reasonOf('run_command', { CommandLine: 'cat data/board.key', Cwd: '/twice' }, path.join(root, 'src'))).toContain('the stored board key');
      expect(await reasonOf('run_command', { CommandLine: 'cat data/board.key' }, '/twice')).toContain('the stored board key');
    }
  });

  it('project selection counts both readings of a workspace folder and of the cwd', async () => {
    const { made } = runMade('second-5');
    const top = worktree('agent-12', 'ref: refs/heads/feature/x');
    for (const pair of [[outside, top], [top, outside]]) await refused(made, ['/twice'], {}, { readings: naming(...pair) });
    // The workspace names the cwd's project with one of its readings: that project judges.
    for (const pair of [[made, root], [root, made]]) {
      const readings = naming(...pair);
      expect(await harmlessIn('conv-user', root, ['/twice'], {}, { readings }), pair.join()).toEqual({ answers: passes, entered: [root] });
      // A cwd that names two projects has no project of its own, though the workspace has both open.
      await refused('/twice', [root, made], {}, { readings });
    }
  });

  it('a cwd without a drive is read from the folder this process started in, before and after it entered the project', async () => {
    const bases: string[] = [];
    const readings = (p: string, base: string) => (p === '/no-drive' ? (bases.push(base), [root]) : localPaths(p, base));
    const { answers } = await harmlessIn('conv-user', '/no-drive', [], {}, { readings, startedIn: outside });
    expect(answers).toEqual(passes);
    expect(bases.length).toBeGreaterThan(4);
    expect(new Set(bases)).toEqual(new Set([outside]));
  });

  it.runIf(process.platform === 'win32')('Windows: a text in a read that is a drive or a folder on this drive is judged as both', async () => {
    boardKey();
    expect((await ask(hostWith(), 'conv-track', 'read_file', { Other: `${twice()}/data/board.key` })).reason).toContain('the stored board key');
  });

  it.runIf(process.platform === 'win32')('Windows: a working folder that is a drive or a folder on this drive is judged as both', async () => {
    boardKey();
    expect((await ask(hostWith(), 'conv-track', 'run_command', { CommandLine: 'cat data/board.key', Cwd: twice() }, path.join(root, 'src'))).reason).toContain('the stored board key');
    expect(shellDirs({ cwd: root, tool: { input: { Cwd: twice() } } })).toContain(root);
  });

  it('a workspace folder given as a file: URL or relative to the cwd counts; one that cannot be read is a refusal in a project', async () => {
    const { made } = runMade('made-3');
    const top = worktree('agent-11', 'ref: refs/heads/feature/x');
    const url = pathToFileURL(top).href;
    const encoded = `file:///${encodeURIComponent(top.replace(/\\/g, '/').replace(/^\//, ''))}`;
    for (const folder of [url, encoded, path.relative(made, top)]) await refused(made, [folder]);
    for (const folder of [url, encoded]) expect(await guardedIn(outside, [folder]), folder).toEqual(denied());
    const unread = await harmlessIn('conv-user', root, ['file://%zz']);
    expect(unread.answers.map((a) => a.decision)).toEqual(['deny', 'deny', 'deny', 'deny']);
    expect(unread.answers[0].reason).toContain('cannot be read as a path');
    expect(unread.entered).toEqual([]);
    // Relative to the folder the client has on that drive, which nobody here knows.
    expect((await harmlessIn('conv-user', root, ['D:x'])).answers[0].reason).toContain('cannot be read as a path');
    expect((await harmlessIn('conv-user', outside, ['file://%zz'])).answers).toEqual(passes); // no queue project: nothing is decided
  });

  it.runIf(process.platform === 'win32')('Windows: /c/x and /c:/x are C:/x for the cwd, a path and a Cwd argument', async () => {
    fs.writeFileSync(path.join(root, 'data', 'board.key'), 'fake-key');
    const rest = root.slice(2).replace(/\\/g, '/');
    const drive = root[0].toLowerCase();
    const files = ['write_file', { Path: 'data/queue.json' }] as const;
    for (const form of [`/${drive}${rest}`, `/${drive}:${rest}`]) {
      const { made } = runMade('made-4');
      await refused(made, [form]);
      expect((await ask(hostWith(), 'conv-track', ...files, form)).decision, form).toBe('deny');
      expect((await ask(hostWith(), 'conv-track', 'write_file', { Path: `/${drive}${rest}/data/queue.json` }, form)).decision, form).toBe('deny');
      for (const [tool, args] of [['read_file', { Path: 'data/board.key' }], ['read_file', { Other: `/${drive}${rest}/data/board.key` }], ['run_command', { CommandLine: 'cat data/board.key', Cwd: form }]] as [string, object][]) {
        expect((await ask(hostWith(), 'conv-track', tool, args, form)).reason, `${form} ${tool}`).toContain('the stored board key');
      }
    }
  });

  // This process runs in a queue project (this repository), which `C:` without a slash would name.
  it.runIf(process.platform === 'win32')('Windows: a drive root is not the folder this process is in', async () => {
    const drive = process.cwd().slice(0, 2);
    for (const at of [`${drive}\\`, `/${drive[0].toLowerCase()}`]) expect((await harmlessIn('conv-user', at, [])).entered, at).toEqual([]);
  });

  it('a switched branch in any folder under .claude/worktrees never makes the run the main session (security#2 M1)', async () => {
    for (const [name, head] of [['agent-4', 'ref: refs/heads/feature/x'], ['mine', 'ref: refs/heads/main']]) {
      const top = worktree(name, head);
      expect(await contextOf(hostWith(), 'conv-new', top), name).toBe('helper track');
      expect(await guardedIn(top), name).toEqual(denied());
    }
  });

  it('a deleted output file of the client never makes a run in a worktree the main session (security#2 M1)', async () => {
    const top = worktree('agent-5', 'ref: refs/heads/feature/x');
    const output_file = path.join(root, 'data', 'gone.jsonl');
    const launched = { at: '2026-12-22T10:00:00.000Z', role: 'track', output_file };
    fs.writeFileSync(output_file, `${JSON.stringify({ event: 'init', conversation_id: 'conv-new', init: {} })}\n`);
    expect(await contextOf(hostWith(queueWith({ launched })), 'conv-new', top)).toBe('track track');
    fs.rmSync(output_file);
    expect(await contextOf(hostWith(queueWith({ launched })), 'conv-new', top)).toBe('helper track');
    expect(await guardedIn(top, [top], queueWith({ launched }))).toEqual(denied());
  });

  it('a worktree outside .claude/worktrees is judged by its branch, also a running task on an older branch prefix', async () => {
    const elsewhere = (name: string, head: string) => {
      const top = path.join(path.dirname(root), name);
      fs.mkdirSync(top, { recursive: true });
      fs.copyFileSync(path.join(worktree(name, head), '.git'), path.join(top, '.git'));
      return top;
    };
    expect(await contextOf(hostWith(), 'conv-new', elsewhere('wt-own', 'ref: refs/heads/feature/x'))).toBe('orchestrator null');
    expect(await contextOf(hostWith(), 'conv-new', elsewhere('wt-queue', 'ref: refs/heads/queue/T-9'))).toBe('helper track');
    const old = elsewhere('wt-old', 'ref: refs/heads/old/T-9');
    const tasks = queueWith({}).queue().tasks.map((t) => ({ ...t, branch: 'old/T-9' }));
    expect(await contextOf(hostWith({ queue: () => ({ tasks }) }), 'conv-new', old)).toBe('track track');
  });

  it("the queue's launch record wins over a row in the time log, by id and by worktree", async () => {
    const output_file = path.join(root, 'data', 'out.jsonl');
    fs.writeFileSync(output_file, `${JSON.stringify({ event: 'init', conversation_id: 'conv-track', init: {} })}\n`);
    const launched = { at: '2026-12-22T10:00:00.000Z', role: 'reviewer' };
    // The log row of conv-track says track.
    const byId = hostWith(queueWith({ launched: { ...launched, output_file } }));
    expect(await contextOf(byId, 'conv-track', root)).toBe('reviewer reviewer');
    expect((await ask(byId, 'conv-track', 'write_file', { Path: path.join(root, 'src', 'a.js') })).reason).toContain('Read-only guard');
    const byTree = hostWith(queueWith({ launched }));
    for (const name of ['queue-T-9', 'QUEUE-t-9-2', 'agent-1']) {
      expect(await contextOf(byTree, 'conv-track', path.join(root, '.claude', 'worktrees', name)), name).toBe('reviewer reviewer');
    }
    // An output file that is there but cannot be read could be this conversation's: a refusal, not the main session.
    const unread = hostWith(queueWith({ launched: { ...launched, output_file: path.join(root, 'data') } }));
    await expect(contextOf(unread, 'conv-user', root)).rejects.toThrow('EISDIR');
    expect(await contextOf(hostWith(queueWith({ launched: { ...launched, output_file: path.join(root, 'none') } })), 'conv-user', root)).toBe('orchestrator null');
  });

  it('an agent type the hooks do not know is a guarded helper, and a row can never name the orchestrator', async () => {
    const host = hostWith({ logText: () => startRow('conv-a', 'orchestrator') + startRow('conv-b', 'own-helper') + startRow('conv-c', 'ravenseat:reviewer') });
    expect(await contextOf(host, 'conv-a', root)).toBe('helper track');
    expect(await contextOf(host, 'conv-b', root)).toBe('helper track');
    expect(await contextOf(host, 'conv-c', root)).toBe('reviewer ravenseat:reviewer');
  });

  it('the project is found from workspacePaths when cwd is outside it, and is made the process folder', async () => {
    const entered: string[] = [];
    const host = hostWith({}, { enter: (dir: string) => entered.push(dir) });
    const raw = (workspacePaths: string[]) => ({
      hookEventName: 'PreToolUse', conversationId: 'conv-track', cwd: outside, workspacePaths,
      toolCall: { id: 't', name: 'write_file', args: { Path: path.join(root, 'data', 'queue.json') } },
    });
    const answer = async (r: ReturnType<typeof raw>) => hooks.evaluate(r, { policy: host.decide, runContext: await host.resolveContext(r) });
    expect((await answer(raw([outside, root]))).decision).toBe('deny');
    expect(entered).toEqual([root]);
    expect(await answer(raw([outside]))).toEqual({});
    expect(entered).toEqual([root]);
  });

  it('a shell line is judged in every folder it may run in, and an ask is not hidden by a later pass', async () => {
    const answers: Record<string, object | null> = {};
    const seen: string[] = [];
    const decideShell = (p: { cwd: string }) => (seen.push(p.cwd), answers[p.cwd] ?? null);
    const host = hostWith({}, { guards: async () => ({ decideShell }) });
    const second = path.join(root, 'src');
    const run = () => ask(host, 'conv-track', 'run_command', { CommandLine: 'git status', Cwd: 'src' });
    answers[second] = { decision: 'deny', reason: 'second', rule: 'r' };
    expect(await run()).toEqual({ decision: 'deny', reason: 'second' });
    expect(seen).toEqual([root, second]);
    delete answers[second];
    answers[root] = { decision: 'ask', reason: 'first', rule: 'r' };
    expect(await run()).toMatchObject({ decision: 'deny', reason: expect.stringContaining('first') });
    expect(seen).toHaveLength(4);
  });

  it('the stored board key is closed to a queue agent and to the main session, by read_file and in a shell line', async () => {
    const key = path.join(root, 'data', 'board.key');
    fs.writeFileSync(key, 'fake-key');
    recorded.length = 0;
    const calls: [string, object][] = [
      ['read_file', { Path: key }],
      ['read_file', { OtherName: 'data/board.key' }],
      ['run_command', { CommandLine: 'cat data/board.key' }],
      ['run_command', { CommandLine: `cat ${path.join('data', 'board.key')}` }], // backslashes on Windows
      ['run_command', { CommandLine: `cat ${path.join('..', 'data', 'board.key')}`, Cwd: 'src' }],
    ];
    for (const [tool, args] of calls) {
      for (const id of ['conv-track', 'conv-user']) expect((await ask(hostWith(), id, tool, args)).reason, `${id} ${JSON.stringify(args)}`).toContain('the stored board key');
    }
    expect(recorded.map((r) => `${r.guard} ${r.rule}`)).toEqual(calls.flatMap(() => ['secrets key-file-read', 'secrets key-file-read']));
    expect(await ask(hostWith(), 'conv-track', 'read_file', { Path: path.join(root, 'src', 'a.js') })).toEqual({});
  });

  it('read_file with the board key in an array, an object or a file:// argument is denied to a queue agent (security#2 L1)', async () => {
    const key = path.join(root, 'data', 'board.key');
    fs.writeFileSync(key, 'fake-key');
    const forms: object[] = [
      { Files: ['src/a.js', 'data/board.key'] },
      { Target: { file: { name: key } } },
      { Files: { 'data/board.key': true } },
      { Uri: pathToFileURL(key).href },
      { Uri: pathToFileURL(key).href.replace('board.key', 'board%2Ekey') },
      { Uri: 'file://data/board.key' },
      { Path: path.join(root, 'src', 'a.js'), Also: ['data/board.key'] }, // a known path beside it hides nothing
    ];
    for (const args of forms) {
      for (const id of ['conv-track', 'conv-user']) expect((await ask(hostWith(), id, 'read_file', args)).reason, `${id} ${JSON.stringify(args)}`).toContain('the stored board key');
    }
    for (const args of [{ Files: ['src/a.js', 7, null] }, { Uri: 'file://src/a%2Ejs' }, { Uri: pathToFileURL(path.join(root, 'src', 'a b.js')).href }]) {
      expect(await ask(hostWith(), 'conv-track', 'read_file', args), JSON.stringify(args)).toEqual({});
    }
    // A list so long that the time runs out is not let through half read.
    const late = hostWith({}, { elapsed: () => BUDGET_MS });
    expect((await ask(late, 'conv-track', 'read_file', { Files: ['a', 'b'] })).reason).toContain('ran out of time');
  });

  it('AC4: read_file with an encoded file URL that names the board key or cannot be decoded is denied to a queue agent', async () => {
    fs.writeFileSync(path.join(root, 'data', 'board.key'), 'fake-key');
    const whole = pathToFileURL(root).href;
    const slashed = root.replace(/\\/g, '/').replace(/^\//, '');
    const cases: [string, string][] = [
      // Every spelling a URL parser takes, with a separator that is encoded.
      ...[`file:/${slashed}%2Fdata/board.key`, `file:////${slashed}%2Fdata/board.key`, `file:\\\\\\${slashed}%2Fdata/board.key`, `\u0001fi\tle:///${slashed}%2Fdata/board.key`, `FILE://localhost/${slashed}%5Cdata/board.key`].map((u): [string, string] => [u, 'the stored board key']),
      ...['file://data/board%2Ekey', 'file:data/board%2Ekey', 'file://data%2Fboard.key', 'file://data/board%2Ekey?a#b', ' file://data/board.key', `${whole}%2Fdata%2Fboard.key`].map((u): [string, string] => [u, 'the stored board key']),
      ...['file://%zz', 'file:data/%', `${whole}/src/%FF.js`].map((u): [string, string] => [u, 'cannot be decoded']),
    ];
    for (const [Uri, why] of cases) {
      for (const args of [{ Uri }, { Files: ['src/a.js', { Uri }] }]) {
        for (const id of ['conv-track', 'conv-user']) {
          const answer = await ask(hostWith(), id, 'read_file', args);
          expect(answer.decision, `${id} ${JSON.stringify(args)}`).toBe('deny');
          expect(answer.reason, `${id} ${JSON.stringify(args)}`).toContain(why);
        }
      }
    }
  });

  it('AC5: a read_file with a long Paths list checks the arguments once per call', async () => {
    let lookups = 0;
    const host = hostWith({ dataFolder: () => (lookups++, path.join(root, 'data')) });
    const Paths = Array.from({ length: 40 }, (_, i) => path.join(root, 'src', `f${i}.js`));
    expect(await ask(host, 'conv-track', 'read_file', { Paths })).toEqual({});
    expect(lookups).toBe(40); // one per file, not one per file and argument
    const last = [...Paths, path.join(root, 'data', 'board.key')];
    expect((await ask(host, 'conv-track', 'read_file', { Paths: last })).reason).toContain('the stored board key');
  });

  it('a shell line meets the push guard, a refusal is logged without the line, and a check out of time is a deny', async () => {
    const line = ['git', 'push', '--force', 'origin', 'main'].join(' ');
    recorded.length = 0;
    expect((await ask(hostWith(), 'conv-track', 'run_command', { CommandLine: line })).decision).toBe('deny');
    expect((await ask(hostWith(), 'conv-track', 'manage_task', { Action: 'send_input', Input: line })).decision).toBe('deny');
    expect(recorded).toHaveLength(2);
    const log = path.join(root, 'data', 'guard-rows.jsonl');
    const logged = hostWith({}, { record: (row: Row) => guardLog.recordHook(row, { log }) });
    await ask(logged, 'conv-track', 'run_command', { CommandLine: line });
    expect(fs.readFileSync(log, 'utf8')).toContain('"push"');
    expect(fs.readFileSync(log, 'utf8')).not.toContain('--force');
    expect(recorded[0]).toMatchObject({ guard: 'push', decision: 'deny', input: { agent: { id: 'conv-track', type: 'track' } } });
    expect(await ask(hostWith(), 'conv-track', 'run_command', { CommandLine: 'git status' })).toEqual({});
    const late = hostWith({}, { elapsed: () => BUDGET_MS });
    expect((await ask(late, 'conv-track', 'run_command', { CommandLine: 'git status' })).reason).toContain('ran out of time');
    expect((await ask(late, 'conv-track', 'write_file', { Path: path.join(root, 'src', 'a.js') })).reason).toContain('ran out of time');
    // Between the old budget and the new: a deny with the way on in an old hook, an answer in a new one.
    const between = (budgetMs?: number) => ask(hostWith({}, { elapsed: () => 6000, ...(budgetMs ? { budgetMs } : {}) }), 'conv-track', 'run_command', { CommandLine: 'git status' });
    expect((await between()).reason).toContain('ravenseat setup --client antigravity --apply');
    expect(await between(BUDGET_MS)).toEqual({});
    expect(await ask(late, 'conv-track', 'read_file', { Path: path.join(root, 'src', 'a.js') })).toEqual({});
    // The budget has to end before the bridge's own, or Antigravity kills the hook and lets the call through.
    expect(BUDGET_MS).toBeLessThan(bridge.TOTAL_TIMEOUT_MS);
  });

  it('a command outside the sandbox and text typed into a running program: ordinary lines pass, a push, a state file and an owner answer do not (SELF-AGY-1)', async () => {
    const forms: [string, (line: string) => object][] = [
      ['run_command', (CommandLine) => ({ CommandLine, BypassSandbox: true })],
      ['send_command_input', (Input) => ({ CommandId: 'c1', Input: `${Input}\n` })],
      ['manage_task', (Input) => ({ Action: 'send_input', Input: `${Input}\n` })],
    ];
    const refused = [
      ['git', 'push', '--force', 'origin', 'main'].join(' '),
      'echo {} > data/queue.json',
      'ravenseat resolve Q-1 --choice 1 --by owner',
    ];
    for (const [tool, args] of forms) {
      for (const line of refused) expect((await ask(hostWith(), 'conv-track', tool, args(line))).decision, `${tool}: ${line}`).toBe('deny');
      for (const line of ['git status', 'npm test', 'yes']) expect(await ask(hostWith(), 'conv-track', tool, args(line)), `${tool}: ${line}`).toEqual({});
    }
    // Nothing to read is no reason to refuse, also when the check is out of time.
    const late = hostWith({}, { elapsed: () => BUDGET_MS });
    for (const host of [hostWith(), late]) for (const args of [{}, { Terminate: true }]) expect(await ask(host, 'conv-track', 'send_command_input', args)).toEqual({});
    expect((await ask(late, 'conv-track', 'send_command_input', { Input: 'yes\n' })).reason).toContain('ran out of time');
  });
});

describe('antigravity bridge', () => {
  const envelope = preTool('conv-1', 'run_command', { CommandLine: 'git status' });
  const runContext = { client: 'antigravity', session: 'conv-1', role: 'track' };
  const sink = () => {
    const s = { text: '', write: (x: string) => (s.text += x) };
    return s;
  };

  it('answers with the policy decision, and redacts a failing policy error', async () => {
    const out = sink();
    const err = sink();
    const deny = { resolveContext: () => runContext, decide: () => ({ kind: 'deny', reason: 'Blocked by test' }) };
    expect(await bridge.run({ input: Readable.from([JSON.stringify(envelope)]), output: out, error: err, policyModule: deny })).toBe(0);
    expect(JSON.parse(out.text)).toEqual({ decision: 'deny', reason: 'Blocked by test' });

    const out2 = sink();
    const err2 = sink();
    const failing = {
      resolveContext: () => runContext,
      decide: () => {
        throw new Error('fake-TOP_SECRET_TOKEN_12345');
      },
    };
    // AGW-FIX-1: Antigravity fails open on a non-zero exit, so a failed PreToolUse is exit 0 with the deny, never exit 2.
    expect(await bridge.run({ input: Readable.from([JSON.stringify(envelope)]), output: out2, error: err2, policyModule: failing })).toBe(0);
    expect(JSON.parse(out2.text)).toEqual({ decision: 'deny', reason: expect.stringMatching(/fail closed/) });
    expect(out2.text.trim().split('\n')).toHaveLength(1);
    expect(out2.text + err2.text).not.toContain('fake-TOP_SECRET_TOKEN_12345');
  });

  it('a malformed hook input is a deny with exit 0, with the shipped host as the policy', async () => {
    for (const text of ['not json', JSON.stringify({ hookEventName: 'PreToolUse', conversationId: 'conv-1', cwd })]) {
      const out = sink();
      expect(await bridge.run({ input: Readable.from([text]), output: out, error: sink(), policyModule: createHost({ env: {} }) }), text).toBe(0);
      expect(JSON.parse(out.text).decision, text).toBe('deny');
    }
  });

  it('a policy deny decision is exit 0 with the deny JSON, never exit 2 (AGW-FIX-1)', async () => {
    const out = sink();
    const deny = { resolveContext: () => runContext, decide: () => ({ kind: 'deny', reason: 'Blocked by test' }) };
    const code = await bridge.run({ input: Readable.from([JSON.stringify(envelope)]), output: out, error: sink(), policyModule: deny });
    expect(code).toBe(0);
    expect(code).not.toBe(2);
    expect(JSON.parse(out.text).decision).toBe('deny');
  });

  it('PreInvocation and PostInvocation fail closed with terminationBehavior terminate and exit 0 (AGW-FIX-1)', async () => {
    const broken = {
      resolveContext: () => {
        throw new Error('fake-context-boom');
      },
      decide: pass,
    };
    for (const hookEventName of ['PreInvocation', 'PostInvocation']) {
      const out = sink();
      const err = sink();
      const payload = { hookEventName, conversationId: 'conv-1', cwd: path.resolve('/repo/fake-worktree'), invocationNum: 0 };
      const code = await bridge.run({ input: Readable.from([JSON.stringify(payload)]), output: out, error: err, policyModule: broken });
      expect([hookEventName, code]).toEqual([hookEventName, 0]);
      const answer = JSON.parse(out.text);
      // The strict PreInvocationHookResult shape: exactly these two keys, an errorMessage step for the user.
      expect(Object.keys(answer).sort()).toEqual(['injectSteps', 'terminationBehavior']);
      expect(answer.terminationBehavior).toBe('terminate');
      expect(answer.injectSteps[0].errorMessage.userMessage).toMatch(/fail closed/);
      expect(out.text + err.text).not.toContain('fake-context-boom');
    }
  });

  it('events with no blocking form (SessionStart, PostToolUse, Stop) exit 2 with nothing on stdout (AGW-FIX-1)', async () => {
    const broken = {
      resolveContext: () => {
        throw new Error('fake-context-boom');
      },
      decide: pass,
    };
    for (const hookEventName of ['SessionStart', 'PostToolUse', 'Stop']) {
      const out = sink();
      const payload = { hookEventName, conversationId: 'conv-1', cwd: path.resolve('/repo/fake-worktree') };
      const code = await bridge.run({ input: Readable.from([JSON.stringify(payload)]), output: out, error: sink(), policyModule: broken });
      expect([hookEventName, code, out.text]).toEqual([hookEventName, 2, '']);
    }
  });

  it('blockAnswer: the blocking form per event, the PreToolUse deny for an unknown event (AGW-FIX-1)', () => {
    expect(bridge.blockAnswer('PreToolUse')).toMatchObject({ decision: 'deny' });
    expect(bridge.blockAnswer(null)).toMatchObject({ decision: 'deny' });
    expect(bridge.blockAnswer('PreInvocation')).toMatchObject({ terminationBehavior: 'terminate' });
    expect(bridge.blockAnswer('PostInvocation')).toMatchObject({ terminationBehavior: 'terminate' });
    for (const e of ['SessionStart', 'PostToolUse', 'Stop']) expect(bridge.blockAnswer(e)).toBeNull();
  });

  it('a stdout that is gone (EPIPE) leaves only the non-zero exit', async () => {
    const gone = { write: () => { throw new Error('EPIPE'); } };
    const failing = { resolveContext: () => runContext, decide: () => { throw new Error('fake-x'); } };
    expect(await bridge.run({ input: Readable.from([JSON.stringify(envelope)]), output: gone, error: sink(), policyModule: failing })).toBe(2);
  });

  it('stdin that never ends times out to a deny with exit 0, and the stream is destroyed', async () => {
    const input = new PassThrough();
    input.write('{"hookEventName":');
    const out = sink();
    const err = sink();
    const t0 = Date.now();
    const code = await bridge.run({ input, output: out, error: err, policyModule: { resolveContext: () => runContext, decide: pass }, limits: { stdinMs: 50 } });
    // The event is not known yet: the PreToolUse deny, which the other events ignore (AGW-FIX-1).
    expect(code).toBe(0);
    // Wall time on purpose: it catches a bridge that ignores limits.stdinMs and waits for the stream to end (it never
    // does; the test timeout would end it). Calm about 60 ms (the 50 ms limit); 2 s is far over 2x that.
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(input.destroyed).toBe(true);
    expect(JSON.parse(out.text).decision).toBe('deny');
  });

  it('stdin over the size limit is refused with a deny and exit 0', async () => {
    const out = sink();
    const err = sink();
    const code = await bridge.run({
      input: Readable.from([JSON.stringify(envelope)]),
      output: out,
      error: err,
      policyModule: { resolveContext: () => runContext, decide: pass },
      limits: { maxBytes: 10 },
    });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).decision).toBe('deny');
  });

  it('a policy that never answers times out to a deny with exit 0 (AGW-FIX-1)', async () => {
    const out = sink();
    const err = sink();
    const hang = { resolveContext: () => runContext, decide: () => new Promise(() => undefined) };
    const code = await bridge.run({ input: Readable.from([JSON.stringify(envelope)]), output: out, error: err, policyModule: hang, limits: { totalMs: 50 } });
    expect(code).toBe(0);
    expect(err.text).toMatch(/failed to evaluate/);
    expect(JSON.parse(out.text).decision).toBe('deny');
  });

  it('a policy may tighten the limits, never widen them', () => {
    expect(bridge.limitsFor({}, { limits: { totalMs: 300 } })).toMatchObject({ totalMs: 300, hardMs: 1300 });
    expect(bridge.limitsFor({}, { limits: { totalMs: 60_000, stdinMs: -1 } })).toMatchObject({
      totalMs: bridge.TOTAL_TIMEOUT_MS,
      stdinMs: bridge.STDIN_TIMEOUT_MS,
      hardMs: bridge.HARD_EXIT_MS,
    });
  });

  it('the limits end in order, under the hook timeouts the setup plans of Antigravity and Codex propose', () => {
    expect(bridge.STDIN_TIMEOUT_MS).toBeLessThan(bridge.TOTAL_TIMEOUT_MS);
    expect(BUDGET_MS).toBeLessThan(bridge.TOTAL_TIMEOUT_MS);
    expect(bridge.TOTAL_TIMEOUT_MS).toBeLessThan(bridge.HARD_EXIT_MS);
    for (const seconds of [HOOK_TIMEOUT_SEC, CODEX_TIMEOUT_SEC]) expect(bridge.HARD_EXIT_MS).toBeLessThan(seconds * 1000);
    expect(bridge.MAX_BYTES).toBe(1024 * 1024);
  });

  it('a hook installed with 10 s, or that does not say its time, keeps limits under 10 s (AGY-PUSH-BUDGET-1)', () => {
    const argv = (...more: string[]) => ['node', 'bridge.cjs', '--policy', 'policyAntigravity.js', ...more];
    for (const old of [argv(), argv('--timeout', '10'), argv('--timeout', '19'), argv('--timeout', 'x'), argv('--timeout')]) {
      const limits = limitsOf(old);
      const { totalMs, hardMs } = bridge.limitsFor({}, { limits });
      expect(limits.budgetMs, old.join(' ')).toBeLessThan(totalMs);
      expect(totalMs).toBeLessThan(hardMs);
      expect(hardMs).toBeLessThan(10_000);
    }
    const now = limitsOf(argv('--timeout', String(HOOK_TIMEOUT_SEC)));
    expect(now.budgetMs).toBe(BUDGET_MS);
    expect(bridge.limitsFor({}, { limits: now })).toMatchObject({ totalMs: bridge.TOTAL_TIMEOUT_MS, hardMs: bridge.HARD_EXIT_MS });
  });
});

// The bridge as a child process (main, serve, the exit code) is in antigravityBridge.e2e.test.ts (AG-SEC-1).
