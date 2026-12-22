// =============================================================
// batchFast.test.ts: BATCH-FAST-1 (owner 22.12: tests at merge must go fast). The pure rules of a merge --batch that lands
// on the green quick gates its tasks already have: which gate set runs when one must, how the single merge's own reuse
// rule is read, which tasks of the chain it covers, the cost and the closing line. The command itself, with the real
// merge-track.mjs and push-check.mjs, is in batchQuick.test.ts (its last block).
// =============================================================

import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
const sha = (c: string) => c.repeat(40);

describe('BATCH-FAST-1: the pure rules', () => {
  it('AC1: gateKindFor never asks for the full gate for U, K and D tasks, and knows no push setting', () => {
    const k = BM.gateKindFor([{ id: 'A', class: 'U' }, { id: 'B', class: 'K' }, { id: 'C', class: 'D' }]);
    expect(k).toMatchObject({ kind: 'quick', cls: 'D' });
    expect(k.why).toContain('the full run before push stays');
  });

  it('AC4: gateKindFor: a raised path runs the D+ list, class D+, a migration and an unknown class the full gate', () => {
    expect(BM.gateKindFor([{ id: 'A', class: 'K' }, { id: 'B', class: 'D', raised: 'x/y.js (x/)' }])).toMatchObject({ kind: 'quick', cls: 'D+' });
    expect(BM.gateKindFor([{ id: 'A', class: 'D+' }]).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K', migr_block: 'M3600' }]).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K', raised: 'x (x)' }, { id: 'B', class: null }]).kind).toBe('full');
    expect(BM.gateKindFor([]).kind).toBe('full');
  });

  it('reuseVerdict: only a REUSED line for exactly the tip, from a merge that finished, is a pass', () => {
    const tip = sha('a');
    expect(BM.reuseVerdict({ code: 0, out: `x\nREUSED TIP EVIDENCE ${tip} | clean merge (3 ms)\n` }, tip)).toEqual({ ok: true, layer: 'reuseTip', why: 'clean merge (3 ms)' });
    expect(BM.reuseVerdict({ code: 0, out: `REUSED RECEIVE EVIDENCE ${tip} | same tree` }, tip)).toMatchObject({ ok: true, layer: 'reuseReceive' });
    // A green gate on an older tip, a merge that stopped, and no line at all.
    expect(BM.reuseVerdict({ code: 0, out: `REUSED TIP EVIDENCE ${sha('b')} | clean merge` }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 1, out: `REUSED TIP EVIDENCE ${tip} | clean merge` }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: null, out: '' }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 0, out: 'merged' }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 0, out: `GATE SCOPE base-delta ${tip} ${sha('c')} | the base moved and 1 file(s) changed on both sides` }, tip))
      .toEqual({ ok: false, why: 'the base moved and 1 file(s) changed on both sides' });
  });

  it('chainReuse: each task is asked on the chain before it; one whose gate is missing or older is never a pass and is not asked', () => {
    const base = sha('0');
    const chain = [{ id: 'A', tip: sha('a'), commit: sha('1'), gate: 'green' }, { id: 'B', tip: sha('b'), commit: sha('2'), gate: 'green' }];
    const asked: string[] = [];
    const yes = (prev: string, c: { id: string }) => { asked.push(`${c.id} on ${prev.slice(0, 1)}`); return { ok: true, layer: 'reuseTip', why: 'ok' }; };
    expect(BM.chainReuse({ base, chain, reuse: yes })).toMatchObject({ all: true, missed: [], reused: [{ id: 'A' }, { id: 'B' }] });
    expect(asked).toEqual(['A on 0', 'B on 1']);
    for (const gate of ['missing', 'stale', 'deferred', 'timeout', undefined]) {
      asked.length = 0;
      const r = BM.chainReuse({ base, chain: [{ ...chain[0], gate }, chain[1]], reuse: yes });
      expect(r.all, String(gate)).toBe(false);
      expect(r.why).toContain('A: no green quick gate on its tip to reuse');
      expect(r.missed).toEqual(['A']);
      expect(asked).toEqual(['B on 1']);
    }
    expect(BM.chainReuse({ base, chain: [{ ...chain[0], wired: ['w1'] }], reuse: yes }).all).toBe(false);
    expect(BM.chainReuse({ base, chain, reuse: () => null }).all).toBe(false);
    expect(BM.chainReuse({ base, chain: [], reuse: yes }).all).toBe(false);
  });

  it('AC6: gateUsedText names the gate, how long and why; an older state still reads', () => {
    expect(BM.gateUsedText({ gate_runs: 0, gate_kind: 'reused', gate_sec: 4, gate_why: 'all green' })).toBe("no new gate run (reused the tasks' green quick gates) in 4 s: all green");
    expect(BM.gateUsedText({ gate_runs: 1, gate_kind: 'quick', gate_sec: 300, gate_why: 'B: shared' })).toBe('1 quick gate run(s) in 5.0 min: B: shared');
    expect(BM.gateUsedText({ gate_runs: 2 })).toBe('2 full gate run(s)');
  });

  it('batchCost: a batch with a quick gate never costs more than one at a time, so it pays', () => {
    expect(BM.batchCost({ shares: [0.1, 0.1], Q: 600, F: 6000, kind: 'quick' })).toMatchObject({ solo: 120, batch: 120, pays: true });
    expect(BM.batchCost({ shares: [1, 1, 1], Q: 600, F: 6000, kind: 'quick' })).toMatchObject({ solo: 1800, batch: 600, pays: true });
    expect(BM.batchCost({ shares: [1, 1], Q: null, F: null, kind: 'quick' }).pays).toBe(true);
  });

  it('planLine: at most one gate run, since only the run itself asks whether the green gates can be reused', () => {
    expect(BM.planLine({ ids: ['A', 'B'], base: 'main', head: sha('0') }))
      .toBe('BATCH A B on main 000000000000: at most one gate run for 2 merge(s), none when their green gates can be reused.');
    expect(BM.planLine({ ids: [], base: 'main', head: sha('0') })).toContain('BATCH (none) on main');
    // A full gate set, evidence off or a before.merge hook: no gate is ever reused, so none is promised.
    expect(BM.planLine({ ids: ['A', 'B'], base: 'main', head: sha('0'), canReuse: false })).toBe('BATCH A B on main 000000000000: one gate run for 2 merge(s).');
  });
});

