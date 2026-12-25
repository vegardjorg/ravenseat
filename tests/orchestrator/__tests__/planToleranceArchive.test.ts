// =============================================================
// planToleranceArchive.test.ts: the plan tolerance (lib/planTolerance.js) through `add` and `set done`, with the plan's
// finished tasks in queue-archive.json (FAULT-PLAN-2). The rules themselves: lib/__tests__/planTolerance.test.ts.
//
//   - add: nine archived tasks and three new ones ask TOL-PL-PX-1 once; a task in both files counts once;
//   - set done: the archived tasks count there too; an archive that does not parse stops neither command.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { seedQueue } from './helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const NOW = new Date().toISOString();
let root = '';
let env: NodeJS.ProcessEnv = {};
const folder = () => path.join(root, 'q');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const queue = (): any => JSON.parse(fs.readFileSync(path.join(folder(), 'queue.json'), 'utf8'));

const ravenseat = (args: string[]) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [QUEUE, ...args], { cwd: root, env, windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out, err }));
  });

const task = (n: number, status: string, own: Record<string, unknown> = {}) => ({
  id: `T-${100 + n}`, title: `Task ${n}`, class: 'K', domain: 'general', status, plan: 'PL-PX-1', added_at: NOW, ...own,
});
const doneTasks = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => task(from + i, 'done', { started: NOW, done: NOW }));
const archive = (text: string) => fs.writeFileSync(path.join(folder(), 'queue-archive.json'), text);
const archiveOf = (tasks: object[]) => archive(JSON.stringify({ version: 1, tasks }));

/** `add` with n new tasks of plan PX from a file. */
const add = (from: number, to: number) => {
  const file = path.join(root, 'new.json');
  const list = Array.from({ length: to - from + 1 }, (_, i) => ({
    id: `T-${100 + from + i}`, title: `New part ${from + i}`, class: 'K', domain: 'general', plan: 'PL-PX-1', mission: `Build part ${from + i}.`,
  }));
  fs.writeFileSync(file, JSON.stringify(list));
  return ravenseat(['add', '--file', file]);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tol-'));
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder(),
    QUEUE_CONFIG: path.join(root, 'queue.config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
  delete env.QUEUE_SESSION;
  fs.writeFileSync(path.join(root, 'queue.config.json'), '{\n  "mode": "lite"\n}\n');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const seed = (tasks: object[]) => {
  seedQueue(folder(), { mode: 'lite', tasks });
  fs.writeFileSync(path.join(folder(), 'plans.json'), JSON.stringify({ version: 1, entries: [{ id: 'PL-PX-1', title: 'Plan PX', size: 'L' }] }));
};

describe('the plan tolerance counts archived tasks', () => {
  it('add: nine archived tasks and three new ones ask once, and a task in both files counts once', async () => {
    seed(doneTasks(9, 9));
    archiveOf(doneTasks(1, 9));
    const r = await add(10, 12);
    expect(r.code, r.err).toBe(0);
    const q = queue();
    expect(Object.keys(q.question ?? {})).toEqual(['TOL-PL-PX-1']);
    expect(q.question['TOL-PL-PX-1'].text).toContain('has used 12 of 7 tracks');
    expect(q.tasks.map((o: { id: string }) => o.id)).toEqual(['T-109', 'T-110', 'T-111', 'T-112']);
    expect(q.tasks.slice(1).every((o: { waiting_on: string[] }) => o.waiting_on.includes('TOL-PL-PX-1'))).toBe(true);
  });

  it('set done counts them too, and an archive that does not parse stops neither add nor set done', async () => {
    seed([task(10, 'running', { started: NOW }), task(11, 'waiting')]);
    archive('{ broken');
    const a = await add(12, 12);
    expect(a.code, a.err).toBe(0);
    const d = await ravenseat(['set', 'T-112', 'done']);
    expect(d.code, d.err).toBe(0);
    expect(queue().question ?? {}).toEqual({});
    archiveOf(doneTasks(1, 9));
    const s = await ravenseat(['set', 'T-110', 'done']);
    expect(s.code, s.err).toBe(0);
    expect(s.out).toContain('Plan PL-PX-1 passed its tolerance (factor 1.5): owner question TOL-PL-PX-1. T-111 waits on it');
    expect(queue().tasks.find((o: { id: string }) => o.id === 'T-111').waiting_on).toEqual(['TOL-PL-PX-1']);
  });
});
