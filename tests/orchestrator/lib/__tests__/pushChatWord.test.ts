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

describe('the push word (isPushWord, revokesPush)', () => {
  // Fix round 2 L2: a push line holds only allowed words ("push", "now", "nå", "yes", "ok", "please", the branch names).
  it.each(['push', 'Push', 'push.', 'push!', 'push it', 'push now, thanks', 'ok\npush', 'push nå', 'push now', 'yes push', 'ok push', 'yes, push', 'ja, push takk', 'push origin main', 'go push please'])(
    '"%s" is a push word',
    (t) => {
      expect(PB.isPushWord(t)).toBe(true);
    },
  );
  it('the base branch name is allowed on the push line', () => {
    expect(PB.isPushWord('push develop')).toBe(false);
    expect(PB.isPushWord('push develop', ['develop'])).toBe(true);
  });
  it.each(['push?', 'no push', "don't push", 'ikke push', 'push, but wait for CI', 'push\nstop', 'push-check', 'push.ciProof: true', 'should we push', 'push\nand then what?', 'pushed it',
    // Fix round 1 M1: a condition or a delay is no approval to push now; a push word only opens a line.
    'push when CI is green', 'push after I review', 'push later', 'push once the gate is done', 'push if it is green', 'push first thing tomorrow',
    'push i morgen', 'push når CI er grønn', 'push etter review', 'push hvis testene går', 'push senere', 'push før lunsj', 'push\nbut only after the review',
    // Fix round 2 L2: delays no list knows, and any other word on the push line.
    'push etterpå', 'push snart', 'push i kveld', 'push tonight', 'push soon', 'push it to the other remote', 'maybe push'])(
    '"%s" is not a push word',
    (t) => {
      expect(PB.isPushWord(t)).toBe(false);
    },
  );
  it.each(['no push', 'stop', 'Wait', 'vent litt', 'ikke push', 'stopp', 'push?', 'push later', 'push når CI er grønn', 'push soon', 'push etterpå'])('"%s" takes a word back', (t) => {
    expect(PB.revokesPush(t)).toBe(true);
  });
  it.each(['how is it going', 'thanks', 'show me the board', 'første oppgave ser bra ut'])('"%s" does not take it back', (t) => {
    expect(PB.revokesPush(t)).toBe(false);
  });
});

describe('chatWordScan (the transcript)', () => {
  it('finds the newest push word with its key and time; later plain messages and tool output keep it', () => {
    const s = PB.chatWordScan(jsonl(owner('push', NOW - 5 * MIN), said('Pushing.'), toolOutput(1000), owner('how is it going', NOW - 2 * MIN)));
    expect(s.revoked).toBe(false);
    expect(s.word).toMatchObject({ at: iso(NOW - 5 * MIN), line: 'push' });
    expect(s.word?.key).toMatch(/^uuid:u-/);
  });
  it.each(['no push', 'stop', 'wait', 'vent', 'ikke push', 'stopp', 'push?'])('a later "%s" takes it back', (later) => {
    expect(PB.chatWordScan(jsonl(owner('push', NOW - 5 * MIN), owner(later, NOW - MIN))).revoked).toBe(true);
  });
  it('a new push word after a stop counts again', () => {
    const s = PB.chatWordScan(jsonl(owner('push', NOW - 9 * MIN), owner('stop', NOW - 8 * MIN), owner('push', NOW - MIN)));
    expect(s.revoked).toBe(false);
    expect(s.word?.at).toBe(iso(NOW - MIN));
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
    expect(PB.chatWordScan(rows)).toEqual({ word: null, revoked: false });
  });
  it('a row the reader cannot tell from a hand-back after the word takes it back (fail closed)', () => {
    expect(PB.chatWordScan(jsonl(owner('push'), owner('[Subagent hand-back] all done'))).revoked).toBe(true);
    expect(PB.chatWordScan(jsonl(owner('push'), owner('see <task-notification> above'))).revoked).toBe(true);
  });
  it('a message still waiting in the input queue only takes it back, never gives a word', () => {
    const enqueue = (content: unknown) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(NOW - MIN), content });
    expect(PB.chatWordScan(jsonl(owner('push'), enqueue('wait')))).toMatchObject({ revoked: true });
    expect(PB.chatWordScan(jsonl(owner('push'), enqueue('<task-notification>done</task-notification>')))).toMatchObject({ revoked: false });
    expect(PB.chatWordScan(jsonl(enqueue('push'))).word).toBeNull();
  });
  it('a mid-turn owner message (queued_command attachment) counts as the owner', () => {
    const row = JSON.stringify({ type: 'attachment', uuid: 'q1', timestamp: iso(NOW - MIN), attachment: { type: 'queued_command', prompt: 'push', origin: { kind: 'human' } } });
    expect(PB.chatWordScan(jsonl(row)).word).toMatchObject({ key: 'uuid:q1', line: 'push' });
  });
  it('a broken or cut line is skipped', () => {
    expect(PB.chatWordScan(`{"type":"us\n${owner('push')}\nnot json\n`).word?.line).toBe('push');
  });
});

