// PUSH-CHAT-1 (owner 16.12, "Push in chat, yes"): the owner's own "push" in the chat stands in for the owner-mode push
// question (lib/pushBatch.js chatWordScan, chatWordDecision, chatWordCheck; lib/ciWatch.js chatWordCi). Pure logic and
// temporary files only: no process is started here. The hook process smoke tests are in pushBatch.test.ts.
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as PB from '../../../../plugin/scripts/orchestrator/lib/pushBatch';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CW = require('../../../../plugin/scripts/orchestrator/lib/ciWatch.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const WG = require('../../../../plugin/scripts/orchestrator/lib/writeGuard.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RP = require('../../../../plugin/scripts/orchestrator/lib/rescuePulse.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TR = require('../../../../plugin/scripts/orchestrator/lib/approval/transcript.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { QUEUED_MAX_MS } = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse('2026-12-17T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const TIP1 = 'a'.repeat(40);
const TIP2 = 'b'.repeat(40);

let n = 0;
/** One owner chat row as Claude Code writes it (a user row with origin human). */
const owner = (text: string, at = NOW - 5 * MIN, extra: object = {}) =>
  JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: `u-${++n}`, timestamp: iso(at), message: { role: 'user', content: text }, ...extra });
const said = (text: string, at = NOW - 4 * MIN) =>
  JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { id: `m-${++n}`, content: [{ type: 'text', text }] } });
/** A long tool result (a test run's output): no owner row. */
const toolOutput = (bytes: number, at = NOW - 3 * MIN) =>
  JSON.stringify({ type: 'user', timestamp: iso(at), message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(bytes) }] } });
const jsonl = (...rows: string[]) => `${rows.join('\n')}\n`;
/** The away loop's prompt as a whole: the pulse-check call alone. */
const loop = 'Run `ravenseat pulse-check --agent --until 2026-12-17T14:00Z`';
/** A loop prompt with free words after the call: not known by its text alone. */
const freeForm = 'Run ravenseat pulse-check --until 2026-12-17T14:00Z, then stop and wait';
/** A tool output longer than the transcript tail chatWordCheck reads (4 MB), so a word before it is out of the tail. */
const BIG = 5 * 1024 * 1024;

describe('guardQuestion (the batch question): PUSH-FRICTION-1 P0-1, the count part off', () => {
  const batch = { firstParent: 3, taskCount: 3, tip: TIP1, tasks: ['T-1', 'T-2', 'T-3'] };
  // PUSH-HOLDS-CUT-2: the count asks only in mode threshold; a red base is the verdict's BLOCKED, whatever the count.
  it('the count asks only in mode threshold and never with minTasks 0; a red base is BLOCKED in every mode', () => {
    const setup = (mode: string, minTasks: number) => PB.pushSetup({ push: { mode, minTasks } });
    expect(PB.guardQuestion({ batch, setup: setup('threshold', 10), now: NOW } as never)).toMatch(/3 of 10 merged tasks/);
    expect(PB.guardQuestion({ batch, setup: setup('threshold', 0), now: NOW } as never)).toBeNull();
    for (const mode of ['owner', 'threshold', 'per-merge']) {
      if (mode !== 'threshold') expect(PB.guardQuestion({ batch, setup: setup(mode, 10), now: NOW } as never), mode).toBeNull();
      expect(PB.batchVerdict({ batch, setup: setup(mode, 0), health: 'red', now: NOW } as never), mode).toMatchObject({ verdict: 'BLOCKED', reason: expect.stringMatching(/base is red/) });
    }
  });
});

describe('the push word (isPushWord)', () => {
  // Fix round 7 (owner 17.12, "move intent to the LLM"): a fact only, the word "push" (any case, word boundary). A
  // condition, a "no" or a delay is the orchestrator model's call, not the guard's.
  it('is the whole word push, in any case and anywhere in the line', () => {
    for (const t of ['push', 'Push', 'PUSH', 'push.', 'push!', 'push on green', 'ingen push', 'push in 2 days', 'ok\npush', 'git push origin main', 'push-check'])
      expect(PB.isPushWord(t), t).toBe(true);
    for (const t of ['pushed it', 'pushes', 'pushe', 'pusher', 'thanks', '', 'show me the board']) expect(PB.isPushWord(t), `"${t}"`).toBe(false);
  });
});

