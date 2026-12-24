// PULSE-IDLE-1 (owner 15.12): pulse-check said SILENT for hours while two review tasks with no agent held the files
// every waiting task needed. jammedItems names such a holder (JAMMED <id>) with the next command, and a pile of tasks
// that wait only on dependencies (JAMMED: ... root <id>). Pure: no process, no files.
import { describe, expect, it } from 'vitest';
import { pinHardLocks } from './hardLocks';

// The jams below come from file collisions: the hard lock (LOCK-SOFT-2).
pinHardLocks();
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { jammedItems, heldBlockLines, rootsOf } = require('../../../../plugin/scripts/orchestrator/lib/pulseJammed.js');

const NOW = Date.parse('2026-12-15T04:00:00Z');
const OLD = '2026-12-14T20:00:00Z';
const ended = [{ id: 'a1', state: 'ended', round: 1, reserved: OLD, started: OLD, ended: OLD }];
const task = (id: string, extra: object = {}) => ({ id, status: 'waiting', class: 'K', domain: `d-${id}`, owned_files: [`lib/${id}.js`], depends_on: [], ...extra });
// A partial whose merge ran, with an open review item: idlePartial (PARTIAL-RELEASE-1) does not release its claims.
const partial = (extra: object = {}) =>
  task('CUT', {
    status: 'review',
    owned_files: ['lib/shared.js', 'lib/gates.js'],
    attempts: ended,
    delivered_partial: true,
    merge_commit: 'abc123',
    t_merge: OLD,
    delivered: '2026-12-14T19:00:00Z',
    review_items: [{ id: 'r1', status: 'open' }],
    ...extra,
  });
const waiters = () => [task('W1', { owned_files: ['lib/shared.js'] }), task('W2', { owned_files: ['lib/gates.js', 'lib/w2.js'] })];
const facts = { slotsFree: 2, startable: 0, now: NOW };

