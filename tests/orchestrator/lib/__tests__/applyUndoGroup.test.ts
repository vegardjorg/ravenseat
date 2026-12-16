// =============================================================
// applyUndoGroup.test.ts: an apply batch stays undoable as ONE group (APPLY-UNDO-1, LOG-3 and LOG-4 of the logic review
// 13.12). lib/logic/edit.js: the changelog trim never cuts a group (logChange), undo takes every entry of the group, also
// behind an entry of another writer, or refuses with the exact conflict before anything changes (undoGroup), and a group
// whose oldest entries are gone is never undone in part. lib/opsBatch.js: what undo covers per operation, said before
// and after the batch runs (Applied / Failed / Not run, Undo available / Manual reversal).
// Pure: no process is started (the CLI smoke is applyUndoGroup.e2e.test.ts).
// =============================================================
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const E = require('../../../../plugin/scripts/orchestrator/lib/logic/edit.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const OB = require('../../../../plugin/scripts/orchestrator/lib/opsBatch.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CG = require('../../../../plugin/scripts/orchestrator/lib/changelogGroups.js');

type Task = { id: string; [k: string]: unknown };
type Entry = { nr: number; action: string; by: string; group?: string; groupSeq?: number; nrs?: number[]; undone?: unknown; changes: unknown[] };
type Queue = { projects: Record<string, unknown>; tasks: Task[]; changelog?: Entry[] };

const ISO = '2026-12-14T12:00:00.000Z';
const G = 'apply-mj5abc-0a1b';
const H = 'apply-mj5abd-0c2d';
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, domain: 'w', class: 'K', status: 'waiting', mission: 'x', title: id, ...extra });
const queueOf = (n = 10): Queue => ({
  projects: { warehouse: { title: 'Warehouse', prefixes: ['SB-'] } },
  tasks: Array.from({ length: n }, (_, i) => task(`SB-${i + 1}`, { value: i + 1 })),
});
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** One logged change, as editLogged does it: the diff of the tasks before and after `fn`. */
function logged(queue: Queue, action: string, fn: (q: Queue) => void, group: string | null, by = 'owner') {
  const before = clone({ tasks: queue.tasks, projects: queue.projects });
  fn(queue);
  return L.logChange(queue, { by, action, changes: L.bulkDiff(before, queue), now: ISO, group });
}

// Every test writes its group files to its own temporary folder (as cmdApply's RAVENSEAT_CHANGE_GROUP_DIR does).
const ENV_KEYS = ['RAVENSEAT_CHANGE_GROUP', 'RAVENSEAT_CHANGE_GROUP_DIR', 'QUEUE_FOLDER'] as const;
const ENV = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'apply-groups-'));
  process.env.RAVENSEAT_CHANGE_GROUP_DIR = dir;
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (ENV[k] === undefined) delete process.env[k];
    else process.env[k] = ENV[k];
  }
  rmSync(dir, { recursive: true, force: true });
});

/** A batch of n edit entries in group g over 10 tasks: each entry touches one of them (so a task is changed several times). */
function batch(q: Queue, n: number, g: string) {
  for (let k = 1; k <= n; k += 1) {
    const t = q.tasks[(k - 1) % q.tasks.length];
    logged(q, 'edit', () => {
      t.value = 1000 + k;
      if (k % 3 === 0) t.priority_bonus = k;
    }, g);
  }
}

const groupFile = (g: string) => join(dir, `${g}.jsonl`);
const fileLines = (g: string) => readFileSync(groupFile(g), 'utf8').split('\n').filter(Boolean);

