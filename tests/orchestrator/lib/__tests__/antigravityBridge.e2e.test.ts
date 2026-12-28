/* e2e-ok: runs the Antigravity and Codex bridge.cjs and their test hosts as node child processes (the exit code cases of AG-INT-1, AG-SEC-1, CX-INT-1 and CX-SEC-1), and the installed bridge with the shipped policy host, which only a real process loads from its own folder (AGW-POLICY-HOST-1) */
// =============================================================
// antigravityBridge.e2e.test.ts: the client hook bridges as child processes: Antigravity, and Codex in its own block.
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
import { execFileSync, spawnSync } from 'node:child_process';
import { cleanGitEnv, copyRepoWithOrigin } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';
import * as AG from './antigravitySessionRows';

/* eslint-disable @typescript-eslint/no-require-imports */
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/bridge.cjs');
const { HOOK_TIMEOUT_SEC } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/setupPlan.js');
const { BUDGET_MS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policyAntigravity.js');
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

    // AGY-PUSH-BUDGET-1: the policy may take 11 s, so an answer after the bridge's old 4 s still counts.
    it.each([
      ['a git call blocks the timer', 'block();'],
      ['a scan is awaited', 'await new Promise((done) => setTimeout(done, 4500));'],
      ['a git call blocks the timer and something is awaited after it', 'block(); await new Promise((done) => setTimeout(done, 1));'],
    ])('gives an answer that took over 4 s: %s', (_, wait) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdx-bridge-'));
      try {
        const file = path.join(dir, 'slow.cjs');
        fs.writeFileSync(file, `const block = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4500);
require(${JSON.stringify(BRIDGE)}).serve({
  resolveContext: (raw) => ({ client: 'codex', session: raw.session_id, role: 'track' }),
  decide: async () => { ${wait} return { kind: 'deny', reason: 'fake-slow-answer' }; },
});\n`);
        const r = runNode(file, [], { input: payload, timeoutMs: 20_000 });
        expect(r.code, r.out).toBe(0);
        expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason).toBe('fake-slow-answer');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }, 30_000);
  });

  // CDX-HOOK-PS-1: Codex runs a hook command in PowerShell on Windows, where a line that starts with a quoted path is a text.
  it.runIf(process.platform === 'win32')('Windows PowerShell runs the hook command of the setup plan: the bridge answers', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { buildHookPlan } = require(path.join(CODEX, 'setupPlan.js'));
    const policy = path.join(CODEX, 'policyCodex.js');
    const { command } = buildHookPlan({ node: process.execPath, bridge: BRIDGE, policy }).hooks.PreToolUse[0].hooks[0];
    const direct = runNode(BRIDGE, ['--policy', policy], { input: payload, timeoutMs: 30_000 });
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { input: payload, env: cleanEnv(), encoding: 'utf8', timeout: 45_000, windowsHide: true });
    expect(r.error).toBeUndefined();
    expect(r.stderr).toBe(direct.stderr);
    expect(r.status).toBe(direct.code);
    expect(JSON.parse(r.stdout)).toEqual(JSON.parse(direct.stdout));
  }, 90_000);
});

