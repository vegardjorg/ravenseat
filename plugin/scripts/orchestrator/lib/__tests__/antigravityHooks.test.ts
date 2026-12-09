// =============================================================
// antigravityHooks.test.ts: the Antigravity hook codec, the policy binding and the bridge (lib/clients/antigravity/
// hooks.js, policy.js, bridge.cjs; AG-INT-1).
//
// The trust boundary as tests: an unknown conversationId fails closed and never gets the orchestrator role; a payload
// whose conversationId is not the trusted run context's is refused; BypassSandbox=true and subagent tools are denied for
// every role but the orchestrator; manage_task send_input goes through the shell rule; the real lib/writeGuard.js
// denies gate-evidence forgery through write_file. The bridge's stdin read is bounded in size and time (the waitBounds
// guard) and never prints the payload or the error text. Ported from the prototype's test/policy.test.cjs and the
// bridge part of test/connection.test.cjs. Offline: no network, no file written by the tests; the bridge's main() runs
// as a node child process (runNode: time limit, clean env) with the policy fixtures in lib/clients/antigravity/fixtures/.
// =============================================================
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { runNode } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const hooks = require('../clients/antigravity/hooks.js');
const { createPolicy } = require('../clients/antigravity/policy.js');
const bridge = require('../clients/antigravity/bridge.cjs');
const writeGuard = require('../writeGuard.js');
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

  it('BypassSandbox=true and subagent tools are denied for a track; the orchestrator reaches assessShell', async () => {
    let shellCalled = false;
    const mod = createPolicy({
      lookupRun: ({ conversationId }: { conversationId: string }) => (conversationId === 'conv-worker-1' ? trackContext : orchContext),
      assessWrite: pass,
      assessShell: () => {
        shellCalled = true;
        return { kind: 'force_ask', reason: 'Owner approval' };
      },
      assessOtherTool: pass,
    });
    const bypass = preTool('conv-worker-1', 'run_command', { CommandLine: 'curl https://example.com', BypassSandbox: true });
    const denied = await hooks.evaluate(bypass, { policy: mod.decide, runContext: trackContext });
    expect(denied.decision).toBe('deny');
    expect(denied.reason).toMatch(/BypassSandbox/);
    expect(shellCalled).toBe(false);

    const asked = await hooks.evaluate({ ...bypass, conversationId: 'conv-orch' }, { policy: mod.decide, runContext: orchContext });
    expect(asked.decision).toBe('force_ask');
    expect(shellCalled).toBe(true);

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

  it('the strictest write answer wins over several paths, and a bad callback answer throws', async () => {
    const mod = createPolicy({
      lookupRun: () => trackContext,
      assessWrite: ({ filePath }: { filePath: string }) => (filePath.endsWith('b.js') ? { kind: 'force_ask', reason: 'b' } : { kind: 'ask', reason: 'a' }),
      assessShell: () => ({ kind: 'allow' }),
      assessOtherTool: pass,
    });
    const multi = preTool('conv-worker-1', 'multi_replace_file_content', { TargetFile: 'a.js', Paths: ['b.js'] });
    expect(await hooks.evaluate(multi, { policy: mod.decide, runContext: trackContext })).toEqual({ decision: 'force_ask', reason: 'b' });
    const shell = preTool('conv-worker-1', 'run_command', { CommandLine: 'ls' });
    await expect(hooks.evaluate(shell, { policy: mod.decide, runContext: trackContext })).rejects.toThrow(/Invalid shell/);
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
    expect(await bridge.run({ input: Readable.from([JSON.stringify(envelope)]), output: out2, error: err2, policyModule: failing })).toBe(2);
    // A failed PreToolUse also answers deny on stdout (fix round 1, security M1), with no error text in it.
    expect(JSON.parse(out2.text).decision).toBe('deny');
    expect(out2.text + err2.text).not.toContain('fake-TOP_SECRET_TOKEN_12345');
  });

  it('stdin that never ends times out to exit 2, and the stream is destroyed', async () => {
    const input = new PassThrough();
    input.write('{"hookEventName":');
    const out = sink();
    const err = sink();
    const t0 = Date.now();
    const code = await bridge.run({ input, output: out, error: err, policyModule: { resolveContext: () => runContext, decide: pass }, limits: { stdinMs: 50 } });
    expect(code).toBe(2);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(input.destroyed).toBe(true);
    expect(out.text).toBe('');
  });

  it('stdin over the size limit is refused', async () => {
    const out = sink();
    const err = sink();
    const code = await bridge.run({
      input: Readable.from([JSON.stringify(envelope)]),
      output: out,
      error: err,
      policyModule: { resolveContext: () => runContext, decide: pass },
      limits: { maxBytes: 10 },
    });
    expect(code).toBe(2);
    expect(out.text).toBe('');
  });

  it('a policy that never answers times out to exit 2', async () => {
    const out = sink();
    const err = sink();
    const hang = { resolveContext: () => runContext, decide: () => new Promise(() => undefined) };
    const code = await bridge.run({ input: Readable.from([JSON.stringify(envelope)]), output: out, error: err, policyModule: hang, limits: { totalMs: 50 } });
    expect(code).toBe(2);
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

  it('the limits stay under the 10 s hook timeout the setup plan proposes', () => {
    expect(bridge.STDIN_TIMEOUT_MS).toBeLessThan(bridge.TOTAL_TIMEOUT_MS);
    expect(bridge.TOTAL_TIMEOUT_MS).toBeLessThan(bridge.HARD_EXIT_MS);
    expect(bridge.HARD_EXIT_MS).toBeLessThan(10_000);
    expect(bridge.MAX_BYTES).toBe(1024 * 1024);
  });
});

describe('antigravity bridge as a child process (main, the exit code)', () => {
  const BRIDGE = path.resolve(__dirname, '..', 'clients', 'antigravity', 'bridge.cjs');
  const FIX = path.resolve(__dirname, '..', 'clients', 'antigravity', 'fixtures');
  const payload = JSON.stringify(preTool('conv-1', 'run_command', { CommandLine: 'git status' }));
  const runBridge = (policy: string) => runNode(BRIDGE, ['--policy', path.join(FIX, policy)], { input: payload, timeoutMs: 15_000 });

  it('a clean policy: exit 0 and the answer on stdout', () => {
    const r = runBridge('policyPass.cjs');
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({});
  });

  it('a policy that never answers and keeps a handle open: exit 2 with a deny, inside the limits (reviewer L1)', () => {
    const r = runBridge('policyHang.cjs');
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(2);
    expect(JSON.parse(r.stdout).decision).toBe('deny');
    expect(r.stderr).toMatch(/failed to evaluate/);
    expect(r.ms).toBeLessThan(bridge.HARD_EXIT_MS);
  });

  it('an uncaught throw from a policy timer: exit 2, not node exit 1, and no error text (security M1)', () => {
    const r = runBridge('policyTimerThrow.cjs');
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(2);
    expect(JSON.parse(r.stdout.trim().split('\n')[0]).decision).toBe('deny');
    expect(r.out).not.toContain('fake-timer-boom-777');
  });

  it('a relative or missing policy path: exit 2 with the usage line', () => {
    const r = runNode(BRIDGE, ['--policy', 'policy.cjs'], { input: payload, timeoutMs: 15_000 });
    expect(r.code, r.out).toBe(2);
    expect(r.stderr).toMatch(/Usage/);
  });
});