describe('jammedItems: a review task with no agent holding files', () => {
  it('names the holder, the files, the blocked tasks and the resume command for a merged partial', () => {
    const r = jammedItems({ tasks: [partial(), ...waiters()] }, facts);
    expect(r.items).toEqual([
      expect.stringMatching(/^JAMMED CUT: in review with no agent, holds 2 file\(s\) that block 2 waiting task\(s\) \(W1, W2\)\. Next: ravenseat resume CUT --reason context/),
    ]);
    expect([...r.ids]).toEqual(['CUT']);
  });

  it('nothing when the holder is parked, done, held or busy, or still has an agent', () => {
    const cases = [
      partial({ parked: { from: OLD } }),
      partial({ status: 'done' }),
      partial({ hold: { reason: 'owner said', from: OLD } }),
      partial({ attempts: [{ id: 'a2', state: 'running', round: 2, reserved: OLD, started: OLD }] }),
    ];
    for (const c of cases) expect(jammedItems({ tasks: [c, ...waiters()] }, facts).items).toEqual([]);
    expect(jammedItems({ tasks: [partial(), ...waiters()] }, { ...facts, busy: new Set(['CUT']) }).items).toEqual([]);
    expect(jammedItems({ tasks: [partial(), ...waiters()] }, { ...facts, heldIds: new Set(['CUT']) }).items).toEqual([]);
  });

  it('nothing without free slots, or when the startable tasks fill every free slot', () => {
    const q = { tasks: [partial(), ...waiters()] };
    expect(jammedItems(q, { ...facts, slotsFree: 0 }).items).toEqual([]);
    expect(jammedItems(q, { ...facts, startable: 2 }).items).toEqual([]);
    expect(jammedItems(q, { ...facts, startable: 3 }).items).toEqual([]);
  });

  // PULSE-JAMMED-2 (owner 15.12): slots stood empty for hours while one low-priority task could start.
  it('a partial jam: 4 free slots, 1 startable, 5 waiters blocked by one idle holder give a JAMMED line', () => {
    const blocked = ['W1', 'W2', 'W3', 'W4', 'W5'].map((id, i) => task(id, { owned_files: [i % 2 ? 'lib/gates.js' : 'lib/shared.js'] }));
    const r = jammedItems({ tasks: [partial(), ...blocked, task('FREE')] }, { ...facts, slotsFree: 4, startable: 1 });
    expect(r.items).toEqual([
      expect.stringMatching(
        /^JAMMED CUT: in review with no agent, holds 2 file\(s\) that block 5 waiting task\(s\) \(W1, W2, W3, W4, W5\)\. 4 slot\(s\) free but only 1 task\(s\) can start\. Next: ravenseat resume CUT --reason context/,
      ),
    ]);
    expect([...r.ids]).toEqual(['CUT']);
  });

  it('a partial jam has no dependency line; a full jam does not count a holder-named waiter there', () => {
    const deps = ['A', 'B', 'C', 'D', 'E'].map((id) => task(id, { depends_on: ['CUT'] }));
    const full = jammedItems({ tasks: [partial(), ...deps] }, facts);
    expect(full.items).toEqual([expect.stringMatching(/^JAMMED CUT: .* and is a dependency of 5 task\(s\), that block 5 waiting task\(s\)/)]);
    const part = jammedItems({ tasks: [partial(), ...deps] }, { ...facts, startable: 1 });
    expect(part.items).toEqual([expect.stringMatching(/^JAMMED CUT: .*2 slot\(s\) free but only 1 task\(s\) can start\./)]);
  });

  it('a waiter with a conflict and a depends_on on the same idle holder counts', () => {
    const w = task('W1', { owned_files: ['lib/shared.js'], depends_on: ['CUT'] });
    const r = jammedItems({ tasks: [partial(), w] }, facts);
    expect(r.items).toEqual([
      expect.stringMatching(/^JAMMED CUT: in review with no agent, holds 1 file\(s\) and is a dependency of 1 task\(s\), that block 1 waiting task\(s\) \(W1\)\. Next: /),
    ]);
  });

  it('a depends_on on a holder that still has an agent, or on a plain waiting task, does not count', () => {
    const w = task('W1', { owned_files: ['lib/shared.js'], depends_on: ['CUT'] });
    const live = partial({ attempts: [{ id: 'a2', state: 'running', round: 2, reserved: OLD, started: OLD }] });
    expect(jammedItems({ tasks: [live, w] }, facts).items).toEqual([]);
    const w2 = task('W2', { owned_files: ['lib/shared.js'], depends_on: ['X'] });
    expect(jammedItems({ tasks: [partial(), w2, task('X')] }, facts).items).toEqual([]);
  });

  it('a waiting task with another blocker beside the holder does not count; a parked or held waiter neither', () => {
    const w1 = task('W1', { owned_files: ['lib/shared.js'], depends_on: ['X'] });
    const w2 = task('W2', { owned_files: ['lib/gates.js'], parked: { from: OLD } });
    const w3 = task('W3', { owned_files: ['lib/gates.js'], hold: { reason: 'r', from: OLD } });
    const q = { tasks: [partial(), w1, w2, w3, task('X')] };
    expect(jammedItems(q, facts).items).toEqual([]);
  });

  it('the next command follows the state: receive, merge, park for the owner, park for a picked task', () => {
    const plain = { delivered_partial: false, merge_commit: null, t_merge: null };
    const next = (extra: object, more: object = {}) => jammedItems({ tasks: [partial({ ...plain, ...extra }), ...waiters()] }, { ...facts, ...more }).items[0];
    expect(next({}, { unreceived: new Set(['CUT']) })).toMatch(/Next: ravenseat receive CUT$/);
    expect(next({})).toMatch(/Next: ravenseat merge CUT /);
    expect(next({ waiting_on: ['CUT-1'] })).toMatch(/Next: ravenseat park CUT /);
    expect(next({ blocks: [{ code: 'track-question', from: OLD, registered: ['CUT-2'] }] })).toMatch(/Next: ravenseat park CUT /);
    expect(next({ status: 'picked', picked_by: 'someone' })).toMatch(/^JAMMED CUT: picked by someone .*ravenseat park CUT/);
  });

  // HF-FLOW-A
  it('an unmerged PARTIAL that merge would stop on gets the context round, never merge', () => {
    const unmerged = { delivered_partial: true, merge_commit: null, t_merge: null };
    const next = (more: object) => jammedItems({ tasks: [partial(unmerged), ...waiters()] }, { ...facts, ...more }).items[0];
    expect(next({ config: { merge: { autoAgreed: false } } })).toMatch(/Next: ravenseat resume CUT --reason context/);
    // partial-auto merges its finished part: merge stays the step.
    expect(next({ config: { merge: { autoAgreed: true } } })).toMatch(/Next: ravenseat merge CUT /);
  });

  it('a re-entry conflict holder gets the fix round', () => {
    const plain = { delivered_partial: false, merge_commit: null, t_merge: null, merge_conflict: { source: 'reentry', files: [{ file: 'lib/shared.js' }] } };
    expect(jammedItems({ tasks: [partial(plain), ...waiters()] }, facts).items[0]).toMatch(/Next: ravenseat resume CUT --reason fix/);
  });

  it('while merges are held a holder whose next step is merge is a display line, not an item', () => {
    const plain = { delivered_partial: false, merge_commit: null, t_merge: null };
    const r = jammedItems({ tasks: [partial(plain), ...waiters()] }, { ...facts, mergeHeld: true });
    expect(r.items).toEqual([]);
    expect(r.display).toEqual([expect.stringMatching(/^JAMMED CUT: .*Next: ravenseat merge CUT .*merges are held/)]);
    expect([...r.ids]).toEqual(['CUT']);
    // Another next step stays an item under the hold.
    expect(jammedItems({ tasks: [partial(), ...waiters()] }, { ...facts, mergeHeld: true }).items).toHaveLength(1);
  });
});

