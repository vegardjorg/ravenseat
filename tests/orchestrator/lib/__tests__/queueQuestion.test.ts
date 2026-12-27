// =============================================================
// queueQuestion.test.ts: owner questions and resolutions with timestamps in the work queue.
//
// `question` is the text behind the ids in `waiting_on` (type, text, recommendation, source), and `resolutions` is the
// answer with time and who. Both are optional: an old queue.json without them works unchanged, and the id still sits in
// `resolved` (that list is what the blockers read). The tests prove the rules where they are enforced: the pure functions
// in queueLogic.js, and queue.mjs against a copy of the queue in a temporary folder (QUEUE_FOLDER), never the real one.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { cleanEnv } from '../../__tests__/helpers/runNode';

type Question = {
  type: string;
  text: string;
  recommendation?: string;
  source?: string;
  added_at: string;
};
type Resolution = { time: string; answer: string | null; by: string | null; logged?: boolean };
type Task = {
  id: string;
  title?: string;
  domain?: string;
  class?: 'K' | 'D' | 'D+' | 'U';
  status: string;
  mission?: string;
  depends_on?: string[];
  waiting_on?: string[];
  owned_files?: string[];
  owner_db?: string[];
  shared_patch?: string[];
  branch?: string;
  added_at?: string;
};
type Queue = {
  tasks: Task[];
  resolved?: string[];
  question?: Record<string, Question>;
  resolutions?: Record<string, Resolution>;
  limits?: Record<string, unknown>;
  next_migr?: number;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  QUESTION_TYPES: string[];
  setQuestion: (queue: Queue, input: unknown, now?: string) => { set: string[]; error: string[] };
  resolve: (
    queue: Queue,
    ids: string[],
    option?: { answer?: string | null; by?: string | null; now?: string },
  ) => { resolved: string[]; error: string[] };
  unlogged: (queue: Queue) => ({ sp: string } & Resolution)[];
  markLogged: (queue: Queue, ids: string[]) => { marked: string[]; error: string[] };
  questionOverview: (queue: Queue) => {
    sp: string;
    type: string;
    text: string | null;
    resolved: boolean;
    answer: string | null;
    tasks: string[];
  }[];
  questionWithoutText: (tasks: Task[], queue: Queue) => string[];
  answerBlock: (o: Task, queue: Queue) => string | null;
  blockers: (o: Task, tasks: Task[], resolved?: string[]) => string[];
  selectNext: (queue: Queue, now?: number) => { id: string }[];
  statusAtAdd: (fresh: { added_by?: string }, tasks?: Task[]) => string;
};

const T1 = '2026-10-01T10:00:00.000Z';
const T2 = '2026-10-01T12:30:00.000Z';

function up(id: string, field: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    domain: 'client',
    class: 'K',
    status: 'waiting',
    mission: `Do ${id}.`,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    owner_db: [],
    shared_patch: [],
    added_at: T1,
    ...field,
  };
}

describe('statusAtAdd', () => {
  it('a plugin with the word agent in its name is treated as any other plugin; an agent label still proposes', () => {
    for (const by of ['hook:bot', 'hook:my-agent', 'hook:agent']) expect(L.statusAtAdd({ added_by: by }), by).toBe('waiting');
    for (const by of ['kickstart agent', 'review A-1', 'A-1-r2']) expect(L.statusAtAdd({ added_by: by }, [up('A-1')]), by).toBe('proposed');
  });
});

