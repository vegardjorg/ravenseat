// =============================================================
// clientCodexBridge.test.ts: the Codex hook bridge and the hook setup plan (CX-INT-1, lib/clients/codex/bridge.cjs,
// setupPlan.js). Ported from plans/codex-adapter-prototype/test/connection.test.cjs (bridge and setup plan parts).
//
// Locks: (1) the bridge only calls the injected policy and writes one JSON answer; its errors are redacted; (2) the
// stdin read is bounded in size and the whole run has a deadline, so a stream that never ends fails instead of hanging
// (the waitBounds rule); (3) only a .js/.cjs policy module inside the orchestrator folder is trusted; (4) the setup plan
// is data only (installed false), registers SessionStart and not PostCompact, keeps the bridge deadline under the hook
// timeout, and refuses relative or unsafe paths. Offline: run() gets in-memory streams, no process is started.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { runNode } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/bridge.cjs');
const { buildHookPlan, HOOK_TIMEOUT_SEC } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupPlan.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const cwd = path.resolve(__dirname, 'example-worktree');
const envelope = {
  hook_event_name: 'PreToolUse',
  session_id: 's1',
  cwd,
  tool_name: 'Bash',
  tool_input: { command: 'git status' },
};
const runContext = { client: 'codex', session: 's1', role: 'track', attempt: 'a1' };
const policyModule = { resolveContext: () => runContext, decide: () => ({ kind: 'deny', reason: 'No push' }) };

function io(input: NodeJS.ReadableStream) {
  const out = { output: '', error: '' };
  return {
    out,
    streams: {
      input,
      output: { write: (s: string) => void (out.output += s) },
      error: { write: (s: string) => void (out.error += s) },
    },
  };
}

describe('the Codex hook bridge', () => {
  it('only calls the injected policy, and redacts its errors', async () => {
    const a = io(Readable.from([JSON.stringify(envelope)]));
    expect(await bridge.run({ ...a.streams, policyModule })).toBe(0);
    expect(JSON.parse(a.out.output).hookSpecificOutput.permissionDecision).toBe('deny');

    const b = io(Readable.from([JSON.stringify(envelope)]));
    const throwing = {
      ...policyModule,
      decide: () => {
        throw new Error('fake-SECRET_VALUE');
      },
    };
    expect(await bridge.run({ ...b.streams, policyModule: throwing })).toBe(2);
    expect(b.out.output).toBe('');
    expect(b.out.error).not.toContain('fake-SECRET_VALUE');
    expect(b.out.error).toMatch(/failed to evaluate/);
  });

  it('refuses bad JSON and input over the size limit', async () => {
    const a = io(Readable.from(['{']));
    expect(await bridge.run({ ...a.streams, policyModule })).toBe(2);
    const b = io(Readable.from([Buffer.alloc(64, 'a'), Buffer.alloc(64, 'a')]));
    expect(await bridge.run({ ...b.streams, policyModule, maxBytes: 100 })).toBe(2);
    expect(b.out.output).toBe('');
  });

  it('fails at the deadline when stdin never ends or the policy hangs, and closes the input', async () => {
    const open = new PassThrough();
    const a = io(open);
    expect(await bridge.run({ ...a.streams, policyModule, timeoutMs: 30 })).toBe(2);
    expect(open.destroyed).toBe(true);
    expect(a.out.output).toBe('');

    const hanging = { ...policyModule, resolveContext: () => new Promise(() => {}) };
    const b = io(Readable.from([JSON.stringify(envelope)]));
    expect(await bridge.run({ ...b.streams, policyModule: hanging, timeoutMs: 30 })).toBe(2);
  });

  // Fix round 1 (M1): the deadline failed open as a process. An in-process test cannot see it (vitest keeps the event
  // loop alive), so these run the bridge as a child with a policy fixture from lib/clients/codex/fixtures/.
  describe('as a process', () => {
    const script = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'codex', 'bridge.cjs');
    const fixtures = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'codex', 'fixtures');
    const payload = JSON.stringify(envelope);
    const runBridge = (policy: string) =>
      runNode(script, ['--policy', path.join(fixtures, policy)], { input: payload, timeoutMs: 20_000 });

    it('exits 2 with no answer when the policy never settles and holds no handle', () => {
      const r = runBridge('policyHangIdle.cjs');
      expect(r.timedOut, r.out).toBe(false);
      expect(r.code, r.out).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/failed to evaluate/);
    }, 30_000);

    it('exits 2 at the deadline when the policy keeps a live handle', () => {
      const r = runBridge('policyHangBusy.cjs');
      expect(r.timedOut, r.out).toBe(false);
      expect(r.code, r.out).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.ms).toBeLessThan(bridge.DEADLINE_MS + 10_000);
    }, 30_000);

    it('exits 0 only after the answer is written', () => {
      const r = runBridge('policyDeny.cjs');
      expect(r.code, r.out).toBe(0);
      expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    }, 30_000);

    it('exits 2 for a policy outside the orchestrator folder', () => {
      const r = runNode(script, ['--policy', path.resolve(bridge.TRUSTED_ROOT, '..', 'x.cjs')], {
        input: payload,
        timeoutMs: 20_000,
      });
      expect(r.code, r.out).toBe(2);
      expect(r.stdout).toBe('');
    }, 30_000);
  });

  it('keeps its deadline under the hook timeout of the setup plan', () => {
    expect(bridge.DEADLINE_MS).toBeLessThan(HOOK_TIMEOUT_SEC * 1000);
    expect(bridge.MAX_BYTES).toBe(1024 * 1024);
  });

  it('trusts only a .js/.cjs policy module inside the orchestrator folder', () => {
    const root = bridge.TRUSTED_ROOT;
    expect(path.basename(root)).toBe('orchestrator');
    const inside = path.join(root, 'lib', 'clients', 'codex', 'policyHost.cjs');
    expect(bridge.trustedPolicyPath(inside)).toBe(inside);
    expect(bridge.trustedPolicyPath(path.join(root, '..', 'elsewhere.js'))).toBeNull();
    expect(bridge.trustedPolicyPath(path.join(root, 'lib', 'x.json'))).toBeNull();
    expect(bridge.trustedPolicyPath('lib/policy.js')).toBeNull();
    expect(bridge.trustedPolicyPath(undefined)).toBeNull();
  });
});

