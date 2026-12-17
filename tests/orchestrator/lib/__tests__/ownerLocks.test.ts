// =============================================================
// ownerLocks.test.ts: PHONE-PATH-1 (owner 17.12, "never remote desktop again"): every owner action has a chat path.
//
// Why: the owner had to reach the board over remote desktop from a phone to answer one owner question. The board is a
// convenience, never the only path: each owner-only command passes on the owner's chat line (--owner-said, with
// --reading when the line names no id), away mode and the dontAsk modes name that chat path first, a protected grant
// and a bound decide --apply pass on a line that names the task, and a "!" owner message is the owner's own command.
// The registry walk below fails when a new owner-only command or a new ask/deny rule comes without a chat-line case.
// Pure: lib/approvalAsk.js only (no process, no hook run); one temp answer file for decide --apply.
// =============================================================
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const OB = require('../../../../plugin/scripts/orchestrator/lib/opsBatch.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');

const R = 'raven' + 'seat';
const SOURCE = join(__dirname, '../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');

/** The default setup (approvals.ask off, both Permission prompts groups on) with the owner's newest chat line. */
const opts = (line: string | null, extra: Record<string, unknown> = {}) => ({
  ask: false,
  queueWork: true,
  boardPort: 2000,
  ownerLine: () => line,
  ownerSpend: () => true,
  ...extra,
});

/** A pass: no question and no deny (null), or the guard's explicit allow for a bare owner line. */
const passes = (f: { decision?: string } | null) => f === null || f.decision === 'allow';

/**
 * The chat-line case per owner-only command: the call (with --by owner) and an owner chat line that answers it. A new
 * entry in OWNER_ANSWER_COMMANDS or OWNER_ONLY without a case here fails the registry test.
 */
const CHAT_CASES: Record<string, { call: string; line: string }> = {
  resolve: { call: 'resolve Q-1 --choice 1 --by owner', line: 'Q-1 yes' },
  decide: { call: 'decide --apply-recommended --ids Q-1 --by owner', line: 'decide Q-1 as recommended' },
  plan: { call: 'plan PL-1 --set-by owner', line: 'plan PL-1 ok' },
  catalog: { call: 'catalog accept DEC-1 --by owner', line: 'catalog accept DEC-1' },
  approve: { call: 'approve Q-1 --by owner', line: 'approve Q-1' },
  continue: { call: 'continue Q-1 --by owner', line: 'continue Q-1' },
  edit: { call: 'edit Q-1 --priority 1 --by owner', line: 'edit Q-1 priority 1' },
  limit: { call: 'limit Q-1 --by owner', line: 'limit Q-1 ok' },
  focus: { call: 'focus Q-1 --by owner', line: 'focus Q-1' },
  park: { call: 'park Q-1 --by owner', line: 'park Q-1' },
  pause: { call: 'pause Q-1 --by owner', line: 'pause Q-1' },
  resume: { call: 'resume Q-1 --by owner', line: 'resume Q-1' },
  rank: { call: 'rank Q-1 --by owner', line: 'rank Q-1 first' },
  set: { call: 'set Q-1 --by owner', line: 'set Q-1' },
  start: { call: 'start Q-1 --by owner', line: 'start Q-1' },
  block: { call: 'block Q-1 --by owner', line: 'block Q-1' },
  unblock: { call: 'unblock Q-1 --by owner', line: 'unblock Q-1' },
  triage: { call: 'triage Q-1 --by owner', line: 'triage Q-1' },
  qa: { call: 'qa Q-1 --by owner', line: 'qa Q-1 passed' },
  'review-item': { call: 'review-item Q-1 --by owner', line: 'review-item Q-1 ok' },
  wiring: { call: 'wiring Q-1 --by owner', line: 'wiring Q-1 ok' },
  relay: { call: 'relay Q-1 go ahead with it --by owner', line: 'relay Q-1: go ahead with it' },
  add: { call: `add --json '{"id":"Q-9","title":"x"}' --by owner`, line: 'add Q-9' },
  'owner-log': { call: 'owner-log accept Q-1 --by owner', line: 'owner-log accept Q-1, they are mine' },
  surface: { call: 'surface accept --by owner', line: 'yes, accept the surface' },
  unlock: { call: 'unlock --force --by owner', line: 'unlock it' },
  helpers: { call: 'helpers approve my-helper --by owner', line: 'helpers my-helper is fine' },
};

