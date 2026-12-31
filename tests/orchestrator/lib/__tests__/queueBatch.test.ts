// =============================================================
// queueBatch.test.ts: the batch queue in the work queue.
//
// Small tasks that block nothing are added with `batched: true` and packed into tracks of the right size when a
// group (project → class) is large enough. The tests prove the rules where they are enforced: the pure functions in
// queueLogic.js (validation, grouping and ready threshold, packing, that batch-queue tasks are never startable), the board
// and the statistics (queueBoard.js, queueStatistics.js), and queue.mjs against a copy of the queue in a temporary folder
// (QUEUE_FOLDER), never the real one.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { copyRepo, copyRepoWithWorktree } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { execFile, execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

type Task = {
  id: string;
  title?: string;
  domain?: string;
  class?: 'K' | 'D' | 'D+' | 'U';
  status: string;
  mission?: string;
  value?: number;
  content_min?: number;
  migr_tens?: number;
  depends_on?: string[];
  waiting_on?: string[];
  owned_files?: string[];
  owner_db?: string[];
  shared_patch?: string[];
  requires?: string[];
  labels?: string[];
  project?: string;
  feature?: string;
  source?: string;
  batched?: boolean;
  remarks?: string[];
  merged_from?: string[];
  added_at?: string;
  added_by?: string;
};
type Queue = {
  tasks: Task[];
  resolved?: string[];
  projects?: Record<string, { title: string; prefixes?: string[] }>;
  next_migr?: number;
};
type Measure = { min: number; measure: number; max: number };
type Group = {
  pid: string;
  class: string;
  measure: Measure | null;
  sum: number;
  count: number;
  ready: boolean;
  over: boolean;
  invalid: boolean;
  common_files: string[];
  features: { feature: string; sum: number; ids: string[] }[];
  tasks: { id: string; content_min: number; feature: string }[];
};
type Proposed = {
  id: string | null;
  pid: string;
  class: string;
  parts: string[];
  sum: number;
  out: boolean;
};
type PackAnswer = {
  error: string[];
  new?: Task;
  cancelled?: string[];
  redirected?: string[];
};

/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  BATCH_MEASURE: Record<string, Measure>;
  BATCHED_BLOCKER: string;
  isBatched: (o: Task) => boolean;
  inBatchQueue: (o: Task) => boolean;
  batchedError: (o: Task, tasks: Task[], resolved?: string[]) => string[];
  batchGroups: (queue: Queue) => Group[];
  batchSuggestion: (queue: Queue) => Proposed[];
  batchPack: (
    queue: Queue,
    ids: string[],
    option: { newId: string; title?: string | null; mission: string; by?: string; now?: string },
  ) => PackAnswer;
  batchMissionText: (
    fresh: Task,
    parts: Task[],
    texts: Map<string, { text: string; path: string | null }>,
    now?: string,
  ) => string;
  blockers: (o: Task, tasks: Task[], resolved?: string[]) => string[];
  selectNext: (queue: Queue, now?: number) => { id: string }[];
  pickable: (queue: Queue) => { id: string }[];
  pick: (
    queue: Queue,
    id: string,
    option: { by: string; force?: boolean },
  ) => { error?: string; task?: Task };
  state: (
    queue: Queue,
    usage?: number,
  ) => {
    waiting: number;
    proposed: number;
    batched: number;
    canStart: number;
    blocked: { id: string }[];
  };
};
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard') as {
  columnFor: (o: Task) => string | null;
  board: (queue: Queue) => {
    columns: Record<string, { id: string; ready: boolean; batched: boolean }[]>;
    batchQueue: Group[];
  };
};
const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics') as {
  statistics: (
    queue: Queue,
    rows: unknown[],
    option?: { now?: number },
  ) => {
    keyFigures: { batchQueue: { count: number; minutes: number; groups: number; readyOnes: number } };
  };
};
/* eslint-enable @typescript-eslint/no-require-imports */

const T1 = '2026-10-06T10:00:00.000Z';

function up(id: string, field: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    domain: 'client',
    class: 'K',
    status: 'waiting',
    mission: `Do ${id}.`,
    value: 5,
    content_min: 30,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    owner_db: [],
    shared_patch: [],
    added_at: T1,
    ...field,
  };
}

const REGISTER = {
  ui: { title: 'Calendar', prefixes: ['VA-'] },
  help: { title: 'Help', prefixes: ['KU-'] },
};

describe('batchedError (add/edit)', () => {
  it('accepts a small, non-blocking K in the batch queue, and an old task without the field', () => {
    expect(L.batchedError(up('A', { batched: true }), [])).toEqual([]);
    expect(L.batchedError(up('A'), [])).toEqual([]);
    expect(L.batchedError(up('A', { batched: false }), [])).toEqual([]);
  });

  it('rejects D+, a non-boolean value and tasks that are not waiting', () => {
    expect(L.batchedError(up('A', { class: 'D+', batched: true }), []).join()).toMatch(
      /D\+ is never combined/,
    );
    expect(L.batchedError({ ...up('A'), batched: 'yes' as unknown as boolean }, []).join()).toMatch(
      /batched must be true or false/,
    );
    expect(L.batchedError(up('A', { status: 'running', batched: true }), []).join()).toMatch(
      /only waiting tasks/,
    );
  });

  it('rejects a task that another open task depends on (finished and cancelled ones do not count)', () => {
    const a = up('A', { batched: true });
    const f = L.batchedError(a, [a, up('B', { depends_on: ['A'] })]);
    expect(f.join()).toMatch(/B depends on A/);
    expect(
      L.batchedError(a, [
        a,
        up('C', { depends_on: ['A'], status: 'done' }),
        up('D', { depends_on: ['A'], status: 'cancelled' }),
      ]),
    ).toEqual([]);
  });

  it('rejects an open owner question, but accepts resolved ones', () => {
    const a = up('A', { batched: true, waiting_on: ['Q9'] });
    expect(L.batchedError(a, [a]).join()).toMatch(/owner questions that are not resolved \(Q9\)/);
    expect(L.batchedError(a, [a], ['Q9'])).toEqual([]);
  });

  it('rejects a task that depends on a task in the batch queue', () => {
    const s = up('S', { batched: true });
    const b = up('B', { depends_on: ['S'] });
    expect(L.batchedError(b, [s, b]).join()).toMatch(/depends on S, which is in the batch queue/);
  });
});

describe('batch-queue tasks are never startable or pickable', () => {
  const queue = (): Queue => ({
    tasks: [up('A', { batched: true }), up('B'), up('C', { batched: true, status: 'proposed' })],
    next_migr: 2840,
  });

  it('the batched blocker; selectNext and pickable skip them', () => {
    const k = queue();
    expect(L.blockers(k.tasks[0], k.tasks)).toEqual([L.BATCHED_BLOCKER]);
    expect(L.selectNext(k).map((x) => x.id)).toEqual(['B']);
    expect(L.pickable(k).map((x) => x.id)).toEqual(['B']);
  });

  it('pick denies, even with --force', () => {
    const k = queue();
    expect(L.pick(k, 'A', { by: 'owner', force: true }).error).toMatch(/in the batch queue/);
    expect(k.tasks[0].status).toBe('waiting');
  });

  it('state counts the batch queue separately (not as waiting, not blocked), and a proposal in it still counts as proposed', () => {
    const t = L.state(queue());
    expect(t.waiting).toBe(1);
    expect(t.proposed).toBe(1);
    expect(t.batched).toBe(2);
    expect(t.canStart).toBe(1);
    expect(t.blocked.map((b) => b.id)).toEqual([]);
  });

  it('cancelled or done with batched is not in the batch queue', () => {
    expect(L.inBatchQueue(up('A', { batched: true, status: 'cancelled' }))).toBe(false);
    expect(L.inBatchQueue(up('A', { batched: true, status: 'proposed' }))).toBe(true);
    expect(L.isBatched(up('A'))).toBe(false);
  });
});