describe('BATCH-FAST-1: runBatch with a reuse rule (a stub git, no process)', () => {
  const base = sha('b');
  const TIPS: Record<string, string> = { A: sha('a'), B: sha('c'), C: sha('d') };
  type Gate = { sha: string; from: string | null | undefined };
  /** One batch run: `refuse(head, tip)` makes that trial merge fail, `reusable` may land on their own gate, `red(sha, holds)` is the gate's verdict. */
  const batch = ({ ids = ['A', 'B', 'C'], reusable, refuse = () => false, red = () => false }: {
    ids?: string[]; reusable: string[]; refuse?: (head: string, tip: string) => boolean; red?: (sha: string, holds: (commit: string, tip: string) => boolean) => boolean;
  }) => {
    let n = 0;
    const parentsOf = new Map<string, string[]>();
    /** Does the commit hold this task's tip? */
    const holds = (commit: string, tip: string): boolean => commit === tip || (parentsOf.get(commit) ?? []).some((p) => holds(p, tip));
    const git = (args: string[]) => {
      if (args[0] === 'merge-tree') return refuse(args[4], args[5]) ? { code: 128, out: '', err: 'refused' } : { code: 0, out: `${sha('e')}\0`, err: '' };
      if (args[0] === 'commit-tree') {
        const id = String(++n).padStart(40, '0');
        parentsOf.set(id, args.filter((_, i) => args[i - 1] === '-p'));
        return { code: 0, out: `${id}\n`, err: '' };
      }
      return { code: 0, out: '', err: '' };
    };
    const gates: Gate[] = [];
    const asked: string[] = [];
    const r = BM.runBatch({
      git, base, candidates: ids.map((id) => ({ id, branch: `queue/${id}`, tip: TIPS[id], gate: 'green' })),
      gate: (s: string, from?: string | null) => { gates.push({ sha: s, from }); return { ok: !red(s, holds) }; },
      reuse: (_prev: string, c: { id: string }) => { asked.push(c.id); return reusable.includes(c.id) ? { ok: true, layer: 'reuseTip', why: 'ok' } : { ok: false, why: 'a shared file' }; },
    });
    return { r, gates, asked, order: r.landed.map((c: { id: string }) => c.id) };
  };

  it('all reusable: no gate, no gate start', () => {
    const { r, gates } = batch({ reusable: ['A', 'B', 'C'] });
    expect(gates).toEqual([]);
    expect(r.reused).toHaveLength(3);
    expect(r.gateStart).toBeUndefined();
  });

  it('some reusable: they go first, and the gate gets the last of their commits as its start', () => {
    const { r, gates, order } = batch({ reusable: ['A', 'C'] });
    expect(order).toEqual(['A', 'C', 'B']);
    expect(gates).toEqual([{ sha: r.tip, from: r.landed[1].commit }]);
    expect(r.gateStart).toBe(r.landed[1].commit);
    expect(r.reused).toBeUndefined();
    expect(r.reusedPart.map((x: { id: string }) => x.id)).toEqual(['A', 'C']);
  });

  it('none reusable: the gate starts at the base head', () => {
    const { r, gates } = batch({ reusable: [] });
    expect(gates).toEqual([{ sha: r.tip, from: null }]);
    expect(r.gateStart).toBe(base);
  });

  it('a new order that does not pack the same way keeps the chain, and the gate starts at the base head', () => {
    // C may be reused and would go first, but it does not merge onto the bare base.
    const { r, gates, order } = batch({ reusable: ['C'], refuse: (head, tip) => head === base && tip === TIPS.C });
    expect(order).toEqual(['A', 'B', 'C']);
    expect(gates).toEqual([{ sha: r.tip, from: null }]);
    expect(r.gateStart).toBe(base);
    expect(r.gateWhy).not.toContain('are reused');
  });

  it('after a red first round the rest is gated from the base head, never reused, though the rule would let it', () => {
    const b = batch({ reusable: ['A', 'C'], red: (s, holds) => holds(s, TIPS.B) });
    expect(b.r.culprits.map((c: { id: string }) => c.id)).toEqual(['B']);
    expect(b.order).toEqual(['A', 'C']);
    expect(b.asked).toEqual(['A', 'B', 'C']);
    expect(b.r.reused).toBeUndefined();
    expect(b.gates.at(-1)).toEqual({ sha: b.r.tip, from: null });
    expect(b.r.gateStart).toBe(base);
  });
});

