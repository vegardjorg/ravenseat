// =============================================================
// queueTaskEdit.test.ts: cancel, decline and edit ONE task from the board, with "Undo".
//
// Why: the board could approve a proposal but not decline it, and could not cancel or edit a waiting task, although
// README promised it. The rules live in lib/queueTaskEdit.js (only waiting and proposed tasks; decline only a proposal;
// the edit checked with queueLogic.validate, as add/edit), the write is `queue.mjs cancel` / `queue.mjs edit`, and
// undo of a logged cancel is allowed by queueLogic.undoEntry. All three places are tested: the pure functions,
// queue.mjs against a temporary queue, and the board server (POST /api/task-edit and /api/undo) against the same
// temporary queue (never the real queue or the main repo).
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startBoard } from './helpers/startBoard';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Task = Record<string, unknown> & { id: string; status: string };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TE = require('../../../../plugin/scripts/orchestrator/lib/queueTaskEdit.js') as {
  cancelError: (o: Task | undefined) => string | null;
  cancelTask: (o: Task, option?: { remark?: string | null; now?: string }) => { error: string | null };
  cancelRemark: (reason: unknown, option?: { declined?: boolean }) => string;
  cliCancelHint: (o: Task) => string | null;
  editFields: (form: unknown) => { error: string[]; field: Record<string, unknown> };
  editPlan: (queue: unknown, id: string, form: unknown) => { error: string[]; field?: Record<string, unknown> };
  formFiles: (x: unknown, max?: number) => { files: string[]; error: string[] };
  movedSince: (o: Task, start: unknown) => Record<string, unknown> | null;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as {
  undoEntry: (queue: unknown, option?: unknown) => { error: string[]; entry?: { action: string } };
};

const task = (id: string, status: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: 'ui',
  class: 'K',
  value: 5,
  content_min: 90,
  mission: `scripts/.queue/mission/${id}.md`,
  status,
  depends_on: [],
  waiting_on: [],
  owned_files: [],
  owner_db: [],
  shared_patch: [],
  ...extra,
});

