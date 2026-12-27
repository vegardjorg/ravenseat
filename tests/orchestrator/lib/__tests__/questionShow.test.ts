// CLI-QUESTION-READ-1 (FR-237): two reviewers looked up a question with `ravenseat question <id> --json`, and the queue
// was saved. With only an id the command is a lookup. Unit level: no process. The runs of the real command (queue.json
// keeps its bytes, a call with a field writes) are in queueQuestionRegistered.test.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showQuestion } from '../../../../plugin/scripts/orchestrator/cli/owner.mjs';

const NOW = '2026-12-27T07:00:00.000Z';
const STORED = {
  type: 'question', text: 'Which format?', category: 'product', context: 'The export needs one.', choices: ['CSV', 'JSON'],
  recommendation: 'CSV', if_yes: 'We build CSV.', if_no: 'We build JSON.', track: 'A', added_at: '2026-12-26T10:00:00.000Z',
};
const ANSWER = { time: '2026-12-27T06:00:00.000Z', answer: 'CSV (note: with a header)', by: 'owner', logged: false };

describe('showQuestion: ravenseat question <id> with no fields', () => {
  let folder: string;
  const queue = () => ({
    tasks: [{ id: 'A', status: 'waiting', waiting_on: ['Q-OPEN', 'Q-LOOSE'] }],
    question: { 'Q-DONE': STORED, 'Q-OPEN': { ...STORED, text: 'Which color?' } },
    resolved: ['Q-DONE', 'Q-BARE'],
    resolutions: { 'Q-DONE': ANSWER },
  });
  /** What it prints, or the refusal it stops with. */
  const show = (...words: string[]) => {
    const out: string[] = [];
    let error: string | null = null;
    showQuestion(words.find((w) => !w.startsWith('--')), {
      words, queue, folder, say: (t: string) => out.push(t), stop: (t: string) => { error = t; },
    } as never);
    return { out: out.join('\n'), error: error as string | null };
  };
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'queue-qshow-')); });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('prints the stored question with its answer, and no other question', () => {
    const { out, error } = show('Q-DONE');
    expect(error).toBeNull();
    for (const part of ['Q-DONE  [question; resolved]', STORED.text, '1. CSV (recommended)', STORED.context, STORED.added_at, `answer: ${ANSWER.answer} (by owner, ${ANSWER.time})`])
      expect(out).toContain(part);
    expect(out).not.toContain('Q-OPEN');
  });

  it('with --json, before or after the id: the stored fields and the answer', () => {
    for (const words of [['Q-DONE', '--json'], ['--json', 'Q-DONE']])
      expect(JSON.parse(show(...words).out)).toEqual({ id: 'Q-DONE', ...STORED, resolved: true, resolution: ANSWER, tasks: [] });
    expect(JSON.parse(show('Q-OPEN', '--json').out)).toMatchObject({ id: 'Q-OPEN', text: 'Which color?', resolved: false, resolution: null, tasks: ['A'] });
  });

  it('an id without a stored text says so: one a task waits on, and one that is only resolved', () => {
    expect(show('Q-LOOSE').out).toContain('(missing text');
    const bare = show('Q-BARE').out;
    expect(bare).toContain('Q-BARE  [question; resolved]');
    expect(bare).toContain('answer: (none stored)');
  });

  it('an unknown id says so, with and without --json', () => {
    for (const words of [['Q-GONE'], ['Q-GONE', '--json'], ['constructor']]) expect(show(...words)).toEqual({ out: '', error: `Unknown question ${words[0]}` });
  });

  it('finds an answered question in the archive, and says when the archive cannot be read', () => {
    const archive = join(folder, 'queue-archive.json');
    writeFileSync(archive, JSON.stringify({ version: 1, tasks: [], questions: { 'Q-ARCH': { question: STORED, resolution: ANSWER, archived_at: NOW } } }));
    expect(JSON.parse(show('Q-ARCH', '--json').out)).toMatchObject({ id: 'Q-ARCH', text: STORED.text, resolved: true, resolution: { answer: ANSWER.answer } });
    writeFileSync(archive, '{ broken');
    expect(show('Q-ARCH').error).toContain('the archive cannot be read');
  });

  it('a word that is no field is refused, not taken for a lookup', () => {
    for (const words of [['Q-DONE', '--txt', 'New text'], ['Q-DONE', '--text=New text'], ['Q-DONE', '--file'], ['Q-DONE', 'Q-OPEN']]) {
      const { out, error } = show(...words);
      expect(error, words.join(' ')).toContain('Nothing changed');
      expect(out).toBe('');
    }
  });
});
