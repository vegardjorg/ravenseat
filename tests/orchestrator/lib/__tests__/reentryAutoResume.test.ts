// REENTRY-AUTO-RESUME-1 (lib/reentryAutoResume.js): a REENTRY CONFLICT gets its fix round prepared by the pulse under
// autonomy safe, once, and a prepared round no agent takes goes back to waiting after its TTL. Pure: the resume and
// attempt close commands are test doubles (no process, no git, no queue folder).
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RAR = require('../../../../plugin/scripts/orchestrator/lib/reentryAutoResume.js') as any;
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewIdle.js') as any;
const ER = require('../../../../plugin/scripts/orchestrator/lib/errorRoute.js') as any;
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js') as any;

const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function task(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    status: 'review',
    branch: `queue/${id}`,
    owned_files: ['src/a.js', 'src/b.js'],
    merge_conflict: { source: 'reentry', at: iso(NOW - 60_000), tip_sha: 'abc123', base_sha: 'def456', files: [{ file: 'src/a.js', tasks: ['B'], commits: [] }] },
    ...extra,
  };
}

/** The injected deps: a resume that reserves attempt a2 on the task, and an attempt close that ends it. */
function harness(queue: any, over: Record<string, unknown> = {}) {
  const calls: string[][] = [];
  const writes: any[][] = [];
  const d: any = {
    mode: 'safe',
    memory: [],
    write: (s: any[]) => writes.push(s),
    run: (args: string[]) => {
      calls.push(args);
      const o = queue.tasks.find((x: any) => x.id === args[args[0] === 'resume' ? 1 : 2]);
      if (args[0] === 'resume') {
        o.attempts = [...(o.attempts ?? []), { id: 'a2', round: 2, state: 'reserved', reserved: iso(NOW) }];
        (o.resumed ??= []).push({ round: 2, reason: 'fix' });
        return { code: 0, out: `some line\nRESUME ${o.id}-r2 (fix): prompt C:/s/prompt-${o.id}-r2.md\n` };
      }
      if (args[0] === 'attempt') {
        o.attempts = o.attempts.map((x: any) => (x.state === 'reserved' ? { ...x, state: 'ended', outcome: 'abandoned' } : x));
        return { code: 0, out: `${o.id}: attempt a2 closed (abandoned).` };
      }
      return { code: 1, out: 'unknown' };
    },
    attemptOf: (id: string) => {
      const o = queue.tasks.find((x: any) => x.id === id);
      return o?.attempts?.at(-1) ?? null;
    },
    noAgent: () => [],
    ttlMin: 30,
    slotsFree: 2,
    busy: new Set(),
    heldIds: new Set(),
    cfg: {},
    now: NOW,
    cli: 'ravenseat',
    scratchArgs: ['--scratchpad', 'C:/s'],
    ...over,
  };
  return { d, calls, writes };
}