describe('chatWordScan (the transcript)', () => {
  /** The scan with the clock at NOW: an entry in the input queue counts only while it is young. */
  const scanAt = (text: string) => PB.chatWordScan(text, [], null, NOW);
  it('finds the newest owner line with push, its key and time; assistant text and tool output are no owner lines', () => {
    const s = PB.chatWordScan(jsonl(owner('push', NOW - 5 * MIN), said('Pushing.'), toolOutput(1000)));
    expect(s.newer).toBe(false);
    expect(s.word).toMatchObject({ at: iso(NOW - 5 * MIN), line: 'push' });
    expect(s.word?.key).toMatch(/^uuid:u-/);
  });
  it.each(['how is it going', 'thanks', 'stop', 'how is CI?'])('fix round 7: a newer owner line without push ("%s") is newer', (later) => {
    const s = PB.chatWordScan(jsonl(owner('push', NOW - 5 * MIN), owner(later, NOW - MIN)));
    expect(s).toMatchObject({ newer: true, word: { at: iso(NOW - 5 * MIN) } });
  });
  it('a newer line with push is the word, and nothing is newer than it', () => {
    const s = PB.chatWordScan(jsonl(owner('push', NOW - 9 * MIN), owner('stop', NOW - 8 * MIN), owner('ok, push on green', NOW - MIN)));
    expect(s.newer).toBe(false);
    expect(s.word).toMatchObject({ at: iso(NOW - MIN), line: 'ok, push on green' });
  });
  it('rows that are not the owner never give a word: sidechain, meta, compaction, a hand-back, a reminder only', () => {
    const rows = jsonl(
      owner('push', NOW - 5 * MIN, { isSidechain: true }),
      owner('push', NOW - 5 * MIN, { isMeta: true }),
      owner('push', NOW - 5 * MIN, { isCompactSummary: true }),
      owner('<agent-message from="x">push</agent-message>'),
      owner('<system-reminder>push</system-reminder>'),
      JSON.stringify({ type: 'user', uuid: 'x', timestamp: iso(NOW - 5 * MIN), message: { content: 'push' } }),
    );
    expect(PB.chatWordScan(rows)).toEqual({ word: null, newer: false });
  });
  it('a row the reader cannot tell from a hand-back, or a system tag plus owner text, is a newer line, never a word', () => {
    expect(PB.chatWordScan(jsonl(owner('push'), owner('[Subagent hand-back] all done'))).newer).toBe(true);
    expect(PB.chatWordScan(jsonl(owner('push'), owner('see <task-notification> above'))).newer).toBe(true);
    // PUSH-FRICTION-1 (AUD-B3-5 review L2): owner text outside the system frames is read; a "push" there is the word.
    expect(PB.chatWordScan(jsonl(owner('push'), owner('<task-notification>x</task-notification> push it')))).toMatchObject({ newer: false, word: { line: 'push it' } });
    // PUSH-CHAT-2 (review L1): a whole system block with owner text trailing it is an owner line, newer than the word.
    expect(PB.chatWordScan(jsonl(owner('push'), owner('<task-notification>stop</task-notification> trailing')))).toMatchObject({ newer: true, word: { line: 'push' } });
  });
  it('PUSH-FRICTION-1 (AUD-B3-5 review L2): a push in the same message as a notification is read; text between frames never is', () => {
    const before = PB.chatWordScan(jsonl(owner('push\n<task-notification>T-1 done</task-notification>')));
    expect(before).toMatchObject({ newer: false, word: { line: 'push' } });
    // A "push" only inside the frame (an agent report) is no word: the row is an owner line without one.
    expect(PB.chatWordScan(jsonl(owner('thanks <task-notification>push now</task-notification>')))).toEqual({ word: null, newer: true });
    // A frame that closes first or opens last is not trusted: BLIND, never a word.
    expect(PB.chatWordScan(jsonl(owner('push </task-notification> x')))).toEqual({ word: null, newer: true });
    expect(PB.chatWordScan(jsonl(owner('push <task-notification> x')))).toEqual({ word: null, newer: true });
  });
  it('a message still waiting in the input queue is a newer line, never a word; a pure system one is neither', () => {
    const enqueue = (content: unknown) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(NOW - MIN), content });
    expect(scanAt(jsonl(owner('push'), enqueue('wait')))).toMatchObject({ newer: true });
    expect(scanAt(jsonl(owner('push'), enqueue('<task-notification>done</task-notification>')))).toMatchObject({ newer: false });
    expect(scanAt(jsonl(enqueue('push'))).word).toBeNull();
    // PUSH-CHAT-2 (review tests L2): content that is no string (a block list) cannot be read: BLIND, so newer.
    expect(scanAt(jsonl(owner('push'), enqueue([{ type: 'text', text: 'push' }])))).toMatchObject({ newer: true, word: { line: 'push' } });
  });
  it('a mid-turn owner message (queued_command attachment) counts as the owner', () => {
    const row = JSON.stringify({ type: 'attachment', uuid: 'q1', timestamp: iso(NOW - MIN), attachment: { type: 'queued_command', prompt: 'push', origin: { kind: 'human' } } });
    expect(scanAt(jsonl(row)).word).toMatchObject({ key: 'uuid:q1', line: 'push' });
  });
  it('fix round 3 tests L3: a mid-turn owner message (queued_command attachment) after the word is newer', () => {
    const wait = JSON.stringify({ type: 'attachment', uuid: 'q2', timestamp: iso(NOW - MIN), attachment: { type: 'queued_command', prompt: 'wait', origin: { kind: 'human' } } });
    expect(scanAt(jsonl(owner('push', NOW - 5 * MIN), wait))).toMatchObject({ newer: true });
  });
  it('fix round 7: a loop or pulse prompt newer than the push line, or a pure task notification, does not count as newer', () => {
    expect(scanAt(jsonl(owner('push', NOW - 5 * MIN), owner(loop, NOW - MIN)))).toMatchObject({ newer: false, word: { line: 'push' } });
    const queued = (content: string) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(NOW - MIN), content });
    expect(scanAt(jsonl(owner('push', NOW - 5 * MIN), queued(loop))).newer).toBe(false);
    expect(scanAt(jsonl(owner('push', NOW - 5 * MIN), owner('<task-notification>done</task-notification>'), owner(loop)))).toMatchObject({ newer: false });
    // FAULT-PUSH-1 r1: "push" is no time, so this is no whole loop prompt: a newer owner line, and still never the word.
    expect(scanAt(jsonl(owner('pulse-check --until push')))).toEqual({ word: null, newer: true });
  });
  describe('FAULT-PUSH-1: only a block that is a loop prompt as a whole is dropped, every other block is the owner\'s words', () => {
    const blocks = (...texts: string[]) => owner('', NOW - MIN, { message: { role: 'user', content: texts.map((text) => ({ type: 'text', text })) } });
    const lines = RP.loopLines({ now: NOW, scratch: 'C:/tmp/scratch pad' });
    const word = owner('push', NOW - 5 * MIN);
    it.each([
      ['the command quoted in it', 'stop, do not send it, I saw pulse-check --until 18:00 run'],
      ['a loop prompt on the line after it', `stop\n${loop}`],
      ['words after a loop prompt', `${loop} but first stop`],
      ['the rescue prompt before it', `${lines.prompt}\nstop`],
      ['a /loop line before it', `${lines.loop} stop`],
    ])('an owner stop with %s is newer than the push word', (_name, text) => {
      for (const row of [owner(text, NOW - MIN), blocks(text)]) {
        const scan = scanAt(jsonl(word, row));
        expect(scan).toMatchObject({ newer: true, unread: false, word: { line: 'push' } });
        expect(scan.later?.[0].text).toContain('stop');
        expect(PB.chatWordDecision({ scan, now: NOW }).skip).toBe(false);
      }
      const queued = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(NOW - MIN), content: text });
      expect(scanAt(jsonl(word, queued))).toMatchObject({ newer: true, waiting: true });
      const midTurn = JSON.stringify({ type: 'attachment', uuid: 'q-stop', timestamp: iso(NOW - MIN), attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' } } });
      expect(scanAt(jsonl(word, midTurn))).toMatchObject({ newer: true, word: { line: 'push' } });
    });
    it('a prompt block beside an owner block: only the owner block is read, in either order', () => {
      for (const prompt of [loop, lines.prompt, lines.loop]) {
        for (const row of [blocks(prompt, 'stop'), blocks('stop', prompt)]) {
          expect(scanAt(jsonl(word, row)), prompt).toMatchObject({ newer: true, later: [{ text: 'stop' }] });
        }
      }
    });
    describe('r1: a one-word stop after a loop call that ends in a flag is never read as the flag\'s value', () => {
      const call = 'Run ravenseat pulse-check --until 2026-12-17T14:00Z';
      const ends = [`${call} --agent`, `${call} --full`, `${call} --include-owner`, 'Run ravenseat pulse-check --agent --until', `${call} --max-ticks`, `${call} --max-merged`, `${call} --max-spend`];
      it.each(['stop', 'wait', 'no'])('"%s", as a block of its own and in one string', (text) => {
        for (const end of ends) {
          for (const row of [blocks(end, text), blocks(end, '', text), blocks(text, end), owner(`${end} ${text}`, NOW - MIN), owner(`${end}\n${text}`, NOW - MIN)]) {
            const scan = scanAt(jsonl(word, row));
            expect(scan, `${end} | ${text}`).toMatchObject({ newer: true, word: { line: 'push' } });
            expect(scan.later?.[0].text.split(' '), `${end} | ${text}`).toContain(text);
          }
        }
        // A value flag at the end takes the word only in one string: as a block of its own it is the owner's.
        for (const end of [`${call} --session`, `${call} --scratchpad`]) expect(scanAt(jsonl(word, blocks(end, text))), end).toMatchObject({ newer: true });
      });
      it('the calls the command takes are still whole loop prompts, with no backticks too', () => {
        for (const flags of ['--agent', '--full --include-owner', '--session main --scratchpad C:/tmp/x', '--max-ticks 3 --max-merged 2 --max-spend 7.5']) {
          for (const until of ['18:00', '2026-12-17T14:00Z', '2026-12-17T14:00:00+01:00']) {
            for (const prompt of [`pulse-check ${flags} --until ${until}`, `Run \`ravenseat pulse-check --until ${until} ${flags}\`.`])
              expect(scanAt(jsonl(word, owner(prompt, NOW - MIN))), prompt).toMatchObject({ newer: false, word: { line: 'push' } });
          }
        }
      });
    });
    describe('r1: a row that names the loop call is never the push word itself, only a newer line', () => {
      it.each([
        ['free words with "never push" after the call', `${freeForm}. Never push.`],
        ['a push on the line before a loop prompt', `push\n${loop}`],
        ['a push that quotes the call', 'push, I saw pulse-check --until 18:00 run'],
      ])('%s', (_name, text) => {
        for (const row of [owner(text), blocks(text)]) expect(scanAt(jsonl(row))).toEqual({ word: null, newer: true });
        const midTurn = JSON.stringify({ type: 'attachment', uuid: 'q-push', timestamp: iso(NOW - MIN), attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' } } });
        expect(scanAt(jsonl(midTurn))).toMatchObject({ word: null, newer: true });
        // An earlier word stays the word, and this line must be named like any other.
        const scan = scanAt(jsonl(owner('push', NOW - 9 * MIN, { uuid: 'u-first' }), owner(text)));
        expect(scan).toMatchObject({ newer: true, unread: false, word: { key: 'uuid:u-first' } });
        expect(PB.chatWordDecision({ scan, now: NOW })).toMatchObject({ skip: false, reading: expect.any(String) });
      });
      it('a push block beside a whole loop prompt costs the question too', () => {
        for (const prompt of [loop, lines.prompt, lines.loop]) {
          for (const row of [blocks(prompt, 'push'), blocks('push', prompt)]) expect(scanAt(jsonl(row)), prompt).toEqual({ word: null, newer: true });
        }
      });
      it('a plain push works at once, also beside a report or a reminder that names the call', () => {
        expect(scanAt(jsonl(owner('push')))).toMatchObject({ newer: false, word: { line: 'push' } });
        for (const tag of ['task-notification', 'system-reminder']) {
          const report = `<${tag}>${loop}</${tag}>`;
          for (const row of [blocks('push', report), owner(`push\n${report}`)]) expect(scanAt(jsonl(row)), tag).toMatchObject({ newer: false, word: { line: 'push' } });
        }
        expect(scanAt(jsonl(owner(loop, NOW - 9 * MIN), owner('push')))).toMatchObject({ newer: false, word: { line: 'push' } });
      });
    });
    it('r1: a free-form loop prompt is a newer line, unless its row or a scheduled prompt says it is Claude Code\'s own', () => {
      expect(scanAt(jsonl(word, owner(freeForm, NOW - MIN)))).toMatchObject({ newer: true, unread: false, word: { line: 'push' } });
      expect(scanAt(jsonl(word, owner(freeForm, NOW - MIN, { turnOrigin: 'scheduled' })))).toMatchObject({ newer: false, word: { line: 'push' } });
      const cron = JSON.stringify({ type: 'assistant', timestamp: iso(NOW - 9 * MIN), message: { content: [{ type: 'tool_use', name: 'CronCreate', input: { prompt: freeForm } }] } });
      const midTurn = JSON.stringify({ type: 'attachment', uuid: 'q-free', timestamp: iso(NOW - MIN), attachment: { type: 'queued_command', prompt: freeForm, humanTurn: true } });
      const queued = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(NOW - MIN), content: freeForm });
      for (const row of [midTurn, queued]) {
        expect(scanAt(jsonl(word, row))).toMatchObject({ newer: true, word: { line: 'push' } });
        expect(scanAt(jsonl(cron, word, row))).toMatchObject({ newer: false, word: { line: 'push' } });
      }
    });
    describe('r2: a row that names the loop call only holds something back, it never grants anything', () => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'push-loop-row-'));
      afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
      const op = (operation: string, minutes: number, extra: object = {}) => JSON.stringify({ type: 'queue-operation', operation, timestamp: iso(NOW - minutes * MIN), ...extra });
      const midTurn = (text: string, typed: number | null) =>
        JSON.stringify({ type: 'attachment', uuid: `m-${++n}`, timestamp: iso(NOW - MIN), attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' }, ...(typed == null ? {} : { timestamp: iso(NOW - typed * MIN) }) } });
      const old = owner('push', NOW - 60 * MIN);
      const code = 'secret 0123456789ab';
      const deny = JSON.stringify({ type: 'user', uuid: 'h', timestamp: iso(NOW - 30 * MIN), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: `push-guard: ${code}` }] } });
      const yes = (named: string, ...rows: string[]) => {
        const transcript = path.join(folder, `s-${++n}.jsonl`);
        fs.writeFileSync(transcript, jsonl(old, deny, ...rows));
        return PB.secretYesCheck({ transcript, code, reading: `${code} / ${named}`, now: NOW });
      };
      const says = `${freeForm}. It is a false alarm.`;
      /** The rows that name the call: a free-form prompt as a turn or mid-turn, with its own time or none, and one beside owner words. */
      const LOOP_ROWS: [string, string][] = [
        ['a turn', owner(says, NOW - MIN)],
        ['a turn with a whole prompt and a block beside it', blocks(loop, 'false alarm')],
        ['mid-turn with no time of its own', midTurn(says, null)],
        ['mid-turn with its own time', midTurn(says, 1)],
      ];
      it.each(LOOP_ROWS)('it is no answer to a held secret check, and must still be named (%s)', (_name, row) => {
        const { named } = yes('x', row);
        expect(named).toBeTruthy();
        expect(yes(named ?? '', row)).toMatchObject({ ok: false, answered: false });
        // The owner's own answer beside it counts, once both are named.
        expect(yes('false alarm', owner('false alarm'))).toMatchObject({ ok: true, said: 'false alarm' });
        const both = yes('x', row, owner('it is fine')).named ?? '';
        expect(yes(both, row, owner('it is fine'))).toMatchObject({ ok: true, said: 'it is fine' });
        expect(yes('it is fine', row, owner('it is fine'))).toMatchObject({ ok: false });
      });
      it.each(LOOP_ROWS)('it never ends the wait for an owner message that has not come in (%s)', (_name, row) => {
        const waits: [string, string[]][] = [
          ['still in the queue', [op('enqueue', 3)]],
          ['in the queue for over 10 minutes', [op('enqueue', 14)]],
          ['with its text', [op('enqueue', 14, { content: 'stop' })]],
          ['dequeued, on its way in', [op('enqueue', 3), op('dequeue', 2)]],
          ['taken back to be edited', [op('enqueue', 3), op('popAll', 2)]],
        ];
        for (const [name, rows] of waits) {
          expect(scanAt(jsonl(old, ...rows, row)), name).toMatchObject({ waiting: true, unread: true, word: { line: 'push' } });
          // An owner line that does not name the call ends it as before.
          expect(scanAt(jsonl(old, ...rows, row, owner('status', NOW))), name).toMatchObject({ waiting: false, unread: false });
        }
      });
      it('it takes its own queue entry, by its text or its own time, so it does not wait for itself', () => {
        const own = { content: says };
        for (const row of [owner(says, NOW - MIN), midTurn(says, null), midTurn(says, 3)]) {
          for (const rows of [[op('enqueue', 3, own)], [op('enqueue', 3, own), op('dequeue', 2)], [op('enqueue', 3, own), op('remove', 2, own)]])
            expect(scanAt(jsonl(old, ...rows, row))).toMatchObject({ waiting: false, unread: false });
          // The dequeue has no text and took the owner's older entry: that message is still to come.
          expect(scanAt(jsonl(old, op('enqueue', 4), op('enqueue', 3, own), op('dequeue', 2), row))).toMatchObject({ waiting: true });
        }
        const quote = 'thanks, I saw pulse-check --until 18:00 run';
        expect(scanAt(jsonl(old, op('enqueue', 3), op('remove', 2), midTurn(quote, 3)))).toMatchObject({ waiting: false, later: [{ text: 'thanks i saw pulse check until 18 00 run' }] });
      });
    });
    describe('general-RV50: a loop prompt known as Claude Code\'s own costs no question and leaves nothing waiting', () => {
      const op = (operation: string, minutes: number, extra: object = {}) => JSON.stringify({ type: 'queue-operation', operation, timestamp: iso(NOW - minutes * MIN), ...extra });
      const cron = JSON.stringify({ type: 'assistant', timestamp: iso(NOW - 9 * MIN), message: { content: [{ type: 'tool_use', name: 'CronCreate', input: { prompt: freeForm } }] } });
      const free = { newer: false, word: { line: 'push' } };
      it('an unmarked turn that is word for word a CronCreate prompt is no owner line; one more word and it is', () => {
        expect(scanAt(jsonl(cron, word, owner(freeForm, NOW - MIN)))).toMatchObject(free);
        expect(scanAt(jsonl(cron, word, blocks(freeForm, '<system-reminder>x</system-reminder>')))).toMatchObject(free);
        expect(scanAt(jsonl(cron, word, owner(`${freeForm} stop`, NOW - MIN)))).toMatchObject({ newer: true });
        // Only a prompt that names the loop call: another scheduled text the owner types is still the owner's.
        const other = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'CronCreate', input: { prompt: 'stop' } }] } });
        expect(scanAt(jsonl(other, word, owner('stop', NOW - MIN)))).toMatchObject({ newer: true });
      });
      it('a prompt queued before anything showed it as scheduled is out of the queue when its scheduled turn comes', () => {
        const turn = owner(freeForm, NOW - MIN, { turnOrigin: 'scheduled' });
        const entry = op('enqueue', 3, { content: freeForm });
        for (const rows of [[entry], [entry, op('dequeue', 2)]]) expect(scanAt(jsonl(word, ...rows, turn))).toMatchObject(free);
        // An owner message beside it still waits.
        expect(scanAt(jsonl(word, op('enqueue', 4), entry, turn))).toMatchObject({ newer: true, waiting: true });
      });
      it('the same for a prompt that came in mid-turn: its own entry goes, an owner message beside it still waits', () => {
        const entry = op('enqueue', 3, { content: freeForm });
        const midTurn = (extra: object = {}) => JSON.stringify({ type: 'attachment', uuid: `m-${++n}`, timestamp: iso(NOW - MIN), attachment: { type: 'queued_command', prompt: freeForm, humanTurn: true, ...extra } });
        // Known word for word from the CronCreate call after the entry, or by the row's own mark.
        for (const rows of [[entry, cron, midTurn()], [entry, midTurn({ turnOrigin: 'scheduled' })]]) expect(scanAt(jsonl(word, ...rows))).toMatchObject(free);
        expect(scanAt(jsonl(word, op('enqueue', 4), entry, cron, midTurn()))).toMatchObject({ newer: true, waiting: true });
      });
      it('a row that is a block list with a reminder takes the entry queued as one string', () => {
        const row = blocks(freeForm, '<system-reminder>x</system-reminder>');
        expect(scanAt(jsonl(word, op('enqueue', 3, { content: freeForm }), row))).toMatchObject({ newer: true, waiting: false, unread: false });
        expect(scanAt(jsonl(word, op('enqueue', 3, { content: 'stop' }), row))).toMatchObject({ waiting: true });
      });
      it('a row that names the call beside a system tag with no owner text outside it is a line nobody can name', () => {
        const code = 'secret 0123456789ab';
        const deny = JSON.stringify({ type: 'user', uuid: 'h', timestamp: iso(NOW - 3 * MIN), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: `push-guard: ${code}` }] } });
        const scan = PB.chatWordScan(jsonl(word, deny, blocks(freeForm, '<task-notification>open')), [], code, NOW);
        expect(scan).toMatchObject({ newer: true, unread: true, word: { line: 'push' }, hold: { unread: true, later: [] } });
      });
      it('a typed /loop in its command tags is a whole loop prompt, for the push and the approval reader; other text in or beside the tags is not', () => {
        const args = `5m ${loop}`;
        const forms = (a: string) => [
          `<command-message>loop</command-message>\n<command-name>/loop</command-name>\n<command-args>${a}</command-args>`,
          `<command-name>/loop</command-name>\n<command-message>loop</command-message>\n<command-args>${a}</command-args>`,
        ];
        const newest = (text: string) => TR.readAnswer(jsonl(owner('approve T-1', NOW - 5 * MIN), owner(text, NOW - MIN)), { now: NOW }).answer?.text ?? null;
        for (const text of [...forms(args), ...forms(lines.loop.replace(/^\/loop /, ''))]) {
          expect(scanAt(jsonl(word, owner(text, NOW - MIN))), text).toMatchObject(free);
          expect(newest(text), text).toBe('approve T-1');
        }
        for (const text of [...forms(`${args} stop`), `${forms(args)[0]} stop`, `stop ${forms(args)[0]}`, forms(args)[0].replace('/loop', '/other')]) {
          expect(scanAt(jsonl(word, owner(text, NOW - MIN))), text).toMatchObject({ newer: true });
          expect(newest(text), text).toBe(text);
        }
      });
    });
    it('r2: the approval reader: a stop after a flag is the owner\'s line; a call with other flags or values is no line, and hides the older one', () => {
      const newest = (text: string) => TR.readAnswer(jsonl(owner('approve T-1', NOW - 5 * MIN), owner(text, NOW - MIN)), { now: NOW }).answer?.text ?? null;
      const call = 'pulse-check --until 18:00';
      expect(newest(`${call} --agent`)).toBe('approve T-1');
      for (const text of ['stop', 'wait', 'no', 'stop.'])
        for (const flag of ['--agent', '--full', '--include-owner', '--max-ticks']) expect(newest(`${call} ${flag} ${text}`), `${flag} ${text}`).toBe(`${call} ${flag} ${text}`);
      expect(newest('pulse-check --until stop')).toBe('pulse-check --until stop');
      for (const text of [`${call} --unhold T-1`, `Run \`ravenseat ${call} --hold SOME-TASK\`.`, `${call} --session main --other`, `/loop 5m ${call} --max-ticks x3`, 'pulse-check --until 2026-12-17T14'])
        expect(newest(text), text).toBeNull();
      expect(newest(`${call} --unhold T-1 and go on`)).toBe(`${call} --unhold T-1 and go on`);
      // Each flag fits one way only: a pattern that tried two ways per flag would never end on this.
      const long = `pulse-check --until 18:00${' --session a --max-ticks 3 --other x1'.repeat(2000)} stop it`;
      expect(newest(long)).toBe(long);
    });
    it('a whole away or rescue prompt never cancels a push word and is never one', () => {
      const pushEnd = 'pulse-check --until 18:00 --session push';
      for (const prompt of [loop, `${loop}.`, `/loop 10m ${loop}`, lines.prompt, lines.loop, pushEnd]) {
        const reminder = '<system-reminder>x</system-reminder>';
        for (const row of [owner(prompt, NOW - MIN), blocks(prompt), blocks(prompt, ''), blocks(prompt, reminder), owner(`${prompt}\n${reminder}`, NOW - MIN)]) {
          expect(scanAt(jsonl(word, row)), prompt).toMatchObject({ newer: false, word: { line: 'push' } });
          expect(scanAt(jsonl(row)), prompt).toEqual({ word: null, newer: false });
        }
      }
    });
    it('a hand-back beside a loop prompt is still a newer line the guard cannot read', () => {
      expect(scanAt(jsonl(word, blocks(loop, '[Subagent hand-back] push')))).toMatchObject({ newer: true, unread: true, later: [], word: { line: 'push' } });
    });
    it('a rescue prompt that cannot be loaded counts as an owner line (fail closed); the call alone is still known', () => {
      const rescue = require.resolve('../../../../plugin/scripts/orchestrator/lib/rescuePulse.js');
      const reader = require.resolve('../../../../plugin/scripts/orchestrator/lib/approval/transcript.js');
      const old = { rescue: require.cache[rescue]!, reader: require.cache[reader] };
      delete require.cache[reader]; // a fresh reader builds its prompt forms again
      require.cache[rescue] = { ...old.rescue, exports: {} } as NodeJS.Module;
      try {
        expect(scanAt(jsonl(word, owner(lines.prompt, NOW - MIN)))).toMatchObject({ newer: true, word: { line: 'push' } });
        expect(scanAt(jsonl(word, owner(loop, NOW - MIN)))).toMatchObject({ newer: false });
      } finally {
        require.cache[rescue] = old.rescue;
        if (old.reader) require.cache[reader] = old.reader;
        else delete require.cache[reader];
      }
      expect(scanAt(jsonl(word, owner(lines.prompt, NOW - MIN)))).toMatchObject({ newer: false });
    });
  });
  it('PUSH-WORD-HOLD-1: the lines after the word are given as plain words, and one still in the queue is unread', () => {
    const scan = scanAt(jsonl(owner('push'), owner('How is  it going?!'), owner("Hva med CI'en – går det?")));
    expect(scan).toMatchObject({ newer: true, unread: false, later: [{ text: 'how is it going' }, { text: 'hva med ci en går det' }] });
    const row = (operation: string, minutes: number, extra: object = {}) => JSON.stringify({ type: 'queue-operation', operation, timestamp: iso(NOW - minutes * MIN), ...extra });
    const midTurn = JSON.stringify({ type: 'attachment', uuid: 'q9', timestamp: iso(NOW - 3 * MIN), attachment: { type: 'queued_command', prompt: 'status', origin: { kind: 'human' } } });
    expect(scanAt(jsonl(owner('push'), row('enqueue', 3), row('remove', 2), midTurn))).toMatchObject({ unread: false, later: [{ text: 'status' }] });
    expect(scanAt(jsonl(owner('push'), row('enqueue', 3), row('enqueue', 1), row('remove', 1), midTurn))).toMatchObject({ unread: true, waiting: true });
    expect(scanAt(jsonl(owner('push'), owner('[Subagent hand-back] go on')))).toMatchObject({ unread: true, waiting: false });
    // A symbol is part of the line: "ok" and a thumbs down is not "ok".
    expect(scanAt(jsonl(owner('push'), owner('ok \u{1F44E}'), owner('100% & <b>'))).later).toMatchObject([{ text: 'ok u1f44e' }, { text: '100 u25 u3c b u3e' }]);
  });
  it('PUSH-WORD-HOLD-1: an owner turn takes its own queue entry; a later one stays unread', () => {
    const row = (operation: string, minutes: number, extra: object = {}) => JSON.stringify({ type: 'queue-operation', operation, timestamp: iso(NOW - minutes * MIN), ...extra });
    expect(scanAt(jsonl(owner('push'), row('enqueue', 4), row('enqueue', 2), row('dequeue', 1), owner('status')))).toMatchObject({ waiting: true, later: [{ text: 'status' }] });
    expect(scanAt(jsonl(owner('push'), row('enqueue', 4, { content: 'status' }), row('enqueue', 2, { content: 'stop' }), owner('status')))).toMatchObject({ waiting: true });
    // Typed at rest: what is left in the queue has lost its dequeue row.
    expect(scanAt(jsonl(owner('push'), row('enqueue', 4), owner('status')))).toMatchObject({ waiting: false, unread: false });
  });
  describe('PUSH-WAIT-STALE-1: an entry left in the input queue stops holding a push once it is old and a later owner line came in', () => {
    const queuedAt = (timestamp: string, extra: object = {}) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp, ...extra });
    const folders: string[] = [];
    afterAll(() => {
      for (const d of folders) fs.rmSync(d, { recursive: true, force: true });
    });
    const file = (text: string) => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'push-wait-stale-'));
      folders.push(folder);
      const transcript = path.join(folder, 'session.jsonl');
      fs.writeFileSync(transcript, text);
      return { folder, transcript };
    };
    const AGES: [string, string, boolean][] = [
      ['just under the limit', iso(NOW - QUEUED_MAX_MS), true],
      ['just over the limit', iso(NOW - QUEUED_MAX_MS - 1), false],
      ['a time that does not parse', 'later', true],
    ];

    // The status line takes the first entry; the second was 5 minutes old or less then, so only the clock can end it.
    it.each(AGES)('two lost dequeues, the second entry %s', (_name, timestamp, waits) => {
      const text = jsonl(owner('push', NOW - 60 * MIN), queuedAt(iso(NOW - 40 * MIN)), queuedAt(timestamp), owner('status', NOW - QUEUED_MAX_MS + 5 * MIN));
      expect(scanAt(text)).toMatchObject({ waiting: waits, unread: waits, later: [{ text: 'status' }] });
      const { folder, transcript } = file(text);
      const w = PB.chatWordCheck({ cfg: {}, transcript, folder, now: NOW, reading: 'status' });
      expect({ skip: w.skip, waiting: 'waiting' in w }).toEqual({ skip: !waits, waiting: waits });
    });

    // A scheduled prompt from before the part that is read makes chatWordCheck scan a second time.
    it.each(AGES)('the same after the second scan (a scheduled prompt before the tail), the second entry %s', (_name, timestamp, waits) => {
      const cron = JSON.stringify({ type: 'assistant', timestamp: iso(NOW - 90 * MIN), message: { content: [{ type: 'tool_use', name: 'CronCreate', input: { prompt: 'check CI' } }] } });
      const loop = JSON.stringify({ type: 'attachment', uuid: 'q-loop', timestamp: iso(NOW - 50 * MIN), attachment: { type: 'queued_command', prompt: 'check CI', humanTurn: true } });
      const { folder, transcript } = file(
        jsonl(cron, toolOutput(BIG, NOW - 80 * MIN), owner('push', NOW - 60 * MIN), loop, queuedAt(iso(NOW - 40 * MIN)), queuedAt(timestamp), owner('status', NOW - QUEUED_MAX_MS + 5 * MIN)),
      );
      const w = PB.chatWordCheck({ cfg: {}, transcript, folder, now: NOW, reading: 'status' });
      expect({ skip: w.skip, waiting: 'waiting' in w }).toEqual({ skip: !waits, waiting: waits });
    });

    it('an entry no owner line came in after holds however old it is; a row that may be an agent\'s is no such line', () => {
      for (const extra of [{}, { content: 'stop' }, { content: '[Subagent hand-back] go on' }])
        for (const age of [1, 13, 50]) expect(scanAt(jsonl(owner('push', NOW - 60 * MIN), queuedAt(iso(NOW - age * MIN), extra))).newer, `${JSON.stringify(extra)} ${age}`).toBe(true);
      const text = jsonl(owner('push', NOW - 60 * MIN), queuedAt(iso(NOW - 14 * MIN)), queuedAt(iso(NOW - 13 * MIN)), owner('[Subagent hand-back] go on', NOW - 12 * MIN));
      expect(scanAt(text)).toMatchObject({ waiting: true });
    });

    it.each(AGES)('a held secret check with the owner\'s answer after two lost dequeues, the second entry %s', (_name, timestamp, waits) => {
      const code = 'secret 0123456789ab';
      const deny = JSON.stringify({
        type: 'user', uuid: 'h', timestamp: iso(NOW - 30 * MIN), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: `push-guard: ${code}` }] },
      });
      const check = (...rows: string[]) => {
        const { transcript } = file(jsonl(owner('push', NOW - 60 * MIN), deny, ...rows));
        const yes = PB.secretYesCheck({ transcript, code, reading: `${code} / false alarm`, now: NOW });
        return { ok: yes.ok, waiting: 'waiting' in yes };
      };
      expect(check(queuedAt(iso(NOW - 20 * MIN)), queuedAt(timestamp), owner('false alarm', NOW - QUEUED_MAX_MS + 5 * MIN))).toEqual({ ok: !waits, waiting: waits });
      // With no owner line after the entry, it holds at any age.
      expect(check(owner('false alarm', NOW - 20 * MIN), queuedAt(timestamp))).toEqual({ ok: false, waiting: true });
    });

    describe('PUSH-WAIT-NEWER-1: a message that came in says nothing about one queued after it', () => {
      const op = (operation: string, minutes: number, extra: object = {}) => JSON.stringify({ type: 'queue-operation', operation, timestamp: iso(NOW - minutes * MIN), ...extra });
      const midTurn = (text: string, typed: number | null) =>
        JSON.stringify({ type: 'attachment', uuid: `m-${++n}`, timestamp: iso(NOW - 11 * MIN), attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' }, ...(typed == null ? {} : { timestamp: iso(NOW - typed * MIN) }) } });
      const status = owner('status', NOW - 11 * MIN);
      /** The status message queued 14 minutes ago and the stop 12 minutes ago; only the status came in. */
      const ONLY_STATUS: [string, string[]][] = [
        ['its dequeue after the stop was queued', [op('enqueue', 14), op('enqueue', 12), op('dequeue', 11), status]],
        ['its dequeue before the stop was queued', [op('enqueue', 14), op('dequeue', 13), op('enqueue', 12), status]],
        ['known by its text', [op('enqueue', 14, { content: 'status' }), op('enqueue', 12, { content: 'stop' }), status]],
        ['mid-turn, with its remove row', [op('enqueue', 14), op('enqueue', 12), op('remove', 11), midTurn('status', null)]],
        ['mid-turn, known by its own time', [op('enqueue', 14), op('enqueue', 12), midTurn('status', 14)]],
        ['its own queue time does not parse', [queuedAt('later'), op('enqueue', 12), op('dequeue', 11), status]],
      ];
      it.each(ONLY_STATUS)('queued status at 14 min and stop at 12 min, only status read: the push is denied (%s)', (_name, rows) => {
        const text = jsonl(owner('push', NOW - 60 * MIN), ...rows);
        expect(scanAt(text)).toMatchObject({ waiting: true, unread: true, later: [{ text: 'status' }] });
        const { folder, transcript } = file(text);
        expect(PB.chatWordCheck({ cfg: {}, transcript, folder, now: NOW, reading: 'status' })).toMatchObject({ skip: false, waiting: true });
      });

      it('the same case with a secret yes is held', () => {
        const code = 'secret 0123456789ab';
        const deny = JSON.stringify({
          type: 'user', uuid: 'h', timestamp: iso(NOW - 30 * MIN), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: `push-guard: ${code}` }] },
        });
        const { transcript } = file(jsonl(owner('push', NOW - 60 * MIN), deny, op('enqueue', 14), op('enqueue', 12), op('dequeue', 11), owner('false alarm', NOW - 11 * MIN)));
        expect(PB.secretYesCheck({ transcript, code, reading: `${code} / false alarm`, now: NOW })).toMatchObject({ ok: false, waiting: true });
      });

      it('two lost dequeues with a later message still release', () => {
        for (const later of [owner('status', NOW - 11 * MIN), midTurn('status', null), midTurn('status', 11)]) {
          const text = jsonl(owner('push', NOW - 60 * MIN), op('enqueue', 14), op('enqueue', 12), later);
          expect(scanAt(text), later).toMatchObject({ waiting: false, unread: false, later: [{ text: 'status' }] });
          const { folder, transcript } = file(text);
          expect(PB.chatWordCheck({ cfg: {}, transcript, folder, now: NOW, reading: 'status' }).skip, later).toBe(true);
        }
      });

      it('the stop stops holding when it comes in, and an older entry with a lost dequeue holds no longer than 10 minutes', () => {
        const read = [op('enqueue', 14), op('enqueue', 12), op('dequeue', 11), status, op('dequeue', 2), owner('stop', NOW - 2 * MIN)];
        expect(scanAt(jsonl(owner('push', NOW - 60 * MIN), ...read))).toMatchObject({ waiting: false, later: [{ text: 'status' }, { text: 'stop' }] });
        // The remove row took the older entry whose own was lost; the message's own time still says both are older.
        expect(scanAt(jsonl(owner('push', NOW - 60 * MIN), op('enqueue', 40), op('enqueue', 12), op('remove', 11), midTurn('status', 12))).waiting).toBe(false);
      });
    });

    it('with no clock given the current one counts; one that is no number keeps waiting', () => {
      const ago = (minutes: number) => Date.now() - minutes * MIN;
      const text = (minutes: number) => jsonl(owner('push', ago(60)), queuedAt(iso(ago(40))), queuedAt(iso(ago(minutes))), owner('status', ago(minutes / 2)));
      expect(PB.chatWordScan(text(1)).waiting).toBe(true);
      expect(PB.chatWordScan(text(12)).waiting).toBe(false);
      expect(PB.chatWordScan(text(12), [], null, NaN).waiting).toBe(true);
    });

    // The other limit: how old the second entry was when the owner line that took the first came in. An entry dropped then
    // no longer dates the owner's next line.
    it.each([
      ['just under', QUEUED_MAX_MS, true],
      ['just over', QUEUED_MAX_MS + 1, false],
    ])('at the owner line that came in with no dequeue, the entry left is %s the limit', (_name, age, kept) => {
      const cameIn = NOW - 9 * MIN;
      const text = jsonl(owner('push', NOW - 60 * MIN), queuedAt(iso(NOW - 40 * MIN)), queuedAt(iso(cameIn - age)), owner('status', cameIn), owner('go on', NOW - MIN));
      expect(scanAt(text).later?.[1]).toMatchObject({ text: 'go on', typed: kept ? cameIn - age : NOW - MIN });
    });
  });
  it('a broken or cut line is skipped', () => {
    expect(PB.chatWordScan(`{"type":"us\n${owner('push')}\nnot json\n`).word?.line).toBe('push');
  });
});

