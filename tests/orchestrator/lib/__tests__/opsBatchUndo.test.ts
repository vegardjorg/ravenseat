/* e2e-ok: runs queue.mjs apply and undo in a temporary folder (the batch's validate-first and one-unit undo through the real CLI) */
// =============================================================
// opsBatchUndo.test.ts: the changelog group of one `ravenseat apply` batch (PERM-APPLY-1, lib/logic/edit.js): every
// entry the batch logs carries the group, and `undo` rolls the whole group back as ONE unit, or nothing when any entry
// of it cannot be rolled back.
// =============================================================
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');

type Task = { id: string; [k: string]: unknown };
type Entry = { nr: number; action: string; group?: string; nrs?: number[]; undone?: unknown; changes: unknown[] };
type Queue = { projects: Record<string, unknown>; tasks: Task[]; changelog?: Entry[] };

const ISO = '2026-12-13T12:00:00.000Z';
const G = 'apply-mj4abc-0a1b';
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, domain: 'w', class: 'K', status: 'waiting', mission: 'x', title: id, ...extra });
const queueOf = (): Queue => ({
  projects: { warehouse: { title: 'Warehouse', prefixes: ['SB-'] } },
  tasks: [task('SB-1', { value: 2 }), task('SB-2', { value: 3 })],
});
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** One logged change, as editLogged does it: the diff of the tasks before and after `fn`. */
function logged(queue: Queue, action: string, fn: (q: Queue) => void, group?: string | null) {
  const before = clone({ tasks: queue.tasks, projects: queue.projects });
  fn(queue);
  return L.logChange(queue, { by: 'owner', action, changes: L.bulkDiff(before, queue), now: ISO, ...(group !== undefined ? { group } : {}) });
}

const ENV = process.env.RAVENSEAT_CHANGE_GROUP;
afterEach(() => {
  if (ENV === undefined) delete process.env.RAVENSEAT_CHANGE_GROUP;
  else process.env.RAVENSEAT_CHANGE_GROUP = ENV;
});

describe('apply batch: one changelog group', () => {
  it('stores the group from RAVENSEAT_CHANGE_GROUP, and never a value of another shape', () => {
    const q = queueOf();
    process.env.RAVENSEAT_CHANGE_GROUP = G;
    expect(logged(q, 'edit', (x) => (x.tasks[0].value = 5)).group).toBe(G);
    process.env.RAVENSEAT_CHANGE_GROUP = 'not a group; rm -rf';
    expect(logged(q, 'edit', (x) => (x.tasks[0].value = 6))).not.toHaveProperty('group');
    delete process.env.RAVENSEAT_CHANGE_GROUP;
    expect(logged(q, 'edit', (x) => (x.tasks[0].value = 7))).not.toHaveProperty('group');
  });

  it('undo rolls back every entry of the group as one unit, and the entry before it stays', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[1].value = 30), null);
    logged(q, 'edit', (x) => (x.tasks[0].value = 20), G);
    logged(q, 'edit', (x) => (x.tasks[0].priority_bonus = 50), G);
    logged(q, 'cancel', (x) => (x.tasks[1].status = 'cancelled'), G);
    const show = L.undoEntry(q, { show: true });
    expect(show.error).toEqual([]);
    expect(show.entry).toMatchObject({ nr: 4, group: G, nrs: [4, 3, 2] });
    expect(show.entry.changes).toHaveLength(3);
    expect(q.tasks[0].value).toBe(20); // show changes nothing
    const r = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(r.error).toEqual([]);
    expect(r.entry.nrs).toEqual([4, 3, 2]);
    expect(q.tasks[0]).toMatchObject({ value: 2 });
    expect(q.tasks[0]).not.toHaveProperty('priority_bonus');
    expect(q.tasks[1]).toMatchObject({ value: 30, status: 'waiting' });
    expect(q.changelog!.filter((p) => p.undone).map((p) => p.nr)).toEqual([2, 3, 4]);
    // The next undo takes the single entry before the batch.
    expect(L.undoEntry(q, { by: 'owner', now: ISO }).entry.nr).toBe(1);
    expect(q.tasks[1].value).toBe(3);
  });

  it('changes nothing when one entry of the group cannot be rolled back', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[0].value = 20), G);
    logged(q, 'edit', (x) => (x.tasks[1].value = 40), G);
    q.tasks[0].value = 99; // someone changed it after the batch
    const before = clone(q);
    const r = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(r.error.join()).toContain('no. 1 (edit): SB-1 value has changed since');
    expect(q).toEqual(before);
  });

  it('a set of a status inside the group blocks the undo of the whole group, as a single undo would', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[0].value = 20), G);
    logged(q, 'set', (x) => (x.tasks[1].status = 'done'), G);
    const before = clone(q);
    expect(L.undoEntry(q, { now: ISO }).error.join()).toContain('status cannot be undone');
    expect(q).toEqual(before);
  });
});