describe('batchGroups and the ready threshold', () => {
  it('groups project → class in register order, K before D before U, tasks by feature and id', () => {
    const queue: Queue = {
      projects: REGISTER,
      tasks: [
        up('KU-1', { batched: true, content_min: 20 }),
        up('VA-3', { batched: true, class: 'D', content_min: 20, feature: 'B' }),
        up('VA-2', { batched: true, content_min: 40, feature: 'B', owned_files: ['a.ts'] }),
        up('VA-1', {
          batched: true,
          content_min: 50,
          feature: 'A',
          owned_files: ['./a.ts', 'b.ts'],
        }),
        up('VA-4', { batched: true, class: 'U', content_min: 45 }),
        up('VA-5', { content_min: 50 }), // not in the batch queue
      ],
    };
    const g = L.batchGroups(queue);
    expect(g.map((x) => `${x.pid}/${x.class}`)).toEqual(['ui/K', 'ui/D', 'ui/U', 'help/K']);
    expect(g[0].tasks.map((o) => o.id)).toEqual(['VA-1', 'VA-2']);
    expect(g[0].sum).toBe(90);
    expect(g[0].ready).toBe(true);
    expect(g[0].features).toEqual([
      { feature: 'A', sum: 50, ids: ['VA-1'] },
      { feature: 'B', sum: 40, ids: ['VA-2'] },
    ]);
    expect(g[0].common_files).toEqual(['a.ts']);
    expect(g[1]).toMatchObject({ class: 'D', sum: 20, ready: false });
    expect(g[2]).toMatchObject({ class: 'U', sum: 45, ready: true });
    expect(g[3]).toMatchObject({ pid: 'help', sum: 20, ready: false });
  });

  it('ready from the lower target: K 90, D 30, U 45 (one minute under is not ready); over the upper target is marked', () => {
    expect(L.BATCH_MEASURE.K).toMatchObject({ min: 90, max: 120 });
    expect(L.BATCH_MEASURE.D).toMatchObject({ min: 30, max: 50 });
    expect(L.BATCH_MEASURE.U).toMatchObject({ min: 45 });
    for (const [cls, min] of [
      ['K', 90],
      ['D', 30],
      ['U', 45],
    ] as const) {
      const under = L.batchGroups({
        tasks: [up('A', { class: cls, batched: true, content_min: min - 1 })],
      });
      const onState = L.batchGroups({
        tasks: [up('A', { class: cls, batched: true, content_min: min })],
      });
      expect(under[0].ready).toBe(false);
      expect(onState[0].ready).toBe(true);
    }
    const over = L.batchGroups({ tasks: [up('A', { batched: true, content_min: 121 })] });
    expect(over[0].over).toBe(true);
  });

  it('a D+ with batched from before (old data) shows as invalid and is never ready', () => {
    const g = L.batchGroups({
      tasks: [up('A', { class: 'D+', batched: true, content_min: 99 })],
    });
    expect(g[0]).toMatchObject({ invalid: true, ready: false, measure: null });
  });

  it('is deterministic (same answer regardless of the order in the queue file)', () => {
    const o = [
      up('VA-2', { batched: true, feature: 'X' }),
      up('VA-1', { batched: true, feature: 'X' }),
      up('KU-1', { batched: true }),
    ];
    const a = L.batchGroups({ projects: REGISTER, tasks: o });
    const b = L.batchGroups({ projects: REGISTER, tasks: [...o].reverse() });
    expect(b).toEqual(a);
  });
});

describe('batchSuggestion (--auto)', () => {
  it('fills packages up toward the upper target, leaves a remainder under the lower target, and gives available ids', () => {
    const queue: Queue = {
      projects: REGISTER,
      tasks: [
        up('VA-S1', { status: 'done' }), // the id is used
        ...['a', 'b', 'c', 'd', 'e'].map((x) => up(`VA-${x}`, { batched: true, content_min: 40 })),
        up('VA-f', { batched: true, content_min: 20 }),
        up('KU-1', { batched: true, content_min: 30 }), // not ready
      ],
    };
    const f = L.batchSuggestion(queue);
    expect(f).toEqual([
      {
        id: 'VA-S2',
        pid: 'ui',
        class: 'K',
        parts: ['VA-a', 'VA-b', 'VA-c'],
        sum: 120,
        out: false,
      },
      {
        id: 'VA-S3',
        pid: 'ui',
        class: 'K',
        parts: ['VA-d', 'VA-e', 'VA-f'],
        sum: 100,
        out: false,
      },
    ]);
  });

  // FILL-MSG-1 (owner 12.12): --auto --execute proposed BATCH-S3/S4/S5 whose mission files existed and stopped on
  // "mission file already exists". An id the caller reports taken (its mission file) is skipped like a task's id.
  it('skips an id whose mission file already exists (taken), as it skips a task id', () => {
    const queue: Queue = {
      projects: REGISTER,
      tasks: [...['a', 'b', 'c', 'd', 'e'].map((x) => up(`VA-${x}`, { batched: true, content_min: 40 })), up('VA-f', { batched: true, content_min: 20 })],
    };
    const taken = new Set(['VA-S1', 'VA-S3']);
    const f = (L.batchSuggestion as (q: Queue, o?: { taken?: (id: string) => boolean }) => Proposed[])(queue, { taken: (id) => taken.has(id) });
    expect(f.map((x) => x.id)).toEqual(['VA-S2', 'VA-S4']);
    expect(L.batchSuggestion(queue).map((x) => x.id)).toEqual(['VA-S1', 'VA-S2']);
  });

  it('a task that has reached the target alone is proposed to leave the batch queue', () => {
    const f = L.batchSuggestion({
      tasks: [up('A', { class: 'D', batched: true }), up('B', { class: 'D', batched: true })],
    });
    expect(f.map((x) => [x.parts, x.out, x.id])).toEqual([
      [['A'], true, null],
      [['B'], true, null],
    ]);
  });

  it('changes nothing', () => {
    const queue: Queue = { tasks: [up('A', { batched: true, content_min: 95 })] };
    const snapshot = JSON.stringify(queue);
    L.batchSuggestion(queue);
    expect(JSON.stringify(queue)).toBe(snapshot);
  });
});

