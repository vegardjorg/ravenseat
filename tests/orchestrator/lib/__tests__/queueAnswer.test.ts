// =============================================================
// queueAnswer.test.ts: an owner answer cannot get lost in the work queue.
//
// A task could stay blocked even after the owner had answered: `waiting_on` held free text instead of a registered
// question id. Three measures, proven where they are enforced (the pure functions in queueLogic.js and queue.mjs against a
// copy of the queue in a temporary folder, never the real one):
//   1. add and edit reject a new waiting_on id that is not registered (free text and unregistered), all or nothing;
//      registering it in the same add ({ tasks, question }) is accepted.
//   2. Loose waits (free text, unregistered, answered but blocks) are reported by fill, show and state.
//   3. resolve --answer puts "OWNER_ANSWER <id> (<date>): <answer>" in the mission of every waiting task, once.
// Red first: without these rules waitingOnError/resolveWaits/ownerAnswerBonus do not exist, and add with free text exits 0.
// =============================================================
import { describe, it, expect, beforeEach, afterEach, onTestFinished } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

type Bonus = { time: string; text: string };
type Task = {
  id: string;
  title?: string;
  domain?: string;
  class?: string;
  status: string;
  mission?: string;
  depends_on?: string[];
  waiting_on?: string[];
  owned_files?: string[];
  owner_db?: string[];
  shared_patch?: string[];
  bonus?: Bonus[];
  remarks?: string[];
  added_at?: string;
  added_by?: string;
};
type Queue = {
  tasks: Task[];
  resolved?: string[];
  question?: Record<string, { type: string; text: string; added_at?: string }>;
  resolutions?: Record<string, { time: string; answer: string | null; by: string | null }>;
  limits?: Record<string, unknown>;
  next_migr?: number;
};
type Loose = { id: string; status: string; sp: string; reason: string };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  QUESTION_ID_PATTERN: RegExp;
  waitingOnError: (o: Task, queue: Queue, option?: { earlier?: string[] }) => string[];
  resolveWaits: (queue: Queue) => Loose[];
  resolveWaitsLines: (list: Loose[], option?: { max?: number }) => string[];
  ownerAnswerBonus: (
    queue: Queue,
    ids: string[],
    answer: string | null,
    now?: string,
  ) => { id: string; sp: string }[];
  setQuestion: (queue: Queue, input: unknown, now?: string) => { set: string[]; error: string[] };
  trackBlock: (o: Task, queue: Queue) => string;
};

const T1 = '2026-10-10T10:00:00.000Z';
const T2 = '2026-10-11T08:00:00.000Z';
const FREE_TEXT = 'owner: (a) tear down deactivate_user and build new';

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

const registered = (): Queue['question'] => ({
  'SP-M8d': { type: 'question', text: 'Do we tear down deactivate_user?', added_at: T1 },
});

describe('waitingOnError (the block in add and edit)', () => {
  it('a free-text id is rejected, even when registered with text (the pattern is strict)', () => {
    const queue: Queue = { tasks: [], question: registered() };
    const f = L.waitingOnError(up('X', { waiting_on: [FREE_TEXT] }), queue);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatch(/is not a question id/);
    expect(L.QUESTION_ID_PATTERN.test('SP-M8d')).toBe(true);
    expect(L.QUESTION_ID_PATTERN.test('a'.repeat(41))).toBe(false);
    expect(L.QUESTION_ID_PATTERN.test('Q 9')).toBe(false);
  });

  it('an unregistered id is rejected; a registered id (text and type) is accepted', () => {
    const queue: Queue = { tasks: [], question: registered() };
    expect(L.waitingOnError(up('X', { waiting_on: ['SP-UNKNOWN'] }), queue)[0]).toMatch(
      /SP-UNKNOWN is not registered/,
    );
    expect(L.waitingOnError(up('X', { waiting_on: ['SP-M8d'] }), queue)).toEqual([]);
  });

  it('waits that were already there (edit) are not rejected; new ones are', () => {
    const queue: Queue = { tasks: [], question: registered() };
    const o = up('X', { waiting_on: ['OLD', 'NEW'] });
    const f = L.waitingOnError(o, queue, { earlier: ['OLD'] });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatch(/NEW is not registered/);
  });

  it('setQuestion: a new question with a free-text id is rejected', () => {
    const queue: Queue = { tasks: [] };
    expect(L.setQuestion(queue, { [FREE_TEXT]: { text: 'x' } }).error[0]).toMatch(/invalid id/);
    expect(queue.question).toBeUndefined();
  });
});

