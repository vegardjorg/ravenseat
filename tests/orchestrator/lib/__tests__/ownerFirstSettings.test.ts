// OWNER-FIRST-SETTINGS-1 (owner 16.12): the hidden rows ownerFirst.enabled and ownerQuestions.popup in
// hook-owner-first.mjs ownerFirstDeny. Unit level: a temp project folder and transcript, no process is started.
import { describe, it, expect, afterAll, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { ownerFirstDeny, ownerFirstNote, stepOf, stopWordIn, softNote } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
const OP = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');
const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/hookInput.js');

const J = (o: object) => JSON.stringify(o);
const owner = (at: string, text: string) => J({ type: 'user', origin: { kind: 'human' }, timestamp: at, message: { role: 'user', content: text } });
const said = (at: string, text: string) => J({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }] } });

const POPUP_LINE = 'I asked in chat instead of a popup by default (ownerQuestions.popup off). To change it: ravenseat settings set ownerQuestions.popup on.';
const FIRST_LINE = 'I held queue steps until you get an answer (ownerFirst.enabled on). To change it: ravenseat settings set ownerFirst.enabled off.';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const envBefore = process.env.RAVENSEAT_OWNER_FIRST;
afterEach(() => {
  if (envBefore === undefined) delete process.env.RAVENSEAT_OWNER_FIRST;
  else process.env.RAVENSEAT_OWNER_FIRST = envBefore;
});

