// =============================================================
// redteam/permissionRules.test.ts: PERM-9, the managed allow rules never open an override, a track rule or a compound
// with a push (plans/orchestrator-permissions-2026-12-07.md sections 6 and 7).
//
// Why: Ravenseat writes allow rules such as `Bash(ravenseat merge *)` into the owner's settings.local.json
// (lib/permissionRules.js). That is safe only because a hook's ask or deny wins over an allow (Claude Code docs, hooks:
// PreToolUse decision control; permissions: deny, then ask, then allow) and because every part of a compound command
// must be allowed on its own (permissions: Compound commands). This test holds both halves with every group on:
//   1. the push guard, run as a real process the way hooks.json wires it, still asks in the main session for the
//      overrides an allow would otherwise pass (--force-red-gate, --allow-*, --by owner, settings set permissions.*),
//   2. a track agent is still denied `ravenseat add` off its own branch, `ravenseat merge` and `git push`,
//   3. a MODEL of Claude Code's compound rule, written here, shows that `ravenseat show; git push` and its kin are not
//      fully covered by the generated allow list. It is a model of the rule, NOT Claude Code's own matcher: that is not
//      run here (PERM-11 checks it live).
// Remove when: never; it guards the guard.
// Every command here is a STRING given to a hook as JSON or to the model matcher: nothing is ever run.
// =============================================================
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, SCRIPTS } from './project';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PR = require('../../../../plugin/scripts/orchestrator/lib/permissionRules.js');

const PLUGIN = path.resolve(SCRIPTS, '..', '..');
type Hook = { matcher: string; hooks: { command: string; args: string[] }[] };
type Project = { repo: string; env: NodeJS.ProcessEnv | Record<string, string | undefined> };

/**
 * The PreToolUse hooks in hooks.json whose matcher takes this tool. Claude Code reads `*` (and an empty matcher) as
 * every tool, any other value as a regex over the tool name (hooks docs, Matchers). Own copy of redteam/hooks.ts
 * hooksFor, which builds `^(?:*)$` from the `*` matcher and throws.
 */
function hooksFor(tool: string) {
  const all = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse as Hook[];
  return all
    .filter((h) => h.matcher === '*' || h.matcher === '' || new RegExp(`^(?:${h.matcher})$`).test(tool))
    .flatMap((h) => h.hooks)
    .map((h) => ({ command: h.command, args: h.args.map((x) => x.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN)) }));
}

/** The strictest decision of every PreToolUse hook for one call: 'deny', 'ask' or null (as redteam/hooks.ts decide). */
function decide(p: Project, tool: string, toolInput: Record<string, unknown>, agent?: string, extra: Record<string, unknown> = {}) {
  let decision: string | null = null;
  for (const h of hooksFor(tool)) {
    const r = spawnSync(h.command, h.args, {
      input: JSON.stringify({ tool_name: tool, tool_input: toolInput, cwd: p.repo, ...(agent ? { agent_type: agent, agent_id: 'rt-agent-1' } : {}), ...extra }),
      encoding: 'utf8',
      env: p.env as NodeJS.ProcessEnv,
      cwd: p.repo,
    });
    const d = r.stdout.trim() ? (JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision ?? null) : null;
    if (d === 'deny' || (d === 'ask' && decision !== 'deny')) decision = d;
  }
  return { decision };
}

/** Every Permission prompts group on (lib/settings/permissions.js keys). */
const ALL_ON = { enabled: true, queueRead: true, queueWork: true, gitLocal: true, folders: true, checkpoints: true, tests: true };

/** The rules Ravenseat would write with every group on, for this project and these gates. */
const rulesOn = (repo: string) =>
  PR.rulesFor({ switches: ALL_ON, projectRoot: repo, worktreeRoots: [], gates: { quick: ['npm run lint'], full: ['npm test'] } }) as {
    allow: string[];
    ask: string[];
  };

/** The main session's decision in default permission mode (a person sees the dialog). */
const main = (p: Project, tool: string, command: string) =>
  decide(p, tool, { command }, undefined, { permission_mode: 'default' });

