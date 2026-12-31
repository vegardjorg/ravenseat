// =============================================================
// guardLogHooks-e2e.test.ts (GUARD-LOG-2): one smoke test per hook. hook-prompt-shape.mjs, hook-owner-first.mjs and
// hook-track-end.mjs, run as their own process, each write one guard-deny row to the time log (lib/guardLog.js) when
// they deny or block, with the guard, the rule word and never the command. hook-dialog-alert.mjs and its waiter read a
// real session log here too. The row builders are unit tested in
// tests/orchestrator/lib/__tests__/guardLogHooks.test.ts.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';
import { seedQueue, type SeedTask } from './helpers/seedQueue';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '../../../plugin/scripts/orchestrator');
const made: string[] = [];
afterAll(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const DATA = (dir: string) => path.join(dir, 'scripts', '.queue');

/** A queue project in a temp folder: queue.config.json and a queue.json (seedQueue) in the default data folder. */
function project(config: object = {}, tasks: SeedTask[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-log-2-'));
  made.push(dir);
  fs.writeFileSync(path.join(dir, 'queue.config.json'), JSON.stringify(config));
  seedQueue(DATA(dir), { tasks });
  return dir;
}

/** Runs one hook with the payload; the time log is the project's own times.jsonl. */
function run(file: string, dir: string, payload: object, extra: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [path.join(ORCH, file)], {
    cwd: dir,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 30_000,
    env: cleanEnv({
      TRACK_END_STATE: undefined,
      QUEUE_ROOT: dir,
      QUEUE_CONFIG: path.join(dir, 'queue.config.json'),
      QUEUE_FOLDER: DATA(dir),
      QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'),
      ...extra,
    }),
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

const rows = (dir: string) => {
  const f = path.join(dir, 'times.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.wave === 'guard');
};

const J = (o: object) => JSON.stringify(o);

/** FRICTION-FLOW-1: the hook's own reading of the session log (openNow, readFrom) and the waiter, as real processes. */
describe('hook-dialog-alert: a wait is read from the real session log', () => {
  it('saves the open call and the log size, stays open while the log is gone, and ends at the result', () => {
    const dir = project({}, [{ id: 'T-1', title: 't', domain: 'd', class: 'K', mission: 'm', status: 'running' }]);
    const log = path.join(dir, 's.jsonl');
    const line = (o: object) => `${J({ timestamp: new Date().toISOString(), ...o })}\n`;
    const asked = line({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'c1', name: 'Bash', input: {} }] } });
    fs.writeFileSync(log, asked);
    const waits = path.join(DATA(dir), 'dialog-waits');
    fs.mkdirSync(waits, { recursive: true });
    const lock = path.join(waits, '.waiter.lock');
    fs.writeFileSync(lock, String(process.pid)); // a live waiter: the hook starts none of its own
    run('hook-dialog-alert.mjs', dir, { hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 's', transcript_path: log, cwd: dir });
    fs.rmSync(lock);
    const open = () => fs.readdirSync(waits).filter((n) => n.endsWith('.json'));
    expect(open()).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(waits, open()[0]), 'utf8'))).toMatchObject({ watch: log, calls: ['c1'], message: 'm1', from: Buffer.byteLength(asked), alertedAt: null });

    const ended = () => {
      const f = path.join(dir, 'times.jsonl');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('"dialog-wait"')).map((l) => JSON.parse(l)) : [];
    };
    const waiter = () => {
      const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-dialog-alert.mjs'), '--wait'], {
        cwd: dir, encoding: 'utf8', timeout: 30_000, windowsHide: true,
        env: cleanEnv({ QUEUE_ROOT: dir, QUEUE_CONFIG: path.join(dir, 'queue.config.json'), QUEUE_FOLDER: DATA(dir), QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'), DIALOG_WAITER_MAX_MS: '1500' }),
      });
      expect(r.status, r.stderr).toBe(0);
      fs.rmSync(lock, { force: true });
    };
    fs.rmSync(log);
    waiter();
    expect(open()).toHaveLength(1);
    expect(ended()).toEqual([]);

    fs.writeFileSync(log, asked + line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'ok' }] } }));
    waiter();
    expect(open()).toEqual([]);
    expect(ended()).toEqual([expect.objectContaining({ kind: 'permission_prompt', who: 'main', alerted: false })]);
  }, 60_000);
});