describe('chatWordCi (where CI stands on the tips the word pushed)', () => {
  const on = { push: { ciWatch: 'github', ciWatchTimeoutMin: 90 } };
  const base = { tips: [TIP1], cfg: on, lastPushAt: iso(NOW - 10 * MIN), now: NOW };
  it('green in the CI file or a green ciWatch row on a tip: green', () => {
    expect(CW.chatWordCi({ ...base, ciState: { current: null, history: [{ sha: TIP1, status: 'green' }] } })).toBe('green');
    expect(CW.chatWordCi({ ...base, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'green' }] })).toBe('green');
  });
  it('the open red or the newest ciWatch row red on a tip: red', () => {
    expect(CW.chatWordCi({ ...base, ciState: { current: { sha: TIP1, status: 'red' }, history: [] } })).toBe('red');
    expect(CW.chatWordCi({ ...base, cfg: {}, ciRows: [{ event: 'ciWatch', sha: TIP1, verdict: 'check' }] })).toBe('red');
  });
  it('nothing recorded: pending while the watch is on and within its limit, else unknown', () => {
    expect(CW.chatWordCi(base)).toBe('pending');
    expect(CW.chatWordCi({ ...base, cfg: {} })).toBe('unknown');
    expect(CW.chatWordCi({ ...base, lastPushAt: iso(NOW - 2 * HOUR) })).toBe('unknown');
    expect(CW.chatWordCi({ ...base, tips: [] })).toBe('unknown');
  });
  it('a verdict on another commit says nothing about the word', () => {
    expect(CW.chatWordCi({ ...base, cfg: {}, ciState: { current: { sha: TIP2, status: 'red' }, history: [{ sha: TIP2, status: 'green' }] } })).toBe('unknown');
  });
});