describe('MERGE-HOLD-TASK-1: a holder held with --task', () => {
  const plain = { delivered_partial: false, merge_commit: null, t_merge: null };
  const holdOf = (o: { id: string }) => (o.id === 'CUT' ? 'held back from automatic merge: asked in chat' : null);

  it('is a display line with the reason and no merge as next step; another holder stays an item', () => {
    const other = partial({ ...plain, id: 'OTHER', owned_files: ['lib/other.js'] });
    const q = { tasks: [partial(plain), other, ...waiters(), task('W3', { owned_files: ['lib/other.js'] })] };
    for (const mergeHeld of [false, true]) {
      const r = jammedItems(q, { ...facts, holdOf, mergeHeld });
      const held = r.display.filter((l: string) => l.startsWith('JAMMED CUT: '));
      expect(held).toEqual([expect.stringMatching(/block 2 waiting task\(s\) \(W1, W2\)\. It is held back from automatic merge: asked in chat$/)]);
      expect(held[0]).not.toContain('ravenseat merge');
      expect(r.items).toEqual(mergeHeld ? [] : [expect.stringMatching(/^JAMMED OTHER: .*Next: ravenseat merge OTHER /)]);
      expect([...r.ids].sort()).toEqual(['CUT', 'OTHER']);
    }
  });

  it('a hold that cannot be read gives a sentence with the command that lifts it', async () => {
    const { taskMergeHold } = (await import('../../../../plugin/scripts/orchestrator/cli/projects.mjs')) as any;
    const q = { tasks: [partial(plain), ...waiters()], merge_hold: { tasks: { CUT: { since: 'x' } } } };
    const [line] = jammedItems(q, { ...facts, holdOf: (o: object) => taskMergeHold(q, o) }).display;
    expect(line).toMatch(/\(W1, W2\)\. Its merge hold cannot be read \(\S+ pause --merges --off --task CUT lifts it\)$/);
  });

  it('another next step stays an item', () => {
    expect(jammedItems({ tasks: [partial(), ...waiters()] }, { ...facts, holdOf }).items).toEqual([expect.stringMatching(/resume CUT --reason context/)]);
  });

  it('through the pulse: jammedFor and idleFor read the hold from the queue, for that task only', async () => {
    const { jammedFor } = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs')) as any;
    const { idleFor } = (await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs')) as any;
    const hold = { merge_hold: { tasks: { CUT: { since: OLD, reason: 'asked in chat' } } } };
    const tasks = [partial({ ...plain, review_items: [] }), ...waiters()];
    const state = { slotsFree: 2, startable: 0 };
    const known = { heldIds: new Set(), found: [] };
    expect(jammedFor({ tasks }, state, known).items).toEqual([expect.stringMatching(/^JAMMED CUT: .*Next: .* merge CUT /)]);
    const jammed = jammedFor({ tasks, ...hold }, state, known);
    expect(jammed.items).toEqual([]);
    expect(jammed.display).toEqual([expect.stringMatching(/^JAMMED CUT: .*asked in chat/)]);
    const display: string[] = [];
    expect(idleFor({ tasks: [...tasks, partial({ ...plain, id: 'OTHER' })], ...hold }, display)).toEqual([expect.stringMatching(/^IDLE OTHER /)]);
    expect(display).toEqual([expect.stringMatching(/^IDLE CUT .*asked in chat/)]);
  });
});

// JAM-FALSE-1 (FR-125): three false JAMMED alarms on 17.12.
describe('jammedItems: a parked or worked-on review task is no holder', () => {
  const plain = { delivered_partial: false, merge_commit: null, t_merge: null };
  const deps = () => [task('W1', { depends_on: ['CUT'] }), task('W2', { depends_on: ['CUT'] })];
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

  it('a task held in review by a park blocks its dependants without a JAMMED line (PUSH-CHAT-1)', () => {
    const parked = partial({ ...plain, parked: { by: 'owner', at: OLD, reason: 'later' } });
    expect(jammedItems({ tasks: [parked, ...deps()] }, facts).items).toEqual([]);
    // A park the queue made itself is no merge hold: it keeps its line, as lib/reviewIdle.js keeps its IDLE line.
    const auto = partial({ ...plain, parked: { by: 'auto-unblock', at: OLD } });
    expect(jammedItems({ tasks: [auto, ...deps()] }, facts).items).toEqual([expect.stringMatching(/^JAMMED CUT: /)]);
  });

  it('a live fix round that opened no attempt (continue mode) is no holder until a newer report (KS-S31)', () => {
    const live = partial({ ...plain, resumed: [{ time: ago(40), reason: 'fix' }], report_seen: ago(90) });
    expect(jammedItems({ tasks: [live, ...waiters()] }, facts).items).toEqual([]);
    const reported = partial({ ...plain, resumed: [{ time: ago(40), reason: 'fix' }], report_seen: ago(10) });
    expect(jammedItems({ tasks: [reported, ...waiters()] }, facts).items).toEqual([expect.stringMatching(/^JAMMED CUT: /)]);
  });

  it('a reviewer receive started that has not answered keeps the task from being a holder (KS-S31 round 2)', () => {
    const rev = partial({ ...plain, review_package: 'pkg.md', review_reviewers: ['reviewer'], review_at: ago(10) });
    const rows = [{ agent_id: 'ag1', agent_type: 'reviewer', event: 'start', time: ago(5) }];
    expect(jammedItems({ tasks: [rev, ...waiters()] }, { ...facts, reviewRows: rows }).items).toEqual([]);
    expect(jammedItems({ tasks: [rev, ...waiters()] }, { ...facts, reviewRows: () => rows }).items).toEqual([]);
    // Every reviewer answered: idle again. No rows read: no reviewer is known to run.
    const done = [...rows, { agent_id: 'ag1', agent_type: 'reviewer', event: 'done', track: 'CUT', time: ago(2) }];
    expect(jammedItems({ tasks: [rev, ...waiters()] }, { ...facts, reviewRows: done }).items).toHaveLength(1);
    expect(jammedItems({ tasks: [rev, ...waiters()] }, facts).items).toHaveLength(1);
    expect(jammedItems({ tasks: [rev, ...waiters()] }, { ...facts, reviewRows: () => { throw new Error('unreadable'); } }).items).toHaveLength(1);
  });
});

describe('heldBlockLines (HF-FLOW-A)', () => {
  it('names a held task that blocks waiting tasks, with its files and the unhold command, whatever the slots', () => {
    const q = { tasks: [partial({ hold: { reason: 'owner said', from: OLD } }), ...waiters()] };
    expect(heldBlockLines(q, { now: NOW })).toEqual(['HELD CUT blocks 2 waiting task(s) (lib/shared.js, lib/gates.js); ravenseat pulse-check --unhold CUT']);
    expect(heldBlockLines(q, { now: NOW, heldIds: new Set(['CUT']) })).toHaveLength(1);
  });

  it('nothing for a task that is not held, or blocks nobody', () => {
    expect(heldBlockLines({ tasks: [partial(), ...waiters()] }, { now: NOW })).toEqual([]);
    expect(heldBlockLines({ tasks: [partial({ hold: { reason: 'r', from: OLD } }), task('FREE')] }, { now: NOW })).toEqual([]);
  });
});

describe('jammedItems: many tasks that wait only on dependencies', () => {
  const chain = () => [
    task('ROOT', { status: 'proposed' }),
    task('MID', { depends_on: ['ROOT'] }),
    ...['A', 'B', 'C', 'D'].map((id) => task(id, { depends_on: ['MID'] })),
  ];

  it('one JAMMED line naming the root dependency, from 5 waiting tasks', () => {
    const r = jammedItems({ tasks: chain() }, facts);
    expect(r.items).toEqual([expect.stringMatching(/^JAMMED: 5 waiting task\(s\) wait only on dependencies.*root dependency is ROOT \(proposed\), under 5 of them\. Next: ravenseat explain ROOT$/)]);
    expect(r.ids.size).toBe(0);
  });

  it('nothing under 5, or with the root held', () => {
    expect(jammedItems({ tasks: chain().slice(0, 5) }, facts).items).toEqual([]);
    const held = chain().map((o) => (o.id === 'ROOT' ? { ...o, hold: { reason: 'later', from: OLD } } : o));
    expect(jammedItems({ tasks: held }, facts).items).toEqual([]);
  });

  it('rootsOf follows waiting tasks and stops on a cycle', () => {
    const byId = new Map(chain().map((o) => [o.id, o]));
    expect(rootsOf('MID', byId)).toEqual(['ROOT']);
    const cyc = new Map([
      ['P', task('P', { depends_on: ['Q'] })],
      ['Q', task('Q', { depends_on: ['P'] })],
    ]);
    expect(rootsOf('P', cyc)).toEqual(['Q']);
  });
});