describe('BATCH-FAST-1: batchBaseVerdict, what a landed batch says of the base', () => {
  const [head, start, tip] = [sha('1'), sha('2'), sha('3')];
  const setup = { commands: ['node check.js'], sameAsQuick: true };
  const at = (t: string, status: string) => ({ tip: t, status });
  const healthOf = (...rows: { tip: string; status: string }[]) => ({ current: rows.at(-1) ?? null, history: rows });
  const say = (state: object, health: object, s: object = setup) =>
    BM.batchBaseVerdict({ state: { tip, base_before: head, gate_kind: 'quick', gate_commands: ['node check.js'], ...state }, setup: s, health, fullCommands: ['node check.js'] });

  it('a partly reused batch is unverified: its gate started at a commit no gate has tested', () => {
    const v = say({ gate_start: start }, healthOf(at(head, 'green')));
    expect(v.status).toBe('unverified');
    expect(v.why).toBe(`the quick gate tested only what changed since ${start.slice(0, 12)}, which is not recorded green`);
  });

  it('the batch after a reused one is unverified too: its gate started at an unverified base', () => {
    const after = say({ gate_kind: 'reused', gate_commands: [], tip: head }, healthOf(at(sha('0'), 'green')));
    expect(after.status).toBe('unverified');
    expect(say({ gate_start: head }, healthOf(at(sha('0'), 'green'), at(head, after.status))).status).toBe('unverified');
    // Also from an older state with no gate start, and with no record at all.
    expect(say({}, healthOf(at(head, 'unverified'))).status).toBe('unverified');
    expect(say({}, healthOf()).status).toBe('unverified');
  });

  it('green from a green start (the newest record counts), and from a full gate whatever the start', () => {
    expect(say({ gate_start: head }, healthOf(at(head, 'green'))).status).toBe('green');
    expect(say({ gate_start: head }, healthOf(at(head, 'green'), at(sha('4'), 'red'))).status).toBe('green');
    expect(say({ gate_start: head }, healthOf(at(head, 'green'), at(head, 'red'))).status).toBe('unverified');
    expect(say({ gate_kind: 'full', gate_start: head }, healthOf()).status).toBe('green');
    expect(say({ gate_kind: undefined, gate_commands: undefined }, healthOf()).status).toBe('green');
  });

  it('a gate that did not run every base gate command says nothing, a reused one with its own base commands included', () => {
    const own = { commands: ['node other.js'], sameAsQuick: false };
    expect(say({ gate_start: head }, healthOf(at(head, 'green')), own)).toMatchObject({ status: 'unchecked', missing: ['node other.js'] });
    expect(say({ gate_kind: 'reused', gate_commands: [] }, healthOf(at(head, 'green')), own).status).toBe('unchecked');
  });

  it('gateStartOf: on an unverified base the gate starts at the newest green commit before it, else at the base head', () => {
    const of = (health: object, isAncestor: () => boolean = () => true) => BM.gateStartOf({ health, head, isAncestor });
    const green = at(start, 'green');
    expect(of(healthOf(at(sha('5'), 'green'), green, at(tip, 'unverified'), at(head, 'unverified')))).toBe(start);
    // Its green then counts for the tip: the start is recorded green.
    expect(say({ gate_start: start }, healthOf(green, at(head, 'unverified'))).status).toBe('green');
    // Nothing to widen: a green, red or unknown head, no green commit, or one that is not in this base.
    for (const h of [healthOf(green, at(head, 'green')), healthOf(green, at(head, 'red')), healthOf(green), healthOf(), healthOf(at(head, 'unverified'))]) expect(of(h)).toBeNull();
    expect(of(healthOf(green, at(head, 'unverified')), () => false)).toBeNull();
    // A commit whose newest record is red is no start, and a check that stopped at its time budget would stop there again.
    expect(of(healthOf(green, at(start, 'red'), at(head, 'unverified')))).toBeNull();
    expect(BM.gateStartOf({ health: { current: { ...at(head, 'unverified'), timed_out: true }, history: [green] }, head, isAncestor: () => true })).toBeNull();
    expect(of(healthOf(green, { ...at(tip, 'unverified'), timed_out: true }, at(head, 'unverified')))).toBeNull();
  });
});