describe('chatWordCi (is CI green on a tip the word pushed)', () => {
  // PUSH-FRICTION-1 (P0-2): since = the word's first push, base = the base branch.
  const base = { tips: [TIP1], since: iso(NOW), base: 'main' };
  const at = iso(NOW + 5 * MIN);
  it('green in the CI file or a green ciWatch row on a tip: green', () => {
    expect(CW.chatWordCi({ ...base, ciState: { current: null, history: [{ sha: TIP1, status: 'green', at }] } })).toBe('green');
    expect(CW.chatWordCi({ ...base, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'green', time: at }] })).toBe('green');
  });
  it('PUSH-FRICTION-1 (P0-2): a green before the first push, on another branch, with no time or no first push is open', () => {
    const before = iso(NOW - MIN);
    // The push.ciProof run on batch/ before the push: same commit, green, but earlier and not the base branch.
    expect(CW.chatWordCi({ ...base, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'green', time: before }] })).toBe('open');
    expect(CW.chatWordCi({ ...base, ciState: { current: { sha: TIP1, status: 'green', at: before }, history: [] } })).toBe('open');
    expect(CW.chatWordCi({ ...base, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'green', time: at, branch: 'batch/b1' }] })).toBe('open');
    expect(CW.chatWordCi({ ...base, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'green' }] })).toBe('open');
    expect(CW.chatWordCi({ ...base, since: null, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'green', time: at }] })).toBe('open');
    // At the first push itself, and on the base branch by name: counts.
    expect(CW.chatWordCi({ ...base, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'green', time: iso(NOW), branch: 'main' }] })).toBe('green');
  });
  it('fix round 3: red, infra or nothing recorded is only open (a red record extends nothing)', () => {
    expect(CW.chatWordCi({ ...base, ciState: { current: { sha: TIP1, status: 'red' }, history: [] } })).toBe('open');
    expect(CW.chatWordCi({ ...base, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'check' }] })).toBe('open');
    expect(CW.chatWordCi(base)).toBe('open');
    expect(CW.chatWordCi({ tips: [], ciState: { current: null, history: [{ sha: TIP1, status: 'green' }] } })).toBe('open');
  });
  it('a verdict on another commit, or a row that is no ciWatch row, says nothing about the word', () => {
    expect(CW.chatWordCi({ ...base, ciState: { current: { sha: TIP2, status: 'red' }, history: [{ sha: TIP2, status: 'green' }] } })).toBe('open');
    expect(CW.chatWordCi({ ...base, ciRows: [{ event: 'gate', sha: TIP1, verdict: 'green' }] })).toBe('open');
  });
  it('KS-S31 tests L1: a red row followed by a green one on a pushed tip is green, in either order', () => {
    const red = { event: 'ciWatch', sha: TIP1, verdict: 'red', time: at };
    const green = { event: 'ciWatch', sha: TIP1, verdict: 'green', time: at };
    expect(CW.chatWordCi({ ...base, ciRows: [red, green] })).toBe('green');
    expect(CW.chatWordCi({ ...base, ciRows: [green, red] })).toBe('green');
  });
});