describe('the Codex hook setup plan', () => {
  it('is data only and does not duplicate compaction reinjection', () => {
    const plan = buildHookPlan({
      node: process.execPath,
      bridge: path.join(cwd, 'bridge.cjs'),
      policy: path.join(cwd, 'policy.cjs'),
    });
    expect(plan.installed).toBe(false);
    expect(plan.verified).toBe(false);
    expect(plan.hooks.PreToolUse[0].hooks[0]).toMatchObject({ type: 'command', timeout: HOOK_TIMEOUT_SEC });
    expect(plan.hooks.SessionStart).toBeDefined();
    expect(plan.hooks.PostCompact).toBeUndefined();
    expect(plan.requiredChecks).toContain('failure behavior');
    expect(() => buildHookPlan({ node: 'node', bridge: cwd, policy: cwd })).toThrow(/Absolute/);
  });

  it('quotes each path for the platform and refuses one that cannot be quoted safely', () => {
    const win = buildHookPlan({ node: 'C:\\n\\node.exe', bridge: 'C:\\b\\bridge.cjs', policy: 'C:\\p\\p.cjs', platform: 'win32' });
    expect(win.hooks.Stop[0].hooks[0].command).toBe('"C:\\n\\node.exe" "C:\\b\\bridge.cjs" --policy "C:\\p\\p.cjs"');
    expect(() =>
      buildHookPlan({ node: 'C:\\n\\node.exe', bridge: 'C:\\b&c\\bridge.cjs', policy: 'C:\\p\\p.cjs', platform: 'win32' }),
    ).toThrow(/safely/);
    const posix = buildHookPlan({ node: '/usr/bin/node', bridge: "/it's/bridge.cjs", policy: '/p/p.cjs', platform: 'linux' });
    expect(posix.hooks.Stop[0].hooks[0].command).toBe("'/usr/bin/node' '/it'\\''s/bridge.cjs' --policy '/p/p.cjs'");
  });
});