describe('setQuestion', () => {
  it('sets new questions with added_at; type is question when not given', () => {
    const queue: Queue = { tasks: [] };
    const r = L.setQuestion(
      queue,
      {
        Q8: { text: 'Which accounting system?', recommendation: 'Answer when known.', source: 'plan § 2' },
        'CONDITIONAL-X': { type: 'condition', text: 'Delta 58 is stable.' },
      },
      T1,
    );
    expect(r).toEqual({ set: ['Q8', 'CONDITIONAL-X'], error: [] });
    expect(queue.question?.Q8).toEqual({
      type: 'question',
      text: 'Which accounting system?',
      recommendation: 'Answer when known.',
      source: 'plan § 2',
      added_at: T1,
    });
    expect(queue.question?.['CONDITIONAL-X'].type).toBe('condition');
    expect(L.QUESTION_TYPES).toEqual(['question', 'condition', 'lawyer', 'owner-task']);
  });

  it('all or nothing: one invalid question, and nothing is changed', () => {
    const queue: Queue = { tasks: [] };
    const r = L.setQuestion(queue, {
      A: { text: 'Valid' },
      B: { type: 'maybe', text: 'Invalid type' },
      C: { text: '   ' },
      D: { text: 'x', unknown: 1 },
      '-E': { text: 'id with a leading hyphen' },
    });
    expect(r.set).toEqual([]);
    expect(r.error.join('\n')).toMatch(/B: type must be/);
    expect(r.error.join('\n')).toMatch(/C: text missing/);
    expect(r.error.join('\n')).toMatch(/D: unknown field unknown/);
    expect(r.error.join('\n')).toMatch(/-E: invalid id/);
    expect(queue.question).toBeUndefined();
    expect(L.setQuestion(queue, [{ text: 'list' }]).error[0]).toMatch(/must be an object/);
  });

  it('an update keeps the fields not included and added_at; null never removes the recommendation (audit gap 7)', () => {
    const queue: Queue = { tasks: [] };
    L.setQuestion(queue, { A: { type: 'lawyer', text: 'First', recommendation: 'Wait' } }, T1);
    L.setQuestion(queue, { A: { text: 'Other' } }, T2);
    expect(queue.question?.A).toEqual({
      type: 'lawyer',
      text: 'Other',
      recommendation: 'Wait',
      added_at: T1,
    });
    expect(L.setQuestion(queue, { A: { recommendation: null } }, T2).error[0]).toMatch(/recommendation cannot be removed/);
    expect(queue.question?.A).toEqual({ type: 'lawyer', text: 'Other', recommendation: 'Wait', added_at: T1 });
  });
});

describe('resolve: resolved as before, and resolutions with timestamps', () => {
  it('with an answer: the id in resolved and in resolutions with time, answer, who and logged: false', () => {
    const queue: Queue = { tasks: [], resolved: ['OLD'] };
    expect(L.resolve(queue, ['Q8'], { answer: '  Ledgerly  ', by: 'owner', now: T1 })).toEqual({
      resolved: ['Q8'],
      error: [],
      answer: 'Ledgerly',
      unblocked: [],
    });
    expect(queue.resolved).toEqual(['OLD', 'Q8']);
    expect(queue.resolutions?.Q8).toEqual({ time: T1, answer: 'Ledgerly', by: 'owner', logged: false });
  });

  it('without an answer (backward compatible): time, answer null; an earlier resolution is kept unchanged', () => {
    const queue: Queue = { tasks: [] };
    L.resolve(queue, ['A', 'B'], { now: T1 });
    expect(queue.resolutions?.A).toEqual({ time: T1, answer: null, by: null });
    L.resolve(queue, ['C'], { answer: 'Yes', by: 'owner', now: T1 });
    L.resolve(queue, ['C'], { now: T2 });
    expect(queue.resolutions?.C).toEqual({ time: T1, answer: 'Yes', by: 'owner', logged: false });
  });

  it('a new answer replaces the old one and must be logged again', () => {
    const queue: Queue = { tasks: [] };
    L.resolve(queue, ['A'], { answer: 'First', now: T1 });
    L.markLogged(queue, ['A']);
    L.resolve(queue, ['A'], { answer: 'Other', by: 'owner', now: T2 });
    expect(queue.resolutions?.A).toEqual({ time: T2, answer: 'Other', by: 'owner', logged: false });
  });

  it('an empty answer (the guard rule: empty answer = stop) is rejected, and nothing is changed', () => {
    const queue: Queue = { tasks: [], resolved: [] };
    const r = L.resolve(queue, ['A'], { answer: '   ' });
    expect(r.resolved).toEqual([]);
    expect(r.error[0]).toMatch(/the answer is empty/);
    expect(queue.resolved).toEqual([]);
    expect(queue.resolutions).toBeUndefined();
    expect(L.resolve(queue, []).error[0]).toMatch(/at least one/);
  });
});