describe('REENTRY-AUTO-RESUME-1: the pulse prepares a re-entry fix round', () => {
  it('under autonomy safe with budget left: one resume --reason fix and one START REENTRY FIX item, then never again for the conflict', () => {
    const queue = { tasks: [task('A')] };
    expect(RI.reentryConflictItems(queue, { now: NOW })).toHaveLength(1); // today's line before the step
    const { d, calls } = harness(queue);
    const r = RAR.runStep(queue, d);
    // AUD-B6-2: --new-agent, so a warm deliverer never makes it a continue round without an attempt or a prompt line.
    expect(calls).toEqual([['resume', 'A', '--reason', 'fix', '--new-agent', '--scratchpad', 'C:/s']]);
    expect(r.changed).toBe(true);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatch(/^START REENTRY FIX A: .*autonomy\.transitions safe.*prompt C:\/s\/prompt-A-r2\.md/);
    const entry = r.entries.find((e: any) => e.idempotency_key === 'reentry-fix:A:abc123');
    expect(entry).toMatchObject({ kind: RAR.KIND, status: 'done', attempt: 'a2', task_id: 'A' });
    // The open reservation hides the REENTRY CONFLICT line; the next pulse wakes no one and runs nothing.
    expect(RI.reentryConflictItems(queue, { now: NOW })).toEqual([]);
    const again = harness(queue, { memory: r.entries });
    const r2 = RAR.runStep(queue, again.d);
    expect(again.calls).toEqual([]);
    expect(r2.items).toEqual([]);
  });

  // AGY-FOREGROUND-1: on a host that cannot leave a run behind, resume prints the command that runs the round. The pulse
  // keeps resume's output to itself, so its item must name that command.
  it('a round that resume prepared as a command of its own: the item ends with that command, and asks for no agent', () => {
    const queue = { tasks: [task('A')] };
    const { d } = harness(queue);
    const run = d.run;
    const command = 'node "C:/x y/ravenseat.mjs" start A --run a2';
    d.run = (args: string[]) => {
      const r = run(args);
      return { ...r, out: `${r.out}PREPARED 1 builder; none runs yet. Start every line below in the SAME turn.\r\n  ${command}\r\nOVER THE SLOTS: 1` };
    };
    const { items } = RAR.runStep(queue, d);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatch(/^START REENTRY FIX A: .*autonomy\.transitions safe.*within 30 min/);
    expect(items[0].endsWith(`as its own background command, then end your turn: ${command}`)).toBe(true);
    expect(items[0]).not.toContain('start its agent');
    // Only this task's own command, on a line of its own.
    expect(RAR.commandOf(`  ${command}`, 'B')).toBeNull();
    expect(RAR.commandOf(`run ${command} now`, 'A')).toBeNull();
  });

  // PL-FINDING-510: on a host where resume launches the builder itself, a second agent would be a second start of the round.
  it('a round that resume launched itself (LAUNCHED in its output): the item says it is started and asks for no agent', () => {
    const queue = { tasks: [task('A')] };
    const { d } = harness(queue);
    const run = d.run;
    d.run = (args: string[]) => {
      const r = run(args);
      queue.tasks[0] = { ...queue.tasks[0], attempts: [{ id: 'a2', round: 2, state: 'running' }] } as any; // markLaunched
      return { ...r, out: `${r.out}LAUNCHED A-r2 (mode=local, role=track, pid=4242)\r\nWARNING: Over the slot limit: 3 of 2` };
    };
    const { items, entries } = RAR.runStep(queue, d);
    expect(items).toEqual(['START REENTRY FIX A: back from a park with a conflict; resume started the fix round itself (autonomy.transitions safe). Nothing to start.']);
    // No reservation to give back: the round has its builder.
    expect(entries[0]).toMatchObject({ status: 'done', attempt: null });
  });

  it('without a LAUNCHED line of this task the item still asks for the agent', () => {
    for (const extra of ['', 'NOT LAUNCHED A: --no-launch', 'LAUNCHED B-r2 (mode=local, role=track)', 'LAUNCHED A-rest (mode=local, role=track)', 'the round LAUNCHED A-r2 (x)']) {
      const queue = { tasks: [task('A')] };
      const { d } = harness(queue);
      const run = d.run;
      d.run = (args: string[]) => {
        const r = run(args);
        return { ...r, out: `${r.out}${extra}` };
      };
      expect(RAR.runStep(queue, d).items, extra).toEqual([
        'START REENTRY FIX A: back from a park with a conflict; the fix round is prepared (autonomy.transitions safe), start its agent with the prompt C:/s/prompt-A-r2.md. Not taken within 30 min, it goes back to waiting.',
      ]);
    }
  });

  it('autonomi-RV12: with d.read, an entry another step wrote while the resume ran is kept in the second write', () => {
    const queue = { tasks: [task('A')] };
    const other = { schema: 1, idempotency_key: 'auto-receive:Z:fff', kind: 'auto-receive', task_id: 'Z', status: 'started' };
    let disk: any[] = [];
    const { d, writes } = harness(queue, {
      write: (s: any[]) => {
        writes.push(s);
        disk = s;
      },
      read: () => disk,
    });
    const run = d.run;
    d.run = (args: string[]) => {
      disk = [...disk, other]; // another step wrote while the resume ran
      return run(args);
    };
    const r = RAR.runStep(queue, d);
    expect(r.entries.map((e: any) => e.idempotency_key)).toEqual(['auto-receive:Z:fff', 'reentry-fix:A:abc123']);
    expect(writes.at(-1)).toBe(r.entries);
  });

  it('the key is written before the resume runs, so a crash in between never makes a second attempt', () => {
    const queue = { tasks: [task('A')] };
    const { d, writes } = harness(queue);
    let seenBefore = false;
    const run = d.run;
    d.run = (args: string[]) => {
      seenBefore = writes.at(-1)?.some((e: any) => e.idempotency_key === 'reentry-fix:A:abc123' && e.status === 'started') ?? false;
      return run(args);
    };
    RAR.runStep(queue, d);
    expect(seenBefore).toBe(true);
  });

  it('a failed resume is said once, keeps the REENTRY CONFLICT line and is not tried again', () => {
    const queue = { tasks: [task('A')] };
    const { d } = harness(queue, { run: () => ({ code: 8, out: 'FIX-ROUND CAP: ...' }) });
    const r = RAR.runStep(queue, d);
    expect(r.items).toEqual([]);
    expect(r.lines[0]).toMatch(/^AUTO REENTRY A: .*failed \(exit 8\)/);
    expect(RI.reentryConflictItems(queue, { now: NOW })).toHaveLength(1);
    expect(RAR.decideReentry(queue, { mode: 'safe', memory: r.entries, slotsFree: 1, now: NOW })[0].kind).toBe('noop');
  });
});

