// =============================================================
// clientTrust.test.ts: lib/clients/trust.cjs, the one trust check the Codex and Antigravity bridges share
// (CLIENT-TRUST-SHARE-1), and the one read allow-list the Antigravity line check now takes from lib/controlFiles.js.
//
// Locks: (1) both bridges use the shared trustedPolicyPath, constants and exitWith (no second copy to drift); (2) the
// shared check's options keep each bridge's rule: Codex lets a missing file pass (require fails later), Antigravity
// refuses it and a worktree path; (3) controlFiles.onlyReads/readCommand are exported and the Antigravity read check
// follows them (an rg or git option off the allow-list is no read any more).
// Unit level: no child process. Temp folders are removed after the file.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const trust = require(`${LIB}/clients/trust.cjs`);
const codex = require(`${LIB}/clients/codex/bridge.cjs`);
const ag = require(`${LIB}/clients/antigravity/bridge.cjs`);
const CF = require(`${LIB}/controlFiles.js`);
const SC = require(`${LIB}/shellCommands.js`);
const { createPolicy } = require(`${LIB}/clients/antigravity/policy.js`);
const hooks = require(`${LIB}/clients/antigravity/hooks.js`);
/* eslint-enable @typescript-eslint/no-require-imports */

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-client-trust-'));
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

const put = (file: string, text = "'use strict';\n") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

describe('one trust module for both bridges', () => {
  it('both bridges take the root, the naming rule and the exit from trust.cjs', () => {
    expect(codex.TRUSTED_ROOT).toBe(trust.TRUSTED_ROOT);
    expect(ag.TRUSTED_ROOT).toBe(trust.TRUSTED_ROOT);
    expect(codex.POLICY_HOST).toBe(trust.POLICY_HOST);
    expect(ag.POLICY_HOST).toBe(trust.POLICY_HOST);
    expect(codex.NOT_HOST_DIRS).toBe(trust.NOT_HOST_DIRS);
    expect(ag.isPolicyHost).toBe(trust.isPolicyHost);
    expect(path.basename(trust.TRUSTED_ROOT)).toBe('orchestrator');
  });

  it('the shared check: real path inside the root, a policy host name, no test folder, a file', () => {
    const root = path.join(temp, 'root');
    const host = put(path.join(root, 'lib', 'policyHost.cjs'));
    put(path.join(root, 'lib', 'helper.js'));
    put(path.join(root, 'lib', 'Fixtures', 'policyPass.cjs'));
    fs.mkdirSync(path.join(root, 'lib', 'policyDir.cjs'), { recursive: true });
    expect(trust.trustedPolicyPath(host, root)).toBe(fs.realpathSync(host));
    expect(trust.trustedPolicyPath(path.join(root, 'lib', 'helper.js'), root)).toBeNull();
    expect(trust.trustedPolicyPath(path.join(root, 'lib', 'Fixtures', 'policyPass.cjs'), root)).toBeNull();
    expect(trust.trustedPolicyPath(path.join(root, 'lib', 'policyDir.cjs'), root)).toBeNull();
    expect(trust.trustedPolicyPath(path.join(root, '..', 'policyHost.cjs'), root)).toBeNull();
    expect(trust.trustedPolicyPath(`${host}\0`, root)).toBeNull();
    expect(trust.trustedPolicyPath('lib/policyHost.cjs', root)).toBeNull();
    expect(trust.trustedPolicyPath(42, root)).toBeNull();
  });

  it('a missing file passes only with allowMissing (the Codex rule); the Antigravity bridge refuses it', () => {
    const root = path.join(temp, 'missing');
    fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
    const gone = path.join(root, 'lib', 'policyGone.cjs');
    expect(trust.trustedPolicyPath(gone, root)).toBeNull();
    expect(trust.trustedPolicyPath(gone, root, { allowMissing: true })).toBe(path.join(fs.realpathSync(path.join(root, 'lib')), 'policyGone.cjs'));
    expect(codex.trustedPolicyPath(gone, root)).not.toBeNull();
    expect(ag.trustedPolicyPath(gone, root)).toBeNull();
  });

  it('a worktree path is refused only with refuseWorktree (the Antigravity rule)', () => {
    const wt = path.join(temp, 'wt');
    put(path.join(wt, '.git'), 'gitdir: /repo/.git/worktrees/wt\n');
    const inWt = put(path.join(wt, 'lib', 'policyHost.cjs'));
    expect(trust.inWorktree(fs.realpathSync(inWt))).toBe(true);
    expect(trust.trustedPolicyPath(inWt, wt, { refuseWorktree: true })).toBeNull();
    expect(ag.trustedPolicyPath(inWt, wt)).toBeNull();
    expect(codex.trustedPolicyPath(inWt, wt)).toBe(fs.realpathSync(inWt));
  });
});

