// REVIEW-PILE (owner 11.12): an answered question closes its block at resolve, and pulse-check lists review tasks
// nobody has touched (RESUME, STUCK, IDLE) instead of staying SILENT for days.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { reviewIdleItems, reentryConflictItems, lastTouch } = require('../../../../plugin/scripts/orchestrator/lib/reviewIdle.js');
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js');

const NOW = Date.parse('2026-12-11T15:00:00Z');
const OLD = '2026-12-11T10:00:00Z';
const task = (id: string, extra: object = {}) => ({ id, status: 'review', review_at: OLD, ...extra });
const qBlock = (ids: string[]) => ({ code: 'track-question', from: OLD, registered: ids });

describe('HF-FLOW-A: merge hold and re-entry conflicts', () => {
  const reentry = { merge_conflict: { source: 'reentry', files: [{ file: 'lib/a.js' }, { file: 'lib/b.js' }] } };

  it('while merges are held an IDLE line is a display line, not an item; RESUME and STUCK stay items', () => {
    const display: string[] = [];
    const q = { resolved: ['A-1'], tasks: [task('B'), task('A', { blocks: [qBlock(['A-1'])] })] };
    expect(reviewIdleItems(q, { now: NOW, mergeHeld: true, display })).toEqual([expect.stringMatching(/^RESUME A /)]);
    expect(display).toEqual([expect.stringMatching(/^IDLE B .*merges are held, so ravenseat merge B waits for the hold to end/)]);
  });

  it('MERGE-HOLD-TASK-1: a task held with --task gets a display line with the reason and no merge as next step; the others keep theirs', () => {
    const holdOf = (o: { id: string }) => (o.id === 'A' ? 'held back from automatic merge: asked in chat' : null);
    for (const mergeHeld of [false, true]) {
      const display: string[] = [];
      const items = reviewIdleItems({ tasks: [task('A'), task('B')] }, { now: NOW, mergeHeld, holdOf, display });
      const held = display.filter((l) => l.startsWith('IDLE A '));
      expect(held).toEqual([expect.stringMatching(/^IDLE A .*in review, nothing open on it; held back from automatic merge: asked in chat/)]);
      expect(held[0]).not.toContain('ravenseat merge A');
      expect(items).toEqual(mergeHeld ? [] : [expect.stringMatching(/^IDLE B .*then ravenseat merge B/)]);
    }
    // Another next step is no merge: it stays an item for a held task.
    expect(reviewIdleItems({ resolved: ['A-1'], tasks: [task('A', { blocks: [qBlock(['A-1'])] })] }, { now: NOW, holdOf })).toEqual([expect.stringMatching(/^RESUME A /)]);
  });

  it('MERGE-HOLD-TASK-1: the STUCK line of a held task gives the reason and no merge; another task keeps its line', () => {
    const stuck = (id: string) => task(id, { blocks: [{ code: 'gate-red', from: OLD }] });
    const items = (hold: string | null) => reviewIdleItems({ tasks: [stuck('A'), stuck('B')] }, { now: NOW, holdOf: (o: { id: string }) => (o.id === 'A' ? hold : null) });
    const free = items(null);
    expect(free[0]).toMatch(/^STUCK A .* or ravenseat unblock A and merge\.$/);
    const held = items('held back from automatic merge: asked in chat');
    expect(held[0]).toMatch(/^STUCK A .*resume A --reason fix\)\. It is held back from automatic merge: asked in chat\.$/);
    expect(held[0]).not.toMatch(/and merge|ravenseat merge/);
    expect(held[1]).toBe(free[1]);
    expect(items('its merge hold cannot be read (x lifts it)')[0]).toMatch(/\. Its merge hold cannot be read \(x lifts it\)\.$/);
  });

  it('HOLD-ANSWER-1: after "Change it" the line gives the hold and the fix round, never the merge; "Do not merge" is a display line', () => {
    const line = (answer: string, extra: object = {}) => {
      const display: string[] = [];
      const q = {
        question: { Q: { text: 'Merge?', choices: ['Merge it', 'Change it', 'Do not merge'] } },
        resolved: ['Q'],
        resolutions: { Q: { time: OLD, answer, tips: { A: 'a'.repeat(40) } } },
        tasks: [task('A', { merge_waiting_on: ['Q'], ...extra })],
      };
      return { items: reviewIdleItems(q, { now: NOW, display }), display };
    };
    const change = line('Change it').items;
    expect(change).toEqual([expect.stringMatching(/^IDLE A .*held from merging: .*"Change it".* resume A --reason fix .*resolve Q --choice 1/)]);
    expect(change[0]).not.toMatch(/nothing open|ravenseat merge A/);
    expect(line('Change it', { blocks: [{ code: 'gate-red', from: OLD }] }).items[0]).toMatch(/^STUCK A .*It is held from merging: .*"Change it"/);
    expect(line('Change it', { blocks: [qBlock(['Q'])] }).items[0]).toMatch(/^RESUME A .*resume A --reason fix/);
    expect(line('Do not merge')).toEqual({ items: [], display: [expect.stringMatching(/^IDLE A .*held from merging: .*"Do not merge"/)] });
    expect(line('looks good, but make it blue')).toEqual({ items: [expect.stringMatching(/^IDLE A .*read the answer to Q: "looks good, but make it blue".* resume A --reason fix /)], display: [] });
    expect(line('Merge it').items[0]).toMatch(/^IDLE A .*nothing open on it.*ravenseat merge A/);
  });

  it('REENTRY CONFLICT for a review task back from a park with a conflict and no agent; no IDLE beside it', () => {
    const q = { tasks: [task('A', reentry)] };
    expect(reentryConflictItems(q, { now: NOW })).toEqual(['REENTRY CONFLICT A: lib/a.js, lib/b.js; Next: ravenseat resume A --reason fix']);
    expect(reviewIdleItems(q, { now: NOW })).toEqual([]);
  });

  it('no REENTRY CONFLICT while an agent or a run works on it, or for a conflict a real merge recorded', () => {
    const running = { id: 'a2', state: 'running', round: 2, reserved: OLD, started: OLD };
    expect(reentryConflictItems({ tasks: [task('A', { ...reentry, attempts: [running] })] }, { now: NOW })).toEqual([]);
    expect(reentryConflictItems({ tasks: [task('A', reentry)] }, { now: NOW, busy: new Set(['A']) })).toEqual([]);
    expect(reentryConflictItems({ tasks: [task('A', { merge_conflict: { files: [{ file: 'x' }] } })] }, { now: NOW })).toEqual([]);
  });
});

