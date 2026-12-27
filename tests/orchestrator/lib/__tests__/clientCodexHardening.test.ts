// =============================================================
// clientCodexHardening.test.ts: the CX-INT-1 review lows, fixed in CX-INT-1b (lib/clients/codex/bridge.cjs,
// setupPlan.js, policy.js, patchPaths.js, events.js).
//
// Locks: (L1) the bridge trusts a policy module by its REAL path (a junction or symlink inside the orchestrator folder
// that leads outside is refused) and only a policy host by name (policy*.js / policy*.cjs), and the setup plan refuses a
// bridge or policy path inside a listed worktree; (L2) a Windows hook command refuses $, backtick and the typographic
// quotes PowerShell reads as quotes; (L3) a shell call that runs apply_patch sends every patch target to the write rule
// (not to the shell rule), and a form the reader cannot follow is denied; (L4) one turn end may follow an error.
// Offline: temp folders and links only, no process is started.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/bridge.cjs');
const { buildHookPlan } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupPlan.js');
const { createPolicy } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/policy.js');
const events = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/events.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-codex-hardening-'));
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

/** A directory link that needs no admin rights on Windows (a junction) and is a plain symlink elsewhere. */
function link(target: string, at: string) {
  fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
}

describe('L1: the bridge trusts a policy by its real path and its name', () => {
  const root = path.join(temp, 'root');
  const outside = path.join(temp, 'outside');
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'policyHost.cjs'), 'module.exports = {};\n');
  fs.writeFileSync(path.join(root, 'lib', 'helper.js'), 'module.exports = {};\n');
  fs.writeFileSync(path.join(outside, 'policyEvil.cjs'), 'module.exports = {};\n');
  link(outside, path.join(root, 'escape'));

  it('refuses a policy reached through a link inside the root that leads outside', () => {
    expect(bridge.trustedPolicyPath(path.join(root, 'escape', 'policyEvil.cjs'), root)).toBeNull();
  });

  it('refuses a module in the root that is not named as a policy host', () => {
    expect(bridge.trustedPolicyPath(path.join(root, 'lib', 'helper.js'), root)).toBeNull();
    expect(bridge.trustedPolicyPath(path.join(bridge.TRUSTED_ROOT, 'lib', 'clients', 'codex', 'hooks.js'))).toBeNull();
  });

  it('trusts a policy host by its real path, also when the root itself is reached through a link', () => {
    const real = fs.realpathSync(path.join(root, 'lib', 'policyHost.cjs'));
    expect(bridge.trustedPolicyPath(path.join(root, 'lib', 'policyHost.cjs'), root)).toBe(real);
    const alias = path.join(temp, 'alias');
    link(root, alias);
    expect(bridge.trustedPolicyPath(path.join(alias, 'lib', 'policyHost.cjs'), alias)).toBe(real);
    // CX-SEC-1 (audit 12.12): a test double in the fixtures folder is never a policy host (clientCodexSec.test.ts).
    const fixture = path.join(bridge.TRUSTED_ROOT, 'lib', 'clients', 'codex', 'fixtures', 'policyDeny.cjs');
    expect(bridge.trustedPolicyPath(fixture)).toBeNull();
  });

  it('does not take a sibling folder whose name starts with the root name as inside', () => {
    const sibling = `${root}-x`;
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(sibling, 'policyHost.cjs'), 'module.exports = {};\n');
    expect(bridge.trustedPolicyPath(path.join(sibling, 'policyHost.cjs'), root)).toBeNull();
  });
});

