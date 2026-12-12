// =============================================================
// seedQueue.test.ts: the contract between the test helper seedQueue (__tests__/helpers/seedQueue.ts) and the CLI.
//
// seedQueue writes a start queue by file so a test spawns only the command it tests. validate() alone shows the seeded
// queue is valid, not that it is what the CLI writes (audit J3). So here the same start state is made both ways, through
// `ravenseat init` / `ravenseat add` and through seedQueue, and the fields are compared apart from the time stamps. A new
// default in init or add turns this red until the helper follows.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';
import { buildQueue, seedQueue, type SeedTask } from './helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A temporary project (not git) with its own config and data folder, as in settingsCli.test.ts. */
function project(config: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-queue-'));
  temporary.push(root);
  const data = path.join(root, 'q');
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, config);
  const env = cleanEnv({
    QUEUE_ROOT: root,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
    CLAUDE_PROJECT_DIR: undefined,
  });
  const run = (...args: string[]) => {
    const r = runNode(QUEUE, args, { cwd: root, env });
    return { code: r.code, out: r.out };
  };
  const queue = () => JSON.parse(fs.readFileSync(path.join(data, 'queue.json'), 'utf8'));
  return { data, run, queue };
}

/** The queue without its time stamps (created, changed, each task's added_at). */
function untimed(q: Record<string, any>) {
  const { created: _c, changed: _ch, ...rest } = q; // eslint-disable-line @typescript-eslint/no-unused-vars
  return { ...rest, tasks: (rest.tasks ?? []).map(({ added_at: _a, ...t }: Record<string, unknown>) => t) }; // eslint-disable-line @typescript-eslint/no-unused-vars
}

describe('seedQueue writes what init writes', () => {
  it('full: the example project, the default limits and no tasks', () => {
    const p = project('{\n  "mode": "full"\n}\n');
    const r = p.run('init');
    expect(r.code, r.out).toBe(0);
    expect(untimed(buildQueue({ mode: 'full' }))).toEqual(untimed(p.queue()));
  });

  it('lite: a fresh init on a config without a mode gives the tasks project', () => {
    const p = project('{}\n');
    const r = p.run('init');
    expect(r.code, r.out).toBe(0);
    expect(untimed(buildQueue({ mode: 'lite' }))).toEqual(untimed(p.queue()));
  });
});

describe('seedQueue stores a task the way add does', () => {
  const tasks: SeedTask[] = [
    { id: 'EX-1', title: 'A K task', domain: 'web', class: 'K', mission: 'Do it', project: 'example', feature: 'f' },
    { id: 'EX-2', title: 'A D task without a size', domain: 'db', class: 'D', mission: 'Migrate', depends_on: ['EX-1'] },
    { id: 'EX-3', title: 'Own fields win', domain: 'web', class: 'U', mission: 'Look', value: 8, content_min: 45, owned_files: ['src/a.ts'], runner: 'claude' },
  ];

  it('full mode: add --json and seedQueue give the same fields, task by task', () => {
    const p = project('{\n  "mode": "full"\n}\n');
    seedQueue(p.data, { mode: 'full' });
    for (const t of tasks) {
      const r = p.run('add', '--json', JSON.stringify(t));
      expect(r.code, r.out).toBe(0);
    }
    expect(untimed(buildQueue({ mode: 'full', tasks })).tasks).toEqual(untimed(p.queue()).tasks);
  });

  it('lite mode: add "<title>" and a seeded title give the same task, generated id and defaults included', () => {
    const p = project('{\n  "mode": "lite"\n}\n');
    seedQueue(p.data, { mode: 'lite' });
    expect(p.run('add', 'Fix the login bug').code).toBe(0);
    expect(p.run('add', 'Second', '--priority', '7').code).toBe(0);
    const seeded = buildQueue({ mode: 'lite', tasks: [{ title: 'Fix the login bug' }, { title: 'Second', value: 7 }] });
    expect(untimed(seeded).tasks).toEqual(untimed(p.queue()).tasks);
  });

  it('refuses a task add would refuse, with the id and the reason', () => {
    expect(() => buildQueue({ tasks: [{ id: 'EX-1', title: 'No mission', domain: 'x', class: 'K' }] })).toThrow(/EX-1 would be refused by add: .*mission missing/);
    expect(() => buildQueue({ tasks: [{ id: 'EX-1', title: 't', domain: 'x', class: 'K', mission: 'm', project: 'nope' }] })).toThrow(/EX-1/);
    const cycle = [
      { id: 'EX-1', title: 'a', domain: 'x', class: 'K', mission: 'm', depends_on: ['EX-2'] },
      { id: 'EX-2', title: 'b', domain: 'x', class: 'K', mission: 'm', depends_on: ['EX-1'] },
    ];
    expect(() => buildQueue({ tasks: cycle })).toThrow(/EX-2/);
  });

  it('keeps a status the spec sets (a start state such as running), and seedQueue writes it to queue.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-queue-'));
    temporary.push(dir);
    const { file, queue } = seedQueue(path.join(dir, 'q'), { tasks: [{ id: 'A-1', title: 'a', domain: 'x', class: 'K', status: 'running', mission: 'm' }] });
    expect(queue.tasks[0].status).toBe('running');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(queue);
  });
});
