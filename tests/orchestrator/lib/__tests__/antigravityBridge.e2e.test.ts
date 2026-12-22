/* e2e-ok: runs the Antigravity bridge.cjs and the test host as node child processes (the exit code cases of AG-INT-1 and AG-SEC-1) */
// =============================================================
// antigravityBridge.e2e.test.ts: the Antigravity bridge as a child process (lib/clients/antigravity/bridge.cjs main and
// serve, AG-INT-1 and AG-SEC-1). Moved here from antigravityHooks.test.ts so the unit file starts no process.
//
// main() refuses a policy that is no policy host: fixtures/policyPass.cjs, which passes every call, gets the usage line
// and a deny with exit 0 (AG-SEC-1, audit P0; AGW-FIX-1: Antigravity lets a non-zero exit through, so exit 2 blocked
// nothing). The process path for a loaded policy (crash handlers, the deadline,
// exitWith) runs through tests/fixtures/clients/antigravity/bridgeHost.cjs, which hands a fixture to serve().
// runNode: time limit, clean env. Offline: no network, no file written.
// =============================================================
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { runNode } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/bridge.cjs');
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const BRIDGE = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity', 'bridge.cjs');
const FIX = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity', 'fixtures');
const HOST = path.join(ROOT, 'tests', 'fixtures', 'clients', 'antigravity', 'bridgeHost.cjs');
const payload = JSON.stringify({
  hookEventName: 'PreToolUse',
  conversationId: 'conv-1',
  cwd: path.resolve('/repo/fake-worktree'),
  toolCall: { id: 'tc-1', name: 'run_command', args: { CommandLine: 'git status' } },
});
const host = (fixture: string) => runNode(HOST, [fixture], { input: payload, timeoutMs: 15_000 });

describe('antigravity bridge main(): the policy path', () => {
  it('fixtures/policyPass.cjs, a relative path and a missing flag: refused with the usage line and a deny, exit 0 (AC1, AGW-FIX-1)', () => {
    // Antigravity fails open on a non-zero exit, so a refused policy answers the deny and exits 0: every call is blocked.
    for (const args of [['--policy', path.join(FIX, 'policyPass.cjs')], ['--policy', 'policyHost.cjs'], [path.join(FIX, 'policyPass.cjs')]]) {
      const r = runNode(BRIDGE, args, { input: payload, timeoutMs: 15_000 });
      expect(r.timedOut, r.out).toBe(false);
      expect(r.code, r.out).toBe(0);
      expect(r.stderr).toMatch(/Usage/);
      expect(JSON.parse(r.stdout).decision).toBe('deny');
    }
  });
});

describe('antigravity bridge serve(): the process path for a loaded policy', () => {
  it('a clean policy: exit 0 and the answer on stdout', () => {
    const r = host('policyPass.cjs');
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({});
  });

  it('a policy that never answers and keeps a handle open: exit 0 with a deny, inside the limits (reviewer L1, AGW-FIX-1)', () => {
    const r = host('policyHang.cjs');
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(r.stdout).decision).toBe('deny');
    expect(r.stderr).toMatch(/failed to evaluate/);
    expect(r.ms).toBeLessThan(bridge.HARD_EXIT_MS);
  });

  it('an uncaught throw from a policy timer: one deny line and exit 0, not node exit 1, and no error text (security M1, AGW-FIX-1)', () => {
    const r = host('policyTimerThrow.cjs');
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    // Exactly one line: a second answer would make the output invalid JSON, which Antigravity lets through.
    expect(JSON.parse(r.stdout).decision).toBe('deny');
    expect(r.out).not.toContain('fake-timer-boom-777');
  });
});
