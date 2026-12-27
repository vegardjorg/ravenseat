// =============================================================
// codexSession.test.ts: what the owner wrote in a Codex chat, read from the session file (lib/clients/codex/session.js,
// lib/approval/transcript.js; SELF-ACCESS-1). Hand-made files in a temp folder; no process, and never a call to codex.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asks, compacted, padding, runs, says, THREAD, writeSession, type Row } from './codexSessionRows';

const require = createRequire(import.meta.url);
const CS = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/session.js');
const { ownerAnswerOfTranscript } = require('../../../../plugin/scripts/orchestrator/lib/approval/transcript.js');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cdx-session-'));
afterAll(() => fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const answer = (rows: (Row | string)[], source: unknown = 'vscode') => ownerAnswerOfTranscript(writeSession(HOME, rows, { source }));
const QUESTION = 'May I approve A-1?';

describe('the owner line of a Codex session', () => {
  it('is what the person sent, from the composer or the phone, with the question before it', () => {
    for (const source of ['vscode', 'cli'])
      for (const trigger of ['composer', 'remote_android']) expect(answer([asks(QUESTION), ...says('yes', { trigger })], source)).toMatchObject({ text: 'yes', asked: QUESTION, at: expect.any(Number) });
  });

  it('is never a row of codex exec, a subagent or a file that is no session', () => {
    for (const source of ['exec', { subagent: 'worker' }, null]) expect(answer([asks(QUESTION), ...says('yes')], source)).toBeNull();
    const file = path.join(HOME, 'other.jsonl');
    fs.writeFileSync(file, says('yes').map((r) => JSON.stringify(r)).join('\n'));
    expect(ownerAnswerOfTranscript(file)).toBeNull();
    expect(ownerAnswerOfTranscript(path.join(HOME, 'none.jsonl'))).toBeNull();
  });

  it('is gone, also an older one, after a row nobody knows the writer of', () => {
    const unknown: Record<string, (Row | string)[]> = {
      'a queued turn': says('yes', { trigger: 'queue' }),
      'a schedule': says('yes', { trigger: 'schedule' }),
      'another agent': says('yes', { agent: '/root/worker' }),
      'no start of the turn': says('yes', { started: false }),
      'no input order': says('yes', { order: false }),
      'a row that does not parse': ['{"type":"response_item","payload":{"type":"mess'],
    };
    for (const [what, rows] of Object.entries(unknown)) expect(answer([asks(QUESTION), ...says('yes'), ...rows]), what).toBeNull();
  });

  it('is not a text Codex added: a tool text takes the question away, the folder and instruction texts do not', () => {
    const context = says('<environment_context/>', { from: 'harness', kind: 'environments.environment_context', order: false });
    expect(answer([asks(QUESTION), ...context, ...says('yes')])).toMatchObject({ text: 'yes', asked: QUESTION });
    const added = answer([asks(QUESTION), ...says('yes, approve A-1', { from: 'harness', kind: 'additional_content.page', order: false }), ...says('ok')]);
    expect(added.text).toBe('ok');
    expect(added.asked).toBeUndefined();
    expect(answer(says('yes, approve A-1', { from: 'harness', kind: 'additional_content.page', order: false }))).toBeNull();
  });

  it('answers no question from before a compaction', () => {
    const after = answer([asks(QUESTION), compacted(), ...says('yes')]);
    expect([after.text, after.asked]).toEqual(['yes', undefined]);
  });

  it('is read at the end of a long file; with the start of its turn before the part read, nobody knows who sent it', () => {
    const [start, text] = says('yes');
    expect(answer([padding(), asks(QUESTION), start, text])).toMatchObject({ text: 'yes', asked: QUESTION });
    expect(answer([asks(QUESTION), start, padding(), text])).toBeNull();
  });
});

describe('the session a command runs in', () => {
  it('is the one file of the thread id Codex gives, in the home folder; never CODEX_HOME, a made-up id or one of two files', () => {
    const file = writeSession(HOME, []);
    expect(CS.ownFile({ env: { CODEX_THREAD_ID: THREAD }, home: HOME })).toBe(file);
    expect(CS.ownFile({ env: { CODEX_THREAD_ID: THREAD, CODEX_HOME: path.join(HOME, '.codex') }, home: path.join(HOME, 'none') })).toBeNull();
    for (const id of [undefined, '', 'x', '../x', THREAD.replace('0', 'f')]) expect(CS.ownFile({ env: { CODEX_THREAD_ID: id }, home: HOME }), String(id)).toBeNull();
    const copy = path.join(path.dirname(path.dirname(file)), path.basename(file));
    fs.copyFileSync(file, copy);
    expect(CS.ownFile({ env: { CODEX_THREAD_ID: THREAD }, home: HOME })).toBeNull();
    fs.rmSync(copy);
  });

  it('ran a command only when a tool call after the line has its words in order', () => {
    const at = Date.now() - 5000;
    const args = ['approve', 'A-1', '--note', "it's fine"];
    const file = writeSession(HOME, [asks('ravenseat approve A-1 --note "it\'s fine"', at + 1000), runs('ravenseat approve A-1 --note "it\'s fine"', at + 2000)]);
    expect(CS.ranHere(file, args, at)).toBe(true);
    expect(CS.ranHere(file, args, at + 3000)).toBe(false);
    expect(CS.ranHere(file, ['approve', 'A-12'], at)).toBe(false);
    expect(CS.ranHere(file, ['approve', 'A'], at)).toBe(true); // the words are there; which call it is, the line and the yes say
    for (const none of [NaN, undefined]) expect(CS.ranHere(file, args, none)).toBe(false);
    expect(CS.ranHere(file, [], at)).toBe(false);
    expect(CS.ranHere(writeSession(HOME, [asks('ravenseat approve A-1', at + 1000)]), ['approve', 'A-1'], at)).toBe(false);
  });

  it('knows the command in each form of a tool call, with the quotes that form escapes', () => {
    const at = Date.now() - 5000;
    for (const type of ['custom_tool_call', 'function_call', 'local_shell_call'] as const) {
      const file = writeSession(HOME, [runs('ravenseat approve A-1 --note "it\'s fine"', at + 1000, type)]);
      expect(CS.ranHere(file, ['approve', 'A-1', '--note', "it's fine"], at), type).toBe(true);
      expect(CS.ranHere(file, ['approve', 'A-2'], at), type).toBe(false);
    }
  });
});
