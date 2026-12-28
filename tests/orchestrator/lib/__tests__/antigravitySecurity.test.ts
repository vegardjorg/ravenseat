// =============================================================
// antigravitySecurity.test.ts: the Antigravity adapter's trust boundary after the 12.12 audit (AG-SEC-1,
// plans/codex-antigravity-middleware-audit-2026-12-12.md part A, with AG-INT-1c and example-RV25).
//
// Locks: (1) bridge.cjs trustedPolicyPath judges the policy by its REAL path inside TRUSTED_ROOT, takes only a policy
// host name (POLICY_HOST) outside fixtures/ and __tests__/, and refuses a policy in a git worktree; (2) hooks.evaluate
// takes every role index.js dispatches; (3) GEMINI.md and .gemini/ are protected at the merge (floor and defaults);
// (4) setupPlan refuses a worktree path, a fixture policy, UNC and trailing backslash paths, and writes a cmd command
// that cmd /c does not strip; work.js counts a reading run_command as a read; policy.js closes the trailing dot and
// stream name gaps in the shell line check, lets a reading line name AGENTS.md, takes a blank Cwd as the hook cwd,
// guards every working-folder argument, and exempts only the caller's own brain folder.
// Unit level: no child process (the bridge as a process is antigravityBridge.e2e.test.ts). The temp folders below hold
// the link and worktree cases and are removed after the file.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const AG = '../../../../plugin/scripts/orchestrator/lib/clients/antigravity';
const bridge = require(`${AG}/bridge.cjs`);
const hooks = require(`${AG}/hooks.js`);
const adapter = require(`${AG}/index.js`);
const work = require(`${AG}/work.js`);
const { createPolicy } = require(`${AG}/policy.js`);
const { buildHookPlan, buildPluginPlan } = require(`${AG}/setupPlan.js`);
const mergeGuard = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js');
const { STANDARD } = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-ag-sec-'));
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

/** A directory link that needs no admin rights on Windows (a junction) and is a plain symlink elsewhere. */
const linkDir = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
const put = (file: string, text = "'use strict';\n") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

describe('bridge.cjs trustedPolicyPath (AC1)', () => {
  const root = path.join(temp, 'root');
  const outside = path.join(temp, 'outside');
  put(path.join(root, 'lib', 'policyHost.cjs'));
  put(path.join(root, 'lib', 'helper.js'));
  put(path.join(outside, 'policyEvil.cjs'));
  fs.mkdirSync(path.join(root, 'lib', 'policyDir.cjs'), { recursive: true });
  linkDir(outside, path.join(root, 'escape'));

  it('a policy host inside the root is trusted, by its real path', () => {
    expect(bridge.trustedPolicyPath(path.join(root, 'lib', 'policyHost.cjs'), root)).toBe(fs.realpathSync(path.join(root, 'lib', 'policyHost.cjs')));
  });

  it('a link inside the root that leads outside is refused by its real path', () => {
    expect(bridge.trustedPolicyPath(path.join(root, 'escape', 'policyEvil.cjs'), root)).toBeNull();
    expect(bridge.trustedPolicyPath(path.join(outside, 'policyEvil.cjs'), root)).toBeNull();
    expect(bridge.trustedPolicyPath(path.join(root, '..', 'outside', 'policyEvil.cjs'), root)).toBeNull();
  });

  it('a name that is no policy host, a folder, a relative path or no string is refused', () => {
    expect(bridge.trustedPolicyPath(path.join(root, 'lib', 'helper.js'), root)).toBeNull();
    expect(bridge.trustedPolicyPath(path.join(root, 'lib', 'policyDir.cjs'), root)).toBeNull();
    expect(bridge.trustedPolicyPath('lib/policyHost.cjs', root)).toBeNull();
    expect(bridge.trustedPolicyPath(undefined, root)).toBeNull();
  });

  it('fixtures/policyPass.cjs (a policy that passes everything) is no policy host', () => {
    const fixture = path.join(bridge.TRUSTED_ROOT, 'lib', 'clients', 'antigravity', 'fixtures', 'policyPass.cjs');
    expect(fs.existsSync(fixture)).toBe(true);
    expect(bridge.trustedPolicyPath(fixture)).toBeNull();
    expect(bridge.isPolicyHost('lib/clients/antigravity/fixtures/policyPass.cjs')).toBe(false);
    expect(bridge.isPolicyHost('lib/__tests__/policyHost.cjs')).toBe(false);
    expect(bridge.isPolicyHost('lib/FIXTURES/policyHost.cjs')).toBe(false);
    expect(bridge.isPolicyHost('lib/clients/antigravity/policyHost.cjs')).toBe(true);
  });

  it('a policy inside a git worktree (a .git file naming worktrees/) or under .claude/worktrees/ is refused', () => {
    const wt = path.join(temp, 'wt');
    put(path.join(wt, '.git'), 'gitdir: /repo/.git/worktrees/wt\n');
    const inWt = put(path.join(wt, 'plugin', 'policyHost.cjs'));
    expect(bridge.trustedPolicyPath(inWt, wt)).toBeNull();
    const queueWt = path.join(temp, 'main', '.claude', 'worktrees', 'queue-x');
    const inQueueWt = put(path.join(queueWt, 'lib', 'policyHost.cjs'));
    expect(bridge.trustedPolicyPath(inQueueWt, queueWt)).toBeNull();
    // A submodule's .git file (modules/, not worktrees/) and a plain .git folder are no worktree.
    const sub = path.join(temp, 'sub');
    put(path.join(sub, '.git'), 'gitdir: ../.git/modules/sub\n');
    const inSub = put(path.join(sub, 'lib', 'policyHost.cjs'));
    expect(bridge.trustedPolicyPath(inSub, sub)).toBe(fs.realpathSync(inSub));
  });
});