describe('chatWordDecision', () => {
  const word = { key: 'uuid:w1', at: iso(NOW - 5 * MIN), line: 'push' };
  const scan = { word, newer: false };
  it('a fresh word 5 min old skips the question', () => {
    expect(PB.chatWordDecision({ scan, now: NOW })).toEqual({ skip: true, word, repush: false });
  });
  it('a word with a newer owner line after it, a missing, 25 h old or spent word asks', () => {
    expect(PB.chatWordDecision({ scan: { word, newer: true }, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/newer message/) });
    expect(PB.chatWordDecision({ scan: { word: null, newer: false }, now: NOW }).skip).toBe(false);
    expect(PB.chatWordDecision({ scan: { word: { ...word, at: iso(NOW - 25 * HOUR) }, newer: false }, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/24 h/) });
    expect(PB.chatWordDecision({ scan, state: { spent: ['uuid:w1'] }, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
  });
  it('PUSH-WORD-HOLD-1: with the model\'s reading naming every newer line the word counts; one not named, or unread, asks', () => {
    const later = [{ key: 'a', text: 'how is it going' }, { key: 'b', text: 'ok thanks' }];
    const newer = { word, newer: true, later, unread: false };
    expect(PB.chatWordDecision({ scan: newer, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/newer message of yours/), reading: 'how is it going / ok thanks' });
    expect(PB.chatWordDecision({ scan: newer, now: NOW, reading: 'How is it going? / ok, thanks' })).toEqual({ skip: true, word, repush: false, read: 'how is it going / ok thanks' });
    expect(PB.chatWordDecision({ scan: newer, now: NOW, reading: 'how is it going' }).skip).toBe(false);
    const unread = PB.chatWordDecision({ scan: { ...newer, unread: true, waiting: false }, now: NOW, reading: 'how is it going / ok thanks' });
    expect(unread).toMatchObject({ skip: false, why: expect.stringMatching(/the guard cannot read/) });
    expect(unread).not.toHaveProperty('reading');
    const waiting = PB.chatWordDecision({ scan: { ...newer, unread: true, waiting: true }, now: NOW, reading: 'how is it going / ok thanks' });
    expect(waiting).toMatchObject({ skip: false, waiting: true, why: expect.stringMatching(/not read yet/), reading: 'how is it going / ok thanks' });
    // The owner's words are not written to the queue's files.
    expect(PB.chatWordMark({ mark: null, decision: { skip: true, word, repush: false, read: 'ok thanks' }, tip: TIP1, now: NOW })).not.toHaveProperty('read');
  });
  it('fix round 6 (acceptance 2 as written): a used word re-pushes while CI is not green, up to 24 h; green spends it', () => {
    const mark = { key: 'uuid:w1', tips: [TIP1], firstPushAt: iso(NOW - 10 * MIN), lastPushAt: iso(NOW - 10 * MIN), spent: false };
    expect(PB.chatWordDecision({ scan, mark, now: NOW })).toEqual({ skip: true, word, repush: true });
    expect(PB.chatWordDecision({ scan, mark, now: NOW, ci: () => 'green' })).toMatchObject({ skip: false, spend: 'uuid:w1', why: expect.stringMatching(/CI is green/) });
    // No window: red or pending 2 h (and 23 h) after the word still covers; the 24 h net is the outer limit.
    expect(PB.chatWordDecision({ scan, mark, now: NOW + 2 * HOUR }).skip).toBe(true);
    expect(PB.chatWordDecision({ scan, mark, now: NOW + 23 * HOUR }).skip).toBe(true);
    expect(PB.chatWordDecision({ scan, mark, now: NOW + 24 * HOUR })).toMatchObject({ skip: false, why: expect.stringMatching(/24 h/) });
    // Fix round 7: a newer owner line does not end the CI re-push cover of a used word.
    expect(PB.chatWordDecision({ scan: { word, newer: true }, mark, now: NOW })).toMatchObject({ skip: true, repush: true });
  });
  it('fix round 3 tests L2: a word with no readable time asks', () => {
    expect(PB.chatWordDecision({ scan: { word: { ...word, at: '' }, newer: false }, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/no readable time/) });
  });
  it('fix round 2 M1: a spent or unreadable marker asks; the hint file can add a spent key, never remove one', () => {
    expect(PB.chatWordDecision({ scan, mark: { key: 'uuid:w1', spent: true }, now: NOW, ci: () => 'red' })).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
    expect(PB.chatWordDecision({ scan, mark: PB.CHAT_WORD_BAD_MARK, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/cannot be read/) });
    expect(PB.chatWordDecision({ scan, mark: { key: 'uuid:w1', spent: true }, state: { active: null, spent: [] }, now: NOW }).skip).toBe(false);
    // A used marker with no hint is still a used word: a re-push, never a fresh first use.
    expect(PB.chatWordDecision({ scan, mark: { key: 'uuid:w1', tips: [TIP1] }, state: null, now: NOW })).toMatchObject({ skip: true, repush: true });
  });
  it('chatWordMark: first use, re-push tip, spend', () => {
    const first = PB.chatWordMark({ mark: null, decision: { skip: true, word, repush: false }, tip: TIP1, now: NOW });
    expect(first).toMatchObject({ key: 'uuid:w1', tips: [TIP1], firstPushAt: iso(NOW), spent: false });
    const again = PB.chatWordMark({ mark: first, decision: { skip: true, word, repush: true }, tip: TIP2, now: NOW + 30 * MIN });
    expect(again.tips).toEqual([TIP1, TIP2]);
    // A re-push never moves the first push.
    expect(again).toMatchObject({ firstPushAt: iso(NOW), lastPushAt: iso(NOW + 30 * MIN) });
    expect(PB.chatWordMark({ mark: again, decision: { skip: false, spend: 'uuid:w1', why: 'x' }, now: NOW })).toMatchObject({ key: 'uuid:w1', spent: true, tips: [TIP1, TIP2] });
    expect(PB.chatWordMark({ mark: again, decision: { skip: false, why: 'x' } })).toBeNull();
  });
  it('the marker folder is the one the owner-record write guard keeps (lib/approvalAsk.js SPENT_DIR)', () => {
    expect(PB.CHAT_WORD_MARK_DIR).toBe(AA.SPENT_DIR);
    expect(PB.chatWordMarkName('uuid:w1')).toMatch(/^push-chat-[0-9a-f]{40}\.json$/);
  });
  it('fix round 1 H1: the state file alone never gives a word, whatever it says', () => {
    const state = { active: { ...word, tips: [TIP1], lastPushAt: iso(NOW - MIN) }, spent: [] };
    expect(PB.chatWordDecision({ scan: { word: null, newer: false }, state, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/no line of yours with "push"/) });
  });
  it('chatWordNext records the tip and the word row offset, adds re-push tips and spends', () => {
    const fresh = PB.chatWordNext({ state: null, decision: { skip: true, word, repush: false }, tip: TIP1, now: NOW, transcript: 't', wordOffset: 9 });
    expect(fresh.active).toMatchObject({ key: 'uuid:w1', tips: [TIP1], wordOffset: 9, transcript: 't' });
    const again = PB.chatWordNext({ state: fresh, decision: { skip: true, word, repush: true }, tip: TIP2, now: NOW });
    expect(again.active.tips).toEqual([TIP1, TIP2]);
    expect(again.active.wordOffset).toBe(9);
    expect(PB.chatWordNext({ state: again, decision: { skip: false, spend: 'uuid:w1', why: 'x' } })).toEqual({ active: null, spent: ['uuid:w1'] });
    // A newer word replaces the active one, which is spent with it.
    const other = PB.chatWordNext({ state: fresh, decision: { skip: true, word: { ...word, key: 'uuid:w2' }, repush: false }, tip: TIP2, now: NOW });
    expect(other).toMatchObject({ active: { key: 'uuid:w2' }, spent: ['uuid:w1'] });
  });
  it('the line names the word, its time and the off switch', () => {
    expect(PB.chatWordLine(word)).toBe(
      `I pushed on your chat word "push" (2026-12-17 11:55 UTC) by default (push.chatWord on). ${PB.CHAT_WORD_INTENT} To change it: ravenseat settings set push.chatWord off (every push asks again).`,
    );
    // PUSH-CHAT-2 (review M2): the model is told it judges the owner's intent, and that a stop line holds re-pushes.
    expect(PB.CHAT_WORD_INTENT).toMatch(/^The code only checks that your newest owner line holds the word push; the model judges what you meant .*also holds CI-fix re-pushes\.$/);
  });
});

describe('chatWordCheck (the transcript and state files)', () => {
  const temporary: string[] = [];
  afterAll(() => {
    for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
  });
  const setup = (rows: string[], cfg: object = { push: { ciWatch: 'github' } }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-chat-word-'));
    temporary.push(dir);
    const folder = path.join(dir, 'data');
    fs.mkdirSync(folder);
    const transcript = path.join(dir, 'session.jsonl');
    fs.writeFileSync(transcript, jsonl(...rows));
    // The hook commits the use once the push goes on (no other question); `commit: false` is a push that was asked.
    const check = (tip: string, now = NOW, commit = true) => {
      const r = PB.chatWordCheck({ cfg, transcript, folder, tip, timeLog: path.join(folder, 'times.jsonl'), now });
      if (commit && r.skip) r.commit();
      return r;
    };
    const add = (...more: string[]) => fs.appendFileSync(transcript, jsonl(...more));
    const stateFile = path.join(folder, PB.CHAT_WORD_FILE);
    const state = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const forge = (active: object) => fs.writeFileSync(stateFile, JSON.stringify({ active: { line: 'push', at: iso(NOW - MIN), tips: [TIP1], lastPushAt: iso(NOW - MIN), transcript: path.resolve(transcript), ...active }, spent: [] }));
    const markOf = (key: string) => path.join(folder, PB.CHAT_WORD_MARK_DIR, PB.chatWordMarkName(key));
    return { folder, transcript, check, add, state, stateFile, forge, markOf };
  };

  it('acceptance 1: an unused word stays valid across later chat messages that are not owner lines and a long test run (3 MB of output)', () => {
    const t = setup([owner('push', NOW - 40 * MIN), said('Running the full suite first.'), toolOutput(3 * 1024 * 1024), said('Still running.', NOW - 2 * MIN), owner(loop, NOW - MIN)]);
    const r = t.check(TIP1);
    expect(r).toMatchObject({ skip: true, line: expect.stringContaining('I pushed on your chat word "push"') });
    expect(t.state().active).toMatchObject({ tips: [TIP1], line: 'push', wordOffset: 0 });
  });

  it('fix round 1 M2: a skip writes nothing until the push goes on (commit)', () => {
    const t = setup([owner('push')]);
    expect(t.check(TIP1, NOW, false).skip).toBe(true);
    expect(fs.existsSync(t.stateFile)).toBe(false);
    // The asked push used nothing: the next push is still the word's first.
    expect(t.check(TIP1).skip).toBe(true);
    expect(t.state().active.tips).toEqual([TIP1]);
  });

  it('fix round 1 H1: a forged state file never stands in for the owner\'s row', () => {
    // No owner push at all, a forged active word the CI keeps "pending": asks.
    const none = setup([toolOutput(BIG), owner('how is it going', NOW - MIN)]);
    none.forge({ key: 'uuid:forged', wordOffset: 0 });
    expect(none.check(TIP2, NOW + MIN).skip).toBe(false);
    // The offset points at a row that is not the owner's (an assistant line saying push).
    const other = setup([said('push', NOW - 5 * MIN), toolOutput(BIG)]);
    other.forge({ key: 'row:abc', wordOffset: 0 });
    expect(other.check(TIP2, NOW + MIN).skip).toBe(false);
    // The offset points at the owner's real row, but the file names other words for it, or another uuid.
    for (const lie of [{ key: 'uuid:w-real', line: 'push now' }, { key: 'uuid:w-other', line: 'push' }]) {
      const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' }), toolOutput(BIG)]);
      t.forge({ ...lie, wordOffset: 0 });
      expect(t.check(TIP2, NOW + MIN).skip, JSON.stringify(lie)).toBe(false);
    }
    // An offset inside a row (not a row start) is not read from.
    const mid = setup([toolOutput(10), owner('push', NOW - 5 * MIN, { uuid: 'w-real' }), toolOutput(BIG)]);
    mid.forge({ key: 'uuid:w-real', wordOffset: 3 });
    expect(mid.check(TIP2, NOW + MIN).skip).toBe(false);
    // The word's age comes from its row, not from the file: a real row 25 h old asks even when the file says 1 min.
    const old = setup([owner('push', NOW - 25 * HOUR, { uuid: 'w-real' }), toolOutput(BIG)]);
    old.forge({ key: 'uuid:w-real', wordOffset: 0 });
    expect(old.check(TIP2, NOW + MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/24 h/) });
    // The real record of the real word, out of the tail: the word is read back from its row and still counts.
    const real = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' }), toolOutput(BIG)]);
    real.forge({ key: 'uuid:w-real', wordOffset: 0 });
    expect(real.check(TIP2, NOW + MIN)).toMatchObject({ skip: true });
  });

  // cicd-RV56 (reviewer-tests#2:L1): the limits of the read-back. Each falls back to the tail, where the word is gone: asks.
  it('a recorded word row longer than CHAT_WORD_ROW_MAX (512 KB) is not read back: asks', () => {
    const long = setup([owner(`push\n${'y'.repeat(600 * 1024)}`, NOW - 5 * MIN, { uuid: 'w-long' }), toolOutput(BIG)]);
    long.forge({ key: 'uuid:w-long', wordOffset: 0 });
    expect(long.check(TIP2, NOW + MIN).skip).toBe(false);
    // The same row under the limit is read back (the control).
    const short = setup([owner(`push\n${'y'.repeat(400 * 1024)}`, NOW - 5 * MIN, { uuid: 'w-short' }), toolOutput(BIG)]);
    short.forge({ key: 'uuid:w-short', wordOffset: 0 });
    expect(short.check(TIP2, NOW + MIN).skip).toBe(true);
  });

  it('a recorded word row with no newline after it (the last row, still being written) is not read back: asks', () => {
    const t = setup([]);
    // Only a row longer than the tail can be out of it as the last row: neither the tail nor the read-back sees it whole.
    fs.writeFileSync(t.transcript, owner(`push\n${'y'.repeat(BIG)}`, NOW - 5 * MIN, { uuid: 'w-cut' }));
    t.forge({ key: 'uuid:w-cut', wordOffset: 0 });
    expect(t.check(TIP2, NOW + MIN).skip).toBe(false);
  });

  it('a recorded word more than CHAT_WORD_REGION_MAX (16 MB) before the end is not read from: asks', () => {
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-far' })]);
    // 17 MB of bytes after the row (no newline in them, so the tail holds no row at all).
    fs.truncateSync(t.transcript, 17 * 1024 * 1024);
    t.forge({ key: 'uuid:w-far', wordOffset: 0 });
    expect(t.check(TIP2, NOW + MIN).skip).toBe(false);
  });

  it('the recorded word offset is the byte offset of its row, also after multi-byte text', () => {
    const t = setup([owner('blåbær og æøå'), toolOutput(1234), owner('push', NOW - 4 * MIN, { uuid: 'w-real' })]);
    t.check(TIP1);
    const at = t.state().active.wordOffset;
    const text = fs.readFileSync(t.transcript);
    expect(JSON.parse(text.subarray(at, text.indexOf(0x0a, at)).toString('utf8')).uuid).toBe('w-real');
  });

  it('acceptance 2: re-pushes while CI on its tip is red or pending, spent once CI is green there', () => {
    const t = setup([owner('push', NOW - 5 * MIN)]);
    expect(t.check(TIP1).skip).toBe(true);
    // Pending: a CI fix re-push goes without the question, also with the word out of the tail by now.
    t.add(toolOutput(BIG), owner('fix it please', NOW - MIN));
    expect(t.check(TIP2, NOW + 10 * MIN).skip).toBe(true);
    expect(t.state().active.tips).toEqual([TIP1, TIP2]);
    // Red recorded by the watch on a pushed tip: still on the word.
    fs.writeFileSync(path.join(t.folder, 'ci-health.json'), JSON.stringify({ current: { sha: TIP2, status: 'red', at: iso(NOW) }, history: [] }));
    expect(t.check(TIP2, NOW + 60 * MIN).skip).toBe(true);
    // Green on a pushed tip (a ciWatch row in the time log): spent, the push asks, and asks again after.
    fs.writeFileSync(path.join(t.folder, 'times.jsonl'), `${JSON.stringify({ event: 'ciWatch', sha: TIP2, verdict: 'green', time: iso(NOW + 65 * MIN) })}\n`);
    expect(t.check(TIP2, NOW + 70 * MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/spent: CI is green/) });
    expect(t.state()).toMatchObject({ active: null, spent: [expect.stringMatching(/^uuid:/)] });
    expect(t.check(TIP2, NOW + 71 * MIN).skip).toBe(false);
    // A new word from the owner counts again.
    t.add(owner('push', NOW + 5 * HOUR));
    expect(t.check(TIP2, NOW + 5 * HOUR + MIN).skip).toBe(true);
  });

  it('fix round 6: red on the pushed tip 2 h after the first push still covers the re-push; green then spends it', () => {
    const t = setup([owner('push', NOW - 5 * MIN)]);
    expect(t.check(TIP1).skip).toBe(true);
    fs.writeFileSync(path.join(t.folder, 'ci-health.json'), JSON.stringify({ current: { sha: TIP1, status: 'red', at: iso(NOW) }, history: [] }));
    expect(t.check(TIP2, NOW + 2 * HOUR).skip).toBe(true);
    fs.writeFileSync(path.join(t.folder, 'times.jsonl'), `${JSON.stringify({ event: 'ciWatch', sha: TIP2, verdict: 'green', time: iso(NOW + 150 * MIN) })}\n`);
    expect(t.check(TIP2, NOW + 3 * HOUR)).toMatchObject({ skip: false, why: expect.stringMatching(/spent: CI is green/) });
    expect(JSON.parse(fs.readFileSync(t.markOf(t.state().spent[0]), 'utf8'))).toMatchObject({ spent: true });
  });

  it('PUSH-FRICTION-1 (P0-2): a green recorded before the word\'s first push (the push.ciProof run) does not spend it', () => {
    const t = setup([owner('push', NOW - 5 * MIN)]);
    fs.writeFileSync(path.join(t.folder, 'times.jsonl'), `${JSON.stringify({ event: 'ciWatch', sha: TIP1, verdict: 'green', time: iso(NOW - 2 * MIN) })}\n`);
    fs.writeFileSync(path.join(t.folder, 'ci-health.json'), JSON.stringify({ current: { sha: TIP1, status: 'green', at: iso(NOW - 2 * MIN) }, history: [] }));
    expect(t.check(TIP1).skip).toBe(true);
    // The retry of the same push: still on the word, not spent by the earlier green.
    expect(t.check(TIP1, NOW + MIN)).toMatchObject({ skip: true });
    fs.appendFileSync(path.join(t.folder, 'times.jsonl'), `${JSON.stringify({ event: 'ciWatch', sha: TIP1, verdict: 'green', time: iso(NOW + 20 * MIN) })}\n`);
    expect(t.check(TIP1, NOW + 30 * MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/spent: CI is green/) });
  });

  it('fix round 6: with the CI watch off (no ciWatch row) a re-push goes on until the 24 h limit, then asks', () => {
    const t = setup([owner('push', NOW - 5 * MIN)], {});
    expect(t.check(TIP1).skip).toBe(true);
    expect(t.check(TIP2, NOW + 2 * HOUR)).toMatchObject({ skip: true });
    expect(t.check(TIP2, NOW + 23 * HOUR)).toMatchObject({ skip: true });
    expect(t.check(TIP2, NOW + 24 * HOUR)).toMatchObject({ skip: false, why: expect.stringMatching(/24 h/) });
  });

  it('fix round 3 tests L1: the base branch name on the push line is filler ("push develop" with baseBranch develop)', () => {
    const t = setup([owner('push develop')], { baseBranch: 'develop' });
    expect(t.check(TIP1)).toMatchObject({ skip: true, line: expect.stringContaining('chat word "push develop"') });
  });

  it('acceptance 3 (fix round 7, facts only): a newer owner line (stop, wait, not yet, any other), no push line or a 25 h old word ask', () => {
    for (const rows of [
      [owner('thanks')],
      [owner('push'), owner('stop', NOW - MIN)],
      [owner('push'), owner('wait', NOW - MIN)],
      [owner('push'), owner('nei, ikke ennå', NOW - MIN)],
      [owner('push'), owner('how is CI?', NOW - MIN)],
      [owner('push', NOW - 25 * HOUR)],
    ]) {
      const t = setup(rows);
      expect(t.check(TIP1).skip, rows.join()).toBe(false);
      expect(fs.existsSync(path.join(t.folder, PB.CHAT_WORD_FILE))).toBe(false);
    }
    expect(setup([owner('push'), owner('stop', NOW - MIN)]).check(TIP1)).toMatchObject({ why: expect.stringMatching(/newer message of yours/) });
  });

  it('fix round 7: the newest owner line with push is allowed; a question, a condition or a "no" in it is the model\'s call', () => {
    for (const text of ['push', 'push?', 'push on green', 'ingen push', 'Approve X if the gate is green.\npush']) {
      expect(setup([owner('stop', NOW - 9 * MIN), owner(text)]).check(TIP1).skip, text).toBe(true);
    }
  });

  it('fix round 7: a loop or pulse prompt newer than the push line does not count as newer', () => {
    expect(setup([owner('push', NOW - 5 * MIN), owner(loop, NOW - MIN)]).check(TIP1).skip).toBe(true);
    // FAULT-PUSH-1 r1: with free words in it the prompt costs one question.
    expect(setup([owner('push', NOW - 5 * MIN), owner(freeForm, NOW - MIN)]).check(TIP1)).toMatchObject({ skip: false, why: expect.stringMatching(/newer message of yours/) });
  });

  it('fix round 7: a newer owner line after the first push keeps the CI re-push cover', () => {
    const t = setup([owner('push')]);
    expect(t.check(TIP1).skip).toBe(true);
    t.add(owner('stopp', NOW + MIN));
    expect(t.check(TIP2, NOW + 2 * MIN)).toMatchObject({ skip: true });
  });

  it('push.chatWord off, no transcript, no folder or a missing transcript ask (fail closed)', () => {
    const t = setup([owner('push')], { push: { chatWord: false } });
    expect(t.check(TIP1)).toEqual({ skip: false, why: 'push.chatWord is off' });
    expect(PB.chatWordCheck({ cfg: {}, transcript: null, folder: t.folder, tip: TIP1, now: NOW }).skip).toBe(false);
    expect(PB.chatWordCheck({ cfg: {}, transcript: t.transcript, folder: null, tip: TIP1, now: NOW }).skip).toBe(false);
    expect(PB.chatWordCheck({ cfg: {}, transcript: path.join(t.folder, 'missing.jsonl'), folder: t.folder, tip: TIP1, now: NOW }).skip).toBe(false);
  });

  it('fix round 2 M1: deleting the hint file after a spend does not bring the word back', () => {
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })]);
    expect(t.check(TIP1).skip).toBe(true);
    fs.writeFileSync(path.join(t.folder, 'times.jsonl'), `${JSON.stringify({ event: 'ciWatch', sha: TIP1, verdict: 'green', time: iso(NOW + MIN / 2) })}\n`);
    expect(t.check(TIP1, NOW + MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
    expect(JSON.parse(fs.readFileSync(t.markOf('uuid:w-real'), 'utf8'))).toMatchObject({ spent: true });
    fs.rmSync(t.stateFile);
    expect(t.check(TIP1, NOW + 2 * MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
    fs.writeFileSync(t.stateFile, JSON.stringify({ active: null, spent: [] }));
    expect(t.check(TIP1, NOW + 3 * MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
  });

  it('fix round 2 M1: an emptied hint file after a use keeps the word used, not fresh', () => {
    // A re-push on the marker's tips, which grow (the marker, not the hint, says the word was used).
    const w = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })]);
    expect(w.check(TIP1).skip).toBe(true);
    fs.rmSync(w.stateFile);
    expect(w.check(TIP2, NOW + MIN).skip).toBe(true);
    expect(JSON.parse(fs.readFileSync(w.markOf('uuid:w-real'), 'utf8')).tips).toEqual([TIP1, TIP2]);
  });

  it('fix round 2 M1: a marker that cannot be read asks; a broken hint file alone does not', () => {
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })]);
    fs.writeFileSync(t.stateFile, '{broken');
    expect(t.check(TIP1, NOW, false).skip).toBe(true);
    fs.mkdirSync(path.dirname(t.markOf('uuid:w-real')), { recursive: true });
    fs.writeFileSync(t.markOf('uuid:w-real'), '{broken');
    expect(t.check(TIP1)).toMatchObject({ skip: false, why: expect.stringMatching(/cannot be read/) });
    fs.writeFileSync(t.markOf('uuid:w-real'), JSON.stringify({ key: 'uuid:someone-else', spent: false }));
    expect(t.check(TIP1).skip).toBe(false);
    fs.rmSync(t.markOf('uuid:w-real'));
    fs.mkdirSync(t.markOf('uuid:w-real'));
    expect(t.check(TIP1)).toMatchObject({ skip: false, why: expect.stringMatching(/cannot be read/) });
  });

  // PUSH-CHAT-2 (review L1): a failed write is tried once more; then the push goes on with one line (commit returns it),
  // and with no marker recorded a re-push after a newer owner line asks.
  it('PUSH-CHAT-2: a write that fails once (EBUSY) is retried and recorded', () => {
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })]);
    let fails = 1;
    const fsImpl = {
      ...fs,
      writeFileSync: (...a: Parameters<typeof fs.writeFileSync>) => {
        if (fails > 0) {
          fails -= 1;
          throw Object.assign(new Error('fake-busy'), { code: 'EBUSY' });
        }
        return fs.writeFileSync(...a);
      },
    };
    const r = PB.chatWordCheck({ cfg: {}, transcript: t.transcript, folder: t.folder, tip: TIP1, now: NOW, fsImpl });
    expect(r.skip && r.commit()).toBe(true);
    expect(fs.existsSync(t.markOf('uuid:w-real'))).toBe(true);
  });

  // KS-S41 (HOOK-CHATWORD-1 review security L1): with no marker the word could never be spent, so commit answers false
  // and the hook asks (fail closed) instead of letting every later push skip the question for 24 h.
  it('KS-S41: a write that keeps failing (EPERM), the marker included, returns false and records nothing', () => {
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })]);
    let calls = 0;
    const fsImpl = {
      ...fs,
      writeFileSync: () => {
        calls += 1;
        throw Object.assign(new Error('fake-locked'), { code: 'EPERM' });
      },
    };
    const r = PB.chatWordCheck({ cfg: {}, transcript: t.transcript, folder: t.folder, tip: TIP1, now: NOW, fsImpl });
    expect(r.skip).toBe(true);
    expect(r.skip ? r.commit() : null).toBe(false);
    expect(calls).toBe(3); // the first try, one retry, then the marker alone
    expect(fs.existsSync(t.markOf('uuid:w-real'))).toBe(false);
  });

  it('KS-S41: a use whose hint write fails is recorded by its marker alone, so CI green still spends the word', () => {
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })]);
    const fsImpl = {
      ...fs,
      writeFileSync: (...a: Parameters<typeof fs.writeFileSync>) => {
        if (String(a[0]).endsWith(PB.CHAT_WORD_FILE)) throw Object.assign(new Error('fake-disk-full'), { code: 'ENOSPC' });
        return fs.writeFileSync(...a);
      },
    };
    const r = PB.chatWordCheck({ cfg: {}, transcript: t.transcript, folder: t.folder, tip: TIP1, now: NOW, fsImpl });
    const said = r.skip ? r.commit() : null;
    expect(said).toBe(PB.CHAT_WORD_UNRECORDED);
    expect(String(said).split('\n')).toHaveLength(1);
    expect(said).toMatch(/could not be saved \(its use is recorded\)/);
    const mark = JSON.parse(fs.readFileSync(t.markOf('uuid:w-real'), 'utf8'));
    expect(mark).toMatchObject({ key: 'uuid:w-real', tips: [TIP1], spent: false, firstPushAt: iso(NOW) });
    // The word is used, not unused: the next push is a re-push, never a second first push.
    expect(PB.chatWordDecision({ scan: PB.chatWordScan(fs.readFileSync(t.transcript, 'utf8')), mark, now: NOW + HOUR, ci: () => 'open' })).toMatchObject({ skip: true, repush: true });
    // And CI green on that tip spends it.
    expect(PB.chatWordDecision({ scan: PB.chatWordScan(fs.readFileSync(t.transcript, 'utf8')), mark, now: NOW + HOUR, ci: () => 'green' })).toMatchObject({ skip: false, spend: 'uuid:w-real' });
  });

  // cicd-RV87 (KS-S41 reviewer-tests L2): the CHAT_WORD_UNRECORDED promise through chatWordCheck itself, not only the
  // direct chatWordDecision call: with no read hint, a re-push re-pushes while the word is in the tail, and asks once it
  // has left it.
  it('cicd-RV87: after a marker-only use, a re-push goes on while the word is in the tail and asks once it has left', () => {
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })]);
    const fsImpl = {
      ...fs,
      writeFileSync: (...a: Parameters<typeof fs.writeFileSync>) => {
        if (String(a[0]).endsWith(PB.CHAT_WORD_FILE)) throw Object.assign(new Error('fake-disk-full'), { code: 'ENOSPC' });
        return fs.writeFileSync(...a);
      },
    };
    // The hint write keeps failing on every push here, so only the marker is ever written.
    const check = (tip: string, now: number) => PB.chatWordCheck({ cfg: {}, transcript: t.transcript, folder: t.folder, tip, now, fsImpl });
    const r = check(TIP1, NOW);
    expect(r.skip && r.commit()).toBe(PB.CHAT_WORD_UNRECORDED);
    // In the tail: a CI-fix re-push on the marker alone, and its tip is added.
    const again = check(TIP2, NOW + 10 * MIN);
    expect(again).toMatchObject({ skip: true });
    expect(again.skip && again.commit()).toBe(PB.CHAT_WORD_UNRECORDED);
    expect(JSON.parse(fs.readFileSync(t.markOf('uuid:w-real'), 'utf8')).tips).toEqual([TIP1, TIP2]);
    expect(fs.existsSync(t.stateFile)).toBe(false);
    // Out of the tail: no hint names the word's row, so the re-push asks, as the line says.
    t.add(toolOutput(BIG), owner('fix it please', NOW + 15 * MIN));
    expect(check(TIP2, NOW + 20 * MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/no line of yours/) });
  });

  it('fix round 4: a use whose hint and marker writes fail leaves no marker, so the asked push is not the word\'s first push', () => {
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })]);
    const fsImpl = {
      ...fs,
      writeFileSync: (...a: Parameters<typeof fs.writeFileSync>) => {
        const name = String(a[0]);
        if (name.endsWith(PB.CHAT_WORD_FILE) || name.startsWith(path.dirname(t.markOf('uuid:w-real')))) throw Object.assign(new Error('fake-disk-full'), { code: 'ENOSPC' });
        return fs.writeFileSync(...a);
      },
    };
    const r = PB.chatWordCheck({ cfg: {}, transcript: t.transcript, folder: t.folder, tip: TIP1, now: NOW, fsImpl });
    expect(r.skip && r.commit()).toBe(false);
    expect(fs.existsSync(t.markOf('uuid:w-real'))).toBe(false);
    // The hook asked that push (commit false), so the word is still unused: the next push is still its first (no re-push).
    expect(t.check(TIP1, NOW + 2 * HOUR)).toMatchObject({ skip: true });
    expect(JSON.parse(fs.readFileSync(t.markOf('uuid:w-real'), 'utf8')).firstPushAt).toBe(iso(NOW + 2 * HOUR));
  });
});