/** A project folder with queue.config.json (the given content); withQueue adds the queue.json, transcript an owner message with no answer. */
function project(config: object, { withQueue = true, transcript = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-first-settings-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'queue.config.json'), JSON.stringify(config));
  if (withQueue) {
    fs.mkdirSync(path.join(dir, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
  }
  let tr: string | undefined;
  if (transcript) {
    tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(tr, [said('2026-12-16T10:00:00Z', 'ok'), owner('2026-12-16T10:01:00Z', 'Hvorfor?')].join('\n') + '\n');
  }
  return { dir, tr };
}

const ask = { questions: [{ question: 'Merge now?', header: 'Merge', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false }] };

describe('ownerQuestions.popup (default off): AskUserQuestion in the main session is asked in chat instead', () => {
  it('denied by default, with "Recommend: X" and the default line last; no transcript needed', () => {
    const { dir } = project({}, { transcript: false });
    const d = ownerFirstDeny(HK.read({ cwd: dir, tool_name: 'AskUserQuestion', tool_input: ask }));
    expect(d?.rule).toBe('owner-popup');
    expect(d?.reason).toMatch(/Ask in chat instead/);
    expect(d?.reason).toMatch(/Recommend: X/);
    expect(d?.reason.endsWith(POPUP_LINE)).toBe(true);
  });

  it('review M1: ownerQuestions.mode dialog with popup off is still denied', () => {
    const dialog = project({ ownerQuestions: { mode: 'dialog', popup: false } }, { transcript: false });
    expect(ownerFirstDeny(HK.read({ cwd: dialog.dir, tool_name: 'AskUserQuestion', tool_input: ask }))?.rule).toBe('owner-popup');
    const dflt = project({ ownerQuestions: { mode: 'dialog' } }, { transcript: false });
    expect(ownerFirstDeny(HK.read({ cwd: dflt.dir, tool_name: 'AskUserQuestion', tool_input: ask }))?.rule).toBe('owner-popup');
  });

  it('passes with popup on, with ownerFirst.enabled off, for a subagent and in a project without a queue', () => {
    const on = project({ ownerQuestions: { popup: true } }, { transcript: false });
    expect(ownerFirstDeny(HK.read({ cwd: on.dir, tool_name: 'AskUserQuestion', tool_input: ask }))).toBeNull();
    const firstOff = project({ ownerFirst: { enabled: false } }, { transcript: false });
    expect(ownerFirstDeny(HK.read({ cwd: firstOff.dir, tool_name: 'AskUserQuestion', tool_input: ask }))).toBeNull();
    const off = project({}, { transcript: false });
    expect(ownerFirstDeny(HK.read({ cwd: off.dir, agent_id: 'a1', agent_type: 'ravenseat:track', tool_name: 'AskUserQuestion', tool_input: ask }))).toBeNull();
    // A folder with no queue.config.json above it is no queue project (projectWithQueue finds nothing).
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-first-bare-'));
    dirs.push(bare);
    expect(ownerFirstDeny(HK.read({ cwd: bare, tool_name: 'AskUserQuestion', tool_input: ask }))).toBeNull();
  });

  it('popup "off" written as a string is off; RAVENSEAT_OWNER_FIRST=off does not open the popup', () => {
    const { dir } = project({ ownerQuestions: { popup: 'off' } }, { transcript: false });
    process.env.RAVENSEAT_OWNER_FIRST = 'off';
    expect(ownerFirstDeny(HK.read({ cwd: dir, tool_name: 'AskUserQuestion', tool_input: ask }))?.rule).toBe('owner-popup');
  });
});

describe('ownerFirst.enabled (default on): the queue-step hold', () => {
  // LOCK-GUARD-1 (owner 17.12): only a push waits for the answer.
  const hard = { command: 'git push origin main' };

  it('on: a push is denied with the one next step and the default line last', () => {
    const { dir, tr } = project({});
    const d = ownerFirstDeny(HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: hard }));
    expect(d?.rule).toBe('push');
    expect(d?.reason).toContain(`Waiting owner message (2026-12-16T10:01:00Z): "Hvorfor?"; answer it in text first, then rerun. ${FIRST_LINE}`);
    expect(d?.reason).toMatch(/^OWNER FIRST/);
    expect(d?.reason).toMatch(/The one next step: write the answer to the owner in plain text, then run the step once\./);
    expect(d?.reason.endsWith(FIRST_LINE)).toBe(true);
    expect(OP.OWNER_FIRST_LINE).toBe(FIRST_LINE);
  });

  it('OWNERFIRST-NAME-1: the refusal names the waiting message (time, first 80 characters, secrets redacted)', () => {
    const { dir } = project({}, { transcript: false });
    const tr = path.join(dir, 'named.jsonl');
    const secret = 'fake-' + 'a1'.repeat(15);
    const long = `Stopp køen nå, api_key=${secret} og svar meg først om batchen ` + 'x'.repeat(120);
    fs.writeFileSync(tr, [said('2026-12-17T01:20:00Z', 'ok'), owner('2026-12-17T01:21:00Z', long)].join('\n') + '\n');
    const d = ownerFirstDeny(HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: hard }));
    expect(d?.rule).toBe('push');
    expect(d?.reason).toMatch(/Waiting owner message \(2026-12-17T01:21:00Z\): "Stopp køen nå, api_key=\[REDACTED:[a-z-]+\]/);
    expect(d?.reason).toMatch(/\.\.\."; answer it in text first, then rerun\. /);
    expect(d?.reason).not.toContain(secret);
    expect(d?.reason.endsWith(FIRST_LINE)).toBe(true);
    const excerpt = /Waiting owner message \([^)]*\): "([^"]*)\.\.\."/.exec(d?.reason ?? '')?.[1] ?? '';
    expect(excerpt.length).toBe(80);
  });

  it('off in the file, or RAVENSEAT_OWNER_FIRST=off: the step runs', () => {
    const off = project({ ownerFirst: { enabled: false } });
    expect(ownerFirstDeny(HK.read({ cwd: off.dir, transcript_path: off.tr, tool_name: 'Bash', tool_input: hard }))).toBeNull();
    const env = project({});
    process.env.RAVENSEAT_OWNER_FIRST = 'off';
    expect(ownerFirstDeny(HK.read({ cwd: env.dir, transcript_path: env.tr, tool_name: 'Bash', tool_input: hard }))).toBeNull();
  });

  // OWNER-YES-1 item 3 (FR-99, FR-116): an answer the session wrote earlier in the same turn, after the owner message,
  // lets the step run in that turn; with no text after the owner message it stays held, and the hold says that text in
  // the same message as the call is not readable yet (FR-86), so the step is run again alone.
  it('OWNER-YES-1: answer text earlier in the same turn lets the step run; no text keeps it held', () => {
    const { dir } = project({}, { transcript: false });
    const tr = path.join(dir, 'turn.jsonl');
    const tool = (at: string) => J({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } });
    const queued = (at: string, text: string) =>
      J({ type: 'attachment', timestamp: at, attachment: { type: 'queued_command', humanTurn: true, origin: { kind: 'human' }, prompt: [{ type: 'text', text }], timestamp: at } });
    const enq = (at: string, text: string) => J({ type: 'queue-operation', operation: 'enqueue', timestamp: at, content: text });
    const rm = (at: string, text: string) => J({ type: 'queue-operation', operation: 'remove', timestamp: at, content: text });
    const step = () => ownerFirstDeny(HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: hard }));
    const YES = 'As recommend on 2 questions';
    // The 17.12 shape: the owner's line comes in mid-turn (enqueue, remove, queued_command attachment).
    const base = [said('2026-12-17T01:25:35Z', 'Approve A-1 and B-1?'), enq('2026-12-17T01:25:46Z', YES), tool('2026-12-17T01:25:53Z'), rm('2026-12-17T01:25:54Z', YES), queued('2026-12-17T01:25:46Z', YES)];
    fs.writeFileSync(tr, base.join('\n') + '\n');
    const held = step();
    expect(held?.rule).toBe('push');
    expect(held?.reason).toContain(OP.SAME_MESSAGE_LINE);
    expect(held?.reason.endsWith(FIRST_LINE)).toBe(true);
    // The answer, written in an earlier message of the same turn (now in the transcript): the step runs.
    fs.writeFileSync(tr, [...base, said('2026-12-17T01:25:56Z', 'Got it, approving both.'), tool('2026-12-17T01:25:57Z')].join('\n') + '\n');
    expect(step()).toBeNull();
    // A tool call with no text after the owner message keeps the hold.
    const noText = J({ type: 'assistant', timestamp: '2026-12-17T01:25:56Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } });
    fs.writeFileSync(tr, [...base, noText, tool('2026-12-17T01:25:57Z')].join('\n') + '\n');
    expect(step()?.rule).toBe('push');
    // A queued message still waiting keeps its own reason (end the turn), without the same-message line.
    expect(OP.denyReason({ pending: true, waiting: true, at: 'x', text: 'y' }, 'fill')).not.toContain(OP.SAME_MESSAGE_LINE);
  });

  it('a track start runs with a note, a stop word only adds to the note (LOCK-GUARD-1), and no note with the row off', () => {
    const on = project({});
    const agent = { subagent_type: 'ravenseat:track', prompt: 'x' };
    const p = HK.read({ cwd: on.dir, transcript_path: on.tr, tool_name: 'Agent', tool_input: agent });
    expect(ownerFirstDeny(p)).toBeNull();
    expect(ownerFirstNote(p)).toMatch(/^OWNER FIRST \(note\)/);
    const stop = projectSaying({}, 'Wait a bit with that');
    const s = HK.read({ cwd: stop.dir, transcript_path: stop.tr, tool_name: 'Agent', tool_input: agent });
    expect(ownerFirstDeny(s)).toBeNull();
    expect(ownerFirstNote(s)).toContain('The message holds "wait"');
    const off = project({ ownerFirst: { enabled: 'off' } });
    const q = HK.read({ cwd: off.dir, transcript_path: off.tr, tool_name: 'Agent', tool_input: agent });
    expect(ownerFirstDeny(q)).toBeNull();
    expect(ownerFirstNote(q)).toBeNull();
  });
});