describe('resolveWaits (check at fill, show and state)', () => {
  it('free text, unregistered and answered-but-blocks; resolved without text and finished tasks are left out', () => {
    const queue: Queue = {
      tasks: [
        up('A', { waiting_on: [FREE_TEXT] }),
        up('B', { status: 'proposed', waiting_on: ['SP-UNREGISTERED'] }),
        up('C', { waiting_on: ['SP-BLACK'] }),
        up('D', { waiting_on: ['SP-M8d', 'SP-RESOLVED'] }),
        up('E', { status: 'done', waiting_on: [FREE_TEXT] }),
      ],
      question: registered(),
      resolved: ['SP-RESOLVED'],
      resolutions: { 'SP-BLACK': { time: T1, answer: 'Yes', by: 'owner' } },
    };
    expect(L.resolveWaits(queue)).toEqual([
      { id: 'A', status: 'waiting', sp: FREE_TEXT, reason: 'freeText' },
      { id: 'B', status: 'proposed', sp: 'SP-UNREGISTERED', reason: 'unregistered' },
      { id: 'C', status: 'waiting', sp: 'SP-BLACK', reason: 'resolved-blocks' },
    ]);
    const lines = L.resolveWaitsLines(L.resolveWaits(queue), { max: 2 });
    expect(lines[0]).toMatch(/^NOTICE: 3 loose wait\(s\) in 3 task\(s\)/);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toMatch(/\+1 more/);
    expect(L.resolveWaitsLines([])).toEqual([]);
  });
});

describe('ownerAnswerBonus (the answer goes into the mission)', () => {
  it('adds the addendum to every waiting task, once; a new answer gives a new line; done is skipped', () => {
    const queue: Queue = {
      tasks: [
        up('A', { waiting_on: ['SP-M8d'] }),
        up('B', { status: 'proposed', waiting_on: ['SP-M8d', 'OTHER'] }),
        up('C', { status: 'done', waiting_on: ['SP-M8d'] }),
        up('D'),
      ],
    };
    expect(L.ownerAnswerBonus(queue, ['SP-M8d'], ' (a) tear down ', T1)).toEqual([
      { id: 'A', sp: 'SP-M8d' },
      { id: 'B', sp: 'SP-M8d' },
    ]);
    expect(queue.tasks[0].bonus).toEqual([
      { time: T1, text: 'OWNER_ANSWER SP-M8d (2026-10-10): (a) tear down' },
    ]);
    // Idempotent, also on another day.
    expect(L.ownerAnswerBonus(queue, ['SP-M8d'], '(a) tear down', T2)).toEqual([]);
    expect(queue.tasks[0].bonus).toHaveLength(1);
    expect(queue.tasks[2].bonus).toBeUndefined();
    expect(queue.tasks[3].bonus).toBeUndefined();
    // A changed answer is new information and gets added.
    expect(L.ownerAnswerBonus(queue, ['SP-M8d'], '(b) keep', T2)).toHaveLength(2);
    expect(queue.tasks[0].bonus?.[1].text).toBe('OWNER_ANSWER SP-M8d (2026-10-11): (b) keep');
    // Without an answer: nothing.
    expect(L.ownerAnswerBonus(queue, ['SP-M8d'], null, T2)).toEqual([]);
  });

  it('the track block (and so the prompt) shows the OWNER_ANSWER addendum', () => {
    const queue: Queue = { tasks: [up('A', { waiting_on: ['SP-M8d'] })], question: registered() };
    L.ownerAnswerBonus(queue, ['SP-M8d'], 'tear down', T1);
    expect(L.trackBlock(queue.tasks[0], queue)).toContain('OWNER_ANSWER SP-M8d (2026-10-10): tear down');
  });
});