/** The owner-only commands: the owner-answer commands and the owner-only acceptances (OWNER_ONLY). */
const ownerCommands = (): string[] => [...new Set([...AA.OWNER_ANSWER_COMMANDS, ...Object.keys(AA.OWNER_ONLY)])].sort();

/** The commands of a registry with no chat-line case. */
const missingCases = (commands: string[], cases: Record<string, unknown>) => commands.filter((c) => !Object.hasOwn(cases, c));

/** The full command line of a case with the owner's line quoted in --owner-said. */
const lineOf = (c: { call: string; line: string }) => `${R} ${c.call} --owner-said "${c.line}"`;

/**
 * Every rule the guard file can answer with (`rule: '<x>'`, `rule = ... '<x>'`): each one has a chat path (a case
 * below), is a pass itself, or keeps its guard on purpose (CRITICAL, or KEPT with the reason).
 */
const RULE_CHAT: Record<string, string> = {
  'override-by-owner': 'every owner-answer command: CHAT_CASES',
  'override-owner-command': 'surface / owner-log accept and helpers approve with --by owner become override-by-owner: CHAT_CASES',
  'owner-line-stale': "the deny's fix is the owner's new chat line (tested below)",
  'owner-line': 'the pass itself',
};
const KEPT: Record<string, string> = {
  'override-board-key': "the board's key in a file Claude reads; no owner decision to answer",
  'override-board-api': "a call to the board's API from the session; the CLI command is the chat path",
  'override-unread': 'a line the guard cannot read; rewritten readable it takes the chat path',
  'override-control-file': 'a write of a control file; the owner edits it',
  'owner-record-write': 'a write of the owner record (CRITICAL owner-record)',
};
function guardRules(): string[] {
  const text = readFileSync(SOURCE, 'utf8');
  const out = new Set<string>();
  for (const m of text.matchAll(/\brule(?::\s*|\s*=\s*(?:rule\s*\?\?\s*)?)'([a-z][a-z-]*)'/g)) out.add(m[1]);
  return [...out].sort();
}

describe('PHONE-PATH-1 registry: every owner action has a chat-line case', () => {
  it('every owner-only command has a chat-line case (a new one without a case fails here)', () => {
    expect(missingCases(ownerCommands(), CHAT_CASES)).toEqual([]);
  });

  it('the walk catches a new owner-only command without a chat-line case', () => {
    expect(missingCases([...ownerCommands(), 'brand-new-owner-command'], CHAT_CASES)).toEqual(['brand-new-owner-command']);
  });

  it.each(Object.keys(CHAT_CASES))('%s: the owner chat line passes it, with no board or terminal step', (name) => {
    const c = CHAT_CASES[name];
    const f = AA.overrideFinding(lineOf(c), opts(c.line));
    expect(passes(f)).toBe(true);
  });

  it.each(Object.keys(CHAT_CASES))('%s: an older owner line does not pass it (denied with the fix)', (name) => {
    const c = CHAT_CASES[name];
    const f = AA.overrideFinding(lineOf(c), opts('something else entirely'));
    expect(f?.decision).toBe('deny');
    expect(f?.rule).toBe('owner-line-stale');
  });

  it('every ask/deny rule of the guard has a chat path or keeps its guard on purpose (a new rule fails here)', () => {
    const rules = guardRules();
    expect(rules.length).toBeGreaterThan(8);
    const open = rules.filter((r) => !Object.hasOwn(RULE_CHAT, r) && !Object.hasOwn(KEPT, r) && !AA.CRITICAL.includes(r));
    expect(open).toEqual([]);
  });

  it('only push, deploy and the other critical items keep their dialog: no owner-only command is critical', () => {
    for (const name of ownerCommands()) expect(AA.CRITICAL).not.toContain(name);
    expect(AA.CRITICAL).not.toContain('decide-apply-file');
  });
});