describe('LOG-3: queue.json keeps a short changelog, the group file keeps the whole group', () => {
  for (const n of [19, 20, 21, 50, 100]) {
    it(`a group of ${n} entries: at most CHANGELOG_MAX in queue.json, and one undo restores every touched value`, () => {
      const q = queueOf();
      for (let k = 0; k < 7; k += 1) logged(q, 'edit', (x) => (x.tasks[9].other = k), null); // history before the batch
      const before = clone(q.tasks);
      batch(q, n, G);
      expect(q.changelog!.length).toBeLessThanOrEqual(L.CHANGELOG_MAX);
      expect(fileLines(G)).toHaveLength(n);
      expect(q.changelog!.filter((p) => p.group === G).at(-1)!.groupSeq).toBe(n);
      const r = L.undoEntry(q, { by: 'owner', now: ISO });
      expect(r.error).toEqual([]);
      expect(r.entry.nrs).toHaveLength(n);
      expect(r.entry.action).toContain(`${n} entries`);
      expect(q.tasks).toEqual(before);
      expect(q.changelog!.filter((p) => p.group === G).every((p) => p.undone)).toBe(true);
    });
  }

  it('refuses with a clear line when the group file is missing, and changes nothing', () => {
    const q = queueOf();
    batch(q, 21, G);
    rmSync(groupFile(G));
    const snap = clone(q);
    const r = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(r.error.join()).toContain(`1 of the group's 21 entries are no longer in queue.json and its group file changelog-groups/${G}.jsonl is missing`);
    expect(q).toEqual(snap);
  });

  it('refuses a gap in groupSeq (a line lost from the group file), and changes nothing', () => {
    const q = queueOf();
    batch(q, 30, G);
    writeFileSync(groupFile(G), fileLines(G).filter((l) => JSON.parse(l).groupSeq !== 2).join('\n') + '\n');
    const snap = clone(q);
    const r = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(r.error.join()).toContain(`entries 2 of the group's 30 are in neither queue.json nor changelog-groups/${G}.jsonl`);
    expect(q).toEqual(snap);
  });

  it('outside a batch (no group folder) no file is written, and a cut group is refused, never undone in part', () => {
    delete process.env.RAVENSEAT_CHANGE_GROUP_DIR;
    process.env.QUEUE_FOLDER = dir; // undo reads <data folder>/changelog-groups
    const q2 = queueOf();
    for (let k = 1; k <= 25; k += 1) logged(q2, 'edit', (x) => (x.tasks[k % 10].value = k), H);
    expect(existsSync(join(dir, `${H}.jsonl`))).toBe(false);
    expect(existsSync(join(dir, 'changelog-groups', `${H}.jsonl`))).toBe(false);
    const snap = clone(q2);
    expect(L.undoEntry(q2, { by: 'owner', now: ISO }).error.join()).toContain('is missing');
    expect(q2).toEqual(snap);
  });

  it('a group from before groupSeq is refused whenever the changelog is full, also when another writer starts it', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[9].other = 1), null, 'agent');
    batch(q, L.CHANGELOG_MAX - 1, G);
    for (const p of q.changelog!) delete p.groupSeq;
    expect(q.changelog![0].group).toBeUndefined();
    const snap = clone(q);
    expect(L.undoEntry(q, { by: 'owner', now: ISO }).error.join()).toContain('may have been archived');
    expect(q).toEqual(snap);
    // In a changelog that is not full, nothing can have been cut: the old group undoes.
    const small = queueOf();
    batch(small, 3, H);
    for (const p of small.changelog!) delete p.groupSeq;
    expect(L.undoEntry(small, { by: 'owner', now: ISO }).error).toEqual([]);
  });

  it('pruneGroups removes only old files of groups no longer in the changelog', () => {
    const q = queueOf();
    batch(q, 2, G);
    batch(queueOf(), 2, H);
    const old = (Date.now() - CG.PRUNE_MIN_AGE_MS - 1000) / 1000;
    utimesSync(groupFile(G), old, old);
    expect(CG.pruneGroups(dir, [])).toEqual([G]); // H is young: kept
    utimesSync(groupFile(H), old, old);
    expect(CG.pruneGroups(dir, [H])).toEqual([]); // H is still in the changelog: kept
    expect(existsSync(groupFile(H))).toBe(true);
  });
});

