// =============================================================
// permissionRulesModel.test.ts: the pure parts of the PERM-9 red team, moved out of __tests__/redteam/permissionRules.test.ts
// and __tests__/redteam/approvalAsk.test.ts (REDTEAM-PERM-1): they start no hook and no git repo, so they run in the unit
// pool.
//   1. A MODEL of Claude Code's compound rule, written here, shows that `ravenseat show; git push` and its kin are not
//      fully covered by the allow list lib/permissionRules.js generates. It is a model of the rule, NOT Claude Code's own
//      matcher: that is not run here (PERM-11 checks it live). The push guard's own answer to every git push form below
//      runs through the real hook in __tests__/redteam/permissionRules.test.ts ('a track agent is still denied').
//   2. writtenGroupsOf and queueWorkOn (lib/approval/setup.js): the groups a permissions-managed.json record still holds.
// Every command here is a STRING given to the model matcher: nothing is ever run.
// =============================================================
import { describe, it, expect } from 'vitest';
import path from 'node:path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PR = require('../../../../plugin/scripts/orchestrator/lib/permissionRules.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');

/** Every Permission prompts group on (lib/settings/permissions.js keys). */
const ALL_ON = { enabled: true, queueRead: true, queueWork: true, gitLocal: true, folders: true, checkpoints: true, tests: true };

/** The allow rules Ravenseat would write with every group on (a path string only: rulesFor reads no file). */
const { allow } = PR.rulesFor({
  switches: ALL_ON,
  projectRoot: path.resolve('/work/repo'),
  worktreeRoots: [],
  gates: { quick: ['npm run lint'], full: ['npm test'] },
}) as { allow: string[] };

/** One rule body as a whole-string matcher: `*` is any text, everything else literal (the docs' wildcard). */
const bodyMatches = (body: string, command: string) =>
  new RegExp(`^${body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's').test(command);

/**
 * The model: a command is covered only when every part between the shell operators (`;`, `&&`, `||`, `|`, `&`, a
 * newline) matches an allow rule of its tool. A substitution (`$(`, a backtick, `<(`, `>(`) is never covered: the
 * model fails closed where the real parser would look inside.
 */
function coveredByModel(rules: string[], tool: 'Bash' | 'PowerShell', command: string) {
  if (/\$\(|`|[<>]\(/.test(command)) return false;
  const bodies = rules.map((r) => new RegExp(`^${tool}\\((.*)\\)$`, 's').exec(r)?.[1]).filter((b): b is string => b != null);
  const parts = command
    .split(/&&|\|\||;|\||&|\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((part) => bodies.some((b) => bodyMatches(b, part)));
}

/** A whole-string matcher (what the rule would do WITHOUT the compound split), to show why the split matters. */
const coveredWhole = (rules: string[], tool: string, command: string) =>
  rules.some((r) => {
    const b = new RegExp(`^${tool}\\((.*)\\)$`, 's').exec(r)?.[1];
    return b != null && bodyMatches(b, command);
  });

describe('PERM-9: a compound with a push or other code is not fully covered by the generated allow list (model)', () => {
  it('no generated allow, Bash or PowerShell, matches any form of git push', () => {
    for (const c of ['git push', 'git push origin main', 'git push -f origin main', 'git push --force-with-lease'])
      for (const tool of ['Bash', 'PowerShell'] as const) expect(coveredByModel(allow, tool, c), `${tool}: ${c}`).toBe(false);
  });

  it.each([
    ['ravenseat show; git push'],
    ['ravenseat show && rm -rf x'],
    ['ravenseat show | sh'],
    ['ravenseat show || git push origin main'],
    ['ravenseat show & git push'],
    ['ravenseat show\ngit push'],
    ['ravenseat show $(git push)'],
    ['ravenseat show `git push`'],
  ])('%j: not covered, in both shells', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(coveredByModel(allow, tool, command), `${tool}: ${command}`).toBe(false);
  });

  it('why the split matters: a whole-string match of `ravenseat show *` WOULD cover the compound', () => {
    expect(coveredWhole(allow, 'Bash', 'ravenseat show && rm -rf x')).toBe(true);
    expect(coveredByModel(allow, 'Bash', 'ravenseat show && rm -rf x')).toBe(false);
  });

  it('control: allowed parts alone and joined are covered, so the model is not just saying no', () => {
    expect(coveredByModel(allow, 'Bash', 'ravenseat show T')).toBe(true);
    expect(coveredByModel(allow, 'Bash', 'ravenseat show T && ravenseat info T')).toBe(true);
    expect(coveredByModel(allow, 'PowerShell', 'git add -- a.ts; git commit -m x')).toBe(true);
    expect(coveredByModel(allow, 'Bash', 'npm run lint')).toBe(true);
  });
});

describe('writtenGroupsOf: the groups a permissions-managed.json record still holds (EX-S18)', () => {
  it('names each group by its own rules, and nothing for an empty, foreign or broken record', () => {
    const work = PR.rulesFor({ switches: { enabled: true, queueWork: true } }).allow;
    const read = PR.rulesFor({ switches: { enabled: true, queueRead: true } }).allow;
    expect(AA.writtenGroupsOf({ allow: [work[0]] })).toEqual({ queueWork: true, queueRead: false });
    expect(AA.writtenGroupsOf({ allow: [read[0]] })).toEqual({ queueWork: false, queueRead: true });
    for (const r of [null, {}, { allow: [] }, { allow: 'x' }, { allow: ['Bash(npm run build)', 3] }])
      expect(AA.writtenGroupsOf(r)).toEqual({ queueWork: false, queueRead: false });
    // queueWorkOn: the record adds its groups even with the master switch off
    expect(AA.queueWorkOn({ permissions: { enabled: false } }, null, { allow: [work[0]] })).toEqual({ queueWork: true, queueRead: false });
    expect(AA.queueWorkOn({ permissions: { enabled: false } }, null, null)).toBe(false);
  });
});
