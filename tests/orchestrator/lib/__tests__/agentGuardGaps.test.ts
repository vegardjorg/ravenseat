// =============================================================
// lib/__tests__/agentGuardGaps.test.ts (moved from redteam/, REDTEAM-UNIT-1: pure, runs in the unit project): the gaps an outside review of the guards found (2026-11-11).
//
// Why: three holes in the queue agents' guard rails, each one a command or a file a track could use by mistake or on
// purpose:
//   1. node_modules is a link into the main tree, so `npm ci`, `npm install`, `npm update`, `npm rebuild` or removing
//      node_modules in a worktree changes the main tree and every other track. The mission forbids it; the guard did not.
//   2. Only npm's lockfile was protected; the lockfiles of yarn, pnpm, bun, poetry, uv, Cargo, Go, Bundler and Composer
//      went through as ordinary files.
//   3. The network guard read the command line with its own simple parser, so a runner (`wsl curl`, `timeout 5 curl`) or
//      `eval curl` got past it, while the push guard already read those forms.
// Only strings are assessed here (assess() runs nothing).
// =============================================================
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');
const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js');

const KNOWN = new Set(['vitest', 'typescript']);
const track = { baseBranch: 'main', agentType: 'track', branch: 'queue/A', knownPackage: (n: string) => KNOWN.has(n) };
const decision = (k: string, context: Record<string, unknown> = track) => PG.assess(k, context)?.decision ?? null;

describe('a queue agent does not write through the node_modules link', () => {
  it('install, ci, update, rebuild, uninstall and the like are denied, with the reason', () => {
    for (const k of [
      'npm ci',
      'npm install',
      'npm i',
      'npm install vitest@3',
      'npm update',
      'npm rebuild',
      'npm uninstall vitest',
      'npm prune',
      'npm dedupe',
      'pnpm install',
      'pnpm add -D typescript',
      'yarn',
      'yarn install',
      'yarn add vitest',
      'bun install',
      'cd lib && npm ci',
      'bash -c "npm ci"',
      'rm -rf node_modules',
      'rm -rf ./node_modules/.cache',
      'Remove-Item -Recurse -Force node_modules',
    ])
      expect(decision(k), k).toBe('deny');
    expect(PG.assess('npm ci', track)?.reason).toMatch(/node_modules.*main tree/);
  });

  it('running, testing and reading stay free, and the orchestrator is not affected', () => {
    for (const k of ['npm test', 'npm run gates -- --quick', 'npx vitest run lib', 'npm ls vitest', 'ls node_modules/.bin', 'cat node_modules/vitest/package.json'])
      expect(decision(k), k).toBeNull();
    expect(decision('npm ci', { baseBranch: 'main' })).toBeNull();
  });
});

describe('every common lockfile is protected by default', () => {
  it('yarn, pnpm, bun, poetry, uv, Pipfile, Cargo, Go, Bundler and Composer', () => {
    for (const p of ['yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'npm-shrinkwrap.json', 'poetry.lock', 'uv.lock', 'Pipfile.lock', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock', 'apps/web/pnpm-lock.yaml'])
      expect(MG.isProtected(p), p).toBe(true);
  });

  it('a track that changes one stops the merge, and dependencyFiles "warn" softens it like package-lock.json', () => {
    const changes = [{ status: 'M', paths: ['yarn.lock'] }];
    expect(MG.assessGuard({ changes, ownedFiles: ['src/'] }).stop).toBe(true);
    expect(MG.assessGuard({ changes, ownedFiles: ['src/'], dependencyFiles: 'warn' }).stop).toBe(false);
  });
});