describe('LOG-4: an entry of another writer inside the group', () => {
  it('undo takes the whole group across it and leaves its change as it is', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[0].value = 101), G);
    logged(q, 'edit', (x) => (x.tasks[1].value = 102), G);
    logged(q, 'edit', (x) => (x.tasks[5].value = 555), null, 'agent'); // another writer, another task
    logged(q, 'edit', (x) => (x.tasks[2].value = 104), G);
    logged(q, 'edit', (x) => (x.tasks[3].value = 105), G);
    const show = L.undoEntry(q, { show: true });
    expect(show.error).toEqual([]);
    expect(show.entry.nrs).toEqual([5, 4, 2, 1]);
    expect(show.entry.action).toContain('no. 3');
    const r = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(r.error).toEqual([]);
    expect(q.tasks.slice(0, 4).map((t) => t.value)).toEqual([1, 2, 3, 4]);
    expect(q.tasks[5].value).toBe(555);
    expect(q.changelog!.find((p) => p.nr === 3)!.undone).toBeUndefined();
    // The next undo takes the other writer's entry.
    expect(L.undoEntry(q, { by: 'owner', now: ISO }).entry.nr).toBe(3);
    expect(q.tasks[5].value).toBe(6);
  });

  it('refuses with the exact conflict before any change when the other writer changed a field the group set', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[0].value = 101), G);
    logged(q, 'edit', (x) => (x.tasks[0].value = 101.5), null, 'agent'); // same field, after the group set it
    logged(q, 'edit', (x) => (x.tasks[2].value = 104), G);
    const snap = clone(q);
    const r = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(r.error.join()).toContain('no. 2 (edit by agent) changed SB-1 value after no. 1 of the group');
    expect(q).toEqual(snap);
  });

  it('a field the other writer set BEFORE the group set it again is no conflict', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[2].value = 103), G);
    logged(q, 'edit', (x) => (x.tasks[0].value = 50), null, 'agent');
    logged(q, 'edit', (x) => (x.tasks[0].value = 105), G);
    expect(L.undoEntry(q, { by: 'owner', now: ISO }).error).toEqual([]);
    expect(q.tasks[0].value).toBe(50); // back to the other writer's value
    expect(q.tasks[2].value).toBe(3);
  });

  it('mixes edit, cancel and a resolve action in the group with a set of another writer in between', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[0].priority_bonus = 50), G);
    logged(q, 'set', (x) => (x.tasks[7].status = 'running'), null, 'agent');
    logged(q, 'cancel', (x) => (x.tasks[1].status = 'cancelled'), G);
    logged(q, 'resolve-action', (x) => (x.tasks[2].owned_files = ['a.js']), G);
    const r = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(r.error).toEqual([]);
    expect(q.tasks[0]).not.toHaveProperty('priority_bonus');
    expect(q.tasks[1].status).toBe('waiting');
    expect(q.tasks[2]).not.toHaveProperty('owned_files');
    expect(q.tasks[7].status).toBe('running');
  });

  it('a set of a status inside the group still blocks the whole group', () => {
    const q = queueOf();
    logged(q, 'edit', (x) => (x.tasks[0].value = 20), G);
    logged(q, 'edit', (x) => (x.tasks[4].value = 44), null, 'agent');
    logged(q, 'set', (x) => (x.tasks[1].status = 'done'), G);
    const snap = clone(q);
    expect(L.undoEntry(q, { now: ISO }).error.join()).toContain('status cannot be undone');
    expect(q).toEqual(snap);
  });

  it('two groups that overlap in time each undo whole, one after the other', () => {
    const q = queueOf();
    const before = clone(q.tasks);
    for (let k = 1; k <= 30; k += 1) {
      logged(q, 'edit', (x) => (x.tasks[k % 5].value = 100 + k), G);
      logged(q, 'edit', (x) => (x.tasks[5 + (k % 5)].value = 200 + k), H);
    }
    expect(q.changelog!.length).toBeLessThanOrEqual(L.CHANGELOG_MAX);
    const h = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(h.error).toEqual([]);
    expect(h.entry.nrs).toHaveLength(30);
    const g = L.undoEntry(q, { by: 'owner', now: ISO });
    expect(g.error).toEqual([]);
    expect(g.entry.nrs).toHaveLength(30);
    expect(q.tasks).toEqual(before);
  });
});

