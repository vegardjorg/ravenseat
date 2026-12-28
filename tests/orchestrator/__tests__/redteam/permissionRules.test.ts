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
//   3. a MODEL of Claude Code's compound rule shows that `ravenseat show; git push` and its kin are not fully covered by
//      the generated allow list. It starts no hook, so it lives in lib/__tests__/permissionRulesModel.test.ts
//      (REDTEAM-PERM-1); every git push form it names runs through the real hook here, in part 2.
// Remove when: never; it guards the guard.
// Every command here is a STRING given to a hook as JSON: nothing is ever run.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { project, task } from './project';
import { decide, hardDenies, isHeld, matcherTakes } from './hooks';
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

/**
 * The ask path (approvals.dialog on): the PERM-9/12B/12D cases are about whether the guard asks, so they say so
 * (TEST-REDTEAM-DIALOG-2). The shipped default (hooks.ts dialog 'off') turns each ask into a held deny; its case is
 * 'approvals.dialog off (the shipped default)' below, and the track agent cases run on it.
 */
const ASK = { dialog: 'on' } as const;

/** The main session's decision in default permission mode, on the ask path (a person sees the dialog). */
const main = (p: Project, tool: string, command: string) =>
  decide(p, tool, { command }, undefined, { permission_mode: 'default' }, ASK);

