// =============================================================
// batchSlots.test.ts: small batches (BM-SMALL, lib/batchSlots.js): merge.maxTracks N closes a batch at N green tracks.
//
// Locks: (1) the flow: with maxTracks 2, pulse by pulse, the first green track waits with one slot left, the second
// closes batch 1 (the run takes exactly those two), and the third green track starts a new batch (batch 2 while batch 1
// is still open, batch 1 on the new base head after the merge), never joining the closed one; (2) with 0 nothing
// changes: the decision is batchMerge.js autoBatchDecision on every ready task, no line, no git read; (3) a class K
// track green on a branch that contains the base head counts alone; another class or a branch behind the base waits;
// (4) the setting's range and receive's and the pulse's lines. A fake git reader, no repo.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BS = require('../batchSlots.js');
const BM = require('../batchMerge.js');

type Task = Record<string, unknown> & { id: string; status: string };

const sha = (c: string) => c.repeat(40);

/** A task received with a green quick gate on its tip (mergeReady ok). */
function green(id: string, tip: string, delivered: string, cls = 'U'): Task {
  return { id, status: 'review', class: cls, branch: `queue/${id}`, delivered, gate_check: { ok: true, tip } };
}

/** A fake git: branch tips from `tips`, `merge-base --is-ancestor <a> <b>` true when contains[b] holds a. */
function fakeGit(tips: Record<string, string>, contains: Record<string, string[]> = {}, calls: string[][] = []) {
  return (args: string[]) => {
    calls.push(args);
    if (args[0] === 'rev-parse') return tips[args[args.length - 1].replace('refs/heads/', '')] ?? null;
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return (contains[args[3]] ?? []).includes(args[2]) ? '' : null;
    return null;
  };
}

const cfg = (maxTracks: unknown, extra: Record<string, unknown> = {}) => ({ merge: { maxTracks, ...extra } });

describe('merge.maxTracks: the flow, pulse by pulse', () => {
  it('maxTracks 2: one green waits, two close batch 1, the third green track starts a new batch', () => {
    const base1 = sha('1');
    const tasks: Task[] = [green('A', sha('a'), '2026-12-11T08:00:00Z')];
    const tips: Record<string, string> = { 'queue/A': sha('a') };
    let memory: { key?: string } | null = null;

    // Pulse 1: A alone is not a full batch.
    let s = BS.slotsOf({ tasks, cfg: cfg(2), git: fakeGit(tips), base: base1 });
    let d = BS.decide({ maxTracks: s.maxTracks, ready: s.ready, alone: s.alone, memory, base: base1 });
    expect(d).toMatchObject({ start: false, state: 'below', ids: [] });
    expect(d.why).toContain('1 slot(s) left');
    expect(BS.receiveLine(s.plan, 'A', { base: base1 })).toContain('batch 1');
    expect(BS.receiveLine(s.plan, 'A', { base: base1 })).toContain('1 slot(s) left');

    // Pulse 2: B is green too; batch 1 is full and the run takes exactly A and B.
    tasks.push(green('B', sha('b'), '2026-12-11T08:10:00Z'));
    tips['queue/B'] = sha('b');
    s = BS.slotsOf({ tasks, cfg: cfg(2), git: fakeGit(tips), base: base1 });
    d = BS.decide({ maxTracks: s.maxTracks, ready: s.ready, alone: s.alone, memory, base: base1 });
    expect(d).toMatchObject({ start: true, state: 'start', ids: ['A', 'B'] });
    memory = { key: d.key };
    // The same pulse again before the run moved the base: started once only.
    expect(BS.decide({ maxTracks: 2, ready: s.ready, memory, base: base1 })).toMatchObject({ start: false, state: 'once' });

    // C turns green while batch 1 is closing: it is in batch 2 with one slot left, never in the closed batch 1.
    tasks.push(green('C', sha('c'), '2026-12-11T08:20:00Z'));
    tips['queue/C'] = sha('c');
    s = BS.slotsOf({ tasks, cfg: cfg(2), git: fakeGit(tips), base: base1 });
    d = BS.decide({ maxTracks: 2, ready: s.ready, alone: s.alone, lock: { pid: 7, at: 'now' }, memory, base: base1 });
    expect(d).toMatchObject({ start: false, state: 'running', ids: ['A', 'B'] });
    expect(BS.batchOf(s.plan, 'C')).toMatchObject({ n: 2, ids: ['C'], full: false, slotsLeft: 1 });
    expect(BS.receiveLine(s.plan, 'C', { base: base1 })).toMatch(/batch 2 .*1 of 2; 1 slot\(s\) left/);
    expect(BS.pulseLine(s.plan, { base: base1 })).toBe(
      'BATCHES (merge.maxTracks 2, on 1111111): batch 1 A B (2 of 2, full, closes now) · batch 2 C (1 of 2, 1 slot(s) left)',
    );

    // The run merged A and B: the base moved. C now opens batch 1 on the new base head and waits for a second track.
    for (const t of tasks) if (t.id !== 'C') t.status = 'done';
    const base2 = sha('2');
    s = BS.slotsOf({ tasks, cfg: cfg(2), git: fakeGit(tips), base: base2 });
    d = BS.decide({ maxTracks: 2, ready: s.ready, alone: s.alone, memory, base: base2 });
    expect(d).toMatchObject({ start: false, state: 'below', ids: [] });
    expect(s.plan.batches).toEqual([{ n: 1, ids: ['C'], size: 2, alone: false, full: false, slotsLeft: 1 }]);

    // A fourth green track fills it: a new run for C and D on the new base head (a new key, so not "once").
    tasks.push(green('D', sha('d'), '2026-12-11T08:30:00Z'));
    tips['queue/D'] = sha('d');
    s = BS.slotsOf({ tasks, cfg: cfg(2), git: fakeGit(tips), base: base2 });
    d = BS.decide({ maxTracks: 2, ready: s.ready, alone: s.alone, memory, base: base2 });
    expect(d).toMatchObject({ start: true, state: 'start', ids: ['C', 'D'] });
    expect(d.key).not.toBe(memory?.key);
  });

  it('maxTracks 0: nothing changes (the auto batch decision as it is, every ready task, no line, no git read)', () => {
    const tasks = ['A', 'B', 'C', 'D'].map((id, i) => green(id, sha(String(i + 3)), `2026-12-11T0${i}:00:00Z`, 'K'));
    const calls: string[][] = [];
    const s = BS.slotsOf({ tasks, cfg: cfg(0), git: fakeGit({}, {}, calls), base: sha('1') });
    expect(s).toMatchObject({ maxTracks: 0, ready: [], alone: [] });
    expect(calls).toEqual([]);
    expect(s.plan).toEqual({ on: false, maxTracks: 0, batches: [], close: null });
    const ids = ['A', 'B', 'C', 'D'];
    const cases = [
      { threshold: 0, ready: ids },
      { threshold: 3, ready: ids.slice(0, 3) },
      { threshold: 3, ready: ids },
      { threshold: 2, ready: ids.slice(0, 3), lock: { pid: 7, at: 'x' } },
      { threshold: 2, ready: ids.slice(0, 3), memory: { key: BM.autoKey(ids.slice(0, 3), sha('1')) } },
      { threshold: 1, ready: [] },
    ];
    for (const c of cases) {
      const x = { ...c, base: sha('1') };
      expect(BS.decide({ maxTracks: 0, alone: ids, ...x })).toEqual({ ...BM.autoBatchDecision(x), ids: c.ready, plan: null });
    }
    expect(BS.pulseLine(s.plan)).toBeNull();
    expect(BS.receiveLine(s.plan, 'A')).toBeNull();
  });
});

