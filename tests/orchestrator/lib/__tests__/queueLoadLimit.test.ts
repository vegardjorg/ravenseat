// =============================================================
// queueLoadLimit.test.ts: the load guard in the work queue (lib/queueLogic.js + queue.mjs).
//
// When many tracks run at once, gates can go red from lack of memory and timeouts, not from code errors. With
// `limits.minFreeMemoryPct` (or loadGuard.minFreeMemoryPct in queue.config.json) set, `next`, `start` and `fill` refuse
// new starts (exit 7) while free memory is below the limit. `show` shows the reason. `start --force` and
// `fill --over-load` override. Default: off (null), so nothing changes without the owner's yes.
// The tests lock the rules where they are enforced: the pure functions in queueLogic, and queue.mjs against a copy of
// the queue in a temporary folder (QUEUE_FOLDER) with the measurement replaced by QUEUE_LOAD.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Task = {
  id: string;
  title?: string;
  domain: string;
  class: 'K' | 'D' | 'D+' | 'U';
  status: string;
  mission?: string;
};
type Queue = {
  tasks: Task[];
  limits?: Record<string, number | boolean | string | null>;
  next_migr?: number;
};
type Load = { freeMemoryPct: number | null } | null;

/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  loadGuard: (
    queue: Queue,
    load: Load,
  ) => { active: boolean; stop: boolean; reasons?: string[]; summary?: string; message?: string };
  minFreeMemoryFor: (queue: Queue) => number | null;
  idleFloorFor: () => number | null;
  loadSlotsFor: (queue: Queue, load: Load) => { limited: boolean; newSlots: number };
  startGuard: (
    queue: Queue,
    dailyUsage?: number,
    option?: { force?: boolean; load?: Load },
  ) => { code: number; stop: string; message: string } | null;
  state: (
    queue: Queue,
    dailyUsage?: number,
    option?: { load?: Load },
  ) => { canStart: number; stop?: string; load?: string; blocked: { blockers: string[] }[] };
  parseLimit: (name: string, raw: string) => { val: unknown } | { error: string };
};
/* eslint-enable @typescript-eslint/no-require-imports */

const task = (id: string): Task => ({
  id,
  title: id,
  domain: 'client',
  class: 'K',
  status: 'waiting',
  mission: 'x',
});
const queueWith = (limits: Record<string, number | null> = {}): Queue => ({
  tasks: [task('A')],
  limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5, ...limits },
});
/** The same queue with one track already running (IN-14: the guard only lets one through when none runs). */
const queueRunning = (limits: Record<string, number | null> = {}): Queue => {
  const q = queueWith(limits);
  q.tasks.push({ ...task('R'), status: 'running' });
  return q;
};