describe('BATCH-LOCK-TIDY-1: a red overload stop in the batch gate starts no culprit search', () => {
  const stop = { failedCount: 1, failedGates: ['npm test'], overloadedGates: new Map([['npm test', '5 tests hit their time limit']]), notStarted: [], gateCount: 2, mode: 'quick', total: 9 };

  it("the second stop in a row, in gates.mjs's own closing words, is no verdict: one gate run, no blame, nothing lands", async () => {
    const { overloadClosing } = await import('../../../../plugin/scripts/orchestrator/cli/gates/overload.mjs');
    const line = overloadClosing({ ...stop, repeated: 'npm test' });
    expect(line).toMatch(/^RED: npm test stopped itself on an overloaded machine .* for the second time in a row/);
    let gates = 0;
    const git = (args: string[]) => ({ code: 0, out: args[0] === 'commit-tree' ? `${sha('9')}\n` : `${sha('e')}\0`, err: '' });
    const r = BM.runBatch({
      git, base: sha('b'), candidates: ['A', 'B'].map((id) => ({ id, branch: `queue/${id}`, tip: sha(id.toLowerCase()) })),
      gate: () => { gates++; return BM.gateVerdict({ code: 1, out: `${line}\nRed test files: unknown (x), see y.\n` }); },
      filesRun: () => { throw new Error('a culprit search ran'); },
    });
    expect(gates).toBe(1);
    expect(r).toMatchObject({ landed: [], culprits: [], noVerdict: true });
    expect(r.stop).toContain('merge these tasks one at a time');
  });

  it('OVERLOAD-RED-1: one beside a real red is a red, with no guess about the red gate; a plain red still starts it', async () => {
    const { overloadClosing } = await import('../../../../plugin/scripts/orchestrator/cli/gates/overload.mjs');
    const mixed = overloadClosing({ ...stop, failedCount: 2, failedGates: ['npm run lint', 'npm test'], repeated: null });
    const verdict = BM.gateVerdict({ code: 1, out: mixed });
    expect(verdict).toMatchObject({ ok: false, failed: [] });
    expect(verdict.notRun).toBeUndefined();
    expect(BM.gateVerdict({ code: 1, out: 'RED: 1 of 2 gate(s) --quick failed (9 s)' }).notRun).toBeUndefined();
  });
});
