// =============================================================
// ownerLocks.test.ts: owner messages never lock the queue (LOCK-GUARD-1, owner 17.12: "Its not a bank, its git,
// rollback a click away").
//
// Why: an owner message held every queue step to the next tick, a dotted question id could not be answered from the
// phone, and --owner-said refusals cost turns. This file replays owner answers the way they are typed on a phone
// against the owner-gated calls (lib/approvalAsk.js overrideFinding), checks that no step after an owner message is held
// to the next turn (hook-owner-first.mjs ownerFirstDeny), and pins the one owner-approved refusal left: an owner line
// over 30 minutes old (owner 17.12 freshness rule). Unit level: temp folders and transcripts, no process is started.
//
// PHONE-PATH-1 (owner 17.12, "never remote desktop again"): every owner action has a chat path.
// Why: the owner had to reach the board over remote desktop from a phone to answer one owner question. The board is a
// convenience, never the only path: each owner-only command passes on the owner's chat line (--owner-said, with
// --reading when the line names no id), away mode and the dontAsk modes name that chat path first, a protected grant
// and a bound decide --apply pass on a line that names the task, and a "!" owner message is the owner's own command.
// The registry walk below fails when a new owner-only command or a new ask/deny rule comes without a chat-line case.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/hookInput.js');
const { ownerFirstDeny, ownerFirstNote } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');

const R = 'raven' + 'seat';
const J = (o: object) => JSON.stringify(o);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const owner = (text: string, uuid: string, min = 1) => J({ type: 'user', uuid, timestamp: ago(min), origin: { kind: 'human' }, message: { role: 'user', content: text } });
const assistant = (text: string, min = 2) => J({ type: 'assistant', timestamp: ago(min), message: { role: 'assistant', content: [{ type: 'text', text }] } });
const queued = (text: string, uuid: string, min = 1) =>
  J({ type: 'attachment', uuid, timestamp: ago(min), attachment: { type: 'queued_command', humanTurn: true, origin: { kind: 'human' }, prompt: [{ type: 'text', text }], timestamp: ago(min) } });

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tempDir = (tag: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `owner-locks-${tag}-`));
  dirs.push(d);
  return d;
};