describe('loadGuard', () => {
  it('default 10 (off on macOS): little memory stops, 10 % or more does not', () => {
    if (process.platform === 'darwin') {
      expect(L.minFreeMemoryFor(queueWith())).toBeNull();
      return;
    }
    expect(L.minFreeMemoryFor(queueWith())).toBe(10);
    expect(L.loadGuard(queueWith(), { freeMemoryPct: 1 }).stop).toBe(true);
    expect(L.loadGuard(queueWith(), { freeMemoryPct: 10 }).stop).toBe(false);
  });

  it('free memory below the limit stops; equal to the limit does not', () => {
    const queue = queueRunning({ minFreeMemoryPct: 15 });
    const low = L.loadGuard(queue, { freeMemoryPct: 9.44 });
    expect(low.stop).toBe(true);
    expect(low.message).toContain('THE MACHINE IS FULL');
    expect(low.summary).toContain('free memory 9.4 %');
    expect(L.loadGuard(queue, { freeMemoryPct: 15 }).stop).toBe(false);
  });

  // IN-14 (#51): with no track running, the guard lets one through unless free memory is below the idle floor
  // (loadGuard.idleFloorFreeMemoryPct, default 5).
  it('8 % free and none running gives one slot, and the note says why (#51)', () => {
    const queue = queueWith({ minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 15 }); // the ramp is off by default on macOS
    const load = { freeMemoryPct: 8 };
    const g = L.loadGuard(queue, load) as { stop: boolean; note?: string };
    expect(g.stop).toBe(false);
    expect(g.note).toContain('no track is running, so one may start');
    expect(L.startGuard(queue, 0, { load })).toBeNull();
    expect(L.loadSlotsFor(queue, load).newSlots).toBe(1);
    expect(L.state(queue, 0, { load }).canStart).toBe(1);
  });

  it('8 % free with one running gives none (#51)', () => {
    const queue = queueRunning({ minFreeMemoryPct: 10 });
    const load = { freeMemoryPct: 8 };
    expect(L.loadGuard(queue, load).stop).toBe(true);
    expect(L.startGuard(queue, 0, { load })?.code).toBe(7);
    expect(L.state(queue, 0, { load }).canStart).toBe(0);
  });

  it('below the idle floor nothing starts, also with none running (#51)', () => {
    const queue = queueWith({ minFreeMemoryPct: 10 });
    expect(L.idleFloorFor()).toBe(5);
    expect(L.loadGuard(queue, { freeMemoryPct: 4.9 }).stop).toBe(true);
    expect(L.loadGuard(queue, { freeMemoryPct: 5 }).stop).toBe(false);
  });

  it('the full message says it is "now", not capacity, and that other programs use the memory (#17)', () => {
    // 3.7 %: below the idle floor (5 %), so the guard stops with no track running (IN-14).
    const low = L.loadGuard(queueWith({ minFreeMemoryPct: 15 }), { freeMemoryPct: 3.7 });
    expect(low.message).toContain('THE MACHINE IS FULL now: free memory 3.7 % (below 15 %)');
    expect(low.message).toContain('\n  Now (what free memory allows at this moment), not capacity: other programs use the memory.\n');
    expect(low.message).toContain('\n  Setting: minFreeMemoryPct (ravenseat limit minFreeMemoryPct <percent|off>).');
  });

  it('an unknown measurement (null) or no measurement never stops', () => {
    const queue = queueWith({ minFreeMemoryPct: 15 });
    expect(L.loadGuard(queue, { freeMemoryPct: null }).stop).toBe(false);
    expect(L.loadGuard(queue, null).stop).toBe(false);
  });

  it('"off" in the queue (null) wins over a value from the config', () => {
    expect(L.minFreeMemoryFor(queueWith({ minFreeMemoryPct: null }))).toBeNull();
  });

  it('startGuard gives exit 7; --force overrides; state shows the reason as a blocker', () => {
    const queue = queueWith({ minFreeMemoryPct: 15 });
    const load = { freeMemoryPct: 3 };
    const v = L.startGuard(queue, 0, { load });
    expect(v?.code).toBe(7);
    expect(v?.stop).toBe('load');
    expect(L.startGuard(queue, 0, { load, force: true })).toBeNull();
    const t = L.state(queue, 0, { load });
    expect(t.canStart).toBe(0);
    expect(t.stop).toBe('load');
    expect(t.blocked[0].blockers[0]).toContain('the machine is full');
  });

  it('parseLimit: integer, "off"/0 = null, at most 100', () => {
    expect(L.parseLimit('minFreeMemoryPct', '15')).toEqual({ val: 15 });
    expect(L.parseLimit('minFreeMemoryPct', 'off')).toEqual({ val: null });
    expect(L.parseLimit('minFreeMemoryPct', '0')).toEqual({ val: null });
    expect('error' in L.parseLimit('minFreeMemoryPct', '101')).toBe(true);
    expect('error' in L.parseLimit('minFreeMemoryPct', 'x')).toBe(true);
  });
});