describe('unlogged and markLogged', () => {
  it('unlogged = resolutions with an answer not yet logged; without an answer there is nothing to log', () => {
    const queue: Queue = { tasks: [] };
    L.resolve(queue, ['B'], { answer: 'No', now: T2 });
    L.resolve(queue, ['A'], { answer: 'Yes', now: T1 });
    L.resolve(queue, ['C'], { now: T1 });
    expect(L.unlogged(queue).map((x) => x.sp)).toEqual(['A', 'B']);
    expect(L.markLogged(queue, ['A'])).toEqual({ marked: ['A'], error: [] });
    expect(L.unlogged(queue).map((x) => x.sp)).toEqual(['B']);
    expect(queue.resolutions?.A.logged).toBe(true);
  });

  it('all or nothing: an unknown id or a resolution without an answer gives an error and marks nothing', () => {
    const queue: Queue = { tasks: [] };
    L.resolve(queue, ['A'], { answer: 'Yes', now: T1 });
    L.resolve(queue, ['C'], { now: T1 });
    const r = L.markLogged(queue, ['A', 'UNKNOWN', 'C']);
    expect(r.marked).toEqual([]);
    expect(r.error.join('\n')).toMatch(/UNKNOWN is not resolved/);
    expect(r.error.join('\n')).toMatch(/C has no answer/);
    expect(queue.resolutions?.A.logged).toBe(false);
  });
});

describe('answerBlock (the track file includes the answer)', () => {
  it('the answer for every resolved id in waiting_on, with the question, who and when', () => {
    const queue: Queue = { tasks: [] };
    L.setQuestion(queue, {
      Q8: { text: 'Which accounting system?' },
      'CONDITIONAL-Delta': { type: 'condition', text: 'Delta 58 is stable.' },
    });
    L.resolve(queue, ['Q8'], { answer: 'Ledgerly', by: 'owner', now: T1 });
    L.resolve(queue, ['CONDITIONAL-Delta'], { answer: 'Delta 58 is stable from 2.10', by: 'owner', now: T2 });
    L.resolve(queue, ['R2'], { now: T1 });
    const o = up('X', { waiting_on: ['Q8', 'CONDITIONAL-Delta', 'R2', 'OPEN'] });
    const block = L.answerBlock(o, queue) ?? '';
    expect(block).toContain('**Owner answer to what the task waited on**');
    expect(block).toContain(
      '- Q8 (question): "Which accounting system?" Answer: "Ledgerly" (owner, 2026-10-01 10:00 UTC).',
    );
    expect(block).toContain('Fulfilled: "Delta 58 is stable from 2.10"');
    expect(block).toContain('- R2 Resolved 2026-10-01 10:00 UTC, but the answer is not in the queue');
    expect(block).not.toContain('OPEN');
    expect(L.answerBlock(up('Y', { waiting_on: ['OPEN'] }), queue)).toBeNull();
  });
});

