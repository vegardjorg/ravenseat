// =============================================================
// seedQueue.ts: build a test's start queue by file, so the test spawns only the command it tests (SEED-QUEUE-1).
//
// Why (plans/test-suite-refactor-audit-2026-12-10.md 5.2 point 3, J3): many end-to-end tests spawned `ravenseat init`
// and `ravenseat add` several times only to get a start state, and others hand-wrote raw queue JSON that no check held
// to what the CLI writes. seedQueue(dir, spec) does what init and add do to the queue file, in-process:
// - the empty queue is the one `init` writes (cli/tasks.mjs cmdInit): created, three limits, resolved, the
//   mode's project ("example" EX- in full, "tasks" T- in lite) and no tasks;
// - each task goes through the same steps as `add` (cli/tasks.mjs cmdAdd): lite defaults in lite mode, validate()
//   (lib/logic/validate.js) against the tasks before it and the project register, the cycle check, then the stored
//   defaults (value, content_min, the empty lists), status (statusAtAdd unless the spec sets one), added_at and the
//   client/model normalizing. A task validate refuses throws, so a test can never seed a queue the CLI would refuse.
// A status the spec sets is kept (validate still refuses an unknown one): that is the test's start state, past what add
// writes, and nothing of the step that reaches it is done (no started, branch or attempts for `running`, no merge for
// `done`). A test that reads those fields sets them in the spec too (example-RV15).
// What it does not do: the add guards that need the CLI's context (the small-task guard, the batch queue, a track's
// proposal rules, owned_files globs, moving a long mission to a file). A test of those runs `add` itself.
// A new default in add must be copied here by hand (the CLI contract test was removed in TC-1b).
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
/* eslint-disable @typescript-eslint/no-explicit-any */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as any;
const LB = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js') as any;
const LM = require('../../../../plugin/scripts/orchestrator/lib/liteMode.js') as any;
const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks.js') as any;
const TF = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js') as any;
const MR = require('../../../../plugin/scripts/orchestrator/lib/modelRouting.js') as any;

export type SeedTask = Record<string, any> & { id?: string; title?: string };

export type SeedSpec = {
  /** The mode the queue is built for: picks init's project and, in lite, add's lite defaults. Default 'full'. */
  mode?: 'full' | 'lite';
  /** Tasks in add order; each is validated against the ones before it. */
  tasks?: SeedTask[];
  /** Replaces init's project register (validate then checks each task's explicit project against it). */
  projects?: Record<string, unknown>;
  /** Merged over init's limits. */
  limits?: Record<string, unknown>;
  /** Other top-level queue fields (question, resolved, archived, ...), set before the tasks are added. */
  extra?: Record<string, unknown>;
  /** The config startChecks reads (planChecks.sizeNotSet); default: every check on, as in a fresh install. */
  config?: Record<string, unknown>;
  /** The time stamp for created, changed and added_at; default now. */
  now?: string;
  /**
   * State no add writes and validate refuses at add (an auto park with a reserved `parked.by`, attempts), set on the
   * built queue after every task passed add's checks and before the file is written. Named here, so the test says so.
   */
  after?(queue: Record<string, any>): void;
};

/** The empty queue `ravenseat init` writes for a mode (cli/tasks.mjs cmdInit, without the migration block). */
export function initQueue(mode: 'full' | 'lite' = 'full', now = new Date().toISOString()): Record<string, any> {
  return {
    created: now,
    // init writes these three from NEW_QUEUE_LIMITS (a new queue starts at 3 slots); the rest of DEFAULT_LIMITS is read
    // as the default when missing (lib/logic/guards.js).
    limits: {
      maxConcurrent: LB.NEW_QUEUE_LIMITS.maxConcurrent,
      maxDPlus: LB.NEW_QUEUE_LIMITS.maxDPlus,
      maxPerDomain: LB.NEW_QUEUE_LIMITS.maxPerDomain,
    },
    resolved: [],
    projects:
      mode === 'lite'
        ? { [LM.LITE_PROJECT.id]: { title: LM.LITE_PROJECT.title, prefixes: [LM.LITE_PROJECT.prefix] } }
        : { example: { title: 'Example', prefixes: ['EX-'] } },
    tasks: [],
  };
}

/** One task as `add` stores it, added to `queue.tasks`. Throws with the task id and validate's errors when refused. */
export function addSeedTask(queue: Record<string, any>, task: SeedTask, opts: { mode?: 'full' | 'lite'; config?: Record<string, unknown>; now?: string } = {}) {
  let n: SeedTask = JSON.parse(JSON.stringify(task));
  delete n.attempts;
  if (opts.mode === 'lite') n = LM.liteDefaults([n], queue).tasks[0];
  const errors: string[] = L.validate(n, queue.tasks, queue.projects);
  if (!errors.length) errors.push(...L.cycleError({ status: 'waiting', ...n }, [...queue.tasks, { status: 'waiting', ...n }]));
  if (errors.length) throw new Error(`seedQueue: ${n.id ?? '(without id)'} would be refused by add: ${errors.join('; ')}`);
  // A set status is the test's start state, kept as given (see the header): add itself writes only statusAtAdd's.
  const status = n.status ?? L.statusAtAdd(n, queue.tasks, { approved: false });
  const stored: SeedTask = {
    value: 5,
    content_min: SC.setup(opts.config ?? {}).sizeNotSet && SC.sizeNotSet(n) ? null : 30,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    owner_db: [],
    shared_patch: [],
    ...n,
    status,
    added_at: n.added_at ?? opts.now ?? new Date().toISOString(),
  };
  TF.normalizeClient(stored);
  MR.normalizeModelAndEffort(stored);
  queue.tasks.push(stored);
  return stored;
}

/** The queue for `spec`, built in memory (no file). */
export function buildQueue(spec: SeedSpec = {}): Record<string, any> {
  const mode = spec.mode ?? 'full';
  const now = spec.now ?? new Date().toISOString();
  const queue = initQueue(mode, now);
  if (spec.projects) queue.projects = JSON.parse(JSON.stringify(spec.projects));
  if (spec.limits) queue.limits = { ...queue.limits, ...spec.limits };
  if (spec.extra) Object.assign(queue, JSON.parse(JSON.stringify(spec.extra)));
  for (const t of spec.tasks ?? []) addSeedTask(queue, t, { mode, config: spec.config, now });
  spec.after?.(queue);
  queue.changed = now;
  return queue;
}

/**
 * Writes `<dir>/queue.json` for `spec` (the data folder, QUEUE_FOLDER) the way the CLI formats it, and returns the file
 * and the queue. Creates `dir`. Overwrites an existing queue.json: a test seeds before it runs the command under test.
 */
export function seedQueue(dir: string, spec: SeedSpec = {}): { file: string; queue: Record<string, any> } {
  const queue = buildQueue(spec);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'queue.json');
  fs.writeFileSync(file, `${JSON.stringify(queue, null, 2)}\n`);
  return { file, queue };
}