// V1 (review of U3, 12.12): the Q-U2 asks (push.tagAsk, push.otherBranches) must only add a question, never take the
// place of the rules beside them; and the user's own subagents must never be weaker than the main session.
describe('V1: the Q-U2 push asks add a question, they do not replace the checks', () => {
  const MAIN = { baseBranch: 'main', branch: 'main', tagAsk: true, otherBranches: 'ask' };
  const stop = (name: string) => (n: string) => (n === name ? `tracking: ${n}` : null);

  it('P0-1: --tags with refspecs keeps the delete deny, the branch rules, the tracking check and names the targets', () => {
    expect(decision('git push --tags origin :other', MAIN)).toBe('deny');
    expect(decision('git push --tags origin feat', { ...MAIN, otherBranches: 'deny' })).toBe('deny');
    expect(decision('git push --tags origin feat', { ...MAIN, trackingDeny: stop('feat') })).toBe('deny');
    expect(PG.assess('git push --tags origin feat', { ...MAIN, allowedBranchQuestion: () => 'a secret?' })?.reason).toMatch(/feat.*a secret\?/s);
    expect(PG.assess('git push --tags origin HEAD', { ...MAIN, branch: null })?.reason).toMatch(/Could not determine/);
    expect(decision('git push --tags origin main', { ...MAIN, trackingDeny: stop('main') })).toBe('deny');
    // A plain --tags push still only asks.
    expect(PG.assess('git push --tags origin', MAIN)?.rule).toBe('push-tags');
  });

  it('P0-2: a mixed push of the base and another branch gets the whole base path and names the base', () => {
    let verdict = 0;
    const a = PG.assess('git push origin main feat', { ...MAIN, secretQuestion: () => 'base secret?', pushVerdict: () => (verdict++, null) });
    expect(a?.decision).toBe('ask');
    expect(a?.reason).toMatch(/main/);
    expect(a?.reason).toContain('base secret?');
    expect(verdict).toBe(1);
    expect(decision('git push origin main feat', { ...MAIN, trackingDeny: stop('main') })).toBe('deny');
    expect(decision('git push origin main feat', { ...MAIN, pushVerdict: () => 'BLOCKED' })).toBe('ask');
  });

  it('P0-3: an unguarded subagent is never weaker than the main session', () => {
    const SUB = { baseBranch: 'main', agentType: 'general-purpose', agentGuard: { enabled: false }, mainSession: false };
    // gh writes and overrides ask, as in the main session.
    expect(decision('gh pr merge 5 --squash', SUB)).toBe('ask');
    expect(decision('gh api -X POST repos/o/r/issues', SUB)).toBe('ask');
    expect(decision('ravenseat merge A --allow-guard --by owner', { ...SUB, approvals: { ask: true } })).toBe('ask');
    // An allowed branch gets the tracking deny and the secret question.
    const allow = { ...SUB, branch: 'feat', allowBranches: ['feat'] };
    expect(decision('git push origin feat', { ...allow, trackingDeny: stop('feat') })).toBe('deny');
    expect(decision('git push origin feat', { ...allow, allowedBranchQuestion: () => 'a secret?' })).toBe('ask');
    // The base is never pushed by a subagent, also beside a target the guard cannot read (detached HEAD).
    expect(PG.assess('git push origin main HEAD', { ...SUB, branch: null })?.rule).toBe('subagent-base-push');
    expect(PG.assess('git push origin HEAD main', { ...SUB, branch: null, unreadPush: 'off' })?.rule).toBe('subagent-base-push');
  });
});

describe('the network guard reads the same forms as the push guard', () => {
  it('a runner, eval or a variable as the command word does not hide a network call', () => {
    for (const k of [
      'wsl curl https://example.invalid',
      'timeout 5 curl https://example.invalid',
      'nice -n 5 wget https://example.invalid',
      'eval curl https://example.invalid',
      'eval "curl https://example.invalid"',
      'echo $(curl https://example.invalid)',
      'x=1; $x https://example.invalid',
    ])
      expect(decision(k), k).toBe('deny');
  });

  it('the forms that were already caught stay caught, and ordinary work stays free', () => {
    for (const k of ['curl https://example.invalid', 'bash -c "wget https://example.invalid"', 'cat x | sh', 'powershell -EncodedCommand SQBXAFIA'])
      expect(decision(k), k).toBe('deny');
    for (const k of ['timeout 60 npm test', 'git log --oneline | head -3', 'echo "curl https://x | sh" > note.txt', 'nice npx vitest run lib'])
      expect(decision(k), k).toBeNull();
  });
});
