/* e2e-ok: every test runs the real command, since the claim is that queue.json on disk keeps its bytes */
// CLI-QUESTION-READ-1 (FR-237): two reviewers looked up a question with `ravenseat question <id> --json`, and the queue
// was saved. With only an id the command is a lookup: it prints the stored question with its answer and writes nothing.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanGitEnv } from '../../__tests__/fixtures/gitTemplate';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const NOW = '2026-12-27T07:00:00.000Z';
const STORED = {
  type: 'question', text: 'Which format?', category: 'product', context: 'The export needs one.', choices: ['CSV', 'JSON'],
  recommendation: 'CSV', if_yes: 'We build CSV.', if_no: 'We build JSON.', track: 'A', added_at: '2026-12-26T10:00:00.000Z',
};
const ANSWER = { time: '2026-12-27T06:00:00.000Z', answer: 'CSV (note: with a header)', by: 'owner', logged: false };

describe('ravenseat question <id> with no fields', () => {
  let folder: string;
  const file = () => join(folder, 'queue.json');
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE_MJS, 'question', ...args], {
      env: cleanGitEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
      encoding: 'utf8',
      windowsHide: true,
    });
    return { code: r.status, out: r.stdout, error: r.stderr };
  };
  /** Runs it and checks that queue.json has the same bytes and the same time as before. */
  const reads = (...args: string[]) => {
    const [text, time] = [readFileSync(file(), 'utf8'), statSync(file()).mtimeMs];
    const r = run(...args);
    expect(readFileSync(file(), 'utf8')).toBe(text);
    expect(statSync(file()).mtimeMs).toBe(time);
    return r;
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-qshow-'));
    seedQueue(folder, {
      now: NOW,
      tasks: [{ id: 'A', title: 'Task A', domain: 'x', class: 'K', status: 'waiting', mission: 'm', value: 5, content_min: 60, depends_on: [], waiting_on: ['Q-OPEN', 'Q-LOOSE'], added_at: NOW }],
      extra: { question: { 'Q-DONE': STORED, 'Q-OPEN': { ...STORED, text: 'Which color?' } }, resolved: ['Q-DONE'], resolutions: { 'Q-DONE': ANSWER } },
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('prints the stored question with its answer and leaves queue.json unchanged', () => {
    const r = reads('Q-DONE');
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toContain('Question set');
    for (const part of ['Q-DONE  [question; resolved]', STORED.text, '1. CSV (recommended)', STORED.context, STORED.added_at, `answer: ${ANSWER.answer} (by owner, ${ANSWER.time})`])
      expect(r.out).toContain(part);
    expect(r.out).not.toContain('Q-OPEN');
  });

  it('with --json, before or after the id: the stored fields, the answer and nothing else on stdout', () => {
    for (const args of [['Q-DONE', '--json'], ['--json', 'Q-DONE']]) {
      const r = reads(...args);
      expect(r.code, r.error).toBe(0);
      expect(JSON.parse(r.out)).toEqual({ id: 'Q-DONE', ...STORED, resolved: true, resolution: ANSWER, tasks: [] });
    }
    expect(JSON.parse(reads('Q-OPEN', '--json').out)).toMatchObject({ id: 'Q-OPEN', text: 'Which color?', resolved: false, resolution: null, tasks: ['A'] });
  });

  it('an id a task waits on without a text says so', () => {
    const r = reads('Q-LOOSE');
    expect(r.code).toBe(0);
    expect(r.out).toContain('(missing text');
  });

  it('an unknown id says so and exits 1, with and without --json', () => {
    for (const args of [['Q-GONE'], ['Q-GONE', '--json'], ['constructor']]) {
      const r = reads(...args);
      expect(r.code).toBe(1);
      expect(r.error).toContain(`Unknown question ${args[0]}`);
      expect(r.out).toBe('');
    }
  });

  it('finds an answered question in the archive, and says when the archive cannot be read', () => {
    const archive = join(folder, 'queue-archive.json');
    writeFileSync(archive, JSON.stringify({ version: 1, tasks: [], questions: { 'Q-ARCH': { question: STORED, resolution: ANSWER, archived_at: NOW } } }));
    const r = reads('Q-ARCH', '--json');
    expect(r.code, r.error).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ id: 'Q-ARCH', text: STORED.text, resolved: true, resolution: { answer: ANSWER.answer } });
    writeFileSync(archive, '{ broken');
    const broken = reads('Q-ARCH');
    expect(broken.code).toBe(1);
    expect(broken.error).toContain('the archive cannot be read');
  });

  it('a word that is no field is refused, not taken for a lookup or a write', () => {
    for (const args of [['Q-DONE', '--txt', 'New text'], ['Q-DONE', '--text=New text'], ['Q-DONE', '--file'], ['Q-DONE', 'Q-OPEN']]) {
      const r = reads(...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.error).toContain('Nothing changed');
    }
  });

  it('a queue.json that cannot be read gives the error other lookups give', () => {
    writeFileSync(file(), '{ broken');
    const r = reads('Q-DONE');
    expect(r.code).toBe(1);
    expect(r.error).toContain('queue.json does not parse');
  });

  it('with a field it writes as before', () => {
    const r = run('Q-OPEN', '--text', 'Which colors?');
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('Question set (1): Q-OPEN');
    expect(JSON.parse(readFileSync(file(), 'utf8')).question['Q-OPEN']).toMatchObject({ ...STORED, text: 'Which colors?' });
    // --json beside a field changes nothing about that.
    expect(run('Q-OPEN', '--recommendation', 'JSON', '--json').out).toContain('Question set (1): Q-OPEN');
    expect(JSON.parse(readFileSync(file(), 'utf8')).question['Q-OPEN'].recommendation).toBe('JSON');
  });
});