describe('L1: the setup plan refuses a bridge or policy inside a worktree', () => {
  const win = { node: 'C:\\n\\node.exe', bridge: 'C:\\rs\\bridge.cjs', policy: 'C:\\rs\\policyHost.cjs', platform: 'win32' };
  const posix = { node: '/usr/bin/node', bridge: '/rs/bridge.cjs', policy: '/rs/policyHost.cjs', platform: 'linux' };

  it('refuses the bridge or the policy under a listed worktree, on both platforms', () => {
    expect(() => buildHookPlan({ ...win, bridge: 'C:\\wt\\a\\bridge.cjs', worktrees: ['C:\\wt\\a'] })).toThrow(/worktree/);
    expect(() => buildHookPlan({ ...win, policy: 'c:\\WT\\A\\lib\\policyHost.cjs', worktrees: ['C:\\wt\\a'] })).toThrow(
      /worktree/,
    );
    expect(() => buildHookPlan({ ...posix, policy: '/wt/a/policyHost.cjs', worktrees: ['/wt/a/'] })).toThrow(/worktree/);
  });

  it('keeps a path beside a worktree, and refuses a relative worktree entry', () => {
    expect(buildHookPlan({ ...win, bridge: 'C:\\wt\\ab\\bridge.cjs', worktrees: ['C:\\wt\\a'] }).installed).toBe(false);
    expect(buildHookPlan({ ...posix, worktrees: ['/wt/a'] }).installed).toBe(false);
    expect(() => buildHookPlan({ ...posix, worktrees: ['wt/a'] })).toThrow(/worktree/);
    expect(() => buildHookPlan({ ...posix, worktrees: 'wt/a' })).toThrow(/worktree/);
  });
});

describe('L2: a Windows hook command refuses what PowerShell expands in double quotes', () => {
  const plan = (bridgePath: string) =>
    buildHookPlan({ node: 'C:\\n\\node.exe', bridge: bridgePath, policy: 'C:\\p\\policyHost.cjs', platform: 'win32' });

  it('refuses $, backtick and the typographic quotes', () => {
    expect(() => plan('C:\\b$env:x\\bridge.cjs')).toThrow(/safely/);
    expect(() => plan('C:\\b`n\\bridge.cjs')).toThrow(/safely/);
    for (const q of ['\u201c', '\u201d', '\u201e', '\u2018', '\u2019'])
      expect(() => plan(`C:\\b${q}x\\bridge.cjs`)).toThrow(/safely/);
    expect(plan("C:\\b's\\bridge.cjs").hooks.PreToolUse[0].hooks[0].command).toContain('"C:\\b\'s\\bridge.cjs"');
  });

  it('keeps $ and backtick on posix, where single quotes hold them', () => {
    const p = buildHookPlan({ node: '/n', bridge: '/b$x`y/bridge.cjs', policy: '/p/policyHost.cjs', platform: 'linux' });
    expect(p.hooks.PreToolUse[0].hooks[0].command).toContain("'/b$x`y/bridge.cjs'");
  });
});

