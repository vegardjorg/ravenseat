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
import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { createServer } from 'http';
import { tmpdir } from 'os';
import { join } from 'path';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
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
  resolutions?: Record<string, { time: string; answer: string | null; by: string | null; via?: { service: string; messageId: string } }>;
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
  batchMissionText: (fresh: object, parts: Task[], texts: Map<string, { text: string; path: string | null }>, now?: string) => string;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision') as {
  grantDecision: (task: object, path: string, ctx: object) => { decision: string; rule: string };
  forbidsChange: (task: object, path: string) => boolean;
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

// PLUGIN-INBOX-1: an answer from a chat is the owner's, but it never opens a protected file by itself. The task is approved by
// the owner, so a file its mission names is given to it without a question: that is what the board's answer does.
describe('an answer from a chat names no file for the grant rules', () => {
  const CI = '.github/workflows/deploy.yml';
  const task = (more: object = {}) => up('A', { waiting_on: ['Q'], mission: 'Fix the build.', ...{ approved_by: 'owner', approved: T1 }, ...more });
  const rule = (o: object, p: string, more: object = {}) => {
    const d = GD.grantDecision(o, p, { config: {}, protectedPaths: ['.github/', 'CLAUDE.md'], realPath: (x: string) => x, readText: () => null, readMission: () => null, ...more });
    return `${d.decision} ${d.rule}`;
  };
  const answered = (answer: string, chat: boolean, o: Task = task()) => {
    const queue: Queue = { tasks: [o], resolutions: { Q: { time: T1, answer, by: 'owner', ...(chat ? { via: { service: 'chat', messageId: '1' } } : {}) } } };
    expect(L.ownerAnswerBonus(queue, ['Q'], answer, T1)).toEqual([{ id: 'A', sp: 'Q' }]);
    return o;
  };

  it.each([
    ['the end of the path', 'Add workflows/deploy.yml', CI],
    ['the whole path', `Add ${CI}`, CI],
    ['a file git does not have yet', 'Add workflows/new.yml', '.github/workflows/new.yml'],
    ['a line break before the name', 'Yes\nAdd workflows/deploy.yml', CI],
    ['other line breaks before the name', 'Yes\r\n\r\nand\rmore Add workflows/deploy.yml\n', CI],
  ])('%s: asked about when the answer came from a chat, granted when it came from the board', (_what, answer, file) => {
    expect(rule(answered(answer, true), file)).toBe('ask hard');
    expect(rule(answered(answer, false), file)).toBe('grant owner-approved');
  });

  it('the bonus line says chat, on one line, and stays the answer in the mission', () => {
    const o = answered('Yes\nAdd a/b.js', true);
    expect(o.bonus?.[0].text).toBe('OWNER_ANSWER Q (2026-10-10, chat): Yes Add a/b.js');
    expect(L.trackBlock(o, { tasks: [o] })).toContain('OWNER_ANSWER Q (2026-10-10, chat): Yes Add a/b.js');
  });

  it('a small text edit to an instruction file is not granted on a name from a chat', () => {
    const diff = 'diff --git a/CLAUDE.md b/CLAUDE.md\n--- a/CLAUDE.md\n+++ b/CLAUDE.md\n@@ -1 +1 @@\n-Old words.\n+New words.\n';
    const mine = { approved_by: undefined, approved: undefined };
    expect(rule(answered('Fix CLAUDE.md', true, task(mine)), 'CLAUDE.md', { diff })).toBe('ask hard');
    expect(rule(answered('Fix CLAUDE.md', false, task(mine)), 'CLAUDE.md', { diff })).toBe('grant text-edit');
  });

  it('a packed task keeps the mark, also when the pack is packed again', () => {
    const pack = (o: Task, text = o.mission ?? '') => L.batchMissionText({ ...task(), id: 'PACK', content_min: 5 }, [o], new Map([[o.id, { text, path: null }]]), T1);
    for (const [chat, want] of [[true, 'ask hard'], [false, 'grant owner-approved']] as [boolean, string][]) {
      const once = pack(answered('Yes\nAdd workflows/deploy.yml', chat));
      expect(once).toContain('Add workflows/deploy.yml');
      expect(rule(task({ mission: once }), CI)).toBe(want);
      expect(rule(task({ mission: pack(task(), once) }), CI)).toBe(want);
    }
  });

  it('a chat answer lifts no "do not touch", and one that says it still counts', () => {
    const banned = () => task({ mission: 'Fix the build. Do not touch a/x.js.' });
    expect(GD.forbidsChange(answered('Change a/x.js', true, banned()), 'a/x.js')).toBe(true);
    expect(GD.forbidsChange(answered('Change a/x.js', false, banned()), 'a/x.js')).toBe(false);
    expect(GD.forbidsChange(task(), 'a/x.js')).toBe(false);
    for (const text of ['Do not touch a/x.js', 'Do not touch the a/ folder']) expect(GD.forbidsChange(answered(text, true), 'a/x.js'), text).toBe(true);
  });

  it('the same answer given again on the board gets its own line, without the mark; a chat adds none after the board', () => {
    const o = answered('Add workflows/deploy.yml', true);
    expect(rule(answered('Add workflows/deploy.yml', false, o), CI)).toBe('grant owner-approved');
    const queue: Queue = { tasks: [o], resolutions: { Q: { time: T2, answer: 'x', by: 'owner', via: { service: 'chat', messageId: '2' } } } };
    expect(L.ownerAnswerBonus(queue, ['Q'], 'Add workflows/deploy.yml', T2)).toEqual([]);
    expect(o.bonus).toHaveLength(2);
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
const [IB, PP, OW, QD, HC, UH]: Any[] = ['pluginInbox', 'pluginPump', 'ownerWait', 'queueDiff', 'hookCatalog', 'userHooks'].map((f) => require(`${LIB}/${f}.js`));

/** A project with this config and queue, and the environment the real commands get in it. */
function chatProject(config: { mode: string; protectedPaths?: string[]; proposals?: object }, queue: object) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rs-inbox-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const folder = join(root, 'data');
  const configFile = join(root, 'queue.config.json');
  writeFileSync(configFile, JSON.stringify(config));
  const { file } = seedQueue(folder, { mode: config.mode as Any, after: (q) => void Object.assign(q, queue) });
  const env: NodeJS.ProcessEnv = { ...PP.readerEnv(process.env), QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile };
  // Hermetic (HE-1): the real commands never see the parent's git, home or track.
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return { root, folder, configFile, env, read: () => JSON.parse(readFileSync(file, 'utf8')) };
}
/**
 * The environment of a shipped chat plugin whose calls end at a server of this test. The plugin has no switch for another address, so its
 * process is started with a fetch that takes only calls to `origin`, and passes them on to `port`.
 */
function pluginEnv(root: string, env: NodeJS.ProcessEnv, origin: string, port: number): NodeJS.ProcessEnv {
  const file = join(root, 'stand-in.cjs');
  writeFileSync(file, `const real = globalThis.fetch;
globalThis.fetch = async (to, init) => {
  const { origin, pathname, search } = new URL(to);
  if (origin !== ${JSON.stringify(origin)}) throw new TypeError('not the address of the service');
  return real('http://127.0.0.1:${port}' + pathname + search, init);
};
`);
  return { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --require "${file.replace(/\\/g, '/')}"`.trim() };
}
/** Nothing answers here: a plugin that took its address from the environment would get no answer. */
const NO_SERVER = 'http://127.0.0.1:1';
const NOTHING_SEEN = { mark: '', tasks: {}, archived: {}, open: [], resolved: [], plans: null };

it.each(['lite', 'full'])("%s mode: saves the answer as the owner's with service and message id, wakes ravenseat wait, and gives no protected file", (mode) => {
  const { root, folder, env, read } = chatProject({ mode, protectedPaths: ['hooks/', '.github/'], proposals: { autoAccept: { enabled: true, maxEstimateMin: null } } }, {
    tasks: [
      { id: 'A-1', status: 'waiting', title: 'One', mission: 'Fix the build.', waiting_on: ['Q-5'], approved_by: 'owner', approved: T1 },
      { id: 'P-1', status: 'proposed', title: 'A proposal', mission: 'Do it', added_by: 'A-1', owned_files: ['src/a.js'] },
      { id: 'P-2', status: 'proposed', title: 'With a hook', mission: 'Do it', added_by: 'A-1', owned_files: ['hooks/a.js'] },
      { id: 'P-3', status: 'proposed', title: 'With a command', mission: 'Do it', added_by: 'A-1', done_when: 'node x.mjs' },
      { id: 'P-4', status: 'proposed', title: 'Four', mission: 'Do it', added_by: 'A-1' },
      { id: 'P-5', status: 'proposed', title: 'Five', mission: 'Do it', added_by: 'A-1' },
    ],
    question: { 'Q-4': { text: 'Which day?' }, 'Q-5': { text: 'How?' }, 'Q-2': { text: 'What name?' }, 'Q-3': { text: 'Add it?', choices: ['Yes, add', 'No'], actions: { 'Yes, add': { task: 'A-1', addFiles: ['hooks/a.js'] } } } },
  });
  const rows: Any[] = [];
  const give = (...list: Any[]) => IB.apply({ name: 'chat', plugin: 'chat', may: ['owner-answer'] }, { list: list.map((m) => ({ from: 4711, ...m })) }, { root, folder, env, log: (r: Any) => rows.push(r) });
  give({ messageId: 'p', text: IB.pair(folder, 'chat').code });
  const { events } = QD.diff(NOTHING_SEEN, QD.read(folder));
  const code = Object.fromEntries(IB.forBatch(folder, 'chat', events, read()).events.map((e: Any) => [e.data.question ?? e.task, e.data.code]));
  const base = OW.snapshot(read());
  rows.length = 0;

  give({ messageId: 41, code: code['Q-2'], text: '--keep' }, { messageId: 42, code: code['P-1'], text: 'yes' }, { messageId: 43, text: 'pause' }, { messageId: 44, text: 'add Fix the login' }, { messageId: 45, code: code['Q-3'], choice: 1 });

  const q = read();
  expect(rows.map((r) => r.detail)).toEqual([/^resolve Q-2: done/, /^approve P-1: done/, /^pause --drain: done/, /^add: done/, /is not for a message/].map((x) => expect.stringMatching(x)));
  expect(q.resolutions['Q-2']).toMatchObject({ answer: '--keep', by: 'owner', via: { service: 'chat', messageId: '41' } });
  expect(q.tasks.find((t: Any) => t.id === 'P-1')).toMatchObject({ status: 'waiting', approved_by: 'owner in chat (chat, message 42)' });
  expect(q.drain.by).toBe('owner');
  expect(q.tasks.at(-1)).toMatchObject({ title: 'Fix the login', status: 'proposed' }); // also with proposals.autoAccept on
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

  // An answer that names a protected file goes through, but gives the file only when it is given on the board: one git has and
  // one it does not have yet.
  copyRepo(root, { files: { '.github/workflows/deploy.yml': 'x\n' }, message: 'start' });
  const cli = (...args: string[]) => spawnSync(process.execPath, [join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'), ...args], { cwd: root, env, encoding: 'utf8' });
  const files = ['.github/workflows/deploy.yml', '.github/workflows/new.yml'];
  const answer = 'Add workflows/deploy.yml\nand workflows/new.yml';
  const chat = IB.run(['resolve', 'Q-5', '--answer', ` ${answer}`, '--by', 'owner'], { root, name: 'chat', messageId: '50', env });
  expect([chat.status, String(chat.stderr)]).toEqual([0, expect.anything()]);
  expect(read().resolutions['Q-5']).toMatchObject({ answer, by: 'owner', via: { service: 'chat', messageId: '50' } });
  expect(read().tasks[0].bonus.map((b: Bonus) => b.text)).toEqual([expect.stringMatching(/^OWNER_ANSWER Q-5 \(\d{4}-\d\d-\d\d, chat\): Add workflows\/deploy\.yml and workflows\/new\.yml$/)]);
  for (const f of files) {
    const r = cli('edit', 'A-1', '--add-files', f);
    expect([r.status, r.stdout + r.stderr], f).toEqual([1, expect.stringMatching(/Not changed/)]);
  }
  expect(read().tasks[0].owned_files ?? []).toEqual([]);
  expect(cli('resolve', 'Q-5', '--answer', answer, '--by', 'owner').status).toBe(0);
  for (const f of files) {
    const r = cli('edit', 'A-1', '--add-files', f);
    expect([r.status, r.stdout + r.stderr], f).toEqual([0, expect.stringMatching(/named in the mission of an owner-approved task/)]);
  }
  expect(read().tasks[0].owned_files).toEqual(files);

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

// PLUGIN-TELEGRAM-1: the shipped plugin as its own process, against a stand-in for Telegram on this machine, up to the real queue
// command. The rules are in telegramPlugin.test.ts.
it('the telegram plugin: turned on, paired, a question sent, and a tap that answers it in queue.json', async () => {
  const { root, folder, configFile, env, read } = chatProject({ mode: 'lite' }, { tasks: [], question: { 'Q-1': { text: 'Blue or red?', choices: ['Blue', 'Red'] } } });
  const updates: Any[] = [];
  const calls: Any[] = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const d of req) text += d;
    const method = String(req.url).split('/').at(-1);
    const body = JSON.parse(text);
    if (method !== 'getUpdates') calls.push({ method, ...body });
    const result = method === 'getUpdates' ? updates.filter((u) => u.update_id >= (body.offset ?? 0)) : { message_id: 70 + calls.length };
    const known = String(req.url).startsWith('/bot1:fake-telegram-token/');
    res.writeHead(known ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify(known ? { ok: true, result } : { ok: false }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  onTestFinished(() => void server.close());

  expect(HC.enableSample('telegram', { root, configFile }).code).toBe(0);
  const [watcher] = UH.readWatchers(JSON.parse(readFileSync(configFile, 'utf8'))).watchers;
  // This test is the reader. With the plugin still on, the queue command would start a real one in the background.
  writeFileSync(configFile, JSON.stringify({ mode: 'lite' }));
  Object.assign(env, { TELEGRAM_BOT_TOKEN: '1:fake-telegram-token', RAVENSEAT_TELEGRAM_TEST_SERVER: NO_SERVER });
  const inPlugin = pluginEnv(root, env, 'https://api.telegram.org', (server.address() as Any).port);
  /** One run, as the reader gives it: the batch with its inbox, and its answer taken in. */
  const run = async (events: Any[] = []) => {
    const x = IB.forBatch(folder, 'telegram', events, read());
    const r = await PP.runBatch(watcher, { schema: 'ravenseat.events.v1', plugin: 'telegram', dropped: 0, events: x.events, inbox: x.inbox }, '', { root, env: inPlugin });
    expect(r).toMatchObject({ exit: 0, timedOut: false, refused: null, stderr: '' });
    IB.repliesSent(folder, 'telegram', x.inbox.replies);
    if (r.stdout) IB.apply({ name: 'telegram', plugin: 'telegram', may: ['owner-answer'] }, IB.readInbox(JSON.parse(r.stdout)), { root, folder, env });
  };
  const sender = { from: { id: 4711 }, chat: { id: 4711, type: 'private' }, date: Math.floor(Date.now() / 1000) };
  updates.push({ update_id: 1, message: { message_id: 1, ...sender, text: `/start ${IB.pair(folder, 'telegram').code}` } });
  await run();
  await run(QD.diff(NOTHING_SEEN, QD.read(folder)).events);
  await run(); // sends the question
  const red = calls.at(-1).reply_markup.inline_keyboard[1][0].callback_data;
  updates.push({ update_id: 2, callback_query: { id: 't', from: { id: 4711 }, message: { message_id: 72, ...sender }, data: red } });
  await run();
  expect(read().resolutions['Q-1']).toMatchObject({ answer: 'Red', by: 'owner', via: { service: 'telegram', messageId: '2' } });
  await run();
  expect(calls.map((c) => c.method)).toEqual(['sendMessage', 'sendMessage', 'answerCallbackQuery', 'editMessageText']);
  expect(calls[1]).toMatchObject({ chat_id: '4711', text: expect.stringContaining('Blue or red?') });
  expect(calls[3]).toMatchObject({ message_id: 72, reply_markup: { inline_keyboard: [] }, text: expect.stringMatching(/Answered Q-1\.$/) });
}, 120_000);

// PLUGIN-SLACK-1: the same for Slack. The rules are in slackPlugin.test.ts.
it('the slack plugin: turned on, paired, a question sent, and a reply in its thread that answers it in queue.json', async () => {
  const { root, folder, configFile, env, read } = chatProject({ mode: 'lite' }, { tasks: [], question: { 'Q-1': { text: 'Blue or red?', choices: ['Blue', 'Red'] } } });
  const token = ['xoxb', 'fake-slack-token'].join('-');
  const messages: Any[] = [];
  const calls: Any[] = [];
  const put = (m: Any) => (messages.push({ type: 'message', ts: `1000.${String(messages.length + 1).padStart(6, '0')}`, ...m }), messages.at(-1));
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const d of req) text += d;
    const url = new URL(String(req.url), 'http://127.0.0.1');
    const method = url.pathname.replace('/api/', '');
    // As Slack: this method reads only the address, the others only JSON that says it is JSON.
    const isJson = String(req.headers['content-type']).startsWith('application/json');
    const args = method === 'conversations.replies' ? Object.fromEntries(url.searchParams) : isJson ? JSON.parse(text) : {};
    calls.push({ method, ...args });
    const result: Any =
      method === 'chat.postMessage'
        ? { channel: 'D1', ts: put({ user: 'U0BOT', bot_id: 'B1', text: args.text, thread_ts: args.thread_ts }).ts }
        : method === 'conversations.replies'
          ? { messages: messages.filter((m) => m.ts === args.ts || (m.thread_ts === args.ts && m.ts > args.oldest)) }
          : method === 'auth.test'
            ? { user_id: 'U0BOT' }
            : method === 'chat.update'
              ? {}
              : { ok: false, error: 'unknown_method' };
    const known = req.headers.authorization === `Bearer ${token}`;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(known ? { ok: true, ...result } : { ok: false, error: 'invalid_auth' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  onTestFinished(() => void server.close());

  expect(HC.enableSample('slack', { root, configFile }).code).toBe(0);
  const [watcher] = UH.readWatchers(JSON.parse(readFileSync(configFile, 'utf8'))).watchers;
  writeFileSync(configFile, JSON.stringify({ mode: 'lite' })); // as above: this test is the reader
  Object.assign(env, { SLACK_BOT_TOKEN: token, SLACK_CHANNEL: 'U0OWNER', RAVENSEAT_SLACK_TEST_SERVER: NO_SERVER });
  const inPlugin = pluginEnv(root, env, 'https://slack.com', (server.address() as Any).port);
  const run = async (events: Any[] = []) => {
    const x = IB.forBatch(folder, 'slack', events, read());
    const r = await PP.runBatch(watcher, { schema: 'ravenseat.events.v1', plugin: 'slack', dropped: 0, events: x.events, inbox: x.inbox }, '', { root, env: inPlugin });
    expect(r).toMatchObject({ exit: 0, timedOut: false, refused: null, stderr: '' });
    IB.repliesSent(folder, 'slack', x.inbox.replies);
    if (r.stdout) IB.apply({ name: 'slack', plugin: 'slack', may: ['owner-answer'] }, IB.readInbox(JSON.parse(r.stdout)), { root, folder, env });
  };
  await run(); // says how to pair
  put({ user: 'U0OWNER', text: IB.pair(folder, 'slack').code, thread_ts: messages[0].ts });
  await run();
  await run(QD.diff(NOTHING_SEEN, QD.read(folder)).events);
  await run(); // sends the question
  const asked = messages.find((m) => m.text.includes('Blue or red?'));
  const reply = put({ user: 'U0OWNER', text: '2', thread_ts: asked.ts });
  await run();
  expect(read().resolutions['Q-1']).toMatchObject({ answer: 'Red', by: 'owner', via: { service: 'slack', messageId: `D1:${reply.ts}` } });
  await run();
  expect(calls.at(-1)).toMatchObject({ method: 'chat.update', channel: 'D1', ts: asked.ts, text: expect.stringMatching(/Answered Q-1\.$/) });
}, 120_000);