describe('HF2-PARK (A4): a park the queue made keeps its lines; an owner park stays quiet', () => {
  const at = '2026-12-11T14:00:00Z';
  const auto = (kind: string) => ({ parked: { by: 'auto-unblock', at, reason: `waits: ${kind}`, wait_on: [kind], wait_kind: kind } });
  it('an auto-parked gate-red task gets its STUCK line and an auto-parked merge-ready one its IDLE line', () => {
    const red = task('R', { ...auto('gate-red'), blocks: [{ code: 'gate-red', from: OLD }] });
    const ready = task('M', auto('merge-ready'));
    expect(reviewIdleItems({ tasks: [red, ready] }, { now: NOW })).toEqual([
      expect.stringMatching(/^STUCK R .*block gate-red/),
      expect.stringMatching(/^IDLE M /),
    ]);
  });
  it('an answered fix-cap question on an auto-parked task gets its RESUME line', () => {
    const block = { code: 'owner-question', from: OLD, to: OLD, registered: ['F.fixcap3'] };
    const q = { resolved: ['F.fixcap3'], tasks: [task('F', { ...auto('fix-cap'), blocks: [block] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([expect.stringMatching(/^RESUME F .*resume F --reason fix/)]);
  });
  it('an owner park (a merge hold) stays quiet, and so does an auto park that still waits on the owner', () => {
    const owner = task('O', { parked: { by: 'owner', at } });
    const waits = task('W', { ...auto('owner'), waiting_on: ['W-1'] });
    expect(reviewIdleItems({ tasks: [owner, waits] }, { now: NOW })).toEqual([]);
    expect(reentryConflictItems({ tasks: [task('O', { parked: { by: 'owner', at }, merge_conflict: { source: 'reentry', files: [{ file: 'x' }] } })] }, { now: NOW })).toEqual([]);
  });
});

describe('reviewIdleItems', () => {
  it('RESUME when every registered question is resolved', () => {
    const q = { resolved: ['A-1'], tasks: [task('A', { blocks: [qBlock(['A-1'])] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([expect.stringMatching(/^RESUME A \(untouched 5 h\).*resume A --reason context/)]);
  });

  it('nothing for a task whose round is reserved or running: a RESUME or IDLE would start a second agent (audit P0-1)', () => {
    const reserved = { id: 'a2', state: 'reserved', round: 2, reserved: OLD };
    const running = { id: 'a2', state: 'running', round: 2, reserved: OLD, started: OLD };
    for (const x of [reserved, running]) {
      const q = { resolved: ['A-1'], tasks: [task('A', { blocks: [qBlock(['A-1'])], attempts: [x] }), task('B', { attempts: [x] })] };
      expect(reviewIdleItems(q, { now: NOW })).toEqual([]);
    }
    const ended = { id: 'a2', state: 'ended', round: 2, reserved: OLD, started: OLD, ended: OLD };
    expect(reviewIdleItems({ tasks: [task('B', { attempts: [ended] })] }, { now: NOW })).toEqual([expect.stringMatching(/^IDLE B /)]);
  });

  it('RESUME at once after the answer, also inside idleMin', () => {
    const q = { resolved: ['A-1'], tasks: [task('A', { review_at: '2026-12-11T14:55:00Z', blocks: [qBlock(['A-1'])] })] };
    expect(reviewIdleItems(q, { now: NOW, idleMin: 60 })).toEqual([expect.stringMatching(/^RESUME A /)]);
  });

  it('nothing while a question on waiting_on is open, even without a block', () => {
    const q = { resolved: [], tasks: [task('A', { waiting_on: ['A-9'] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([]);
    q.resolved = ['A-9'];
    expect(reviewIdleItems(q, { now: NOW })).toEqual([expect.stringMatching(/^IDLE A /)]);
  });

  it('a string remark counts as a touch by its leading ISO time', () => {
    const q = { tasks: [task('A', { remarks: ['2026-12-11T14:50:00.000Z merged with conflicts resolved'] })] };
    expect(reviewIdleItems(q, { now: NOW, idleMin: 60 })).toEqual([]);
  });

  it('nothing while a registered question is still open (the owner\'s, never ACTION)', () => {
    const q = { resolved: ['A-1'], tasks: [task('A', { blocks: [qBlock(['A-1', 'A-2'])] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([]);
  });

  it('STUCK on another open block, IDLE without one', () => {
    const q = { tasks: [task('A', { blocks: [{ code: 'gate-red', from: OLD }] }), task('B')] };
    const out = reviewIdleItems(q, { now: NOW });
    expect(out[0]).toMatch(/^STUCK A .*block gate-red/);
    expect(out[1]).toMatch(/^IDLE B .*merge B/);
  });

  it('nothing within idleMin, for a picked task or outside review', () => {
    const fresh = task('A', { review_at: '2026-12-11T14:30:00Z' });
    const picked = task('B', { picked_by: 'me' });
    const running = { ...task('C'), status: 'running' };
    expect(reviewIdleItems({ tasks: [fresh, picked, running] }, { now: NOW, idleMin: 60 })).toEqual([]);
  });

  it('a closed block counts as no block', () => {
    const q = { tasks: [task('A', { blocks: [{ code: 'gate-red', from: OLD, to: OLD }] })] };
    expect(reviewIdleItems(q, { now: NOW })[0]).toMatch(/^IDLE A/);
  });
});

describe('resolve closes answered question blocks', () => {
  const queue = () => ({
    question: { 'A-1': { q: 'x' }, 'A-2': { q: 'y' } },
    resolved: [] as string[],
    tasks: [
      task('A', { blocks: [qBlock(['A-1', 'A-2'])] }),
      task('B', { blocks: [{ code: 'gate-red', from: OLD }] }),
      { ...task('C', { blocks: [qBlock(['A-1'])] }), status: 'done' },
    ],
  });

  it('keeps the block open until every registered question is answered, then closes it', () => {
    const q: any = queue();
    expect(Q.resolve(q, ['A-1'], { answer: 'yes', now: OLD }).unblocked).toEqual([]);
    expect(q.tasks[0].blocks[0].to).toBeUndefined();
    const r = Q.resolve(q, ['A-2'], { answer: 'no', now: '2026-12-11T11:00:00Z' });
    expect(r.unblocked).toEqual(['A']);
    expect(q.tasks[0].blocks[0].to).toBe('2026-12-11T11:00:00.000Z');
  });

  // U2 (audit P0-4.2): closing it dropped the free-text question from decide.
  it('a track-question block with free text beside the registered question stays open when only the registered one is answered', () => {
    const q: any = { question: { 'A-1': { q: 'x' } }, resolved: [], tasks: [task('A', { blocks: [{ ...qBlock(['A-1']), unfilled: 1 }] })] };
    expect(Q.resolve(q, ['A-1'], { answer: 'yes', now: OLD }).unblocked).toEqual([]);
    expect(q.tasks[0].blocks[0].to).toBeUndefined();
    // Not RESUME either: the free text still waits on the owner's track answer.
    expect(reviewIdleItems(q, { now: NOW })).toEqual([]);
  });

  // U2 (audit P0-4.1): fix-round cap, plateau and a gate that could not run opened the block without `registered`.
  it('an owner-question block without registered closes on its waiting_on question (an older queue)', () => {
    const block = { code: 'owner-question', from: OLD, note: 'fix-round cap 3/3 (A.fixcap4)' };
    const q: any = { question: { 'A.fixcap4': { q: 'x' } }, resolved: [], tasks: [task('A', { waiting_on: ['A.fixcap4'], blocks: [block] })] };
    expect(Q.resolve(q, ['A.fixcap4'], { answer: 'one more', now: OLD }).unblocked).toEqual(['A']);
    expect(q.tasks[0].blocks[0].to).toBe(new Date(OLD).toISOString());
  });

  it('an answered owner-question block names the fix round or receive as the next step, not a context resume', () => {
    const block = { code: 'owner-question', from: OLD, to: OLD, registered: ['A.fixcap1'] };
    const q = { resolved: ['A.fixcap1'], tasks: [task('A', { blocks: [block] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([expect.stringMatching(/^RESUME A .*resume A --reason fix, or ravenseat receive A/)]);
  });

  // V2 (review P1-6): a green receive after the answered gate-broken question is the step it named; RESUME went on
  // on every pulse until the merge.
  it('no RESUME once a receive ran after the answered owner question (review_at or gate_check later than its close)', () => {
    const block = { code: 'owner-question', from: OLD, to: '2026-12-11T11:00:00Z', registered: ['A.gate1'] };
    const later = '2026-12-11T11:30:00Z';
    for (const extra of [{ review_at: later }, { gate_check: { ok: true, at: later } }]) {
      const q = { resolved: ['A.gate1'], tasks: [task('A', { blocks: [block], ...extra })] };
      expect(reviewIdleItems(q, { now: NOW }).join('\n')).not.toMatch(/^RESUME/m);
    }
  });

  // V2 (review P1-6): an answered owner-question block from before U2 (no registered) never got its RESUME.
  it('RESUME for an answered owner-question block without registered (its waiting_on question stands in)', () => {
    const block = { code: 'owner-question', from: OLD, to: OLD };
    const q = { question: { 'A.fixcap4': { q: 'x' } }, resolved: ['A.fixcap4'], tasks: [task('A', { waiting_on: ['A.fixcap4'], blocks: [block] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([expect.stringMatching(/^RESUME A .*the owner answered A\.fixcap4/)]);
  });

  it('leaves other blocks and finished tasks alone', () => {
    const q: any = queue();
    Q.resolve(q, ['A-1', 'A-2'], { answer: 'ok', now: OLD });
    expect(q.tasks[1].blocks[0].to).toBeUndefined();
    expect(q.tasks[2].blocks[0].to).toBeUndefined();
  });
});

describe('AUD-B6-2: a continue round is open, not idle', () => {
  const MIN = 60_000;
  const at = (ms: number) => new Date(ms).toISOString();
  const warm = (minAgo: number, extra: object = {}) =>
    task('W', {
      review_at: at(NOW - 120 * MIN),
      report_received: at(NOW - 120 * MIN),
      resumed: [{ round: 3, reason: 'fix', mode: 'continue', time: at(NOW - minAgo * MIN) }],
      ...extra,
    });

  it('red first: receive 120 min ago plus a continue round 10 min ago is not IDLE and names the open round', () => {
    const display: string[] = [];
    const out = reviewIdleItems({ tasks: [warm(10)] }, { now: NOW, display });
    expect(out.join('\n')).not.toMatch(/IDLE/);
    expect(out).toEqual([]);
    expect(display).toEqual([`OPEN W: continue round r3 open since ${at(NOW - 10 * MIN)}, no delivery yet.`]);
  });

  it('lastTouch reads each resumed time (the list itself parsed as NaN)', () => {
    expect(lastTouch(warm(10))).toBe(NOW - 10 * MIN);
  });

  it('an open continue round past idleMin is a stale-round line, never "nothing open ... merge"', () => {
    const out = reviewIdleItems({ tasks: [warm(90)] }, { now: NOW });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^STALE ROUND W \(untouched 90 min\): continue round r3 open since .*, no delivery yet\./);
    expect(out[0]).not.toMatch(/merge W/);
  });

  it('a legacy entry with no mode and no attempt of its round is open too (the slot-hold rule); with its attempt it is not', () => {
    const legacy = (extra: object = {}) =>
      warm(10, { resumed: [{ round: 3, reason: 'fix', time: at(NOW - 10 * MIN) }], ...extra });
    const display: string[] = [];
    expect(reviewIdleItems({ tasks: [legacy()] }, { now: NOW, display })).toEqual([]);
    expect(display).toEqual([`OPEN W: continue round r3 open since ${at(NOW - 10 * MIN)}, no delivery yet.`]);
    const withAttempt = legacy({ attempts: [{ id: 'a3', round: 3, state: 'ended', outcome: 'abandoned', reserved: at(NOW - 10 * MIN) }] });
    const shown: string[] = [];
    reviewIdleItems({ tasks: [withAttempt] }, { now: NOW, display: shown });
    expect(shown).toEqual([]);
  });

  it('an explicit mode "new" round is never OPEN (only a continue round is)', () => {
    const display: string[] = [];
    const fresh = warm(10, { resumed: [{ round: 3, reason: 'fix', mode: 'new', time: at(NOW - 10 * MIN) }] });
    expect(reviewIdleItems({ tasks: [fresh] }, { now: NOW, display })).toEqual([]);
    expect(display).toEqual([]);
  });

  it('a resume after an answered owner block closed is a step: no RESUME line for it (stepSince reads resumed)', () => {
    const block = { code: 'owner-question', from: OLD, to: '2026-12-11T11:00:00Z', registered: ['W.fixcap1'] };
    const base = { review_at: OLD, report_received: OLD, blocks: [block] };
    const before = reviewIdleItems({ resolved: ['W.fixcap1'], tasks: [task('W', base)] }, { now: NOW });
    expect(before).toEqual([expect.stringMatching(/^RESUME W/)]);
    const resumed = task('W', { ...base, resumed: [{ round: 2, reason: 'fix', mode: 'new', time: '2026-12-11T11:30:00Z' }] });
    expect(reviewIdleItems({ resolved: ['W.fixcap1'], tasks: [resumed] }, { now: NOW }).join('\n')).not.toMatch(/^RESUME/m);
  });

  it('a delivery after the continue round closes it: back to the IDLE line', () => {
    const out = reviewIdleItems({ tasks: [warm(90, { report_received: at(NOW - 80 * MIN) })] }, { now: NOW });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^IDLE W/);
  });
});