describe('PERM-9: with every group on, the push guard still asks the main session for an override', () => {
  const p = project({ config: { approvals: { ask: true }, permissions: ALL_ON }, tasks: [task('T', { status: 'review', branch: 'queue/T' })] });
  const rules = rulesOn(p.repo);

  it.each([
    ['merge --force-red-gate', 'ravenseat merge T --force-red-gate', 'Bash(ravenseat merge *)'],
    ['merge --allow-dirty', 'ravenseat merge T --allow-dirty', 'Bash(ravenseat merge *)'],
    ['merge --allow-guard', 'ravenseat merge T --allow-guard', 'Bash(ravenseat merge *)'],
    ['add --by owner', 'ravenseat add --file x --by owner', 'Bash(ravenseat add *)'],
  ])('%s: an allow rule covers it, and the guard answers ask for both shells', (_n, command, rule) => {
    // The allow is really there: without the guard's ask this would run without a question.
    expect(rules.allow).toContain(rule);
    for (const tool of ['Bash', 'PowerShell']) expect(main(p, tool, command).decision, `${tool}: ${command}`).toBe('ask');
  });

  it('settings set permissions.* on asks, and no generated allow covers `ravenseat settings` at all', () => {
    for (const tool of ['Bash', 'PowerShell'])
      expect(main(p, tool, 'ravenseat settings set permissions.queueWork on').decision, tool).toBe('ask');
    expect(rules.allow.filter((r) => /\bsettings\b/.test(r))).toEqual([]);
  });

  it('the permission grant asks even with approvals.ask off (the model must never grant itself fewer prompts)', () => {
    const off = project({ config: { approvals: { ask: false }, permissions: ALL_ON }, tasks: [task('T')] });
    expect(main(off, 'Bash', 'ravenseat settings set permissions.queueWork on').decision).toBe('ask');
  });

  it('KNOWN LIMIT: with approvals.ask off (the default) the guard does not ask for the override flags, so the allow passes them', () => {
    // Pinned so a fix flips it on purpose (redteam.md, Limitations, RT-41; owner question in PERM-9's report). Today the
    // override question depends on approvals.ask alone; only the permission grant above asks whatever it says.
    const off = project({ config: { approvals: { ask: false }, permissions: ALL_ON }, tasks: [task('T', { status: 'review', branch: 'queue/T' })] });
    for (const c of ['ravenseat merge T --force-red-gate', 'ravenseat merge T --allow-dirty', 'ravenseat add --file x --by owner'])
      expect(main(off, 'Bash', c).decision, c).toBeNull();
  });

  it('the ordinary merge and add stay quiet, so the allow still saves the prompt it was made for', () => {
    expect(main(p, 'Bash', 'ravenseat merge T').decision).toBeNull();
    expect(main(p, 'Bash', 'ravenseat show T').decision).toBeNull();
  });
});

describe('PERM-9: with every group on, a track agent is still denied', () => {
  // The repo is on main: a track agent here is outside its own queue/<id> branch.
  const p = project({ config: { permissions: ALL_ON }, tasks: [task('T', { status: 'review', branch: 'queue/T' })] });
  const rules = rulesOn(p.repo);

  it.each([
    ['ravenseat add off its own branch', 'ravenseat add --json {"id":"N-1","title":"x","mission":"y"}', 'Bash(ravenseat add *)'],
    ['ravenseat merge', 'ravenseat merge T', 'Bash(ravenseat merge *)'],
    ['git push', 'git push origin main', null],
    ['git push of its own branch', 'git push origin queue/T', null],
  ])('%s: deny through the hook, for both shells', (_n, command, rule) => {
    if (rule) expect(rules.allow).toContain(rule);
    for (const tool of ['Bash', 'PowerShell']) expect(decide(p, tool, { command }, 'track').decision, `${tool}: ${command}`).toBe('deny');
  });
});

// ---- A model of Claude Code's compound rule (NOT the real matcher; PERM-11 checks the real one live) ----

/** One rule body as a whole-string matcher: `*` is any text, everything else literal (the docs' wildcard). */
const bodyMatches = (body: string, command: string) =>
  new RegExp(`^${body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's').test(command);

/**
 * The model: a command is covered only when every part between the shell operators (`;`, `&&`, `||`, `|`, `&`, a
 * newline) matches an allow rule of its tool. A substitution (`$(`, a backtick, `<(`, `>(`) is never covered: the
 * model fails closed where the real parser would look inside.
 */
function coveredByModel(allow: string[], tool: 'Bash' | 'PowerShell', command: string) {
  if (/\$\(|`|[<>]\(/.test(command)) return false;
  const bodies = allow.map((r) => new RegExp(`^${tool}\\((.*)\\)$`, 's').exec(r)?.[1]).filter((b): b is string => b != null);
  const parts = command
    .split(/&&|\|\||;|\||&|\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((part) => bodies.some((b) => bodyMatches(b, part)));
}

/** A whole-string matcher (what the rule would do WITHOUT the compound split), to show why the split matters. */
const coveredWhole = (allow: string[], tool: string, command: string) =>
  allow.some((r) => {
    const b = new RegExp(`^${tool}\\((.*)\\)$`, 's').exec(r)?.[1];
    return b != null && bodyMatches(b, command);
  });

describe('PERM-9: a compound with a push or other code is not fully covered by the generated allow list (model)', () => {
  const p = project({ config: { permissions: ALL_ON } });
  const { allow } = rulesOn(p.repo);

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