describe('antigravity bridge with the shipped policy host (AGW-POLICY-HOST-1)', () => {
  let tmp = '';
  let orch = '';
  let project = '';
  let hooksDir = '';
  let applied: { code: number; lines: string[] };

  beforeAll(() => {
    // The bridge refuses a host in a git worktree (the checkout under test may be one), so the plugin's scripts are copied.
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-shipped-')));
    const plugin = path.join(tmp, 'plugin');
    orch = path.join(plugin, 'scripts', 'orchestrator');
    const source = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');
    for (const e of fs.readdirSync(source, { withFileTypes: true })) {
      if (e.isFile() || e.name === 'lib') fs.cpSync(path.join(source, e.name), path.join(orch, e.name), { recursive: true });
    }
    fs.mkdirSync(path.join(plugin, '.claude-plugin'));
    fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ravenseat', version: '9.9.9' }));

    project = path.join(tmp, 'project');
    for (const dir of [path.join(project, '.git'), path.join(project, 'data'), path.join(tmp, 'other', '.git')]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(project, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', dataFolder: 'data', approvals: { ask: true } }));
    const row = { time: '2026-12-22T10:00:00.000Z', wave: 'queue', track: 'T-1', event: 'start', agent_id: 'conv-track', agent_type: 'track', client: 'antigravity' };
    fs.writeFileSync(path.join(project, 'data', 'times.jsonl'), `${JSON.stringify(row)}\n`);

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { cli } = require(path.join(orch, 'lib', 'clients', 'antigravity', 'packageBuild.js'));
    const lines: string[] = [];
    const say = (l: string) => lines.push(l);
    const code = cli({ args: ['--client', 'antigravity', '--apply'], pluginRoot: plugin, projectRoot: project, dataFolder: 'data', home: path.join(tmp, 'home'), out: say, err: say });
    applied = { code, lines };
    hooksDir = path.join(project, '.agents', 'plugins', 'ravenseat');
  }, 60_000);
  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** The bridge's arguments as the installed hooks.json has them; `timeout` null: as a hook installed before the flag. */
  const bridgeArgs = (timeout: string | null = String(HOOK_TIMEOUT_SEC)) => [
    '--policy',
    path.join(orch, 'lib', 'clients', 'antigravity', 'policyAntigravity.js'),
    ...(timeout === null ? [] : ['--timeout', timeout]),
  ];
  /** One tool call through the installed bridge and host, started in the folder of hooks.json as Antigravity does. */
  const call = (conversationId: string, name: string, args: object, cwd = project, workspacePaths = [cwd], rootConversationId?: string) => {
    const input = JSON.stringify({ hookEventName: 'PreToolUse', conversationId, rootConversationId, cwd, workspacePaths, toolCall: { id: 't', name, args } });
    const ag = path.join(orch, 'lib', 'clients', 'antigravity');
    // CQ_TEST_DIALOG off: the shipped default, where an ask is a deny with one line.
    const r = runNode(path.join(ag, 'bridge.cjs'), bridgeArgs(), { input, cwd: hooksDir, env: cleanEnv({ CQ_TEST_DIALOG: undefined }), timeoutMs: 30_000 });
    expect(r.code, r.out).toBe(0);
    expect(r.stderr, r.out).toBe('');
    return JSON.parse(r.stdout) as { decision?: string; reason?: string };
  };
  /** The same write through Claude's real write guard, as the main session. */
  const claudeMain = (file: string) => {
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: 'x' }, cwd: project });
    const r = runNode(path.join(orch, 'hook-write-guard.mjs'), [], { input, cwd: project, env: cleanEnv({ CQ_TEST_DIALOG: undefined, QUEUE_ROOT: project }), timeoutMs: 30_000 });
    expect(r.code, r.out).toBe(0);
    return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : {};
  };

  it('setup --apply installs into the temp project and names the shipped host', () => {
    expect(applied.code, applied.lines.join('\n')).toBe(0);
    const [group] = Object.values(JSON.parse(fs.readFileSync(path.join(hooksDir, 'hooks.json'), 'utf8'))) as { PreToolUse: { hooks: { command: string; timeout: number }[] }[] }[];
    const [{ command, timeout }] = group.PreToolUse[0].hooks;
    expect(command).toContain('policyAntigravity.js');
    // What the command says is what Antigravity goes by.
    expect(timeout).toBe(HOOK_TIMEOUT_SEC);
    expect(command.endsWith(` --timeout ${timeout}`), command).toBe(true);
  });

  it('a queue run: a write to a guarded file and a forced push are denied with the rule; a clean read and write pass', () => {
    const denied = call('conv-track', 'write_file', { Path: path.join(project, 'data', 'queue.json'), Content: '{}' });
    expect(denied.decision).toBe('deny');
    expect(denied.reason).toContain('Write guard: queue.json');
    const push = call('conv-track', 'run_command', { CommandLine: ['git', 'push', '--force', 'origin', 'main'].join(' ') });
    expect(push.decision).toBe('deny');
    expect(push.reason).toContain('push-guard');
    expect(call('conv-track', 'read_file', { Path: path.join(project, 'src', 'a.js') })).toEqual({});
    expect(call('conv-track', 'write_file', { Path: path.join(project, 'src', 'a.js'), Content: 'x' })).toEqual({});
  });

  it('a run in a worktree that made the folder a repository of its own, with its own config, still meets the guards', () => {
    const own = path.join(project, '.claude', 'worktrees', 'agent-1');
    fs.mkdirSync(path.join(own, '.git'), { recursive: true });
    fs.writeFileSync(path.join(own, 'queue.config.json'), '{}');
    const denied = call('conv-new', 'write_file', { Path: path.join(project, 'data', 'queue.json'), Content: '{}' }, own);
    expect(denied.reason).toContain('Write guard: queue.json');
    const push = call('conv-new', 'run_command', { CommandLine: ['git', 'push', '--force', 'origin', 'main'].join(' ') }, own);
    expect(push.reason).toContain('push-guard');
  });

  it('a queue project the run made outside, as cwd beside the real worktree, never judges the call: denied (AGW-TWO-PROJECTS-1)', () => {
    const made = path.join(tmp, 'made');
    const cwd = path.join(made, '.claude', 'worktrees', 'x');
    for (const dir of [path.join(made, '.git'), path.join(cwd, '.git')]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(made, 'queue.config.json'), '{}');
    const real = path.join(project, '.claude', 'worktrees', 'agent-2');
    fs.mkdirSync(real, { recursive: true });
    const two = call('conv-new', 'write_file', { Path: path.join(project, 'data', 'queue.json'), Content: '{}' }, cwd, [real]);
    expect(two.decision).toBe('deny');
    expect(two.reason).toContain('more than one queue project');
  });

  it("a conversation the queue does not know gets the main session's answers, and none outside a queue project", () => {
    expect(call('conv-user', 'write_file', { Path: path.join(project, 'src', 'a.js'), Content: 'x' })).toEqual({});
    const control = path.join(project, 'CLAUDE.md');
    const claude = claudeMain(control);
    expect(claude.permissionDecision).toBe('deny');
    // Claude's words, and that the owner's yes in chat does not open it on this host (AGY-HOST-1).
    const held = call('conv-user', 'write_file', { Path: control, Content: 'x' });
    expect(held.decision).toBe('deny');
    expect(held.reason).toBe(`${claude.permissionDecisionReason} In an Antigravity session a yes in chat does not open it: the owner does it from their own terminal or on the board.`);
    const other = path.join(tmp, 'other');
    expect(call('conv-user', 'write_file', { Path: path.join(other, 'CLAUDE.md'), Content: 'x' }, other)).toEqual({});
    expect(call('conv-user', 'run_command', { CommandLine: 'git push origin main' }, other)).toEqual({});
  });

  it("the installed hook lets a push through on the owner's word in the chat, asks for it without one, and says one line on stderr when the chat cannot be read (AGY-PUSH-CHAT-1)", () => {
    const repo = path.join(tmp, 'pushes');
    copyRepoWithOrigin(repo, path.join(tmp, 'origin'), { files: { 'queue.config.json': JSON.stringify({ baseBranch: 'main', dataFolder: 'data', push: { controlsWarning: false } }) } }); // no gates here: that question is not the one under test
    fs.mkdirSync(path.join(repo, 'data'));
    execFileSync('git', ['-C', repo, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'more'], { env: cleanGitEnv(), windowsHide: true });
    const ag = path.join(orch, 'lib', 'clients', 'antigravity');
    const send = (rows: AG.Row[] | null, more: string[] = [], { timeout, env = {} }: { timeout?: string | null; env?: Record<string, string> } = {}) => {
      const transcriptPath = rows ? AG.writeTranscript(path.join(tmp, 'home'), rows) : path.join(tmp, 'none.jsonl');
      const CommandLine = ['git', 'push', ...more, 'origin', 'main'].join(' ');
      const input = JSON.stringify({ hookEventName: 'PreToolUse', conversationId: AG.CONV, cwd: repo, workspacePaths: [repo], transcriptPath, toolCall: { id: 't', name: 'run_command', args: { CommandLine, Cwd: repo } } });
      const r = runNode(path.join(ag, 'bridge.cjs'), bridgeArgs(timeout), { input, cwd: hooksDir, env: cleanEnv({ CQ_TEST_DIALOG: undefined, ...env }), timeoutMs: 30_000 });
      expect(r.code, r.out).toBe(0);
      return { answer: JSON.parse(r.stdout) as { decision?: string; reason?: string }, stderr: r.stderr };
    };
    // AGY-PUSH-BUDGET-1: at 7 s, on a clock that stands still there, so a busy PC changes nothing: the new hook lets an
    // approved push through, a hook installed before the flag does not.
    const still = path.join(tmp, 'still.cjs');
    fs.writeFileSync(still, `const at = Date.now();
Date.now = () => at;
performance.now = () => 7000;
Object.defineProperty(performance, 'timeOrigin', { value: at - 7000 });\n`);
    const at7 = { NODE_OPTIONS: `--require "${still.replace(/\\/g, '/')}"`, QUEUE_SECRET_SCANNER: 'builtin' };
    expect(send([AG.says('push')], [], { env: at7 })).toEqual({ answer: {}, stderr: '' });
    expect(send([AG.says('push')], [], { timeout: null, env: at7 }).answer).toMatchObject({ decision: 'deny', reason: expect.stringContaining('setup --client antigravity') });

    const without = send([AG.asks('The build is green.')]);
    expect(without.answer.decision).toBe('deny');
    expect(without.answer.reason).toContain('own "push" in this chat');
    expect(send([AG.says('push')])).toEqual({ answer: {}, stderr: '' });
    const unread = send(null);
    expect(unread.answer).toEqual({});
    expect(unread.stderr).toMatch(/^ravenseat: this push goes on\. The Antigravity chat could not be read here[^\n]*\n$/);
    for (const rows of [[AG.says('push')], null]) expect(send(rows, [['--', 'force'].join('')]).answer.decision).toBe('deny');

    // AGY-PUSH-BUDGET-1: the same approved push, in a process that has already used its time: never let through.
    const used = (ms: number) => {
      const file = path.join(tmp, `used-${ms}.cjs`);
      fs.writeFileSync(file, `const now = performance.now.bind(performance); const start = performance.timeOrigin;
performance.now = () => now() + ${ms};
Object.defineProperty(performance, 'timeOrigin', { value: start - ${ms} });\n`);
      return { NODE_OPTIONS: `--require "${file.replace(/\\/g, '/')}"` };
    };
    const slow = send([AG.says('push')], [], { env: used(BUDGET_MS) }).answer;
    expect(slow.decision).toBe('deny');
    expect(slow.reason).toContain('ran out of time');
    expect(slow.reason).not.toContain('setup --client');
    // A hook installed with 10 s and no flag: denied at the old 6 s, before Antigravity stops it, with the way on.
    const old = send([AG.says('push')], [], { timeout: null, env: used(6000) }).answer;
    expect(old.decision).toBe('deny');
    expect(old.reason).toContain('ravenseat setup --client antigravity --apply');
    const unreadable = send([AG.says('push')], [], { timeout: 'x' });
    expect(unreadable.answer.decision).toBe('deny');
    expect(unreadable.stderr).toMatch(/^Usage/);
  }, 120_000);

  it('the bridge of a hook with the --timeout flag has the long total, and of one without it the short (AGY-PUSH-BUDGET-1)', () => {
    const ag = path.join(orch, 'lib', 'clients', 'antigravity');
    const file = path.join(tmp, 'limits.cjs');
    // The policy reads the command line of the process it is loaded in, which here is the hook's.
    fs.writeFileSync(file, `const { limitsFor } = require(${JSON.stringify(path.join(ag, 'bridge.cjs'))});
console.log(JSON.stringify(limitsFor({}, require(process.argv[3]))));\n`);
    const limits = (timeout?: string | null) => JSON.parse(runNode(file, bridgeArgs(timeout), { cwd: hooksDir, env: cleanEnv(), timeoutMs: 30_000 }).stdout);
    expect(limits()).toMatchObject({ totalMs: bridge.TOTAL_TIMEOUT_MS, hardMs: bridge.HARD_EXIT_MS });
    expect(limits(null)).toMatchObject({ totalMs: 8000, hardMs: 9000 });
  }, 60_000);

  it('the installed hook lets the queue commands of the main session through, whatever host they name (SELF-ACCESS-1)', () => {
    const line = (CommandLine: string) => call('conv-user', 'run_command', { CommandLine });
    for (const own of ['ravenseat fill', 'ravenseat orchestrator pulse --session prove --host antigravity', 'ravenseat show']) expect(line(own), own).toEqual({});
  }, 60_000);

  it('a read the Claude read hook closes to an agent is closed to the orchestrator and to a subagent, in the same words (AGY-HOST-1)', () => {
    const config = path.join(project, 'queue.config.json');
    const before = fs.readFileSync(config, 'utf8');
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(before), privatePaths: [{ path: 'ops/', read: false }], guards: { secretReads: 'block' } }));
    try {
      for (const file of ['ops/plan.md', 'data/board.key', '.env'].map((f) => path.join(project, f))) {
        const input = JSON.stringify({ hook_event_name: 'PreToolUse', agent_type: 'track', agent_id: 'a1', tool_name: 'Read', tool_input: { file_path: file }, cwd: project });
        const r = runNode(path.join(orch, 'hook-read-guard.mjs'), [], { input, cwd: project, env: cleanEnv({ QUEUE_ROOT: project }), timeoutMs: 30_000 });
        const claude = JSON.parse(r.stdout).hookSpecificOutput;
        expect(claude.permissionDecision, file).toBe('deny');
        for (const root of [undefined, 'conv-user']) {
          expect(call(root ? 'conv-sub' : 'conv-user', 'read_file', { Path: file }, project, [project], root), file).toEqual({ decision: 'deny', reason: claude.permissionDecisionReason });
        }
      }
    } finally {
      fs.writeFileSync(config, before);
    }
  }, 60_000);

  it('a time log that cannot be read is a deny, also when an archive beside it can (the real reader)', () => {
    const log = path.join(project, 'data', 'times.jsonl');
    const archive = path.join(project, 'data', 'times-2026-11.jsonl');
    const file = { Path: path.join(project, 'src', 'a.js'), Content: 'x' };
    fs.renameSync(log, archive);
    expect(call('conv-user', 'write_file', file)).toEqual({}); // only the archive: the first call of a month, no fault
    expect(call('conv-track', 'write_file', { Path: path.join(project, 'data', 'queue.json'), Content: '{}' }).decision).toBe('deny'); // a run the archive names
    fs.mkdirSync(log);
    const ag = path.join(orch, 'lib', 'clients', 'antigravity');
    const input = JSON.stringify({ hookEventName: 'PreToolUse', conversationId: 'conv-user', cwd: project, toolCall: { id: 't', name: 'write_file', args: file } });
    const r = runNode(path.join(ag, 'bridge.cjs'), ['--policy', path.join(ag, 'policyAntigravity.js')], { input, cwd: hooksDir, env: cleanEnv({ CQ_TEST_DIALOG: undefined }), timeoutMs: 30_000 });
    fs.rmdirSync(log);
    fs.renameSync(archive, log);
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(r.stdout).decision, r.out).toBe('deny');
  });
});