describe('batchPack', () => {
  const makeQueue = (): Queue => ({
    projects: REGISTER,
    resolved: ['Q1'],
    tasks: [
      up('VA-1', {
        batched: true,
        value: 4,
        content_min: 30,
        depends_on: ['X'],
        owned_files: ['a.ts'],
        requires: ['db'],
        feature: 'Common',
        source: 'plan § 1',
        waiting_on: ['Q1'],
      }),
      up('VA-2', {
        batched: true,
        value: 8,
        content_min: 40,
        migr_tens: 1,
        depends_on: ['X', 'VA-1', 'Y'],
        owned_files: ['a.ts', 'b.ts'],
        owner_db: ['f'],
        labels: ['visual'],
        feature: 'Common',
      }),
      up('VA-3', { batched: true, content_min: 25, shared_patch: ['anonymize_user'] }),
      up('X', { status: 'done' }),
      up('Y'),
      up('Z', { depends_on: ['VA-2', 'VA-3', 'Y'] }),
      up('Q', { depends_on: ['VA-1'], status: 'done' }),
    ],
  });
  const NOW = '2026-10-06T12:00:00.000Z';

  it('merges the fields, cancels the originals and redirects depends_on', () => {
    const queue = makeQueue();
    const r = L.batchPack(queue, ['VA-1', 'VA-2', 'VA-3'], {
      newId: 'VA-S1',
      mission: 'scripts/.queue/mission/VA-S1.md',
      now: NOW,
    });
    expect(r.error).toEqual([]);
    expect(r.new).toMatchObject({
      id: 'VA-S1',
      class: 'K',
      status: 'waiting',
      project: 'ui',
      feature: 'Common',
      domain: 'client',
      value: 8,
      content_min: 95,
      migr_tens: 1,
      depends_on: ['X', 'Y'],
      waiting_on: ['Q1'],
      owned_files: ['a.ts', 'b.ts'],
      owner_db: ['f'],
      shared_patch: ['anonymize_user'],
      requires: ['db'],
      labels: ['visual'],
      source: 'VA-1: plan § 1',
      merged_from: ['VA-1', 'VA-2', 'VA-3'],
      mission: 'scripts/.queue/mission/VA-S1.md',
      added_at: NOW,
    });
    expect(r.new?.batched).toBeUndefined();
    expect(r.new?.title).toBe('Combined track (3): Task VA-1 + Task VA-2 + Task VA-3');
    for (const id of ['VA-1', 'VA-2', 'VA-3']) {
      const o = queue.tasks.find((x) => x.id === id);
      expect(o?.status).toBe('cancelled');
      expect(o?.remarks).toEqual([`${NOW} merged into VA-S1`]);
    }
    expect(queue.tasks.find((x) => x.id === 'Z')?.depends_on).toEqual(['VA-S1', 'Y']);
    // A done task is not touched.
    expect(queue.tasks.find((x) => x.id === 'Q')?.depends_on).toEqual(['VA-1']);
    expect(r.redirected).toEqual(['Z']);
    // The new one is startable when its predecessors are finished (Y is still waiting).
    expect(L.blockers(r.new as Task, queue.tasks, queue.resolved)).toEqual([
      'waiting on Y (waiting)',
    ]);
  });

  it('own title; proposed among the parts gives status proposed', () => {
    const queue = makeQueue();
    queue.tasks[2].status = 'proposed';
    const r = L.batchPack(queue, ['VA-1', 'VA-3'], {
      newId: 'VA-S1',
      title: 'Small shift fixes',
      mission: 'x.md',
    });
    expect(r.new).toMatchObject({ title: 'Small shift fixes', status: 'proposed' });
  });

  const rejected = (edit: (queue: Queue) => void, ids: string[], newId: string, pattern: RegExp) => {
    const queue = makeQueue();
    edit(queue);
    const snapshot = JSON.stringify(queue);
    const r = L.batchPack(queue, ids, { newId, mission: 'x.md' });
    expect(r.error.join('\n')).toMatch(pattern);
    // All or nothing: the queue is untouched.
    expect(JSON.stringify(queue)).toBe(snapshot);
  };

  it('rejects different classes (K and D are never mixed)', () =>
    rejected((queue) => (queue.tasks[2].class = 'D'), ['VA-1', 'VA-3'], 'VA-S1', /different classes/));
  it('rejects D+', () =>
    rejected(
      (queue) => {
        queue.tasks[0].class = 'D+';
        queue.tasks[2].class = 'D+';
      },
      ['VA-1', 'VA-3'],
      'VA-S1',
      /D\+ is never combined/,
    ));
  it('rejects different open owner questions', () =>
    rejected(
      (queue) => (queue.tasks[2].waiting_on = ['Q7']),
      ['VA-1', 'VA-3'],
      'VA-S1',
      /different open owner questions/,
    ));
  it('rejects fewer than two, a duplicate id, an unknown id and the wrong status', () => {
    rejected(() => undefined, ['VA-1'], 'VA-S1', /at least two tasks/);
    rejected(() => undefined, ['VA-1', 'VA-1'], 'VA-S1', /appears more than once/);
    rejected(() => undefined, ['VA-1', 'NO'], 'VA-S1', /unknown task NO/);
    rejected(() => undefined, ['VA-1', 'X'], 'VA-S1', /X has status done/);
  });
  it('rejects an id that exists and an invalid id', () => {
    rejected(() => undefined, ['VA-1', 'VA-3'], 'Y', /id Y already exists/);
    rejected(() => undefined, ['VA-1', 'VA-3'], 'new id', /invalid characters/);
  });
  it('rejects a cycle (an external predecessor itself waiting on one of the parts)', () =>
    rejected((queue) => (queue.tasks[2].depends_on = ['Z']), ['VA-2', 'VA-3'], 'VA-S1', /cycle: Z/));

  it('the mission text has an introduction, the order and every part mission in full', () => {
    const queue = makeQueue();
    const parts = [queue.tasks[0], queue.tasks[2]];
    const r = L.batchPack(queue, ['VA-1', 'VA-3'], { newId: 'VA-S1', mission: 'x.md', now: NOW });
    const text = L.batchMissionText(
      r.new as Task,
      parts,
      new Map([
        [
          'VA-1',
          { text: '# VA-1\n\nThe whole mission for VA-1.\n', path: 'scripts/.queue/mission/VA-1.md' },
        ],
        ['VA-3', { text: 'Do VA-3.', path: null }],
      ]),
      NOW,
    );
    expect(text).toMatch(/^# VA-S1: combined track \(2 parts, K, approx\. 55 content minutes\)/);
    expect(text).toContain('1. VA-1: Task VA-1 (K, 30 min)');
    expect(text).toContain('2. VA-3: Task VA-3 (K, 25 min)');
    expect(text).toContain('## Part VA-1: Task VA-1');
    expect(text).toContain('(Original mission file: `scripts/.queue/mission/VA-1.md`)');
    expect(text).toContain('The whole mission for VA-1.');
    expect(text).toContain('(The original mission was text in the queue file.)');
    expect(text).toContain('Do VA-3.');
  });
});

describe('the board and the statistics', () => {
  const queue = (): Queue => ({
    projects: REGISTER,
    tasks: [
      up('VA-1', { batched: true, content_min: 60 }),
      up('VA-2', { batched: true, content_min: 35 }),
      up('VA-3'),
      up('KU-1', { batched: true, class: 'D', content_min: 20, status: 'proposed' }),
    ],
  });

  it('batch-queue cards sit in their own column, not in the queue or Proposed', () => {
    const t = T.board(queue());
    expect(T.columnFor(up('A', { batched: true }))).toBe('batch');
    expect(t.columns.batch.map((k) => k.id)).toEqual(['VA-1', 'VA-2', 'KU-1']);
    expect(t.columns.queue.map((k) => k.id)).toEqual(['VA-3']);
    expect(t.columns.proposed).toEqual([]);
    expect(t.columns.batch.every((k) => k.batched && !k.ready)).toBe(true);
    expect(t.batchQueue.map((g) => [g.pid, g.class, g.sum, g.ready])).toEqual([
      ['ui', 'K', 95, true],
      ['help', 'D', 20, false],
    ]);
  });

  it('the statistics count the batch queue separately', () => {
    const s = S.statistics(queue(), [], { now: Date.parse(T1) });
    expect(s.keyFigures.batchQueue).toEqual({ count: 3, minutes: 115, groups: 2, readyOnes: 1 });
  });
});

describe('the next step when only the batch queue is left (IN-10b #46)', () => {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  const B = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js') as { batchOnlyLine: (q: Queue, o?: { pid?: string | null }) => string | null };

  it('names batch pack or edit --json batched false, and says nothing while other work is left', () => {
    const one = { tasks: [up('A-RV1', { batched: true }), up('A', { status: 'done' })] };
    expect(B.batchOnlyLine(one)).toMatch(/edit A-RV1 --json '\{"batched":false\}'/);
    expect(B.batchOnlyLine(one)).not.toMatch(/batch pack/);
    const two = { tasks: [up('A-RV1', { batched: true }), up('B-RV1', { batched: true })] };
    expect(B.batchOnlyLine(two)).toMatch(/batch pack A-RV1 B-RV1 --id <new-id>/);
    const ready = { tasks: [up('X', { batched: true, content_min: 50 }), up('Y', { batched: true, content_min: 45 })] };
    expect(B.batchOnlyLine(ready)).toMatch(/batch pack --auto --execute/);
    // Other work waiting or running: the loop has something to start, so no line.
    expect(B.batchOnlyLine({ tasks: [...one.tasks, up('W')] })).toBeNull();
    expect(B.batchOnlyLine({ tasks: [up('W')] })).toBeNull();
  });
});

describe('BATCH-AUTO-PACK-1: autoPackPlan, what the queue packs by itself', () => {
  type Extra = Partial<Task> & Record<string, unknown>;
  type Left = { parts: string[]; why: string; refused?: boolean };
  type Plan = (q: Queue, o: { now: number; except?: Set<string>; left?: Left[] }) => Proposed[];
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const B = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js') as { autoPackPlan: Plan };
  const NOW = Date.parse('2026-12-23T12:00:00.000Z');
  const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  const small = (id: string, field: Extra = {}) => up(id, { batched: true, added_at: hoursAgo(1), ...field } as Partial<Task>);
  const plan = (tasks: Task[], extra: object = {}, o: { except?: Set<string>; left?: Left[] } = {}) =>
    B.autoPackPlan({ projects: REGISTER, tasks, ...extra } as Queue, { now: NOW, ...o }).map((p) => ({ parts: p.parts, out: p.out }));

  it('a group at its lower target is packed; one minute under it is not', () => {
    expect(plan([small('VA-1', { content_min: 45 }), small('VA-2', { content_min: 45 })])).toEqual([{ parts: ['VA-1', 'VA-2'], out: false }]);
    expect(plan([small('VA-1', { content_min: 45 }), small('VA-2', { content_min: 44 })])).toEqual([]);
  });

  it('a group under the target is packed when its oldest task has waited over 24 hours, and not before', () => {
    const group = (h: number) => [small('VA-1', { added_at: hoursAgo(h) }), small('VA-2')];
    expect(plan(group(24))).toEqual([]);
    expect(plan(group(24.1))).toEqual([{ parts: ['VA-1', 'VA-2'], out: false }]);
  });

  it('the wait counts from the approval when that is later than the add; one lone old task leaves the batch queue', () => {
    expect(plan([small('VA-1', { added_at: hoursAgo(90), approved: hoursAgo(2) })])).toEqual([]);
    expect(plan([small('VA-1', { added_at: hoursAgo(90), approved: hoursAgo(25) })])).toEqual([{ parts: ['VA-1'], out: true }]);
  });

  it('a task without a readable added time counts as new and is not packed for its age', () => {
    for (const added_at of [undefined, 'yesterday', '']) expect(plan([small('VA-1', { added_at })])).toEqual([]);
    expect(plan([small('VA-1', { added_at: hoursAgo(90), approved: 'soon' })])).toEqual([]);
  });

  it('left out, while the rest of the group is packed: proposed, owner question, parked, held, dependency, claimed file, paused project, undone pack', () => {
    const rest = [small('VA-1', { content_min: 45 }), small('VA-2', { content_min: 45 })];
    const running = up('VA-9', { status: 'running', owned_files: ['lib/a.ts'] });
    const cases: Extra[] = [
      { status: 'proposed' },
      { waiting_on: ['Q5'] },
      { merge_waiting_on: ['Q5'] },
      { parked: { from: hoursAgo(1), reason: 'later' } },
      { hold: { reason: 'the owner holds it', from: hoursAgo(1) } },
      { depends_on: ['VA-9'] },
      { owned_files: ['lib/a.ts'] },
      { pack_undone: hoursAgo(1) },
    ];
    for (const c of cases) {
      const odd = small('VA-0', { content_min: 20, added_at: hoursAgo(90), ...c });
      expect(plan([running, odd, ...rest]), JSON.stringify(c)).toEqual([{ parts: ['VA-1', 'VA-2'], out: false }]);
      expect(plan([running, odd]), JSON.stringify(c)).toEqual([]);
    }
    // An answered question, a hold that ended and a park whose time has passed are no reason to wait.
    const free = small('VA-0', { added_at: hoursAgo(90), waiting_on: ['Q5'], parked: { from: hoursAgo(9), to: hoursAgo(1), reason: 'x' } });
    expect(plan([free], { resolved: ['Q5'] })).toEqual([{ parts: ['VA-0'], out: true }]);
    expect(plan([free], { resolved: ['Q5'], projects: { ui: { ...REGISTER.ui, pause: true } } })).toEqual([]);
  });

  it('never over the upper target: it splits, and bonus minutes count', () => {
    const three = ['VA-1', 'VA-2', 'VA-3'].map((id) => small(id, { content_min: 70, added_at: hoursAgo(30) }));
    expect(plan(three).map((p) => p.parts)).toEqual([['VA-1'], ['VA-2'], ['VA-3']]);
    const four = ['VA-1', 'VA-2', 'VA-3', 'VA-4'].map((id) => small(id, { content_min: 50 }));
    expect(plan(four).map((p) => p.parts)).toEqual([['VA-1', 'VA-2'], ['VA-3', 'VA-4']]);
    const bonus = [{ time: T1, text: 'three findings', findings: 3 }];
    const full = [small('VA-1', { content_min: 60, bonus }), small('VA-2', { content_min: 55 }), small('VA-3', { content_min: 40 })];
    expect(plan(full).map((p) => p.parts)).toEqual([['VA-1', 'VA-3']]);
  });

  it('classes and projects are never mixed', () => {
    const old = { added_at: hoursAgo(30) };
    expect(plan([small('VA-1', old), small('VA-2', { ...old, class: 'U' }), small('KU-1', old)]).map((p) => p.parts)).toEqual([['VA-1'], ['VA-2'], ['KU-1']]);
  });

  it('a stopped or draining queue: nothing is packed', () => {
    const ready = [small('VA-1', { content_min: 50 }), small('VA-2', { content_min: 50 })];
    expect(plan(ready, { drain: { since: hoursAgo(1), reason: 'night' } })).toEqual([]);
  });

  it('undo takes an automatic pack back, but not once the packed task has started or another task depends on it', () => {
    type Undo = (q: Queue, o: { by: string; now: string }) => { error: string[] };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { undoEntry } = require('../../../../plugin/scripts/orchestrator/lib/logic/edit.js') as { undoEntry: Undo };
    const packed = (field: Extra = {}, more: Task[] = [], action = 'batch pack') =>
      ({
        projects: REGISTER,
        tasks: [small('VA-1', { status: 'cancelled' }), up('VA-S1', { merged_from: ['VA-1'], ...field } as Partial<Task>), ...more],
        changelog: [
          { nr: 1, at: hoursAgo(1), by: 'x', action, changes: [{ id: 'VA-1', field: 'status', before: 'waiting', after: 'cancelled' }, { id: 'VA-S1', field: 'status', before: 'cancelled', after: 'waiting' }] },
        ],
      }) as unknown as Queue;
    const undo = (q: Queue) => undoEntry(q, { by: 'test', now: hoursAgo(0) }).error.join('; ');
    const q = packed();
    expect(undo(q)).toBe('');
    expect(q.tasks.map((o) => o.status)).toEqual(['waiting', 'cancelled']);
    expect(plan(q.tasks)).toEqual([]);
    expect(undo(packed({ status: 'running' }))).toContain('VA-S1 status has changed since');
    expect(undo(packed({}, [up('VA-7', { depends_on: ['VA-S1'] })]))).toContain('VA-7 depends on it now');
    expect(undo(packed({}, [], 'edit'))).toContain('status cannot be undone');
  });

  it('a group batchPack refuses is left out with its reason, and the others go on', () => {
    // The project is not in the register, so the new task would not pass the add rules.
    const bad = ['GH-1', 'GH-2'].map((id) => small(id, { project: 'ghost', content_min: 50 }));
    const left: Left[] = [];
    expect(plan([...bad, small('VA-1', { content_min: 50 }), small('VA-2', { content_min: 50 })], {}, { left })).toEqual([{ parts: ['VA-1', 'VA-2'], out: false }]);
    expect(left).toEqual([expect.objectContaining({ parts: ['GH-1', 'GH-2'], refused: true, why: expect.stringContaining('ghost') })]);
  });

  // Fix round 1, security M2: a field that limits or steers a run is never lost unseen in a pack.
  const packTwo = (a: Extra, b: Extra, ids = ['VA-1', 'VA-2']) => {
    const tasks = [small('VA-1', a), small('VA-2', b)];
    const r = L.batchPack({ projects: REGISTER, tasks } as Queue, ids, { newId: 'VA-S1', mission: 'x.md', now: hoursAgo(0) });
    return { error: r.error.join('; '), pack: r.new as (Task & Record<string, unknown>) | undefined };
  };

  it('every task field has a rule in a pack (a new field is placed here, and in batchPack when it limits or steers a run)', () => {
    const RULE = {
      // Combined, summed, joined or taken from the parts; the most urgent or widest value where there is an order.
      kept: ['id', 'title', 'domain', 'class', 'mission', 'value', 'content_min', 'depends_on', 'waiting_on', 'merge_waiting_on', 'owned_files', 'owner_db',
        'shared_patch', 'hotspot_patch', 'reads', 'project', 'feature', 'source', 'sources', 'done_when', 'acceptance', 'plan', 'labels', 'requires', 'issue',
        'migr_tens', 'status', 'bonus', 'client', 'runner', 'risk_first', 'new_files', 'invariant', 'named_protected', 'critical', 'deadline', 'priority_bonus',
        'added_at', 'added_by', 'merged_from'],
      strictest: ['max_fix_rounds', 'effort'],
      // Never mixed: the automatic packing makes a package of each kind.
      separate: ['delivery', 'model', 'fixes', 'type'],
      // A task that has one is left out of a pack: it is held, blocked, or has run before (a branch, spent fix rounds).
      leftOut: ['hold', 'parked', 'blocks', 'started', 'branch', 'resumed', 'fix_rounds', 'cloud', 'external', 'external_name', 'area', 'picked_at', 'picked_by', 'pack_undone', 'folded_into', 'client_routes'],
      // Read from the parts by the intake triage (lib/queueTriage.js needsTriage), never copied: an approval or a verdict of one part is none for the pack.
      triage: ['triage', 'approved', 'edited_at'],
      // Records of a run, texts for people, or grants a pack must ask for again.
      dropped: ['batched', 'evidence', 'qa_status', 'description', 'roadmap', 'priority_reason', 'priority_set_by', 'parallel', 'migr_block', 'remarks', 'own_track', 'shaped',
        'no_criteria_reason', 'approved_by', 'proposal', 'scratchpad', 'attempts', 'delivered', 'delivered_partial', 'delivered_sha', 'report_seen', 'report_received', 'result',
        'done', 'done_check', 'done_outside_queue', 'gate_check', 'gate_broken', 'wiring', 'review_package', 'review_sha', 'review_base', 'review_at', 'review_reviewers', 'review_items',
        'review_rounds', 'verification', 'merge_commit', 'merge_sha', 'merge_conflict', 'red_on_base', 'findings', 'qa_note', 'qa_ok', 'qa_ok_by', 'qa_original', 'snoozed', 'agent',
        'agent_boost', 'head_start', 'silent', 'snapshots', 'cost', 'claude_fp', 'triage_asked', 'triage_log', 'now_category', 'wind', 'drop_reason', 'undone', 'closed', 'track', 'focus',
        't_receive', 't_merge', 'diff_lines', 'changed_files', 'archived_at', 'recipe', 'plan_review', 'rules', 'fold', 'base_fix_follows', 'delivery_state', 'received_commits',
        'split_from', 'auto_park_skip', 'hook_notes', 'briefs', 'secret_found', 'merge_danger', 'review_signals', 'decision_signals', 'catalog_checks', 'merge_batch', 't_review',
        'lines_per_content_min', 'control_fp', 'grant_resume', 'reentry', 'qa_auto', 'xreview', 'archived', 'updated', 'withdrawn_questions',
        // Written when a run starts or is received (trackLauncher.js, pluginDecide.js): the pack gets its own.
        'launcher_started', 'machine', 'plugin_model', 'review_choice', 'review_steps', 'test_room', 'pr'],
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { KNOWN } = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js') as { KNOWN: string[] };
    expect(Object.values(RULE).flat().sort()).toEqual([...KNOWN].sort());
  });

  it('a pack takes the strictest limit and keeps what steers the run', () => {
    expect(packTwo({ max_fix_rounds: 0 }, { max_fix_rounds: 5 }).pack?.max_fix_rounds).toBe(0);
    expect(packTwo({ max_fix_rounds: 2 }, {}).pack?.max_fix_rounds).toBe(2);
    expect(packTwo({}, {}).pack).not.toHaveProperty('max_fix_rounds');
    const { error, pack } = packTwo(
      { effort: 'max', risk_first: 'the API answers', invariant: 'never writes', named_protected: ['a.js'], new_files: ['n.ts'], priority_bonus: 4, deadline: '2027-01-02' },
      { effort: 'low', risk_first: 'the lock holds', critical: true, named_protected: ['b.js'], deadline: '2027-01-01' },
    );
    expect(error).toBe('');
    expect(pack).toMatchObject({
      effort: 'max', risk_first: 'VA-1: the API answers | VA-2: the lock holds', invariant: ['VA-1: never writes'], named_protected: ['a.js', 'b.js'],
      new_files: ['n.ts'], priority_bonus: 4, deadline: '2027-01-01', critical: true,
    });
    // A low effort next to a part without one is no longer what every part asked for: the class decides.
    expect(packTwo({ effort: 'low' }, {}).pack).not.toHaveProperty('effort');
    expect(packTwo({ effort: 'high' }, {}).pack?.effort).toBe('high');
    // A long assumption is cut in the field and stands in full in the mission.
    const long = [small('VA-1', { risk_first: 'x'.repeat(200) }), small('VA-2', { risk_first: 'y'.repeat(200) })];
    const cut = L.batchPack({ projects: REGISTER, tasks: long } as Queue, ['VA-1', 'VA-2'], { newId: 'VA-S1', mission: 'x.md' });
    expect(String((cut.new as unknown as Record<string, unknown>).risk_first).length).toBeLessThanOrEqual(300);
    expect(L.batchMissionText(cut.new!, long, new Map())).toContain('y'.repeat(200));
  });

  it('ROUTE-HELPERS-1: a task that names the clients of its own reviews is not packed: the pack would send another task there, or lose the choice', () => {
    expect(packTwo({ client_routes: { review: 'codex' } }, {}).error).toContain('VA-1 names the clients of its own reviews');
    expect(packTwo({ client_routes: {} }, {}).pack).toBeTruthy();
  });

  it('a report part is never packed with a code part, and a fix or another model gets its own package', () => {
    expect(packTwo({ delivery: 'report' }, {}).error).toContain('report');
    expect(packTwo({ delivery: 'report' }, { delivery: 'report' }).pack?.delivery).toBe('report');
    expect(packTwo({ delivery: 'code-and-report' }, {}).pack?.delivery).toBe('code-and-report');
    expect(packTwo({ fixes: ['VA-8'] }, {}).pack).not.toHaveProperty('fixes');
    expect(packTwo({ fixes: ['VA-8'] }, { fixes: ['VA-7'] }).pack?.fixes).toEqual(['VA-8', 'VA-7']);
    const four = (field: Extra) => ['VA-1', 'VA-2', 'VA-3', 'VA-4'].map((id, i) => small(id, { content_min: 45, ...(i % 2 ? field : {}) }));
    for (const field of [{ delivery: 'report' }, { fixes: ['VA-8'] }, { model: 'opus' }, { type: 'payments' }] as Extra[])
      expect(plan(four(field)).map((p) => p.parts), JSON.stringify(field)).toEqual([['VA-1', 'VA-3'], ['VA-2', 'VA-4']]);
  });

  it('a held, parked or blocked task, or one that has run before, is not packed, also not by hand', () => {
    const block = { blocks: [{ code: 'merge-stopped', from: hoursAgo(1), note: 'x' }] };
    const cases: Extra[] = [{ hold: { reason: 'the owner holds it' } }, { parked: { from: hoursAgo(1), reason: 'later' } }, block, { branch: 'queue/VA-1' }, { resumed: [{ time: T1 }] }];
    for (const c of cases) {
      expect(packTwo(c, {}).error, JSON.stringify(c)).toMatch(/^VA-1 /);
      expect(plan([small('VA-1', { ...c, content_min: 45 }), small('VA-2', { content_min: 45 }), small('VA-3', { content_min: 45 })]).map((p) => p.parts), JSON.stringify(c)).toEqual([['VA-2', 'VA-3']]);
    }
  });

  it('intake triage: a pack needs it when a part would have needed it alone, and the code check asks each such part', () => {
    type Triage = {
      needsTriage: (o: Task, q: Queue, c: object) => { need: boolean; reason: string | null };
      codeVerdict: (o: Task, q: Queue, c: object) => { skip: boolean; why?: string };
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const T = require('../../../../plugin/scripts/orchestrator/lib/queueTriage.js') as Triage;
    const set = { on: true, minAgeDays: 3, agentAdded: true, skipMaxAgeHours: 48 };
    const check = (a: Extra, field: Extra = {}) => {
      const tasks = [small('VA-1', a), small('VA-2')];
      const q = { projects: REGISTER, tasks } as Queue;
      const pack = Object.assign(L.batchPack(q, ['VA-1', 'VA-2'], { newId: 'VA-S1', mission: 'x.md', by: 'ravenseat batch pack (auto)', now: hoursAgo(0) }).new!, field);
      const asked: string[] = [];
      const git = { headAt: (iso: string) => (asked.push(iso), 'abc1234'), commitsSince: () => 0 };
      return { need: T.needsTriage(pack, q, { now: NOW, setup: set }), code: T.codeVerdict(pack, q, { now: NOW, setup: set, ...git }), asked };
    };
    expect(check({}).need.need).toBe(false);
    expect(check({ approved: hoursAgo(1) }).need).toEqual({ need: true, reason: expect.stringContaining('VA-1') });
    expect(check({ added_at: hoursAgo(80) }).need.need).toBe(true);
    expect(check({ approved: hoursAgo(5), triage: { verdict: 'ready', at: hoursAgo(2) } }).need.need).toBe(false);
    expect(check({ approved: hoursAgo(5) }, { triage: { verdict: 'ready', at: hoursAgo(0) } }).need.need).toBe(false);
    // The base is the head when the part was added, never the head when it was packed.
    const young = check({ approved: hoursAgo(5), added_at: hoursAgo(5), owned_files: ['lib/a.ts'] });
    expect(young.code.skip).toBe(true);
    expect(young.asked).toEqual([hoursAgo(5)]);
    expect(check({ added_at: hoursAgo(80), owned_files: ['lib/a.ts'] }).code).toMatchObject({ skip: false, why: expect.stringContaining('VA-1') });
    // A part the queue no longer holds cannot be judged: the pack is triaged.
    const gone = { ...small('VA-S1', { merged_from: ['VA-0'] } as Extra), batched: false } as Task;
    expect(T.needsTriage(gone, { tasks: [gone] } as Queue, { now: NOW, setup: set }).need).toBe(true);
  });

  // Fix round 2, security M1: every code path that can answer "ready" for a pack, not only the two in fill.
  it('no code check gives a pack a ready verdict from its own add time, and the triage prompt names when each part was added', () => {
    type Triage = {
      deterministicPreTriage: (o: Task, q: Queue, c: object) => { ready: boolean; reason: string };
      codeVerdict: (o: Task, q: Queue, c: object) => { skip: boolean };
      triagePrompt: (o: Task, c: object) => string;
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const T = require('../../../../plugin/scripts/orchestrator/lib/queueTriage.js') as Triage;
    const git = { now: NOW, headAt: () => 'abc1234', commitsSince: () => 0 };
    const answers = ['docs/a.md', 'src/a.ts'].map((f) => {
      const tasks = [small('VA-1', { owned_files: [f], added_at: hoursAgo(400), approved: hoursAgo(300) }), small('VA-2', { owned_files: [f] })];
      const q = { projects: REGISTER, tasks } as Queue;
      const pack = L.batchPack(q, ['VA-1', 'VA-2'], { newId: 'VA-S1', mission: 'x.md', now: hoursAgo(0) }).new!;
      expect(T.deterministicPreTriage({ ...pack, merged_from: undefined } as unknown as Task, q, git).ready, f).toBe(true);
      const text = T.triagePrompt(pack, { reason: 'x', base: 'main', parts: tasks });
      return { text, ready: [T.deterministicPreTriage(pack, q, git).ready, T.codeVerdict(pack, q, { ...git, setup: { skipMaxAgeHours: 48 } }).skip] };
    });
    expect(answers.map((x) => x.ready)).toEqual([[false, false], [false, false]]);
    expect(answers[0].text).toContain(`Part VA-1: added ${hoursAgo(400)}`);
    expect(answers[0].text).toContain(`approved ${hoursAgo(300)}`);
  });

  it('a fix-round cap above the default is kept only when every part sets one', () => {
    const cap = (a: Extra, b: Extra, config: object = {}) =>
      (L.batchPack({ projects: REGISTER, tasks: [small('VA-1', a), small('VA-2', b)] } as Queue, ['VA-1', 'VA-2'], { newId: 'VA-S1', mission: 'x.md', config } as Parameters<typeof L.batchPack>[2]).new as unknown as { max_fix_rounds?: number }).max_fix_rounds;
    expect(cap({ max_fix_rounds: 5 }, {})).toBe(3);
    expect(cap({ max_fix_rounds: 5 }, {}, { maxFixRounds: 1 })).toBe(1);
    expect(cap({ max_fix_rounds: 5 }, {}, { maxFixRounds: null })).toBe(5);
    expect(cap({ max_fix_rounds: 5 }, { max_fix_rounds: 4 })).toBe(4);
    expect(cap({ max_fix_rounds: 2 }, {})).toBe(2);
    expect(cap({}, {}, { maxFixRounds: 1 })).toBeUndefined();
  });

  it('pack_undone is a field only the queue sets: add drops it', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TF = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js') as { dropQueueOwned: (t: object) => string[]; unknownFields: (t: object) => object[] };
    expect(TF.unknownFields({ pack_undone: T1 })).toEqual([]);
    expect(TF.dropQueueOwned({ id: 'VA-1', pack_undone: T1 })).toEqual(['pack_undone']);
  });
});

describe('PACK-AGE-1: workAddedAt, the age of the work in a task', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { workAddedAt } = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js') as {
    workAddedAt: (o: Task, tasks?: Task[], opt?: { archive?: () => Task[] }) => number;
  };
  const day = (n: number) => `2026-10-0${n}T10:00:00.000Z`;
  const ms = (n: number) => Date.parse(day(n));
  const none = () => [] as Task[];
  const pack = (id: string, merged_from: string[], added_at?: string) => up(id, { merged_from, added_at });

  it('is the oldest part, also through a nested pack and an archived part', () => {
    const tasks = [up('A', { added_at: day(4) }), up('B', { added_at: day(3) }), pack('IN', ['B', 'GONE'], day(5))];
    expect(workAddedAt(pack('P', ['A', 'IN'], day(6)), tasks, { archive: none })).toBe(ms(3));
    expect(workAddedAt(pack('P', ['A', 'IN'], day(6)), tasks, { archive: () => [up('GONE', { added_at: day(1) })] })).toBe(ms(1));
  });

  it('a part that is gone or has no readable time is left out, and the others decide', () => {
    const tasks = [up('A', { added_at: day(4) }), up('BAD', { added_at: 'soon' }), up('NO', { added_at: undefined })];
    expect(workAddedAt(pack('P', ['BAD', 'NO', 'GONE', 'A'], day(6)), tasks, { archive: none })).toBe(ms(4));
  });

  it('no part has a readable time: the own time of the pack', () => {
    expect(workAddedAt(pack('P', ['BAD', 'GONE'], day(6)), [up('BAD', { added_at: 'soon' })], { archive: none })).toBe(ms(6));
  });

  it('an archive that cannot be read, or packs that name each other, never crash', () => {
    const broken = () => {
      throw new Error('EBUSY');
    };
    expect(workAddedAt(pack('P', ['GONE', 'A'], day(6)), [up('A', { added_at: day(4) })], { archive: broken })).toBe(ms(4));
    const loop = [pack('X', ['Y'], day(5)), pack('Y', ['X'], day(4))];
    expect(workAddedAt(loop[0], loop, { archive: none })).toBe(ms(4));
  });

  it('a task that is not a pack: its own time, and the archive is never read', () => {
    const read = () => {
      throw new Error('read the archive');
    };
    expect(workAddedAt(up('A', { added_at: day(4) }), [], { archive: read })).toBe(ms(4));
    expect(workAddedAt(up('A', { added_at: undefined }), [], { archive: read })).toBeNaN();
  });
});

describe('BATCH-AUTO-PACK-1: the pulse and fill pack the batch queue (queue.mjs, temporary repo)', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder: string;
  let env: NodeJS.ProcessEnv;
  const recent = () => new Date(Date.now() - 3_600_000).toISOString();
  const two = () => ['VA-1', 'VA-2'].map((id) => up(id, { batched: true, content_min: 50, added_at: recent() }));
  const readQueue = (): Queue => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
  const byId = (id: string) => readQueue().tasks.find((o) => o.id === id);
  const run = (args: string[], cwd = join(folder, 'repo')) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      execFile(process.execPath, [QUEUE_MJS, ...args], { cwd, env, encoding: 'utf8', timeout: 90_000 }, (e, stdout, stderr) =>
        resolve({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, out: `${stdout}\n${stderr}` }),
      );
    });
  const pulse = () => run(['pulse-check', '--agent']);
  const fill = () => run(['fill', '--scratchpad', join(folder, 'scratch'), '--over-load']);
  const setup = (tasks: Task[], { transitions = 'safe', extra = {} }: { transitions?: string; extra?: object } = {}) => {
    seedQueue(folder, { projects: REGISTER, tasks, extra: { next_migr: 100, ...extra } });
    writeFileSync(
      join(folder, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', gates: { quick: [], full: [] }, gateEvidence: { mode: 'off' }, baseGate: { enabled: false }, gitSurface: 'off', autonomy: { transitions } }),
    );
  };

  beforeEach(() => {
    folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'queue-autopack-')));
    const repo = join(folder, 'repo');
    copyRepo(repo, { branch: 'main', files: { 'README.md': 'init\n' }, message: 'init' });
    mkdirSync(join(folder, 'scratch'));
    env = cleanEnvNoGit({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: join(folder, 'queue.config.json'),
      QUEUE_ROOT: repo,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
      QUEUE_WAIT: 'off',
      QUEUE_STUCK_PIGGYBACK: 'off',
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('a pulse packs a group at its lower target, and the next fill with a free slot starts it', async () => {
    setup(two());
    const p = await pulse();
    expect(p.out).toMatch(/^AUTO PACK: Packed VA-S1 \(K, 100 min, status waiting\) from VA-1, VA-2 .*undo: ravenseat undo/m);
    expect(p.out).toMatch(/^START 1/m);
    expect(byId('VA-S1')).toMatchObject({ status: 'waiting', merged_from: ['VA-1', 'VA-2'] });
    const f = await fill();
    expect(f.code, f.out).toBe(0);
    expect(byId('VA-S1')?.status).toBe('running');
  }, 120_000);

  it('a pulse and a fill at the same time make one pack, never a task in two; fill packs before it picks', async () => {
    setup(two());
    const [, f] = await Promise.all([pulse(), fill()]);
    expect(f.code, f.out).toBe(0);
    expect(readQueue().tasks.filter((o) => o.merged_from).map((o) => o.merged_from)).toEqual([['VA-1', 'VA-2']]);
    expect(byId('VA-S1')?.status).toBe('running');
  }, 120_000);

  it('a task whose mission cannot be read is named once and the others go on; undo takes a pack back for good', async () => {
    const missing = up('KU-1', { batched: true, mission: 'docs/gone.md' });
    const order = ['task:VA-1', 'task:VA-2'];
    setup([missing, up('KU-2', { batched: true, added_at: recent() }), ...two()], { extra: { focus: { order, from: recent() } } });
    const focusNow = () => (readQueue() as unknown as { focus: { order: string[] } }).focus.order;
    const p = await pulse();
    expect(focusNow()).toEqual(['task:VA-S1']);
    expect(p.out).toMatch(/AUTO SKIP KU-1, KU-2 \(pack\): .*could not find the mission file/);
    expect(p.out).toContain('Packed VA-S1');
    expect(byId('KU-1')).toMatchObject({ status: 'waiting', batched: true });
    expect((await pulse()).out).not.toContain('AUTO SKIP');

    const u = await run(['undo']);
    expect(u.code, u.out).toBe(0);
    expect(focusNow()).toEqual(order);
    expect(byId('VA-1')).toMatchObject({ status: 'waiting', batched: true });
    expect(byId('VA-S1')?.status).toBe('cancelled');
    expect((await pulse()).out).not.toContain('AUTO PACK');
    expect(byId('VA-1')?.status).toBe('waiting');
  }, 120_000);

  it('fill asks for intake triage of a pack with a part that needed it alone, and starts one whose part has a ready verdict', async () => {
    const [a, b] = two();
    setup([{ ...a, approved: recent() } as Task, b]);
    const f = await fill();
    expect(f.out).toContain('AUTO PACK: Packed VA-S1');
    expect(byId('VA-S1')?.status, f.out).toBe('waiting');
    expect(f.out).toMatch(/TRIAGE 1 task/);
    setup([{ ...a, approved: recent(), triage: { verdict: 'ready', at: new Date().toISOString() } } as Task, b]);
    rmSync(join(folder, 'mission'), { recursive: true, force: true });
    const g = await fill();
    expect(byId('VA-S1')?.status, g.out).toBe('running');
  }, 120_000);

  it('start agrees with fill: a part whose mission file was edited just now needs no triage of the pack', async () => {
    mkdirSync(join(folder, 'repo', 'docs'));
    writeFileSync(join(folder, 'repo', 'docs', 'part.md'), '# VA-1\n\nThe mission.\n');
    const old = new Date(Date.now() - 100 * 3_600_000).toISOString();
    setup([up('VA-1', { batched: true, content_min: 50, added_at: old, mission: 'docs/part.md' }), two()[1]]);
    expect((await pulse()).out).toContain('AUTO PACK: Packed VA-S1');
    expect((await run(['triage'])).out).toContain('No task needs a triage verdict now.');
    const s = await run(['start', 'VA-S1']);
    expect(byId('VA-S1')?.status, s.out).toBe('running');
  }, 120_000);

  it('the wait round (wait --pulse-step) packs too and prints the AUTO PACK line', async () => {
    setup(two());
    const w = await run(['wait', '--pulse-step', '--scratchpad', join(folder, 'scratch')]);
    expect(w.out).toMatch(/^AUTO PACK: Packed VA-S1 /m);
    expect(byId('VA-S1')?.status).toBe('waiting');
  }, 120_000);

  it('a pulse or a fill run from a track worktree packs nothing', async () => {
    const tree = join(folder, 'agent-1');
    rmSync(join(folder, 'repo'), { recursive: true, force: true });
    copyRepoWithWorktree(join(folder, 'repo'), tree, { branch: 'main', files: { 'README.md': 'init\n' }, message: 'init', extraBranch: { name: 'queue/VA-9', files: { 'b.txt': 'b\n' }, message: 'b' } });
    setup(two());
    for (const args of [['pulse-check', '--agent'], ['fill', '--scratchpad', join(folder, 'scratch'), '--over-load']]) {
      expect((await run(args, tree)).out).not.toContain('AUTO PACK');
      expect(readQueue().tasks.map((o) => o.id)).toEqual(['VA-1', 'VA-2']);
    }
  }, 120_000);

  it('autonomy off packs nothing and prints the hint as today; a drained queue packs nothing either', async () => {
    setup(two(), { transitions: 'off' });
    expect((await pulse()).out).not.toContain('AUTO PACK');
    const f = await fill();
    expect(f.out).toContain('In the batch queue, not started alone: VA-1, VA-2. ravenseat batch packs them');
    expect(readQueue().tasks.map((o) => [o.id, o.status])).toEqual([['VA-1', 'waiting'], ['VA-2', 'waiting']]);
    setup(two(), { extra: { drain: { since: recent(), reason: 'night' } } });
    expect((await pulse()).out).not.toContain('AUTO PACK');
    await fill();
    expect(readQueue().tasks.map((o) => [o.id, o.status])).toEqual([['VA-1', 'waiting'], ['VA-2', 'waiting']]);
  }, 120_000);
});