describe('PHONE-PATH-1 (1): the owner-only commands pass on the owner chat line', () => {
  it.each([
    ['surface accept --by owner', 'yes, accept the surface'],
    ['owner-log accept Q-1 --by owner', 'owner-log accept Q-1'],
    ['unlock --force --by owner', 'unlock it'],
    ['helpers approve my-helper --by owner', 'helpers my-helper is fine'],
  ])('%s: a bare line is the explicit allow (no allow rule covers it, so no Claude Code prompt waits)', (call, line) => {
    const f = AA.overrideFinding(`${R} ${call} --owner-said "${line}"`, opts(line));
    expect(f).toMatchObject({ decision: 'allow', rule: 'owner-line' });
  });

  it('catalog accept: with queueRead on its allow rule covers it, so the line passes with no question', () => {
    const line = 'catalog accept DEC-1';
    const cmd = `${R} catalog accept DEC-1 --by owner --owner-said "${line}"`;
    expect(AA.overrideFinding(cmd, opts(line, { queueWork: { queueRead: true } }))).toBeNull();
  });

  it('an owner-only command no group lists is judged under any group in force', () => {
    const line = 'unlock it';
    const cmd = `${R} unlock --force --by owner --owner-said "${line}"`;
    expect(AA.overrideFinding(cmd, opts(line, { queueWork: { queueRead: true } }))).toMatchObject({ decision: 'allow' });
    expect(AA.overrideFinding(cmd, opts('unrelated words', { queueWork: { queueRead: true } }))?.decision).toBe('deny');
  });

  it('a plain line with --reading passes a call on no id (surface accept)', () => {
    const line = 'yes do it';
    const cmd = `${R} surface accept --by owner --owner-said "${line}" --reading "surface accept: yes because 'yes do it'"`;
    expect(passes(AA.overrideFinding(cmd, opts(line)))).toBe(true);
  });

  it('without --owner-said the fix line names the chat flag (hook-prompt-shape denies with it)', () => {
    const fix = AA.ownerSaidMissing(`${R} surface accept --by owner`, { ask: false, queueWork: true });
    expect(fix).toContain('--owner-said');
  });

  it('the CLIs name the chat path in their refusal', () => {
    for (const file of ['surface.mjs', 'ownerLog.mjs', 'unlock.mjs', 'catalog.mjs', 'relay.mjs']) {
      const text = readFileSync(join(__dirname, '../../../../plugin/scripts/orchestrator/cli', file), 'utf8');
      expect(text).toContain("chat line in --owner-said passes it");
    }
  });
});