describe('opsBatch: what undo covers per operation', () => {
  const ops = [
    { op: 'edit', id: 'A-1', json: { priority_bonus: 50 } },
    { op: 'set', id: 'A-2', status: 'waiting' },
    { op: 'cancel', id: 'A-3', remark: 'declined: no' },
    { op: 'resolve', id: 'Q-4', choice: 1 },
    { op: 'review-item', id: 'A-5', item: 'reviewer-gap#1:M1', batch: true },
    { op: 'cancel', id: 'A-6', keep: true },
    { op: 'edit', id: 'A-7', json: { status: 'done' } },
  ];
  const known = { taskIds: ['A-1', 'A-2', 'A-3', 'A-5', 'A-6', 'A-7'], questionIds: ['Q-4'] };
  const blocked: string[] = E.UNDO_BLOCKED ? [...E.UNDO_BLOCKED] : [];

  it('undoKind: edit and cancel undo; set, resolve and review-item need manual reversal', () => {
    expect(ops.map((e) => OB.undoKind(e, { blocked }).kind)).toEqual(['undo', 'manual', 'undo', 'manual', 'partly', 'partly', 'manual']);
    expect(OB.undoKind(ops[1], { blocked }).why).toContain('ravenseat set A-2');
    expect(OB.undoKind(ops[3], { blocked }).why).toContain('mission');
    expect(OB.undoKind(ops[6], { blocked }).why).toContain('status');
  });

  it('the lines before the run name every operation undo does not fully cover', () => {
    const { plan } = OB.opsPlan(ops, known);
    const text = OB.beforeRunLines(plan, ops, { blocked }).join('\n');
    expect(text).toContain('2 of 7 operations can be rolled back by undo');
    expect(text).toContain('Manual reversal (5)');
    for (const s of ['2. A-2 set', '4. Q-4 resolve', '5. A-5 review-item', '6. A-6 cancel', '7. A-7 edit']) expect(text).toContain(s);
    expect(text).not.toContain('1. A-1');
    const plain = [ops[0], ops[2]];
    const p2 = OB.opsPlan(plain, known).plan;
    expect(OB.beforeRunLines(p2, plain, { blocked }).join('\n')).toContain('all 2 operations can be rolled back by undo');
  });

  it('the summary after the run: Applied, Failed, Not run, Undo available and Manual reversal, and a stopped batch is not one unit', () => {
    const { plan } = OB.opsPlan(ops, known);
    const text = OB.afterRunLines(plan, ops, [true, true, false], { blocked }).join('\n');
    expect(text).toContain('Applied 2, Failed 1, Not run 4');
    expect(text).toContain('Failed: 3. A-3 cancel');
    expect(text).toContain('Not run: 4. Q-4 resolve, 5. A-5 review-item, 6. A-6 cancel, 7. A-7 edit');
    expect(text).toContain('Undo available: 1 (1. A-1 edit)');
    expect(text).toContain('Manual reversal: 1 (2. A-2 set');
    expect(text).toMatch(/stopped at operation 3.*not one unit/);
    const all = OB.afterRunLines(plan, ops, ops.map(() => true), { blocked }).join('\n');
    expect(all).toContain('Applied 7, Failed 0, Not run 0');
    expect(all).not.toContain('not one unit');
  });
});

// KS-S7-REST-1 (APPLY-UNDO-1 review #3 L2): apply's "Changelog group" summary counts only entries that reached queue.json.
describe('groupLogged: the summary never counts an entry whose queue write failed', () => {
  const e = (nr: number, group: string | null, extra: Record<string, unknown> = {}) => ({ nr, group, ...extra });
  it('an orphan in the group file (logged, then the write failed) is left out, archived entries stay in', () => {
    // nr 1-2 were trimmed out of queue.json (only the file has them); 3 is in both; the failed child logged 4 in the file only.
    const file = [e(1, G), e(2, G), e(3, G), e(4, G)];
    const log = [e(3, G)];
    expect(E.groupLogged(file, log, G)).toEqual([1, 2, 3]);
  });

  it('a file entry whose number queue.json gave to another writer is left out; undone entries are not counted', () => {
    const file = [e(5, G), e(6, G)];
    const log = [e(5, G, { undone: true }), e(6, H), e(7, G)];
    expect(E.groupLogged(file, log, G)).toEqual([7]);
    expect(E.groupLogged([], [], G)).toEqual([]);
  });
});