// FAULT-BOM-1: PowerShell 5.1 starts a UTF-8 file with a byte order mark, and a file can be cut or not be JSON at all.
describe('queue.mjs: a JSON file the user saved', () => {
  const QUEUE_MJS = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const BOM = String.fromCharCode(0xfeff);
  const NEW = { id: 'EX-2', title: 'A small thing', mission: 'Change one line.', class: 'K', domain: 'docs', project: 'example' };
  /** One command on in.json in a temporary queue of its own, so the commands run side by side. */
  const call = async (args: string[], text: string, config = '{ "features": { "follow": true } }', prepare?: (folder: string) => void) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-json-file-'));
    try {
      seedQueue(folder, { tasks: [task('EX-1', 'waiting', { domain: 'docs', project: 'example', mission: 'm' })] });
      const conf = path.join(folder, 'queue.config.json');
      fs.writeFileSync(conf, config);
      const file = path.join(folder, 'in.json');
      fs.writeFileSync(file, text);
      prepare?.(folder);
      const env = cleanEnvNoGit({ QUEUE_ROOT: folder, QUEUE_FOLDER: folder, QUEUE_CONFIG: conf, QUEUE_GIT: folder, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') });
      const r = await new Promise<{ code: number | null; out: string }>((done) => {
        const p = spawn(process.execPath, [QUEUE_MJS, ...args.map((x) => (x === 'FILE' ? file : x))], { cwd: folder, env, windowsHide: true });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('close', (code) => done({ code, out }));
      });
      return { ...r, tasks: JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks as Task[], config: fs.readFileSync(conf, 'utf8') };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };
  /** Every command that reads such a file, and what a good one may hold. */
  const COMMANDS: [string[], unknown][] = [
    [['add', '--file', 'FILE'], NEW],
    [['classify', '--file', 'FILE'], { tasks: [NEW] }],
    [['edit-many', '--file', 'FILE'], [{ id: 'EX-1', batched: true }]],
    [['focus', 'save', '--file', 'FILE'], {}],
    [['plan', 'new', '--file', 'FILE'], []],
    [['plan', 'prioritize-many', '--file', 'FILE'], []],
    [['plan', 'capture', '--file', 'FILE'], { title: 'An idea' }],
    [['plan', 'propose', 'PL-1', '--file', 'FILE'], {}],
    [['plan', 'doc', 'new', '--file', 'FILE'], []],
    [['question', '--file', 'FILE'], {}],
    [['follow', 'add', '--file', 'FILE'], {}],
  ];

  it('with a byte order mark it is read, and the task in it is added', async () => {
    const all = await Promise.all(COMMANDS.map(([args, value]) => call(args, BOM + JSON.stringify(value))));
    all.forEach((r, i) => expect(r.out, COMMANDS[i][0].join(' ')).not.toMatch(/could not read|not valid JSON|SyntaxError|\n {4}at /i));
    expect(all[0].code, all[0].out).toBe(0);
    expect(all[0].tasks.map((t) => t.id)).toEqual(['EX-1', 'EX-2']);
    expect(all[2].code, all[2].out).toBe(0);
    expect(all[2].tasks[0].batched).toBe(true);
  }, 60_000);

  it('a broken or missing one gives one plain sentence and exit 1, never a stack trace, and changes nothing', async () => {
    const missing = COMMANDS.map(([args]) => args.map((x) => (x === 'FILE' ? 'gone.json' : x)));
    const runs = [...COMMANDS.map(([args]) => [args, '{"id": "EX-2",'] as const), ...missing.map((args) => [args, ''] as const), [['edit-many', '--file', 'FILE', '--json'], '{'] as const];
    const all = await Promise.all(runs.map(([args, text]) => call([...args], text)));
    all.forEach((r, i) => {
      const what = `${runs[i][0].join(' ')}\n${r.out}`;
      expect(r.code, what).toBe(1);
      expect(r.out, what).toMatch(/could not read .*\.json: |the task is not valid JSON \(/i);
      expect(r.out, what).not.toMatch(/SyntaxError|\n {4}at |node:internal/);
      expect(r.tasks.map((t) => t.id)).toEqual(['EX-1']);
    });
    expect(JSON.parse(all.at(-1)!.out)).toMatchObject({ ok: false, error: [expect.stringMatching(/could not read/)] });
  }, 60_000);

  it('a project config with a byte order mark is read by the commands that change it', async () => {
    const r = await call(['cloud', 'off'], '', `${BOM}{ "baseBranch": "trunk" }\n`);
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(r.config)).toMatchObject({ baseBranch: 'trunk', features: { cloud: false } });
    // checks packs --apply (checks.mjs ownConfig).
    const packs = await call(['checks', 'packs', '--apply'], '', `${BOM}{ "baseBranch": "trunk" }\n`, (folder) =>
      fs.writeFileSync(path.join(folder, 'package.json'), '{ "dependencies": { "next": "1.0.0" } }'),
    );
    expect(packs.code, packs.out).toBe(0);
    expect(JSON.parse(packs.config)).toMatchObject({ baseBranch: 'trunk', review: { packs: expect.arrayContaining(['nextjs']) } });
    // A first init in a repo on master (tasks.mjs pickBaseBranch).
    const init = await call(['init'], '', `${BOM}{ "mode": "lite" }\n`, (folder) => {
      fs.rmSync(path.join(folder, 'queue.json'));
      copyRepo(folder, { branch: 'master', files: {} });
    });
    expect(init.code, init.out).toBe(0);
    expect(init.out).toContain('Base branch: master');
    expect(JSON.parse(init.config)).toEqual({ mode: 'lite', baseBranch: 'master' });
  }, 60_000);
});

// TYPE-DATA-1: the project's own task types through the commands. The rules are taskTypes.test.ts.
describe('queue.mjs: a task with a type', () => {
  const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin');
  const folders: string[] = [];
  afterAll(() => folders.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));

  /** A queue of its own whose config has these types, and a run of one command that must end with exit 0 (or `fails`). */
  function project(taskTypes: unknown, extra: Record<string, unknown> = {}, tasks: Task[] = []) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-task-type-'));
    folders.push(dir);
    const repo = path.join(dir, 'repo');
    copyRepo(repo);
    seedQueue(dir, { tasks, extra });
    const conf = path.join(dir, 'queue.config.json');
    fs.writeFileSync(conf, JSON.stringify({ taskTypes, loadGuard: { minFreeMemoryPct: null } }));
    fs.mkdirSync(path.join(dir, 'docs'));
    fs.copyFileSync(path.join(ORCH, 'docs', 'mission-template.md'), path.join(dir, 'docs', 'mission-template.md'));
    const env = cleanEnvNoGit({
      QUEUE_ROOT: dir, QUEUE_FOLDER: dir, QUEUE_CONFIG: conf, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(dir, 'transcripts'), QUEUE_LOAD: 'free=100', QUEUE_DOCTOR_CHECKS: 'config', DISABLE_UPDATES: '1',
    });
    const run = async (args: string[], fails = false, cwd = dir) => {
      const r = await new Promise<{ code: number | null; out: string }>((done, reject) => {
        const p = spawn(process.execPath, [path.join(ORCH, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { cwd, env, windowsHide: true });
        let out = '';
        p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
        p.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
        p.on('error', reject);
        p.on('close', (code) => done({ code, out }));
      });
      expect(r.code === 0, `${args.join(' ')}: ${r.out}`).toBe(!fails);
      expect(r.out).not.toMatch(/\n {4}at /);
      return r.out;
    };
    const queue = () => JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8')) as { tasks: Task[]; taskTypes?: unknown };
    return { dir, run, queue, stored: (id: string) => queue().tasks.find((o) => o.id === id)! };
  }
  /** A task for add --json; without a class unless `more` has one. */
  const fresh = (id: string, more: object = {}) => JSON.stringify({ ...task(id, 'waiting', { mission: 'Do it.' }), class: undefined, status: undefined, ...more });
  const TYPES = { payments: { base: 'D+', build: { model: 'opus' } }, notes: { base: 'K' } };

  // e2e-ok: which tree a command stands in is read by the process itself, and nothing may be written before the refusal.
  it('a track cannot change a type or its own task\'s type from its worktree; it can still list them', async () => {
    const p = project(TYPES, { taskTypes: { payments: { effort: 'low' } } }, [task('EX-1', 'waiting', { type: 'notes', mission: 'Do it.' })]);
    const track = path.join(p.dir, 'track');
    copyRepo(track, { branch: 'queue/EX-1' });
    const before = p.queue();
    for (const args of [['set', 'payments', 'client', 'codex'], ['off', 'payments'], ['on', 'payments'], ['reset', 'payments']])
      expect(await p.run(['types', ...args], true, track), args[0]).toContain('cannot change anything from inside a track worktree (branch queue/EX-1)');
    expect(await p.run(['edit', 'EX-1', '--type', 'payments'], true, track)).toMatch(/track worktree \(queue\/EX-1\) cannot set type/);
    expect(p.queue()).toEqual(before);
    expect(await p.run(['types'], false, track)).toContain('payments: on top of D+');
  }, 120_000);

  // e2e-ok: the flags, the queue.json lock and what info prints meet only in the real commands.
  it('add and edit set and change it, info and types show it, and types changes its override', async () => {
    const p = project(TYPES);
    await p.run(['add', '--json', fresh('EX-1'), '--type', 'Payments', '--no-criteria-reason', 'a test', '--approved']);
    expect(p.stored('EX-1')).toMatchObject({ type: 'payments', class: 'D+' });
    expect(await p.run(['info', 'EX-1'])).toContain('type: payments (base D+)');
    await p.run(['edit', 'EX-1', '--type', 'notes']);
    expect(p.stored('EX-1')).toMatchObject({ type: 'notes', class: 'K' });
    await p.run(['edit', 'EX-1', '--type', '']);
    expect(p.stored('EX-1')).not.toHaveProperty('type');
    expect(p.stored('EX-1').class).toBe('K');
    expect(await p.run(['info', 'EX-1'])).not.toContain('type:');

    await p.run(['types', 'set', 'payments', 'model', 'sonnet']);
    await p.run(['types', 'off', 'payments']);
    expect(p.queue().taskTypes).toEqual({ payments: { model: 'sonnet', off: true } });
    const listed = await p.run(['types']);
    expect(listed).toMatch(/ {2}K: built in[\s\S]* {2}payments: on top of D\+, turned off \(queue\.json\)\n {4}model: sonnet \(queue\.json\)/);
    expect(await p.run(['types', 'set', 'payments', 'effort', 'huge'], true)).toContain('Nothing was changed.');
    await p.run(['types', 'reset', 'payments']);
    expect(p.queue()).not.toHaveProperty('taskTypes');
  }, 120_000);

  // e2e-ok: that the match runs on the expanded files and before the class is checked shows only in the real add.
  it('add gives a task without a type the first that fits, says why, and leaves a choice by hand alone', async () => {
    const p = project({ payments: { base: 'D+', match: { labels: ['billing'] } }, texts: { base: 'D', match: { paths: ['**/*.md'] } } });
    const add = (id: string, more: object, ...args: string[]) => p.run(['add', '--json', fresh(id, more), '--no-criteria-reason', 'a test', '--approved', ...args]);
    // No class of its own, and a glob that the pattern does not fit until it is a list of files.
    expect(await add('EX-1', { owned_files: ['README.*'] })).toContain('Note: EX-1: type texts, chosen by file README.md.');
    expect(p.stored('EX-1')).toMatchObject({ type: 'texts', class: 'D', owned_files: ['README.md'] });
    const answer = JSON.parse((await add('EX-2', { class: 'K', labels: ['billing'] }, '--answer-json')).trim().split('\n').pop()!);
    expect(answer.typeMatch).toEqual([expect.stringContaining('EX-2: type payments, chosen by label billing, class D+ instead of K.')]);
    expect(await add('EX-3', { class: 'K', labels: ['billing'] }, '--type', 'none')).not.toContain('type payments');
    expect(p.stored('EX-3').class).toBe('K');
    expect(p.stored('EX-3')).not.toHaveProperty('type');
    await add('EX-4', { labels: ['billing'] }, '--type', 'texts');
    expect(p.stored('EX-4')).toMatchObject({ type: 'texts', class: 'D' });
  }, 120_000);

  // e2e-ok: that add, show, doctor and fill go on with a broken type, and what each prints, shows only in the real commands.
  it('a fault in a type is one line in add, show and doctor, and no command stops on it', async () => {
    const p = project(
      { broken: { base: 'X' }, partly: { base: 'K', colour: 'red' } },
      { taskTypes: 'damaged' },
      [task('EX-9', 'waiting', { type: 'deleted', mission: 'Do it.' })],
    );
    const lines = [
      'Task type broken: base is "X", not one of K, U, D, D+, so its tasks run as their class.',
      'Task type partly: the field colour is unknown, so it is left out.',
      'Task types: taskTypes in queue.json must be an object, so no override is read.',
    ];
    const gone = 'EX-9: type deleted is not in taskTypes, so the class decides.';
    // add folds several warnings of one task into one line: the type and the field must still be in it.
    const said = (out: string, id: string) => out.split(/\r?\n/).find((l) => l.startsWith(`WARNING: ${id}: `)) ?? out;
    const add = (id: string, type: string) => p.run(['add', '--json', fresh(id, { class: 'K' }), '--type', type, '--approved']);
    expect(said(await add('EX-1', 'broken'), 'EX-1')).toMatch(/type broken cannot be used \(base is "X"/);
    expect(said(await add('EX-2', 'partly'), 'EX-2')).toMatch(/type partly.*the field colour is unknown/);
    expect(said(await add('EX-3', 'nowhere'), 'EX-3')).toContain('type nowhere is not in taskTypes');
    expect(p.stored('EX-1')).toMatchObject({ type: 'broken', class: 'K' });

    const doctor = JSON.parse(await p.run(['doctor', '--json'])).checks as { name: string; status: string; message: string }[];
    const rows = doctor.filter((c) => /type/i.test(c.message)).map((c) => `${c.status} ${c.message}`);
    expect(rows).toEqual([...lines, gone, 'EX-3: type nowhere is not in taskTypes, so the class decides.'].map((l) => `WARN ${l}`));
    const shown = await p.run(['show']);
    for (const l of lines) expect(shown.split(l), l).toHaveLength(2);
    expect(shown).toContain('2 more about task types: ');
    expect(await p.run(['info', 'EX-1'])).toMatch(/type: broken \(cannot be used .*so class K decides\)/);
    await p.run(['edit', 'EX-9', '--type', 'broken']);
    expect(p.stored('EX-9')).toMatchObject({ type: 'broken', class: 'K' });
    await p.run(['fill', '--scratchpad', path.join(p.dir, 'scratch')]);
    expect(p.queue().tasks.filter((o) => o.status === 'running').length).toBeGreaterThan(0);
  }, 120_000);
});

describe('the rules (pure)', () => {
  it('cancel is allowed for waiting (also on hold) and proposed, refused for running, picked, review and done', () => {
    expect(TE.cancelError(task('A', 'waiting'))).toBeNull();
    expect(TE.cancelError(task('A', 'waiting', { parked: { by: 'x', at: '2026-10-01T00:00:00Z' } }))).toBeNull();
    expect(TE.cancelError(task('A', 'proposed'))).toBeNull();
    for (const s of ['running', 'picked', 'review', 'done', 'cancelled'])
      expect(TE.cancelError(task('A', s))).toMatch(/only waiting and proposed/);
    expect(TE.cancelError(undefined)).toBe('unknown task');
  });

  it('cancelTask sets cancelled and the remark in the same form as set --remark', () => {
    const o = task('A', 'proposed');
    expect(TE.cancelTask(o, { remark: 'declined: duplicate', now: '2026-10-31T10:00:00.000Z' })).toEqual({ error: null });
    expect(o.status).toBe('cancelled');
    expect(o.remarks).toEqual(['2026-10-31T10:00:00.000Z declined: duplicate']);
  });

  it('the remark: "declined: <reason>", "cancelled", and control characters are removed', () => {
    expect(TE.cancelRemark('  not needed ', { declined: true })).toBe('declined: not needed');
    expect(TE.cancelRemark('', { declined: true })).toBe('declined');
    expect(TE.cancelRemark(undefined)).toBe('cancelled');
    expect(TE.cancelRemark('a\nb')).toBe('cancelled: a b');
  });

  it('the CLI hint is for running, picked and review only', () => {
    expect(TE.cliCancelHint(task('A', 'running'))).toContain('ravenseat set A cancelled --remark');
    expect(TE.cliCancelHint(task('A', 'review'))).toContain('ravenseat set A cancelled');
    expect(TE.cliCancelHint(task('A', 'waiting'))).toBeNull();
  });

  it('editFields: value 1-10, content minutes 1-1000, class K/D/D+/U; empty fields are left as they are', () => {
    expect(TE.editFields({ value: '8', content_min: '45', class: 'D+' })).toEqual({
      error: [],
      field: { value: 8, content_min: 45, class: 'D+' },
    });
    expect(TE.editFields({ value: '', content_min: null })).toEqual({ error: [], field: {} });
    expect(TE.editFields({ value: '11' }).error).toEqual(['value must be a whole number 1-10']);
    expect(TE.editFields({ value: '2.5' }).error).toHaveLength(1);
    expect(TE.editFields({ content_min: '0' }).error[0]).toMatch(/content minutes/);
    expect(TE.editFields({ class: 'X' }).error[0]).toMatch(/class must be one of K, D, D\+, U/);
    expect(TE.editFields({ status: 'done' }).error[0]).toMatch(/unknown field status/);
  });

  it('clientValue: any case and spaces; the default client and an empty value are no client; an unknown one is an error and no value', () => {
    for (const raw of ['codex', ' CODEX\t']) expect(TE.clientValue(raw)).toEqual({ error: [], value: 'codex' });
    for (const raw of ['claude', ' Claude ', '', '  ', null, undefined]) expect(TE.clientValue(raw)).toEqual({ error: [], value: null });
    expect(TE.clientValue('nobody')).toEqual({ error: [expect.stringContaining('nobody')], value: null });
  });

  it('editFields: a known client is taken; empty or the default client removes the field; an unknown one is refused', () => {
    expect(TE.editFields({ client: ' Codex ' })).toEqual({ error: [], field: { client: 'codex' } });
    for (const client of ['', 'claude', null]) expect(TE.editFields({ client })).toEqual({ error: [], field: { client: null } });
    expect(TE.editFields({ client: 'nobody' })).toMatchObject({ error: [expect.stringContaining('client')], field: {} });
  });

  it('editPlan: only waiting and proposed, only the fields that change, and queueLogic.validate on the result', () => {
    const queue = { tasks: [task('A', 'waiting'), task('R', 'running'), task('B', 'proposed', { title: '' })], projects: {} };
    expect(TE.editPlan(queue, 'A', { value: '7', content_min: '90', class: 'K' })).toEqual({ error: [], field: { value: 7 } });
    expect(TE.editPlan(queue, 'A', { value: '5' }).error).toEqual(['nothing changed']);
    expect(TE.editPlan(queue, 'R', { value: '7' }).error[0]).toMatch(/only waiting and proposed/);
    expect(TE.editPlan(queue, 'X', { value: '7' }).error[0]).toMatch(/unknown task X/);
    // The same check as add/edit: a task without a title is refused.
    expect(TE.editPlan(queue, 'B', { value: '7' }).error).toContain('title missing');
  });

  it('formFiles: lines and commas part the paths, not the commas of a {a,b} pattern', () => {
    expect(TE.formFiles('src/{a,b}.js, lib/\nsrc\\c.js\n\nlib/')).toEqual({ files: ['src/{a,b}.js', 'lib/', 'src/c.js'], error: [] });
    expect(TE.formFiles('a\nb', 1).error).toEqual(['files: at most 1']);
  });

  it('editPlan: title, files and waits on; only an id that is new to the task is asked about', () => {
    const queue = { tasks: [task('A', 'waiting', { depends_on: ['GONE'] }), task('B', 'waiting')], projects: {}, archived: { OLD: {} } };
    const plan = (form: object) => TE.editPlan(queue, 'A', form);
    expect(plan({ title: ' New ', owned_files: 'src/a.js', depends_on: ['GONE', 'B', 'OLD', 'B'] })).toEqual({
      error: [],
      field: { title: 'New', owned_files: ['src/a.js'], depends_on: ['GONE', 'B', 'OLD'] },
    });
    expect(plan({ depends_on: [] }).field).toEqual({ depends_on: [] });
    expect(plan({ owned_files: '', depends_on: ['GONE'] }).error).toEqual(['nothing changed']);
    expect(plan({ title: ' ', owned_files: '/etc/x', depends_on: ['NOPE'] }).error).toEqual([
      'Title is missing',
      'files: /etc/x is not a path inside the project',
      'waits on: no task in the queue has the id NOPE',
    ]);
  });

  it('movedSince: what the task has now in a field the form was not drawn with; null when nothing moved', () => {
    const o = task('A', 'waiting', { owned_files: ['a', 'b'] });
    expect(TE.movedSince(o, { title: 'Task A', owned_files: ['a'], depends_on: [] })).toEqual({ owned_files: ['a', 'b'] });
    for (const start of [{ owned_files: ['a', 'b'] }, {}, null, undefined, 'x']) expect(TE.movedSince(o, start)).toBeNull();
  });

  it('editPlan: a task stored with the alias runner can be given another client, or the default one', () => {
    const queue = { tasks: [task('A', 'waiting', { runner: 'codex' }), task('C', 'waiting', { client: 'claude' })], projects: {} };
    expect(TE.editPlan(queue, 'A', { client: '' })).toEqual({ error: [], field: { client: null } });
    expect(TE.editPlan(queue, 'A', { client: 'antigravity' })).toEqual({ error: [], field: { client: 'antigravity' } });
    // The client it already has is no change, by either name.
    expect(TE.editPlan(queue, 'A', { client: 'codex' }).error).toEqual(['nothing changed']);
    expect(TE.editPlan(queue, 'C', { client: '' }).error).toEqual(['nothing changed']);
  });

  it('undo rolls back a logged cancel of a waiting/proposed task, but still not other status changes', () => {
    const entry = (action: string, before: string) => ({
      nr: 1,
      at: '2026-10-31T10:00:00.000Z',
      by: 'theBoard',
      action,
      changes: [{ id: 'A', field: 'status', before, after: 'cancelled' }],
    });
    const q1 = { tasks: [task('A', 'cancelled')], projects: {}, changelog: [entry('cancel', 'proposed')] };
    expect(L.undoEntry(q1).error).toEqual([]);
    expect(q1.tasks[0].status).toBe('proposed');
    const q2 = { tasks: [task('A', 'cancelled')], projects: {}, changelog: [entry('edit', 'waiting')] };
    expect(L.undoEntry(q2).error[0]).toMatch(/status cannot be undone/);
    const q3 = { tasks: [task('A', 'cancelled')], projects: {}, changelog: [entry('cancel', 'running')] };
    expect(L.undoEntry(q3).error[0]).toMatch(/status cannot be undone/);
  });
});

// OUTPUT-REPEAT-1: the pure parts of the shorter output.
describe('output that is not repeated (pure)', () => {
  it('newWarnings: the shared files line whole the first time, then the count and the ids; an unchecked kind is kept', async () => {
    const { newWarnings } = await import('../../../../plugin/scripts/orchestrator/cli/taskEdit.mjs');
    const tail = ' and no depends_on path joins them: two tracks would change the same files. Fix: x.';
    const one = `WARNING: A shares owned files with B (waiting: f1.js, app/(g)/f2.js)${tail}`;
    const two = `WARNING: A shares owned files with B (waiting: f1.js, app/(g)/f2.js), C-2 (running: f1.js, f3.js)${tail}`;
    const first = newWarnings({ checks: [one, null] }, { description: ['d'] });
    expect(first).toEqual({ show: { checks: [one] }, same: 0, keep: { description: ['d'], checks: [one] } });
    const second = newWarnings({ checks: [two] }, first.keep);
    expect(second.show.checks).toEqual(['WARNING: A shares 3 owned file(s) with B, C-2 and no depends_on path joins them (changed since the last edit).']);
    expect(newWarnings({ checks: [two] }, second.keep)).toMatchObject({ show: { checks: [] }, same: 1 });
    // Gone in one edit and back in the next: shown again. A record of the wrong shape: shown.
    expect(newWarnings({ checks: ['w'] }, newWarnings({ checks: [] }, { checks: ['w'] }).keep).show.checks).toEqual(['w']);
    expect(newWarnings({ checks: ['w'] }, { checks: 'w' }).show.checks).toEqual(['w']);
  });

  it('infoJson leaves out closed findings, the cost and old remarks, and leaves a small task as it is', async () => {
    const { infoJson } = await import('../../../../plugin/scripts/orchestrator/cli/view.mjs');
    const o = { id: 'A', review_items: [{ id: 'x', status: 'closed' }, { id: 'y', status: 'open' }, { id: 'z' }], cost: { usd: 1 }, remarks: ['1', '2', '3', '4'] };
    const out = infoJson(o, { cli: 'ravenseat' });
    expect(out.review_items).toEqual([{ id: 'y', status: 'open' }, { id: 'z' }]);
    expect(out.remarks).toEqual(['2', '3', '4']);
    expect(out).not.toHaveProperty('cost');
    expect(out.left_out).toEqual({ review_items: '1 closed of 3', cost: 'all of it', remarks: 'the 1 oldest of 4', all: 'ravenseat info A --json --full' });
    expect(o.remarks).toHaveLength(4);
    const small = { id: 'B', remarks: ['1'] };
    expect(infoJson(small)).toBe(small);
  });
});

// ---- queue.mjs and the board server against a temporary queue ----
let root = '';
let folder = '';
let env: NodeJS.ProcessEnv = {};
// Async on purpose (spawnSync blocks the test worker; see helperCustom.test.ts).
const ravenseat = (...args: string[]) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'), ...args], { cwd: root, env });
    let stdout = '';
    let stderr = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    p.on('error', reject);
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
const queueFile = () => path.join(folder, 'queue.json');
const readQueue = () => JSON.parse(fs.readFileSync(queueFile(), 'utf8'));
const find = (id: string) => (readQueue().tasks as Task[]).find((o) => o.id === id)!;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-task-edit-'));
  folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(root, 'no-config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
  expect((await ravenseat('init')).status).toBe(0);
  // The start tasks over the queue init wrote, the way add writes them (seedQueue, SEED-QUEUE-5).
  seedQueue(folder, { tasks: [
    task('W-1', 'waiting'),
    task('W-2', 'waiting'),
    task('W-3', 'waiting'),
    task('E-1', 'waiting'),
    task('E-2', 'waiting'),
    task('E-3', 'waiting'),
    task('P-1', 'proposed', { added_by: 'X-9' }),
    task('P-2', 'proposed', { added_by: 'X-9' }),
    task('R-1', 'running', { branch: 'queue/R-1', started: '2026-10-31T08:00:00.000Z' }),
    task('V-1', 'review', { branch: 'queue/V-1', started: '2026-10-31T08:00:00.000Z' }),
    // A waiting host with one part folded into it (lib/logic/foldParts.js).
    task('FH-1', 'waiting'),
    // OUTPUT-REPEAT-1: a task with everything info --json leaves out.
    task('OLD-1', 'cancelled', { review_items: [{ id: 'a', status: 'closed' }], cost: { usd: 2 }, remarks: ['1', '2', '3', '4', '5'] } as unknown as Partial<Task>),
    // AUD-B4-3: a task with a review item a track must not clear through edit --json.
    task('TD-1', 'waiting', { review_items: [{ id: 'r1' }] } as unknown as Partial<Task>),
    task('FP-1', 'cancelled', { folded_into: 'FH-1', fold: { part: 'FH-1.2', from_status: 'waiting' } } as unknown as Partial<Task>),
  ] });
}, 30_000);
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('queue.mjs cancel and edit --answer-json', () => {
  it('an edit of the mission reads the base branch files, so the owned-path hint speaks as in add (TIDY-CANCEL-SAFE-1 H4)', async () => {
    const repo = path.join(root, 'base-repo');
    fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'lib', 'widget.js'), 'a\n');
    const config = path.join(root, 'base-config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main' }));
    const git = (...g: string[]) =>
      new Promise<number | null>((done) => spawn('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...g], { cwd: repo, env }).on('close', done));
    for (const g of [['init', '-q', '-b', 'main'], ['add', '--', 'lib/widget.js'], ['commit', '-q', '-m', 'start']]) expect(await git(...g)).toBe(0);
    const was = env;
    env = { ...env, QUEUE_GIT: repo, QUEUE_CONFIG: config };
    try {
      const r = await ravenseat('edit', 'E-3', '--json', JSON.stringify({ mission: 'Change the widget.', owned_files: ['lib/widget.js', 'lib/gone.js'] }), '--by', 'test');
      expect(r.status, r.stderr).toBe(0);
      const line = r.stdout.split(/\r?\n/).find((l) => /E-3: .*not on the base branch/.test(l));
      expect(line, r.stdout).toContain('lib/gone.js');
      expect(line).not.toContain('lib/widget.js,');
      // OUTPUT-REPEAT-1 (acceptance 2): the second edit has the same warnings and prints none of them again.
      const again = await ravenseat('edit', 'E-3', '--json', JSON.stringify({ mission: 'Change the widget.' }), '--by', 'test');
      expect(again.status, again.stderr).toBe(0);
      const warnings = r.stdout.split(/\r?\n/).filter((l) => /^WARNING: |not on the base branch/.test(l));
      expect(warnings.length).toBeGreaterThan(0);
      for (const w of warnings) expect(again.stdout.split(/\r?\n/)).not.toContain(w);
      expect(again.stdout).toMatch(/warning\(s\) as at the last edit of E-3, not repeated/);
      // Failure path: the record of what was shown cannot be read, so everything is shown.
      const record = path.join(folder, 'edit-warned.json');
      expect(fs.existsSync(record)).toBe(true);
      fs.writeFileSync(record, '{ not json');
      const unread = await ravenseat('edit', 'E-3', '--json', JSON.stringify({ mission: 'Change the widget.' }), '--by', 'test');
      for (const w of warnings) expect(unread.stdout.split(/\r?\n/)).toContain(w);
      // A changed warning is shown again.
      const changed = await ravenseat('edit', 'E-3', '--json', JSON.stringify({ mission: 'Change the widget.', owned_files: ['lib/widget.js', 'lib/other-gone.js'] }), '--by', 'test');
      expect(changed.stdout).toMatch(/E-3: .*lib\/other-gone\.js/);
    } finally {
      env = was;
    }
  }, 30_000);

  // OUTPUT-REPEAT-1 (acceptance 3).
  it('info --json without --full names the fields it left out; --full prints them', async () => {
    const short = await ravenseat('info', 'OLD-1', '--json');
    expect(short.status, short.stderr).toBe(0);
    const o = JSON.parse(short.stdout);
    expect(Object.keys(o.left_out)).toEqual(['review_items', 'cost', 'remarks', 'all']);
    expect(o.left_out.all).toContain('info OLD-1 --json --full');
    const full = JSON.parse((await ravenseat('info', 'OLD-1', '--json', '--full')).stdout);
    expect(full).not.toHaveProperty('left_out');
    expect(full.remarks).toHaveLength(5);
    expect(full.cost).toEqual({ usd: 2 });
  }, 30_000);

  it('a review-item error gives two lines of help and names the help command', async () => {
    const r = await ravenseat('review-item', 'W-1', 'r1');
    expect(r.status).not.toBe(0);
    const lines = r.stderr.trimEnd().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toMatch(/ help review-item$/);
  }, 30_000);

  it('cancel sets a waiting task cancelled with the remark, logged; undo puts it back', async () => {
    const r = await ravenseat('cancel', 'W-3', '--remark', 'cancelled: not needed', '--by', 'test', '--json');
    expect(r.status, r.stderr).toBe(0);
    const answer = JSON.parse(r.stdout.trim().split('\n').pop()!);
    expect(answer).toMatchObject({ ok: true, id: 'W-3' });
    expect(find('W-3').status).toBe('cancelled');
    expect(String((find('W-3').remarks as string[])[0])).toMatch(/ cancelled: not needed$/);
    const entry = readQueue().changelog.find((p: { nr: number }) => p.nr === answer.log);
    expect(entry).toMatchObject({ action: 'cancel', by: 'test' });
    const u = await ravenseat('undo', '--nr', String(answer.log), '--json');
    expect(u.status, u.stdout + u.stderr).toBe(0);
    expect(find('W-3').status).toBe('waiting');
    expect(find('W-3').remarks ?? null).toBeNull();
  }, 30_000);

  it('cancel with two ids cancels none and says so, wherever the second one stands', async () => {
    for (const args of [['W-3', 'E-3'], ['W-3', '--remark', 'not needed', '--keep', 'E-3']]) {
      const r = await ravenseat('cancel', ...args);
      expect(r.status, r.stdout).not.toBe(0);
      expect(r.stderr).toContain('Nothing was cancelled: cancel takes one task a call, and this names W-3, E-3.');
    }
    expect([find('W-3').status, find('E-3').status]).toEqual(['waiting', 'waiting']);
  }, 30_000);

  it('cancel of a host unfolds its folded parts back to waiting, as set cancelled does (AUD-B4-2)', async () => {
    const r = await ravenseat('cancel', 'FH-1', '--json');
    expect(r.status, r.stderr).toBe(0);
    expect(find('FH-1').status).toBe('cancelled');
    expect(find('FP-1').status).toBe('waiting');
  }, 30_000);

  it('cancel refuses a running task and leaves it as it is', async () => {
    const r = await ravenseat('cancel', 'R-1', '--json');
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout.trim()).error[0]).toMatch(/only waiting and proposed/);
    expect(find('R-1').status).toBe('running');
  }, 30_000);

  it('edit --answer-json gives the changelog no.', async () => {
    const r = await ravenseat('edit', 'W-3', '--json', '{"value":9}', '--by', 'test', '--answer-json');
    expect(r.status, r.stderr).toBe(0);
    const answer = JSON.parse(r.stdout.trim());
    expect(answer).toMatchObject({ ok: true, id: 'W-3', changed: ['value'] });
    expect(typeof answer.log).toBe('number');
    expect(find('W-3').value).toBe(9);
  }, 30_000);

  // MODEL-TASK-PICK-1: the model and effort of one task as plain flags; an empty value removes the choice.
  it('add and edit take --model and --effort; an empty value removes it, and a wrong effort changes nothing', async () => {
    const json = JSON.stringify({ ...task('PICK-1', 'waiting'), mission: 'Do it.', project: undefined });
    const added = await ravenseat('add', '--json', json, '--model', 'opus', '--effort', 'High', '--no-criteria-reason', 'a test');
    expect(added.status, added.stderr).toBe(0);
    expect(find('PICK-1')).toMatchObject({ model: 'opus', effort: 'high' });
    const changed = await ravenseat('edit', 'PICK-1', '--model', 'gpt-5', '--effort', '');
    expect(changed.status, changed.stderr).toBe(0);
    expect(find('PICK-1').model).toBe('gpt-5');
    expect(find('PICK-1')).not.toHaveProperty('effort');
    const wrong = await ravenseat('edit', 'PICK-1', '--effort', 'huge');
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr).toMatch(/effort must be one of low, medium, high, max/);
    const both = await ravenseat('add', '--json', JSON.stringify({ ...task('PICK-2', 'waiting'), model: 'opus' }), '--model', 'sonnet');
    expect(both.stderr).toMatch(/--model and "model" in the task both set it; use one/);
    const cleared = await ravenseat('edit', 'PICK-1', '--model', '');
    expect(cleared.status, cleared.stderr).toBe(0);
    expect(find('PICK-1')).not.toHaveProperty('model');
  }, 60_000);

  it('edit: --model as the last argument removes the choice, and --model --effort high does not take "--effort" as the name', async () => {
    const set = () => ravenseat('edit', 'W-2', '--model', 'opus', '--effort', 'low');
    expect((await set()).status).toBe(0);
    const last = await ravenseat('edit', 'W-2', '--model');
    expect(last.status, last.stderr).toBe(0);
    expect(find('W-2')).not.toHaveProperty('model');
    expect(find('W-2').effort).toBe('low');
    expect((await set()).status).toBe(0);
    const flag = await ravenseat('edit', 'W-2', '--model', '--effort', 'high');
    expect(flag.status, flag.stderr).toBe(0);
    expect(find('W-2')).not.toHaveProperty('model');
    expect(find('W-2').effort).toBe('high');
  }, 60_000);

  it('add "<title>" --model opus (lite) keeps the title and the model apart; an empty value is no choice; several tasks are refused', async () => {
    const config = path.join(root, 'lite-config.json');
    fs.writeFileSync(config, JSON.stringify({ mode: 'lite' }));
    const was = env;
    env = { ...env, QUEUE_CONFIG: config };
    try {
      const titled = (title: string) => (readQueue().tasks as Task[]).find((o) => o.title === title);
      const short = await ravenseat('add', '--model', 'opus', 'Fix the login bug', '--effort', 'high');
      expect(short.status, short.stderr).toBe(0);
      expect(titled('Fix the login bug')).toMatchObject({ model: 'opus', effort: 'high' });
      const empty = await ravenseat('add', 'Fix the logout bug', '--model', '', '--effort', 'low');
      expect(empty.status, empty.stderr).toBe(0);
      expect(titled('Fix the logout bug')).not.toHaveProperty('model');
      const flag = await ravenseat('add', 'Fix the signup bug', '--model', '--effort', 'low');
      expect(flag.status, flag.stderr).toBe(0);
      expect(titled('Fix the signup bug')).not.toHaveProperty('model');
      expect(titled('Fix the signup bug')).toMatchObject({ effort: 'low' });
    } finally {
      env = was;
    }
    const count = readQueue().tasks.length;
    const two = JSON.stringify([task('PICK-3', 'waiting'), task('PICK-4', 'waiting')]);
    for (const [flag, value] of [['model', 'opus'], ['effort', 'high']]) {
      const several = await ravenseat('add', '--json', two, `--${flag}`, value);
      expect(several.status).not.toBe(0);
      expect(several.stderr).toContain(`--${flag} sets the ${flag} of one task; with several, put "${flag}" in each task`);
    }
    expect(readQueue().tasks).toHaveLength(count);
  }, 60_000);

  // J14 follow-up: an owner edit of a task's text or fields stamps edited_at, so "Changed 24 h" and History see it;
  // an agent's or the machine's edit (any other --by) does not, and edited_at is never set through --json.
  it('an owner edit (--by owner or theBoard) stamps edited_at; another --by, a no-op and --json edited_at do not', async () => {
    const before = Date.now();
    expect((await ravenseat('edit', 'E-1', '--json', '{"value":8}', '--by', 'owner')).status).toBe(0);
    const stamped = Date.parse(String(find('E-1').edited_at));
    expect(stamped).toBeGreaterThanOrEqual(before - 1000);
    expect((await ravenseat('edit', 'E-2', '--description', 'new text', '--by', 'theBoard', '--answer-json')).status).toBe(0);
    expect(typeof find('E-2').edited_at).toBe('string');
    // An agent's edit leaves it as it was.
    expect((await ravenseat('edit', 'E-3', '--json', '{"value":7}', '--by', 'EX-agent')).status).toBe(0);
    expect(find('E-3').edited_at).toBeUndefined();
    expect((await ravenseat('edit', 'E-3', '--json', '{"value":6}')).status).toBe(0);
    expect(find('E-3').edited_at).toBeUndefined();
    // An owner edit that changes nothing writes no stamp (and no changelog entry).
    const log = readQueue().changelog.length;
    expect((await ravenseat('edit', 'E-3', '--json', '{"value":6}', '--by', 'owner')).status).toBe(0);
    expect(find('E-3').edited_at).toBeUndefined();
    expect(readQueue().changelog.length).toBe(log);
    // edited_at is the queue's own record: --json cannot set it.
    const r = await ravenseat('edit', 'E-3', '--json', '{"edited_at":"2020-01-01T00:00:00.000Z"}', '--by', 'test');
    expect(r.status).toBe(1);
    expect(find('E-3').edited_at).toBeUndefined();
  }, 60_000);

  // GRANT-FILTER-1 review M1: the approval record (approved_by + approved) is written only by `approve`; --json cannot
  // set it, or lib/grantDecision.js ownerApproved would see an owner approval that never happened.
  it('edit --json drops approved_by and approved: the task stays unapproved', async () => {
    const r = await ravenseat('edit', 'E-1', '--json', '{"approved_by":"owner","approved":"t"}', '--by', 'test');
    expect(r.status).toBe(1);
    expect(find('E-1').approved_by).toBeUndefined();
    expect(find('E-1').approved).toBeUndefined();
    expect((await ravenseat('edit', 'E-1', '--json', '{"value":5,"approved_by":"owner","approved":"t"}', '--by', 'test')).status).toBe(0);
    expect(find('E-1').value).toBe(5);
    expect(find('E-1').approved_by).toBeUndefined();
    expect(find('E-1').approved).toBeUndefined();
  }, 60_000);

  // AUD-B4-3: from a track worktree, --json cannot set the owner stamp, the fix-round record, the review items, the
  // wiring, the blockers or the park state (a track could clear its own guards); the main session keeps every field.
  it('edit --json from a track worktree refuses added_by and review_items; the main session sets them', async () => {
    const wt = path.join(root, 'track-td');
    fs.mkdirSync(wt);
    const git = (...g: string[]) =>
      new Promise<number | null>((done) => spawn('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...g], { cwd: wt, env }).on('close', done));
    expect(await git('init', '-q', '-b', 'queue/TD-1')).toBe(0);
    expect(await git('commit', '-q', '--allow-empty', '-m', 'x')).toBe(0);
    const inTrack = (json: string) =>
      new Promise<{ status: number | null; out: string }>((done) => {
        const p = spawn(process.execPath, [path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'), 'edit', 'TD-1', '--json', json, '--by', 'TD-1'], { cwd: wt, env });
        let out = '';
        p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
        p.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
        p.on('close', (status) => done({ status, out }));
      });
    const r = await inTrack('{"review_items":[],"added_by":"owner"}');
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/track worktree .*cannot set added_by, review_items/);
    expect(find('TD-1').review_items).toEqual([{ id: 'r1' }]);
    expect(find('TD-1').added_by).toBeUndefined();
    // A field a track may still set goes through from the worktree.
    expect((await inTrack('{"value":3}')).status).toBe(0);
    expect(find('TD-1').value).toBe(3);
    // The main session keeps every field.
    const m = await ravenseat('edit', 'TD-1', '--json', '{"review_items":[],"resumed":1}', '--by', 'orchestrator');
    expect(m.status, m.stderr).toBe(0);
    expect(find('TD-1').review_items).toEqual([]);
    expect(find('TD-1').resumed).toBe(1);
  }, 60_000);

  // AUD-B4-3: --json is a set of fields; null, an array, a string or a number is refused for every caller.
  it('edit --json that is not a plain object is refused and changes nothing', async () => {
    const before = JSON.stringify(find('E-2'));
    for (const bad of ['null', '[1,2]', '"x"', '5']) {
      const r = await ravenseat('edit', 'E-2', '--json', bad, '--by', 'orchestrator');
      expect(r.status, `${bad}: ${r.stdout}${r.stderr}`).toBe(1);
      expect(r.stdout + r.stderr).toMatch(/--json must be an object/);
    }
    expect(JSON.stringify(find('E-2'))).toBe(before);
  }, 60_000);

  // Owner 22.11 (rest1 question 2): edit-many run by the owner stamps edited_at like one owner edit; an agent's run, a
  // task the file leaves as it was and a run from a track worktree do not.
  it('edit-many by the owner stamps edited_at on the tasks it changed; another --by, a no-op and a track branch do not', async () => {
    const q = readQueue();
    q.tasks.push(task('M-1', 'waiting'), task('M-2', 'waiting', { priority_bonus: 3 }), task('M-3', 'waiting'), task('M-4', 'waiting'));
    fs.writeFileSync(queueFile(), JSON.stringify(q, null, 2));
    const file = (name: string, body: unknown) => {
      const f = path.join(root, name);
      fs.writeFileSync(f, JSON.stringify(body));
      return f;
    };
    const before = Date.now();
    const own = await ravenseat('edit-many', '--file', file('m1.json', [{ id: 'M-1', priority_bonus: 2 }, { id: 'M-2', priority_bonus: 3 }]), '--by', 'owner');
    expect(own.status, own.stderr).toBe(0);
    expect(Date.parse(String(find('M-1').edited_at))).toBeGreaterThanOrEqual(before - 1000);
    expect(find('M-2').edited_at).toBeUndefined();
    const agent = await ravenseat('edit-many', '--file', file('m3.json', [{ id: 'M-3', priority_bonus: 1 }]), '--by', 'EX-agent');
    expect(agent.status, agent.stderr).toBe(0);
    expect(find('M-3').priority_bonus).toBe(1);
    expect(find('M-3').edited_at).toBeUndefined();
    // A track worktree (the cwd on a queue/<id> branch): never the owner's edit, whatever --by says.
    const wt = path.join(root, 'track');
    fs.mkdirSync(wt);
    const git = (...g: string[]) =>
      new Promise<number | null>((done) => spawn('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...g], { cwd: wt, env }).on('close', done));
    expect(await git('init', '-q', '-b', 'queue/M-4')).toBe(0);
    expect(await git('commit', '-q', '--allow-empty', '-m', 'x')).toBe(0);
    const tr = await new Promise<number | null>((done) =>
      spawn(process.execPath, [path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'), 'edit-many', '--file', file('m4.json', [{ id: 'M-4', priority_bonus: 1 }]), '--by', 'theBoard'], {
        cwd: wt,
        env,
      }).on('close', done),
    );
    expect(tr).toBe(0);
    expect(find('M-4').priority_bonus).toBe(1);
    expect(find('M-4').edited_at).toBeUndefined();
  }, 60_000);
});

describe('the board server: POST /api/task-edit', () => {
  let base = '';
  let key = '';
  let stop = async () => {};
  beforeAll(async () => {
    ({ base, key, stop } = await startBoard(root, env, { timeoutMs: 20_000 }));
  }, 30_000);
  afterAll(() => stop());

  const post = async (p: string, body: object) => {
    const r = await fetch(`${base}${p}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-queue-key': key },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as { ok: boolean; message?: string; log?: number } };
  };

  it('decline: a proposal becomes cancelled with "declined: <reason>"; Undo (nr) makes it proposed again', async () => {
    const r = await post('/api/task-edit', { type: 'decline', id: 'P-1', reason: 'duplicate of W-1' });
    expect(r.status, r.body.message).toBe(200);
    expect(typeof r.body.log).toBe('number');
    expect(find('P-1').status).toBe('cancelled');
    expect(String((find('P-1').remarks as string[]).at(-1))).toMatch(/ declined: duplicate of W-1$/);
    const u = await post('/api/undo', { nr: r.body.log });
    expect(u.status, u.body.message).toBe(200);
    expect(find('P-1').status).toBe('proposed');
  }, 30_000);

  it('decline is only for proposals; cancel refuses running and review (the agent may be working)', async () => {
    const d = await post('/api/task-edit', { type: 'decline', id: 'W-1' });
    expect(d.status).toBe(400);
    expect(d.body.message).toMatch(/not a proposal/);
    for (const id of ['R-1', 'V-1']) {
      const c = await post('/api/task-edit', { type: 'cancel', id });
      expect(c.status).toBe(400);
      expect(c.body.message).toMatch(/only waiting and proposed/);
    }
    expect(find('R-1').status).toBe('running');
    expect(find('V-1').status).toBe('review');
    expect((await post('/api/task-edit', { type: 'cancel', id: 'NOPE' })).status).toBe(400);
    expect((await post('/api/task-edit', { type: 'drop', id: 'W-1' })).status).toBe(400);
  }, 30_000);

  it('cancel: a waiting task on hold is cancelled, and Undo puts it back with the hold', async () => {
    const q = readQueue();
    q.tasks.find((o: Task) => o.id === 'W-2').parked = { by: 'test', at: '2026-10-30T10:00:00.000Z' };
    fs.writeFileSync(queueFile(), JSON.stringify(q, null, 2));
    const r = await post('/api/task-edit', { type: 'cancel', id: 'W-2' });
    expect(r.status, r.body.message).toBe(200);
    expect(find('W-2').status).toBe('cancelled');
    expect(String((find('W-2').remarks as string[]).at(-1))).toMatch(/ cancelled$/);
    expect((await post('/api/undo', { nr: r.body.log })).status).toBe(200);
    expect(find('W-2')).toMatchObject({ status: 'waiting', parked: { by: 'test' } });
  }, 30_000);

  it('edit: validated (value, content minutes, class, status), saved with a log no., and Undo rolls it back', async () => {
    const bad = await post('/api/task-edit', { type: 'edit', id: 'W-1', form: { value: '12', class: 'Z' } });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/value must be a whole number 1-10/);
    expect(bad.body.message).toMatch(/class must be one of/);
    const running = await post('/api/task-edit', { type: 'edit', id: 'R-1', form: { value: '7' } });
    expect(running.status).toBe(400);
    expect(running.body.message).toMatch(/only waiting and proposed/);
    const ok = await post('/api/task-edit', {
      type: 'edit',
      id: 'P-2',
      form: { value: '8', content_min: '40', class: 'D' },
    });
    expect(ok.status, ok.body.message).toBe(200);
    expect(find('P-2')).toMatchObject({ value: 8, content_min: 40, class: 'D', status: 'proposed' });
    expect((await post('/api/undo', { nr: ok.body.log })).status).toBe(200);
    expect(find('P-2')).toMatchObject({ value: 5, content_min: 90, class: 'K' });
  }, 30_000);

  it('edit: a model and an effort are saved, the open card (GET /api/task) says so, and a wrong effort is refused', async () => {
    const run = async () => {
      const r = await fetch(`${base}/api/task?id=P-2`, { headers: { 'x-queue-key': key } });
      return ((await r.json()) as { run?: { text: string } }).run?.text;
    };
    expect(await run()).toBe("Model: the agent's own (default), effort medium (default).");
    const wrong = await post('/api/task-edit', { type: 'edit', id: 'P-2', form: { effort: 'huge' } });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toMatch(/effort must be one of low, medium, high, max/);
    const ok = await post('/api/task-edit', { type: 'edit', id: 'P-2', form: { model: 'opus', effort: 'max' } });
    expect(ok.status, ok.body.message).toBe(200);
    expect(await run()).toBe('Model opus (task), effort max (task).');
    const back = await post('/api/task-edit', { type: 'edit', id: 'P-2', form: { model: '', effort: '' } });
    expect(back.status, back.body.message).toBe(200);
    expect(find('P-2')).not.toHaveProperty('model');
    expect(find('P-2')).not.toHaveProperty('effort');
  }, 30_000);
});