// ---- queue.mjs against a copy of the queue (never the real one) ----
describe('queue.mjs: add/edit reject, state/show give notices, resolve writes the answer in', () => {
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
    folder = mkdtempSync(join(tmpdir(), 'queue-answer-'));
    seedQueue(folder, {
      tasks: [
        up('A', { waiting_on: ['SP-M8d'] }),
        // Old data: free text from before the block.
        up('B', { status: 'proposed', waiting_on: [FREE_TEXT], added_by: 'X-9' }),
      ],
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 },
      extra: { question: registered(), next_migr: 100 },
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('add: free text and an unregistered id are rejected (all or nothing); registering in the same file is accepted', () => {
    const free = run(['add', '--json', JSON.stringify(up('C', { waiting_on: [FREE_TEXT] }))]);
    expect(free.code).toBe(1);
    expect(free.error).toMatch(/C: .*is not a question id/);
    const unreg = run([
      'add',
      '--file',
      writeFile('unreg.json', [up('D'), up('E', { waiting_on: ['SP-NEW'] })]),
    ]);
    expect(unreg.code).toBe(1);
    expect(unreg.error).toMatch(/E: waiting_on SP-NEW is not registered/);
    expect(readQueue().tasks.map((o) => o.id)).toEqual(['A', 'B']);

    const ok = run([
      'add',
      '--file',
      writeFile('ok.json', {
        tasks: [up('E', { waiting_on: ['SP-NEW', 'SP-M8d'] })],
        question: { 'SP-NEW': { type: 'condition', text: 'When the pilot is underway.', context: 'E rolls out after the pilot.' } },
      }),
    ]);
    expect(ok.code).toBe(0);
    expect(readQueue().tasks.map((o) => o.id)).toEqual(['A', 'B', 'E']);
  });

  it('edit: new free-text/unregistered waiting_on is rejected; old free text does not stop other changes', () => {
    const r = run(['edit', 'A', '--json', JSON.stringify({ waiting_on: ['SP-M8d', FREE_TEXT] })]);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/is not a question id/);
    expect(run(['edit', 'A', '--json', '{"waiting_on":["SP-UNREGISTERED"]}']).code).toBe(1);
    expect(readQueue().tasks[0].waiting_on).toEqual(['SP-M8d']);
    expect(run(['edit', 'B', '--json', '{"value":8}']).code).toBe(0);
  });

  it('edit-many cannot edit waiting_on', () => {
    const r = run([
      'edit-many',
      '--file',
      writeFile('m.json', [{ id: 'A', waiting_on: [FREE_TEXT] }]),
    ]);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/unknown field waiting_on/);
  });

  it('state has the resolveWaits field; show has a WARNING line', () => {
    const t = JSON.parse(run(['state']).out || '{}') as { resolveWaits?: Loose[] };
    expect(t.resolveWaits).toEqual([
      { id: 'B', status: 'proposed', sp: FREE_TEXT, reason: 'freeText' },
    ]);
    const v = run(['show']);
    expect(v.out).toMatch(/NOTICE: 1 loose wait\(s\)/);
    expect(v.out).toContain('B (proposed) waiting on');
  });

  it('resolve --answer puts OWNER_ANSWER in the mission once', () => {
    expect(run(['resolve', 'SP-M8d', '--answer', '(a) tear down', '--by', 'owner']).code).toBe(0);
    const r2 = run(['resolve', 'SP-M8d', '--answer', '(a) tear down', '--by', 'owner']);
    expect(r2.code).toBe(0);
    const t = readQueue().tasks[0].bonus ?? [];
    expect(t).toHaveLength(1);
    expect(t[0].text).toMatch(/^OWNER_ANSWER SP-M8d \(\d{4}-\d\d-\d\d\): \(a\) tear down$/);
    expect(readQueue().resolved).toEqual(['SP-M8d']);
  });

  // cicd-RV17 (review rest from PERM-12C): the real cmdResolve after the --owner-said split, not a copy of its id
  // filter (lib/__tests__/approvalAsk.test.ts holds only the split helper).
  it('resolve --choice --by owner --owner-said resolves the one id and keeps the owner line out of the ids', () => {
    seedQueue(folder, {
      extra: {
        question: { 'SETTINGS-CUT-B': { type: 'question', text: 'Cut the settings?', choices: ['Keep it', 'Cut it'], added_at: T1 } },
      },
    });
    const r = run(['resolve', 'SETTINGS-CUT-B', '--choice', '1', '--by', 'owner', '--owner-said', 'owner 11.12 standing rule: keep it']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/^Resolved: SETTINGS-CUT-B \(choice: Keep it\)$/m);
    expect(`${r.out}${r.error}`).not.toMatch(/standing rule/);
    const q = readQueue() as Queue & { resolutions?: Record<string, { answer?: string }> };
    expect(Object.keys(q.resolutions ?? {})).toEqual(['SETTINGS-CUT-B']);
    expect(q.resolutions?.['SETTINGS-CUT-B']?.answer).toBe('Keep it');
  });

  // RESOLVE-SAID-1 (FR-83, FR-87): the owner line is a value, recorded on the resolution, never a second question id.
  describe('resolve --owner-said (RESOLVE-SAID-1)', () => {
    type Res = Record<string, { answer?: string; by?: string; owner_said?: string }>;
    const seedTwo = () =>
      seedQueue(folder, {
        extra: {
          question: {
            'Q-SAID': { type: 'question', text: 'Grant the files?', choices: ['Yes', 'No'], added_at: T1 },
            'Q-OTHER': { type: 'question', text: 'Another one?', choices: ['Yes', 'No'], added_at: T1 },
          },
        },
      });

    it('resolve <id> --choice 2 --by owner --owner-said "text" resolves exactly that id and records the owner line', () => {
      seedTwo();
      const r = run(['resolve', 'Q-SAID', '--choice', '2', '--by', 'owner', '--owner-said', 'text']);
      expect(r.code, r.error).toBe(0);
      expect(r.out).toMatch(/^Resolved: Q-SAID \(choice: No\)$/m);
      const res = (readQueue() as Queue & { resolutions?: Res }).resolutions ?? {};
      expect(Object.keys(res)).toEqual(['Q-SAID']);
      expect(res['Q-SAID']).toMatchObject({ answer: 'No', by: 'owner', owner_said: 'text' });
    });

    it('an owner line that looks like a question id is still the line, never a second id', () => {
      seedTwo();
      const r = run(['resolve', 'Q-SAID', '--choice', '1', '--by', 'owner', '--owner-said', 'Q-OTHER']);
      expect(r.code, r.error).toBe(0);
      const res = (readQueue() as Queue & { resolutions?: Res }).resolutions ?? {};
      expect(Object.keys(res)).toEqual(['Q-SAID']);
      expect(res['Q-SAID']?.owner_said).toBe('Q-OTHER');
    });

    it('a stray unquoted word is refused with the flag it probably belonged to; nothing is resolved', () => {
      seedTwo();
      const r = run(['resolve', 'Q-SAID', '--choice', '1', '--by', 'owner', '--answer', 'keep', 'it, owner said so']);
      expect(r.code).toBe(1);
      expect(r.error).toMatch(/"it, owner said so" is not a question id/);
      expect(r.error).toMatch(/--answer/);
      expect((readQueue() as Queue & { resolutions?: Res }).resolutions ?? {}).toEqual({});
    });

    it('without --by owner no owner line is recorded', () => {
      seedTwo();
      const r = run(['resolve', 'Q-SAID', '--choice', '1', '--by', 'orchestrator', '--owner-said', 'text']);
      expect(r.code, r.error).toBe(0);
      expect((readQueue() as Queue & { resolutions?: Res }).resolutions?.['Q-SAID']?.owner_said).toBeUndefined();
    });
  });

  // TOKEN-14 (lib/showArgs.js; the rules in lib/__tests__/showArgs.test.ts): the CLI smoke for show's flag check and filter.
  it('show --full --grep x exits 2 with one line; show --filter TOKEN prints only the matching rows', () => {
    seedQueue(folder, { tasks: [up('TOKEN-14'), up('TOKEN-8'), up('OTHER-1')] });
    const bad = run(['show', '--full', '--grep', 'x']);
    expect(bad.code).toBe(2);
    expect(bad.out).toBe('');
    expect(bad.error.trim().split('\n')).toHaveLength(1);
    expect(bad.error).toMatch(/^show: unknown flag --grep .*Example: ravenseat show --filter TOKEN/);
    const hit = run(['show', '--filter', 'TOKEN']);
    expect(hit.code, hit.error).toBe(0);
    expect(hit.out).toMatch(/^TOKEN-14\s/m);
    expect(hit.out).toMatch(/^TOKEN-8\s/m);
    expect(hit.out).not.toContain('OTHER-1');
    expect(hit.out).toContain('show --filter "TOKEN": 2 of 3 row(s) match.');
    const none = run(['show', '--full', '--filter', 'zzzqq']);
    expect(none.code).toBe(0);
    expect(none.out.trim()).toBe('show: 0 of 3 row(s) match --filter "zzzqq".');
  });
});