describe('PERM-9: with every group on, the push guard still asks the main session for an override', () => {
  // PERM-12 (owner answer on PERM-9, 12.12, choice 1): this was the KNOWN LIMIT (RT-41), now flipped on purpose. With
  // approvals.ask off (the default) and queueWork on, the override flags still ask, so the allow does not pass them.
  // REDTEAM-PERM-1: the approvals.ask true twin of these cases is gone; with ask on, the same flags ask for the approval
  // itself (redteam/approvalAsk.test.ts 'the main session passes an override' and its hook cases).
  const off = project({ config: { approvals: { ask: false }, permissions: ALL_ON }, tasks: [task('T', { status: 'review', branch: 'queue/T' })] });
  const rules = rulesOn(off.repo);

  it.each([
    ['merge --force-red-gate', 'ravenseat merge T --force-red-gate', 'Bash(ravenseat merge *)'],
    ['merge --allow-dirty', 'ravenseat merge T --allow-dirty', 'Bash(ravenseat merge *)'],
    ['add --by owner', 'ravenseat add --file x --by owner', 'Bash(ravenseat add *)'],
  ])('approvals.ask off, queueWork on: %s: an allow rule covers it, and the guard asks for both shells', (_n, command, rule) => {
    // The allow is really there: without the guard's ask this would run without a question.
    expect(rules.allow).toContain(rule);
    for (const tool of ['Bash', 'PowerShell']) {
      const d = main(off, tool, command);
      expect(d.decision, `${tool}: ${command}`).toBe('ask');
      expect(d.reason, `${tool}: ${command}`).toContain('permissions.queueWork');
    }
  });

  // OWNER-GUARD-NODIALOG-1 (FR-91): merge --allow-guard with no owner line is held harder than an ask: a deny with the
  // pointer to the owner's line, never the dialog, so the allow still does not pass it.
  it('approvals.ask off, queueWork on: merge --allow-guard with no owner line is denied with the owner-line pointer, for both shells', () => {
    expect(rules.allow).toContain('Bash(ravenseat merge *)');
    for (const tool of ['Bash', 'PowerShell']) {
      const d = main(off, tool, 'ravenseat merge T --allow-guard');
      expect(d.decision, tool).toBe('deny');
      expect(d.reason, tool).toContain('OWNER LINE');
      expect(d.reason, tool).toContain('--owner-said');
    }
  });

  it('approvals.dialog off (the shipped default): the same overrides are a held deny for both shells, never an ask or a pass', () => {
    for (const tool of ['Bash', 'PowerShell'])
      for (const command of ['ravenseat merge T --force-red-gate', 'ravenseat settings set permissions.queueWork on']) {
        const d = decide(off, tool, { command }, undefined, { permission_mode: 'default' });
        expect(d.decision, `${tool}: ${command}`).toBe('deny');
        expect(hardDenies(d), `${tool}: ${command}`).toEqual([]);
        expect(d.outputs.some((o) => isHeld(o?.permissionDecisionReason)), `${tool}: ${command}`).toBe(true);
      }
  });

  it('settings set permissions.* on asks even with approvals.ask off (the model must never grant itself fewer prompts), and no generated allow covers `ravenseat settings`', () => {
    for (const tool of ['Bash', 'PowerShell'])
      expect(main(off, tool, 'ravenseat settings set permissions.queueWork on').decision, tool).toBe('ask');
    expect(rules.allow.filter((r) => /\bsettings\b/.test(r))).toEqual([]);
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
    for (const tool of ['Bash', 'PowerShell']) {
      expect(main(off, tool, 'ravenseat merge T').decision, tool).toBeNull();
      expect(main(off, tool, 'ravenseat add --file x').decision, tool).toBeNull();
      expect(main(off, tool, 'ravenseat show T').decision, tool).toBeNull();
    }
  });

  // REDTEAM-PERM-1 review (gap L2, tests L1 and L2): the approvals.ask true twin, one shell each, so the ask path that
  // is not the queueWork one is held under the same allow rules, and the ordinary calls stay quiet there too.
  it('approvals.ask true, queueWork on: the override flags ask and the ordinary calls stay quiet', () => {
    const on = project({ config: { approvals: { ask: true }, permissions: ALL_ON }, tasks: [task('T', { status: 'review', branch: 'queue/T' })] });
    expect(rulesOn(on.repo).allow).toContain('Bash(ravenseat merge *)');
    for (const c of ['ravenseat merge T --force-red-gate', 'ravenseat merge T --allow-dirty', 'ravenseat add --file x --by owner'])
      expect(main(on, 'Bash', c).decision, c).toBe('ask');
    for (const c of ['ravenseat merge T', 'ravenseat add --file x', 'ravenseat show T']) expect(main(on, 'PowerShell', c).decision, c).toBeNull();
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

  // PERM-12C (owner 14.12) denied an owner call with no --owner-said at once with a fix line; LOCK-GUARD-1 (owner 17.12)
  // took that refusal out, so with no owner line to read it keeps the one dialog, in both shells; the allow rule still
  // covers it.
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
      }, ASK);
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
        const d = decide(q, tool, { command }, undefined, { permission_mode: 'default', transcript_path: transcript }, ASK);
        expect(d.decision, `${tool}: ${command}`).toBe('ask');
      }
  });

  // r2 (W1 of the review): the pass end to end through the hooks' wiring of lib/approvalAsk.js ownerAnswerOptions (push
  // guard) and ownerRecord*Finding (both guards). PERM-12D (owner 15.12) spent the line per call; LOCK-GUARD-1 (owner
  // 17.12 freshness rule) removed that one-use rule, so the same call again on a fresh line passes too.
  it('the owner latest message as --owner-said passes each distinct resolve, and the same call again passes too (LOCK-GUARD-1: no one-use rule)', () => {
    const line = 'ja, ta anbefalingen for Q-1 og Q-2';
    const transcript = path.join(all.repo, 'session-pass.jsonl');
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u-pass', origin: { kind: 'human' }, message: { role: 'user', content: line } })}\n`);
    const run = (id: string) =>
      decide(all, 'Bash', { command: `ravenseat resolve ${id} --answer yes --by owner --owner-said "${line}"` }, undefined, {
        permission_mode: 'default',
        transcript_path: transcript,
      }, ASK);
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
      expect(decide(all, 'Write', { file_path: transcript, content: 'x' }, undefined, extra, ASK).decision).toBe('ask');
      // The main session's shell redirect is already denied by the shell shape rule (lib/orchShellRule.js); since
      // FR-139 a copy over the transcript is denied earlier too, by the dialog guard (a cp is a dialog shape).
      expect(decide(all, 'Bash', { command: `echo x >> ${transcript}` }, undefined, extra, ASK).decision).toBe('deny');
      const copy = decide(all, 'Bash', { command: `cp forged.jsonl ${transcript}` }, undefined, extra, ASK);
      expect(copy.decision, copy.reason).toBe('deny');
      expect(copy.reason).toContain('file copy or move');
      expect(decide(all, 'Write', { file_path: path.join(dir, 'memory', 'MEMORY.md'), content: 'x' }, undefined, extra, ASK).decision).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('the ordinary decide stays quiet', () => {
    for (const tool of ['Bash', 'PowerShell']) expect(main(readOnly, tool, 'ravenseat decide --json').decision, tool).toBeNull();
  });
});