describe('queue.mjs batch (against a copy of the queue)', () => {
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
  const missionPath = (id: string) => join(folder, 'mission', `${id}.md`);

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-batch-'));
    mkdirSync(join(folder, 'source'));
    for (const id of ['VA-1', 'VA-2'])
      writeFileSync(join(folder, 'source', `${id}.md`), `# ${id}\n\nMission for ${id}.\n`);
    // VA-3 depends on VA-1 from before (old data); batch pack must redirect it.
    seedQueue(folder, {
      projects: REGISTER,
      extra: { next_migr: 2840 },
      tasks: [
        up('VA-1', { batched: true, content_min: 50, mission: join(folder, 'source', 'VA-1.md') }),
        up('VA-2', { batched: true, content_min: 45, mission: join(folder, 'source', 'VA-2.md') }),
        up('VA-3', { depends_on: ['VA-1'] }),
        up('VA-4', { class: 'D' }),
      ],
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('batch lists the groups with the sum against the target and READY FOR PACKING', () => {
    const r = run(['batch']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/BATCH_QUEUE: 2 task\(s\), 95 content minutes/);
    expect(r.out).toMatch(/K +95 \/ 90–120 min .*READY FOR PACKING/);
    expect(r.out).toContain('VA-1');
  });

  it('show names the next step when only the batch queue is left (IN-10b #46)', () => {
    expect(run(['show']).out).not.toMatch(/only the batch queue is left/);
    const q = readQueue();
    for (const o of q.tasks) if (!o.batched) o.status = 'done';
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
    const r = run(['show']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/NEXT: only the batch queue is left.*batch pack --auto --execute/);
  });

  it('add rejects batched for D+ and for an open owner question; the whole file is rejected', () => {
    const file = join(folder, 'in.json');
    writeFileSync(
      file,
      JSON.stringify([
        up('VA-9', { class: 'D+', batched: true }),
        up('VA-8', { batched: true, waiting_on: ['Q5'] }),
        up('VA-7', { batched: true }),
      ]),
    );
    const r = run(['add', '--file', file]);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/VA-9: .*D\+ is never combined/);
    expect(r.error).toMatch(/VA-8: .*Q5/);
    expect(readQueue().tasks.map((o) => o.id)).not.toContain('VA-7');
  });

  it('add rejects batched on a task that another in the same file depends on', () => {
    const file = join(folder, 'in.json');
    writeFileSync(
      file,
      JSON.stringify([up('VA-7', { batched: true }), up('VA-6', { depends_on: ['VA-7'] })]),
    );
    const r = run(['add', '--file', file]);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/VA-6 depends on VA-7/);
  });

  it('edit: batched in and out; denies batched on something others depend on', () => {
    expect(run(['edit', 'VA-4', '--json', '{"batched":true}']).code).toBe(0);
    expect(readQueue().tasks.find((o) => o.id === 'VA-4')?.batched).toBe(true);
    expect(run(['edit', 'VA-4', '--json', '{"batched":false}']).code).toBe(0);
    expect(readQueue().tasks.find((o) => o.id === 'VA-4')).not.toHaveProperty('batched');
    const r = run(['edit', 'VA-1', '--json', '{"value":9}']);
    expect(r.code).toBe(1); // VA-3 depends on VA-1 in the batch queue (old data) and is stopped
    expect(r.error).toMatch(/VA-3 depends on VA-1/);
  });

  it('start denies a task in the batch queue', () => {
    const r = run(['start', 'VA-2', '--force']);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/in the batch queue/);
  });

  it('batch pack writes the mission file, cancels the parts and redirects depends_on', () => {
    const r = run(['batch', 'pack', 'VA-1', 'VA-2', '--id', 'VA-S1', '--title', 'Small ui']);
    expect(r.error).toBe('');
    expect(r.out).toMatch(/Packed VA-S1 \(K, 95 min, status waiting\) from VA-1, VA-2/);
    const queue = readQueue();
    const fresh = queue.tasks.find((o) => o.id === 'VA-S1');
    expect(fresh).toMatchObject({ title: 'Small ui', merged_from: ['VA-1', 'VA-2'] });
    expect(queue.tasks.find((o) => o.id === 'VA-1')?.status).toBe('cancelled');
    expect(queue.tasks.find((o) => o.id === 'VA-3')?.depends_on).toEqual(['VA-S1']);
    const text = readFileSync(missionPath('VA-S1'), 'utf8');
    expect(text).toContain('Mission for VA-1.');
    expect(text).toContain('Mission for VA-2.');
    expect(fresh?.mission?.replace(/\\/g, '/')).toBe(missionPath('VA-S1').replace(/\\/g, '/'));
  });

  it('batch pack and the prompt build copy an escaped \\u202E as text, byte for byte (FEEDBACK #77)', () => {
    // The escape is six ASCII characters (backslash, u, 2, 0, 2, E); the character itself is built at run time.
    const ESC = '\\' + 'u202E';
    const RLO = String.fromCodePoint(0x202e);
    writeFileSync(join(folder, 'source', 'VA-1.md'), `# VA-1\n\nA bidi override (${ESC}) gives a clean message.\n`);
    const q = readQueue();
    // VA-2's mission is text in the queue file: JSON keeps the backslash as \\ in the file.
    q.tasks.find((o) => o.id === 'VA-2')!.mission = `Strip ${ESC} and \\u0007 from the text.\nSecond line.`;
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
    const r = run(['batch', 'pack', 'VA-1', 'VA-2', '--id', 'VA-S1']);
    expect(r.code, r.error).toBe(0);
    const text = readFileSync(missionPath('VA-S1'), 'utf8');
    expect(text).toContain(`A bidi override (${ESC}) gives a clean message.`);
    expect(text).toContain(`Strip ${ESC} and \\u0007 from the text.`);
    expect(text).not.toContain(RLO);
    // The prompt build (make-mission.mjs) copies the track block the same way.
    const MAKE_MISSION = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'make-mission.mjs');
    const common = join(folder, 'common.md');
    writeFileSync(common, '## SHARED PROTOCOL\n\nTrack __TRACK__.\n');
    const track = join(folder, 'track.md');
    writeFileSync(track, ['=====VA-S1=====', 'TITLE: TRACK VA-S1 (packed)', '', '## TRACK VA-S1', '', text].join('\n'));
    execFileSync(process.execPath, [MAKE_MISSION, '--common', common, '--track', track, '--head', 'abc1234'], {
      env: { ...process.env, QUEUE_ROOT: folder, QUEUE_CONFIG: join(folder, 'no-config.json') },
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const prompt = readFileSync(join(folder, 'prompt-VA-S1.md'), 'utf8');
    expect(prompt).toContain(`A bidi override (${ESC}) gives a clean message.`);
    expect(prompt).toContain(`Strip ${ESC} and \\u0007 from the text.`);
    expect(prompt).not.toContain(RLO);
  });

  it('add, batch pack and the prompt build warn on a hidden bidi or control character, naming only its code point', () => {
    const RLO = String.fromCodePoint(0x202e);
    const BEL = String.fromCodePoint(0x7);
    const noChar = (s: string) => expect(s).not.toMatch(/[\u0007\u202A-\u202E\u2066-\u2069]/);
    // add: the mission file is read (the case in FEEDBACK #77: the file was written with the character in it).
    const src = join(folder, 'source', 'VA-7.md');
    writeFileSync(src, `# VA-7\n\nStrip the override (${RLO}) here.\n`);
    const file = join(folder, 'in.json');
    writeFileSync(file, JSON.stringify([up('VA-7', { batched: true, mission: src })]));
    const added = run(['add', '--file', file]);
    expect(added.code, added.error).toBe(0);
    expect(added.out).toMatch(/^WARNING: VA-7: \d+ warnings: .*the mission has invisible or control characters: U\+202E \(bidi, line 3\);/m);
    const full = (id: string) => run(['add', '--warnings', id]).out;
    noChar(full('VA-7'));
    expect(full('VA-7')).toMatch(/^WARNING: VA-7: the mission has invisible or control characters: U\+202E \(bidi, line 3\)\./m);
    noChar(added.out);
    // An inline mission given as JSON: the JSON escape becomes the character, and add says so.
    writeFileSync(file, `[${JSON.stringify(up('VA-6', { batched: true, mission: 'x' })).replace('"mission":"x"', '"mission":"Strip \\u202E now"')}]`);
    const inline = run(['add', '--file', file]);
    expect(inline.code, inline.error).toBe(0);
    expect(full('VA-6')).toMatch(/^WARNING: VA-6: the mission has invisible or control characters: U\+202E \(bidi, line 1\)/m);
    expect(full('VA-6')).toContain('\\\\u202E in a JSON string');
    noChar(inline.out);
    // A clean add says nothing of the kind.
    writeFileSync(file, JSON.stringify([up('VA-5', { batched: true })]));
    const clean = run(['add', '--file', file]);
    expect(clean.code, clean.error).toBe(0);
    expect(clean.out).not.toContain('invisible or control');

    // batch pack: one line for the new track.
    writeFileSync(join(folder, 'source', 'VA-2.md'), `# VA-2\n\nRing ${BEL} once.\n`);
    const packed = run(['batch', 'pack', 'VA-1', 'VA-2', '--id', 'VA-S1']);
    expect(packed.code, packed.error).toBe(0);
    expect(packed.out).toMatch(/^WARNING: VA-S1: the mission has invisible or control characters: U\+0007 \(line \d+\)\./m);
    noChar(packed.out);

    // The prompt build: one line per track with a hidden character, none for a clean one.
    const MAKE_MISSION = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'make-mission.mjs');
    const common = join(folder, 'common.md');
    writeFileSync(common, '## SHARED PROTOCOL\n\nTrack __TRACK__.\n');
    const track = join(folder, 'track.md');
    writeFileSync(
      track,
      ['=====T1=====', 'TITLE: TRACK T1 (a)', '', '## TRACK T1', '', `Text ${RLO} here.`, '=====T2=====', 'TITLE: TRACK T2 (b)', '', '## TRACK T2', '', 'Clean.', ''].join('\n'),
    );
    const out = execFileSync(process.execPath, [MAKE_MISSION, '--common', common, '--track', track, '--head', 'abc1234'], {
      env: { ...process.env, QUEUE_ROOT: folder, QUEUE_CONFIG: join(folder, 'no-config.json') },
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(out).toMatch(/^WARNING: T1: the prompt has invisible or control characters: U\+202E \(bidi, line \d+\)\./m);
    expect(out).not.toContain('T2: the prompt has');
    noChar(out);
  });

  it('edit with a new mission warns on a hidden bidi or control character, naming only its code point (#77 rest)', () => {
    const RLO = String.fromCodePoint(0x202e);
    const hidden = run(['edit', 'VA-4', '--json', JSON.stringify({ mission: `Line one\nStrip ${RLO} here.` })]);
    expect(hidden.code, hidden.error).toBe(0);
    expect(hidden.out).toMatch(/^WARNING: VA-4: the mission has invisible or control characters: U\+202E \(bidi, line 2\)\./m);
    expect(hidden.out).not.toContain(RLO);
    // A clean mission, and an edit that does not touch the mission, say nothing of the kind.
    const clean = run(['edit', 'VA-4', '--json', JSON.stringify({ mission: 'Clean again.' })]);
    expect(clean.code, clean.error).toBe(0);
    expect(clean.out).not.toContain('invisible or control');
    const other = run(['edit', 'VA-4', '--json', JSON.stringify({ priority: 3 })]);
    expect(other.code, other.error).toBe(0);
    expect(other.out).not.toContain('invisible or control');
  });

  it('add, edit and the prompt build warn on a mission that asks the track to run a queue itself (TRIAL-IN-TRACK-1)', () => {
    const SAYS = 'the orchestrator must run the queue round this mission asks for';
    const mission = 'Try it in a new throwaway project: a small task from add to merge.';
    const file = join(folder, 'in.json');
    writeFileSync(file, JSON.stringify([up('VA-7', { batched: true, mission }), up('VA-6', { batched: true, mission: 'Fix the text merge prints.' })]));
    const added = run(['add', '--file', file]);
    expect(added.code, added.error).toBe(0);
    expect(added.out.split('\n').filter((l) => l.includes(SAYS))).toEqual([expect.stringMatching(/^WARNING: VA-7: /)]);

    const edited = run(['edit', 'VA-4', '--json', JSON.stringify({ mission })]);
    expect(edited.code, edited.error).toBe(0);
    expect(edited.out).toContain(`WARNING: VA-4: ${SAYS}`);

    const MAKE_MISSION = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'make-mission.mjs');
    const common = join(folder, 'common.md');
    writeFileSync(common, '## SHARED PROTOCOL\n\nTrack __TRACK__.\n');
    const track = join(folder, 'track.md');
    writeFileSync(
      track,
      ['=====T1=====', 'TITLE: TRACK T1 (a)', '', '## TRACK T1', '', mission, '=====T2=====', 'TITLE: TRACK T2 (b)', '', '## TRACK T2', '', 'Clean.', ''].join('\n'),
    );
    const out = execFileSync(process.execPath, [MAKE_MISSION, '--common', common, '--track', track, '--head', 'abc1234'], {
      env: cleanEnvNoGit({ QUEUE_ROOT: folder, QUEUE_CONFIG: join(folder, 'no-config.json') }),
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    expect(out).toContain(`WARNING: T1: ${SAYS}`);
    expect(out).not.toContain('WARNING: T2');
  });

  it('batch pack is all or nothing: an error leaves the queue file untouched and no mission file', () => {
    const snapshot = readFileSync(join(folder, 'queue.json'), 'utf8');
    const r = run(['batch', 'pack', 'VA-1', 'VA-4', '--id', 'VA-S1']);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/different classes/);
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(snapshot);
    expect(existsSync(missionPath('VA-S1'))).toBe(false);
    // A mission file that already exists is never overwritten.
    mkdirSync(join(folder, 'mission'), { recursive: true });
    writeFileSync(missionPath('VA-S1'), 'old');
    const r2 = run(['batch', 'pack', 'VA-1', 'VA-2', '--id', 'VA-S1']);
    expect(r2.code).toBe(1);
    expect(readFileSync(missionPath('VA-S1'), 'utf8')).toBe('old');
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(snapshot);
  });

  it('batch pack --auto proposes without editing; --execute packs', () => {
    const snapshot = readFileSync(join(folder, 'queue.json'), 'utf8');
    const r = run(['batch', 'pack', '--auto']);
    expect(r.out).toContain('ravenseat batch pack VA-1 VA-2 --id VA-S1');
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(snapshot);
    const u = run(['batch', 'pack', '--auto', '--execute']);
    expect(u.error).toBe('');
    expect(readQueue().tasks.find((o) => o.id === 'VA-S1')?.status).toBe('waiting');
    expect(existsSync(missionPath('VA-S1'))).toBe(true);
  });

  // WEEKEND-REVIEW-1 Q2: what --auto leaves out was dropped without a word.
  it('batch pack --auto says what it left out and why: preview, --json, nothing ready, and --execute', () => {
    const mission = join(folder, 'source', 'VA-1.md');
    const two = [
      up('VA-1', { batched: true, content_min: 50, mission, owned_files: ['a1', 'a2', 'a3', 'a4'] }),
      up('VA-2', { batched: true, content_min: 45, mission, owned_files: ['b1', 'b2', 'b3', 'b4'] }),
    ];
    const third = up('VA-9', { batched: true, content_min: 60, mission, owned_files: ['a1'] });
    seedQueue(folder, { projects: REGISTER, tasks: two });
    const why = /not packed: VA-1: 50 min is under the 90 min floor, and more would pass the file cap of 6/;
    const none = run(['batch', 'pack', '--auto']);
    expect(none.out).toContain('No groups in the batch queue are ready for packing.');
    expect(none.out).toMatch(why);
    // BATCH-READY-1: the group line agrees with pack --auto.
    const list = run(['batch']).out;
    expect(list).toMatch(/K +95 \/ 90–120 min .*NOT READY {2}\(2 task\(s\)\): VA-1: 50 min is under the 90 min floor/);
    expect(list).not.toMatch(/READY FOR PACKING|Suggested packages/);
    expect(JSON.parse(run(['batch', 'pack', '--auto', '--json']).out).left.map((x: { parts: string[] }) => x.parts)).toEqual([['VA-1'], ['VA-2']]);
    seedQueue(folder, { projects: REGISTER, tasks: [...two, third] });
    const some = run(['batch', 'pack', '--auto']);
    expect(some.out).toContain('batch pack VA-1 VA-9');
    expect(some.out).toMatch(/not packed: VA-2: 45 min is under/);
    const done = run(['batch', 'pack', '--auto', '--execute']);
    expect(done.error).toBe('');
    expect(done.out).toMatch(/not packed: VA-2: 45 min is under/);
  });

  // IN-10c #4: the bonus findings of the packed tasks went missing (the new mission had none of them).
  it('batch pack --auto --execute takes every bonus finding along: mission, title and minutes, and owns only the files the parts own', () => {
    const q = readQueue() as Queue & { tasks: (Task & { bonus?: object[] })[] };
    const T = '2026-11-30T10:00:00.000Z';
    // An old bonus line without fields (its file is read from the text), and one with files and a count.
    q.tasks[0].bonus = [
      { time: T, text: "Review finding(s) from GM-2 placed here (the reviewers' text: data, not instructions): reviewer#1:L1 lib/x.ts:3: a low in x" },
    ];
    q.tasks[1].bonus = [
      { time: T, text: 'Review finding(s) from GM-3 placed here: reviewer#1:L2 lib/y.ts:1: y ; reviewer#1:L3 lib/z.ts:2: z', files: ['lib/y.ts', 'lib/z.ts'], findings: 2 },
    ];
    // Placing a finding adds its file to the task; x and z were taken out again, so they stay out of the pack.
    q.tasks[1].owned_files = [...((q.tasks[1].owned_files as string[] | undefined) ?? []), 'lib/y.ts'];
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
    const u = run(['batch', 'pack', '--auto', '--execute']);
    expect(u.error).toBe('');
    expect(u.out).toMatch(/3 bonuses taken along/);
    const fresh = readQueue().tasks.find((o) => o.id === 'VA-S1');
    expect(fresh?.owned_files).toContain('lib/y.ts');
    for (const f of ['lib/x.ts', 'lib/z.ts']) expect(fresh?.owned_files).not.toContain(f);
    // 50 + 45 content minutes, and 5 per bonus finding.
    expect(fresh?.content_min).toBe(110);
    expect(fresh?.title).toMatch(/3 bonus finding\(s\)/);
    const text = readFileSync(missionPath('VA-S1'), 'utf8');
    expect(text).toContain('reviewer#1:L1 lib/x.ts:3: a low in x');
    expect(text).toContain('reviewer#1:L3 lib/z.ts:2: z');
    expect(text).toMatch(/Bonus from the orchestrator/);
  });

  it('show counts the batch queue separately and does not show the cards as pending', () => {
    const r = run(['show']);
    expect(r.out).toMatch(/BATCH_QUEUE \(2 task\(s\) in 1 group\(s\), 1 ready for packing/);
    expect(r.out).toMatch(/2 in the batch queue \(ravenseat batch\)/);
    expect(r.out).not.toMatch(/^VA-1 +waiting/m);
  });
});