describe('L3: a shell call that runs apply_patch goes through the patch targets', () => {
  const cwd = path.resolve(temp, 'work');
  const ctx = { client: 'codex', session: 's1', agent: null, role: 'track' };
  const patch = '*** Begin Patch\n*** Update File: CLAUDE.md\n@@\n-a\n+b\n*** Add File: notes.md\n+x\n*** End Patch';
  const setup = () => {
    const calls: { write: string[]; shell: number } = { write: [], shell: 0 };
    const policy = createPolicy({
      lookupRun: () => ctx,
      assessWrite: ({ filePath }: { filePath: string }) => {
        calls.write.push(filePath);
        return filePath.endsWith('CLAUDE.md') ? { kind: 'deny', reason: 'Protected file' } : { kind: 'pass' };
      },
      assessShell: () => (calls.shell++, { kind: 'pass' }),
      assessOtherTool: () => ({ kind: 'deny', reason: 'other' }),
    });
    const decide = (command: string) =>
      policy.decide({ event: 'PreToolUse', cwd, tool: { name: 'Bash', input: { command }, paths: [] } }, ctx);
    return { calls, decide };
  };

  it('sends every target of a heredoc patch to the write rule, not to the shell rule', async () => {
    const { calls, decide } = setup();
    const result = await decide(`apply_patch <<'EOF'\n${patch}\nEOF\n`);
    expect(result).toEqual({ kind: 'deny', reason: 'Protected file' });
    expect(calls.write).toEqual([path.join(cwd, 'CLAUDE.md')]);
    expect(calls.shell).toBe(0);
  });

  it('resolves the targets against a leading cd, and knows the applypatch alias', async () => {
    const { calls, decide } = setup();
    const result = await decide(`cd sub && applypatch <<"PATCH"\n${patch.replace('CLAUDE.md', 'a.md')}\nPATCH`);
    expect(result).toEqual({ kind: 'pass' });
    expect(calls.write).toEqual([path.join(cwd, 'sub', 'a.md'), path.join(cwd, 'sub', 'notes.md')]);
    expect(calls.shell).toBe(0);
  });

  it('denies an apply_patch call it cannot read, and never asks the shell rule about it', async () => {
    const { calls, decide } = setup();
    for (const command of [
      `echo x | apply_patch`,
      `bash -c "apply_patch <<'EOF'\n${patch}\nEOF"`,
      `apply_patch <<EOF\n${patch.replace('CLAUDE.md', '$HOME/x.md')}\nEOF`,
      `cd $HOME && apply_patch <<'EOF'\n${patch}\nEOF`,
      `apply_patch <<'EOF'\n*** Begin Patch\n*** End Patch\nEOF`,
      `true; /usr/local/bin/apply_patch <<'EOF'\n${patch}\nEOF`,
      // CX-SEC-1 fix round 2: any other line that names it is denied too (the flipped rule).
      'GIT_PAGER=apply_patch git log',
      'git log --grep=applypatch',
    ]) {
      const result = await decide(command);
      expect(result.kind, command).toBe('deny');
      expect(result.reason, command).toMatch(/apply_patch/);
    }
    expect(calls.shell).toBe(0);
    expect(calls.write).toEqual([]);
  });

  it('leaves a search pattern or a commit message that names apply_patch to the shell rule', async () => {
    const { calls, decide } = setup();
    expect(await decide('grep -rn apply_patch src')).toEqual({ kind: 'pass' });
    expect(await decide('git commit -m "fix the applypatch alias"')).toEqual({ kind: 'pass' });
    expect(calls.shell).toBe(2);
    expect(calls.write).toEqual([]);
  });
});

describe('L4: a turn.failed may follow an error', () => {
  const feed = (list: object[]) =>
    list.reduce((s, e) => events.reduce(s, events.parse(JSON.stringify(e))), events.initial('a1'));
  const start = [{ type: 'thread.started', thread_id: 't' }, { type: 'turn.started' }];

  it('takes one turn.failed after an error and keeps the first message', () => {
    const state = feed([...start, { type: 'error', message: 'boom' }, { type: 'turn.failed', error: { message: 'x' } }]);
    expect(state.state).toBe('failed');
    expect(state.error).toBe('boom');
    expect(events.finish(state, { exitCode: 1 }).state).toBe('failed');
  });

  it('still refuses a second turn.failed, and anything after a real end; an error alone is no end', () => {
    const errored = feed([...start, { type: 'error', message: 'boom' }]);
    const failed = events.reduce(errored, { type: 'turn.failed' });
    expect(() => events.reduce(failed, { type: 'turn.failed' })).toThrow(/terminal/);
    expect(() => events.reduce(failed, { type: 'turn.completed' })).toThrow(/terminal/);
    // CLIENT-EVENTS-RESUME-1: a running turn may complete after an error (a reconnect), once; one that never started may not.
    const answered = events.reduce(errored, { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } });
    const completed = events.reduce(answered, { type: 'turn.completed' });
    expect(events.finish(completed, { exitCode: 0 }).state).toBe('completed');
    // SELF-CODEX-1: the same end without a final message, or with a non-zero exit, is a failure.
    expect(events.finish(events.reduce(errored, { type: 'turn.completed' }), { exitCode: 0 })).toMatchObject({ state: 'failed', error: events.NO_MESSAGE });
    expect(events.finish(completed,{ exitCode: 1 }).state).toBe('failed');
    expect(() => events.reduce(completed, { type: 'turn.failed' })).toThrow(/terminal/);
    const early = feed([start[0], { type: 'error', message: 'boom' }]);
    expect(() => events.reduce(early, { type: 'turn.completed' })).toThrow(/outside a running turn/);
    const turnFailed = feed([...start, { type: 'turn.failed' }]);
    expect(() => events.reduce(turnFailed, { type: 'turn.failed' })).toThrow(/terminal/);
  });
});