describe('queue.mjs: the load guard', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder: string;

  function run(args: string[], load: string): { code: number | null; out: string; error: string } {
    const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], {
      env: {
        ...process.env,
        QUEUE_FOLDER: folder,
        QUEUE_GIT: folder,
        QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
        QUEUE_LOAD: load,
      },
      encoding: 'utf8',
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  }
  const readQueue = (): Queue => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-load-'));
    const { tasks, limits } = queueWith();
    seedQueue(folder, { tasks, limits, extra: { next_migr: 100 } });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('default: next proposes with enough memory, and "limit off" turns the guard off', () => {
    const r = run(['next'], 'free=50');
    expect(r.code).toBe(0);
    expect(r.out).toContain('A');
    expect(run(['limit', 'minFreeMemoryPct', 'off'], 'free=50').code).toBe(0);
    const off = run(['next'], 'free=1');
    expect(off.code).toBe(0);
    expect(off.out).toContain('A');
  });

  it('limit <key> <value> prints the change first, also when the machine is full (finding #21)', () => {
    expect(run(['limit', 'minFreeMemoryPct', '15'], 'free=50').out.split('\n')[0]).toMatch(/^minFreeMemoryPct: (\d+|off) -> 15$/);
    const r = run(['limit', 'maxConcurrent', '3'], 'free=4');
    expect(r.code).toBe(0);
    expect(r.out.split('\n')[0]).toMatch(/^maxConcurrent: \d+ -> 3$/);
    expect(run(['limit', 'maxConcurrent', '3'], 'free=50').out.split('\n')[0]).toBe('maxConcurrent: 3 (unchanged)');
  });

  // LIM-1 (stops 09.12, S3): maxReview was set to 4 while 6 tracks were in review, and fill stopped until the owner
  // raised it again. A slot limit below what is in use now is refused with the numbers and the confirm command.
  describe('a slot limit below what is in use now (LIM-1)', () => {
    const withTasks = (extra: Task[], limits: Record<string, number | null> = {}) =>
      writeFileSync(
        join(folder, 'queue.json'),
        JSON.stringify({ ...queueWith(limits), tasks: [task('A'), ...extra], next_migr: 100 }),
      );
    const inReview = (n: number): Task[] =>
      Array.from({ length: n }, (_, i) => ({ ...task(`V${i + 1}`), status: 'review' }));
    const running = (n: number, extra: Partial<Task> = {}): Task[] =>
      Array.from({ length: n }, (_, i) => ({ ...task(`R${i + 1}`), status: 'running', ...extra }));

    it('maxReview below the tracks in review is refused with the numbers and the confirm command', () => {
      withTasks(inReview(6), { maxConcurrent: 8, maxReview: 8 });
      const r = run(['limit', 'maxReview', '4'], 'free=50');
      expect(r.code).not.toBe(0);
      expect(r.error).toContain('maxReview 4 is below what is in use now: 6 in review');
      expect(r.error).toContain('limit maxReview 4 --below-use');
      expect(readQueue().limits?.maxReview).toBe(8);
    });

    it('--below-use sets it on purpose', () => {
      withTasks(inReview(6), { maxConcurrent: 8, maxReview: 8 });
      const r = run(['limit', 'maxReview', '4', '--below-use'], 'free=50');
      expect(r.code).toBe(0);
      expect(r.out.split('\n')[0]).toBe('maxReview: 8 -> 4');
      expect(readQueue().limits?.maxReview).toBe(4);
    });

    it('at or above current use works as before, and "off" is never refused', () => {
      withTasks(inReview(6), { maxConcurrent: 8, maxReview: 8 });
      expect(run(['limit', 'maxReview', '6'], 'free=50').code).toBe(0);
      expect(readQueue().limits?.maxReview).toBe(6);
      expect(run(['limit', 'maxReview', '7'], 'free=50').code).toBe(0);
      expect(run(['limit', 'maxReview', 'off'], 'free=50').code).toBe(0);
      expect(readQueue().limits?.maxReview).toBeNull();
    });

    it('maxConcurrent, maxDPlus and maxPerDomain count the running agents and the busiest domain', () => {
      withTasks([...running(2, { class: 'D+' }), ...running(1, { domain: 'server' })].map((o, i) => ({ ...o, id: `R${i}` })));
      const c = run(['limit', 'maxConcurrent', '2'], 'free=50');
      expect(c.code).not.toBe(0);
      expect(c.error).toContain('maxConcurrent 2 is below what is in use now: 3 running');
      expect(c.error).toContain('limit maxConcurrent 2 --below-use');
      const d = run(['limit', 'maxDPlus', '1'], 'free=50');
      expect(d.code).not.toBe(0);
      expect(d.error).toContain('maxDPlus 1 is below what is in use now: 2 D+ running');
      const p = run(['limit', 'maxPerDomain', '1'], 'free=50');
      expect(p.code).not.toBe(0);
      expect(p.error).toContain('maxPerDomain 1 is below what is in use now: 2 in domain client');
      expect(readQueue().limits).toMatchObject({ maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7 });
      expect(run(['limit', 'maxConcurrent', '3'], 'free=50').code).toBe(0);
      expect(run(['limit', 'maxDPlus', '2'], 'free=50').code).toBe(0);
      expect(run(['limit', 'maxPerDomain', '2'], 'free=50').code).toBe(0);
      expect(run(['limit', 'maxPerDomain', '1', '--below-use'], 'free=50').code).toBe(0);
      expect(readQueue().limits?.maxPerDomain).toBe(1);
    });
  });

  it('limit shows and sets allSlotsFreeMemoryPct, and the queue value moves the slot ramp (finding #40)', () => {
    expect(run(['limit'], 'free=50').out).toMatch(/allSlotsFreeMemoryPct +(\d+|off)/);
    expect(run(['limit', 'allSlotsFreeMemoryPct', '20'], 'free=50').out.split('\n')[0]).toMatch(/^allSlotsFreeMemoryPct: (\d+|off) -> 20$/);
    expect(readQueue().limits?.allSlotsFreeMemoryPct).toBe(20); // not 15, the default since LG-1
    expect(run(['limit'], 'free=50').out).toMatch(/allSlotsFreeMemoryPct +20/);
    expect(run(['limit', 'allSlotsFreeMemoryPct', '101'], 'free=50').code).not.toBe(0);
    // At 16 % free with all slots from 15 %, every slot is open.
    const q = queueWith({ minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 15 });
    expect(L.loadSlotsFor(q, { freeMemoryPct: 16 }).limited).toBe(false);
    expect(L.loadSlotsFor(queueWith({ minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 40 }), { freeMemoryPct: 16 }).limited).toBe(true);
  });

  it('none running at 8 % free: next proposes one and says why (#51)', () => {
    expect(run(['limit', 'minFreeMemoryPct', '10'], 'free=50').code).toBe(0);
    const next = run(['next'], 'free=8');
    expect(next.code).toBe(0);
    expect(next.out).toContain('A');
    expect(next.out).toContain('no track is running, so one may start');
    expect(run(['next'], 'free=2').code).toBe(7);
  });

  it('the full message points to the one command that starts a task and writes its prompt (#52)', () => {
    expect(run(['limit', 'minFreeMemoryPct', '10'], 'free=50').code).toBe(0);
    const full = run(['next'], 'free=2');
    expect(full.code).toBe(7);
    expect(full.error).toContain('ravenseat start <id> --force --scratchpad <dir> (writes the prompt and agent line)');
  });

  it('on: next and start give exit 7, show shows the reason, start --force starts', () => {
    expect(run(['limit', 'minFreeMemoryPct', '15'], 'free=50').code).toBe(0);
    expect(readQueue().limits?.minFreeMemoryPct).toBe(15);
    const next = run(['next'], 'free=4');
    expect(next.code).toBe(7);
    expect(next.error).toContain('THE MACHINE IS FULL');
    expect(run(['start', 'A'], 'free=4').code).toBe(7);
    expect(readQueue().tasks[0].status).toBe('waiting');
    const show = run(['show'], 'free=4');
    expect(show.code).toBe(0);
    expect(show.out).toContain('THE MACHINE IS FULL');
    expect(run(['limit'], 'free=4').out).toMatch(/minFreeMemoryPct +15/);
    expect(run(['next'], 'free=40').code).toBe(0);
    expect(run(['start', 'A', '--force'], 'free=4').code).toBe(0);
    expect(readQueue().tasks[0].status).toBe('running');
  });
});
