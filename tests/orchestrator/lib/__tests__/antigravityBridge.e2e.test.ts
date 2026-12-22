/* e2e-ok: runs the Antigravity and Codex bridge.cjs and their test hosts as node child processes (the exit code cases of AG-INT-1, AG-SEC-1, CX-INT-1 and CX-SEC-1) */
// =============================================================
// antigravityBridge.e2e.test.ts: the client hook bridges as child processes, Antigravity first, then Codex (at the end).
//
// The Antigravity bridge as a child process (lib/clients/antigravity/bridge.cjs main and
// serve, AG-INT-1 and AG-SEC-1). Moved here from antigravityHooks.test.ts so the unit file starts no process.
//
// main() refuses a policy that is no policy host: fixtures/policyPass.cjs, which passes every call, gets the usage line
// and a deny with exit 0 (AG-SEC-1, audit P0; AGW-FIX-1: Antigravity lets a non-zero exit through, so exit 2 blocked
// nothing). The process path for a loaded policy (crash handlers, the deadline,
// exitWith) runs through tests/fixtures/clients/antigravity/bridgeHost.cjs, which hands a fixture to serve().
// runNode: time limit, clean env. Offline: no network; the hosts of the last block are written to a temp folder.
// =============================================================
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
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

describe('antigravity bridge: a policy that does not load, and an unhandled rejection (review rest of AGW-FIX-1)', () => {
  let tmp = '';
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bridge-'));
  });
  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** Exactly one deny line and exit 0: Antigravity lets a non-zero exit through. */
  const denied = (r: ReturnType<typeof runNode>) => {
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(r.stdout).decision).toBe('deny');
  };
  /** Runs serve() with the policy module that `source` (JavaScript) gives. */
  const serve = (name: string, source: string) => {
    const file = path.join(tmp, `${name}.cjs`);
    fs.writeFileSync(file, `require(${JSON.stringify(BRIDGE)}).serve(${source});\n`);
    return runNode(file, [], { input: payload, timeoutMs: 15_000 });
  };

  it('serve() with no module, or one without decide or resolveContext: a deny and the load line', () => {
    for (const [name, source] of [['none', 'null'], ['no-decide', '{ resolveContext() {} }'], ['no-context', '{ decide() {} }']]) {
      const r = serve(name, source);
      denied(r);
      expect(r.stderr, name).toMatch(/could not load its trusted policy module/);
    }
  });

  it('a rejection nobody handles in the policy: a deny, and no error text', () => {
    const r = serve(
      'rejects',
      `{
        resolveContext: (raw) => ({ client: 'antigravity', session: raw.conversationId, role: 'track' }),
        decide: () => {
          Promise.reject(new Error('fake-rejection-boom-778'));
          return new Promise(() => undefined);
        },
      }`,
    );
    denied(r);
    expect(r.out).not.toContain('fake-rejection-boom-778');
    // The crash handler answered, not the deadline.
    expect(r.ms).toBeLessThan(bridge.TOTAL_TIMEOUT_MS);
  });

  it('main() with a trusted policy host that throws while it loads: a deny, the load line and no error text', () => {
    // The trusted root is where the bridge file is, so the bridge and the two files it needs are copied next to a broken host.
    const clients = path.join(tmp, 'orchestrator', 'lib', 'clients');
    fs.mkdirSync(path.join(clients, 'antigravity'), { recursive: true });
    for (const f of ['trust.cjs', 'jsonAnswer.cjs', path.join('antigravity', 'bridge.cjs')]) {
      fs.copyFileSync(path.join(path.dirname(BRIDGE), '..', f), path.join(clients, f));
    }
    const policy = path.join(clients, 'antigravity', 'policyBroken.cjs');
    fs.writeFileSync(policy, "throw new Error('fake-load-boom-779');\n");
    const r = runNode(path.join(clients, 'antigravity', 'bridge.cjs'), ['--policy', policy], { input: payload, timeoutMs: 15_000 });
    denied(r);
    expect(r.stderr).toMatch(/could not load its trusted policy module/);
    expect(r.out).not.toContain('fake-load-boom-779');
  });
});

// ---- The Codex hook bridge (lib/clients/codex/bridge.cjs) ----
// Locks: (1) main() refuses a policy in the fixtures folder and one outside the orchestrator folder: exit 2, the usage
// line, no answer (CX-SEC-1, audit 12.12: fixtures/policyDeny.cjs used to be a trusted policy host); (2) the process
// path for a loaded policy (serve, through tests/fixtures/clients/codex/bridgeHost.cjs) exits 2 with no answer when the
// policy never settles, with or without a live handle, and exits 0 only after the answer is written (fix round 1, M1:
// an in-process test cannot see this, vitest keeps the event loop alive).
describe('The Codex bridge as a process', () => {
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
});
