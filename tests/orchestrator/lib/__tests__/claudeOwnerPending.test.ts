// OWNER-FIRST (owner 11.12): a queue step waits while an owner message has no answer. Locks lib/clients/claude/ownerPending.js and
// the hook's deny on a real payload.
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

const require = createRequire(import.meta.url);
const { ownerPending, midTurnOwnerMessages, isQueueStep, isQueueAgent, ackReason, ackMode, ACK_REMIND_LINE } = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');
// The loop's own prompt, as `ravenseat rescue on` prints it.
const LOOP: string = require('../../../../plugin/scripts/orchestrator/lib/rescuePulse.js').loopLines({ cli: 'ravenseat' }).prompt;
const AWAY_LOOP = 'Run `ravenseat pulse-check --agent --until 07:30`';
// Owner messages that only quote the loop's command.
const QUOTES = ['Stop, I saw pulse-check --until 18:00 run', 'Why does it run `ravenseat pulse-check --agent --until 07:30`?', `${AWAY_LOOP}\nand hold T-1`];
// hook-env-ok: cleanEnvNoGit keeps VITEST and sets no log, so lib/guardLog.js testRunWithoutLog writes no row
const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-owner-first.mjs');

const J = (o: object) => JSON.stringify(o);
const owner = (at: string, text: string) => J({ type: 'user', origin: { kind: 'human' }, timestamp: at, message: { role: 'user', content: text } });
const said = (at: string, text: string) => J({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const tool = (at: string) => J({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
const midTurn = (at: string, text: string) =>
  J({ type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' }, timestamp: at } });
const notification = (at: string) => J({ type: 'user', origin: { kind: 'task-notification' }, timestamp: at, message: { content: '<task-notification>' } });

describe('ownerPending', () => {
  it('an owner message followed only by tool calls is pending; a text answer clears it', () => {
    const t = [said('2026-12-11T10:00:00Z', 'hi'), owner('2026-12-11T10:01:00Z', 'Stopp'), tool('2026-12-11T10:02:00Z')];
    expect(ownerPending(t.join('\n'))).toMatchObject({ pending: true, text: 'Stopp' });
    expect(ownerPending([...t, said('2026-12-11T10:03:00Z', 'Stopped.')].join('\n')).pending).toBe(false);
  });

  it('a mid-turn message (queued_command, human) counts; a task notification does not', () => {
    const base = [owner('2026-12-11T10:00:00Z', 'go'), said('2026-12-11T10:00:10Z', 'ok')];
    expect(ownerPending([...base, notification('2026-12-11T10:01:00Z')].join('\n')).pending).toBe(false);
    expect(ownerPending([...base, midTurn('2026-12-11T10:01:00Z', 'why no answer?'), tool('2026-12-11T10:02:00Z')].join('\n'))).toMatchObject({
      pending: true,
      text: 'why no answer?',
    });
  });

  it('a queued prompt not yet dequeued is pending (waiting), and clears on dequeue', () => {
    const t = [said('2026-12-11T10:00:00Z', 'ok'), J({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-11T10:01:00Z', content: 'Stoppet køen.' })];
    const now = Date.parse('2026-12-11T10:05:00Z');
    expect(ownerPending(t.join('\n'), { now })).toMatchObject({ pending: true, waiting: true });
    expect(ownerPending([...t, J({ type: 'queue-operation', operation: 'dequeue', timestamp: '2026-12-11T10:02:00Z' })].join('\n'), { now }).pending).toBe(false);
  });

  it('a queued prompt never dequeued stops holding after 10 min (U3, was 60), and a later owner turn takes it', () => {
    const t = [said('2026-12-11T10:00:00Z', 'ok'), J({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-11T10:01:00Z', content: 'pulse' })];
    expect(ownerPending(t.join('\n'), { now: Date.parse('2026-12-11T10:09:00Z') }).pending).toBe(true);
    expect(ownerPending(t.join('\n'), { now: Date.parse('2026-12-11T10:12:00Z') }).pending).toBe(false);
    const turned = [...t, owner('2026-12-11T10:03:00Z', 'go on'), said('2026-12-11T10:04:00Z', 'On it.')];
    expect(ownerPending(turned.join('\n'), { now: Date.parse('2026-12-11T10:05:00Z') }).pending).toBe(false);
  });

  it('U3: a lost dequeue self-heals when the message comes in mid-turn (queued_command), then the answer clears it', () => {
    const t = [
      said('2026-12-11T10:00:00Z', 'ok'),
      J({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-11T10:01:00Z', content: 'hva nå?' }),
      midTurn('2026-12-11T10:02:00Z', 'hva nå?'),
      said('2026-12-11T10:02:30Z', 'Mottatt.'),
    ];
    expect(ownerPending(t.join('\n'), { now: Date.parse('2026-12-11T10:03:00Z') }).pending).toBe(false);
  });

  it('V1 (P1-2): a dequeue and its queued_command take one message, so a second queued message still holds', () => {
    const q = (at: string, op: string, content?: string) => J({ type: 'queue-operation', operation: op, timestamp: at, ...(content ? { content } : {}) });
    const t = [
      said('2026-12-11T10:00:00Z', 'ok'),
      q('2026-12-11T10:01:00Z', 'enqueue', 'first'),
      q('2026-12-11T10:01:10Z', 'enqueue', 'second'),
      q('2026-12-11T10:02:00Z', 'dequeue'),
      midTurn('2026-12-11T10:02:00Z', 'first'),
      said('2026-12-11T10:02:30Z', 'Mottatt: first.'),
    ];
    expect(ownerPending(t.join('\n'), { now: Date.parse('2026-12-11T10:03:00Z') })).toMatchObject({ pending: true, waiting: true, text: 'second' });
  });

  describe('TOKEN-1: only a queued message of owner origin holds steps', () => {
    const q = (at: string, op: string, content?: string) => J({ type: 'queue-operation', operation: op, timestamp: at, ...(content !== undefined ? { content } : {}) });
    const now = Date.parse('2026-12-11T10:05:00Z');
    const base = [said('2026-12-11T10:00:00Z', 'ok')];
    const TN = '<task-notification>\n<task-id>b3qo8evlz</task-id>\n<status>completed</status>\n</task-notification>';
    const AM = '<agent-message from="acdb03d5e86883bf0">\n[Subagent hand-back] RESULT status=DONE\n</agent-message>';

    it('a queued task-notification alone does not pend', () => {
      expect(ownerPending([...base, q('2026-12-11T10:01:00Z', 'enqueue', TN)].join('\n'), { now }).pending).toBe(false);
    });

    it('a queued agent-message (or teammate-message) alone does not pend', () => {
      expect(ownerPending([...base, q('2026-12-11T10:01:00Z', 'enqueue', AM)].join('\n'), { now }).pending).toBe(false);
      expect(ownerPending([...base, q('2026-12-11T10:01:00Z', 'enqueue', '<teammate-message from="x">hi</teammate-message>')].join('\n'), { now }).pending).toBe(false);
    });

    it('an owner message queued behind a task-notification still pends, also after the notification is dequeued', () => {
      const t = [...base, q('2026-12-11T10:01:00Z', 'enqueue', TN), q('2026-12-11T10:01:10Z', 'enqueue', 'Stopp køen')];
      expect(ownerPending(t.join('\n'), { now })).toMatchObject({ pending: true, waiting: true, text: 'Stopp køen' });
      expect(ownerPending([...t, q('2026-12-11T10:01:20Z', 'dequeue')].join('\n'), { now })).toMatchObject({ pending: true, waiting: true, text: 'Stopp køen' });
    });

    it('a remove of the second entry leaves the first pending (matched by content, not the oldest)', () => {
      const t = [...base, q('2026-12-11T10:01:00Z', 'enqueue', 'first'), q('2026-12-11T10:01:10Z', 'enqueue', 'second'), q('2026-12-11T10:01:20Z', 'remove', 'second')];
      expect(ownerPending(t.join('\n'), { now })).toMatchObject({ pending: true, waiting: true, text: 'first' });
    });

    it('a remove of a notification never takes the owner message queued before it', () => {
      const t = [...base, q('2026-12-11T10:01:00Z', 'enqueue', 'Hva nå?'), q('2026-12-11T10:01:10Z', 'enqueue', TN), q('2026-12-11T10:01:20Z', 'remove', TN)];
      expect(ownerPending(t.join('\n'), { now })).toMatchObject({ pending: true, waiting: true, text: 'Hva nå?' });
    });

    it('unknown content still pends (an enqueue with no content, or plain text)', () => {
      expect(ownerPending([...base, q('2026-12-11T10:01:00Z', 'enqueue')].join('\n'), { now })).toMatchObject({ pending: true, waiting: true });
      expect(ownerPending([...base, q('2026-12-11T10:01:00Z', 'enqueue', 'Queue pulse tick')].join('\n'), { now })).toMatchObject({ pending: true, waiting: true });
    });

    it('a queued prompt the transcript shows is scheduled (CronCreate, or an earlier turnOrigin "scheduled" turn) does not pend', () => {
      const P = 'Queue pulse tick: run ONLY `ravenseat pulse-check`';
      const cron = J({ type: 'assistant', timestamp: '2026-12-11T09:00:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'CronCreate', input: { cron: '*/5 * * * *', prompt: P } }] } });
      expect(ownerPending([cron, ...base, q('2026-12-11T10:01:00Z', 'enqueue', P)].join('\n'), { now }).pending).toBe(false);
      const fired = J({ type: 'user', turnOrigin: 'scheduled', isMeta: true, timestamp: '2026-12-11T09:30:00Z', message: { role: 'user', content: P } });
      expect(ownerPending([fired, ...base, q('2026-12-11T10:01:00Z', 'enqueue', P)].join('\n'), { now }).pending).toBe(false);
    });

    it('H12: a dequeue or remove of a system message with no system entry queued takes nothing (the owner message stays)', () => {
      const t = [...base, q('2026-12-11T10:01:00Z', 'enqueue', 'Hva nå?')];
      expect(ownerPending([...t, q('2026-12-11T10:01:20Z', 'remove', TN)].join('\n'), { now })).toMatchObject({ pending: true, waiting: true, text: 'Hva nå?' });
      expect(ownerPending([...t, q('2026-12-11T10:01:20Z', 'dequeue', AM)].join('\n'), { now })).toMatchObject({ pending: true, waiting: true, text: 'Hva nå?' });
      // Unknown or plain content still takes the oldest (a lost enqueue text must not keep the entry forever).
      expect(ownerPending([...t, q('2026-12-11T10:01:20Z', 'dequeue', 'other text')].join('\n'), { now }).pending).toBe(false);
      expect(ownerPending([...t, q('2026-12-11T10:01:20Z', 'dequeue')].join('\n'), { now }).pending).toBe(false);
    });

    it('H12: a loop prompt that runs pulse-check --until never holds, also with no CronCreate row in the tail', () => {
      for (const P of [LOOP, AWAY_LOOP]) {
        expect(ownerPending([...base, q('2026-12-11T10:01:00Z', 'enqueue', P)].join('\n'), { now }).pending, P).toBe(false);
        // Its dequeue takes nothing else when the enqueue row was cut off.
        const t = [...base, q('2026-12-11T10:01:00Z', 'enqueue', 'Stopp')];
        expect(ownerPending([...t, q('2026-12-11T10:01:20Z', 'dequeue', P)].join('\n'), { now })).toMatchObject({ pending: true, waiting: true, text: 'Stopp' });
      }
    });

    it('a queued owner message that quotes the loop command holds, and it is not taken for the loop prompt', () => {
      for (const text of QUOTES)
        expect(ownerPending([...base, q('2026-12-11T10:01:00Z', 'enqueue', text)].join('\n'), { now }), text).toMatchObject({ pending: true, waiting: true, text });
    });

    it('a loop prompt in free words holds without its CronCreate row, since only the loop\'s own text is known, and not with it', () => {
      const P = 'Run `ravenseat pulse-check --until 07:00` and act on it.';
      const t = [...base, q('2026-12-11T10:01:00Z', 'enqueue', P)];
      expect(ownerPending(t.join('\n'), { now })).toMatchObject({ pending: true, waiting: true, text: P });
      const cron = J({ type: 'assistant', timestamp: '2026-12-11T09:00:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'CronCreate', input: { cron: '*/5 * * * *', prompt: P } }] } });
      expect(ownerPending([cron, ...t].join('\n'), { now }).pending).toBe(false);
    });

    it('a mid-turn owner message that quotes the loop command gets its receipt; the loop prompt gets none', () => {
      const t = [tool('2026-12-11T10:00:00Z'), q('2026-12-11T10:01:00Z', 'enqueue')].join('\n');
      for (const prompt of QUOTES) expect(midTurnOwnerMessages(t, { prompt, now }), prompt).toEqual([Date.parse('2026-12-11T10:01:00Z')]);
      for (const prompt of [LOOP, AWAY_LOOP]) expect(midTurnOwnerMessages(t, { prompt, now }), prompt).toEqual([]);
    });
  });

  it('ACK-HOOK-3: a receipt then a tool call in one message clears it; a tool call with no text before it does not', () => {
    // Claude Code writes one entry per content block, all with the same message id.
    const block = (at: string, id: string, c: object) => J({ type: 'assistant', timestamp: at, message: { id, role: 'assistant', content: [c] } });
    const t = [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:01:00Z', 'Ser du dette?')];
    const receipt = block('2026-12-11T10:01:05Z', 'm1', { type: 'text', text: 'Mottatt, ser på det nå.' });
    const call = block('2026-12-11T10:01:06Z', 'm1', { type: 'tool_use', name: 'Read', input: {} });
    expect(ownerPending([...t, receipt, call].join('\n')).pending).toBe(false);
    const thinking = block('2026-12-11T10:01:05Z', 'm2', { type: 'thinking', thinking: 'plan' });
    const bare = block('2026-12-11T10:01:06Z', 'm2', { type: 'tool_use', name: 'Read', input: {} });
    expect(ownerPending([...t, thinking, bare].join('\n'))).toMatchObject({ pending: true, text: 'Ser du dette?' });
  });

  it('ACK-HOOK-3: the OWNER ACK reason says a receipt already written in this message counts and is not repeated', () => {
    const r = ackReason({ at: '2026-12-11T10:01:00Z', text: 'Ser du dette?' }, 'Read');
    expect(r).toMatch(/^OWNER ACK: .*Ser du dette\?/);
    expect(r).toMatch(/already has a line to the owner before Read, it counts/);
    expect(r).toMatch(/do NOT write it again, just repeat the call/);
    expect(r).toMatch(/once per owner message/);
  });

  it('TOKEN-2: ackMode reads off | remind | strict, old true is strict, and RAVENSEAT_OWNER_ACK overrides', () => {
    expect(ackMode(undefined)).toBe('off');
    expect(ackMode(false)).toBe('off');
    expect(ackMode('off')).toBe('off');
    expect(ackMode('remind')).toBe('remind');
    expect(ackMode('strict')).toBe('strict');
    expect(ackMode(true)).toBe('strict');
    expect(ackMode('shout')).toBe('off');
    expect(ackMode(true, 'remind')).toBe('remind');
    expect(ackMode('remind', 'on')).toBe('strict');
    expect(ackMode('strict', 'off')).toBe('off');
    expect(ackMode('remind', '')).toBe('remind');
    expect(ACK_REMIND_LINE).toMatch(/^OWNER ACK \(remind\): .*received/);
  });

  // COMMS-FORMAT-1 (owner 17.12): the answer itself is the receipt; only a reply that cannot answer yet gets one short
  // line of what happens and when. OWNER FIRST (answer before queue steps) is unchanged.
  it('COMMS-FORMAT-1: the receipt rule says the answer itself is the receipt, no separate "Received" line', () => {
    for (const text of [ACK_REMIND_LINE, ackReason({ at: '2026-12-17T10:00:00Z', text: 'Hvorfor?' }, 'Read')]) {
      expect(text).toMatch(/the answer itself is the receipt/i);
      expect(text).toMatch(/no separate line saying it was received/);
      expect(text).toMatch(/only when you cannot answer yet.*one short line of what happens and when/i);
      expect(text).not.toMatch(/that it is received and what you do with it now/);
    }
  });

  it('a cut first line and a compact summary are ignored', () => {
    const t = ['ype":"user","origin":{"kind":"human"}}', J({ type: 'user', origin: { kind: 'human' }, isCompactSummary: true, timestamp: '2026-12-11T11:00:00Z', message: { content: 'summary' } })];
    expect(ownerPending(t.join('\n')).pending).toBe(false);
  });

  it('steps and agents the guard holds back', () => {
    for (const c of ['ravenseat fill --scratchpad x', 'node plugin/scripts/orchestrator/queue.mjs merge A-1', 'ravenseat batch pack --auto', 'ravenseat resume X --reason fix'])
      expect(isQueueStep(c), c).toBeTruthy();
    for (const c of ['ravenseat show', 'ravenseat resolve Q1 --answer y --by owner', 'ravenseat gates --quick', 'git status', 'ravenseat undo'])
      expect(isQueueStep(c), c).toBeNull();
    for (const a of ['ravenseat:track', 'track-d', 'ravenseat:reviewer-gap', 'triage']) expect(isQueueAgent(a), a).toBe(true);
    for (const a of ['ravenseat:researcher', 'Explore', 'general-purpose']) expect(isQueueAgent(a), a).toBe(false);
  });

  describe('B8-2: the transcript read right', () => {
    const apiError = (at: string, extra: object = {}) =>
      J({ type: 'assistant', timestamp: at, ...extra, message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });

    it('an API error row (isApiErrorMessage, or the <synthetic> model) is no answer', () => {
      const t = [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:01:00Z', 'Stopp')];
      expect(ownerPending([...t, apiError('2026-12-11T10:01:10Z', { isApiErrorMessage: true })].join('\n'))).toMatchObject({ pending: true, text: 'Stopp' });
      expect(ownerPending([...t, apiError('2026-12-11T10:01:10Z')].join('\n'))).toMatchObject({ pending: true, text: 'Stopp' });
      expect(ownerPending([...t, apiError('2026-12-11T10:01:10Z', { isApiErrorMessage: true }), said('2026-12-11T10:01:20Z', 'Stopped.')].join('\n')).pending).toBe(false);
    });

    it('a mid-turn message is dated by its delivery (row time), not by when it was typed', () => {
      const typedThenDelivered = J({
        type: 'attachment',
        timestamp: '2026-12-11T10:00:30Z',
        attachment: { type: 'queued_command', prompt: 'why?', origin: { kind: 'human' }, timestamp: '2026-12-11T10:00:00Z' },
      });
      const base = [owner('2026-12-11T09:59:00Z', 'go'), said('2026-12-11T09:59:10Z', 'ok'), said('2026-12-11T10:00:10Z', 'working on it')];
      expect(ownerPending([...base, typedThenDelivered].join('\n'))).toMatchObject({ pending: true, text: 'why?', at: '2026-12-11T10:00:30Z' });
      expect(ownerPending([...base, typedThenDelivered, said('2026-12-11T10:00:40Z', 'Because.')].join('\n')).pending).toBe(false);
      // A row with no time of its own falls back to the attachment time.
      const noRowTime = J({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'why?', humanTurn: true, timestamp: '2026-12-11T10:00:20Z' } });
      expect(ownerPending([...base, noRowTime].join('\n'))).toMatchObject({ pending: true, at: '2026-12-11T10:00:20Z' });
    });

    it('a queued_command attachment with a system or loop prompt never becomes the owner message', () => {
      const sys = (prompt: string) => J({ type: 'attachment', timestamp: '2026-12-11T10:01:00Z', attachment: { type: 'queued_command', prompt, humanTurn: true } });
      const base = [owner('2026-12-11T10:00:00Z', 'go'), said('2026-12-11T10:00:10Z', 'ok')];
      for (const P of [LOOP, AWAY_LOOP]) expect(ownerPending([...base, sys(P), tool('2026-12-11T10:02:00Z')].join('\n')).pending, P).toBe(false);
      for (const text of QUOTES) expect(ownerPending([...base, sys(text), tool('2026-12-11T10:02:00Z')].join('\n')), text).toMatchObject({ pending: true, text });
      expect(ownerPending([...base, sys('<task-notification>\n<status>completed</status>\n</task-notification>')].join('\n')).pending).toBe(false);
      expect(ownerPending([...base, sys('Hva nå?')].join('\n'))).toMatchObject({ pending: true, text: 'Hva nå?' });
    });

    it('isQueueStep: ravenseat queue <step> and ravenseat.cmd <step> give the step word', () => {
      expect(isQueueStep('ravenseat queue fill')).toBe('fill');
      expect(isQueueStep('ravenseat queue merge A-1')).toBe('merge');
      expect(isQueueStep('ravenseat.cmd merge X')).toBe('merge');
      expect(isQueueStep('& "C:\\Users\\x\\bin\\ravenseat.cmd" merge X')).toBe('merge');
      expect(isQueueStep('"C:\\Program Files\\x\\ravenseat.cmd" queue start B-1')).toBe('start');
      expect(isQueueStep('ravenseat queue show')).toBeNull();
      expect(isQueueStep('git commit -m "ravenseat merge"')).toBeNull();
      expect(isQueueStep('git commit -m "ravenseat queue merge"')).toBeNull();
    });
  });
});

describe('hook-owner-first.mjs', () => {
  // Every temporary folder (the git repo with its worktree too) is made in a hook or a test and removed after the
  // block, so a collect-only run makes none and a full run leaves none (TEST-LEAKS-1).
  const made: string[] = [];
  const temp = (prefix: string) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    made.push(d);
    return d;
  };
  afterAll(() => {
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  let dir = '';
  let tr = '';
  beforeAll(() => {
    dir = temp('owner-first-');
    // Q-U1 (owner 12.12): OWNER-ACK is opt-in with ownerQuestions.ack. U3: the hook needs a queue.json in the data folder.
    fs.writeFileSync(path.join(dir, 'queue.config.json'), '{"ownerQuestions": {"ack": true}}');
    fs.mkdirSync(path.join(dir, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
    tr = path.join(dir, 't.jsonl');
  });
  const run = (payload: object, env: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env: { ...cleanEnvNoGit(), ...env }, timeout: 30_000 });

  // LOCK-GUARD-1 (owner 17.12, "Its not a bank, its git"): only a push waits for the answer; every other step and the
  // OWNER-ACK receipt run with a note (additionalContext), never a deny.
  const hso = (r: { stdout: string }) => JSON.parse(r.stdout).hookSpecificOutput;

  it('denies a push while the owner waits, lets approve run with a note, ignores subagents; nothing after an answer', () => {
    fs.writeFileSync(tr, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:01:00Z', 'Hvorfor svarer du ikke?')].join('\n') + '\n');
    const push = { cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'git push origin main' } };
    const r = run(push);
    expect(r.status).toBe(0);
    expect(hso(r).permissionDecision).toBe('deny');
    expect(hso(r).permissionDecisionReason).toMatch(/OWNER FIRST.*Hvorfor svarer du ikke\?/);
    expect(run({ ...push, agent_id: 'a1' }).stdout).toBe('');
    // approve runs with the OWNER FIRST note, and (ack on) the receipt note once for this message.
    const approve = hso(run({ ...push, tool_input: { command: 'ravenseat approve A-1' } }));
    expect(approve.permissionDecision).toBeUndefined();
    expect(approve.additionalContext).toMatch(/^OWNER FIRST \(note\)/);
    expect(approve.additionalContext).toContain('OWNER ACK (note, this call runs):');
    // The receipt note came once: another command runs with nothing.
    expect(run({ ...push, tool_input: { command: 'ravenseat show' } }).stdout).toBe('');
    // OWNER-FIRST-SOFT-1: a track start is routine: it runs, with the note to answer the owner first.
    const start = hso(run({ ...push, tool_name: 'Agent', tool_input: { subagent_type: 'ravenseat:track' } }));
    expect(start.permissionDecision).toBeUndefined();
    expect(start.additionalContext).toMatch(/^OWNER FIRST \(note\).*answer the owner first in this message/);
    fs.appendFileSync(tr, said('2026-12-11T10:02:00Z', 'Svar: ...') + '\n');
    expect(run(push).stdout).toBe('');
  });

  // hookInput.js read is called in process here; the tests above and below run the hook file itself.
  const inProcess = async (command: string, tool_name = 'Bash') => {
    const { ownerFirstDeny } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
    const H = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/hookInput.js');
    return ownerFirstDeny(H.read({ cwd: dir, transcript_path: tr, tool_name, tool_input: { command } }));
  };

  it('a waiting message holds the command that pushes, not a line that only mentions one', async () => {
    fs.writeFileSync(tr, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:01:20Z', 'How far is it?')].join('\n') + '\n');
    for (const c of ['git commit -m "fix the git push guard" -- a.js', "git commit -m 'why git push waits' -- a.js", 'grep -n "git push" docs/a.md', 'rg "git push origin main" plugin', 'git grep -n "git push" -- a.md', "git log --grep 'git push'", 'git log --grep "git push" | head -5', 'ravenseat push-check'])
      expect(await inProcess(c), c).toBeNull();
    // Also behind another program, and in a text the reading cannot follow.
    for (const c of ['winpty git push', 'git rebase -x "git push" main', 'git grep "git push"; git push', 'git push', 'git -C C:/repo push origin main', 'git -c user.name=x push', 'git status && git -C ../r push', 'bash -c "git push origin main"'])
      expect((await inProcess(c))?.rule, c).toBe('push');
    // A program that is no known text reader may run its quoted text, also beside a search.
    for (const c of ['flock /tmp/l "git push"', 'ssh h "git push origin main"', 'su -c "git push"', 'git grep "git push"; ssh h "git push"', 'rg --pre "git push" x'])
      expect((await inProcess(c))?.rule, c).toBe('push');
    expect((await inProcess('git -C C:\\repo push origin main', 'PowerShell'))?.rule).toBe('push');
    expect(await inProcess('Select-String "git push" a.md', 'PowerShell')).toBeNull();
  });

  it('a message that is itself the push order does not hold that push; a later "wait", a "not" or a question does', () => {
    const push = { cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'git push origin main' } };
    const after = (...rows: string[]) => {
      fs.writeFileSync(tr, [said('2026-12-11T10:00:00Z', 'ok'), ...rows].join('\n') + '\n');
      return run(push, { RAVENSEAT_OWNER_ACK: 'off' }).stdout;
    };
    for (const text of ['push', 'Ok, push it now.', 'push main']) expect(after(owner('2026-12-11T10:01:30Z', text)), text).toBe('');
    const held = [
      [owner('2026-12-11T10:01:31Z', 'push'), owner('2026-12-11T10:01:40Z', 'wait')],
      [owner('2026-12-11T10:01:32Z', 'ikke push')],
      [owner('2026-12-11T10:01:33Z', 'push?')],
      [owner('2026-12-11T10:01:34Z', 'push when CI is green')],
      [JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content: 'push' })],
    ];
    for (const rows of held) expect(JSON.parse(after(...rows)).hookSpecificOutput.permissionDecision, rows.join()).toBe('deny');
  });

  it('OWNER-ACK: any tool gets one receipt note after an owner message, never a deny; a message still queued gives none', () => {
    fs.writeFileSync(tr, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:01:10Z', 'Ser du dette?')].join('\n') + '\n');
    const read = { cwd: dir, transcript_path: tr, tool_name: 'Read', tool_input: { file_path: 'x' } };
    const out = hso(run(read));
    expect(out.permissionDecision).toBeUndefined();
    expect(out.additionalContext).toMatch(/OWNER ACK \(note, this call runs\):.*Ser du dette\?.*received/);
    // FR-86: the receipt reaches the transcript only after PreToolUse; the note comes once per message.
    expect(run({ ...read, tool_name: 'Grep' }).stdout).toBe('');
    fs.appendFileSync(tr, said('2026-12-11T10:01:30Z', 'Mottatt, ser på det nå.') + '\n');
    expect(run(read).stdout).toBe('');
    const queued = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content: 'ny melding' });
    fs.appendFileSync(tr, queued + '\n');
    expect(run(read).stdout).toBe('');
    expect(hso(run({ ...read, tool_name: 'Bash', tool_input: { command: 'ravenseat approve A-1' } })).additionalContext).toMatch(/^OWNER FIRST \(note\)/);
  });

  it('U3: an unwritable temp folder fails open with one stderr line instead of denying every call', () => {
    fs.writeFileSync(tr, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:05:10Z', 'Er du der?')].join('\n') + '\n');
    const gone = path.join(dir, 'no-such-temp', 'x');
    const tmpEnv = { TEMP: gone, TMP: gone, TMPDIR: gone };
    const read = { cwd: dir, transcript_path: tr, tool_name: 'Read', tool_input: { file_path: 'x' } };
    for (let i = 0; i < 2; i++) {
      const r = run(read, tmpEnv);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/cannot write the receipt mark/);
    }
  });

  it('Q-U1: OWNER-ACK is off without ownerQuestions.ack; OWNER-FIRST still notes queue steps', () => {
    const other = temp('owner-ack-off-');
    fs.writeFileSync(path.join(other, 'queue.config.json'), '{}');
    fs.mkdirSync(path.join(other, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(other, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
    const t2 = path.join(other, 't.jsonl');
    fs.writeFileSync(t2, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:06:00Z', 'Hei')].join('\n') + '\n');
    expect(run({ cwd: other, transcript_path: t2, tool_name: 'Read', tool_input: { file_path: 'x' } }).stdout).toBe('');
    const fill = run({ cwd: other, transcript_path: t2, tool_name: 'Bash', tool_input: { command: 'ravenseat approve A-1' } });
    expect(hso(fill).permissionDecision).toBeUndefined();
    expect(hso(fill).additionalContext).toMatch(/^OWNER FIRST \(note\)/);
    // RAVENSEAT_OWNER_ACK=on turns it on without the key (a note, LOCK-GUARD-1).
    expect(hso(run({ cwd: other, transcript_path: t2, tool_name: 'Grep', tool_input: {} }, { RAVENSEAT_OWNER_ACK: 'on' })).additionalContext).toMatch(/^OWNER ACK \(note/);
  });

  it('TOKEN-2: ack remind gives no hook note (OWNER-FIRST still notes steps); ack strict gives the receipt note as true does', () => {
    const mk = (ack: unknown) => {
      const d = temp('owner-ack-mode-');
      fs.writeFileSync(path.join(d, 'queue.config.json'), JSON.stringify({ ownerQuestions: { ack } }));
      fs.mkdirSync(path.join(d, 'scripts', '.queue'), { recursive: true });
      fs.writeFileSync(path.join(d, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
      const t = path.join(d, 't.jsonl');
      fs.writeFileSync(t, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:09:00Z', `Hei ${String(ack)}`)].join('\n') + '\n');
      return { cwd: d, transcript_path: t };
    };
    const remind = mk('remind');
    for (const tool_name of ['Read', 'Grep', 'Edit']) expect(run({ ...remind, tool_name, tool_input: { file_path: 'x' } }).stdout, tool_name).toBe('');
    expect(run({ ...remind, tool_name: 'Bash', tool_input: { command: 'ravenseat show' } }).stdout).toBe('');
    expect(hso(run({ ...remind, tool_name: 'Bash', tool_input: { command: 'ravenseat approve A-1' } })).additionalContext).toMatch(/^OWNER FIRST \(note\)/);
    // RAVENSEAT_OWNER_ACK=strict overrides remind.
    expect(hso(run({ ...remind, tool_name: 'Read', tool_input: { file_path: 'x' } }, { RAVENSEAT_OWNER_ACK: 'strict' })).additionalContext).toMatch(/^OWNER ACK \(note/);
    const strict = mk('strict');
    expect(hso(run({ ...strict, tool_name: 'Read', tool_input: { file_path: 'x' } })).additionalContext).toMatch(/^OWNER ACK \(note/);
  });

  it('U3: a project with queue.config.json but no queue.json yet gets no decision', () => {
    const bare = temp('owner-first-bare-');
    fs.writeFileSync(path.join(bare, 'queue.config.json'), '{"ownerQuestions": {"ack": true}}');
    const t3 = path.join(bare, 't.jsonl');
    fs.writeFileSync(t3, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:07:00Z', 'Hei')].join('\n') + '\n');
    expect(run({ cwd: bare, transcript_path: t3, tool_name: 'Bash', tool_input: { command: 'ravenseat fill' } }).stdout).toBe('');
  });

  it('V1 (P1-3): a main session in a linked worktree finds the queue.json in the main tree', () => {
    const main = temp('owner-first-main-');
    const git = (args: string[], cwd = main) => spawnSync('git', ['-C', cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: cleanEnvNoGit() });
    git(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(main, 'queue.config.json'), '{}');
    git(['add', '--', 'queue.config.json']);
    git(['commit', '-q', '-m', 'start']);
    fs.mkdirSync(path.join(main, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(main, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
    const wt = path.join(main, '.claude', 'worktrees', 'w1');
    expect(git(['worktree', 'add', '-q', '-b', 'w1', wt]).status).toBe(0);
    const t4 = path.join(main, 't.jsonl');
    fs.writeFileSync(t4, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:08:00Z', 'Vent')].join('\n') + '\n');
    const r = run({ cwd: wt, transcript_path: t4, tool_name: 'Bash', tool_input: { command: 'ravenseat fill' } });
    expect(hso(r).additionalContext).toMatch(/^OWNER FIRST \(note\)/);
  });

  it('fails open on a missing transcript', () => {
    const r = run({ cwd: dir, transcript_path: path.join(dir, 'none.jsonl'), tool_name: 'Bash', tool_input: { command: 'ravenseat fill' } });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
});