describe('PACK-AGE-1: an owner answer given while a part of a pack waited stays binding', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { missionOverrides } = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js') as {
    missionOverrides: (o: Task, queue: Queue) => string[];
  };
  const BINDING = '**Owner answer to what the task waited on**';
  const PACKED = '2026-10-02T08:00:00.000Z';
  const setup = (answeredAt: string, both = false) => {
    const part = (id: string, added_at: string, waiting_on: string[]) => up(id, { status: 'cancelled', added_at, waiting_on });
    const pack = { ...up('PACK', { added_at: PACKED, waiting_on: ['Q1'] }), merged_from: ['A', 'B'] };
    const queue: Queue = { tasks: [part('A', T1, ['Q1']), part('B', T2, both ? ['Q1'] : []), pack] };
    L.setQuestion(queue, { Q1: { text: 'Skip the check?' } });
    L.resolve(queue, ['Q1'], { answer: 'Skip it', by: 'owner', now: answeredAt });
    return { pack, queue };
  };

  it('is binding in the mission and reaches the reviewers, and names the one part it concerns', () => {
    const { pack, queue } = setup('2026-10-01T11:00:00.000Z');
    const block = L.answerBlock(pack, queue) ?? '';
    expect(block).toContain(BINDING);
    expect(block).toContain('- Q1 [part A] (question): "Skip the check?" Answer: "Skip it"');
    expect(block).not.toContain('not binding');
    expect(missionOverrides(pack, queue)).toEqual(['Q1 [part A]: Skip it']);
  });

  it('names no part when every part waited on it', () => {
    const { pack, queue } = setup('2026-10-01T13:00:00.000Z', true);
    expect(L.answerBlock(pack, queue)).toContain('- Q1 (question): "Skip the check?" Answer: "Skip it"');
    expect(missionOverrides(pack, queue)).toEqual(['Q1: Skip it']);
  });

  it('an answer older than every part is background, as before', () => {
    const { pack, queue } = setup('2026-10-01T09:00:00.000Z');
    const block = L.answerBlock(pack, queue) ?? '';
    expect(block).toContain('background, not binding');
    expect(block).not.toContain(BINDING);
    expect(missionOverrides(pack, queue)).toEqual([]);
  });

  it('a task that is not a pack is judged by its own time, as before', () => {
    const { queue } = setup('2026-10-01T11:00:00.000Z');
    const late = up('LATE', { added_at: PACKED, waiting_on: ['Q1'] });
    expect(L.answerBlock(late, queue)).toContain('background, not binding');
    expect(missionOverrides(late, queue)).toEqual([]);
    const early = up('EARLY', { added_at: T1, waiting_on: ['Q1'] });
    expect(L.answerBlock(early, queue)).toContain('- Q1 (question): "Skip the check?" Answer: "Skip it"');
    expect(missionOverrides(early, queue)).toEqual(['Q1: Skip it']);
  });
});

describe('questionOverview and questionWithoutText', () => {
  it('open first (most pending), then resolved; questions without text are included', () => {
    const queue: Queue = {
      tasks: [
        up('A', { waiting_on: ['S1', 'S2'] }),
        up('B', { waiting_on: ['S2'] }),
        up('C', { waiting_on: ['S3'], status: 'done' }),
      ],
    };
    L.setQuestion(queue, { S1: { text: 'One' }, S9: { text: 'None waiting' } });
    L.resolve(queue, ['S1'], { answer: 'Yes', now: T1 });
    const r = L.questionOverview(queue);
    expect(r.map((x) => `${x.sp}:${x.tasks.length}:${x.resolved}`)).toEqual([
      'S2:2:false',
      'S9:0:false',
      'S1:1:true',
    ]);
    expect(r[0].text).toBeNull();
    expect(r[2].answer).toBe('Yes');
    expect(L.questionWithoutText(queue.tasks, queue)).toEqual(['S2', 'S3']);
  });
});

describe('old queue.json without the new fields', () => {
  it('blockers and selectNext work as before; resolved without resolutions unblocks', () => {
    const queue: Queue = {
      tasks: [up('A', { waiting_on: ['S1'] }), up('B', { waiting_on: ['S2'] })],
      resolved: ['S1'],
    };
    expect(L.blockers(queue.tasks[0], queue.tasks, queue.resolved)).toEqual([]);
    expect(L.blockers(queue.tasks[1], queue.tasks, queue.resolved)).toEqual(['waiting on answer: S2']);
    expect(L.selectNext(queue).map((v) => v.id)).toEqual(['A']);
    expect(L.unlogged(queue)).toEqual([]);
    expect(L.questionOverview(queue).map((x) => x.sp)).toEqual(['S2', 'S1']);
  });
});