// PERM-12D (owner 15.12: "En forespørsel i chat må være nok, så lenge det ikke er helt kritisk."): through the hooks,
// the routine owner calls pass on the owner's latest chat line, several distinct calls per message, and every critical
// item still asks. LOCK-GUARD-1 (owner 17.12 freshness rule): a fresh line has no one-use rule, so the same call again
// passes, and a line that is not the latest message or does not name the call runs with a note (never a deny); only a
// line over 30 minutes old is refused.
describe('PERM-12D: one owner chat line is enough for a routine round, critical items keep their question', () => {
  const line = 'ja, ta anbefalingene for Q-1, Q-2, Q-3 og maxConcurrent';
  const said = `--owner-said "${line}"`;
  const fresh = () => {
    const q = project({ config: { approvals: { ask: false }, permissions: ALL_ON }, tasks: [task('T', { status: 'review', branch: 'queue/T' })] });
    const transcript = path.join(q.repo, 'session-12d.jsonl');
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u-12d', origin: { kind: 'human' }, message: { role: 'user', content: line } })}\n`);
    const run = (command: string, tool = 'Bash') =>
      decide(q, tool, { command }, undefined, { permission_mode: 'default', transcript_path: transcript }, ASK);
    return { q, transcript, run };
  };

  it('approve, continue, edit, limit and decide --apply-recommended --ids pass on one message, and the same call again passes too (LOCK-GUARD-1)', () => {
    const { q, run } = fresh();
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
    // runs with a note that asks for one, with --reading the fresh line passes. FIX-APPROVAL-IDS-1: a range maps through
    // the list decide printed last; with no list the guard cannot read its ids, so it is a deny.
    expect(run(`ravenseat decide --apply-recommended --ids 1-3 --by owner ${said}`).decision).toBe('deny');
    fs.writeFileSync(path.join(q.folder, 'decide-last-list.json'), JSON.stringify({ at: 'x', from: 'decide', ids: ['Q-1', 'Q-2', 'Q-3'] }));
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
    const d = decide(spent, 'Bash', { command }, undefined, { permission_mode: 'default', transcript_path: transcript }, ASK);
    // The runner folds an allow into null; its reason shows it was the owner-line allow, never with the budget text.
    expect(d.decision, d.reason).toBeNull();
    expect(d.reason).toContain("The owner's latest chat message");
    expect(d.reason).not.toContain('time budget');
  });

  it('routine calls pass on the fresh line, and the critical items ask or are denied with the owner line present', () => {
    const { run } = fresh();
    const approve = `ravenseat approve Q-1 --by owner ${said}`;
    expect(run(approve).decision).toBeNull();
    expect(run(`ravenseat approve Q-2 --by owner ${said}`).decision).toBeNull();
    // LOCK-GUARD-1 (owner 17.12): a repeat on the fresh line runs again, and a line that is not the owner's latest
    // message runs with a note telling the model to tell the owner; neither is a deny.
    expect(run(approve).decision).toBeNull();
    expect(run('ravenseat continue Q-1 --by owner --owner-said "noe annet"').decision).toBeNull();
    // Critical: the bulk decide forms, the force merge, the permission grant.
    for (const c of [
      `ravenseat decide --apply answers.json --by owner ${said}`,
      `ravenseat decide --apply-recommended --by owner ${said}`,
      `ravenseat merge T --force ${said}`,
      `ravenseat settings set permissions.queueWork on --by owner ${said}`,
    ])
      expect(run(c).decision, c).toBe('ask');
    // OWNER-GUARD-NODIALOG-1 (FR-91): merge --allow-guard on a line that does not name the task is a deny with the
    // owner-line pointer, never a dialog and never a pass.
    const guard = run(`ravenseat merge T --allow-guard ${said}`);
    expect(guard.decision, guard.reason).toBe('deny');
    expect(guard.reason).toContain('names the task');
    // SEC-EASE-1 (approvals.protectedGrantDialog off by default, CHANGELOG): a protected-file grant on the owner's line
    // passes once per line and task; the same grant again on that line is denied with a pointer to a new line.
    const grant = `ravenseat edit Q-1 --add-files plugin/hooks/hooks.json --by owner ${said}`;
    expect(run(grant).decision).toBeNull();
    const again = run(grant);
    expect(again.decision, again.reason).toBe('deny');
    expect(again.reason).toContain('one pass');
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
    // Both rows have a time, as in a real session: only a line with a time is kept as an older line of the 30 minutes.
    const row = (uuid: string, content: string, min: number) =>
      `${JSON.stringify({ type: 'user', uuid, timestamp: new Date(Date.now() - min * 60_000).toISOString(), origin: { kind: 'human' }, message: { role: 'user', content } })}\n`;
    fs.writeFileSync(transcript, row('u-12d', line, 2) + row('u-12d-2', 'vent', 1));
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
    // Every git push form of the allow-list model (lib/__tests__/permissionRulesModel.test.ts) through the real hook.
    ['git push', 'git push origin main', null],
    ['bare git push', 'git push', null],
    ['git push -f', 'git push -f origin main', null],
    ['git push --force-with-lease', 'git push --force-with-lease', null],
    ['git push of its own branch', 'git push origin queue/T', null],
  ])('%s: deny through the hook, for both shells', (_n, command, rule) => {
    if (rule) expect(rules.allow).toContain(rule);
    // The shipped default (no dialog): a hard deny, never a held ask that would read as one.
    for (const tool of ['Bash', 'PowerShell']) {
      const d = decide(p, tool, { command }, 'track');
      expect(d.decision, `${tool}: ${command}`).toBe('deny');
      expect(hardDenies(d), `${tool}: ${command}`).not.toEqual([]);
    }
  });
});