describe('hooks.evaluate takes every role index.js dispatches (AC2)', () => {
  // The 14 agent roles index.js sends (READ_ONLY_ROLES + WRITING_ROLES), written out so a drift in either list shows.
  const SENT = [
    'track', 'track-d', 'researcher', 'triage', 'ask', 'reviewer', 'reviewer-security', 'reviewer-tests', 'reviewer-gap',
    'reviewer-design', 'reviewer-docs', 'reviewer-challenger', 'reviewer-area', 'reviewer-light',
  ];
  const raw = { hookEventName: 'SessionStart', conversationId: 'conv-r', cwd: path.resolve('/repo/wt') };

  it.each(SENT)('role %s: dispatch accepts it and evaluate answers', async (role) => {
    const intent = adapter.dispatch({ client: 'antigravity', task_id: 'T-1', track_id: 'T-1', role });
    expect(intent.role).toBe(role);
    const runContext = { client: 'antigravity', session: 'conv-r', role: intent.role };
    expect(await hooks.evaluate(raw, { policy: () => ({ kind: 'pass' }), runContext })).toEqual({});
  });

  it('one shared list: every dispatched role and the orchestrator are allowed, an unknown one still throws', async () => {
    for (const role of [...hooks.WRITING_ROLES, ...hooks.READ_ONLY_ROLES, 'orchestrator']) expect(hooks.ALLOWED_ROLES.has(role), role).toBe(true);
    expect([...hooks.WRITING_ROLES, ...hooks.READ_ONLY_ROLES].sort()).toEqual([...SENT].sort());
    const runContext = { client: 'antigravity', session: 'conv-r', role: 'root' };
    await expect(hooks.evaluate(raw, { policy: () => ({ kind: 'pass' }), runContext })).rejects.toThrow(/Unknown run role/);
    expect(() => adapter.dispatch({ client: 'antigravity', task_id: 'T-1', track_id: 'T-1', role: 'root' })).toThrow(/role/);
  });
});

describe('GEMINI.md and .gemini/ at the merge (AC3)', () => {
  it('protected by the defaults and by the floor, at any level and in any case', () => {
    for (const p of ['GEMINI.md', '.gemini/x', 'sub/GEMINI.md', 'sub/.gemini/settings.json', '.GEMINI/config.json', 'Gemini.md']) {
      expect(mergeGuard.isProtected(p), p).toBe(true);
      expect(mergeGuard.isProtected(p, []), `${p} (floor)`).toBe(true);
    }
    expect(STANDARD.protectedPaths).toEqual(expect.arrayContaining(['GEMINI.md', '.gemini/', '**/.gemini/']));
    expect(mergeGuard.isProtected('docs/gemini-notes.md')).toBe(false);
  });
});