describe('one read allow-list (controlFiles readCommand) in the Antigravity read check', () => {
  const cwd = path.resolve('/repo/fake-worktree');
  const home = path.resolve('/home/fake-user');
  const track = { client: 'antigravity', session: 'conv-worker-1', role: 'track' };
  const pass = () => ({ kind: 'pass' });
  const mod = createPolicy({ lookupRun: () => track, assessWrite: pass, assessShell: pass, assessOtherTool: pass, home });
  const shell = (CommandLine: string) =>
    hooks.evaluate(
      { hookEventName: 'PreToolUse', conversationId: track.session, cwd, toolCall: { id: 't', name: 'run_command', args: { CommandLine } } },
      { policy: mod.decide, runContext: track },
    );

  it('controlFiles exports onlyReads and readCommand', () => {
    expect(CF.onlyReads('git diff AGENTS.md')).toBe(true);
    expect(CF.onlyReads('rg --pre cat x AGENTS.md')).toBe(false);
    const [c] = SC.commandList('git log --oneline').commands;
    expect(CF.readCommand(c)).toBe(true);
  });

  it('a reading line may name AGENTS.md, with cd and pwd as neutral words', async () => {
    for (const line of ['cd sub && git diff AGENTS.md', 'pwd && cat AGENTS.md', 'git log --oneline -- AGENTS.md', 'rg -n x AGENTS.md', 'wc -l AGENTS.md']) {
      expect(await shell(line), line).toEqual({});
    }
  });

  it('a read option off the allow-list is no read any more (the stricter check), so the line is denied', async () => {
    for (const line of [
      'git diff --ext-diff AGENTS.md',
      'git diff --textconv AGENTS.md',
      'git log --out=AGENTS.md',
      'git grep -O x AGENTS.md',
      'rg --search-zip x AGENTS.md',
      'rg --pre-glob x AGENTS.md',
      'nl AGENTS.md',
      'FOO=1 cat AGENTS.md',
      // Fix round 1 (security L1, L2): nothing the old Antigravity check refused passes now. Words it did not take
      // (uniq, sort: a PowerShell script block, cmd /O) and git global options before the subcommand (-p forces a pager).
      'sort -r AGENTS.md',
      'uniq -c AGENTS.md',
      'diff a AGENTS.md',
      'uniq x AGENTS.md',
      'sort --output=x AGENTS.md',
      'sort --compress-program=x AGENTS.md',
      'ls | sort { x } AGENTS.md',
      'sort /O AGENTS.md',
      'git -p diff AGENTS.md',
      'git -C x diff AGENTS.md',
      'git --git-dir=x diff AGENTS.md',
      // KS-S30 (CLIENT-TRUST-SHARE-1 review L1): the old writing flags, also after `--` and as a prefix.
      'git diff -- --output=x AGENTS.md',
      'rg -- --pre=x AGENTS.md',
      'grep -O x AGENTS.md',
      'cat -O AGENTS.md',
      'grep --pre=x AGENTS.md',
      'git log -- --ext-diff AGENTS.md',
    ]) {
      expect((await shell(line)).decision, line).toBe('deny');
    }
  });
});