describe('GUARD-LOG-2: the hooks write a guard row', () => {
  it('hook-prompt-shape: a command substitution is denied and logged with its kind, not the command', () => {
    const dir = project();
    const command = 'echo $(date) fake-secret-value';
    const out = run('hook-prompt-shape.mjs', dir, { tool_name: 'Bash', tool_input: { command } });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe('deny');
    const got = rows(dir);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ event: 'guard-deny', guard: 'prompt-shape', rule: 'command-substitution', agent_type: 'main' });
    expect(JSON.stringify(got[0])).not.toContain('fake-secret-value');
    // A plain line writes nothing.
    expect(run('hook-prompt-shape.mjs', dir, { tool_name: 'Bash', tool_input: { command: 'git status' } })).toBe('');
    expect(rows(dir)).toHaveLength(1);
  });

  // LOCK-GUARD-1 (owner 17.12): a track start runs with a note; only a push waits, and that deny is logged.
  it('hook-owner-first: a push while the owner says wait is denied and logged with the step; a track start runs with a note', () => {
    const dir = project();
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(
      tr,
      [
        J({ type: 'assistant', timestamp: '2026-12-14T10:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
        J({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-14T10:01:00Z', message: { role: 'user', content: 'Vent litt?' } }),
      ].join('\n') + '\n',
    );
    const start = run('hook-owner-first.mjs', dir, { cwd: dir, transcript_path: tr, tool_name: 'Agent', tool_input: { subagent_type: 'ravenseat:track' } });
    expect(JSON.parse(start).hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(JSON.parse(start).hookSpecificOutput.additionalContext).toMatch(/^OWNER FIRST \(note\)/);
    expect(rows(dir)).toEqual([]);
    const out = run('hook-owner-first.mjs', dir, { cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'git push origin main' } });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(rows(dir)).toEqual([expect.objectContaining({ event: 'guard-deny', guard: 'owner-first', rule: 'push', agent_type: 'main', track: null })]);
  });

  // OWNER-FIRST-SOFT-1 (review H1): the push guard's Bash path passes the owner-first note on as additionalContext. The
  // WIRE line is in hook-push-guard.mjs now, so this runs always: it skipped itself on the guard's source text, and a
  // refactor that dropped the call would have turned the regression test off instead of red (TEST-HYGIENE-BUGS-1).
  it('hook-push-guard: a routine fill while the owner waits runs with the OWNER FIRST note', () => {
    const dir = project();
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(
      tr,
      [
        J({ type: 'assistant', timestamp: '2026-12-14T10:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
        J({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-14T10:01:00Z', message: { role: 'user', content: 'Hvorfor bare en?' } }),
      ].join('\n') + '\n',
    );
    const out = run('hook-push-guard.mjs', dir, { cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'ravenseat fill --scratchpad s' } });
    const h = JSON.parse(out).hookSpecificOutput;
    expect(h.permissionDecision).not.toBe('deny');
    expect(h.additionalContext).toMatch(/^OWNER FIRST \(note\)/);
  });

  it('hook-track-end: an empty track is blocked and logged with the task', () => {
    const dir = project({ baseBranch: 'trunk' });
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', env: cleanEnv() }).trim();
    git('init', '-q', '-b', 'trunk');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'start');
    const start = git('rev-parse', 'HEAD');
    git('branch', 'queue/T-EMPTY');
    seedQueue(DATA(dir), { tasks: [{ id: 'T-EMPTY', title: 'An empty track', domain: 'core', class: 'K', mission: 'm', branch: 'queue/T-EMPTY', head_start: start }] });
    const tp = path.join(dir, 'agent-b1.jsonl');
    fs.writeFileSync(tp, J({ type: 'user', message: { content: 'The mission is in C:\\x\\prompt-T-EMPTY.md' } }) + '\n');
    const payload = { hook_event_name: 'SubagentStop', agent_type: 'track', agent_id: 'b1', agent_transcript_path: tp, last_assistant_message: 'Done.' };
    const out = run('hook-track-end.mjs', dir, payload, { QUEUE_GIT: repo, TRACK_END_STATE: path.join(dir, 'end') });
    expect(JSON.parse(out).decision).toBe('block');
    expect(rows(dir)).toEqual([
      expect.objectContaining({ event: 'guard-deny', guard: 'track-end', rule: 'no-commit-no-result', agent_type: 'track', agent_id: 'b1', track: 'T-EMPTY' }),
    ]);
  });
});

// OWNER-RECEIPT-1: ownerQuestions.ack receipt. The context hook itself tells the owner that a message sent while the
// session works has come in: one line, a check mark and the local time. The hook's own entry (main) runs in process as
// a library against a temporary project; no process is started. The transcript rows have the shapes of a real session
// log of 22.12 (an owner enqueue row has no content, Claude Code's own rows carry their text); every text is made up.
describe('OWNER-RECEIPT-1: ownerQuestions.ack receipt', () => {
  const OP = require('../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');
  const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
  const PULSE = 'Look at the board and start what is free';
  const NOTE = '<task-notification>a background task ended</task-notification>';
  const HANDBACK = '<agent-message from="t">T-1 is done</agent-message>';
  const LINE = /^\u2713 Message received \d\d:\d\d$/;
  const NO_BANG = 'Never ask the owner to type a ! command; ask one question naming the change, run it with --by owner --owner-said on yes.';

  const working = (sec: number) => J({ type: 'assistant', timestamp: ago(sec), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Read', input: {} }] } });
  const result = (sec: number) => J({ type: 'user', timestamp: ago(sec), message: { content: [{ type: 'tool_result', content: 'ok' }] } });
  const finished = (sec: number) => J({ type: 'assistant', timestamp: ago(sec), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } });
  const queueRow = (operation: string, sec: number, content?: string) => J({ type: 'queue-operation', operation, timestamp: ago(sec), content });
  const ownerTurn = (text: string, sec: number) => J({ type: 'user', origin: { kind: 'human' }, timestamp: ago(sec), message: { content: [{ type: 'text', text }] } });
  /** The session is in a turn, and the owner's message waits in the input queue. */
  const midTurn = () => [working(20), queueRow('enqueue', 8), result(2)];

  const saved: Record<string, string | undefined> = {};
  let dir = '';
  let transcript = '';
  let main: (payload: object) => Promise<void>;
  let hooks: { message?: unknown };

  beforeAll(async () => {
    dir = project({ ownerQuestions: { ack: 'receipt' } });
    transcript = path.join(dir, 'fake-session.jsonl');
    const env: Record<string, string> = {
      QUEUE_ROOT: dir,
      QUEUE_CONFIG: path.join(dir, 'queue.config.json'),
      QUEUE_FOLDER: DATA(dir),
      RAVENSEAT_CLAUDE_DIR: path.join(dir, 'claude'),
      RAVENSEAT_INSTRUCTIONS_TOP: dir,
      RAVENSEAT_MANAGED_CLAUDE_MD: '',
      RAVENSEAT_OWNER_ACK: '',
      RAVENSEAT_OWNER_FIRST: '',
      CONTEXT_WARN_STATE: '',
    };
    for (const k of ['WARNING', 'STOP', 'WIND_DOWN', 'STOP_ORCHESTRATOR', 'COMPACT', 'PAUSE']) env[`CONTEXT_${k}`] = '';
    for (const k of Object.keys(env)) saved[k] = process.env[k];
    Object.assign(process.env, env);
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
  });

  type Answer = { systemMessage?: string; hookSpecificOutput?: { additionalContext?: string } };
  /** One context hook run on `lines` (null: the transcript as it is): its answer, {} when it says nothing. */
  async function submit(lines: string[] | null, prompt = 'Is it done?', extra: object = {}): Promise<Answer> {
    if (lines) fs.writeFileSync(transcript, `${lines.join('\n')}\n`);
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
  const REPLY = 'Answer in one short text and end the turn';
  /** No receipt for the owner, and the model is not told there was one. */
  function expectNone(a: Answer) {
    expect(a.systemMessage || '').toBe('');
    expect(contextOf(a)).not.toContain('OWNER RECEIPT');
  }

  it('criterion 1: an owner message in the middle of a turn gives the owner one line, a check mark, two words and the local time', async () => {
    expect((await submit(midTurn())).systemMessage).toMatch(LINE);
    expect(OP.receiptLine(new Date(2026, 11, 22, 8, 5).getTime())).toBe('\u2713 Message received 08:05');
  });

  it('criterion 2: a cron pulse, an agent report and a task notification give none, also while an owner message waits', async () => {
    for (const text of [PULSE, HANDBACK, NOTE, 'ravenseat pulse-check --until 07:00']) {
      expectNone(await submit([working(20), queueRow('enqueue', 8, text), result(2)], text));
      expectNone(await submit([working(20), queueRow('enqueue', 9), queueRow('enqueue', 8, text), result(2)], text));
    }
    // The owner's own message in the same queue still gets its receipt.
    expect((await submit([working(20), queueRow('enqueue', 9, PULSE), queueRow('enqueue', 8), result(2)])).systemMessage).toMatch(LINE);
  });

  it('criterion 3: an idle session gives none, with the message taken from the queue or its dequeue row not written yet', async () => {
    const text = 'Is it done?';
    expectNone(await submit([finished(60), queueRow('enqueue', 1), queueRow('dequeue', 1), ownerTurn(text, 1)], text));
    expectNone(await submit([finished(60), queueRow('enqueue', 1)], text));
    expectNone(await submit([finished(60)], text));
    // Stopped by the owner in the middle of a tool call, then a new message: that is a turn of its own.
    expectNone(await submit([working(60), queueRow('enqueue', 1), queueRow('dequeue', 1), ownerTurn(text, 1)], text));
  });

  it('criterion 4: the model is told once, with the receipt, that code has confirmed the message', async () => {
    const context = contextOf(await submit(midTurn()));
    expect(context.split('OWNER RECEIPT')).toHaveLength(2);
    expect(context).toContain('already confirmed');
    expect(context.split(REPLY)).toHaveLength(2);
    expect(context).not.toContain('OWNER ACK');
    expectNone(await submit(null)); // the same message again
  });

  it('QUICK-REPLY-1: an owner message to an idle session gives the short reply instruction; Claude Code\'s own rows and a track give none', async () => {
    const idle = [finished(60), queueRow('enqueue', 1)];
    const owner = await submit(idle);
    expectNone(owner);
    expect(contextOf(owner).split(REPLY)).toHaveLength(2);

    const cron = J({ type: 'assistant', timestamp: ago(90), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'CronCreate', input: { prompt: PULSE } }] } });
    const odd = '<event kind="repl-eval" at="x"><b></event>'; // a frame no rule knows, known by its enqueue row
    const others: [string, string[]][] = [
      [NOTE, idle],
      [HANDBACK, idle],
      ['<event kind="repl-done" at="2026-12-26T10:01:00Z">cell 4 ended</event>', idle],
      [odd, [finished(60), queueRow('enqueue', 1, odd)]],
      ['ravenseat pulse-check --until 07:00', idle],
      [PULSE, [cron, finished(60)]],
      [PULSE, [finished(60), queueRow('enqueue', 1, PULSE)]], // its CronCreate row has left the tail
      [PULSE, [working(20), queueRow('enqueue', 8, PULSE), result(2)]],
    ];
    for (const [text, lines] of others) expect(contextOf(await submit(lines, text)), text).not.toContain(REPLY);
    expect(contextOf(await submit(idle, 'Is it done?', { agent_id: 'a1', agent_type: 'track' }))).not.toContain(REPLY);
    for (const mode of ['off', 'remind', 'strict']) {
      process.env.RAVENSEAT_OWNER_ACK = mode;
      expect(contextOf(await submit(idle)), mode).not.toContain(REPLY);
    }
  });

  it('criterion 5: off, remind and strict answer as before, and the default is off', async () => {
    for (const [mode, before] of [['off', NO_BANG], ['strict', NO_BANG], ['remind', `${OP.ACK_REMIND_LINE}\n${NO_BANG}`]]) {
      process.env.RAVENSEAT_OWNER_ACK = mode;
      const a = await submit(midTurn());
      expect(a.systemMessage || '', mode).toBe('');
      expect(contextOf(a), mode).toBe(before);
    }
    expect(OP.ackMode(undefined)).toBe('off');
    expect(OP.ackMode('receipt')).toBe('receipt');
    expect(OP.ackMode('off', 'receipt')).toBe('receipt');
    expect(require('../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.ownerQuestions.ack).toBe('off');
  });

  it('a track session gives none', async () => {
    expectNone(await submit(midTurn(), 'Is it done?', { agent_id: 'a1', agent_type: 'track' }));
  });

  it('two owner messages within a few seconds: one receipt each at most, never two for one message', async () => {
    const both = [working(20), queueRow('enqueue', 8), queueRow('enqueue', 6), result(2)];
    expect((await submit(both, 'First')).systemMessage).toMatch(LINE);
    expect((await submit(both, 'Second')).systemMessage).toMatch(LINE);
    expectNone(await submit(both, 'Second'));
    // Taken out of the queue (delivered, or fetched back into the input field): no message waits.
    expectNone(await submit([working(20), queueRow('enqueue', 5), queueRow('remove', 1, 'Third'), result(1)], 'Third'));
    expectNone(await submit([working(20), queueRow('enqueue', 4), queueRow('popAll', 1, 'Fourth'), result(1)], 'Fourth'));
  });

  it('a background event taken by the Poll tool in the same turn (a dequeue row with no text) leaves the owner message waiting', async () => {
    const event = '<event kind="repl-eval" at="x"></event>';
    const taken = [working(20), queueRow('enqueue', 8), queueRow('enqueue', 7, event), working(6), queueRow('dequeue', 5), result(2)];
    expect((await submit(taken, 'As recommended')).systemMessage).toMatch(LINE);
  });

  it('failure path: a transcript that is missing or unreadable, or a row with no time, gives no receipt and no error', async () => {
    fs.rmSync(transcript, { force: true });
    // main rejects, and the hook process then exits 0 with no output (the last line of hook-context.mjs), as before.
    expectNone(await submit(null).catch(() => ({})));
    expectNone(await submit(['not json', '{"type":"queue-op']));
    expectNone(await submit([working(20), J({ type: 'queue-operation', operation: 'enqueue' }), result(2)]));
    expect(OP.midTurnOwnerMessages(undefined, { prompt: 'x' })).toEqual([]);
  });

  it('failure path: marks that cannot be written give no receipt, and the other context stands', async () => {
    const file = path.join(dir, 'a-file');
    fs.writeFileSync(file, '');
    process.env.CONTEXT_WARN_STATE = file;
    const a = await submit(midTurn());
    expectNone(a);
    expect(contextOf(a)).toBe(NO_BANG);
  });

  it('failure path: a client without a message to the owner shows nothing, says nothing to the model and does not fail', async () => {
    const real = hooks.message;
    try {
      // Another client's answer has no systemMessage of its own: nothing reaches the owner here.
      hooks.message = () => ({});
      const a = await submit(midTurn());
      expectNone(a);
      expect(contextOf(a)).toBe(NO_BANG);
    } finally {
      hooks.message = real;
    }
  });
});