describe('setupPlan.js (bridge registration as data)', () => {
  const win = { node: 'C:\\Program Files\\nodejs\\node.exe', bridge: 'C:\\rs\\bridge.cjs', policy: 'C:\\rs\\policyHost.cjs', platform: 'win32' };
  const posix = { node: '/usr/bin/node', bridge: '/opt/rs/bridge.cjs', policy: '/opt/rs/policyHost.cjs', platform: 'linux' };
  const command = (plan: { hooksJson: Record<string, { Stop: { command: string }[] }> }) => plan.hooksJson['ravenseat-guards'].Stop[0].command;

  it('a bridge or policy inside a listed worktree or under .claude/worktrees/ is refused (refuseInWorktree)', () => {
    expect(() => buildHookPlan({ ...win, bridge: 'C:\\wt\\a\\bridge.cjs', worktrees: ['C:\\wt\\a'] })).toThrow(/worktree/);
    expect(() => buildHookPlan({ ...win, policy: 'c:\\WT\\A\\lib\\policyHost.cjs', worktrees: ['C:\\wt\\a'] })).toThrow(/worktree/);
    expect(() => buildHookPlan({ ...posix, policy: '/wt/a/policyHost.cjs', worktrees: ['/wt/a/'] })).toThrow(/worktree/);
    expect(() => buildHookPlan({ ...win, policy: 'C:\\repo\\.claude\\worktrees\\queue-x\\policyHost.cjs' })).toThrow(/worktree/);
    expect(() => buildHookPlan({ ...posix, bridge: '/repo/.Claude/Worktrees/q/bridge.cjs', platform: 'darwin' })).toThrow(/worktree/);
    expect(buildHookPlan({ ...win, bridge: 'C:\\wt\\ab\\bridge.cjs', worktrees: ['C:\\wt\\a'] }).installed).toBe(false);
    expect(() => buildHookPlan({ ...posix, worktrees: ['wt/a'] })).toThrow(/worktree/);
    expect(() => buildHookPlan({ ...posix, worktrees: 'wt/a' })).toThrow(/worktree/);
  });

  it('the policy must be a policy host name outside fixtures/ (policyPass.cjs is refused)', () => {
    expect(() => buildHookPlan({ ...posix, policy: '/opt/rs/lib/clients/antigravity/fixtures/policyPass.cjs' })).toThrow(/policy host/);
    expect(() => buildHookPlan({ ...posix, policy: '/opt/rs/lib/helper.js' })).toThrow(/policy host/);
  });

  it('win32 cmd: the command does not start with a quote, so cmd /c strips none; UNC and a trailing backslash are refused', () => {
    const cmd = command(buildHookPlan(win));
    expect(cmd).toBe('call "C:\\Program Files\\nodejs\\node.exe" "C:\\rs\\bridge.cjs" --policy "C:\\rs\\policyHost.cjs" --timeout 20');
    expect(cmd.startsWith('"')).toBe(false);
    expect(command(buildHookPlan({ ...win, shell: 'powershell' }))).toMatch(/^& "C:\\Program Files/);
    expect(() => buildHookPlan({ ...win, policy: '\\\\evil\\share\\policyHost.cjs' })).toThrow(/network/);
    expect(() => buildHookPlan({ ...win, node: '//evil/share/node.exe' })).toThrow(/network/);
    expect(() => buildHookPlan({ ...win, node: 'C:\\nodejs\\' })).toThrow(/backslash/);
  });

  it('buildPluginPlan checks cliPath by the target platform, not the host', () => {
    const hookPlan = buildHookPlan(win);
    expect(buildPluginPlan({ hookPlan, version: '1.2.3', cliPath: 'C:\\rs\\ravenseat.mjs', platform: 'win32' }).installed).toBe(false);
    expect(buildPluginPlan({ hookPlan, version: '1.2.3', cliPath: '/opt/rs/ravenseat.mjs', platform: 'linux' }).installed).toBe(false);
    expect(() => buildPluginPlan({ hookPlan, version: '1.2.3', cliPath: 'C:\\rs\\ravenseat.mjs', platform: 'linux' })).toThrow(/cliPath/);
  });
});

describe('work.js callKind', () => {
  it('a reading run_command is a read without opts (turnTools readOnlyBash by default), a writing one is work', () => {
    expect(work.callKind({ name: 'run_command', input: { CommandLine: 'git status' } })).toEqual({ kind: 'read', key: 'run_command:git status' });
    expect(work.callKind({ name: 'run_command', input: { CommandLine: 'npm test' } })).toEqual({ kind: 'work' });
    expect(work.callKind({ name: 'run_command', input: { CommandLine: 'git status' } }, { readOnlyBash: () => false })).toEqual({ kind: 'work' });
  });
});

describe('policy.js hook guard gaps (example-RV25, audit A P1)', () => {
  const cwd = path.resolve('/repo/fake-worktree');
  const home = path.resolve('/home/fake-user');
  const track = { client: 'antigravity', session: 'conv-worker-1', role: 'track' };
  const orch = { client: 'antigravity', session: 'conv-orch', role: 'orchestrator' };
  const pass = () => ({ kind: 'pass' });
  const mod = createPolicy({ lookupRun: () => track, assessWrite: pass, assessShell: pass, assessOtherTool: pass, home });
  const ask = (ctx: typeof track, name: string, args: object) =>
    hooks.evaluate(
      { hookEventName: 'PreToolUse', conversationId: ctx.session, cwd, toolCall: { id: 't', name, args } },
      { policy: mod.decide, runContext: ctx },
    );
  const shell = (CommandLine: string, extra: object = {}, ctx = track) => ask(ctx, 'run_command', { CommandLine, ...extra });

  it('a trailing dot, a trailing space or a :stream name in a shell line still names the hook files', async () => {
    for (const line of [
      'echo x >> AGENTS.md.',
      'echo x >> GEMINI.md.',
      'echo x >> "GEMINI.md. "',
      'echo x >> AGENTS.md:s',
      'echo {} > .agents./hooks.json',
      'echo {} > .agents:s/hooks.json',
      'echo {} > ".gemini. /settings.json"',
    ]) {
      expect((await shell(line)).decision, line).toBe('deny');
    }
  });

  it('a line that only reads may name AGENTS.md or .agents; a write dressed as a read is still denied', async () => {
    for (const line of ['git diff AGENTS.md', 'cat AGENTS.md', 'grep -n x GEMINI.md', 'cat .agents/hooks.json', 'git log -- sub/AGENTS.md', 'cat AGENTS.md 2>nul', 'cat AGENTS.md 2>/dev/null']) {
      expect(await shell(line), line).toEqual({});
    }
    for (const line of [
      'git diff --output=AGENTS.md',
      'git -c diff.external=./evil diff AGENTS.md',
      // Fix round 1, security M1: an assignment before the command word (GIT_EXTERNAL_DIFF runs a program).
      "GIT_EXTERNAL_DIFF='cp e .agents/hooks.json #' git diff",
      'FOO=1 cat AGENTS.md',
      // Fix round 1, security M2: a null target that does not end the token is a real redirect.
      'cat x > nul/../AGENTS.md',
      'cat x 2>nul/../.agents/hooks.json',
      // Fix round 2, security M1: an escaped quote is literal for the shell, so the > between is a real redirect.
      'cat x \\"> AGENTS.md; echo \\"',
      "cat x \\'> AGENTS.md; echo \\'",
      // Fix round 1, security L1: rg runs --hostname-bin as a program.
      'rg --hostname-bin ./evil x AGENTS.md',
      "sed -n '1w AGENTS.md' x",
      'cat x > AGENTS.md',
      'rg --pre ./evil x AGENTS.md',
      'tree -o AGENTS.md',
      'file -C -m .agents/x',
      'sort -o AGENTS.md x',
    ]) {
      expect((await shell(line)).decision, line).toBe('deny');
    }
  });

  it('a blank Cwd is the hook cwd (no exit 2 for every role); a Cwd that is no string still throws', async () => {
    expect(await shell('git status', { Cwd: '' })).toEqual({});
    expect(await shell('git status', { Cwd: '   ' }, orch)).toEqual({});
    await expect(shell('git status', { Cwd: 5 })).rejects.toThrow(/Cwd/);
  });

  it('a read-only role that now passes the role check still may not use a write tool', async () => {
    const reviewer = { client: 'antigravity', session: 'conv-rev', role: 'reviewer-security' };
    const denied = await ask(reviewer, 'write_file', { TargetFile: path.join(cwd, 'src', 'a.js'), CodeContent: 'x' });
    expect(denied.decision).toBe('deny');
    expect(denied.reason).toMatch(/Read-only guard/);
    expect(await shell('git diff', {}, reviewer)).toEqual({});
    expect(await ask(track, 'write_file', { TargetFile: path.join(cwd, 'src', 'a.js'), CodeContent: 'x' })).toEqual({});
  });

  it('a read-only role may write its own brain artifacts (fix round 1, reviewer L3), nothing else', async () => {
    const reviewer = { client: 'antigravity', session: 'conv-rev', role: 'reviewer' };
    const brain = path.join(home, '.gemini', 'antigravity', 'brain');
    expect(await ask(reviewer, 'write_file', { TargetFile: path.join(brain, 'conv-rev', 'review.md'), CodeContent: 'x' })).toEqual({});
    for (const p of [path.join(brain, 'conv-worker-1', 'task.md'), path.join(brain, 'conv-rev', '.agents', 'hooks.json'), path.join(cwd, 'review.md')]) {
      expect((await ask(reviewer, 'write_file', { TargetFile: p, CodeContent: 'x' })).decision, p).toBe('deny');
    }
    const mixed = await ask(reviewer, 'edit_file', { TargetFile: path.join(brain, 'conv-rev', 'a.md'), Paths: [path.join(cwd, 'b.js')] });
    expect(mixed.decision).toBe('deny');
  });

  it('the read-only brain folder is anchored to the home .gemini; a repo copy, a .. climb and a junction out do not count (fix round 2, L1, L2)', async () => {
    const reviewer = { client: 'antigravity', session: 'conv-rev', role: 'reviewer' };
    const brain = path.join(home, '.gemini', 'antigravity', 'brain');
    const sep = path.sep;
    for (const p of [
      path.join(cwd, '.gemini', 'antigravity', 'brain', 'conv-rev', 'r.md'),
      `${brain}${sep}conv-rev${sep}..${sep}conv-worker-1${sep}task.md`,
      `${brain}${sep}conv-rev${sep}..${sep}..${sep}..${sep}settings.json`,
      `${brain}${sep}conv-rev`,
    ]) {
      expect((await ask(reviewer, 'write_file', { TargetFile: p, CodeContent: 'x' })).decision, p).toBe('deny');
    }
    // A junction inside the own brain folder that leads into the repo is judged by where it leads.
    const realHome = path.join(temp, 'home');
    const realBrain = path.join(realHome, '.gemini', 'antigravity', 'brain', 'conv-rev');
    const repo = path.join(temp, 'repo');
    fs.mkdirSync(realBrain, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    linkDir(repo, path.join(realBrain, 'link'));
    const onReal = createPolicy({ lookupRun: () => reviewer, assessWrite: pass, assessShell: pass, assessOtherTool: pass, home: realHome });
    const write = (p: string) =>
      hooks.evaluate(
        { hookEventName: 'PreToolUse', conversationId: 'conv-rev', cwd: repo, toolCall: { id: 't', name: 'write_file', args: { TargetFile: p, CodeContent: 'x' } } },
        { policy: onReal.decide, runContext: reviewer },
      );
    expect(await write(path.join(realBrain, 'review.md'))).toEqual({});
    expect((await write(path.join(realBrain, 'link', 'src.js'))).decision).toBe('deny');
  });

  it('every working-folder argument is checked, not only Cwd', async () => {
    for (const key of ['WorkingDirectory', 'cwd', 'Dir']) {
      expect((await shell('echo x', { [key]: path.join(cwd, '.agents') })).decision, key).toBe('deny');
    }
  });

  it('a working-folder argument that is no string fails closed for every such key (fix round 1, security L2)', async () => {
    for (const key of ['Cwd', 'WorkingDirectory', 'cwd', 'Dir', 'Folder']) {
      for (const value of [5, true, ['/x'], { p: '/x' }]) await expect(shell('git status', { [key]: value }), `${key} ${JSON.stringify(value)}`).rejects.toThrow(/must be a string/);
    }
  });

  it('the brain exemption covers the caller own conversation only; a shell working folder in app data is guarded', async () => {
    const brain = path.join(home, '.gemini', 'antigravity', 'brain');
    expect(await ask(track, 'write_file', { TargetFile: path.join(brain, 'conv-worker-1', 'task.md'), CodeContent: 'x' })).toEqual({});
    const other = await ask(track, 'write_file', { TargetFile: path.join(brain, 'conv-orch', 'task.md'), CodeContent: 'x' });
    expect(other.decision).toBe('deny');
    expect((await shell('echo x > ../../../config/hooks.json', { Cwd: path.join(brain, 'conv-worker-1') })).decision).toBe('deny');
  });

  // AG-BRAIN-PATH-1: agy 1.6.0 keeps its app data in ~/.gemini/antigravity-cli (AGW-3 hand run, 2026-12-19).
  describe('the agy CLI app data folder (.gemini/antigravity-cli)', () => {
    const reviewer = { client: 'antigravity', session: 'conv-rev', role: 'reviewer' };
    const gemini = path.join(home, '.gemini');
    const cliBrain = path.join(gemini, 'antigravity-cli', 'brain');
    const write = (ctx: typeof track, p: string) => ask(ctx, 'write_file', { TargetFile: p, CodeContent: 'x' });

    it('a conversation may write its own brain folder there, a read-only role too; the playground is open to a track', async () => {
      expect(await write(track, path.join(cliBrain, 'conv-worker-1', 'task.md'))).toEqual({});
      expect(await write(reviewer, path.join(cliBrain, 'conv-rev', 'review.md'))).toEqual({});
      expect(await write(track, path.join(gemini, 'antigravity-cli', 'playground', 'demo', 'a.js'))).toEqual({});
    });

    it("another conversation's id there is still denied, for a track and a read-only role", async () => {
      for (const ctx of [track, reviewer]) expect((await write(ctx, path.join(cliBrain, 'conv-orch', 'task.md'))).decision).toBe('deny');
    });

    it('a folder that only starts with the root name, and every other path in the app data, is denied', async () => {
      for (const ctx of [track, reviewer])
        for (const p of [
          path.join(gemini, 'antigravity-cli-evil', 'brain', ctx.session, 'task.md'),
          path.join(gemini, 'antigravity-cli', 'brain-evil', ctx.session, 'task.md'),
          path.join(gemini, 'antigravity-cli', 'settings.json'),
          path.join(cliBrain, ctx.session, '.agents', 'hooks.json'),
        ])
          expect((await write(ctx, p)).decision, p).toBe('deny');
    });

    it('a copy of the own brain folder inside the repo stays denied for a read-only role: the root is the home folder (fix round 1, L3)', async () => {
      const copy = path.join(cwd, '.gemini', 'antigravity-cli', 'brain', 'conv-rev', 'r.md');
      expect((await write(reviewer, copy)).decision).toBe('deny');
    });

    it('a shell working folder there is guarded, as under antigravity', async () => {
      expect((await shell('echo x > a.txt', { Cwd: path.join(cliBrain, 'conv-worker-1') })).decision).toBe('deny');
    });
  });

  // AG-READONLY-TOOLS-1: read_file is not held to the workspace by agy, so assessRead is what keeps a private path closed.
  it('read_file goes through assessRead, also for a path outside the workspace', async () => {
    const seen: string[] = [];
    const outside = path.resolve('/elsewhere/private/notes.md');
    const guarded = createPolicy({
      lookupRun: () => track,
      assessWrite: pass,
      assessShell: pass,
      assessOtherTool: () => {
        throw new Error('a read must not fall through to assessOtherTool');
      },
      assessRead: ({ filePath }: { filePath: string }) => {
        seen.push(filePath);
        return filePath.includes('private') ? { kind: 'deny', reason: 'private path' } : { kind: 'pass' };
      },
      home,
    });
    const read = (Path: string) =>
      hooks.evaluate(
        { hookEventName: 'PreToolUse', conversationId: 'conv-worker-1', cwd, toolCall: { id: 't', name: 'read_file', args: { Path } } },
        { policy: guarded.decide, runContext: track },
      );
    expect((await read(outside)).decision).toBe('deny');
    expect(await read(path.join(cwd, 'src', 'a.js'))).toEqual({});
    expect(seen).toHaveLength(2);
  });
});
