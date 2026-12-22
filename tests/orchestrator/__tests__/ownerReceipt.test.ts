// OWNER-RECEIPT-1: ownerQuestions.ack receipt. The context hook itself tells the owner that a message sent while the
// session works has come in: one line, a check mark and the local time. The hook's own entry (main) runs in process as
// a library against a temporary project; no process is started. The transcript rows have the shapes of a real session
// log of 22.12 (an owner enqueue row has no content, Claude Code's own rows carry their text); every text is made up.
import { describe, it, expect, afterAll, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const OP = require('../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');

const J = (o: object) => JSON.stringify(o);
const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
const PULSE = 'Look at the board and start what is free';
const NOTE = '<task-notification>a background task ended</task-notification>';
const HANDBACK = '<agent-message from="t">T-1 is done</agent-message>';
const LINE = /^\u2713 \d\d:\d\d$/;

const working = (sec: number) => J({ type: 'assistant', timestamp: ago(sec), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Read', input: {} }] } });
const result = (sec: number) => J({ type: 'user', timestamp: ago(sec), message: { content: [{ type: 'tool_result', content: 'ok' }] } });
const finished = (sec: number) => J({ type: 'assistant', timestamp: ago(sec), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } });
const queueRow = (operation: string, sec: number, content?: string) => J({ type: 'queue-operation', operation, timestamp: ago(sec), content });
const ownerTurn = (text: string, sec: number) => J({ type: 'user', origin: { kind: 'human' }, timestamp: ago(sec), message: { content: [{ type: 'text', text }] } });
/** The session is in a turn, and the owner's message waits in the input queue. */
const midTurn = () => [working(20), queueRow('enqueue', 8), result(2)];

const ENV: Record<string, string> = {
  CONTEXT_WARNING: '',
  CONTEXT_STOP: '',
  CONTEXT_WIND_DOWN: '',
  CONTEXT_STOP_ORCHESTRATOR: '',
  CONTEXT_COMPACT: '',
  CONTEXT_PAUSE: '',
  RAVENSEAT_MANAGED_CLAUDE_MD: '',
  RAVENSEAT_OWNER_ACK: '',
  RAVENSEAT_OWNER_FIRST: '',
};
const saved: Record<string, string | undefined> = {};
let dir = '';
let transcript = '';
let main: (payload: object) => Promise<void>;
let hooks: { message?: unknown };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-receipt-'));
  transcript = path.join(dir, 'fake-session.jsonl');
  const configFile = path.join(dir, 'queue.config.json');
  fs.writeFileSync(configFile, J({ ownerQuestions: { ack: 'receipt' } }));
  fs.writeFileSync(path.join(dir, 'queue.json'), J({ tasks: [] }));
  Object.assign(ENV, {
    QUEUE_ROOT: dir,
    QUEUE_CONFIG: configFile,
    QUEUE_FOLDER: dir,
    RAVENSEAT_CLAUDE_DIR: path.join(dir, 'claude'),
    RAVENSEAT_INSTRUCTIONS_TOP: dir,
  });
  for (const k of [...Object.keys(ENV), 'CONTEXT_WARN_STATE']) saved[k] = process.env[k];
  Object.assign(process.env, ENV);
  (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
  ({ main } = await import('../../../plugin/scripts/orchestrator/hook-context.mjs'));
  hooks = require('../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
});
beforeEach(() => {
  // Each test has its own marks, as each session does.
  process.env.CONTEXT_WARN_STATE = fs.mkdtempSync(path.join(dir, 'marks-'));
  process.env.RAVENSEAT_OWNER_ACK = '';
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  delete (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY;
  fs.rmSync(dir, { recursive: true, force: true });
});

type Answer = { systemMessage?: string; hookSpecificOutput?: { additionalContext?: string } };
/** One hook run on `rows`: its answer ({} when it says nothing). */
async function run(rows: string[] | null, prompt = 'Is it done?', extra: object = {}): Promise<Answer> {
  if (rows) fs.writeFileSync(transcript, `${rows.join('\n')}\n`);
  const write = process.stdout.write;
  let out = '';
  process.stdout.write = ((s: string) => {
    out += s;
    return true;
  }) as typeof process.stdout.write;
  try {
    await main({ session_id: 's1', hook_event_name: 'UserPromptSubmit', transcript_path: transcript, cwd: dir, prompt, ...extra });
  } finally {
    process.stdout.write = write;
  }
  return out ? JSON.parse(out) : {};
}
const contextOf = (a: Answer) => a.hookSpecificOutput?.additionalContext ?? '';
/** No receipt for the owner, and the model is not told there was one. */
function expectNone(a: Answer) {
  expect(a.systemMessage || '').toBe('');
  expect(contextOf(a)).not.toContain('OWNER RECEIPT');
}

describe('OWNER-RECEIPT-1: ownerQuestions.ack receipt', () => {
  it('criterion 1: an owner message in the middle of a turn gives the owner one line, a check mark and the local time', async () => {
    expect((await run(midTurn())).systemMessage).toMatch(LINE);
    expect(OP.receiptLine(new Date(2026, 11, 22, 8, 5).getTime())).toBe('\u2713 08:05');
  });

  it('criterion 2: a cron pulse, an agent report and a task notification give none, also while an owner message waits', async () => {
    for (const text of [PULSE, HANDBACK, NOTE, 'ravenseat pulse-check --until 07:00']) {
      expectNone(await run([working(20), queueRow('enqueue', 8, text), result(2)], text));
      expectNone(await run([working(20), queueRow('enqueue', 9), queueRow('enqueue', 8, text), result(2)], text));
    }
    // The owner's own message in the same queue still gets its receipt.
    expect((await run([working(20), queueRow('enqueue', 9, PULSE), queueRow('enqueue', 8), result(2)])).systemMessage).toMatch(LINE);
  });

  it('criterion 3: an idle session gives none, with the message taken from the queue or its dequeue row not written yet', async () => {
    const text = 'Is it done?';
    expectNone(await run([finished(60), queueRow('enqueue', 1), queueRow('dequeue', 1), ownerTurn(text, 1)], text));
    expectNone(await run([finished(60), queueRow('enqueue', 1)], text));
    expectNone(await run([finished(60)], text));
    // Stopped by the owner in the middle of a tool call, then a new message: that is a turn of its own.
    expectNone(await run([working(60), queueRow('enqueue', 1), queueRow('dequeue', 1), ownerTurn(text, 1)], text));
  });

  it('criterion 4: the model is told once, with the receipt, that code has confirmed the message', async () => {
    const context = contextOf(await run(midTurn()));
    expect(context.split('OWNER RECEIPT')).toHaveLength(2);
    expect(context).toContain('already confirmed');
    expect(context).not.toContain('OWNER ACK');
    expectNone(await run(null)); // the same message again
  });

  it('criterion 5: off, remind and strict answer as before, and the default is off', async () => {
    const NO_BANG = 'Never ask the owner to type a ! command; ask one question naming the change, run it with --by owner --owner-said on yes.';
    for (const [mode, before] of [['off', NO_BANG], ['strict', NO_BANG], ['remind', `${OP.ACK_REMIND_LINE}\n${NO_BANG}`]]) {
      process.env.RAVENSEAT_OWNER_ACK = mode;
      const a = await run(midTurn());
      expect(a.systemMessage || '', mode).toBe('');
      expect(contextOf(a), mode).toBe(before);
    }
    expect(OP.ackMode(undefined)).toBe('off');
    expect(OP.ackMode('receipt')).toBe('receipt');
    expect(OP.ackMode('off', 'receipt')).toBe('receipt');
    expect(require('../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.ownerQuestions.ack).toBe('off');
  });

  it('a track session gives none', async () => {
    expectNone(await run(midTurn(), 'Is it done?', { agent_id: 'a1', agent_type: 'track' }));
  });

  it('two owner messages within a few seconds: one receipt each at most, never two for one message', async () => {
    const both = [working(20), queueRow('enqueue', 8), queueRow('enqueue', 6), result(2)];
    expect((await run(both, 'First')).systemMessage).toMatch(LINE);
    expect((await run(both, 'Second')).systemMessage).toMatch(LINE);
    expectNone(await run(both, 'Second'));
    // Taken out of the queue (delivered, or fetched back into the input field): no message waits.
    expectNone(await run([working(20), queueRow('enqueue', 5), queueRow('remove', 1, 'Third'), result(1)], 'Third'));
    expectNone(await run([working(20), queueRow('enqueue', 4), queueRow('popAll', 1, 'Fourth'), result(1)], 'Fourth'));
  });

  it('failure path: a transcript that is missing or unreadable gives no receipt and no error text', async () => {
    fs.rmSync(transcript, { force: true });
    // main rejects, and the hook process then exits 0 with no output (the last line of hook-context.mjs), as before.
    expectNone(await run(null).catch(() => ({})));
    expectNone(await run(['not json', '{"type":"queue-op']));
    expect(OP.midTurnOwnerMessages(undefined, { prompt: 'x' })).toEqual([]);
  });

  it('failure path: marks that cannot be written give no receipt, and the other context stands', async () => {
    const file = path.join(dir, 'a-file');
    fs.writeFileSync(file, '');
    process.env.CONTEXT_WARN_STATE = file;
    const a = await run(midTurn());
    expectNone(a);
    expect(contextOf(a)).toContain('Never ask the owner to type a !');
  });

  it('failure path: a client without a message to the owner shows nothing, says nothing to the model and does not fail', async () => {
    const real = hooks.message;
    try {
      // Another client's answer has no systemMessage of its own: nothing reaches the owner here.
      hooks.message = () => ({});
      const a = await run(midTurn());
      expectNone(a);
      expect(contextOf(a)).toContain('Never ask the owner to type a !');
    } finally {
      hooks.message = real;
    }
  });
});