// ---- queue.mjs against a copy of the queue (never the real one) ----
describe('queue.mjs: question, resolve --answer, resolutions and add with { tasks, question }', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder: string;

  function run(args: string[]): { code: number; out: string; error: string } {
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
        env: {
          ...process.env,
          QUEUE_FOLDER: folder,
          QUEUE_GIT: folder,
          QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: String(x.stdout ?? ''), error: String(x.stderr ?? '') };
    }
  }
  const readQueue = (): Queue => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
  const writeFile = (name: string, content: unknown) => {
    const filePath = join(folder, name);
    writeFileSync(filePath, JSON.stringify(content));
    return filePath;
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-question-'));
    // An old queue.json: without question and resolutions. The tasks are added now: a task added days ago needs an
    // intake triage verdict before `start` (queueTriage.js), and since RETRIAGE-1 the OWNER_ANSWER bonus no longer
    // counts as an edit that makes it fresh.
    const fresh = new Date().toISOString();
    seedQueue(folder, {
      tasks: [up('A', { waiting_on: ['Q8'], added_at: fresh }), up('B', { waiting_on: ['J2'], added_at: fresh })],
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 },
      extra: { next_migr: 100 },
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  // A new plain question carries the card fields.
  const CARD = { category: 'product', context: 'The pilot customer keeps its books in one system.', if_yes: 'We build the export for it.', if_no: 'We wait.' };
  const CARD_ARGS = ['--category', CARD.category, '--context', CARD.context, '--if-yes', CARD.if_yes, '--if-no', CARD.if_no];

  it('question <id> --text ... sets one, and question lists (including those missing text)', () => {
    const r = run([
      'question',
      'Q8',
      ...CARD_ARGS,
      '--text',
      'Which accounting system does the pilot customer use?',
      '--type',
      'question',
      '--recommendation',
      'Answer when known.',
      '--source',
      'plan § 2',
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Question set (1): Q8');
    expect(readQueue().question?.Q8).toMatchObject({
      type: 'question',
      text: 'Which accounting system does the pilot customer use?',
      recommendation: 'Answer when known.',
      source: 'plan § 2',
    });
    const list = run(['question']);
    expect(list.code).toBe(0);
    expect(list.out).toContain('Q8  [question; open, 1 task waiting]');
    expect(list.out).toContain('J2');
    expect(list.out).toContain('(missing text');
    expect(run(['question', 'Q8', '--type', 'maybe']).code).toBe(1);
    expect(run(['question', '--text', 'without id']).code).toBe(1);
  });

  it('question --file: bulk import, all or nothing', () => {
    const error = run([
      'question',
      '--file',
      writeFile('error.json', { Q8: { text: 'Ok' }, J2: { type: 'unknown', text: 'No' } }),
    ]);
    expect(error.code).toBe(1);
    expect(readQueue().question).toBeUndefined();
    const ok = run([
      'question',
      '--file',
      writeFile('ok.json', {
        Q8: { type: 'question', text: 'Legacy system?', source: 'k', recommendation: 'Keep it', ...CARD },
        J2: { type: 'lawyer', text: 'Offline-stamp?', recommendation: 'Send the letter.', context: 'The offline stamp may need consent.' },
      }),
    ]);
    expect(ok.code).toBe(0);
    expect(Object.keys(readQueue().question ?? {})).toEqual(['Q8', 'J2']);
  });

  it('resolve <id> --answer ... --by owner: resolved and resolutions with time; resolutions --unlogged and --mark-logged', () => {
    const r = run(['resolve', 'Q8', '--answer', 'Ledgerly', '--by', 'owner']);
    expect(r.code).toBe(0);
    const queue = readQueue();
    expect(queue.resolved).toEqual(['Q8']);
    expect(queue.resolutions?.Q8).toMatchObject({ answer: 'Ledgerly', by: 'owner', logged: false });
    expect(Date.parse(queue.resolutions?.Q8.time ?? '')).toBeGreaterThan(0);

    const u = run(['resolutions', '--unlogged']);
    expect(u.out).toContain('Q8');
    expect(u.out).toContain('[NOT LOGGED]');
    expect(u.out).toContain('answer: Ledgerly');
    expect(u.out).toContain('--mark-logged Q8');

    expect(run(['resolutions', '--mark-logged', 'UNKNOWN']).code).toBe(1);
    const m = run(['resolutions', '--mark-logged', 'Q8']);
    expect(m.code).toBe(0);
    expect(readQueue().resolutions?.Q8.logged).toBe(true);
    expect(run(['resolutions', '--unlogged']).out).toContain('No unlogged resolutions.');
    expect(run(['resolutions']).out).toContain('[logged]');
  });

  /** `n` unlogged answers Q-01, Q-02, ... one minute apart (the last is the newest), each with a long registered question. */
  const seedAnswers = (n: number) => {
    const ids = Array.from({ length: n }, (_, i) => `Q-${String(i + 1).padStart(2, '0')}`);
    const resolutions = Object.fromEntries(
      ids.map((id, i) => [id, { time: new Date(Date.parse(T1) + i * 60_000).toISOString(), answer: `answer of ${id} ${'x'.repeat(400)} end`, by: 'owner', logged: false }]),
    );
    const question = Object.fromEntries(ids.map((id) => [id, { type: 'question', text: `text of ${id}`, source: 'plan § 2' }]));
    seedQueue(folder, { extra: { ...readQueue(), resolved: ids, resolutions, question } });
    return ids;
  };
  /** The ids that have a row in the output, in the order printed. */
  const rowsOf = (out: string) => [...out.matchAll(/^(Q-\d+) {2}\d{4}-/gm)].map((m) => m[1]);
  const markLine = (out: string) => /--mark-logged (.*)$/m.exec(out)?.[1].trim().split(' ') ?? [];

  it('A1: with 50 unlogged answers, --unlogged prints the newest 10 in short form and how many older there are; --all prints all', () => {
    const ids = seedAnswers(50);
    const short = run(['resolutions', '--unlogged']);
    expect(short.code).toBe(0);
    expect(rowsOf(short.out)).toEqual(ids.slice(-10));
    expect(short.out.match(/^40 older .*ravenseat resolutions --unlogged --all/gm)).toHaveLength(1);
    expect(short.out).toContain('answer: answer of Q-50');
    expect(short.out).not.toContain(' end');
    expect(markLine(short.out)).toEqual(ids.slice(-10));

    const all = run(['resolutions', '--unlogged', '--all']);
    expect(rowsOf(all.out)).toEqual(ids);
    expect(all.out.match(/ end$/gm)).toHaveLength(50);
    expect(all.out).not.toMatch(/^\d+ older/m);
    expect(markLine(all.out)).toEqual(ids);
    // --json has never had a form of its own here: it still prints every row in full.
    expect(run(['resolutions', '--unlogged', '--json']).out).toBe(all.out);
    expect(rowsOf(run(['resolutions']).out)).toEqual(ids);
  });

  it('A2: resolutions with ids prints only those, in full; an unknown id is named with exit 1 and the known ones still come', () => {
    seedAnswers(50);
    const two = run(['resolutions', '--unlogged', 'Q-03', 'Q-50', 'Q-03']);
    expect(two.code).toBe(0);
    expect(rowsOf(two.out)).toEqual(['Q-03', 'Q-50']);
    expect(two.out.match(/ end$/gm)).toHaveLength(2);
    expect(two.out).not.toContain('older');
    expect(markLine(two.out)).toEqual(['Q-03', 'Q-50']);

    const mixed = run(['resolutions', 'Q-03', 'NOPE']);
    expect(mixed.code).toBe(1);
    expect(rowsOf(mixed.out)).toEqual(['Q-03']);
    expect(mixed.error).toContain('NOPE: no answer');
    expect(markLine(mixed.out)).toEqual(['Q-03']);

    // An answer already logged is shown when asked for, but not offered for marking again.
    expect(run(['resolutions', '--mark-logged', 'Q-03']).code).toBe(0);
    const logged = run(['resolutions', '--unlogged', 'Q-03']);
    expect(logged.out).toContain('[logged]');
    expect(logged.out).not.toContain('--mark-logged');
  });

  it('resolve without --answer on an answered question works as before (marked met, the resolution kept); --answer "" stops and changes nothing', () => {
    // An answered question that is missing in resolved (the resolved-blocks repair): a bare resolve marks it again.
    const seeded = readQueue();
    const kept = { time: '2026-10-10T10:00:00.000Z', answer: 'met', by: 'owner', logged: false };
    seedQueue(folder, { extra: { ...seeded, resolutions: { J2: kept } } });
    expect(run(['resolve', 'J2']).code).toBe(0);
    expect(readQueue().resolutions?.J2).toMatchObject({ answer: 'met', by: 'owner' });
    const empty = run(['resolve', 'Q8', '--answer', '']);
    expect(empty.code).toBe(1);
    expect(empty.error).toContain('the answer is empty');
    expect(readQueue().resolved).toEqual(['J2']);
  });

  it('resolve without --answer or --choice on an open question is refused and writes nothing (RESOLVE-HELP-1)', () => {
    const before = readFileSync(join(folder, 'queue.json'), 'utf8');
    const bare = run(['resolve', 'J2']);
    expect(bare.code).toBe(1);
    expect(bare.error).toContain('J2 has no answer yet');
    expect(bare.error).toContain('--answer');
    expect(bare.error).toContain('--choice');
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
  });

  it('add with { tasks, question } adds both in one write; a plain list works as before', () => {
    const r = run([
      'add',
      '--file',
      writeFile('new.json', {
        tasks: [up('C', { waiting_on: ['NEW-1'] })],
        question: { 'NEW-1': { type: 'condition', text: 'When the pilot is underway.', context: 'The rollout waits on the pilot.' } },
      }),
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Added: C');
    expect(r.out).toContain('Question text set: NEW-1');
    expect(readQueue().question?.['NEW-1'].type).toBe('condition');
    // A waiting_on id without text is rejected (not just a warning); see queueAnswer.test.ts.

    const list = run(['add', '--file', writeFile('list.json', [up('D')])]);
    expect(list.code).toBe(0);
    expect(list.out).toContain('Added: D');
    const one = run(['add', '--json', JSON.stringify(up('E'))]);
    expect(one.code).toBe(0);
    expect(readQueue().tasks.map((o) => o.id)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('add is all or nothing: an invalid question stops the tasks too', () => {
    const r = run([
      'add',
      '--file',
      writeFile('error.json', {
        tasks: [up('C')],
        question: { 'NEW-1': { type: 'unknown', text: 'x' } },
      }),
    ]);
    expect(r.code).toBe(1);
    expect(r.error).toContain('question NEW-1: type must be');
    expect(readQueue().tasks.map((o) => o.id)).toEqual(['A', 'B']);
  });

  it('trackFile includes the owner answer the task was waiting on', () => {
    run(['question', 'Q8', '--text', 'Which accounting system?', '--recommendation', 'Ledgerly', ...CARD_ARGS]);
    run(['resolve', 'Q8', '--answer', 'Ledgerly', '--by', 'owner']);
    expect(run(['start', 'A'])).toMatchObject({ code: 0 });
    const out = join(folder, 'track.md');
    expect(run(['trackFile', 'A', '--out', out]).code).toBe(0);
    const text = readFileSync(out, 'utf8');
    expect(text).toContain('**Owner answer to what the task waited on**');
    expect(text).toContain('- Q8 (question): "Which accounting system?" Answer: "Ledgerly" (owner, ');
  });
});

// ---- RESOLVE-HELP-1: a help flag never writes (cli/owner.mjs) ----
// On 18.12 `ravenseat resolve <id> --help` printed "Resolved: <id>" and closed an owner question with no answer.
describe('owner commands: --help prints usage and writes nothing (RESOLVE-HELP-1)', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const USAGE = require('../../../../plugin/scripts/orchestrator/usage/index.js') as {
    commandLines: (command: string, ravenseat?: string) => string[] | null;
  };
  let folder: string;
  const queueText = () => readFileSync(join(folder, 'queue.json'), 'utf8');
  const task = (id: string, field: Record<string, unknown> = {}) => ({
    id, title: `Task ${id}`, domain: 'client', class: 'K', status: 'waiting', mission: `Do ${id}.`,
    depends_on: [], waiting_on: [], owned_files: [], owner_db: [], shared_patch: [], added_at: '2026-12-18T08:00:00.000Z', ...field,
  });

  function run(args: string[]): { code: number; out: string; error: string } {
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
        env: cleanEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: String(x.stdout ?? ''), error: String(x.stderr ?? '') };
    }
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'owner-help-'));
    seedQueue(folder, {
      tasks: [task('A', { waiting_on: ['Q-1'] }), task('P-1', { status: 'proposed', added_by: 'X-9' }), task('D-1', { status: 'done', done: '2026-12-18T09:00:00.000Z' })],
      extra: { question: { 'Q-1': { type: 'question', text: 'Vendor A or B?', choices: ['Vendor A', 'Vendor B'], added_at: '2026-12-18T08:00:00.000Z' } } },
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('resolve <id> --help and -h print the usage, exit 0 and leave the question open', () => {
    const before = queueText();
    for (const args of [
      ['resolve', 'Q-1', '--help'],
      ['resolve', 'Q-1', '-h'],
      ['resolve', '--help', 'Q-1'],
      ['resolve', 'Q-1', '--choice', '1', '--by', 'owner', '--help'],
    ]) {
      const r = run(args);
      expect(r.code, args.join(' ')).toBe(0);
      expect(r.out).toContain('resolve <question>');
      expect(r.out).not.toContain('Resolved:');
      expect(queueText(), args.join(' ')).toBe(before);
    }
    const queue = JSON.parse(queueText());
    expect(queue.resolved ?? []).not.toContain('Q-1');
    expect(queue.resolutions?.['Q-1']).toBeUndefined();
  });

  it('resolve <id> with neither --answer nor --choice is refused and writes nothing; with --choice it resolves', () => {
    const before = queueText();
    const bare = run(['resolve', 'Q-1', '--by', 'owner']);
    expect(bare.code).toBe(1);
    expect(bare.error).toContain('--answer');
    expect(bare.error).toContain('--choice');
    expect(queueText()).toBe(before);
    // The control: the same words with a choice do write, so the checks above are not vacuous.
    expect(run(['resolve', 'Q-1', '--choice', '2', '--by', 'owner']).code).toBe(0);
    expect(JSON.parse(queueText()).resolved).toContain('Q-1');
  });

  it('every write command in cli/owner.mjs given --help or -h writes nothing', () => {
    const before = queueText();
    for (const args of [
      ['question', 'Q-2', '--text', 'New?', '--category', 'product', '--help'],
      ['resolutions', '--mark-logged', 'Q-1', '-h'],
      ['approve', 'P-1', '--by', 'owner', '--help'],
      ['proposals', 'auto', 'on', '--help'],
      ['proposals', 'undo', 'P-1', '-h'],
      ['qa', 'ok', 'D-1', '--help'],
      ['qa', 'deviation', 'D-1', 'the button is grey', '-h'],
      ['qa', 'evidence', 'D-1', 'manual', '--help'],
    ]) {
      const r = run(args);
      expect(r.code, args.join(' ')).toBe(0);
      // The command's own usage: its first line from usage/<command>.txt, after the command name.
      const first = String(USAGE.commandLines(args[0], 'ravenseat')?.[0] ?? '').trim();
      expect(first.length, args[0]).toBeGreaterThan(0);
      expect(r.out, args.join(' ')).toContain(first.slice(first.indexOf(`${args[0]} `)));
      expect(queueText(), args.join(' ')).toBe(before);
    }
  });

  it('--answer=x is no answer (refused); -h as a flag value is still a help request and writes nothing', () => {
    const before = queueText();
    const eq = run(['resolve', 'Q-1', '--answer=x', '--by', 'owner']);
    expect(eq.code).toBe(1);
    expect(eq.error).toContain('Q-1 has no answer yet');
    const h = run(['resolve', 'Q-1', '--answer', '-h', '--by', 'owner']);
    expect(h.code).toBe(0);
    expect(h.out).toContain('resolve <question>');
    expect(queueText()).toBe(before);
  });

  it('the command queueDiagnose prints for an answered question missing in resolved runs (exit 0) and unblocks', () => {
    const q = JSON.parse(queueText());
    q.resolutions = { 'Q-1': { time: '2026-12-18T09:00:00.000Z', answer: 'Vendor B', by: 'owner', logged: false } };
    seedQueue(folder, { extra: q });
    const D = require('../../../../plugin/scripts/orchestrator/lib/queueDiagnose.js') as {
      parallelDiagnose: (queue: unknown, o: { now: number }) => { findings: { type: string; id: string; command?: string }[] };
    };
    const f = D.parallelDiagnose(q, { now: Date.now() }).findings.find((x) => x.type === 'lose-waiting' && x.id === 'A');
    expect(f?.command).toMatch(/ resolve Q-1$/);
    const r = run(String(f?.command).split(' ').slice(-2));
    expect(r.code, r.error).toBe(0);
    const after = JSON.parse(queueText());
    expect(after.resolved).toContain('Q-1');
    expect(after.resolutions['Q-1']).toMatchObject({ answer: 'Vendor B', by: 'owner' });
  });
});