describe('merge.maxTracks: who counts alone', () => {
  it('a class K track green on a branch that contains the base head is a batch of one; a U track or a K behind the base waits', () => {
    const base = sha('1');
    const tasks = [
      green('U1', sha('a'), '2026-12-11T08:00:00Z', 'U'),
      green('K1', sha('b'), '2026-12-11T08:10:00Z', 'K'),
      green('K2', sha('c'), '2026-12-11T08:20:00Z', 'K'),
    ];
    const tips = { 'queue/U1': sha('a'), 'queue/K1': sha('b'), 'queue/K2': sha('c') };
    // U1 and K1 contain the base head; K2 is behind it.
    const git = fakeGit(tips, { [sha('a')]: [base], [sha('b')]: [base] });
    const s = BS.slotsOf({ tasks, cfg: cfg(3), git, base });
    expect(s.ready).toEqual(['U1', 'K1', 'K2']);
    expect(s.alone).toEqual(['K1']);
    const d = BS.decide({ maxTracks: 3, ready: s.ready, alone: s.alone, base });
    expect(d).toMatchObject({ start: true, ids: ['K1'] });
    expect(d.why).toContain('K1 counts alone');
    expect(BS.batchOf(d.plan, 'U1')).toMatchObject({ n: 1, ids: ['U1', 'K2'], slotsLeft: 1 });
    expect(BS.receiveLine(s.plan, 'K1', { base })).toContain('counts alone');
  });

  it('a task that is not ready to merge is in no batch, with the reason', () => {
    const tasks = [green('A', sha('a'), '2026-12-11T08:00:00Z'), { ...green('B', sha('b'), '2026-12-11T08:10:00Z'), gate_check: { ok: false, tip: sha('b') } }];
    const s = BS.slotsOf({ tasks, cfg: cfg(2), git: fakeGit({ 'queue/A': sha('a'), 'queue/B': sha('b') }), base: sha('1') });
    expect(s.ready).toEqual(['A']);
    expect(BS.receiveLine(s.plan, 'B', { reason: s.reasons.get('B') })).toContain('in no batch yet (no green quick gate on its tip)');
  });
});

describe('merge.maxTracks: the setting', () => {
  it('a whole number from 1 to mergeBatch.maxSize; anything else is off', () => {
    expect(BS.maxTracksOf({})).toBe(0);
    expect(BS.maxTracksOf(cfg(0))).toBe(0);
    expect(BS.maxTracksOf(cfg(-1))).toBe(0);
    expect(BS.maxTracksOf(cfg(2.5))).toBe(0);
    expect(BS.maxTracksOf(cfg('2'))).toBe(0);
    expect(BS.maxTracksOf(cfg(1))).toBe(1);
    expect(BS.maxTracksOf(cfg(3))).toBe(3);
    expect(BS.maxTracksOf(cfg(40))).toBe(BM.setupOf({}).maxSize);
    expect(BS.maxTracksOf({ merge: { maxTracks: 6 }, mergeBatch: { maxSize: 3 } })).toBe(3);
  });

  it('maxTracks 1: every ready track is its own batch, closed in delivery order', () => {
    const p = BS.slotPlan({ maxTracks: 1, ready: ['A', 'B'], alone: ['B'] });
    expect(p.batches.map((b: { ids: string[]; full: boolean }) => [b.ids, b.full])).toEqual([[['A'], true], [['B'], true]]);
    expect(BS.decide({ maxTracks: 1, ready: ['A', 'B'], base: sha('1') })).toMatchObject({ start: true, ids: ['A'] });
  });
});
