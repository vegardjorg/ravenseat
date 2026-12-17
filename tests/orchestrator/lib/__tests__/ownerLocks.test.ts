// =============================================================
// ownerLocks.test.ts: owner messages never lock the queue (LOCK-GUARD-1, owner 17.12: "Its not a bank, its git,
// rollback a click away").
//
// Why: an owner message held every queue step to the next tick, a dotted question id could not be answered from the
// phone, and --owner-said refusals cost turns. This file replays owner answers the way they are typed on a phone
// against the owner-gated calls (lib/approvalAsk.js overrideFinding), checks that no step after an owner message is held
// to the next turn (hook-owner-first.mjs ownerFirstDeny), and pins the one owner-approved refusal left: an owner line
// over 30 minutes old (owner 17.12 freshness rule). Unit level: temp folders and transcripts, no process is started.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

describe('acceptance 2: answers typed on a phone pass', () => {
  const card = 'OWNER-LINE-LLM-1.plateau2';
  const resolve = (said: string | null) => `${R} resolve ${card} --choice 1 --by owner${said == null ? '' : ` --owner-said "${said}"`}`;

  it('a bare yes to the one question asked, with and without --owner-said', () => {
    const rows = [assistant(`Plateau card ${card}: run one more round?`), owner('Yes', 'u-1')];
    passes(resolve('Yes'), wired(rows));
    passes(resolve(null), wired(rows));
  });

  it.each([`${card} yes`, 'OWNER-LINE-LLM-1 plateau2 yes', 'OWNER-LINE-LLM-1 yes'])('a dotted id, its space form or the base id: %j', (said) => {
    passes(resolve(said), wired([owner(said, 'u-1')]));
  });

  it.each([`"${card} yes`, `“${card} yes`, `'${card} yes`])('a leading straight or curly quote mark: %j', (said) => {
    passes(resolve(`${card} yes`), wired([owner(said, 'u-1')]));
  });

  it('a mid-turn message (a queued_command attachment) answers the call it names', () => {
    passes(`${R} approve T-1 --by owner --owner-said "approve T-1"`, wired([assistant('Merging A-1.', 3), queued('approve T-1', 'u-q', 1)]));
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
    expect(ownerFirstDeny(bash(pr, `${R} push`))?.rule).toBe('push');
  });
});