describe('REENTRY-AUTO-RESUME-1: a prepared round no agent takes goes back to waiting within its TTL', () => {
  function prepared() {
    const queue = { tasks: [task('A')] };
    const h = harness(queue);
    const r = RAR.runStep(queue, h.d);
    return { queue, entries: r.entries };
  }

  it('past the reservation TTL with no agent: attempt close --outcome abandoned, and the REENTRY CONFLICT line is back', () => {
    const { queue, entries } = prepared();
    const later = NOW + 31 * 60_000;
    const h = harness(queue, { memory: entries, now: later, noAgent: () => [{ id: 'A', prepared: true, age_ms: 31 * 60_000 }] });
    const r = RAR.runStep(queue, h.d);
    expect(h.calls).toEqual([['attempt', 'close', 'A', '--outcome', 'abandoned']]);
    expect(r.lines[0]).toMatch(/^REENTRY ROUND EXPIRED A: no agent took .* within 30 min/);
    expect(r.entries.find((e: any) => e.idempotency_key === 'reentry-fix:A:abc123').status).toBe('expired');
    expect(RI.reentryConflictItems(queue, { now: later })).toEqual(['REENTRY CONFLICT A: src/a.js; Next: ravenseat resume A --reason fix']);
    // Back to waiting, never prepared a second time for the same conflict.
    expect(r.items).toEqual([]);
  });

  it('within the TTL, or when an agent took it, the round is left alone', () => {
    const { queue, entries } = prepared();
    const early = harness(queue, { memory: entries, now: NOW + 20 * 60_000, noAgent: () => [{ id: 'A', prepared: true }] });
    RAR.runStep(queue, early.d);
    expect(early.calls).toEqual([]);
    const taken = harness(queue, { memory: entries, now: NOW + 40 * 60_000, noAgent: () => [] });
    RAR.runStep(queue, taken.d);
    expect(taken.calls).toEqual([]);
    expect(RAR.expireReentry(queue, { memory: entries, noAgent: [{ id: 'A', prepared: true }], ttlMin: 30, now: NOW + 40 * 60_000 })).toEqual([
      { taskId: 'A', key: 'reentry-fix:A:abc123', attempt: 'a2' },
    ]);
  });
});

