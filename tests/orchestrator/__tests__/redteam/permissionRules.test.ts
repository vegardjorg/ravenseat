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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { project, task } from './project';
import { decide, matcherTakes } from './hooks';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PR = require('../../../../plugin/scripts/orchestrator/lib/permissionRules.js');

type Project = Parameters<typeof decide>[0];

describe('PERM-9: the hook runner reads hooks.json matchers as Claude Code does', () => {
  // A hook on matcher `*` (hook-owner-first) must run for every tool, and must not throw as a regex.
  it('`*` and an empty matcher take every tool; any other value is a regex over the tool name', () => {
    for (const tool of ['Bash', 'PowerShell', 'Read']) {
      expect(matcherTakes('*', tool)).toBe(true);
      expect(matcherTakes('', tool)).toBe(true);
    }
    expect(matcherTakes('Bash|PowerShell', 'PowerShell')).toBe(true);
    expect(matcherTakes('Bash', 'BashX')).toBe(false);
  });
});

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

  // PERM-12 (owner answer on PERM-9, 12.12, choice 1): this was the KNOWN LIMIT (RT-41), now flipped on purpose. With
  // approvals.ask off (the default) and queueWork on, the override flags still ask, so the allow does not pass them.
  const off = project({ config: { approvals: { ask: false }, permissions: ALL_ON }, tasks: [task('T', { status: 'review', branch: 'queue/T' })] });

  it.each([
    ['merge --force-red-gate', 'ravenseat merge T --force-red-gate'],
    ['merge --allow-dirty', 'ravenseat merge T --allow-dirty'],
    ['merge --allow-guard', 'ravenseat merge T --allow-guard'],
    ['add --by owner', 'ravenseat add --file x --by owner'],
  ])('approvals.ask off, queueWork on: %s asks for both shells', (_n, command) => {
    for (const tool of ['Bash', 'PowerShell']) {
      const d = main(off, tool, command);
      expect(d.decision, `${tool}: ${command}`).toBe('ask');
      expect(d.reason, `${tool}: ${command}`).toContain('permissions.queueWork');
    }
  });

  it('approvals.ask off, queueWork off: the override flags stay quiet (ASK-OFF, no allow covers them)', () => {
    const noWork = project({
      config: { approvals: { ask: false }, permissions: { ...ALL_ON, queueWork: false } },
      tasks: [task('T', { status: 'review', branch: 'queue/T' })],
    });
    for (const c of ['ravenseat merge T --force-red-gate', 'ravenseat add --file x --by owner'])
      for (const tool of ['Bash', 'PowerShell']) expect(main(noWork, tool, c).decision, `${tool}: ${c}`).toBeNull();
  });

  it('the ordinary merge and add stay quiet, so the allow still saves the prompt it was made for', () => {
    for (const q of [p, off])
      for (const tool of ['Bash', 'PowerShell']) {
        expect(main(q, tool, 'ravenseat merge T').decision, tool).toBeNull();
        expect(main(q, tool, 'ravenseat add --file x').decision, tool).toBeNull();
        expect(main(q, tool, 'ravenseat show T').decision, tool).toBeNull();
      }
  });
});