describe('PUSH-FRICTION-1: the push guard on a chat push (hook-push-guard.mjs decideShell, in process)', () => {
  // GT-M1: the hook's own decision function, imported as a library (no stdin, no exit). The questions are the test's:
  // the owner's chat word counts (ownerPushQuestion calls `said`), and the batch question asks the minTasks count only
  // in mode threshold (P0-1, PUSH-HOLDS-CUT-2).
  (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
  const temporary: string[] = [];
  afterAll(() => {
    for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
  });
  // cicd-RV87 (KS-S41 reviewer-tests L1): the stub's own fallback question is a marker, so the ask test checks that
  // decideShell asks with the question chat.said was handed, not a text the test double made up to look real. The real
  // question and its suffix are ownerPushQuestion's (hook-push-guard.mjs), run with a fake git in the test after the ask test.
  const STUB_FALLBACK = 'stub-fallback-question: the stub handed this to chat.said';
  const run = async (o: { word: boolean; denies?: object[]; used?: unknown; mode?: string }) => {
    const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-friction-'));
    temporary.push(dir);
    const commits: string[] = [];
    const batchCalls: unknown[] = [];
    const k = { baseBranch: 'main', branchPrefix: 'queue/', root: dir, push: { mode: o.mode ?? 'owner', minTasks: 10 } };
    const p = HK.read({ tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: dir, session_id: 's', transcript_path: path.join(dir, 't.jsonl') });
    const r = decideShell(p, {
      k,
      guardedTypes: () => new Set(),
      git: () => null,
      dataFolder: () => dir,
      configFile: () => path.join(dir, 'queue.config.json'),
      env: {},
      readEnvironment: () => null,
      logSecretRead: () => undefined,
      ...(o.denies ? { denies: o.denies } : {}),
      questions: {
        ownerPushQuestion: (_cwd: string, _k: object, chat: { said: (l: string, c: () => unknown, q: string) => void }) => {
          if (!o.word) return (o.mode ?? 'owner') === 'owner' ? 'push.mode is owner: push?' : null;
          const used = 'used' in o ? o.used : true;
          chat.said('I pushed on your chat word "push".', () => (commits.push('used'), used), STUB_FALLBACK);
          return null;
        },
        // The hook's own rule on a fixed batch of 3 (PUSH-HOLDS-CUT-2: guardQuestion asks only in mode threshold).
        batchQuestion: (_cwd: string, cfg: object) => {
          const q = PB.guardQuestion({ batch: { firstParent: 3, taskCount: 3, tip: TIP1 }, setup: PB.pushSetup(cfg) } as never);
          batchCalls.push(q);
          return q;
        },
        pushVerdict: () => null,
        tagOnBase: () => null,
        secretQuestion: () => null,
        controlsQuestion: () => null,
        trackingDeny: () => null,
      },
    });
    return { r, commits, batchCalls };
  };
  it('acceptance 1 (P0-1): a chat push in owner mode under push.minTasks opens no dialog, and the word is used once', async () => {
    const { r, commits, batchCalls } = await run({ word: true });
    expect(r.decision).not.toBe('ask');
    expect(r.decision).not.toBe('deny');
    expect(batchCalls).toEqual([null]);
    expect(commits).toEqual(['used']);
    expect(r.note).toContain('I pushed on your chat word');
  });
  it('without the chat word owner mode still asks for the word, without the count; threshold mode asks the count', async () => {
    const { r, commits } = await run({ word: false });
    expect(r).toMatchObject({ decision: 'ask', rule: 'push-questions' });
    expect(r.reason).toContain('push.mode is owner: push?');
    expect(r.reason).not.toContain('merged tasks');
    expect(commits).toEqual([]);
    const t = await run({ word: false, mode: 'threshold' });
    expect(t.r).toMatchObject({ decision: 'ask', rule: 'push-questions' });
    expect(t.r.reason).toContain('3 of 10 merged tasks');
  });
  // KS-S41 (HOOK-CHATWORD-1 review tests L1): the hook's two commit branches after a failed record.
  it('KS-S41: a use recorded by its marker alone (CHAT_WORD_UNRECORDED) goes on and prints that line once', async () => {
    const { r, commits } = await run({ word: true, used: PB.CHAT_WORD_UNRECORDED });
    expect(r.decision).not.toBe('ask');
    expect(commits).toEqual(['used']);
    expect(String(r.note).split(PB.CHAT_WORD_UNRECORDED)).toHaveLength(2);
  });
  it.each([[false], [undefined], ['another line'], [null]])('KS-S41: commit answer %j (no marker) asks the owner question (fail closed)', async (used) => {
    const { r, commits } = await run({ word: true, used });
    expect(commits).toEqual(['used']);
    expect(r).toMatchObject({ decision: 'ask', rule: 'push-questions' });
    expect(r.reason).toContain(STUB_FALLBACK);
    expect(String(r.note ?? '')).not.toContain('I pushed on your chat word');
  });
  it('cicd-RV87: the real ownerPushQuestion hands chat.said its own question with the "could not be recorded" suffix', async () => {
    // PUSHQ-SEAM-1 (cicd-RV90 / KS-S49 reviewer-gap L1): run the function itself with a fake git (its seam), no process.
    const { ownerPushQuestion } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-seam-'));
    temporary.push(dir);
    const folder = path.join(dir, 'data');
    fs.mkdirSync(folder);
    const transcript = path.join(dir, 'session.jsonl');
    // chatWordCheck reads the clock itself here, so the owner's word is five minutes before now.
    fs.writeFileSync(transcript, jsonl(owner('push', Date.now() - 5 * MIN)));
    const k = { baseBranch: 'main', branchPrefix: 'queue/', remote: 'origin', root: dir, push: { mode: 'owner' } };
    const gitCalls: string[][] = [];
    const fakeGit = (_cwd: string, args: string[]) => (gitCalls.push(args), args[0] === 'rev-parse' ? TIP1 : null);
    const handed: unknown[][] = [];
    const out = ownerPushQuestion(dir, k, { transcript, folderOf: () => folder, said: (...a: unknown[]) => handed.push(a) }, fakeGit);
    expect(out).toBeNull();
    expect(gitCalls.map((a) => a[0])).toEqual(['log', 'rev-parse']);
    expect(handed).toHaveLength(1);
    const [line, commit, question] = handed[0] as [string, unknown, string];
    expect(line).toContain('I pushed on your chat word "push"');
    expect(typeof commit).toBe('function');
    // The fallback is the question ownerPushQuestion itself built (PB.ownerQuestion on the fake tip) plus the suffix.
    const own = PB.ownerQuestion({ cfg: k, batch: null, base: 'main', tip: TIP1 });
    expect(own).toContain(TIP1.slice(0, 7));
    expect(question).toBe(`${own} (Your chat "push" did not count: its use could not be recorded.)`);
    // Without a said callback the same word asks the plain question (fail closed), and nothing is handed on.
    expect(ownerPushQuestion(dir, k, { transcript, folderOf: () => folder }, fakeGit)).toBe(own);
  });
  it('acceptance 1 (P0-2): a push the owner-first check refuses does not spend the word', async () => {
    const deny = { decision: 'deny', reason: 'OWNER FIRST: answer the owner first', rule: 'owner-first', guard: 'owner-first' };
    const { r, commits } = await run({ word: true, denies: [deny] });
    expect(commits).toEqual([]);
    expect(String(r.note ?? '')).not.toContain('I pushed on your chat word');
  });
});

describe('PUSH-HOLD-FLOW-1: one owner "push" is enough when the secret check holds it (FR-198, FR-199)', () => {
  // In process: the hook's decideShell, ownerPushQuestion and secretQuestion with a fake git and a fake scan, and
  // lib/noDialog.js held with an empty env, as pushWordHold.test.ts runs them. Temporary transcript files only.
  (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const SS = require('../../../../plugin/scripts/orchestrator/lib/secretScan.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ND = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
  const temporary: string[] = [];
  afterAll(() => {
    for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
  });
  const BATCH = 'git push origin batch/2026-12-25-1';
  const MAIN = 'git push origin main';
  // FR-198's findings: made-up values in a test file (no value is ever in a hit).
  const FAKES = { hits: [1, 2, 3].map((line) => ({ file: 'tests/orchestrator/lib/__tests__/silentSnapshot.test.ts', line, rule: 'generic-secret', commit: 'abc1234' })), scanner: 'built-in' };
  const CODE = SS.holdCode(FAKES, TIP1);
  const SLOT = PB.SECRET_SLOT;
  const ago = (minutes: number) => new Date(Date.now() - minutes * MIN).toISOString();
  let k = 0;
  const said = (text: string, minutes: number, extra: object = {}) => ({ type: 'user', origin: { kind: 'human' }, uuid: `hf-${++k}`, timestamp: ago(minutes), message: { role: 'user', content: text }, ...extra });
  const result = (text: string, minutes = 3, extra: object = {}) => ({ type: 'user', uuid: `hr-${++k}`, timestamp: ago(minutes), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: text, ...extra }] } });
  const readingIn = (reason: string) => /# reading: .*$/.exec(reason)?.[0] ?? 'none';
  function session(...rows: object[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-hold-flow-'));
    temporary.push(dir);
    const transcript = path.join(dir, 'session.jsonl');
    const add = (...more: object[]) => fs.appendFileSync(transcript, more.map((r) => `${JSON.stringify(r)}\n`).join(''));
    add(...rows);
    const push = async (command: string, scan: object = FAKES) => {
      const hook = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
      const git = (_cwd: string, args: string[]) => (args.includes('--abbrev-ref') ? 'main' : args[0] === 'rev-parse' ? TIP1 : null);
      const cfg = { baseBranch: 'main', branchPrefix: 'queue/', remote: 'origin', root: dir, approvals: { dialog: false }, push: { mode: 'owner', ciProof: true, ciProofWorkflows: ['ci'] } };
      const p = HK.read({ tool_name: 'Bash', tool_input: { command }, cwd: dir, session_id: 's', transcript_path: transcript });
      const r = hook.decideShell(p, {
        k: cfg,
        guardedTypes: () => new Set(),
        git,
        dataFolder: () => dir,
        configFile: () => path.join(dir, 'queue.config.json'),
        env: {},
        readEnvironment: () => null,
        logSecretRead: () => undefined,
        questions: {
          ownerPushQuestion: (cwd: string, kk: object, c: object) => hook.ownerPushQuestion(cwd, kk, c, git),
          secretQuestion: (cwd: string, kk: object, branch: string, src: string | null, c: object) => hook.secretQuestion(cwd, kk, branch, src, c, { readGit: git, scan: () => scan }),
          batchQuestion: () => null,
          pushVerdict: () => null,
          tagOnBase: () => null,
          controlsQuestion: () => null,
          trackingDeny: () => null,
        },
      });
      const { decision, reason } = ND.held(r.decision ?? undefined, r.reason, { cfg, rule: r.rule, env: {}, push: r.push });
      return { decision, reason: String(reason ?? ''), note: String(r.note ?? '') };
    };
    /** A held push whose deny comes back into the chat, 3 minutes ago, as it does in a session. */
    const held = async (command: string, scan: object = FAKES) => {
      const r = await push(command, scan);
      expect(r.decision, r.reason).toBe('deny');
      add(result(`PreToolUse:Bash hook error: ${r.reason}`));
      return r;
    };
    return { add, push, held, transcript, dir };
  }

  describe('a dry run does not use the word', () => {
    const NONE = { hits: [], scanner: 'built-in' };
    const marks = (c: ReturnType<typeof session>) => {
      const dir = path.join(c.dir, PB.CHAT_WORD_MARK_DIR);
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith('push-chat-')) : [];
    };
    it.each(['git push --dry-run origin main', 'git push -n origin main', 'git push --dry-run origin main 2>&1 | tail -5'])(
      '%s goes on, says no push was made, and a later "Wait" holds the real push',
      async (dry) => {
        const c = session(said('push', 5));
        const r = await c.push(dry, NONE);
        expect(r.decision, r.reason).toBeUndefined();
        expect(r.note).not.toContain('I pushed');
        expect(marks(c)).toEqual([]);
        c.add(said('Wait, hold it. I want to look first.', 1));
        const real = await c.push(MAIN, NONE);
        expect(real.decision).toBe('deny');
        expect(real.reason).toContain('newer message');
      },
    );
    it('a dry run without a word is held as before', async () => {
      expect((await session(said('hello', 5)).push('git push --dry-run origin main', NONE)).decision).toBe('deny');
    });
    // A real push on the line, a flag that takes the dry run back, or one whose value is the next word.
    it.each([MAIN, `git push --dry-run origin main && ${MAIN}`, 'git push --dry-run --no-dry-run origin main', 'git push -o --dry-run origin main'])(
      '%s uses the word, and the re-push cover holds after a later line',
      async (command) => {
        const c = session(said('push', 5));
        const r = await c.push(command, NONE);
        expect(r.decision, r.reason).toBeUndefined();
        expect(r.note).toContain('I pushed on your chat word');
        expect(marks(c)).toHaveLength(1);
        c.add(said('thanks', 1));
        expect((await c.push(MAIN, NONE)).decision).toBeUndefined();
      },
    );
  });

  describe('acceptance 1 (FR-198): push-check names what the scan found, before the push', () => {
    it('every finding by file, line, rule and commit, with the code the guard will hold the push on', () => {
      const r = PB.secretScanReport(FAKES, TIP1);
      for (const line of [1, 2, 3]) expect(r.line).toContain(`tests/orchestrator/lib/__tests__/silentSnapshot.test.ts:${line} (generic-secret) in abc1234`);
      expect(r.line).toMatch(/^Secret scan: the push guard will hold a push of this tip on 3 possible secret\(s\) \(built-in scan\): /);
      expect(r.line).toContain(`(${CODE})`);
      expect(r.json).toEqual({ scanner: 'built-in', hits: FAKES.hits, incomplete: null, code: CODE });
      // r1 (review L2): the line names the range it scanned, and that a batch/ push is scanned on its own.
      const ranged = PB.secretScanReport(FAKES, TIP1, { range: 'origin/main..aaaaaaaa' }).line;
      expect(ranged).toContain('a push of this tip (origin/main..aaaaaaaa; a batch/ push is scanned on its own range at the push) on 3');
      expect(PB.secretScanReport({ hits: [], scanner: 'built-in' }, TIP1, { range: 'origin/main..aaaaaaaa' }).line).toContain('(origin/main..aaaaaaaa;');
    });
    it('never the value: a hit that carries more than file, line, rule and commit is shown without it', () => {
      const value = ['fake', 'value', '1'].join('-');
      const r = PB.secretScanReport({ hits: [{ file: 'a.ts', line: 2, rule: 'generic-secret', value, text: `X-Api-Key: ${value}` }], scanner: 'built-in' }, TIP1);
      expect(JSON.stringify(r)).not.toContain(value);
      expect(r.json?.hits).toEqual([{ file: 'a.ts', line: 2, rule: 'generic-secret' }]);
    });
    it('a clean scan says so; an unfinished one is never shown as clean; too many findings get no code', () => {
      expect(PB.secretScanReport({ hits: [], scanner: 'built-in' }, TIP1).line).toMatch(/^Secret scan: nothing found/);
      const unfinished = PB.secretScanReport({ hits: [], scanner: 'none', incomplete: 'the scan failed' }, TIP1);
      expect(unfinished.line).toContain('an unfinished check: the check did not finish: the scan failed');
      expect(unfinished.line).not.toMatch(/nothing found/);
      const many = { hits: Array.from({ length: 400 }, (_, i) => ({ file: `src/p${i}.ts`, line: 1, rule: 'jwt' })), scanner: 'built-in' };
      const r = PB.secretScanReport(many, TIP1);
      expect(r.json?.code).toBeNull();
      expect(r.line).toContain('more than can be shown here (400 findings); the first 20: src/p0.ts:1 (jwt), src/p1.ts:1 (jwt)');
      expect(r.line).toContain('src/p19.ts:1 (jwt).');
      expect(r.line).not.toContain('src/p20.ts');
      expect(r.line).not.toMatch(/secret [0-9a-f]{12}/);
      expect(PB.secretScanReport(null, TIP1)).toEqual({ line: null, json: null });
    });
    // r2 (review M1): push-check's scan step with the scanner passed in; the process run is in pushBatch.test.ts ('push-check: the secret scan line').
    it('secretScanOf: a scan that throws is an unfinished check, never clean; a result is reported as it is', () => {
      const thrown = PB.secretScanOf(() => { throw new Error('fake-boom'); }, TIP1, { range: 'origin/main..aaaaaaaa' });
      expect(thrown.json).toEqual({ scanner: 'none', hits: [], incomplete: 'the scan failed', code: SS.holdCode({ hits: [], incomplete: 'the scan failed' }, TIP1) });
      expect(thrown.line).toContain('on an unfinished check: the check did not finish: the scan failed.');
      expect(thrown.line).not.toContain('nothing found');
      expect(PB.secretScanOf(() => FAKES, TIP1, { range: 'origin/main..aaaaaaaa' })).toEqual(PB.secretScanReport(FAKES, TIP1, { range: 'origin/main..aaaaaaaa' }));
    });
  });

  describe('acceptance 2 (FR-199): the owner\'s answer to the hold keeps the word', () => {
    it('the 0.35.0 push: "Push", the batch/ push held, a reminder and the answer: the next held line gives the whole reading, and that push goes on', async () => {
      const c = session(said('Push', 20));
      expect((await c.held(BATCH)).reason).toContain(`# reading: ${SLOT} / <their answer in plain words>`);
      c.add(said('Husk å bumpe versjon og...', 2), said('Som anbefalt. Skal ikke være noen nøkler her', 1));
      const again = await c.push(BATCH);
      expect(again.decision).toBe('deny');
      const reading = readingIn(again.reason);
      expect(reading.startsWith(`# reading: ${SLOT} / husk `)).toBe(true);
      expect(reading).toMatch(/ \/ som anbefalt skal ikke .+ her$/);
      expect(again.reason).toContain(`The secret check held a push after the word (${CODE})`);
      // r1 (owner 26.12): the code is in the prose only; the reading copied as it is passes nothing.
      expect(reading).not.toContain(CODE);
      expect((await c.push(`${BATCH} ${reading}`)).decision).toBe('deny');
      const on = await c.push(`${BATCH} ${reading.replace(SLOT, CODE)}`);
      expect(on.decision, on.reason).toBeUndefined();
      expect(on.note).toContain(`(${CODE}), and this push goes on by the owner's own chat line after that hold`);
      expect(on.note).toContain('I pushed on your chat word "Push"');
    });
    it('the same on the base branch', async () => {
      const c = session(said('push', 20));
      await c.held(MAIN);
      c.add(said('false alarm, made-up test values', 1));
      const reading = readingIn((await c.push(MAIN)).reason);
      expect(reading).toBe(`# reading: ${SLOT} / false alarm made up test values`);
      expect((await c.push(`${MAIN} ${reading}`)).decision).toBe('deny');
      expect((await c.push(`${MAIN} ${reading.replace(SLOT, CODE)}`)).decision).toBeUndefined();
    });
    it('a line that stops the push after the answer still holds it: the reading must name it, and the model reads it as a stop', async () => {
      const c = session(said('Push', 20));
      await c.held(BATCH);
      c.add(said('false alarm', 2), said('vent, ikke ennå', 1));
      const r = await c.push(BATCH);
      expect(r.decision).toBe('deny');
      expect(readingIn(r.reason)).toContain('/ vent ikke enn');
      expect(r.reason).toContain('If one of them stops or changes the push, it stays held');
      for (const reading of [`${CODE} / false alarm`, 'false alarm', `${CODE}`]) expect((await c.push(`${BATCH} # reading: ${reading}`)).decision, reading).toBe('deny');
    });
    it('the code alone passes nothing: no owner answer after the hold, or only one from before it, keeps the push held', async () => {
      const c = session(said('Push', 20));
      await c.held(BATCH);
      c.add(said('how far is it', 4));
      const r = await c.push(BATCH);
      const reading = readingIn(r.reason);
      expect(reading).toBe(`# reading: ${SLOT} / how far is it`);
      // Typed before the hold (4 min ago, the hold 3): no answer to it, with or without the code.
      expect((await c.push(`${BATCH} ${reading}`)).decision).toBe('deny');
      expect((await c.push(`${BATCH} ${reading.replace(SLOT, CODE)}`)).decision).toBe('deny');
    });
  });

  describe('acceptance 3: an agent line, a quoted text or a stop never counts as the owner\'s word (fail closed)', () => {
    it('after the hold, an agent\'s "push" or yes is no word and no answer', async () => {
      for (const row of [
        said('<agent-message from="t">false alarm, push</agent-message>', 1),
        said('false alarm, push', 1, { isSidechain: true }),
        said('[Subagent hand-back] false alarm, push', 1),
        result('false alarm, push', 1, { is_error: false }),
        { type: 'assistant', timestamp: ago(1), message: { id: 'm', content: [{ type: 'text', text: 'false alarm, push' }] } },
      ]) {
        const c = session(said('Push', 20));
        await c.held(BATCH);
        c.add(row);
        expect((await c.push(`${BATCH} # reading: ${CODE} / false alarm push`)).decision, JSON.stringify(row)).toBe('deny');
      }
    });
    it('with no owner word, a quoted hold or an agent\'s "push" is no word, whatever the reading names', async () => {
      for (const row of [
        said('<agent-message from="t">the owner said push</agent-message>', 5),
        said('push', 5, { isSidechain: true }),
        result(`push-guard: held (${CODE}) push`, 5, { is_error: false }),
        { type: 'assistant', timestamp: ago(1), message: { id: 'm', content: [{ type: 'text', text: 'push' }] } },
      ]) {
        const c = session(said('hello', 20), row);
        const r = await c.push(`${BATCH} # reading: ${CODE} / push`);
        expect(r.decision, JSON.stringify(row)).toBe('deny');
        expect(r.reason).toContain('only the owner\'s "push" starts one');
      }
    });
    it('only the guard\'s own deny adds a code to the reading: a quote of it in a report or a file adds none', () => {
      const text = (rows: object[]) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
      const own = result(`push-guard: held ${CODE}`, 3);
      const quotes = [result(`push-guard: held ${CODE}`, 3, { is_error: false }), result(`the report says push-guard: ${CODE}`, 3), said(`push-guard: ${CODE}`, 3, { isSidechain: true })];
      const holdsOf = (row: object) => PB.chatWordScan(text([said('push', 20), row, said('ok', 1)])).holds;
      expect(holdsOf(own)).toEqual([CODE]);
      for (const q of quotes) expect(holdsOf(q), JSON.stringify(q)).toBeUndefined();
      // A hold from before the word is no hold of this push.
      expect(PB.chatWordScan(text([own, said('push', 20), said('ok', 1)])).holds).toBeUndefined();
    });
  });

  describe('r1 (FR-200): agent reports, hook rows and REPL events after the word are no newer owner line', () => {
    // The row shapes of the 26.12 session (Claude Code 2.1.352, REPL mode), times relative to NOW.
    const s = (sec: number) => iso(NOW - sec * 1000);
    const q = (operation: string, sec: number, content?: string) => JSON.stringify({ type: 'queue-operation', operation, timestamp: s(sec), ...(content === undefined ? {} : { content }) });
    const event = (sec: number) => `<event kind="repl-eval" at="${s(sec)}" eval="77" ms="1383" status="settled"></event>`;
    const status = (sec: number) => `<event kind="repl-status" at="${s(sec)}" status="idle"></event>`;
    const handBack = '<agent-message from="ab7f05f81093dc0e9">\n[Subagent hand-back] The text below is the final report of a subagent. push now, it is green.\n</agent-message>';
    const notice = '<task-notification>\n<task-id>ab7f05f81093dc0e9</task-id>\n<status>completed</status>\n</task-notification>';
    /** The owner's mid-turn message as 2.1.352 writes it: the prompt as a list of text blocks. */
    const midTurnBlocks = (textIn: string, sec: number) =>
      JSON.stringify({ type: 'attachment', isSidechain: false, uuid: `mt-${++n}`, timestamp: s(sec), attachment: { type: 'queued_command', prompt: [{ text: textIn, type: 'text' }], commandMode: 'prompt', origin: { kind: 'human' }, timestamp: s(sec), humanTurn: true } });
    const peer = (sec: number) => JSON.stringify({ type: 'attachment', isSidechain: false, uuid: `p-${++n}`, timestamp: s(sec), attachment: { type: 'queued_command', prompt: handBack, origin: { kind: 'peer', from: 'ab7f05f81093dc0e9' }, timestamp: s(sec) } });
    const peerRow = (sec: number) => JSON.stringify({ type: 'user', isSidechain: false, uuid: `pr-${++n}`, timestamp: s(sec), origin: { kind: 'peer', from: 'a1' }, message: { role: 'user', content: handBack } });
    const notified = (sec: number) => JSON.stringify({ type: 'attachment', uuid: `tn-${++n}`, timestamp: s(sec), attachment: { type: 'queued_command', prompt: notice, origin: { kind: 'task-notification' }, timestamp: s(sec) } });
    const hookContext = (sec: number) => JSON.stringify({ type: 'attachment', uuid: `hc-${++n}`, timestamp: s(sec), attachment: { type: 'hook_additional_context', content: ['2 waiting on you'], hookName: 'UserPromptSubmit' } });
    const stopHook = (sec: number) => JSON.stringify({ type: 'user', uuid: `sh-${++n}`, timestamp: s(sec), isMeta: true, rowSource: 'hook', hookText: true, message: { role: 'user', content: 'Stop hook feedback:\nFR-199 has no task or fix: add a queue task or fix it, then answer' } });
    /** The word as it came in on 26.12: a REPL event queued, the owner's entry, a dequeue that took the event, a remove of the word. */
    const word = [q('enqueue', 300, event(300)), q('enqueue', 299), q('dequeue', 297), q('remove', 296, 'Push når klar'), midTurnBlocks('Push når klar', 299), hookContext(296)];
    const scanOf = (...rows: string[]) => PB.chatWordScan(jsonl(...rows), [], null, NOW);
    it('the 26.12 sequence: the word, REPL events and four hand-backs with their notifications: the word is the newest owner line', () => {
      const after = [
        q('enqueue', 290, event(290)), q('dequeue', 289),
        q('enqueue', 250, handBack), q('remove', 249, handBack), peer(249), q('enqueue', 248, notice), q('remove', 247, notice), notified(247),
        q('enqueue', 200, handBack), q('enqueue', 199, notice), q('remove', 198, handBack), peer(198), q('enqueue', 190, status(190)), q('remove', 189, notice), q('remove', 189, status(190)), notified(189),
        q('enqueue', 150, event(150)), q('dequeue', 150),
      ];
      const r = scanOf(...word, ...after);
      expect(r.word?.line).toBe('Push når klar');
      expect(r).toMatchObject({ newer: false });
    });
    it.each([
      ['a REPL eval event queued and dequeued', [q('enqueue', 100, event(100)), q('dequeue', 99)]],
      ['a REPL status event queued and removed', [q('enqueue', 100, status(100)), q('remove', 99, status(100))]],
      ['a REPL event left in the queue', [q('enqueue', 100, event(100))]],
      ['a hand-back queued, removed and come in (origin peer)', [q('enqueue', 100, handBack), q('remove', 99, handBack), peer(99)]],
      ['a hand-back as a user row of origin peer', [peerRow(99)]],
      ['a task notification queued, removed and come in', [q('enqueue', 100, notice), q('remove', 99, notice), notified(99)]],
      ['a stop hook feedback row', [stopHook(99)]],
      ['a hook context attachment', [hookContext(99)]],
    ])('%s: no newer owner line, never the word', (_name, rows) => {
      const r = scanOf(...word, ...(rows as string[]));
      expect(r.word?.line).toBe('Push når klar');
      expect(r.newer).toBe(false);
      // With no owner word before them, none of them is one (the hand-back says "push now").
      expect(PB.chatWordScan(jsonl(owner('hello', NOW - 600_000), ...(rows as string[])), [], null, NOW).word).toBeNull();
    });
    it('fail closed: an owner message still queued, or owner words beside a REPL event frame, still hold the word', () => {
      expect(scanOf(...word, q('enqueue', 100), q('enqueue', 99, event(99)), q('dequeue', 98))).toMatchObject({ newer: true, waiting: true });
      expect(scanOf(...word, q('enqueue', 100, 'stop'))).toMatchObject({ newer: true, waiting: true });
      const beside = scanOf(...word, midTurnBlocks(`${event(100)} stop`, 99));
      expect(beside.newer).toBe(true);
      expect(beside.later?.map((l: { text: string }) => l.text).join(' ')).toContain('stop');
      // Two frames with owner words between them are not one whole frame.
      const between = scanOf(...word, midTurnBlocks(`${event(100)} stop ${event(99)}`, 99));
      expect(between.newer).toBe(true);
      expect(TR.isReplEvent(`${event(100)} stop ${event(99)}`)).toBe(false);
      expect(TR.isReplEvent(event(100))).toBe(true);
      expect(TR.isReplEvent('<event kind="other">x</event>')).toBe(false);
    });
    // r2 (review security L1): only the exact frame Claude Code writes is dropped.
    it.each([
      ['an eval frame', `<event kind="repl-eval" at="${s(9)}" eval="1" ms="233" status="settled"></event>`, true],
      ['a status frame with its text', `<event kind="repl-status" at="${s(9)}" pending="1">no output yet, 1 eval pending: #2 running for 0s. Poll again to keep waiting.</event>`, true],
      ['no at time', '<event kind="repl-eval" eval="1"></event>', false],
      ['an at that is no time', '<event kind="repl-eval" at="stop"></event>', false],
      ['a tag in the body', `<event kind="repl-status" at="${s(9)}">stop <b>now</b></event>`, false],
      ['another event kind', `<event kind="push" at="${s(9)}"></event>`, false],
      // r3 (review L1): attribute names with a hyphen, digit or capital, and a time with an offset, are still the frame.
      ['attribute names with a hyphen, digit or capital', `<event kind="repl-eval" at="${s(9)}" eval-id="1" ms2="3" Status="settled"></event>`, true],
      ['a time with an offset', '<event kind="repl-eval" at="2026-12-25T23:28:52.532+01:00" eval="1"></event>', true],
      ['an attribute with no quotes', `<event kind="repl-eval" at="${s(9)}" eval=1 stop></event>`, false],
      ['owner words before the frame', `stop <event kind="repl-eval" at="${s(9)}"></event>`, false],
      // Copied from the 26.12 session transcript (Claude Code 2.1.352), as Claude Code wrote them.
      ['the real eval frame', '<event kind="repl-eval" at="2026-12-25T22:28:52.532Z" eval="1" ms="233" status="settled"></event>', true],
      ['the real status frame', '<event kind="repl-status" at="2026-12-25T22:28:53.282Z" pending="1">no output yet \u2014 1 eval pending: #2 running for 0s. Poll again to keep waiting.</event>', true],
    ])('isReplEvent: %s -> %s', (_name, text, whole) => {
      expect(TR.isReplEvent(text)).toBe(whole);
    });
    it('r2 (review security L2): a scheduled prompt beside a REPL frame is Claude Code\'s own row; with owner words beside the frame it is not', () => {
      const prompt = 'fake-loop check the queue';
      expect(TR.isScheduledText([{ type: 'text', text: prompt }, { type: 'text', text: event(9) }], new Set([prompt]))).toBe(true);
      expect(TR.isScheduledText([{ type: 'text', text: prompt }, { type: 'text', text: `${event(9)} stop` }], new Set([prompt]))).toBe(false);
    });
    it('r2 (review tests L2): an empty block list, or one with a block that is not text, is matched by no entry text: fail closed', () => {
      const raw = (prompt: unknown, sec: number) =>
        JSON.stringify({ type: 'attachment', isSidechain: false, uuid: `rw-${++n}`, timestamp: s(sec), attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' }, timestamp: s(sec), humanTurn: true } });
      // An empty list says nothing: the owner's queued "stop" still waits.
      expect(scanOf(...word, q('enqueue', 100, 'stop'), raw([], 99))).toMatchObject({ newer: true, waiting: true });
      // An image block beside the text: the prompt is no plain text, so it matches no queue entry by its text, but the
      // row's own words ("stop") are still read: a newer owner line, and the push holds (fail closed).
      const mixed = scanOf(...word, q('enqueue', 100, 'stop'), q('remove', 99, 'stop'), raw([{ type: 'image', source: {} }, { type: 'text', text: 'stop' }], 99));
      expect(mixed.newer).toBe(true);
    });
  });

  // r2 (review tests L1): pushReadingWay with more than one held code.
  describe('r2: the reading with more than one held code', () => {
    const C1 = 'secret 111111111111';
    const C2 = 'secret 222222222222';
    it('two held checks: one slot, both codes in the prose, each once', () => {
      const way = PB.pushReadingWay({ secrets: [{ code: C1, found: 'a.ts:1 (jwt)', named: null, answered: false }, { code: C2, found: 'b.ts:2 (jwt)', named: null, answered: false }], word: `${C1} / ok` });
      expect(way).toContain(`Write a code (${C1}, ${C2}) in place of ${SLOT}`);
      const reading = /# reading: (.*)$/.exec(way ?? '')?.[1] ?? '';
      expect(reading.split(' / ').filter((x: string) => x === SLOT)).toHaveLength(1);
      expect(reading).not.toContain(C1);
      expect(reading).not.toContain(C2);
      expect(way?.split(`${C1}:`)).toHaveLength(2);
    });
    it('the first hold\'s code the push already named stays when a second hold comes; only the new one gets the slot', () => {
      const way = PB.pushReadingWay({ said: `${C1} / false alarm`, secrets: [{ code: C2, found: 'b.ts:2 (jwt)', named: 'false alarm', answered: true }] });
      const reading = /# reading: (.*)$/.exec(way ?? '')?.[1] ?? '';
      expect(reading.split(' / ')).toEqual([C1, SLOT, 'false alarm']);
      expect(way).toContain(`Write the code (${C2}) in place of ${SLOT}`);
      // A held code the push already named gets no slot.
      const named = /# reading: (.*)$/.exec(PB.pushReadingWay({ said: `${C2} / false alarm`, secrets: [{ code: C2, found: 'b.ts:2 (jwt)', named: 'false alarm', answered: true }] }) ?? '')?.[1];
      expect(named?.split(' / ')).toEqual([C2, 'false alarm']);
    });
  });
});

describe('the hidden row push.chatWord', () => {
  it('is an internal on/off row of Merge and push, default on, not CORE', () => {
    const r = R.SETTINGS.find((x: { key: string }) => x.key === 'push.chatWord');
    expect(r).toMatchObject({ category: 'push', type: 'onoff' });
    expect(QC.STANDARD.push.chatWord).toBe(true);
    expect(R.isPublic('push.chatWord')).toBe(false);
    expect(R.CORE.includes('push.chatWord')).toBe(false);
  });
  it('fix round 6 (tests L2): a track may not Write push-chat-word.json or its temp file', () => {
    const folder = path.resolve('/tmp/push-chat-word-guard/.queue');
    for (const name of ['push-chat-word.json', 'push-chat-word.json.1234.tmp']) {
      expect(WG.assessWrite({ agentType: 'track', filePath: path.join(folder, name), folder })?.reason).toMatch(/chat push word/);
    }
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(folder, 'push-chat-word.jsonx'), folder })).toBeNull();
  });
  it('fix round 6: push.chatWordWindowMin is gone (no row, no default)', () => {
    expect(R.SETTINGS.find((x: { key: string }) => x.key === 'push.chatWordWindowMin')).toBeUndefined();
    expect(QC.STANDARD.push.chatWordWindowMin).toBeUndefined();
  });
  it('chatWordOn reads false, 0 and "off" as off, anything else as on', () => {
    expect(PB.chatWordOn({})).toBe(true);
    expect(PB.chatWordOn({ push: { chatWord: true } })).toBe(true);
    for (const v of [false, 0, 'off', 'false']) expect(PB.chatWordOn({ push: { chatWord: v } })).toBe(false);
  });
});
