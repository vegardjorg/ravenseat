// =============================================================
// batchSafePack.test.ts: BATCH-SAFE-PACK-1, four holes in the batch merge closed before it is turned on again.
//   1. the pulse's automatic batch leaves out a task whose receive still runs (cli/pulse/collect.mjs, lib/batchMerge.js);
//   2. the batch run file (auto-batch.json) is changed under the store lock, and a lock that is not free costs the row only;
//   3. merge --batch-stop reads the batch locks again once it holds the merge lock;
//   and a receive that starts before the batch lands keeps only its own task out.
// Temp folders with injected processes: no process is started or ended here. Criterion 4 (the gate set after the size
// limit), a real receive claim and two real writers at once are in batchQuick.test.ts.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');

const BASE = '1'.repeat(40);
const TIP = 'a'.repeat(40);
const NOW = Date.parse('2026-12-22T03:00:00.000Z');
const RECEIVING = 'its receive is still running (pid 7)';

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const tempFolder = () => {
  const f = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batchsafe-'));
  temporary.push(f);
  return f;
};

type Fact = { id: string; task: object; tip: string; gate: null; blockCode: null; receiving?: string | null };
type Collect = {
  beginPulseRound: (x: { git: (args: string[]) => string | null }) => void;
  endPulseRound: () => void;
  autoReady: (queue: object, found: object[], x: object) => string[];
  autoReadyFacts: (queue: object, found: object[], x: object) => Fact[];
};
type Checks = {
  landingStops: (landed: object[], x: object) => { id: string; reason: string }[];
  landingStopLines: (x: object) => string[];
};

describe('criterion 1: the automatic batch takes no task whose receive is still running', () => {
  let C: Collect;
  beforeAll(async () => {
    C = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs')) as unknown as Collect;
  });
  const ids = ['A', 'B', 'C', 'D'];
  const queue = { tasks: ids.map((id) => ({ id, status: 'review', class: 'K', branch: `queue/${id}`, delivered: '2026-12-22T01:00:00.000Z', gate_check: { ok: true, tip: TIP } })) };
  // Every branch is at TIP: the round's git reader is handed in.
  beforeAll(() => C.beginPulseRound({ git: (args) => (args[0] === 'rev-parse' ? `${TIP}\n` : null) }));
  afterAll(() => C.endPulseRound());
  const x = { entries: () => [], receiving:(id: string) => (id === 'B' ? RECEIVING : null) };

  it('the pulse counts and starts the others only, and names the reason for the one left out', () => {
    expect(C.autoReady(queue, [], x)).toEqual(['A', 'C', 'D']);
    const { facts, left } = BM.autoReviewed(C.autoReadyFacts(queue, [], x));
    expect(facts.map((c: Fact) => c.id)).toEqual(['A', 'C', 'D']);
    expect(left).toEqual([{ id: 'B', tip: TIP, reason: RECEIVING }]);
  });

  it('a receive that starts after the pulse chose the set does not refuse the whole run: merge --batch leaves that task out', () => {
    const run = (list: string[], memory: object = {}) =>
      BM.autoRunRefusal({
        ids: list, threshold: 3, known: ids, memory: { key: BM.autoKey(list, BASE), ...memory }, base: BASE,
        ...BM.autoRunFacts(C.autoReadyFacts(queue, [], x), 'safe'),
      });
    expect(run(ids)).toBeNull();
    // A merge of one has no others to go on with.
    expect(run(['B'], { one: true })).toBe(`B no longer passes the auto merge guards: ${RECEIVING}`);
    expect(run(['A'], { one: true })).toBeNull();
  });
});