describe('REENTRY-AUTO-RESUME-1: the pulse refuses and keeps the REENTRY CONFLICT line', () => {
  const line = ['REENTRY CONFLICT A: src/a.js; Next: ravenseat resume A --reason fix'];

  it('autonomy off: nothing runs, nothing is decided', () => {
    const queue = { tasks: [task('A')] };
    const { d, calls } = harness(queue, { mode: 'off' });
    const r = RAR.runStep(queue, d);
    expect(calls).toEqual([]);
    expect(r).toMatchObject({ items: [], lines: [], decisions: [], changed: false });
    expect(RI.reentryConflictItems(queue, { now: NOW })).toEqual(line);
  });

  it('ERR-ROUTE-1: at maxFixRounds the conflict is code, so the round is prepared; at the hard ceiling a skip', () => {
    const atCap = { tasks: [task('A', { resumed: [1, 2, 3].map((round) => ({ round, reason: 'fix' })) })] };
    const h = harness(atCap);
    RAR.runStep(atCap, h.d);
    expect(h.calls.map((c) => c[0])).toEqual(['resume']);
    // ERR-ROUTE-MC-1: resume (cli/run.mjs) computes its causes with ER.resumeCauses; for the same task they give the
    // same route the pulse used, so the prepared round is not refused with exit 8.
    const o0 = task('A', { resumed: [1, 2, 3].map((round) => ({ round, reason: 'fix' })) });
    expect(DC.fixCap(o0, { tasks: [o0] }, {}, { causes: ER.resumeCauses(o0) })).toMatchObject({ allowed: true, route: 'fix-round' });
    const hard = { tasks: [task('A', { resumed: Array.from({ length: 8 }, (_, i) => ({ round: i + 1, reason: 'fix' })) })] };
    const h2 = harness(hard);
    const r = RAR.runStep(hard, h2.d);
    expect(h2.calls).toEqual([]);
    expect(r.decisions).toEqual([expect.objectContaining({ task: 'A', kind: 'skip', reason: expect.stringMatching(/hard ceiling 8/) })]);
    // An architecture finding on the task waits for the owner, below the cap too.
    const design = { tasks: [task('A', { review_items: [{ code: 'M1', status: 'open', mark: 'fix-round', class: 'architecture', text: 'x' }] })] };
    const h3 = harness(design);
    expect(RAR.runStep(design, h3.d).decisions).toEqual([expect.objectContaining({ kind: 'skip', reason: expect.stringMatching(/owner first \(.*architecture/) })]);
    expect(h3.calls).toEqual([]);
  });

  it('FIXCAP-ONCE-1: a design finding the owner answered in an earlier round is a skip too, as a yes for this round is', () => {
    const review_items = [{ key: 'reviewer#1:M1', code: 'M1', status: 'open', mark: 'fix-round', class: 'architecture', text: 'x' }];
    const asked = task('A', { review_items, resumed: [] });
    const causes = { causes: ER.resumeCauses(asked) };
    const question = DC.capQuestion(asked, DC.fixCap(asked, {}, {}, causes));
    const queue = {
      tasks: [task('A', { review_items, resumed: [{ round: 1, reason: 'fix' }] })],
      question,
      resolved: ['A.fixcap0'],
      resolutions: { 'A.fixcap0': { time: iso(NOW), answer: 'Another fix round', by: 'owner' } },
    };
    // `resume` itself would start the round: only the pulse leaves it to the orchestrator.
    expect(DC.fixCap(queue.tasks[0], queue, {}, causes)).toMatchObject({ allowed: true, byOwner: false });
    const h = harness(queue);
    expect(RAR.runStep(queue, h.d).decisions).toEqual([expect.objectContaining({ kind: 'skip', reason: 'the owner answered A.fixcap0 already, so no answer is missing: resume A --reason fix starts the round' })]);
    expect(h.calls).toEqual([]);
  });

  it('no fix-round budget left (at maxFixRounds, errorRoute.mode ask): a skip, no resume', () => {
    const resumed = [1, 2, 3].map((round) => ({ round, reason: 'fix' }));
    const queue = { tasks: [task('A', { resumed })] };
    const { d, calls } = harness(queue, { cfg: { errorRoute: { mode: 'ask' } } });
    const r = RAR.runStep(queue, d);
    expect(calls).toEqual([]);
    expect(r.decisions).toEqual([expect.objectContaining({ task: 'A', kind: 'skip', reason: expect.stringMatching(/no fix-round budget left \(3 of 3\)/) })]);
    expect(RI.reentryConflictItems(queue, { now: NOW })).toEqual(line);
  });

  it('a hard conflict (a protected path or hotspot the task does not own, or too many files): a skip, no resume', () => {
    const files = (n: number) => Array.from({ length: n }, (_, i) => ({ file: `src/f${i}.js`, tasks: [], commits: [] }));
    const many = task('A', { owned_files: ['src/'], merge_conflict: { ...task('A').merge_conflict, files: files(RAR.MAX_FILES + 1) } });
    expect(RAR.hardReason(many, {})).toMatch(/9 conflicting files/);
    const prot = task('A', { merge_conflict: { ...task('A').merge_conflict, files: [{ file: 'queue.config.json', tasks: [], commits: [] }] } });
    expect(RAR.hardReason(prot, {})).toMatch(/queue\.config\.json is a protected path/);
    const hot = task('A', { merge_conflict: { ...task('A').merge_conflict, files: [{ file: 'src/routes.ts', tasks: [], commits: [] }] } });
    expect(RAR.hardReason(hot, { hotspots: ['src/routes.ts'] })).toMatch(/hotspot/);
    expect(RAR.hardReason(task('A', { hotspot_patch: ['src/routes.ts'], merge_conflict: hot.merge_conflict }), { hotspots: ['src/routes.ts'] })).toBeNull();
    expect(RAR.hardReason(task('A'), {})).toBeNull();
    const queue = { tasks: [prot] };
    const { d, calls } = harness(queue);
    const r = RAR.runStep(queue, d);
    expect(calls).toEqual([]);
    expect(r.decisions[0]).toMatchObject({ kind: 'skip', reason: expect.stringMatching(/^hard conflict/) });
    expect(RI.reentryConflictItems(queue, { now: NOW })).toHaveLength(1);
  });

  it('no free slot, an owner block or a held task: no resume (a slot or the owner may come back, so no key is used)', () => {
    const queue = { tasks: [task('A'), task('B', { blocks: [{ code: 'owner-question', from: iso(NOW) }] }), task('C')] };
    const { d, calls } = harness(queue, { slotsFree: 0, heldIds: new Set(['C']) });
    const r = RAR.runStep(queue, d);
    expect(calls).toEqual([]);
    expect(r.entries).toEqual([]);
    expect(r.decisions.map((x: any) => [x.task, x.reason])).toEqual([
      ['A', 'no free run slot'],
      ['B', 'waits on the owner (owner-question)'],
    ]);
  });

  it('promptOf reads the prompt path from resume output, with or without the setup warning', () => {
    expect(RAR.promptOf('RESUME A-r2 (fix): prompt C:/x/p.md')).toBe('C:/x/p.md');
    expect(RAR.promptOf('RESUME A-r2 (fix): prompt C:/x/p.md  WARNING: could not find')).toBe('C:/x/p.md');
    expect(RAR.promptOf('nothing')).toBeNull();
  });
});