/** The push guard's options for a transcript with these rows (approvals.ask off, the queue work group in force). */
function wired(rows: string[]) {
  const dir = tempDir('aa');
  fs.writeFileSync(path.join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
  return { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(path.join(dir, 'session.jsonl'), () => path.join(dir, 'data')) };
}

/** A call passes on the owner's line: no deny and no dialog (a note is fine). */
const passes = (command: string, o: object, label = command) => {
  const f = AA.overrideFinding(command, o) as { decision?: string } | null;
  expect(f?.decision ?? null, label).not.toBe('deny');
  expect(f?.decision ?? null, label).not.toBe('ask');
};

/** r4 (tests H1): a call the owner's line really matches: it passes and leaves no OWNER LINE note (no fallback path). */
const matched = (command: string, o: object, label = command) => {
  AA.takeOwnerLineNotes();
  passes(command, o, label);
  expect(AA.takeOwnerLineNotes(), label).toEqual([]);
};

describe('acceptance 2: answers typed on a phone pass', () => {
  const card = 'OWNER-LINE-LLM-1.plateau2';
  const resolve = (said: string | null) => `${R} resolve ${card} --choice 1 --by owner${said == null ? '' : ` --owner-said "${said}"`}`;

  it('a bare yes to the one question asked, with and without --owner-said', () => {
    const rows = [assistant(`Plateau card ${card}: run one more round?`), owner('Yes', 'u-1')];
    matched(resolve('Yes'), wired(rows));
    passes(resolve(null), wired(rows));
  });

  it.each([`${card} yes`, 'OWNER-LINE-LLM-1 plateau2 yes', 'OWNER-LINE-LLM-1 yes'])('a dotted id, its space form or the base id: %j', (said) => {
    matched(resolve(said), wired([owner(said, 'u-1')]));
  });

  it.each([`"${card} yes`, `“${card} yes`, `'${card} yes`])('a leading straight or curly quote mark: %j', (said) => {
    matched(resolve(`${card} yes`), wired([owner(said, 'u-1')]));
  });

  it('a mid-turn message (a queued_command attachment) answers the call it names', () => {
    matched(`${R} approve T-1 --by owner --owner-said "approve T-1"`, wired([assistant('Merging A-1.', 3), queued('approve T-1', 'u-q', 1)]));
  });

  it('a later "ok" does not make an id line stale, with and without --owner-said', () => {
    const rows = [owner('approve T-1', 'u-1', 6), assistant('Approving T-1 now.', 5), owner('ok', 'u-2', 1)];
    passes(`${R} approve T-1 --by owner --owner-said "approve T-1"`, wired(rows));
    AA.takeOwnerLineNotes();
    passes(`${R} approve T-1 --by owner`, wired(rows));
    expect(AA.takeOwnerLineNotes().join('\n')).toContain('had no --owner-said');
  });

  it('a line that names nothing gives a note, never a deny or a dialog', () => {
    AA.takeOwnerLineNotes();
    passes(`${R} approve T-9 --by owner --owner-said "sure"`, wired([owner('sure', 'u-1')]));
    expect(AA.takeOwnerLineNotes().join('\n')).toMatch(/OWNER LINE \(note\)/);
  });
});

describe('acceptance 3: resolve --by owner without --owner-said passes', () => {
  it('on the newest owner line, recorded with the call', () => {
    const records: object[] = [];
    const o = { ...wired([owner('ja, Q-1: 1', 'u-1')]), ownerRecord: (e: object) => records.push(e) };
    expect(AA.overrideFinding(`${R} resolve Q-1 --choice 1 --by owner`, o)).toBeNull();
    expect(records).toHaveLength(1);
  });
});

// Owner 17.12 ("LOCK-GUARD-1, as recommend"): an owner line older than 30 minutes is a real deny for --by owner calls;
// a fresh line passes with no one-use rule. lib/refusalRegistry.js lists it as the owner-approved exception.
describe('owner 17.12 freshness rule: a line over 30 minutes old is denied, a fresh one passes', () => {
  const call = `${R} approve T-1 --by owner --owner-said "approve T-1"`;
  const line = (min: number, now: number) => ({ text: 'approve T-1', key: 'uuid:u-1', at: now - min * 60_000 });

  it('a 31-minute-old line is denied; a 5-minute-old line passes', () => {
    const now = Date.now();
    const base = { ask: false, queueWork: true, boardPort: 2000, ownerSpend: () => true, now };
    const old = AA.overrideFinding(call, { ...base, ownerLine: line(31, now) });
    expect(old).toMatchObject({ decision: 'deny', rule: 'owner-line-old' });
    expect(old.reason).toContain('31 minutes old');
    expect(old.reason).toContain('ask the owner in chat');
    expect(AA.overrideFinding(call, { ...base, ownerLine: line(5, now) })).toBeNull();
    // No --owner-said: the same rule on the line the guard takes itself.
    expect(AA.overrideFinding(`${R} approve T-1 --by owner`, { ...base, ownerLine: line(31, now) })).toMatchObject({ rule: 'owner-line-old' });
  });

  it('read from a transcript: the newest line 31 minutes old is denied, 5 minutes old passes', () => {
    expect(AA.overrideFinding(call, wired([owner('approve T-1', 'u-1', 31)]))).toMatchObject({ decision: 'deny', rule: 'owner-line-old' });
    expect(AA.overrideFinding(call, wired([owner('approve T-1', 'u-1', 5)]))).toBeNull();
  });

  it('a fresh line has no one-use rule: the same call runs again, silently', () => {
    const o = wired([owner('approve T-1', 'u-1', 5)]);
    expect(AA.overrideFinding(call, o)).toBeNull();
    AA.takeOwnerLineNotes();
    expect(AA.overrideFinding(call, o)).toBeNull();
    expect(AA.takeOwnerLineNotes()).toEqual([]);
  });

  it('a protected-file grant on an old line keeps its dialog; a line with no time is not old', () => {
    const now = Date.now();
    const base = { ask: false, queueWork: true, boardPort: 2000, ownerSpend: () => true, now };
    const grant = `${R} edit T-1 --add-files plugin/hooks/hooks.json --by owner --owner-said "approve T-1"`;
    expect(AA.overrideFinding(grant, { ...base, ownerLine: line(31, now) })?.decision).toBe('ask');
    expect(AA.overrideFinding(call, { ...base, ownerLine: { text: 'approve T-1', key: 'uuid:u-1' } })).toBeNull();
  });
});

/** A queue project whose transcript ends with this owner message, unanswered. */
function projectSaying(text: string) {
  const dir = tempDir('of');
  fs.writeFileSync(path.join(dir, 'queue.config.json'), '{}');
  fs.mkdirSync(path.join(dir, 'scripts', '.queue'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
  const tr = path.join(dir, 't.jsonl');
  fs.writeFileSync(tr, [assistant('ok', 2), owner(text, 'u-1', 1)].join('\n') + '\n');
  return { dir, tr };
}

describe('acceptance 1: an owner message never holds a non-push step to the next turn', () => {
  const bash = (pr: { dir: string; tr: string }, command: string) => HK.read({ cwd: pr.dir, transcript_path: pr.tr, tool_name: 'Bash', tool_input: { command } });
  const agent = (pr: { dir: string; tr: string }, subagent_type: string) => HK.read({ cwd: pr.dir, transcript_path: pr.tr, tool_name: 'Agent', tool_input: { subagent_type, prompt: 'x' } });

  it.each(['ok', 'Hvorfor kjører bare én oppgave?', 'Wait 7 minutes.... Start a reviewer', 'stop'])(
    'after %j: a track start, a reviewer, resume and approve run in the same turn, with a note',
    (text) => {
      const pr = projectSaying(text);
      for (const p of [agent(pr, 'ravenseat:track'), agent(pr, 'ravenseat:reviewer-gap'), bash(pr, `${R} resume A-1`), bash(pr, `${R} approve A-1`)]) {
        expect(ownerFirstDeny(p)).toBeNull();
        expect(ownerFirstNote(p)).toMatch(/^OWNER FIRST \(note\)/);
      }
    },
  );

  it('a stop word is a note that says to read and judge, never a hold', () => {
    const pr = projectSaying('Wait 7 minutes.... Start a reviewer');
    const p = agent(pr, 'ravenseat:reviewer-gap');
    expect(ownerFirstDeny(p)).toBeNull();
    expect(ownerFirstNote(p)).toContain('The message holds "wait": read the whole message and judge');
  });

  it('only a push waits for the answer', () => {
    const pr = projectSaying('ok');
    expect(ownerFirstDeny(bash(pr, 'git push origin main'))?.rule).toBe('push');
    expect(ownerFirstDeny(bash(pr, `${R} push-check`))).toBeNull(); // a read (PUSH-FRICTION-1 P0-3)
  });
});

// ---- PHONE-PATH-1 ------------------------------------------------------------------------------------------------

const OB = require('../../../../plugin/scripts/orchestrator/lib/opsBatch.js');
const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
// SPLIT-APPROVAL-1: approvalAsk.js only re-exports; the guard's code (and its rules) lives in lib/approval/*.js.
const SOURCE_DIR = join(__dirname, '../../../../plugin/scripts/orchestrator/lib/approval');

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
const clean = (f: { decision?: string } | null) => f === null || f.decision === 'allow';

/**
 * The chat-line case per owner-only command: the call (with --by owner) and an owner chat line that answers it. A new
 * entry in OWNER_ANSWER_COMMANDS or OWNER_ONLY without a case here fails the registry test.
 */
const CHAT_CASES: Record<string, { call: string; line: string }> = {
  resolve: { call: 'resolve Q-1 --choice 1 --by owner', line: 'Q-1 yes' },
  decide: { call: 'decide --apply-recommended --ids Q-1 --by owner', line: 'decide Q-1 as recommended' },
  plan: { call: 'plan PL-1 --set-by owner', line: 'plan PL-1 ok' },
  catalog: { call: 'catalog accept DEC-1 --by owner', line: 'catalog accept DEC-1' },
  direction: { call: 'direction approve --by owner', line: 'approve the direction' },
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
  // LOCK-GUARD-1 (item 4): the commands whose --by owner also passes on the owner line.
  cancel: { call: 'cancel Q-1 --by owner', line: 'cancel Q-1' },
  merge: { call: 'merge Q-1 --by owner', line: 'merge Q-1' },
  receive: { call: 'receive Q-1 --by owner', line: 'receive Q-1' },
  'edit-many': { call: 'edit-many --file edits.json --by owner', line: 'edit-many edits.json ok' },
  question: { call: 'question Q-1 --action grants --by owner', line: 'question Q-1 ok' },
  ask: { call: 'ask Q-1 --by owner', line: 'ask Q-1 ok' },
  issues: { call: 'issues security-check github off --by owner', line: 'turn off the security check for github' },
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
  'owner-line-old': "LOCK-GUARD-1 (owner 17.12 freshness rule): the deny's fix is a fresh owner chat line (tested above)",
  'owner-line': 'the pass itself',
  'owner-line-one-pass': "OWNER-SPENT-DENY-1: the deny's fix is one batched decide on the line, or a new owner line (ownerSpentDeny.test.ts)",
  'plugin-power': 'PLUGIN-PUSH-1: the owner line that names the plugin and the power, or a --reading bound to it (approvalAsk.test.ts)',
  'owner-flag-line': "OWNER-GUARD-NODIALOG-1: the deny's fix is an owner chat line naming the task, quoted in --owner-said (ownerGuardNoDialog.test.ts)",
};
const KEPT: Record<string, string> = {
  'override-board-key': "the board's key in a file Claude reads; no owner decision to answer",
  'override-board-api': "a call to the board's API from the session; the CLI command is the chat path",
  'override-unread': 'a line the guard cannot read; rewritten readable it takes the chat path',
  'override-control-file': 'a write of a control file; the owner edits it',
  'owner-record-write': 'a write of the owner record (CRITICAL owner-record)',
};
function guardRules(): string[] {
  const files = fs.readdirSync(SOURCE_DIR).filter((f) => f.endsWith('.js'));
  const text = files.map((f) => readFileSync(join(SOURCE_DIR, f), 'utf8')).join('\n');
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

  it('the owner chat line passes every one, with no board or terminal step', () => {
    for (const [name, c] of Object.entries(CHAT_CASES)) expect(clean(AA.overrideFinding(lineOf(c), opts(c.line))), name).toBe(true);
  });

  // LOCK-GUARD-1 (owner 17.12): a line that does not match runs the call with a note, never a deny or a dialog.
  // LOCK-GUARD-1 r6 (item 3): the trust-setting commands keep the one dialog on an unmatched line instead.
  const TRUST = new Set(['surface', 'owner-log', 'unlock', 'helpers', 'issues']);
  it('an unmatched owner line runs each with a note, never a deny', () => {
    for (const [name, c] of Object.entries(CHAT_CASES)) {
      const f = AA.overrideFinding(lineOf(c), opts('something else entirely'));
      if (TRUST.has(name)) expect(f?.decision, name).toBe('ask');
      else expect(f?.decision ?? 'none', name).not.toMatch(/deny|ask/);
    }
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
    // LOCK-GUARD-1 r6 (item 3): unlock --force changes trust, so an unrelated line keeps the one dialog (never a deny).
    expect(AA.overrideFinding(cmd, opts('unrelated words', { queueWork: { queueRead: true } }))?.decision).toBe('ask');
  });

  it('LOCK-GUARD-1 r7 (H2): a plain line with --reading does not pass surface accept (a trust call needs the owner line)', () => {
    const line = 'yes do it';
    const cmd = `${R} surface accept --by owner --owner-said "${line}" --reading "surface accept: yes because 'yes do it'"`;
    expect(AA.overrideFinding(cmd, opts(line))?.decision).toBe('ask');
  });

  it('LOCK-GUARD-1: without --owner-said the call runs on the owner\'s newest line (no fix-line refusal)', () => {
    expect(AA.ownerSaidMissing).toBeUndefined();
    const f = AA.overrideFinding(`${R} surface accept --by owner`, opts('yes, accept the surface'));
    expect(f?.decision ?? 'none').not.toMatch(/deny|ask/);
  });

  it('the CLIs name the chat path in their refusal', () => {
    for (const file of ['surface.mjs', 'ownerLog.mjs', 'unlock.mjs', 'catalog.mjs', 'direction.mjs', 'relay.mjs']) {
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

  it('LOCK-GUARD-1: no owner line keeps the one dialog; a line that does not match or is spent runs, never a deny', () => {
    const cmd = `${CALL} --owner-said "Q-1 yes"`;
    expect(AA.overrideFinding(cmd, opts(null))?.decision).toBe('ask');
    AA.takeOwnerLineNotes();
    expect(AA.overrideFinding(cmd, opts('park everything'))?.decision ?? 'none').not.toMatch(/deny|ask/);
    expect(AA.takeOwnerLineNotes().join(' ')).toMatch(/OWNER LINE \(note\)/);
    expect(AA.overrideFinding(cmd, opts('Q-1 yes', { ownerSpend: () => false }))?.decision ?? 'none').not.toMatch(/deny|ask/);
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
      // A call with no owner line (it keeps its dialog) closes nothing.
      expect(AA.overrideFinding(`${R} park Q-2 --by owner --owner-said "Q-2 park"`, opts(null, { onChatApply: () => closed.push(['x']) }))?.decision).toBe('ask');
      expect(closed).toEqual([['ask-3']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a critical item (a merge override) names no chat path in any mode', () => {
    // OWNER-GUARD-NODIALOG-1: --allow-guard takes the owner line now (ownerGuardNoDialog.test.ts); a force stays critical.
    const f = AA.overrideFinding(`${R} merge Q-1 --force-red-gate`, opts('merge Q-1'));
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
    // LOCK-GUARD-1: a protected grant the line does not cover keeps the one dialog (no deny).
    expect(f?.decision).toBe('ask');
    expect(clean(f)).toBe(false);
    expect(AA.lineNamesGrantTask(line, { name: 'edit', args: ['T-5', '--add-files', 'lib/foo.js,plugin/hooks/hooks.json', '--by', 'owner', '--reading', 'T-5'] })).toBe(false);
    // The line (or the reading) naming the protected file too passes it.
    const both = 'ok, lib/foo.js and plugin/hooks/hooks.json';
    expect(AA.overrideFinding(`${MIXED} --owner-said "${both}" --reading "T-5"`, opts(both))).toBeNull();
    expect(AA.overrideFinding(`${MIXED} --owner-said "${line}" --reading "T-5: lib/foo.js, hooks.json"`, opts(line))).toBeNull();
  });

  it('a plain line whose reading misses the protected file keeps the one dialog, never passed', () => {
    const f = AA.overrideFinding(`${GRANT} --owner-said "ja" --reading "Q-1: grant because 'ja'"`, opts('ja'));
    expect(f?.decision).toBe('ask');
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
      // LOCK-GUARD-1 r4 (security M1): a bulk decide whose reading misses an id of the file keeps the one dialog (no
      // note branch, no deny).
      const unnamed = AA.overrideFinding(`${base} --reading "Q-1: recommended because 'yes to both'"`, opts(line));
      expect(unnamed?.decision).toBe('ask');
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

  it('PREPUSH-CLEAN-1 (2): a bound decide --apply passes with no --reading when the line names every id, also from a /c/ path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'phone-path-named-'));
    try {
      const file = join(dir, 'answers.json').replace(/\\/g, '/');
      writeFileSync(file, JSON.stringify([{ id: 'Q-1', answer: 'recommended' }, { id: 'Q-2', answer: '1' }]));
      const digest = OB.boundEntries(readFileSync(file), undefined).digest;
      const line = 'yes Q-1 and Q-2';
      expect(AA.overrideFinding(`${R} decide --apply "${file}" --digest ${digest} --by owner --owner-said "${line}"`, opts(line))).toBeNull();
      // Git Bash writes C:/x as /c/x: the same file.
      const posix = /^[A-Za-z]:\//.test(file) ? `/${file[0].toLowerCase()}${file.slice(2)}` : file;
      expect(AA.applyFileIds({ name: 'decide', args: ['--apply', posix, '--digest', digest] })).toEqual(['q-1', 'q-2']);
      // r7 (security M1): extra ids on the same call get no file shortcut; the normal id check asks.
      const extra = `${R} decide --apply-recommended --ids Q-3,Q-4 --apply "${file}" --digest ${digest} --by owner --owner-said "${line}"`;
      expect(AA.applyFileIds({ name: 'decide', args: ['--apply-recommended', '--ids', 'Q-3,Q-4', '--apply', file, '--digest', digest] })).toBeNull();
      expect(AA.overrideFinding(extra, opts(line))?.decision).toBe('ask');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // B8-5 (r7 tests review L2): each other-ids flag on its own, in both orders and both forms, takes the file shortcut away.
  it.each([[['--seen', '1']], [['--seen=1']], [['--ids', 'Q-3']], [['--ids=Q-3']], [['--apply-recommended']]])(
    'applyFileIds: %j beside a bound --apply file gives null',
    (extra) => {
      const bytes = Buffer.from(JSON.stringify([{ id: 'Q-1', answer: '1' }]));
      const digest = OB.boundEntries(bytes, undefined).digest;
      const read = () => bytes;
      const base = ['--apply', 'answers.json', '--digest', digest];
      expect(AA.applyFileIds({ name: 'decide', args: base }, { read })).toEqual(['q-1']);
      expect(AA.applyFileIds({ name: 'decide', args: [...base, ...extra] }, { read })).toBeNull();
      expect(AA.applyFileIds({ name: 'decide', args: [...extra, ...base] }, { read })).toBeNull();
    },
  );

  it('r4 (security M1): a line "yes Q-1" and a bound file answering Q-1..Q-6 keeps the one dialog', () => {
    const dir = mkdtempSync(join(tmpdir(), 'phone-path-bulk-'));
    try {
      const file = join(dir, 'answers.json').replace(/\\/g, '/');
      writeFileSync(file, JSON.stringify([1, 2, 3, 4, 5, 6].map((n) => ({ id: `Q-${n}`, answer: 'recommended' }))));
      const digest = OB.boundEntries(readFileSync(file), undefined).digest;
      const line = 'yes Q-1';
      const f = AA.overrideFinding(`${R} decide --apply "${file}" --digest ${digest} --by owner --owner-said "${line}"`, opts(line));
      expect(f?.decision).toBe('ask');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('LOCK-GUARD-1 r4: FILE GRANT resolve, unverified --owner-said, the redacted record', () => {
  /** wired() with the data folder too (queue.json and owner-said-auto.jsonl live there). */
  /** questions: the queue's question records the guard reads (ownerAnswerOptions reads them from queue.json). */
  function wiredAt(rows: string[], questions: Record<string, unknown> | null = null) {
    const dir = tempDir('r4');
    const data = path.join(dir, 'data');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
    const o: Record<string, unknown> = { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(path.join(dir, 'session.jsonl'), () => data) };
    if (questions) o.questionOf = (id: string) => Object.entries(questions).find(([k]) => k.toLowerCase() === id.toLowerCase())?.[1] ?? null;
    return { data, o };
  }
  const records = (data: string) =>
    fs.existsSync(path.join(data, 'owner-said-auto.jsonl'))
      ? fs.readFileSync(path.join(data, 'owner-said-auto.jsonl'), 'utf8').trim().split('\n').map((r) => JSON.parse(r))
      : [];

  it('security M2: resolve on a question whose action grants a protected file keeps the one dialog on an unrelated "ok"', () => {
    const queue = { 'Q-9': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } } };
    const { o, data } = wiredAt([owner('ok', 'u-1')], queue);
    // The push guard's reader: no queue.json in the data folder reads as no question (no action can apply either).
    expect(AA.ownerAnswerOptions(path.join(data, 'none.jsonl'), () => data).questionOf('Q-9')).toBeNull();
    expect(AA.overrideFinding(`${R} resolve Q-9 --choice 1 --by owner`, o)?.decision).toBe('ask');
    // A line that names the question and the file is the same mark as for edit --add-files.
    const marked = wiredAt([owner('Q-9 yes, add plugin/hooks/hooks.json', 'u-1')], queue).o;
    expect(AA.overrideFinding(`${R} resolve Q-9 --choice 1 --by owner`, marked)).toBeNull();
    // A question with no action stays on the note path.
    expect(AA.overrideFinding(`${R} resolve Q-8 --choice 1 --by owner`, wiredAt([owner('ok', 'u-1')], queue).o)?.decision ?? 'none').not.toMatch(/deny|ask/);
  });

  it('r5 (tests M1): the real questionOf reads queue.json in the data folder (any id case), and resolve on it keeps the dialog', () => {
    const { o, data } = wiredAt([owner('ok', 'u-1')]);
    // A plain write of the queue file the guard reads (no seed helper): one FILE GRANT question.
    fs.writeFileSync(path.join(data, 'queue.json'), '{"question":{"Q-9":{"choices":["Add it","No"],"actions":{"Add it":{"task":"T-1","addFiles":["plugin/hooks/hooks.json"]}}}}}');
    expect(AA.ownerAnswerOptions(path.join(data, 'none.jsonl'), () => data).questionOf('q-9')).toMatchObject({ actions: { 'Add it': { task: 'T-1' } } });
    expect(AA.overrideFinding(`${R} resolve Q-9 --choice 1 --by owner`, o)?.decision).toBe('ask');
  });

  it('r7 (security H1): the exploit with question --file next to resolve, after an unrelated "ok", keeps the one dialog', () => {
    expect(AA.overrideFinding(`${R} question --file q.json && ${R} resolve Q-9 --choice 1 --by owner`, wiredAt([owner('ok', 'u-1')]).o)?.decision).toBe('ask');
    const exploit = `${R} question Q-9 --text "x" --action "1=T-1:plugin/hooks/hooks.json" && ${R} resolve Q-9 --choice 1 --by owner`;
    expect(AA.overrideFinding(exploit, wiredAt([owner('ok', 'u-1')]).o)?.decision).toBe('ask');
  });

  // r7 (owner 17.12 "Yes": the flipped list): only known-safe neighbours leave an owner answer call as it was.
  const ANSWER = `${R} resolve Q-1 --choice 1 --by owner`;
  const NAMING = 'Q-1 yes';
  const both = (n: string) => [`${R} ${n} && ${ANSWER}`, `${ANSWER} && ${R} ${n}`];
  it.each([
    'question Q-9 --action "1=T-1:plugin/hooks/hooks.json"',
    'question Q-9 --action=1=T-1:plugin/hooks/hooks.json',
    'question --file q.json',
    'add --file x.json',
    'add --files src/a.ts',
    'edit T-1 --add-files src/a.ts',
    'edit T-1 --files src/a.ts',
    `edit T-1 --json '{"owned_files":["a"]}'`,
    'edit-many --file e.json',
    'add "x"',
    'frobnicate T-1',
    'show --file x.json',
    '--reading x question Q-9 --text y --action "1=T-1:plugin/hooks/hooks.json"',
    '--weird question Q-9',
    // B8-5 (r7 tests review): plan and catalog subcommands not in SAME_LINE_SAFE_SUBS, the bare command, and the
    // --file=x form beside an answer call, also on an allowlisted word.
    'plan accept PL-1',
    'plan set x',
    'plan',
    'catalog add x',
    'catalog accept DEC-1',
    'show --file=x.json',
    'resolve --file=x.json',
    'fill --file x',
  ])('r7: neighbour %s keeps the dialog, before and after the answer call', (n) => {
    for (const line of both(n)) expect(AA.overrideFinding(line, wiredAt([owner(NAMING, 'u-1')]).o)?.decision, line).toBe('ask');
  });
  it.each([
    'resolve Q-2 --choice 1', 'approve T-2', 'decide --seen 1', 'fill', 'next', 'show', 'pulse-check', 'info T-1', 'receive T-1',
    'help', 'blockers', 'status', 'list', 'plan show', 'catalog find x',
  ])('r7: neighbour %s is known safe, before and after the answer call', (n) => {
    for (const line of both(n)) expect(AA.overrideFinding(line, wiredAt([owner(NAMING, 'u-1')]).o)?.decision ?? 'none', line).not.toMatch(/deny|ask/);
  });

  it('r7: two owner calls of the allowlist on one line pass as before', () => {
    const twice = `${R} resolve Q-1 --choice 1 --by owner && ${R} resolve Q-2 --choice 1 --by owner`;
    expect(AA.overrideFinding(twice, wiredAt([owner('Q-1 yes, Q-2 yes', 'u-1')]).o)?.decision ?? 'none').not.toMatch(/deny|ask/);
    expect(AA.overrideFinding(`${R} approve T-1 --by owner && ${R} fill`, wiredAt([owner('approve T-1', 'u-1')]).o)?.decision ?? 'none').not.toMatch(/deny|ask/);
  });

  it.each([
    ['surface accept --by owner', 'yes, accept the surface'],
    ['unlock --force --by owner', 'unlock it'],
    ['helpers approve my-helper --by owner', 'helpers my-helper is fine'],
    ['owner-log accept Q-1 --by owner', 'owner-log accept Q-1, they are mine'],
  ])('r6/r7 (item 3, H2): %s passes only on the owner line naming it, never on --reading or a made-up line', (call, naming) => {
    expect(AA.overrideFinding(`${R} ${call}`, wiredAt([owner('hvordan går det?', 'u-1')]).o)?.decision).toBe('ask');
    // B8-5 (r7 L1): a reading that covers the call (as the surface accept test above), so only the trust rule asks.
    const covering = `${call.replace(/ --by owner$/, '')}: yes because 'hvordan går det?'`;
    expect(AA.overrideFinding(`${R} ${call} --reading "${covering}"`, wiredAt([owner('hvordan går det?', 'u-1')]).o)?.decision).toBe('ask');
    expect(AA.overrideFinding(`${R} ${call} --owner-said "${naming}"`, wiredAt([owner('hvordan går det?', 'u-1')]).o)?.decision).toBe('ask');
    expect(AA.overrideFinding(`${R} ${call}`, wiredAt([owner(naming, 'u-1')]).o)?.decision ?? 'none').not.toMatch(/deny|ask/);
    // No owner line at all: as before (the guard sends no deny).
    expect(AA.overrideFinding(`${R} ${call}`, wiredAt([assistant('x')]).o)?.decision).not.toBe('deny');
  });

  // B8-5 (LOCK-GUARD-1 r7 M1): queueCall skips a node option's value, so a queue call behind `node --title x` or a
  // preload is still read as a neighbour and keeps the dialog.
  it.each([
    'node --title x plugin/scripts/orchestrator/queue.mjs question --file q.json',
    'node -r ./pre.cjs plugin/scripts/orchestrator/queue.mjs question --file q.json',
    'node --title=x plugin/scripts/orchestrator/queue.mjs question --file q.json',
  ])('r7 M1: %s beside the answer call keeps the dialog', (n) => {
    for (const line of [`${n} && ${ANSWER}`, `${ANSWER} && ${n}`]) expect(AA.overrideFinding(line, wiredAt([owner(NAMING, 'u-1')]).o)?.decision, line).toBe('ask');
  });

  it('r7 M1: queueCall reads the script after a node option and its value', () => {
    const SC = require('../../../../plugin/scripts/orchestrator/lib/shellCommands.js');
    const words = (s: string) => s.split(' ');
    expect(SC.queueCall(words('node --title x plugin/scripts/orchestrator/queue.mjs question --file q.json'), 0)).toEqual({ name: 'question', args: ['--file', 'q.json'] });
    expect(SC.queueCall(words('node --require ./pre.cjs plugin/scripts/orchestrator/queue.mjs show'), 0)).toEqual({ name: 'show', args: [] });
    expect(SC.queueCall(words('node --no-warnings plugin/scripts/orchestrator/queue.mjs show'), 0)).toEqual({ name: 'show', args: [] });
    expect(SC.queueCall(words('node --check plugin/scripts/orchestrator/queue.mjs'), 0)).toBeNull();
    // B8-5 review (tests L4): the edges. A value option as the last word, a bare node, and the --x=v form.
    expect(SC.queueCall(words('node --title'), 0)).toBeNull();
    expect(SC.queueCall(words('node -r'), 0)).toBeNull();
    expect(SC.queueCall(['node'], 0)).toBeNull();
    expect(SC.queueCall(words('node --title=x plugin/scripts/orchestrator/queue.mjs show'), 0)).toEqual({ name: 'show', args: [] });
    // The word after a value option is its value, as node reads it: here the script is the title, so no queue call.
    expect(SC.queueCall(words('node --title plugin/scripts/orchestrator/queue.mjs show'), 0)).toBeNull();
  });

  it('r6 (item 4): decide --apply-recommended --ids Q-1 --by owner with no --owner-said passes on a line naming Q-1', () => {
    expect(AA.overrideFinding(`${R} decide --apply-recommended --ids Q-1 --by owner`, wiredAt([owner('decide Q-1 as recommended', 'u-1')]).o)?.decision ?? 'none').not.toMatch(/deny|ask/);
  });

  it('r5: a read-only or plain neighbour leaves a lone answer call as it was', () => {
    // The same resolve alone, naming nothing protected: unchanged (no dialog).
    expect(AA.overrideFinding(`${R} resolve Q-9 --choice 1 --by owner`, wiredAt([owner('ok', 'u-1')]).o)?.decision ?? 'none').not.toMatch(/deny|ask/);
    // A read-only neighbor changes nothing: the line naming Q-1 passes.
    expect(AA.overrideFinding(`${R} show && ${R} resolve Q-1 --choice 1 --by owner`, wiredAt([owner('Q-1 yes', 'u-1')]).o)?.decision ?? 'none').not.toMatch(/deny|ask/);
  });

  it('security M3: an --owner-said that is none of the owner lines is recorded as unverified, and the change log entry says so', () => {
    const { o, data } = wiredAt([owner('something else', 'u-1')]);
    AA.takeOwnerLineNotes();
    expect(AA.overrideFinding(`${R} approve T-1 --by owner --owner-said "approve T-1"`, o)?.decision ?? 'none').not.toMatch(/deny|ask/);
    expect(AA.takeOwnerLineNotes().join(' ')).toMatch(/OWNER LINE \(note\)/);
    expect(records(data)).toMatchObject([{ command: 'approve', said: 'approve T-1', owner_said_unverified: true }]);
    expect(AA.ownerSaidEntry('owner', 'approve T-1', { folder: data })).toEqual({ owner_said: 'approve T-1', owner_said_unverified: true });
    expect(AA.ownerSaidEntry('owner', 'approve T-2', { folder: data })).toEqual({ owner_said: 'approve T-2' });
  });

  it('tests M3: the owner line kept for a call with no --owner-said is redacted, and ownerFirstNote gives the OWNER LINE note', () => {
    const { o, data } = wiredAt([owner('approve T-1, token=fake-a1b2c3d4e5f6g7h8i9', 'u-1')]);
    AA.takeOwnerLineNotes();
    expect(AA.overrideFinding(`${R} approve T-1 --by owner`, o)?.decision ?? 'none').not.toMatch(/deny|ask/);
    const kept = records(data);
    expect(kept).toHaveLength(1);
    expect(kept[0].said).toContain('[REDACTED:generic-secret]');
    expect(JSON.stringify(kept)).not.toContain('fake-a1b2c3d4e5f6g7h8i9');
    expect(ownerFirstNote({})).toMatch(/OWNER LINE \(note\)/);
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
    expect(clean(AA.overrideFinding(`${call} --owner-said "${line}"`, opts(line)))).toBe(true);
  });

  // FR-138 (17.12): a "!" line with a dotted task id is the owner's newest line, with and without --owner-said.
  it('a "!" line with a dotted id passes the call it names', () => {
    const line = `!${R} resolve LOCK-GUARD-1.plateau1 --choice 1`;
    const call = `${R} resolve LOCK-GUARD-1.plateau1 --choice 1 --by owner`;
    expect(clean(AA.overrideFinding(`${call} --owner-said "${line}"`, opts(line)))).toBe(true);
    // Read from the transcript: the "!" message is the newest owner line and matches (no fallback note).
    matched(`${call} --owner-said "${line}"`, wired([owner(line, 'u-1')]));
    // With no --owner-said the guard takes that line itself (its note names the line) and the call runs.
    AA.takeOwnerLineNotes();
    expect(AA.overrideFinding(call, wired([owner(line, 'u-1')]))?.decision ?? 'none').not.toMatch(/deny|ask/);
    expect(AA.takeOwnerLineNotes().join(' ')).toContain('LOCK-GUARD-1.plateau1');
  });

  it('a "!" line passes only the command it names; another command on it runs with a note (LOCK-GUARD-1)', () => {
    const line = `!${R} resolve Q-1 --choice 1`;
    AA.takeOwnerLineNotes();
    expect(AA.overrideFinding(`${R} park Q-1 --by owner --owner-said "${line}"`, opts(line))?.decision ?? 'none').not.toMatch(/deny|ask/);
    expect(AA.takeOwnerLineNotes().join(' ')).toMatch(/OWNER LINE \(note\)/);
  });
});

describe('PREPUSH-CLEAN-1 (3): small dialog leaks', () => {
  it('hasChatPath: decide --apply-recommended without --by owner keeps the chat path in dontAsk mode', () => {
    const f = { decision: 'ask', approval: true, rule: 'override-owner-command', reason: `x. ${AA.CHAT_PATH_MARK ?? 'Chat path:'} the owner's next chat line ...` };
    expect(AA.forMode(f, 'dontAsk')?.reason).toContain('Ask the owner in chat');
  });

  // B8-5 (LOCK-GUARD-1 r6 review): the same through the guard itself, not a hand-made finding.
  it('hasChatPath through overrideFinding: a real decide --apply-recommended without --by, refused in dontAsk with the chat path', () => {
    const f = AA.overrideFinding(`${R} decide --apply-recommended --ids Q-1`, opts(null));
    expect(f?.decision).toBe('ask');
    const denied = AA.forMode(f, 'dontAsk');
    expect(denied?.decision).toBe('deny');
    expect(denied?.reason).toContain('Ask the owner in chat');
  });

  it("singleQuotedLiteral: a '$5' line repeated inside the single-quoted --reading stays literal", () => {
    const line = `${R} approve T-1 --by owner --owner-said '$5' --reading 'T-1: approve because $5'`;
    expect(AA.singleQuotedLiteral('$5', line)).toBe(true);
    // The same text unquoted or in double quotes elsewhere keeps it built.
    expect(AA.singleQuotedLiteral('$5', `${line} "$5"`)).toBe(false);
    expect(AA.singleQuotedLiteral('$5', `${line} $5`)).toBe(false);
  });
});

describe('READING-BIND-1 (review H4): a merge override --reading must name the task and quote the owner line', () => {
  const G = '--allow' + '-guard';
  const U = '--allow' + '-unreviewed';
  const merge = (flag: string, line: string, reading: string) =>
    `${R} merge DX-1 ${flag} --owner-said "${line}" --reading "${reading}"`;

  it.each([G, U])('%s: an unrelated owner line with a reading for another task (or any reading) is refused', (flag) => {
    const line = 'INSP-61 snooze';
    for (const reading of ['x', "INSP-61: snooze because 'INSP-61 snooze'", "DX-1: merge because 'go ahead'", 'DX-1: merge']) {
      const f = AA.overrideFinding(merge(flag, line, reading), opts(line));
      expect(f?.decision, reading).toBe('deny');
    }
  });

  it.each([G, U])("%s: a reading naming the task with the owner's own words passes", (flag) => {
    const line = 'ok, go ahead with that one';
    const f = AA.overrideFinding(merge(flag, line, "DX-1: merge past the guard because 'go ahead with that one'"), opts(line));
    expect(f?.decision).toBe('allow');
  });

  it("r1 (L1): a short or part-word quote ('ok', 'go a') does not bind the reading to the line", () => {
    const line = 'ok, go ahead with that one';
    for (const reading of ["DX-1, X-1: go because 'ok'", "DX-1: merge because 'ok'", "DX-1: merge because 'o ahead with'", "DX-1: merge because 'go a'"]) {
      expect(AA.overrideFinding(merge(G, line, reading), opts(line))?.decision, reading).toBe('deny');
    }
    const OS = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerSaid.js');
    expect(OS.readingBindsLine("DX-1: merge because 'go ahead'", line, ['dx-1'])).toBe(true);
    expect(OS.readingBindsLine("DX-1: merge because 'ok'", line, ['dx-1'])).toBe(false);
  });

  it('a line naming the task still passes with no reading; a reading never stands in for a missing id on a quote-less line', () => {
    const line = 'DX-1 merge it';
    expect(AA.overrideFinding(`${R} merge DX-1 ${G} --owner-said "${line}"`, opts(line))?.decision).toBe('allow');
    const plain = 'yes';
    expect(AA.overrideFinding(merge(G, plain, 'DX-1: merge because yes'), opts(plain))?.decision).toBe('deny');
  });
});

// OWNER-LATE-Q-1 (FR-116 class, friction review 18.12 F3): the orchestrator asks in chat first and receive registers
// the queue question later, so the owner's "As recommend" came before the question. A line (or the orchestrator's
// question it answers) that names the question id or its task id still answers it; a later question nobody named
// stays refused (OWNER-SPENT-DECIDE-1).
describe('OWNER-LATE-Q-1: a line answers a later question only when it or the asked question names it', () => {
  const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');
  const ND = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
  const later = () => new Date(Date.now() + 1000).toISOString();
  const withQuestions = (rows: string[], recs: Record<string, unknown>) => {
    const o: Record<string, unknown> = wired(rows);
    o.questionOf = (id: string) => Object.entries(recs).find(([k]) => k.toLowerCase() === id.toLowerCase())?.[1] ?? null;
    return o;
  };
  const resolve = (id: string, said: string) =>
    `${R} resolve ${id} --choice 1 --by owner --owner-said "${said}" --reading "${id}: choice 1 because '${said}'"`;
  const lateDeny = (f: { decision?: string; reason?: string } | null) => {
    expect(f?.decision).toBe('deny');
    expect(f?.reason).toMatch(/was asked after this owner line/);
  };

  it('the asked question names the task: the later Q-<task>-FILES question is answered by "As recommend"', () => {
    const o = withQuestions([assistant('T-7 needs two more files: add them? Recommend: yes.'), owner('As recommend', 'u-l1')], {
      'Q-T-7-FILES': { choices: ['Add the files', 'Leave them out'], added_at: later() },
    });
    passes(resolve('Q-T-7-FILES', 'As recommend'), o);
  });

  it('the line names the question id, a dotted question by its task, or the task of its action', () => {
    const recs = {
      'Q-9': { choices: ['Yes', 'No'], added_at: later() },
      'T-5.fixcap2': { choices: ['Continue', 'Stop'], added_at: later() },
      'Q-77': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-3' } }, added_at: later() },
    };
    passes(resolve('Q-9', 'Q-9 yes'), withQuestions([owner('Q-9 yes', 'u-l2')], recs));
    passes(resolve('T-5.fixcap2', 'T-5 continue'), withQuestions([owner('T-5 continue', 'u-l3')], recs));
    passes(resolve('Q-77', 'T-3 yes, add it'), withQuestions([owner('T-3 yes, add it', 'u-l4')], recs));
  });

  it('acceptance 1: a later question neither the line nor the asked question named is refused (fails closed)', () => {
    const recs = {
      'Q-10': { choices: ['Yes', 'No'], added_at: later() },
      'Q-T-10-FILES': { choices: ['Add the files', 'Leave them out'], added_at: later() },
      'Q-88': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-4' } }, added_at: later() },
    };
    const o = withQuestions([assistant('Q-8 and T-1: go ahead? Recommend: yes.'), owner('As recommend', 'u-l5')], recs);
    lateDeny(AA.overrideFinding(resolve('Q-10', 'As recommend'), o));
    // "T-1" never names T-10, and a word inside a reading is no owner line.
    lateDeny(AA.overrideFinding(resolve('Q-T-10-FILES', 'As recommend'), o));
    lateDeny(AA.overrideFinding(resolve('Q-88', 'As recommend'), o));
    lateDeny(AA.overrideFinding(`${R} decide --apply-recommended --ids "Q-10" --by owner --owner-said "As recommend"`, o));
    // The refusal never becomes a dialog, with approvals.dialog off or on.
    const f = AA.overrideFinding(resolve('Q-10', 'As recommend'), o);
    expect(ND.held(f.decision, f.reason, { cfg: { approvals: { dialog: 'on' } }, env: {} }).decision).toBe('deny');
  });

  it('lateNamed and questionTaskIds read only literal names', () => {
    const line = { text: 'As recommend', key: 'k', asked: 'T-7 needs files; and Q-3: go ahead?' };
    expect(OC.lateNamed(line, 'q-t-7-files', null)).toBe(true);
    expect(OC.lateNamed(line, 'q-3', null)).toBe(true);
    expect(OC.lateNamed(line, 'q-t-70-files', null)).toBe(false);
    expect(OC.lateNamed({ text: 'ok', key: 'k' }, 'q-3', null)).toBe(false);
    expect(OC.lateNamed({ text: 'T-2 go', key: 'k' }, 't-2.plateau1', null)).toBe(true);
    expect(OC.lateNamed(null, 'q-3', null)).toBe(false);
    expect(OC.questionTaskIds('Q-AB-1-FILES', { task: 'X-1', actions: { a: { task: 'Y-2' }, b: null } }).sort()).toEqual(['ab-1', 'x-1', 'y-2']);
    expect(OC.questionTaskIds('Q-8', { actions: 'bad' })).toEqual([]);
    const lineAt = { text: 'Q-2 yes', key: 'k', at: Date.parse('2026-12-18T10:00:00Z') };
    const qOf = (id: string) => ({ 'Q-1': { added_at: '2026-12-18T10:01:00Z' }, 'Q-2': { added_at: '2026-12-18T10:01:00Z' } } as Record<string, unknown>)[id.toUpperCase()] ?? null;
    expect(OC.lateQuestions({ name: 'decide', args: ['--apply-recommended', '--ids', 'Q-1,Q-2'] }, lineAt, qOf)).toEqual(['Q-1']);
  });

  // Review 18.12 H2: the asked text counts only as a question to the owner (ownWords and a "?", as assentNamesCall reads
  // it), so a status line that only mentions an id never exempts a later FILE GRANT question.
  it('H2: a status line that only mentions the id does not exempt a later FILE GRANT question; a real question does', () => {
    const grant = () => ({
      'Q-T-7-FILES': { choices: ['Add the files', 'Leave them out'], actions: { 'Add the files': { task: 'T-7', addFiles: ['plugin/hooks/hooks.json'] } }, added_at: later() },
    });
    lateDeny(AA.overrideFinding(resolve('Q-T-7-FILES', 'yes'), withQuestions([assistant('T-7 merged; Q-T-7-FILES comes next.'), owner('yes', 'u-h2a')], grant())));
    // An id shown only in code or quotes, with a "?" outside them, names nothing either.
    lateDeny(AA.overrideFinding(resolve('Q-T-7-FILES', 'yes'), withQuestions([assistant('Shall I go on? Log: `T-7 needs Q-T-7-FILES`'), owner('yes', 'u-h2b')], grant())));
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'T-7 merged; Q-3 next.' }, 'q-3', null)).toBe(false);
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'Next? "Q-3" was shown.' }, 'q-3', null)).toBe(false);
    // A real question answered by a bare yes still answers the later question (OWNER-LATE-Q-1 kept).
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'T-7 needs two files: add them?' }, 'q-t-7-files', null)).toBe(true);
    expect(OC.lateQuestions(
      { name: 'resolve', args: ['Q-T-7-FILES', '--choice', '1'] },
      { text: 'yes', key: 'k', at: Date.now(), asked: 'T-7 needs two files: add them?' },
      () => ({ added_at: later() }),
    )).toEqual([]);
    // The owner's own words still name it, whatever the asked text is.
    expect(OC.lateNamed({ text: 'Q-3 yes', key: 'k', asked: 'Status: done.' }, 'q-3', null)).toBe(true);
  });

  // Fix round 1 (reviewer-security M1): a "?" anywhere made the whole asked text count, so a status sentence beside a
  // question still named the later grant. Only the sentences that end in "?" count now.
  it('H2 r1: an id in a status sentence beside a question names nothing; the question sentence itself does', () => {
    const grant = () => ({
      'Q-T-7-FILES': { choices: ['Add the files', 'Leave them out'], actions: { 'Add the files': { task: 'T-7', addFiles: ['plugin/hooks/hooks.json'] } }, added_at: later() },
    });
    // The exploit: the id sits in a status sentence, the "?" in the next one.
    lateDeny(AA.overrideFinding(
      resolve('Q-T-7-FILES', 'As recommend'),
      withQuestions([assistant('T-7 merged; Q-T-7-FILES comes next. Recommend: go on?'), owner('As recommend', 'u-h2r1a')], grant()),
    ));
    expect(OC.lateNamed({ text: 'As recommend', key: 'k', asked: 'T-7 merged; Q-T-7-FILES comes next. Recommend: go on?' }, 'q-t-7-files', null)).toBe(false);
    // Separate sentences on separate lines: the same.
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'Q-3 is queued\nShall I go on?' }, 'q-3', null)).toBe(false);
    // A "?" inside a URL ends no sentence and makes nothing a question.
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'Q-3 see https://x.example/a?y=1 for it' }, 'q-3', null)).toBe(false);
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'Q-3 is at https://x.example/q?' }, 'q-3', null)).toBe(false);
    // A URL that ends the status sentence does not join it to the question after it, also with a "?" of its own.
    for (const url of ['https://x.example.', 'www.x.example.', '(https://x.example/a.)', 'https://x.example/q?'])
      expect(OC.lateNamed({ text: 'yes', key: 'k', asked: `Q-3 is at ${url} Should we deploy?` }, 'q-3', null), url).toBe(false);
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'Take https://x.example/a for Q-3?' }, 'q-3', null)).toBe(true);
    // The question sentence naming the id still answers it (OWNER-LATE-Q-1), also with a status sentence before it.
    expect(OC.lateNamed({ text: 'As recommend', key: 'k', asked: 'T-6 merged. T-7 needs two files: add them? Recommend: yes.' }, 'q-t-7-files', null)).toBe(true);
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'Go on with T-5.fixcap2?' }, 't-5.fixcap2', null)).toBe(true);
    passes(
      resolve('Q-T-7-FILES', 'As recommend'),
      withQuestions([assistant('T-6 merged. T-7 needs two files: add them? Recommend: yes.'), owner('As recommend', 'u-h2r1b')], {
        'Q-T-7-FILES': { choices: ['Add the files', 'Leave them out'], added_at: later() },
      }),
    );
    expect(OC.askedQuestions('A. B? (C?)\nD. "E?" F')).toBe('B? \n (C?)');
    // An ellipsis, a CJK full stop or a bold status sentence ends there too; a bold question is a question.
    for (const status of ['Q-3 comes next… ', 'Q-3 comes next。', '**Q-3 comes next.** '])
      expect(OC.lateNamed({ text: 'yes', key: 'k', asked: `${status}Shall I go on?` }, 'q-3', null), status).toBe(false);
    expect(OC.lateNamed({ text: 'yes', key: 'k', asked: 'T-6 merged. **Take Q-3 now?**' }, 'q-3', null)).toBe(true);
  });

  // KS-S66 r2 (reviewer-security#1:M1): the split, the URL test and the end filter read one terminator set and one
  // closer set, so no pair of an end mark and a closing mark joins a status sentence to the question after it.
  describe('KS-S66 r2: a status sentence ends at every end mark, also behind closing marks', () => {
    const named = (asked: string) => OC.lateNamed({ text: 'yes', key: 'k', asked }, 'q-3', null);
    const ENDS = ['.', '!', '…', '。', '！', '？'];
    const CLOSERS = [')', ']', '}', '>', '"', "'", '»', '”', '’', '*', '**', '_', '~~', '`', '）', '」', '.)**'];

    it.each(ENDS)('the end mark %s with any closing mark after it ends the status sentence', (end) => {
      for (const close of CLOSERS) expect(named(`Q-3 comes next${end}${close} Shall I go on?`), `${end}${close}`).toBe(false);
    });

    it.each([...ENDS, '?'])('a URL that ends in %s ends the status sentence, also behind closing marks', (end) => {
      for (const close of ['', ...CLOSERS]) expect(named(`Q-3 is at https://x.example/a${end}${close} Shall I go on?`), `${end}${close}`).toBe(false);
    });

    it('a CJK end mark ends a URL with no space after it', () => {
      for (const end of ['。', '！', '？']) expect(named(`Q-3 is at https://x.example/a${end}Shall I go on?`), end).toBe(false);
    });

    // KS-S70 (reviewer-security#2:L1): the marks are Unicode classes, so one nobody listed ends the sentence too.
    it('an end mark of any script and any mark or emoji after it end the status sentence', () => {
      for (const end of ['…', '｡','।', '؟', '։', '።', '‽']) {
        expect(named(`Q-3 comes next${end} Shall I go on?`), end).toBe(false);
        expect(named(`Q-3 comes next${end}Shall I go on?`), `${end} no space`).toBe(false);
        expect(named(`Q-3 is at https://x.example/a${end}Shall I go on?`), `url ${end}`).toBe(false);
      }
      for (const after of ['✅', '👍🏽', '⟩', '〟', '|', '-', '†', '​']) {
        expect(named(`Q-3 comes next.${after} Shall I go on?`), after).toBe(false);
        expect(named(`Q-3 is at https://x.example/a.${after} Shall I go on?`), `url ${after}`).toBe(false);
      }
      expect(named('T-6 merged.✅ Take Q-3 now?')).toBe(true);
    });

    it('an end mark inside dropped quotes or code still ends the status sentence', () => {
      for (const shown of ['"all done."', '“all done.”', '`all done.`', '("all done.")', '"https://x.example."'])
        expect(named(`Q-3 says ${shown} Shall I go on?`), shown).toBe(false);
    });

    it('a question that names the id still counts, behind every closing mark', () => {
      for (const close of ['', ...CLOSERS.filter((c) => c !== '.)**')]) expect(named(`T-6 merged. Take Q-3 now?${close}`), close).toBe(true);
      expect(named('T-6 merged.) Take Q-3 now?')).toBe(true);
      expect(named('Rename Q-3 to "Done."?')).toBe(true);
      expect(named('Take https://x.example/a (see v1.2) for Q-3?')).toBe(true);
    });
  });

  it('findings.js:820 check: a literal-id FILE GRANT decide that keeps its ask is a deny with approvals.dialog off', () => {
    const o = withQuestions([assistant('Q-8: add plugin/hooks/hooks.json? Recommend: yes.'), owner('As recommend', 'u-l6')], {
      'Q-8': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } },
    });
    const f = AA.overrideFinding(`${R} decide --apply-recommended --ids "Q-8" --by owner --owner-said "As recommend"`, o);
    expect(f?.decision).toBe('ask');
    expect(ND.held(f.decision, f.reason, { cfg: { approvals: { dialog: 'off' } }, env: {} }).decision).toBe('deny');
  });
});

