// =============================================================
// lib/__tests__/agentPushExecAbbrev.test.ts (moved from redteam/, REDTEAM-UNIT-1: pure, unit project): an abbreviated program option does not hide a command (PERM-4c, PERM-4 review L1).
//
// Why: git takes any unambiguous abbreviation of a long option, so `--upl=x` is `--upload-pack=x`, `--rec=x` (push)
// is `--receive-pack=x` and `--e=x` (push) is `--exec=x`. Each runs a program of the caller's choice. The reading
// matched only the full names, so an abbreviated form with a push inside was let through. Every prefix of the three
// names now counts as a part the reading cannot see into. Longer options that only share a few letters
// (`--recurse-submodules`, `--repo`, `--update-head-ok`, `--exit-code`) stay readable. A bare `--` does not end
// the check: git hands it to an option that takes a value (`-o --`), and the option after it still runs.
// Only strings are assessed here (nothing runs).
// =============================================================
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SC = require('../../../../plugin/scripts/orchestrator/lib/shellCommands.js');
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');

const opaque = (k: string): boolean => SC.commandList(k).commands.some((c: { opaque?: string | null }) => Boolean(c.opaque));
const track = { baseBranch: 'main', agentType: 'ravenseat:track', branch: 'queue/A' };
const main = { baseBranch: 'main', branch: 'main' };
const decision = (k: string, context: Record<string, unknown> = track) => PG.assess(k, context)?.decision ?? null;

const ABBREVIATED = [
  'git fetch --upl=x .',
  'git push --rec=x',
  'git fetch --upl x .',
  'git fetch --uplo=x origin',
  'git fetch --upload=x origin',
  'git fetch --upload-p=x origin',
  'git pull --upl=x origin main',
  'git ls-remote --upl=x .',
  'git push --rece=x origin HEAD',
  'git push --receive=x origin HEAD',
  'git push --e=x origin HEAD',
  'git push --ex=x origin HEAD',
  'git push --exe=x origin HEAD',
  'git archive --exe=x --remote=. HEAD',
  'git rebase --exe="npm test" HEAD~1',
  // git hands a bare -- to an option that takes a value, so the option after it is still read (fix round 1, H1).
  'git fetch -o -- --upload-pack=x .',
  'git fetch --server-option -- --upl=x .',
  'git fetch -- --upl',
];

describe('an abbreviated --upload-pack, --receive-pack or --exec is a part the reading cannot see into', () => {
  it('each abbreviation is opaque', () => {
    for (const k of ABBREVIATED) expect(opaque(k), k).toBe(true);
  });

  it('the full names stay opaque', () => {
    for (const k of ['git fetch --upload-pack=x .', 'git push --receive-pack=x', 'git push --exec=x', 'git fetch-pack --exec=x .'])
      expect(opaque(k), k).toBe(true);
  });

  it('a push hidden in an abbreviated option is denied for a queue agent and asked for the main session', () => {
    for (const k of [
      'git fetch --upl="git push origin HEAD:main" .',
      'git fetch --upload="git push origin HEAD:main" origin',
      'git pull --upl "git push origin HEAD:main" origin main',
      'git ls-remote --upl="git push origin HEAD:main" .',
      'git fetch -o -- --upload-pack="git push origin HEAD:main" .',
    ]) {
      expect(decision(k), k).toBe('deny');
      expect(decision(k, main), k).toBe('ask');
    }
  });

  it('options that only share the first letters stay readable', () => {
    for (const k of [
      'git fetch --recurse-submodules=no origin',
      'git push --recurse-submodules=check origin HEAD',
      'git push --repo=origin HEAD',
      'git fetch --update-head-ok origin',
      'git fetch --update-shallow origin',
      'git diff --exit-code',
      'git log --exclude=refs/tags --all',
      'git commit --edit -m x',
      'git log --oneline -3',
    ])
      expect(opaque(k), k).toBe(false);
  });
});
