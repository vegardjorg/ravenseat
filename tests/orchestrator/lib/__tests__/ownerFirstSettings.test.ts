// OWNER-FIRST-SETTINGS-1 (owner 16.12): the hidden rows ownerFirst.enabled and ownerQuestions.popup in
// hook-owner-first.mjs ownerFirstDeny. Unit level: a temp project folder and transcript, no process is started.
import { describe, it, expect, afterAll, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { ownerFirstDeny } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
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
  const fill = { command: 'ravenseat fill --scratchpad s' };

  it('on: a queue step is denied with the one next step and the default line last', () => {
    const { dir, tr } = project({});
    const d = ownerFirstDeny(HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: fill }));
    expect(d?.rule).toBe('fill');
    const base = OP.denyReason(OP.ownerPending(fs.readFileSync(tr as string, 'utf8')), OP.isQueueStep(fill.command));
    expect(d?.reason).toBe(`${base.slice(0, -FIRST_LINE.length)}Waiting owner message (2026-12-16T10:01:00Z): "Hvorfor?"; answer it in text first, then rerun. ${FIRST_LINE}`);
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
    const d = ownerFirstDeny(HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: fill }));
    expect(d?.rule).toBe('fill');
    expect(d?.reason).toMatch(/Waiting owner message \(2026-12-17T01:21:00Z\): "Stopp køen nå, api_key=\[REDACTED:[a-z-]+\]/);
    expect(d?.reason).toMatch(/\.\.\."; answer it in text first, then rerun\. /);
    expect(d?.reason).not.toContain(secret);
    expect(d?.reason.endsWith(FIRST_LINE)).toBe(true);
    const excerpt = /Waiting owner message \([^)]*\): "([^"]*)\.\.\."/.exec(d?.reason ?? '')?.[1] ?? '';
    expect(excerpt.length).toBe(80);
  });

  it('off in the file, or RAVENSEAT_OWNER_FIRST=off: the step runs', () => {
    const off = project({ ownerFirst: { enabled: false } });
    expect(ownerFirstDeny(HK.read({ cwd: off.dir, transcript_path: off.tr, tool_name: 'Bash', tool_input: fill }))).toBeNull();
    const env = project({});
    process.env.RAVENSEAT_OWNER_FIRST = 'off';
    expect(ownerFirstDeny(HK.read({ cwd: env.dir, transcript_path: env.tr, tool_name: 'Bash', tool_input: fill }))).toBeNull();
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
    const step = () => ownerFirstDeny(HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: fill }));
    const YES = 'As recommend on 2 questions';
    // The 17.12 shape: the owner's line comes in mid-turn (enqueue, remove, queued_command attachment).
    const base = [said('2026-12-17T01:25:35Z', 'Approve A-1 and B-1?'), enq('2026-12-17T01:25:46Z', YES), tool('2026-12-17T01:25:53Z'), rm('2026-12-17T01:25:54Z', YES), queued('2026-12-17T01:25:46Z', YES)];
    fs.writeFileSync(tr, base.join('\n') + '\n');
    const held = step();
    expect(held?.rule).toBe('fill');
    expect(held?.reason).toContain(OP.SAME_MESSAGE_LINE);
    expect(held?.reason.endsWith(FIRST_LINE)).toBe(true);
    // The answer, written in an earlier message of the same turn (now in the transcript): the step runs.
    fs.writeFileSync(tr, [...base, said('2026-12-17T01:25:56Z', 'Got it, approving both.'), tool('2026-12-17T01:25:57Z')].join('\n') + '\n');
    expect(step()).toBeNull();
    // A tool call with no text after the owner message keeps the hold.
    const noText = J({ type: 'assistant', timestamp: '2026-12-17T01:25:56Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } });
    fs.writeFileSync(tr, [...base, noText, tool('2026-12-17T01:25:57Z')].join('\n') + '\n');
    expect(step()?.rule).toBe('fill');
    // A queued message still waiting keeps its own reason (end the turn), without the same-message line.
    expect(OP.denyReason({ pending: true, waiting: true, at: 'x', text: 'y' }, 'fill')).not.toContain(OP.SAME_MESSAGE_LINE);
  });

  it('a track start is held the same way, and passes with the row off', () => {
    const on = project({});
    const agent = { subagent_type: 'ravenseat:track', prompt: 'x' };
    expect(ownerFirstDeny(HK.read({ cwd: on.dir, transcript_path: on.tr, tool_name: 'Agent', tool_input: agent }))?.reason.endsWith(FIRST_LINE)).toBe(true);
    const off = project({ ownerFirst: { enabled: 'off' } });
    expect(ownerFirstDeny(HK.read({ cwd: off.dir, transcript_path: off.tr, tool_name: 'Agent', tool_input: agent }))).toBeNull();
  });
});