/** A project whose transcript ends with this owner message, unanswered. */
function projectSaying(config: object, text: string) {
  const made = project(config, { transcript: false });
  const tr = path.join(made.dir, 'said.jsonl');
  fs.writeFileSync(tr, [said('2026-12-17T10:00:00Z', 'ok'), owner('2026-12-17T10:01:00Z', text)].join('\n') + '\n');
  return { dir: made.dir, tr };
}

// OWNER-FIRST-SOFT-1 (owner 17.12, design B): only what the owner's message can change waits for the answer.
describe('OWNER-FIRST-SOFT-1: routine steps run with a note, owner-affecting steps and stop words hold', () => {
  const bash = (pr: { dir: string; tr: string }, command: string) => HK.read({ cwd: pr.dir, transcript_path: pr.tr, tool_name: 'Bash', tool_input: { command } });
  const ROUTINE = [
    'ravenseat receive A-1 --scratchpad s',
    'ravenseat merge A-1',
    'ravenseat merge --resume',
    'ravenseat fill --scratchpad s',
    'ravenseat pulse-check --agent',
    'ravenseat wiring A-1',
    'ravenseat review-item A-1',
  ];

  it.each(ROUTINE)('acceptance 1, 2, 5: %j runs while the owner waits, with the note to answer first', (command) => {
    const pr = projectSaying({}, 'Hvorfor kjører bare én oppgave?');
    const p = bash(pr, command);
    expect(ownerFirstDeny(p)).toBeNull();
    const note = ownerFirstNote(p);
    expect(note).toMatch(/^OWNER FIRST \(note\): the owner wrote at 2026-12-17T10:01:00Z/);
    expect(note).toContain('answer the owner first in this message');
    expect(note).toContain('Hvorfor kjører bare én oppgave?');
  });

  it('acceptance 2, 5: starting a track, a reviewer or triage runs with the note; another agent gets none', () => {
    const pr = projectSaying({}, 'Hva skjer nå?');
    for (const subagent_type of ['ravenseat:track', 'ravenseat:reviewer-gap', 'triage']) {
      const p = HK.read({ cwd: pr.dir, transcript_path: pr.tr, tool_name: 'Agent', tool_input: { subagent_type } });
      expect(ownerFirstDeny(p), subagent_type).toBeNull();
      expect(ownerFirstNote(p), subagent_type).toContain(`Starting ${subagent_type} runs`);
    }
    const other = HK.read({ cwd: pr.dir, transcript_path: pr.tr, tool_name: 'Agent', tool_input: { subagent_type: 'Explore' } });
    expect(ownerFirstDeny(other)).toBeNull();
    expect(ownerFirstNote(other)).toBeNull();
  });

  it.each([['git push origin main'], ['git push']])('LOCK-GUARD-1: %j (a push) still waits for the answer', (command) => {
    const pr = projectSaying({}, 'Hvorfor?');
    const d = ownerFirstDeny(bash(pr, command));
    expect(d?.rule).toBe('push');
    expect(d?.reason).toMatch(/^OWNER FIRST: the owner wrote at/);
    expect(d?.reason.endsWith(FIRST_LINE)).toBe(true);
  });

  it.each([
    'ravenseat resolve Q-1 --by owner',
    'ravenseat approve A-1',
    'ravenseat decide Q-1 yes',
    'ravenseat add --file f.json',
    'ravenseat cancel A-1',
    'ravenseat park A-1',
    'ravenseat set A-1 prio 1',
    'ravenseat settings set ownerFirst.enabled off',
    'ravenseat settings unset ownerFirst.enabled',
    'ravenseat settings reset',
  ])('LOCK-GUARD-1: the owner step %j runs with the note, never held to the next turn', (command) => {
    const pr = projectSaying({}, 'Hvorfor?');
    const p = bash(pr, command);
    expect(ownerFirstDeny(p)).toBeNull();
    expect(ownerFirstNote(p)).toMatch(/^OWNER FIRST \(note\): the owner wrote at/);
  });

  it.each(['Stop the queue', 'stop', 'hold', 'wait a moment', 'Wait', 'hold the merge', 'OK, stop.'])(
    'LOCK-GUARD-1: the owner message %j gives a note on every non-push step, never a hold; a push is held',
    (text) => {
      const pr = projectSaying({}, text);
      for (const command of [...ROUTINE, 'ravenseat approve A-1']) {
        const p = bash(pr, command);
        expect(ownerFirstDeny(p), command).toBeNull();
        expect(ownerFirstNote(p), command).toMatch(/The message holds "[^"]+": read the whole message and judge/);
      }
      const agent = HK.read({ cwd: pr.dir, transcript_path: pr.tr, tool_name: 'Agent', tool_input: { subagent_type: 'ravenseat:track' } });
      expect(ownerFirstDeny(agent)).toBeNull();
      expect(ownerFirstNote(agent)).toContain('The message holds "');
      expect(ownerFirstDeny(bash(pr, 'git push origin main'))?.reason).toMatch(/^OWNER FIRST \(stop word "[^"]+"\)/);
    },
  );

  it('stop words are whole words; reads stay free; an answered message gives no note', () => {
    for (const t of ['threshold', 'venter du?', 'avoid waiting', 'holdning']) expect(stopWordIn(t), t).toBeNull();
    expect(stopWordIn('OK, but WAIT with the merge')).toBe('wait');
    const pr = projectSaying({}, 'Stop');
    expect(ownerFirstDeny(bash(pr, 'ravenseat show A-1'))).toBeNull();
    expect(ownerFirstDeny(bash(pr, 'git status'))).toBeNull();
    fs.appendFileSync(pr.tr, said('2026-12-17T10:02:00Z', 'Stopped.') + '\n');
    const p = bash(pr, 'ravenseat fill');
    expect(ownerFirstDeny(p)).toBeNull();
    expect(ownerFirstNote(p)).toBeNull();
  });

  it('review M1 (LOCK-GUARD-1): with ownerQuestions.ack strict the receipt reminder is a note once, never a deny', () => {
    const pr = projectSaying({ ownerQuestions: { ack: 'strict' } }, `Kvittering ${Date.now()}`);
    const p1 = bash(pr, 'ravenseat fill');
    expect(ownerFirstDeny(p1)).toBeNull();
    expect(ownerFirstNote(p1)).toContain('OWNER ACK (note, this call runs)');
    const again = bash(pr, 'ravenseat fill');
    expect(ownerFirstDeny(again)).toBeNull();
    expect(ownerFirstNote(again)).toMatch(/^OWNER FIRST \(note\)/);
  });

  it('review M2: a message still queued holds every step with a stop word, and lets a routine step run with the note without one', () => {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const queuedProject = (text: string) => {
      const made = project({}, { transcript: false });
      const tr = path.join(made.dir, 'queued.jsonl');
      fs.writeFileSync(tr, [said(ago(3), 'ok'), J({ type: 'queue-operation', operation: 'enqueue', timestamp: ago(1), content: text })].join('\n') + '\n');
      return { dir: made.dir, tr };
    };
    const calm = queuedProject('Hvordan går det?');
    const p = bash(calm, 'ravenseat fill');
    expect(ownerFirstDeny(p)).toBeNull();
    expect(ownerFirstNote(p)).toMatch(/^OWNER FIRST \(note\): a queued owner message waits to be read \("Hvordan går det\?"\)/);
    // LOCK-GUARD-1: approve runs with the note; a stop word in a queued message is a note too.
    expect(ownerFirstDeny(bash(calm, 'ravenseat approve A-1'))).toBeNull();
    const stop = queuedProject('Wait, do not merge');
    for (const command of [...ROUTINE, 'ravenseat approve A-1']) {
      const q = bash(stop, command);
      expect(ownerFirstDeny(q), command).toBeNull();
      expect(ownerFirstNote(q), command).toContain('The message holds "wait"');
    }
  });

  it('stepOf: hard, routine and no step', () => {
    // LOCK-GUARD-1: only a push is hard.
    expect(stepOf('ravenseat approve A', OP.isQueueStep)).toEqual({ name: 'approve', hard: false });
    expect(stepOf('node scripts/orchestrator/ravenseat.mjs resolve Q', OP.isQueueStep)).toEqual({ name: 'resolve', hard: false });
    expect(stepOf('git push origin main', OP.isQueueStep)).toEqual({ name: 'push', hard: true });
    expect(stepOf('ravenseat merge --resume', OP.isQueueStep)).toEqual({ name: 'merge', hard: false });
    expect(stepOf('ravenseat pulse-check --agent', OP.isQueueStep)).toEqual({ name: 'pulse-check', hard: false });
    // PULSE-SELF-1: the orchestrator pulse starts fixes too; its other subcommands are no step.
    expect(stepOf('ravenseat orchestrator  pulse --session "a"', OP.isQueueStep)).toEqual({ name: 'orchestrator pulse', hard: false });
    for (const flags of ['--session "a b"', "--host 'claude' --session a", '--session=a', '--json'])
      expect(stepOf(`ravenseat orchestrator ${flags} pulse`, OP.isQueueStep), flags).toEqual({ name: 'orchestrator pulse', hard: false });
    for (const rest of ['programs', '--session pulse programs', '--session "a" stop', 'programs pulse'])
      expect(stepOf(`ravenseat orchestrator ${rest}`, OP.isQueueStep), rest).toBeNull();
    expect(stepOf('ravenseat settings show', OP.isQueueStep)).toBeNull();
    expect(stepOf('ravenseat edit A --add-files x', OP.isQueueStep)).toBeNull();
    expect(stepOf('git status', OP.isQueueStep)).toBeNull();
  });

  it('PUSH-FRICTION-1 (P0-3): ravenseat push-check is a read, not a push; git push still holds', () => {
    expect(stepOf('ravenseat push-check', OP.isQueueStep)).toBeNull();
    expect(stepOf('ravenseat push-check --json', OP.isQueueStep)).toBeNull();
    expect(stepOf('ravenseat push', OP.isQueueStep)).toBeNull(); // no such command
    expect(stepOf('ravenseat add-files x', OP.isQueueStep)).toBeNull();
    expect(stepOf('git push origin main', OP.isQueueStep)).toEqual({ name: 'push', hard: true });
    // LOCK-GUARD-1: the owner-affecting steps run with a note (hard: false); only git push holds.
    expect(stepOf('ravenseat cancel T-1 --by owner', OP.isQueueStep)).toEqual({ name: 'cancel', hard: false });
    expect(stepOf('ravenseat settings set x y', OP.isQueueStep)).toEqual({ name: 'settings set', hard: false });  });

  it('PUSH-FRICTION-1: no new language words (owner 17.12): the stop list is as before', () => {
    for (const t of ['ikke kjør', 'avbryt', 'stans', 'ikke push']) expect(stopWordIn(t), t).toBeNull();
  });

  it('LANG-WORDS-2: the stop word is a minimal English set (stop, wait, hold); other words and languages are the model\'s read', () => {
    for (const t of ['stop', 'Wait!', 'hold it']) expect(stopWordIn(t), t).toMatch(/^(stop|wait|hold)$/);
    for (const t of ['Stopp køen', 'Vent', 'ikke start flere', 'Køen er stoppet', 'pause the queue', "don't start X", 'stopped', 'waiting'])
      expect(stopWordIn(t), t).toBeNull();
    // The soft note tells the model to read a stop or wait in any language, with or without a stop word hit.
    for (const text of ['Vent litt', 'how is it going'])
      for (const waiting of [true, false])
        expect(softNote({ pending: true, waiting, at: 'x', text }, 'fill')).toContain(
          "If the owner's message asks to stop or wait, in any language, hold further queue steps and answer first.",
        );
  });

  it('PUSH-FRICTION-1: softNote tells the model not to answer twice (SAME_MESSAGE_LINE) when the message was read', () => {
    const read = softNote({ pending: true, waiting: false, at: 'x', text: 'how is it going' }, 'fill');
    expect(read.endsWith(OP.SAME_MESSAGE_LINE)).toBe(true);
    const queued = softNote({ pending: true, waiting: true, at: 'x', text: 'how is it going' }, 'fill');
    expect(queued).not.toContain(OP.SAME_MESSAGE_LINE);
  });

  it('softNote redacts secrets and says when the message is still queued', () => {
    const secret = 'fake-' + 'b2'.repeat(15);
    const n = softNote({ pending: true, waiting: true, at: 'x', text: `api_key=${secret}` }, 'fill');
    expect(n).not.toContain(secret);
    expect(n).toContain('a queued owner message waits to be read');
  });
});