// PLUGIN-INBOX-1: a message from the owner's paired chat user, through the real queue command. The rules are in pluginInbox.test.ts.
const LIB ='../../../../plugin/scripts/orchestrator/lib';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const IB: Any = require(`${LIB}/pluginInbox.js`);
const PP: Any = require(`${LIB}/pluginPump.js`);
const OW: Any = require(`${LIB}/ownerWait.js`);
const QD: Any = require(`${LIB}/queueDiff.js`);

it.each(['lite', 'full'])("%s mode: saves the answer as the owner's with service and message id, wakes ravenseat wait, and gives no protected file", (mode) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rs-inbox-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const folder = join(root, 'data');
  const configFile = join(root, 'queue.config.json');
  writeFileSync(configFile, JSON.stringify({ mode, protectedPaths: ['hooks/'] }));
  const { file } = seedQueue(folder, {
    mode: mode as Any,
    after: (q) =>
      void Object.assign(q, {
        tasks: [
          { id: 'A-1', status: 'waiting', title: 'One' },
          { id: 'P-1', status: 'proposed', title: 'A proposal', mission: 'Do it', added_by: 'A-1', owned_files: ['src/a.js'] },
          { id: 'P-2', status: 'proposed', title: 'With a hook', mission: 'Do it', added_by: 'A-1', owned_files: ['hooks/a.js'] },
          { id: 'P-3', status: 'proposed', title: 'With a command', mission: 'Do it', added_by: 'A-1', done_when: 'node x.mjs' },
          { id: 'P-4', status: 'proposed', title: 'Four', mission: 'Do it', added_by: 'A-1' },
          { id: 'P-5', status: 'proposed', title: 'Five', mission: 'Do it', added_by: 'A-1' },
        ],
        question: { 'Q-4': { text: 'Which day?' }, 'Q-5': { text: 'How?' }, 'Q-2': { text: 'What name?' }, 'Q-3': { text: 'Add it?', choices: ['Yes, add', 'No'], actions: { 'Yes, add': { task: 'A-1', addFiles: ['hooks/a.js'] } } } },
      }),
  });
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  const env = { ...PP.readerEnv(process.env), QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile };
  const rows: Any[] = [];
  const give = (...list: Any[]) => IB.apply({ name: 'chat', plugin: 'chat', may: ['owner-answer'] }, { list: list.map((m) => ({ from: 4711, ...m })) }, { root, folder, env, log: (r: Any) => rows.push(r) });
  give({ messageId: 'p', text: IB.pair(folder, 'chat').code });
  const { events } = QD.diff({ mark: '', tasks: {}, archived: {}, open: [], resolved: [], plans: null }, QD.read(folder));
  const code = Object.fromEntries(IB.forBatch(folder, 'chat', events, read()).events.map((e: Any) => [e.data.question ?? e.task, e.data.code]));
  const base = OW.snapshot(read());
  rows.length = 0;

  give({ messageId: 41, code: code['Q-2'], text: '--keep' }, { messageId: 42, code: code['P-1'], text: 'yes' }, { messageId: 43, text: 'pause' }, { messageId: 44, text: 'add Fix the login' }, { messageId: 45, code: code['Q-3'], choice: 1 });

  const q = read();
  expect(rows.map((r) => r.detail)).toEqual([/^resolve Q-2: done/, /^approve P-1: done/, /^pause --drain: done/, /^add: done/, /is not for a message/].map((x) => expect.stringMatching(x)));
  expect(q.resolutions['Q-2']).toMatchObject({ answer: '--keep', by: 'owner', via: { service: 'chat', messageId: '41' } });
  expect(q.tasks.find((t: Any) => t.id === 'P-1')).toMatchObject({ status: 'waiting', approved_by: 'owner in chat (chat, message 42)' });
  expect(q.drain.by).toBe('owner');
  expect(q.tasks.at(-1)).toMatchObject({ title: 'Fix the login', status: 'proposed' });
  expect(q.resolutions['Q-3']).toBeUndefined();
  expect(q.tasks[0].owned_files ?? []).toEqual([]);
  expect(OW.ownerActions(q, base)).toEqual(expect.arrayContaining([{ action: 'resolve', id: 'Q-2' }, { action: 'approve', id: 'P-1' }]));

  // The board was first: the command itself stops, under the queue lock.
  const late = IB.run(['resolve', 'Q-2', '--answer', ' other', '--by', 'owner'], { root, name: 'chat', messageId: '46', env });
  expect(late.status).toBe(IB.EXIT_ANSWERED);
  expect(read().resolutions['Q-2'].answer).toBe('--keep');
  for (const [id, why] of [['P-2', /gets a protected file or a whole folder. Approve it on the board/], ['P-3', /has a done command. Approve it on the board/]] as [string, RegExp][]) {
    const no = IB.run(['approve', id], { root, name: 'chat', messageId: '47', env });
    expect([no.status, String(no.stderr)], id).toEqual([IB.EXIT_REFUSED, expect.stringMatching(why)]);
    expect(read().tasks.find((t: Any) => t.id === id).status, id).toBe('proposed');
  }

  // An answer that names a protected file, also by the end of its path, is for the board; an ordinary file is not.
  mkdirSync(join(root, 'hooks', 'deep'), { recursive: true });
  writeFileSync(join(root, 'hooks', 'deep', 'x.js'), '');
  for (const args of [['init', '-q'], ['add', 'hooks']]) expect(spawnSync('git', args, { cwd: root, env }).status, args[0]).toBe(0);
  for (const [text, status] of [['hooks/a.js', IB.EXIT_REFUSED], ['deep/x.js', IB.EXIT_REFUSED], ['src/a.js', 0]] as [string, number][]) {
    const r = IB.run(['resolve', 'Q-5', '--answer', ` Change ${text}`, '--by', 'owner'], { root, name: 'chat', messageId: '50', env });
    expect([r.status, String(r.stderr)], text).toEqual([status, status ? expect.stringMatching(/names a protected file or a folder. Answer it on the board/) : expect.anything()]);
    expect(read().resolutions['Q-5']?.answer, text).toBe(status ? undefined : 'Change src/a.js');
  }

  // Without --by owner the name of the chat is not used: the row says what the caller said.
  for (const [args, by] of [[['approve', 'P-4'], undefined], [['approve', 'P-5', '--by', 'hook:other'], 'hook:other']] as [string[], string | undefined][]) {
    const r = IB.run(args, { root, name: 'chat', messageId: '48', env });
    expect([r.status, r.stderr], args[1]).toEqual([0, expect.anything()]);
    expect(read().tasks.find((t: Any) => t.id === args[1]).approved_by, args[1]).toBe(by);
  }
  expect(IB.run(['resolve', 'Q-4', '--answer', ' x', '--by', 'hook:other'], { root, name: 'chat', messageId: '49', env }).status).toBe(0);
  expect(read().resolutions['Q-4']).toMatchObject({ answer: 'x', by: 'hook:other' });
  expect(read().resolutions['Q-4'].via).toBeUndefined();
}, 120_000);