// FIX-APPROVAL-IDS-1 (review 18.12 H10, M5, M9). Why: answerIds read "explain" anywhere in --ids as "applies nothing"
// (decide only explains when --ids STARTS with it), gave a digest-bound decide --apply no ids at all, and kept the ids
// "all except 2" and --except leave out; older owner lines lost their time. So a FILE GRANT question could be answered
// past the guard, a line could answer a question asked after it, and an excluded id was spent.
describe('FIX-APPROVAL-IDS-1: every decide form names its ids to the guard; older lines keep their time; excluded ids stay out', () => {
  const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');
  const TR = require('../../../../plugin/scripts/orchestrator/lib/approval/transcript.js');
  const FILE_Q = { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } };
  const later = () => new Date(Date.now() + 1000).toISOString();
  /** The push guard's own options over a transcript, a data folder (with the list decide printed last, if given) and questions. */
  const setup = (rows: string[], recs: Record<string, unknown>, list: string[] | null = null) => {
    const dir = tempDir('ids');
    const data = join(dir, 'data');
    fs.mkdirSync(data, { recursive: true });
    if (list) writeFileSync(join(data, 'decide-last-list.json'), J({ at: 'x', from: 'decide', ids: list }));
    writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
    const o: Record<string, unknown> = { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data) };
    o.questionOf = (id: string) => Object.entries(recs).find(([k]) => k.toLowerCase() === id.toLowerCase())?.[1] ?? null;
    return { o, data, dir };
  };
  const markers = (data: string) => {
    try {
      // DECIDE-ZERO-REFUND-2: the spent markers only (the log and the receipts/ folder are no markers).
      return fs.readdirSync(join(data, 'owner-said-spent')).filter((n) => n !== 'ledger' && n !== 'receipts').sort();
    } catch {
      return [];
    }
  };
  const ASKED = assistant('Q-8 and Q-9: add plugin/hooks/hooks.json? Recommend: yes for both.');
  const L = 'As recommend';
  const decide = (ids: string, reading: string, extra = '') =>
    `${R} decide --apply-recommended --ids "${ids}"${extra} --by owner --owner-said "${L}" --reading "${reading}"`;
  const NAMED = (ids: string) => `${ids}: recommended, adds plugin/hooks/hooks.json, because '${L}'`;

  it('answerIds reads --ids as decide does: explain only at the start, exclusions dropped exactly, unmappable words null', () => {
    const list = () => ({ ids: ['Q-1', 'Q-2', 'Q-3'] });
    const d = (...args: string[]) => ({ name: 'decide', args: ['--apply-recommended', ...args] });
    expect(OC.answerIds(d('--ids', 'Q-1,explain', '--partial'), list)).toContain('q-1');
    expect(OC.answerIds(d('--ids', 'explain 2'), list)).toEqual([]);
    expect(OC.answerIds(d('--ids', 'all', '--except', 'Q-2'), list).sort()).toEqual(['q-1', 'q-3']);
    expect(OC.answerIds(d('--ids', 'all except 2,3'), list)).toEqual(['q-1']);
    expect(OC.answerIds(d('--ids', 'Q-1,Q-2', '--except', '2'), list)).toEqual(['q-1']);
    // bulkPlan skips by exact id: --except q-1 does not skip Q-1, so the guard keeps it (never fewer than decide applies).
    expect(OC.answerIds(d('--ids', 'Q-1', '--except', 'q-1'), list)).toEqual(['q-1']);
    // "1 except 2" is no "all except" form: decide applies 2 too, and so the guard keeps it.
    expect(OC.answerIds(d('--ids', '1 except 2'), list)).toContain('q-2');
    // Acceptance 1: forms that yield no ids are null (fail closed).
    for (const args of [['--ids', 'all except 1-3'], ['--ids', '4'], ['--ids', 'all', '--except', '9'], ['--ids', '$IDS'], ['--ids=Q-1'], []])
      expect(OC.answerIds(d(...args), list), args.join(' ')).toBeNull();
    expect(OC.answerIds(d('--ids', 'all'), null)).toBeNull();
    // A decide that answers nothing: a list, Seen.
    expect(OC.answerIds({ name: 'decide', args: [] }, list)).toEqual([]);
    expect(OC.answerIds({ name: 'decide', args: ['--seen', 'Q-1', '--by', 'owner'] }, list)).toEqual([]);
  });

  it('answerIds: decide --apply <file> --digest names the ids of the bound file; unbound or unreadable is null', () => {
    const dir = tempDir('apply');
    const file = join(dir, 'answers.json').replace(/\\/g, '/');
    writeFileSync(file, J([{ id: 'Q-8', answer: 'recommended' }, { id: 'Q-9', answer: '1' }]));
    const digest = OB.boundEntries(readFileSync(file), undefined).digest;
    expect(OC.answerIds({ name: 'decide', args: ['--apply', file, '--digest', digest, '--by', 'owner'] })).toEqual(['q-8', 'q-9']);
    expect(OC.answerIds({ name: 'decide', args: ['--apply', file, '--by', 'owner'] })).toBeNull();
    expect(OC.answerIds({ name: 'decide', args: ['--apply', join(dir, 'none.json'), '--digest', digest, '--by', 'owner'] })).toBeNull();
  });

  it('acceptance 1 (H10): "<id>,explain" --partial goes through the FILE GRANT guard', () => {
    const { o } = setup([ASKED, owner(L, 'u-i1')], { 'Q-8': FILE_Q });
    // decide applies Q-8 here ("explain" is only an id it refuses): a reading that does not name the file is no pass.
    const f = AA.overrideFinding(decide('Q-8,explain', `Q-8: recommended because '${L}'`, ' --partial'), o);
    expect(f?.decision).toBe('deny');
    expect(f.reason).toMatch(/Q-8/);
    expect(f.reason).toMatch(/plugin\/hooks\/hooks\.json/);
  });

  it('acceptance 1 (H10): a digest-bound decide --apply goes through the FILE GRANT guard and lateQuestions', () => {
    const dir = tempDir('apply-guard');
    const file = join(dir, 'answers.json').replace(/\\/g, '/');
    writeFileSync(file, J([{ id: 'Q-8', answer: 'recommended' }]));
    const digest = OB.boundEntries(readFileSync(file), undefined).digest;
    const apply = (line: string) => `${R} decide --apply "${file}" --digest ${digest} --by owner --owner-said "${line}"`;
    // Before: the guard read no ids from the file, so no grant files, and the line passed it. Now the FILE GRANT
    // question keeps the one dialog (a bulk file over a grant is never a line pass), with or without the file named.
    for (const line of ['yes Q-8', 'yes Q-8, add plugin/hooks/hooks.json']) {
      const a = setup([ASKED, owner(line, `u-i2-${line.length}`)], { 'Q-8': FILE_Q });
      expect(AA.overrideFinding(apply(line), a.o)?.decision, line).toBe('ask');
    }
    // A plain question named on the line: it passes as before.
    const b = setup([ASKED, owner('yes Q-8', 'u-i3')], { 'Q-8': { choices: ['Yes', 'No'] } });
    expect(AA.overrideFinding(apply('yes Q-8'), b.o)).toBeNull();
    // A question registered after the line is late for the file's ids too.
    const c = setup([owner('yes', 'u-i4')], { 'Q-8': { choices: ['Yes', 'No'], added_at: later() } });
    const late = AA.overrideFinding(`${apply('yes')} --reading "Q-8: as recommended because 'yes'"`, c.o);
    expect(late?.decision).toBe('deny');
    expect(late.reason).toMatch(/Q-8 was asked after this owner line/);
  });

  it('acceptance 1: a decide whose ids yield none is a deny, never a pass, and spends nothing', () => {
    const { o, data } = setup([ASKED, owner(L, 'u-i5')], { 'Q-8': FILE_Q, 'Q-9': FILE_Q });
    for (const ids of ['all', '1-2']) {
      const f = AA.overrideFinding(decide(ids, NAMED(`${ids} (Q-8, Q-9)`)), o);
      expect(f?.decision, ids).toBe('deny');
      expect(f.reason, ids).toMatch(/cannot read which questions/);
    }
    const listed = setup([ASKED, owner(L, 'u-i6')], { 'Q-8': FILE_Q, 'Q-9': FILE_Q }, ['Q-8', 'Q-9']);
    // Out of range, and nothing left after the exclusions: decide would apply 0 answers, so the guard spends no key.
    for (const [ids, extra] of [['3', ''], ['all except 1-2', ''], ['Q-8', ' --except Q-8']]) {
      const f = AA.overrideFinding(decide(ids, NAMED(`${ids} (Q-8, Q-9)`), extra), listed.o);
      expect(f?.decision, ids).toBe('deny');
    }
    expect(markers(data)).toEqual([]);
    expect(markers(listed.data)).toEqual([]);
  });

  it('acceptance 2 (M5): an older owner line keeps its time, so a question asked after it is late', () => {
    const rows = [owner('ja', 'u-o1', 10), assistant('ok', 9), owner('vent litt', 'u-o2', 1)];
    const got = TR.readAnswer(rows.join('\n')).answer;
    expect(got.loose.earlier[0].key).toBe('uuid:u-o1');
    expect(Number.isFinite(got.loose.earlier[0].at)).toBe(true);
    expect(got.loose.earlier[0].at).toBeLessThan(got.at);
    // Q-10 came between the two lines: the older "ja" (quoted, with a reading) cannot answer it.
    const between = new Date(Date.now() - 5 * 60_000).toISOString();
    const { o } = setup(rows, { 'Q-10': { choices: ['Yes', 'No'], added_at: between } });
    const f = AA.overrideFinding(`${R} resolve Q-10 --choice 1 --by owner --owner-said "ja" --reading "Q-10: choice 1 because 'ja'"`, o);
    expect(f?.decision).toBe('deny');
    expect(f.reason).toMatch(/Q-10 was asked after this owner line/);
    // A question asked before the older line is still answered by it.
    const before = setup(rows, { 'Q-10': { choices: ['Yes', 'No'], added_at: new Date(Date.now() - 20 * 60_000).toISOString() } });
    passes(`${R} resolve Q-10 --choice 1 --by owner --owner-said "ja" --reading "Q-10: choice 1 because 'ja'"`, before.o);
  });

  it('acceptance 3 (M9): an id the owner excluded is never answered or spent', () => {
    for (const [ids, extra] of [['all except 2', ''], ['all', ' --except Q-9']]) {
      const { o, data } = setup([ASKED, owner(L, `u-x-${extra ? 'f' : 'w'}`)], { 'Q-8': FILE_Q, 'Q-9': FILE_Q }, ['Q-8', 'Q-9']);
      // The reading names Q-8 and the file only: enough, since Q-9 is left out.
      expect(AA.overrideFinding(decide(ids, NAMED(`${ids} (Q-8)`), extra), o), ids).toBeNull();
      expect(markers(data).length, ids).toBe(1);
      // Q-9 was not spent: the same line still answers it once; Q-8 was.
      expect(AA.overrideFinding(decide('Q-9', NAMED('Q-9')), o), ids).toBeNull();
      expect(AA.overrideFinding(decide('Q-8', NAMED('Q-8')), o)?.decision, ids).toBe('deny');
    }
  });

  // Fix round 1 (tests review M1): the log-mode old-line pass must not take a call whose ids the guard cannot read.
  it('M1: an old line (over 30 min) in approvals.ownerLine log never passes a decide with unreadable ids', () => {
    const now = Date.now();
    const text = 'ja, ta anbefalingene';
    const line = { text, key: 'uuid:u-old', at: now - 31 * 60_000 };
    const range = `${R} decide --apply-recommended --ids 1-3 --by owner --owner-said "${text}"`;
    const f = AA.overrideFinding(range, opts(line as unknown as string, { now, ownerLineMode: 'log' }));
    expect(f?.decision).toBe('deny');
    // With the list printed, the same range on the old line runs with the log-mode note (the pass this guard narrows).
    const listed = AA.overrideFinding(range, opts(line as unknown as string, { now, ownerLineMode: 'log', decideList: () => ({ ids: ['Q-1', 'Q-2', 'Q-3'] }) }));
    expect(listed?.decision ?? 'none').not.toMatch(/deny|ask/);
  });

  // L1: unread ids never pass in the other modes or line states either.
  it('L1: approvals.ownerLine ask keeps the dialog for unread ids; an unmatched or missing line is no pass', () => {
    const text = 'ja, ta anbefalingene';
    const range = (said: string) => `${R} decide --apply-recommended --ids 1-3 --by owner --owner-said "${said}"`;
    expect(AA.overrideFinding(range(text), opts(text, { ownerLineMode: 'ask' }))?.decision).toBe('ask');
    // --owner-said that is not the owner's line: the line still owns the call, so the unread ids are a deny.
    expect(AA.overrideFinding(range('something the owner never wrote'), opts(text))?.decision).toBe('deny');
    // No owner line at all: no line can pass it, so it keeps the one dialog it had before (never a pass).
    expect(AA.overrideFinding(range(text), opts(null))?.decision).toBe('ask');
  });

  const boundFile = () => {
    const file = join(tempDir('apply-paths'), 'answers.json');
    writeFileSync(file, J([{ id: 'Q-8', answer: 'recommended' }]));
    return { file, digest: OB.boundEntries(readFileSync(file), undefined).digest };
  };

  // L2: a Windows backslash path. Only on win32: elsewhere a backslash is no separator, so /tmp/x reads as the
  // relative name \tmp\x, which does not exist there (decide reads it the same way, so null is right off Windows).
  it.skipIf(process.platform !== 'win32')('L2: applyFileIds reads a backslash --apply path to the bound ids (win32)', () => {
    const { file, digest } = boundFile();
    const back = file.replace(/\//g, '\\');
    expect(OC.answerIds({ name: 'decide', args: ['--apply', back, '--digest', digest, '--by', 'owner'] })).toEqual(['q-8']);
  });

  it('L2: applyFileIds reads a relative --apply path to the bound ids', () => {
    const { file, digest } = boundFile();
    const rel = path.relative(process.cwd(), file);
    expect(OC.answerIds({ name: 'decide', args: ['--apply', rel, '--digest', digest, '--by', 'owner'] })).toEqual(['q-8']);
  });

  it('M11 (FIX-APPROVAL-LOCKOUT-1 wiring): a FILE GRANT decide refused on one spent id burns none of its other ids', () => {
    const { o, data } = setup([ASKED, owner(L, 'u-m1')], { 'Q-8': FILE_Q, 'Q-9': FILE_Q });
    // Q-9 is spent first; Q-8 sorts before it, so a key-by-key spend would burn Q-8 before it met Q-9.
    expect(AA.overrideFinding(decide('Q-9', NAMED('Q-9')), o)).toBeNull();
    const before = markers(data);
    expect(before.length).toBe(1);
    expect(AA.overrideFinding(decide('Q-8,Q-9', NAMED('Q-8 and Q-9')), o)?.decision).toBe('deny');
    expect(markers(data)).toEqual(before);
    // Q-8 still has its one pass on this line.
    expect(AA.overrideFinding(decide('Q-8', NAMED('Q-8')), o)).toBeNull();
  });
});