describe('queue.mjs apply --file --by owner (against a copy)', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder: string;
  function run(args: string[]): { code: number; out: string; error: string } {
    const env: Record<string, string | undefined> = { ...process.env, QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') };
    delete env.RAVENSEAT_CHANGE_GROUP;
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], { env, cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: x.stdout ?? '', error: x.stderr ?? '' };
    }
  }
  const readQueue = (): Queue => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8')) as Queue;
  const opsFile = (ops: unknown) => {
    const f = join(folder, 'ops.json');
    writeFileSync(f, JSON.stringify(ops));
    return f;
  };
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-apply-'));
    seedQueue(folder, { tasks: queueOf().tasks, projects: queueOf().projects, now: ISO, extra: { next_migr: 1000 } });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('checks every operation first: one bad entry applies nothing', () => {
    const before = readFileSync(join(folder, 'queue.json'), 'utf8');
    const r = run(['apply', '--file', opsFile([{ op: 'edit', id: 'SB-1', json: { priority_bonus: 50 } }, { op: 'cancel', id: 'NOPE-1' }]), '--by', 'owner']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('Refused operation 2 (NOPE-1): NOPE-1 is not a task in the queue');
    expect(r.error).toContain('Nothing applied (1 of 2 refused)');
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
    expect(run(['apply', '--file', opsFile([])]).code).toBe(2); // no --by owner: the usage
  });

  it('applies in order as one changelog group, and one undo rolls the batch back', () => {
    const r = run(['apply', '--file', opsFile([{ op: 'edit', id: 'SB-1', json: { priority_bonus: 50 } }, { op: 'cancel', id: 'SB-2', remark: 'declined: test' }]), '--by', 'owner']);
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Applied 1. SB-1:');
    expect(r.out).toContain('Applied 2. SB-2:');
    const q = readQueue();
    expect(q.tasks.find((t) => t.id === 'SB-1')).toMatchObject({ priority_bonus: 50 });
    expect(q.tasks.find((t) => t.id === 'SB-2')).toMatchObject({ status: 'cancelled' });
    const groups = new Set(q.changelog!.map((p) => p.group));
    expect(groups.size).toBe(1);
    expect([...groups][0]).toMatch(/^apply-/);
    expect(r.out).toContain(`Changelog group ${[...groups][0]}: no. ${q.changelog!.map((p) => p.nr).join(', ')}`);
    const u = run(['undo', '--by', 'owner']);
    expect(u.code).toBe(0);
    const after = readQueue();
    expect(after.tasks.find((t) => t.id === 'SB-1')).not.toHaveProperty('priority_bonus');
    expect(after.tasks.find((t) => t.id === 'SB-2')).toMatchObject({ status: 'waiting' });
  });

  it('edit with --by owner that needs no owner says so', () => {
    const r = run(['edit', 'SB-1', '--json', '{"priority_bonus":5}', '--by', 'owner']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Note: --by owner was not needed here');
    expect(run(['edit', 'SB-1', '--json', '{"priority_bonus":6}']).out).not.toContain('--by owner was not needed');
  });
});

describe('entries without a group', () => {
  it('keep the plain undo, one entry at a time', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[0].value = 20), null);
    logged(q, 'edit', (x) => (x.tasks[1].value = 40), null);
    const r = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(r.entry.nr).toBe(2);
    expect(r.entry).not.toHaveProperty('nrs');
    expect(q.tasks.map((t) => t.value)).toEqual([20, 3]);
  });
});