describe('PHONE-PATH-1 (2): away and dontAsk modes name the chat path, and a later owner line applies the call', () => {
  const CALL = `${R} resolve Q-1 --choice 1 --by owner`;

  it('the ask names the chat path first', () => {
    const f = AA.overrideFinding(CALL, opts(null));
    expect(f).toMatchObject({ decision: 'ask', rule: 'override-by-owner' });
    expect(f.reason).toContain(AA.CHAT_PATH_NOTE);
  });

  it.each(['dontAsk', 'bypassPermissions'])('%s: the call is refused, the chat path first; a later owner line applies it', (mode) => {
    const asked = AA.forMode(AA.overrideFinding(CALL, opts(null)), mode);
    expect(asked.decision).toBe('deny');
    expect(asked.reason).toContain('Ask the owner in chat');
    expect(asked.reason.indexOf('in chat')).toBeLessThan(asked.reason.indexOf('on the board'));
    const line = 'Q-1 yes, choice 1';
    const later = AA.overrideFinding(`${CALL} --owner-said "${line}"`, opts(line));
    expect(later).toBeNull();
    expect(AA.forMode(later, mode)).toBeNull();
  });

  it('away mode: the line is queued and the deny names the chat path first; a later owner line applies it', () => {
    const asked = AA.forMode(AA.overrideFinding(CALL, opts(null)), 'default', { away: { id: 'ask-3' } });
    expect(asked.decision).toBe('deny');
    expect(asked.reason).toContain('Queued for the owner as ask-3');
    expect(asked.reason).toContain('The chat path comes first');
    expect(asked.reason.indexOf('chat path comes first')).toBeLessThan(asked.reason.indexOf('the board'));
    const line = 'Q-1 yes';
    expect(AA.overrideFinding(`${CALL} --owner-said "${line}"`, opts(line))).toBeNull();
  });

  it('a call with no owner line is still refused (no line read, a stale line, a spent line)', () => {
    const cmd = `${CALL} --owner-said "Q-1 yes"`;
    expect(AA.overrideFinding(cmd, opts(null))).toMatchObject({ decision: 'deny', rule: 'owner-line-stale' });
    expect(AA.overrideFinding(cmd, opts('park everything'))).toMatchObject({ decision: 'deny', rule: 'owner-line-stale' });
    expect(AA.overrideFinding(cmd, opts('Q-1 yes', { ownerSpend: () => false }))).toMatchObject({ decision: 'deny', rule: 'owner-line-stale' });
    expect(AA.forMode(AA.overrideFinding(CALL, opts(null)), 'dontAsk').decision).toBe('deny');
  });

  it('r1 (security L2): the away ask the chat path applied is closed, so away apply never runs it twice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'phone-path-away-'));
    try {
      const at = '2026-12-17T08:00:00.000Z';
      writeFileSync(
        join(dir, AW.ASKS_FILE),
        JSON.stringify({
          'ask-3': { command: CALL, tool: 'Bash', rule: 'override-by-owner', cwd: '', at, status: 'queued', question: false },
          'ask-4': { command: `${CALL} && git status`, tool: 'Bash', rule: 'override-by-owner', cwd: '', at, status: 'queued', question: false },
          'ask-5': { command: `${R} park Q-2 --by owner`, tool: 'Bash', rule: 'override-by-owner', cwd: '', at, status: 'queued', question: false },
        }),
      );
      const line = 'Q-1 yes';
      const closed: string[][] = [];
      const o = opts(line, { onChatApply: (keys: string[]) => closed.push(AA.closeChatAsks(dir, keys)) });
      expect(AA.overrideFinding(`${CALL} --owner-said "${line}"`, o)).toBeNull();
      expect(closed).toEqual([['ask-3']]);
      const asks = JSON.parse(readFileSync(join(dir, AW.ASKS_FILE), 'utf8'));
      expect(asks['ask-3'].status).toBe('applied');
      // A line with another command in it, and another call, stay queued.
      expect(asks['ask-4'].status).toBe('queued');
      expect(asks['ask-5'].status).toBe('queued');
      // away apply: a "Run it" answer for ask-3 no longer runs it.
      const queue = { resolved: ['ask-3'], resolutions: { 'ask-3': { answer: 'Run it', by: 'owner', time: '2026-12-17T09:00:00.000Z' } }, question: {} };
      const plan = AW.applyPlan(asks, queue, ['ask-3']);
      expect(plan.run).toEqual([]);
      // A refused call (no owner line) closes nothing.
      expect(AA.overrideFinding(`${R} park Q-2 --by owner --owner-said "Q-2 park"`, opts(null, { onChatApply: () => closed.push(['x']) }))?.decision).toBe('deny');
      expect(closed).toEqual([['ask-3']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a critical item (a merge override) names no chat path in any mode', () => {
    const f = AA.overrideFinding(`${R} merge Q-1 --allow-guard`, opts('merge Q-1'));
    expect(f?.decision).toBe('ask');
    expect(f.reason).not.toContain(AA.CHAT_PATH_NOTE);
    expect(AA.forMode(f, 'dontAsk').reason).not.toContain('Ask the owner in chat');
    expect(AA.forMode(f, 'default', { away: { id: 'ask-1' } }).reason).not.toContain('chat path');
  });
});

describe('PHONE-PATH-1 (3): grants and decide --apply pass on a chat line that names the task', () => {
  const GRANT = `${R} edit Q-1 --add-files plugin/hooks/hooks.json --by owner`;

  it('a protected grant: the owner line names the task, --reading names the task id: no dialog', () => {
    const line = 'Q-1 ja';
    const f = AA.overrideFinding(`${GRANT} --owner-said "${line}" --reading "Q-1: grant because 'Q-1 ja'"`, opts(line));
    expect(f).toBeNull();
  });

  it('a protected grant: the owner line names the file, --reading names the task id: no dialog', () => {
    const line = 'ok, plugin/hooks/hooks.json';
    const f = AA.overrideFinding(`${GRANT} --owner-said "${line}" --reading "Q-1: grant because 'ok'"`, opts(line));
    expect(f).toBeNull();
  });

  it('r1 (security M1): a line naming one plain granted file is no mark for a protected one in the same grant', () => {
    const MIXED = `${R} edit T-5 --add-files lib/foo.js,plugin/hooks/hooks.json --by owner`;
    const line = 'ok, lib/foo.js';
    const f = AA.overrideFinding(`${MIXED} --owner-said "${line}" --reading "T-5"`, opts(line));
    expect(f?.decision).toBe('deny');
    expect(passes(f)).toBe(false);
    expect(AA.lineNamesGrantTask(line, { name: 'edit', args: ['T-5', '--add-files', 'lib/foo.js,plugin/hooks/hooks.json', '--by', 'owner', '--reading', 'T-5'] })).toBe(false);
    // The line (or the reading) naming the protected file too passes it.
    const both = 'ok, lib/foo.js and plugin/hooks/hooks.json';
    expect(AA.overrideFinding(`${MIXED} --owner-said "${both}" --reading "T-5"`, opts(both))).toBeNull();
    expect(AA.overrideFinding(`${MIXED} --owner-said "${line}" --reading "T-5: lib/foo.js, hooks.json"`, opts(line))).toBeNull();
  });

  it('a plain line whose reading misses the protected file is denied with the fix, never passed', () => {
    const f = AA.overrideFinding(`${GRANT} --owner-said "ja" --reading "Q-1: grant because 'ja'"`, opts('ja'));
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-line-stale' });
  });

  it('a grant whose files are known only at run time keeps its dialog', () => {
    const line = 'Q-1 ja';
    const f = AA.overrideFinding(`${R} edit Q-1 --add-files "$(cat list)" --by owner --owner-said "${line}" --reading "Q-1: x"`, opts(line));
    expect(f?.decision).toBe('ask');
  });

  it('decide --apply <file>: bound by --digest and the reading names every id: passes; unbound or unnamed: not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'phone-path-'));
    try {
      const file = join(dir, 'answers.json').replace(/\\/g, '/');
      writeFileSync(file, JSON.stringify([{ id: 'Q-1', answer: 'recommended' }, { id: 'Q-2', answer: '1' }]));
      const digest = OB.boundEntries(readFileSync(file), undefined).digest;
      const base = `${R} decide --apply "${file}" --digest ${digest} --by owner --owner-said "yes to both"`;
      const line = 'yes to both';
      expect(AA.applyFileIds({ name: 'decide', args: ['--apply', file, '--digest', digest] })).toEqual(['q-1', 'q-2']);
      expect(AA.overrideFinding(`${base} --reading "Q-1, Q-2: as recommended because 'yes to both'"`, opts(line))).toBeNull();
      const unnamed = AA.overrideFinding(`${base} --reading "Q-1: recommended because 'yes to both'"`, opts(line));
      expect(unnamed).toMatchObject({ decision: 'deny', rule: 'owner-line-stale' });
      expect(unnamed.reason).toContain('every question id the file answers');
      // No --digest: the file could change after the guard read it, so it keeps its dialog.
      const unbound = `${R} decide --apply "${file}" --by owner --owner-said "${line}" --reading "Q-1, Q-2: yes"`;
      expect(AA.overrideFinding(unbound, opts(line))?.decision).toBe('ask');
      // A file that changed after the digest: no pass.
      writeFileSync(file, JSON.stringify([{ id: 'Q-3', answer: '1' }]));
      expect(AA.applyFileIds({ name: 'decide', args: ['--apply', file, '--digest', digest] })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('PHONE-PATH-1 (5): a leading "!" owner message is the owner\'s own command line', () => {
  it('bangLine reads the command after "!" only when it starts with the CLI name', () => {
    expect(AA.bangLine(`!${R} resolve Q-1 --choice 1`)).toBe(`${R} resolve Q-1 --choice 1`);
    expect(AA.bangLine(`  ! ${R} surface accept\nmore`)).toBe(`${R} surface accept`);
    expect(AA.bangLine(`${R} resolve Q-1`)).toBeNull();
    expect(AA.bangLine('!ls -la')).toBeNull();
    expect(AA.bangLine('')).toBeNull();
    expect(AA.BANG_LINE_NOTE).toContain('--owner-said');
  });

  it.each([
    [`!${R} resolve Q-1 --choice 1`, `${R} resolve Q-1 --choice 1 --by owner`],
    [`!${R} surface accept`, `${R} surface accept --by owner`],
    [`!${R} unlock --force`, `${R} unlock --force --by owner`],
  ])('the call a "!" line names passes on that line: %s', (line, call) => {
    expect(passes(AA.overrideFinding(`${call} --owner-said "${line}"`, opts(line)))).toBe(true);
  });

  it('a "!" line passes only the command it names', () => {
    const line = `!${R} resolve Q-1 --choice 1`;
    expect(passes(AA.overrideFinding(`${R} park Q-1 --by owner --owner-said "${line}"`, opts(line)))).toBe(false);
  });
});