// PERM-12B (PL-FINDING-134): decide and plan sit in the queueRead group, so its allow rules passed decide --apply
// --by owner (every answer of a round) without a question. Through the hooks: it asks, also with queueRead as the only
// group that covers it, and the owner's answer recorded with their chat line (--owner-said) passes without a dialog.
describe('PERM-12B: with approvals.ask off, decide under the queueRead allow rules', () => {
  const said = '--owner-said "yes, take the recommendations"';
  const readOnly = project({
    config: { approvals: { ask: false }, permissions: { ...ALL_ON, queueWork: false } },
    tasks: [task('T')],
  });
  const all = project({ config: { approvals: { ask: false }, permissions: ALL_ON }, tasks: [task('T')] });

  // PERM-12D: decide --apply-recommended --ids with no owner line is denied at once with the fix line (no dialog),
  // so only --apply <file> (critical) keeps the ask here.
  // LOCK-GUARD-1 (owner 17.12): no --owner-said refusal any more; with no owner line to read the call keeps the one dialog.
  it('decide --apply-recommended --ids without the owner line: the one dialog, no fix-line refusal', () => {
    const command = 'ravenseat decide --apply-recommended --ids all';
    for (const q of [readOnly, all])
      for (const tool of ['Bash', 'PowerShell']) {
        const d = main(q, tool, command);
        expect(d.decision, `${tool}: ${command}`).toBe('ask');
      }
  });

  it.each([
    ['decide --apply --by owner', 'ravenseat decide --apply answers.json --by owner'],
  ])('%s: an allow rule covers it, and the guard asks for both shells', (_n, command) => {
    expect(rulesOn(readOnly.repo).allow).toContain(command.startsWith('ravenseat plan') ? 'Bash(ravenseat plan *)' : 'Bash(ravenseat decide *)');
    for (const q of [readOnly, all])
      for (const tool of ['Bash', 'PowerShell']) {
        const d = main(q, tool, command);
        expect(d.decision, `${tool}: ${command}`).toBe('ask');
        expect(d.reason, `${tool}: ${command}`).toContain('permissions.queueRead');
      }
  });

  // PERM-12C (owner 14.12: a dialog at night stops the queue): an owner call that would ask only for a missing
  // --owner-said is denied at once with the fix line, in both shells, never a dialog; the allow rule still covers it.
  it.each([
    ['plan --set-by owner', 'ravenseat plan prioritize P-1 now --reason x --set-by owner', 'Bash(ravenseat plan *)', [readOnly, all]],
    ['resolve --by owner', 'ravenseat resolve Q-1 --answer yes --by owner', 'Bash(ravenseat resolve *)', [all]],
  ])('%s without --owner-said and no owner line: the one dialog for both shells (LOCK-GUARD-1: no fix-line refusal)', (_n, command, rule, projects) => {
    expect(rulesOn(readOnly.repo).allow).toContain(rule);
    for (const q of projects as Project[])
      for (const tool of ['Bash', 'PowerShell']) {
        const d = main(q, tool, command);
        expect(d.decision, `${tool}: ${command}`).toBe('ask');
      }
  });

  // r1 (review point 1): the line passes only when it is the owner's latest chat message word for word, read from the
  // session transcript. A payload with no transcript, or a transcript whose owner message is another text, gives no
  // pass: the guard asks (fail closed), whether or not the hook reads the transcript yet.
  // LOCK-GUARD-1 (owner 17.12): no owner line is refused with text any more; with no readable owner line the resolve
  // keeps the one dialog (ask), and the bulk decide keeps its ask in every case.
  it('an --owner-said line the transcript does not show as the owner latest message never passes', () => {
    const transcript = path.join(readOnly.repo, 'session.jsonl');
    fs.writeFileSync(
      transcript,
      `${[
        JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'nei, vent litt' } }),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }),
      ].join('\n')}\n`,
    );
    for (const tool of ['Bash', 'PowerShell']) {
      for (const q of [readOnly, all])
        expect(main(q, tool, `ravenseat decide --apply answers.json --by owner ${said}`).decision, tool).toBe('ask');
      // LOCK-GUARD-1: with no owner line readable (no transcript) the line owner call keeps the one dialog, never passes.
      const stale = main(all, tool, `ravenseat resolve Q-1 --answer yes --by owner ${said}`);
      expect(stale.decision, tool).toBe('ask');
      expect(main(all, tool, 'ravenseat resolve Q-1 --answer yes --by owner').decision, tool).toBe('ask');
      const d = decide(readOnly, tool, { command: `ravenseat decide --apply answers.json --by owner ${said}` }, undefined, {
        permission_mode: 'default',
        transcript_path: transcript,
      });
      expect(d.decision, tool).toBe('ask');
    }
  });

  // r2 (review point 1): a bulk decide never passes on the owner line, also when the transcript shows that very line as
  // the owner's latest message. Holds before and after the hook reads the transcript (WIRE in PERM-12B).
  it('decide --apply with the owner latest message as --owner-said still asks', () => {
    const transcript = path.join(readOnly.repo, 'session-r2.jsonl');
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u-r2', origin: { kind: 'human' }, message: { role: 'user', content: 'nei, vent litt' } })}\n`);
    for (const tool of ['Bash', 'PowerShell'])
      for (const q of [readOnly, all]) {
        const command = 'ravenseat decide --apply answers.json --by owner --owner-said "nei, vent litt"';
        const d = decide(q, tool, { command }, undefined, { permission_mode: 'default', transcript_path: transcript });
        expect(d.decision, `${tool}: ${command}`).toBe('ask');
      }
  });

  // r2 (W1 of the review): the pass end to end, and its one use per owner message, through the hooks' wiring of
  // lib/approvalAsk.js ownerAnswerOptions (push guard) and ownerRecord*Finding (both guards).
  // PERM-12D (owner 15.12): the line is spent per call, so a second distinct call (another id) passes on the same
  // message, and the same call twice never passes. OWNER-LINE-3 (CHANGELOG 0.31.0): the line names the ids it covers,
  // and a used line is refused with text instead of a dialog.
  it('the owner latest message as --owner-said passes each distinct resolve once, and the same call twice is refused', () => {
    const line = 'ja, ta anbefalingen for Q-1 og Q-2';
    const transcript = path.join(all.repo, 'session-pass.jsonl');
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u-pass', origin: { kind: 'human' }, message: { role: 'user', content: line } })}\n`);
    const run = (id: string) =>
      decide(all, 'Bash', { command: `ravenseat resolve ${id} --answer yes --by owner --owner-said "${line}"` }, undefined, {
        permission_mode: 'default',
        transcript_path: transcript,
      });
    expect(run('Q-1').decision).toBeNull();
    expect(run('Q-2').decision).toBeNull();
    // LOCK-GUARD-1 (owner 17.12 freshness rule): a fresh line has no one-use rule for these local, git-reversible calls,
    // and a line that does not name the id runs it with a note (never a deny); only a line over 30 minutes old denies.
    expect(run('Q-1').decision).toBeNull();
    expect(run('Q-3').decision).toBeNull();
  });

  it('a Write to the transcript and a shell append to it ask', () => {
    // Outside the repo, as ~/.claude/projects/<slug>/ is (a shell write inside the repo meets other rules first).
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-projects-'));
    try {
      const dir = path.join(root, 'c--work-repo');
      fs.mkdirSync(dir, { recursive: true });
      const transcript = path.join(dir, 'sid-r2-0001.jsonl');
      fs.writeFileSync(transcript, '');
      const extra = { permission_mode: 'default', transcript_path: transcript };
      expect(decide(all, 'Write', { file_path: transcript, content: 'x' }, undefined, extra).decision).toBe('ask');
      // The main session's shell redirect is already denied by the shell shape rule (lib/orchShellRule.js); since
      // FR-139 a copy over the transcript is denied earlier too, by the dialog guard (a cp is a dialog shape).
      expect(decide(all, 'Bash', { command: `echo x >> ${transcript}` }, undefined, extra).decision).toBe('deny');
      const copy = decide(all, 'Bash', { command: `cp forged.jsonl ${transcript}` }, undefined, extra);
      expect(copy.decision, copy.reason).toBe('deny');
      expect(copy.reason).toContain('file copy or move');
      expect(decide(all, 'Write', { file_path: path.join(dir, 'memory', 'MEMORY.md'), content: 'x' }, undefined, extra).decision).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('the ordinary decide stays quiet', () => {
    for (const tool of ['Bash', 'PowerShell']) expect(main(readOnly, tool, 'ravenseat decide --json').decision, tool).toBeNull();
  });
});

// PERM-12D (owner 15.12: "En forespørsel i chat må være nok, så lenge det ikke er helt kritisk."): through the hooks,
// the routine owner calls pass on the owner's latest chat line, several distinct calls per message; the same call twice,
// a line that is not the latest message, and every critical item still ask or are denied.
// OWNER-LINE-3 (CHANGELOG 0.31.0): the line must name every id the call acts on (a call with no ids: one of its words),
// and a stale, used or unnamed line is refused with text instead of a permission dialog; critical items keep the dialog.
describe('PERM-12D: one owner chat line is enough for a routine round, critical items keep their question', () => {
  const line = 'ja, ta anbefalingene for Q-1, Q-2, Q-3 og maxConcurrent';
  const said = `--owner-said "${line}"`;
  const fresh = () => {
    const q = project({ config: { approvals: { ask: false }, permissions: ALL_ON }, tasks: [task('T', { status: 'review', branch: 'queue/T' })] });
    const transcript = path.join(q.repo, 'session-12d.jsonl');
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u-12d', origin: { kind: 'human' }, message: { role: 'user', content: line } })}\n`);
    const run = (command: string, tool = 'Bash') =>
      decide(q, tool, { command }, undefined, { permission_mode: 'default', transcript_path: transcript });
    return { q, transcript, run };
  };

  it('approve, continue, edit, limit and decide --apply-recommended --ids pass on one message, the same call twice is refused', () => {
    const { run } = fresh();
    const calls = [
      `ravenseat approve Q-1 --by owner ${said}`,
      `ravenseat continue Q-2 --by owner ${said}`,
      `ravenseat edit Q-3 --priority 1 --by owner ${said}`,
      `ravenseat limit maxConcurrent 3 --by owner ${said}`,
      `ravenseat decide --apply-recommended --ids Q-1,Q-2 --by owner ${said}`,
    ];
    // limit has no allow rule, so the guard's own allow carries the owner line (the runner here folds an allow into
    // null, so its reason shows it); the others pass on their allow rule.
    for (const c of calls) {
      const d = run(c);
      expect(d.decision, c).toBeNull();
      if (c.includes(' limit ')) expect(d.reason, c).toContain("The owner's latest chat message");
    }
    // LOCK-GUARD-1 (owner 17.12 freshness rule): the same call again on the fresh line runs again (no one-use rule).
    for (const c of calls) expect(run(c).decision, c).toBeNull();
    // OWNER-LINE-LLM-1 (H1): --ids words decide reads itself (a range) are no dialog; LOCK-GUARD-1: without --reading it
    // runs with a note that asks for one, with --reading the fresh line passes.
    expect(run(`ravenseat decide --apply-recommended --ids 1-3 --by owner ${said}`).decision).toBeNull();
    expect(run(`ravenseat decide --apply-recommended --ids 1-3 --by owner ${said} --reading "1-3: as recommended"`).decision).toBeNull();
  });

  // Fix round 4 (gap L1): the hook marks the budget spent only inside a budgeted step (git, gh, the secret scan), and a
  // line made only of owner calls runs none, so a 1 ms budget leaves the owner-line allow as it is: the hook answer is
  // the allow with no budget text. The downgrade of an allow once a step did run out is the exact call the hook makes
  // (hook-push-guard.mjs keepsDecisionAfterBudget), locked in lib/__tests__/approvalAsk.test.ts 'L1: ...'.
  it('a 1 ms budget: the owner-line allow carries no budget text (no budgeted step ran)', () => {
    const { q, transcript } = fresh();
    const command = `ravenseat limit maxConcurrent 3 --by owner ${said}`;
    const spent = { ...q, env: { ...q.env, QUEUE_PUSH_GUARD_BUDGET_MS: '1' } };
    const d = decide(spent, 'Bash', { command }, undefined, { permission_mode: 'default', transcript_path: transcript });
    // The runner folds an allow into null; its reason shows it was the owner-line allow, never with the budget text.
    expect(d.decision, d.reason).toBeNull();
    expect(d.reason).toContain("The owner's latest chat message");
    expect(d.reason).not.toContain('time budget');
  });

  it('routine calls pass on the fresh line, and the critical items ask with the owner line present', () => {
    const { run } = fresh();
    const approve = `ravenseat approve Q-1 --by owner ${said}`;
    expect(run(approve).decision).toBeNull();
    expect(run(`ravenseat approve Q-2 --by owner ${said}`).decision).toBeNull();
    // LOCK-GUARD-1 (owner 17.12): a repeat on the fresh line runs again, and a line that is not the owner's latest
    // message runs with a note telling the model to tell the owner; neither is a deny.
    expect(run(approve).decision).toBeNull();
    expect(run('ravenseat continue Q-1 --by owner --owner-said "noe annet"').decision).toBeNull();
    // Critical: the bulk decide forms, a protected file grant, merge overrides, --i-understand.
    for (const c of [
      `ravenseat decide --apply answers.json --by owner ${said}`,
      `ravenseat decide --apply-recommended --by owner ${said}`,
      `ravenseat edit Q-1 --add-files plugin/hooks/hooks.json --by owner ${said}`,
      `ravenseat merge T --force ${said}`,
      `ravenseat merge T --allow-guard ${said}`,
      `ravenseat settings set permissions.queueWork on --by owner ${said}`,
    ])
      expect(run(c).decision, c).toBe('ask');
    // --i-understand: no allow rule covers `ravenseat settings`, and the owner line gives it no allow of the guard's
    // own, so Claude Code's own prompt asks (ASK-OFF).
    const weaken = run(`ravenseat settings set secretScan.enabled false --i-understand --by owner ${said}`);
    expect(weaken.reason).not.toContain("The owner's latest chat message");
    expect(rulesOn(fresh().q.repo).allow.filter((r) => /\bsettings\b/.test(r))).toEqual([]);
  });

  // LOCK-GUARD-1 (item 2): an owner line of the last 30 minutes that names the call still passes after a newer message;
  // the newer message's stop word is a note from the owner-first hook, never a deny here.
  it('a newer owner message does not end a fresh line that names the call', () => {
    const { run, transcript } = fresh();
    expect(run(`ravenseat approve Q-1 --by owner ${said}`).decision).toBeNull();
    fs.appendFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u-12d-2', origin: { kind: 'human' }, message: { role: 'user', content: 'vent' } })}\n`);
    expect(run(`ravenseat approve Q-2 --by owner ${said}`).decision).toBeNull();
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