describe('criterion 2: the batch run file is changed under the store lock', () => {
  const tracker = (folder: string, x: object = {}) => BM.batchRunTracker(folder, { base: BASE, kind: 'quick', pid: 101, now: () => NOW, ...x });

  it('failure path: the lock is not free in time: no row, one line for the whole run, and it never hangs', () => {
    const folder = tempFolder();
    BM.writeAutoMemory(folder, { key: 'k@1', ids: ['A'] });
    const before = fs.readFileSync(path.join(folder, 'auto-batch.json'), 'utf8');
    const lock = path.join(folder, '.storeLock');
    // A live holder that is not this process's own store hold (which would be re-entrant).
    const got = QL.acquire(lock, { waitMs: 0 });
    expect(got.ok).toBe(true);
    const said: string[] = [];
    const t = tracker(folder, { waitMs: 60, say: (l: string) => said.push(l) });
    // Each call comes back while the lock is still held: the wait has an end.
    expect(t.begin(['A', 'B'])).toBe(false);
    expect(t.gateStarts()).toBe(false);
    expect(t.end({ landed: [] })).toBe(false);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^BATCH ROW NOT SAVED: .*auto-batch\.json.*The batch goes on without it\.$/);
    expect(fs.readFileSync(path.join(folder, 'auto-batch.json'), 'utf8')).toBe(before);
    // The pulse's own write waits for the same lock, and says it was not written.
    expect(BM.writeAutoMemory(folder, { key: 'k@2' }, { waitMs: 60 })).toBe(false);
    QL.release(lock, got.me);
    expect(t.begin(['A', 'B'])).toBe(true);
    expect(BM.readAutoMemory(folder)).toMatchObject({ key: 'k@1', runs: [{ ids: ['A', 'B'] }] });
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('cicd-RV127: a start taken back keeps the rows written since it was read, and leaves another start alone', () => {
    const folder = tempFolder();
    const row = (id: string) => ({ base: '1', ids: [id], end: 'red', kind: 'quick', pid: 5, started: `t-${id}` });
    // What the pulse read before its start still has the old row; a batch run then wrote its own.
    const before = { key: 'k@0', ids: ['Z'], runs: [row('old')] };
    BM.writeAutoMemory(folder, { key: 'k@1', ids: ['A'], runs: [row('new')] });
    expect(BM.writeAutoMemory(folder, before, { takesBack: 'k@1' })).toBe(true);
    expect(BM.readAutoMemory(folder)).toEqual({ key: 'k@0', ids: ['Z'], runs: [row('new')] });
    // The key is no longer the one given back: another start owns the memory, nothing is written.
    expect(BM.writeAutoMemory(folder, {}, { takesBack: 'k@1' })).toBe(true);
    expect(BM.readAutoMemory(folder).key).toBe('k@0');
    expect(BM.writeAutoMemory(folder, {}, { takesBack: 'k@0' })).toBe(true);
    expect(BM.readAutoMemory(folder)).toEqual({ runs: [row('new')] });
  });

  it('cicd-RV127: a start that cannot be taken back is said, never "the next pulse tries again"', () => {
    const folder = tempFolder();
    BM.writeAutoMemory(folder, { key: 'k@1', ids: ['A'] });
    const lock = path.join(folder, '.storeLock');
    const got = QL.acquire(lock, { waitMs: 0 });
    expect(got.ok).toBe(true);
    const given = BM.writeAutoMemory(folder, {}, { takesBack: 'k@1', waitMs: 60 });
    QL.release(lock, got.me);
    expect(given).toBe(false);
    expect(BM.readAutoMemory(folder).key).toBe('k@1');
    expect(BM.againText(given, 'the next pulse tries again')).toMatch(/could not be taken back in auto-batch\.json/);
    expect(BM.againText(true, 'the next pulse tries again')).toBe('the next pulse tries again');
  });
});

describe('criterion 3: merge --batch-stop reads the locks again under the merge lock', () => {
  const at = new Date(NOW).toISOString();
  /** A batch run by the pulse (pid 11); `between` is what happens while the stop waits for the merge lock. */
  const stopWith = (between: (w: { put: (name: string, pid: number) => void; drop: (name: string) => void; table: Map<number, number> }) => void) => {
    const folder = tempFolder();
    const table = new Map([[11, NOW - 5000], [12, NOW - 4000]]);
    const put = (name: string, pid: number) => fs.writeFileSync(path.join(folder, name), JSON.stringify({ pid, at, started: at, key: BM.autoKey(['A', 'B'], BASE) }));
    const drop = (name: string) => fs.rmSync(path.join(folder, name));
    put('auto-batch.lock', 11);
    const killed: number[] = [];
    let released = 0;
    const r = BM.stopBatch({
      folder, now: NOW, cli: 'rs', base: 'main', goneMs: 0, pause: () => {}, readState: () => null,
      takeMerge: () => {
        between({ put, drop, table });
        return { release: () => { released++; } };
      },
      startTimeOf: (pid: number) => table.get(pid) ?? NaN,
      identity: { isAlive: (pid: number) => table.has(pid), uptime: 10_000_000, zombie: null, startTimeOf: () => NaN },
      kill: (pid: number, { stillOurs }: { stillOurs: () => boolean }) => {
        if (!stillOurs()) return;
        killed.push(pid);
        table.delete(pid);
      },
    });
    const left = ['auto-batch.lock', BM.BATCH_RUN_LOCK].filter((f) => fs.existsSync(path.join(folder, f)));
    return { ...r, text: r.lines.join('\n'), killed, left, released };
  };

  it('a batch lock taken in between is seen: that process is ended too and no lock is left', () => {
    const r = stopWith(({ put }) => put(BM.BATCH_RUN_LOCK, 12));
    expect(r.killed).toEqual([11, 12]);
    expect(r).toMatchObject({ code: 0, left: [], released: 1 });
    expect(r.text).toMatch(/STOPPED the batch \(pid 11, 12\)/);
  });

  it('a batch that ended in between is not said to be stopped', () => {
    const r = stopWith(({ drop, table }) => {
      drop('auto-batch.lock');
      table.delete(11);
    });
    expect(r).toMatchObject({ code: 0, killed: [], left: [], released: 1 });
    expect(r.text).toMatch(/ended by itself/);
    expect(r.text).not.toMatch(/STOPPED/);
  });

  it('one that came in between with a start time that cannot be read stops the stop: nothing is ended', () => {
    const r = stopWith(({ put, table }) => {
      put(BM.BATCH_RUN_LOCK, 12);
      table.set(12, NaN);
    });
    expect(r).toMatchObject({ code: 1, killed: [], left: ['auto-batch.lock', BM.BATCH_RUN_LOCK], released: 1 });
    expect(r.text).toMatch(/^NOT STOPPED: the start time of pid 12/);
  });
});

describe('batch pack owns what its parts own', () => {
  it('a file taken out of a part stays out, although a finding placed in the part names it', () => {
    const { batchPack } = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js');
    const part = (id: string, x: object = {}) => ({ id, title: id, class: 'K', domain: 'ci', status: 'waiting', mission: 'm', value: 5, content_min: 30, depends_on: [], waiting_on: [], owned_files: [`src/${id}.js`], ...x });
    const bonus = [{ time: '2026-12-22T00:00:00.000Z', text: 'Review finding(s) from Z placed here: reviewer#1:L1 src/out.js:3: a low', files: ['src/out.js'], findings: 1 }];
    const r = batchPack({ tasks: [part('A', { bonus }), part('B')], resolved: [] }, ['A', 'B'], { newId: 'P-1', mission: 'm' });
    expect(r.error).toEqual([]);
    expect(r.new.owned_files).toEqual(['src/A.js', 'src/B.js']);
    expect(r.bonuses).toBe(1);
  });

  it('the file cap counts owned files only: files a placed finding names do not keep two tasks apart', () => {
    const { batchSuggestion } = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js');
    const k = (id: string) => ({
      id, title: id, status: 'waiting', class: 'K', domain: 'core', value: 2, source: 'test', mission: 'm.md', batched: true, content_min: 50, owned_files: [`${id}.js`],
      bonus: [{ time: '2026-12-22T00:00:00.000Z', text: 'x', files: [`${id}-b1.js`, `${id}-b2.js`], findings: 1 }],
    });
    const q = { projects: { app: { title: 'App', prefixes: ['A-'] } }, tasks: [k('A-1'), k('A-2')] };
    expect(batchSuggestion(q, { maxFiles: 2 })).toMatchObject([{ parts: ['A-1', 'A-2'], files: 2, out: false }]);
  });
});

describe('SCAN-QUEUE-1: a pack takes the place of its parts in the focus', () => {
  const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
  const k = (id: string) => ({
    id, title: id, status: 'waiting', class: 'K', domain: 'core', value: 2, source: 'test', mission: 'm.md', batched: true, content_min: 50, owned_files: [`${id}.js`],
  });
  const at = new Date(NOW).toISOString();
  const packed = (order: string[], focus: object = {}) => {
    const q = {
      projects: { app: { title: 'App', prefixes: ['A-', 'B-', 'C-'] } }, resolved: [],
      tasks: [k('A-1'), k('A-2'), { ...k('B-1'), batched: false }, { ...k('C-1'), batched: false }],
      focus: { order, from: at, ...focus },
    };
    const r = L.batchPack(q, ['A-1', 'A-2'], { newId: 'A-S1', mission: 'm.md', now: at });
    expect(r.error).toEqual([]);
    return { q, r };
  };

  it('every focus task packed: the pack is the first step, the queue is not paused, and the pack is picked', () => {
    const { q, r } = packed(['task:A-1', 'task:A-2']);
    expect(q.focus.order).toEqual(['task:A-S1']);
    expect(r.focus).toEqual([{ focus: true, field: 'order', before: ['task:A-1', 'task:A-2'], after: ['task:A-S1'] }]);
    expect(L.cleanFocus(q, { now: at }).end_line).toBeNull();
    expect(L.selectNext(q, { slots: 1, now: NOW }).map((o: { id: string }) => o.id)).toEqual(['A-S1']);
  });

  it('failure path: only some steps are packed: the others keep their order, and the "Now" limit follows', () => {
    const { q } = packed(['task:B-1', 'task:A-2', 'project:app', 'task:A-1', 'task:C-1'], { now_count: 4 });
    expect(q.focus).toMatchObject({ order: ['task:B-1', 'task:A-S1', 'project:app', 'task:C-1'], now_count: 3 });
  });

  it('a focus that names no part is left as it is', () => {
    const { q, r } = packed(['task:B-1']);
    expect(q.focus.order).toEqual(['task:B-1']);
    expect(r.focus).toEqual([]);
  });
});

describe('BATCH-READY-1: READY and pack --auto agree, and the file cap does not keep small tasks waiting', () => {
  type Pack = { parts: string[]; sum: number; files: number; out: boolean };
  type Left = { parts: string[]; why: string };
  type Row = { ready: boolean; over: boolean; why?: string; sum: number };
  const B = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js') as {
    batchGroups: (q: object) => Row[];
    batchSuggestion: (q: object, o: object) => Pack[];
    autoPackPlan: (q: object, o: object) => Pack[];
    batchOnlyLine: (q: object) => string | null;
  };
  const added_at = new Date(NOW - 3_600_000).toISOString();
  const k = (id: string, content_min: number, files: number, x: object = {}) => ({
    id, title: id, status: 'waiting', class: 'K', domain: 'core', value: 2, source: 'test', mission: 'm.md', batched: true, content_min, added_at,
    owned_files: Array.from({ length: files }, (_, i) => `${id}-${i}.js`), ...x,
  });
  const queue = (...tasks: object[]) => ({ projects: { app: { title: 'App', prefixes: ['A-'] } }, tasks });
  /** What `batch pack --auto` proposes, and the group as `batch` shows it. */
  const see = (q: object) => {
    const left: Left[] = [];
    const packs = B.batchSuggestion(q, { maxFiles: 6, checkCycles: true, left });
    return { packs, left, group: B.batchGroups(q)[0] };
  };

  it('criterion 1: a group where the file cap stops the floor is packed under the cap, never over it', () => {
    const q = queue(k('A-1', 40, 3), k('A-2', 30, 3), k('A-3', 30, 4));
    const { packs, left, group } = see(q);
    expect(packs).toMatchObject([{ parts: ['A-1', 'A-2'], sum: 70, files: 6, out: false }]);
    expect(left).toEqual([expect.objectContaining({ parts: ['A-3'], why: '30 min is under the 90 min floor, and more would pass the file cap of 6' })]);
    expect(group).toMatchObject({ ready: true, sum: 100 });
    // The pulse and fill pack it too.
    expect(B.autoPackPlan(q, { now: NOW })).toMatchObject([{ parts: ['A-1', 'A-2'], files: 6 }]);
  });

  it('the largest package goes first, and the rest only while the rest alone would still reach the floor', () => {
    // Pairs of 40, 60 and 50 min that own 6 files each: 60 first, the 90 left still reach the floor (50), then 40 do not.
    const pair = (n: number, min: number) => [k(`A-${n}`, min, 3), k(`A-${n + 1}`, min, 3)];
    const { packs, left } = see(queue(...pair(1, 20), ...pair(3, 30), ...pair(5, 25)));
    expect(packs.map((p) => p.sum)).toEqual([60, 50]);
    expect(packs.every((p) => p.files <= 6)).toBe(true);
    expect(left.map((x) => x.parts)).toEqual([['A-1', 'A-2']]);
  });

  it('failure path: a group under the target with no file cap in the way is not packed', () => {
    const { packs, group } = see(queue(k('A-1', 40, 1), k('A-2', 30, 1)));
    expect(packs).toEqual([]);
    expect(group.ready).toBe(false);
    expect(group).not.toHaveProperty('why');
    // The upper target, not the file cap, keeps the automatic packing from the floor here: it waits as before.
    expect(B.autoPackPlan(queue(k('A-1', 40, 1), k('A-2', 40, 1), k('A-3', 70, 1)), { now: NOW })).toEqual([]);
  });

  it('failure path: a task that alone owns more files than the cap is not packed, and the reason is said', () => {
    const { packs, left, group } = see(queue(k('A-1', 50, 8), k('A-2', 45, 1)));
    expect(packs).toEqual([]);
    expect(left[0]).toMatchObject({ parts: ['A-1'], why: '50 min is under the 90 min floor, and it alone owns 8 files, over the file cap of 6' });
    expect(group.ready).toBe(false);
    expect(group.why).toContain(`A-1: ${left[0].why}`);
  });

  it('criterion 2: a group is ready only when pack --auto makes a package, else it says why not', () => {
    const cases: [string, object, RegExp | null][] = [
      ['one package', queue(k('A-1', 50, 1), k('A-2', 45, 1)), null],
      ['two that never fit together', queue(k('A-1', 50, 4), k('A-2', 45, 4)), /A-1: 50 min is under .*file cap of 6; A-2: 45 min/],
      ['a parked task', queue(k('A-1', 50, 1, { parked: { from: added_at, reason: 'later' } }), k('A-2', 45, 1)), /45 min is under the 90 min floor without A-1 \(A-1 is parked/],
      ['two kinds', queue(k('A-1', 50, 1), k('A-2', 45, 1, { model: 'opus' })), /A-1: 50 min is under the 90 min floor; A-2/],
      ['a cycle', queue(k('A-1', 50, 1), { ...k('A-9', 50, 1, { depends_on: ['A-1'] }), batched: false }, k('A-2', 50, 1, { depends_on: ['A-9'] })), /cycle/],
    ];
    for (const [name, q, why] of cases) {
      const before = JSON.stringify(q);
      const { packs, group } = see(q);
      expect(group.ready, name).toBe(packs.length > 0);
      if (why) expect(group.why, name).toMatch(why);
      else expect(group.ready, name).toBe(true);
      expect(JSON.stringify(q), name).toBe(before);
    }
  });

  it('show never sends the owner to pack --auto for a group it packs nothing of', () => {
    const line = B.batchOnlyLine(queue(k('A-1', 50, 4), k('A-2', 45, 4)));
    expect(line).not.toContain('batch pack');
    expect(line).toContain('edit A-1');
  });
});

describe('failure path: a receive lock that appeared before the landing', () => {
  it('only that task is left out, and the rest is gated once more in the same run', async () => {
    const M = (await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs')) as unknown as Checks;
    const landed = ['A', 'B', 'C'].map((id) => ({ id, tip: TIP }));
    const tasks = landed.map(({ id }) => ({ id, status: 'review', class: 'K', branch: `queue/${id}` }));
    const stopped = M.landingStops(landed, { tasks, tipOf: () => TIP, receiving: (id: string) => (id === 'B' ? RECEIVING : null) });
    expect(stopped).toEqual([{ id: 'B', reason: RECEIVING }]);
    expect(M.landingStopLines({ stopped, rest: ['A', 'C'], again: true, base: 'main', cli: 'rs' })[1]).toMatch(/for A, C: the gate runs once more, without B\.$/);
  });
});