describe('chatWordDecision', () => {
  const word = { key: 'uuid:w1', at: iso(NOW - 5 * MIN), line: 'push' };
  const scan = { word, revoked: false };
  it('a fresh word 5 min old skips the question', () => {
    expect(PB.chatWordDecision({ scan, now: NOW })).toEqual({ skip: true, word, repush: false });
  });
  it('a taken-back, missing, 25 h old or spent word asks', () => {
    expect(PB.chatWordDecision({ scan: { word, revoked: true }, now: NOW }).skip).toBe(false);
    expect(PB.chatWordDecision({ scan: { word: null, revoked: false }, now: NOW }).skip).toBe(false);
    expect(PB.chatWordDecision({ scan: { word: { ...word, at: iso(NOW - 25 * HOUR) }, revoked: false }, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/24 h/) });
    expect(PB.chatWordDecision({ scan, state: { spent: ['uuid:w1'] }, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
  });
  it('a used word (its marker) re-pushes while CI on its tip is red or pending, is spent on green, asks when unknown', () => {
    const mark = { key: 'uuid:w1', tips: [TIP1], lastPushAt: iso(NOW - 10 * MIN), spent: false };
    expect(PB.chatWordDecision({ scan, mark, now: NOW, ci: () => 'red' })).toEqual({ skip: true, word, repush: true });
    expect(PB.chatWordDecision({ scan, mark, now: NOW, ci: () => 'pending' })).toMatchObject({ skip: true, repush: true });
    expect(PB.chatWordDecision({ scan, mark, now: NOW, ci: () => 'green' })).toMatchObject({ skip: false, spend: 'uuid:w1' });
    expect(PB.chatWordDecision({ scan, mark, now: NOW, ci: () => 'unknown' }).skip).toBe(false);
  });
  it('fix round 2 M1: a spent or unreadable marker asks; the hint file can add a spent key, never remove one', () => {
    expect(PB.chatWordDecision({ scan, mark: { key: 'uuid:w1', spent: true }, now: NOW, ci: () => 'red' })).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
    expect(PB.chatWordDecision({ scan, mark: PB.CHAT_WORD_BAD_MARK, now: NOW })).toMatchObject({ skip: false, why: expect.stringMatching(/cannot be read/) });
    expect(PB.chatWordDecision({ scan, mark: { key: 'uuid:w1', spent: true }, state: { active: null, spent: [] }, now: NOW }).skip).toBe(false);
    // A used marker with no hint at all is still a used word: no fresh skip when CI is unknown.
    expect(PB.chatWordDecision({ scan, mark: { key: 'uuid:w1', tips: [TIP1] }, state: null, now: NOW }).skip).toBe(false);
  });
  it('chatWordMark: first use, re-push tip, spend', () => {
    const first = PB.chatWordMark({ mark: null, decision: { skip: true, word, repush: false }, tip: TIP1, now: NOW });
    expect(first).toMatchObject({ key: 'uuid:w1', tips: [TIP1], spent: false });
    const again = PB.chatWordMark({ mark: first, decision: { skip: true, word, repush: true }, tip: TIP2, now: NOW });
    expect(again.tips).toEqual([TIP1, TIP2]);
    expect(PB.chatWordMark({ mark: again, decision: { skip: false, spend: 'uuid:w1', why: 'x' }, now: NOW })).toMatchObject({ key: 'uuid:w1', spent: true, tips: [TIP1, TIP2] });
    expect(PB.chatWordMark({ mark: again, decision: { skip: false, why: 'x' } })).toBeNull();
  });
  it('the marker folder is the one the owner-record write guard keeps (lib/approvalAsk.js SPENT_DIR)', () => {
    expect(PB.CHAT_WORD_MARK_DIR).toBe(AA.SPENT_DIR);
    expect(PB.chatWordMarkName('uuid:w1')).toMatch(/^push-chat-[0-9a-f]{40}\.json$/);
  });
  it('fix round 1 H1: the state file alone never gives a word, whatever it says', () => {
    const state = { active: { ...word, tips: [TIP1], lastPushAt: iso(NOW - MIN) }, spent: [] };
    expect(PB.chatWordDecision({ scan: { word: null, revoked: false }, state, now: NOW, ci: () => 'red' })).toMatchObject({ skip: false, why: expect.stringMatching(/no "push"/) });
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
      'I pushed on your chat word "push" (2026-12-17 11:55 UTC) by default (push.chatWord on). To change it: ravenseat settings set push.chatWord off (every push asks again).',
    );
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

  it('acceptance 1: an unused word stays valid across later chat messages and a long test run (over 256 KB)', () => {
    const t = setup([owner('push', NOW - 40 * MIN), said('Running the full suite first.'), toolOutput(600 * 1024), owner('looks good so far', NOW - 2 * MIN)]);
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
    const none = setup([toolOutput(2 * 1024 * 1024), owner('how is it going', NOW - MIN)]);
    none.forge({ key: 'uuid:forged', wordOffset: 0 });
    expect(none.check(TIP2, NOW + MIN).skip).toBe(false);
    // The offset points at a row that is not the owner's (an assistant line saying push).
    const other = setup([said('push', NOW - 5 * MIN), toolOutput(2 * 1024 * 1024)]);
    other.forge({ key: 'row:abc', wordOffset: 0 });
    expect(other.check(TIP2, NOW + MIN).skip).toBe(false);
    // The offset points at the owner's real row, but the file names other words for it, or another uuid.
    for (const lie of [{ key: 'uuid:w-real', line: 'push now' }, { key: 'uuid:w-other', line: 'push' }]) {
      const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' }), toolOutput(2 * 1024 * 1024)]);
      t.forge({ ...lie, wordOffset: 0 });
      expect(t.check(TIP2, NOW + MIN).skip, JSON.stringify(lie)).toBe(false);
    }
    // An offset inside a row (not a row start) is not read from.
    const mid = setup([toolOutput(10), owner('push', NOW - 5 * MIN, { uuid: 'w-real' }), toolOutput(2 * 1024 * 1024)]);
    mid.forge({ key: 'uuid:w-real', wordOffset: 3 });
    expect(mid.check(TIP2, NOW + MIN).skip).toBe(false);
    // The word's age comes from its row, not from the file: a real row 25 h old asks even when the file says 1 min.
    const old = setup([owner('push', NOW - 25 * HOUR, { uuid: 'w-real' }), toolOutput(2 * 1024 * 1024)]);
    old.forge({ key: 'uuid:w-real', wordOffset: 0 });
    expect(old.check(TIP2, NOW + MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/24 h/) });
    // The real record of the real word, out of the tail: still re-pushes while CI is pending.
    const real = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' }), toolOutput(2 * 1024 * 1024)]);
    real.forge({ key: 'uuid:w-real', wordOffset: 0 });
    expect(real.check(TIP2, NOW + MIN)).toMatchObject({ skip: true });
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
    // Pending: the watch is on and runs; a CI fix re-push goes without the question.
    t.add(toolOutput(2 * 1024 * 1024), owner('fix it please', NOW - MIN));
    expect(t.check(TIP2, NOW + 10 * MIN).skip).toBe(true);
    expect(t.state().active.tips).toEqual([TIP1, TIP2]);
    // Red recorded by the watch on a pushed tip, past the watch's limit: still on the word.
    fs.writeFileSync(path.join(t.folder, 'ci-health.json'), JSON.stringify({ current: { sha: TIP2, status: 'red', at: iso(NOW) }, history: [] }));
    expect(t.check(TIP2, NOW + 3 * HOUR).skip).toBe(true);
    // Green on a pushed tip (a ciWatch row in the time log): spent, the push asks, and asks again after.
    fs.writeFileSync(path.join(t.folder, 'times.jsonl'), `${JSON.stringify({ event: 'ciWatch', sha: TIP2, verdict: 'green' })}\n`);
    expect(t.check(TIP2, NOW + 4 * HOUR)).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
    expect(t.state()).toMatchObject({ active: null, spent: [expect.stringMatching(/^uuid:/)] });
    expect(t.check(TIP2, NOW + 4 * HOUR).skip).toBe(false);
    // A new word from the owner counts again.
    t.add(owner('push', NOW + 5 * HOUR));
    expect(t.check(TIP2, NOW + 5 * HOUR + MIN).skip).toBe(true);
  });

  it('acceptance 2: with the watch off a used word asks on the re-push (CI state unknown)', () => {
    const t = setup([owner('push')], {});
    expect(t.check(TIP1).skip).toBe(true);
    expect(t.check(TIP2, NOW + MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/not known/) });
  });

  it('acceptance 3: a question, a negation, a later stop or wait, a 25 h old word ask', () => {
    for (const rows of [
      [owner('push?')],
      [owner('no push')],
      [owner('ikke push')],
      [owner('push'), owner('stop', NOW - MIN)],
      [owner('push'), owner('wait', NOW - MIN)],
      [owner('push', NOW - 25 * HOUR)],
    ]) {
      const t = setup(rows);
      expect(t.check(TIP1).skip, rows.join()).toBe(false);
      expect(fs.existsSync(path.join(t.folder, PB.CHAT_WORD_FILE))).toBe(false);
    }
  });

  it('a stop after the first push takes the word back for the re-push', () => {
    const t = setup([owner('push')]);
    expect(t.check(TIP1).skip).toBe(true);
    t.add(owner('stopp', NOW + MIN));
    expect(t.check(TIP2, NOW + 2 * MIN).skip).toBe(false);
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
    fs.writeFileSync(path.join(t.folder, 'times.jsonl'), `${JSON.stringify({ event: 'ciWatch', sha: TIP1, verdict: 'green' })}\n`);
    expect(t.check(TIP1, NOW + MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
    expect(JSON.parse(fs.readFileSync(t.markOf('uuid:w-real'), 'utf8'))).toMatchObject({ spent: true });
    fs.rmSync(t.stateFile);
    expect(t.check(TIP1, NOW + 2 * MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
    fs.writeFileSync(t.stateFile, JSON.stringify({ active: null, spent: [] }));
    expect(t.check(TIP1, NOW + 3 * MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/spent/) });
  });

  it('fix round 2 M1: an emptied hint file after a use keeps the word used, not fresh', () => {
    // The watch off: a used word with no known CI state asks; a fresh one would have skipped.
    const t = setup([owner('push', NOW - 5 * MIN, { uuid: 'w-real' })], {});
    expect(t.check(TIP1).skip).toBe(true);
    fs.writeFileSync(t.stateFile, JSON.stringify({ active: null, spent: [] }));
    expect(t.check(TIP2, NOW + MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/used once/) });
    fs.rmSync(t.stateFile);
    expect(t.check(TIP2, NOW + MIN)).toMatchObject({ skip: false, why: expect.stringMatching(/used once/) });
    // The watch on and pending: a re-push on the marker's tips, which grow.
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

  it('fix round 2 L1: commit says false when the use cannot be written', () => {
    const t = setup([owner('push')]);
    let failing = true;
    const fsImpl = {
      ...fs,
      writeFileSync: (...a: Parameters<typeof fs.writeFileSync>) => {
        if (failing) throw Object.assign(new Error('fake-disk-full'), { code: 'ENOSPC' });
        return fs.writeFileSync(...a);
      },
    };
    const r = PB.chatWordCheck({ cfg: {}, transcript: t.transcript, folder: t.folder, tip: TIP1, now: NOW, fsImpl });
    expect(r.skip).toBe(true);
    expect(r.skip && r.commit()).toBe(false);
    failing = false;
    expect(r.skip && r.commit()).toBe(true);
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
  it('chatWordOn reads false, 0 and "off" as off, anything else as on', () => {
    expect(PB.chatWordOn({})).toBe(true);
    expect(PB.chatWordOn({ push: { chatWord: true } })).toBe(true);
    for (const v of [false, 0, 'off', 'false']) expect(PB.chatWordOn({ push: { chatWord: v } })).toBe(false);
  });
});
