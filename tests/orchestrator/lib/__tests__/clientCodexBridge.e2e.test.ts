/* e2e-ok: runs the Codex bridge.cjs and the test host as node child processes (the exit code cases of CX-INT-1 and CX-SEC-1) */
// =============================================================
// clientCodexBridge.e2e.test.ts: the Codex hook bridge as a child process (lib/clients/codex/bridge.cjs). Moved here
// from clientCodexBridge.test.ts by CX-SEC-1, so the unit file starts no process.
//
// Locks: (1) main() refuses a policy in the fixtures folder and one outside the orchestrator folder: exit 2, the usage
// line, no answer (CX-SEC-1, audit 12.12: fixtures/policyDeny.cjs used to be a trusted policy host); (2) the process
// path for a loaded policy (serve, through tests/fixtures/clients/codex/bridgeHost.cjs) exits 2 with no answer when the
// policy never settles, with or without a live handle, and exits 0 only after the answer is written (fix round 1, M1:
// an in-process test cannot see this, vitest keeps the event loop alive).
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { runNode } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const ROOT = path.join(__dirname, '..', '..', '..', '..');
const CODEX = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'codex');
const bridge = require(path.join(CODEX, 'bridge.cjs'));
/* eslint-enable @typescript-eslint/no-require-imports */

const BRIDGE = path.join(CODEX, 'bridge.cjs');
const HOST = path.join(ROOT, 'tests', 'fixtures', 'clients', 'codex', 'bridgeHost.cjs');
const payload = JSON.stringify({
  hook_event_name: 'PreToolUse',
  session_id: 's1',
  cwd: path.resolve(__dirname, 'example-worktree'),
  tool_name: 'Bash',
  tool_input: { command: 'git status' },
});
const host = (policy: string) => runNode(HOST, [policy], { input: payload, timeoutMs: 20_000 });

describe('Codex bridge main(): the policy path', () => {
  it('refuses a fixture policy and one outside the orchestrator folder: exit 2, no answer', () => {
    for (const policy of [path.join(CODEX, 'fixtures', 'policyDeny.cjs'), path.resolve(bridge.TRUSTED_ROOT, '..', 'x.cjs')]) {
      const r = runNode(BRIDGE, ['--policy', policy], { input: payload, timeoutMs: 20_000 });
      expect(r.code, r.out).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/Usage: node bridge\.cjs --policy/);
    }
  }, 30_000);
});

describe('Codex bridge serve(): the process path for a loaded policy', () => {
  it('exits 2 with no answer when the policy never settles and holds no handle', () => {
    const r = host('policyHangIdle.cjs');
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/failed to evaluate/);
  }, 30_000);

  it('exits 2 at the deadline when the policy keeps a live handle', () => {
    const r = host('policyHangBusy.cjs');
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.ms).toBeLessThan(bridge.DEADLINE_MS + 10_000);
  }, 30_000);

  it('exits 0 only after the answer is written', () => {
    const r = host('policyDeny.cjs');
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  }, 30_000);
});
