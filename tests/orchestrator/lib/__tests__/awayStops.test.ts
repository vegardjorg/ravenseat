// =============================================================
// awayStops.test.ts: away mode (JAM-7) in lib/awayStops.js.
//
// Locks: a red-base stop (exit 9) gives one decide item with the override command and "Recommend: X, because Y"; the
// same stop twice gives one item; an id already registered is not filed again; a gate run cut off only by the time budget
// (JAM-1) is no stop and gives no item; the other owner-only stops get their own kind; the card passes the strict owner
// question check (lib/logic/questions.js setQuestion); the morning list puts the stop items first; the merge wiring
// (cli/baseHealth.mjs fileAwayStop) files only in away mode, only a task's own stop, and never exits.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AS = require('../../../../plugin/scripts/orchestrator/lib/awayStops.js');
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js');

/** What cli/baseHealth.mjs prints before exit 9. */
const RED_BASE =
  'STOP: main is red at 385fbb2d3d3f (made red by the merge of KS-S9); JAM-9 is not merged on a red base. Fix the base first.\n' +
  'On the owner\'s word only: ravenseat merge JAM-9 --force-red-base (logged as "base-red-overridden"). Nothing was done.';
/** What cli/merge/mergeChecks.mjs dieGateRed prints. */
const GATE_RED =
  'STOP: GL-7 is not merged. The quick gates were red on this exact commit (abc1234def56). Fix it in a fix round: ravenseat resume GL-7. ' +
  'On the owner\'s word only: ravenseat merge GL-7 --force-red-gate (logged as "gate-red-overridden"). Nothing was done.';
/** JAM-1: a run cut off only by the time budget; merge runs the gates once itself, no STOP. */
const TIME_OUT =
  'The quick gates at abc1234def56 were stopped by the time budget (quick, ravenseat\'s own run at 2026-12-07T02:00:00Z) ' +
  'with no other red command: that is no evidence either way, so merge runs them once now.';

describe('parseStop', () => {
  it('reads a red-base stop: task, kind, override command, tip and exit code', () => {
    const s = AS.parseStop({ text: RED_BASE, exitCode: 9 });
    expect(s).toMatchObject({
      task: 'JAM-9',
      kind: 'red-base',
      override: 'ravenseat merge JAM-9 --force-red-base',
      tip: '385fbb2d3d3f',
      exitCode: 9,
    });
  });

  it('exit 9 with no readable text is still a red base for the task merged', () => {
    expect(AS.parseStop({ text: '', exitCode: 9, task: 'A-1' })).toMatchObject({ task: 'A-1', kind: 'red-base', override: 'ravenseat merge A-1 --force-red-base' });
  });

  it('reads a gate-red stop', () => {
    expect(AS.parseStop({ text: GATE_RED, exitCode: 1 })).toMatchObject({ task: 'GL-7', kind: 'gate-red', override: 'ravenseat merge GL-7 --force-red-gate' });
  });

  it('a gate run cut off only by the time budget (JAM-1) is no stop', () => {
    expect(AS.parseStop({ text: TIME_OUT, exitCode: 0, task: 'GL-7' })).toBeNull();
    expect(AS.questionFile([AS.parseStop({ text: TIME_OUT, exitCode: 0, task: 'GL-7' })])).toEqual({});
  });

  it('reads the other owner-only stops by their flag', () => {
    const partial = 'STOP: P-1 is not merged. Its last receive was a PARTIAL delivery. On the owner\'s word only: ravenseat merge P-1 --allow-partial (logged).';
    const guard = 'STOP: the merge guard stopped queue/G-1 before the merge. Nothing was merged.\n`ravenseat merge G-1 --allow-guard` (logged as "guard-overridden").';
    expect(AS.parseStop({ text: partial })?.kind).toBe('partial');
    expect(AS.parseStop({ text: guard })).toMatchObject({ task: 'G-1', kind: 'guard', override: 'ravenseat merge G-1 --allow-guard' });
  });

  it('a stop with no owner override (a fix round is the way) is no item', () => {
    const merged = 'STOP: X-1 is not merged. The quick gates were red on the merged tree. Fix it in a fix round: ravenseat resume X-1 --reason fix.';
    expect(AS.parseStop({ text: merged, exitCode: 1 })).toBeNull();
  });
});

describe('the decide item', () => {
  it('a red-base stop gives one item with the override command and a recommendation with its reason', () => {
    const file = AS.questionFile([AS.parseStop({ text: RED_BASE, exitCode: 9 })]);
    expect(Object.keys(file)).toEqual(['stop-JAM-9-red-base']);
    const q = file['stop-JAM-9-red-base'];
    expect(q.context).toContain('ravenseat merge JAM-9 --force-red-base');
    expect(q.context).toMatch(/Recommend: .+, because .+/);
    expect(q.choices).toContain(q.recommendation);
    expect(q.choices[0]).toBe(q.recommendation);
  });

  it('the same stop twice gives one item', () => {
    const s = () => AS.parseStop({ text: RED_BASE, exitCode: 9 });
    expect(AS.dedupeStops([s(), s(), null])).toHaveLength(1);
    expect(Object.keys(AS.questionFile([s(), s()]))).toHaveLength(1);
    // A different stop kind on the same task is its own item.
    const both = AS.questionFile([s(), AS.parseStop({ text: GATE_RED.replaceAll('GL-7', 'JAM-9') })]);
    expect(Object.keys(both).sort()).toEqual(['stop-JAM-9-gate-red', 'stop-JAM-9-red-base']);
  });

  it('an item already registered (open or answered) is not filed again', () => {
    const s = AS.parseStop({ text: RED_BASE, exitCode: 9 });
    expect(AS.questionFile([s], { 'stop-JAM-9-red-base': { type: 'question', text: 'x' } })).toEqual({});
  });

  it('the card passes the strict owner question check', () => {
    const file = AS.questionFile([AS.parseStop({ text: RED_BASE, exitCode: 9 }), AS.parseStop({ text: GATE_RED })]);
    const queue: { question?: Record<string, unknown> } = {};
    const r = Q.setQuestion(queue, file, '2026-12-07T03:00:00.000Z', { strict: true });
    expect(r.error).toEqual([]);
    expect(r.set.sort()).toEqual(['stop-GL-7-gate-red', 'stop-JAM-9-red-base']);
  });

  // FIXUSER-6: --allow-partial asks the owner (an override flag); the card recommends the way that needs no dialog.
  it('a PARTIAL stop recommends the resume to DONE (no dialog) and keeps --allow-partial as the other choice', () => {
    const partial = 'STOP: P-1 is not merged. Its last receive was a PARTIAL delivery. On the owner\'s word only: ravenseat merge P-1 --allow-partial (logged).';
    const q = AS.questionFile([AS.parseStop({ text: partial })])['stop-P-1-partial'];
    expect(q.recommendation).toMatch(/to DONE/);
    expect(q.context).toMatch(/no dialog/);
    expect(q.choices).toEqual([q.recommendation, 'Override once: --allow-partial']);
    const r = Q.setQuestion({}, { 'stop-P-1-partial': q }, '2026-12-07T03:00:00.000Z', { strict: true });
    expect(r.error).toEqual([]);
  });

  it('a long task id keeps a valid id of at most 40 characters that ends in the kind', () => {
    const id = AS.stopId('A-VERY-LONG-TASK-ID-THAT-GOES-ON-AND-ON-AND-ON', 'red-base');
    expect(id.length).toBeLessThanOrEqual(40);
    expect(id.endsWith('-red-base')).toBe(true);
    expect(Q.validQuestionId(id)).toBe(true);
  });
});

// JAM-7B: merge files its own owner-only stop (cli/baseHealth.mjs fileAwayStop runs fileStop under the queue lock).
describe('fileStop', () => {
  const NOW = '2026-12-07T03:00:00.000Z';
  const file = (queue: { question?: Record<string, unknown> }, o: Record<string, unknown>) =>
    AS.fileStop(queue, { setQuestion: Q.setQuestion, now: NOW, ...o });

  it('a red-base stop in away mode registers one question, and a second identical stop registers none', () => {
    const queue: { question?: Record<string, { source?: string; category?: string }> } = {};
    const first = file(queue, { away: true, text: RED_BASE, exitCode: 9, task: 'JAM-9' });
    expect(first).toEqual({ filed: ['stop-JAM-9-red-base'], error: [] });
    expect(Object.keys(queue.question ?? {})).toEqual(['stop-JAM-9-red-base']);
    expect(queue.question?.['stop-JAM-9-red-base']).toMatchObject({ source: 'away-stops', category: 'technical' });
    const second = file(queue, { away: true, text: RED_BASE, exitCode: 9, task: 'JAM-9' });
    expect(second).toEqual({ filed: [], error: [] });
    expect(Object.keys(queue.question ?? {})).toHaveLength(1);
  });

  it('files nothing when the owner is not away, or when there is no owner-only stop', () => {
    const queue: { question?: Record<string, unknown> } = {};
    expect(file(queue, { away: false, text: RED_BASE, exitCode: 9, task: 'JAM-9' })).toEqual({ filed: [], error: [] });
    expect(file(queue, { away: true, text: TIME_OUT, exitCode: 0, task: 'GL-7' })).toEqual({ filed: [], error: [] });
    expect(queue.question).toBeUndefined();
  });

  it('an answered stop is not filed again', () => {
    const queue = { question: { 'stop-GL-7-gate-red': { type: 'question', text: 'x' } }, resolved: ['stop-GL-7-gate-red'] };
    expect(file(queue, { away: true, text: GATE_RED, task: 'GL-7' })).toEqual({ filed: [], error: [] });
  });

  it('a refused card is an error and changes nothing', () => {
    const queue: { question?: Record<string, unknown> } = {};
    const refuse = () => ({ set: [], error: ['bad card'] });
    expect(AS.fileStop(queue, { away: true, text: GATE_RED, task: 'GL-7', setQuestion: refuse })).toEqual({ filed: [], error: ['bad card'] });
    expect(queue.question).toBeUndefined();
  });
});

// EX-S19 (JAM-7B review L2): the wiring in cli/baseHealth.mjs fileAwayStop, with its outside world (away mode, the queue
// file, the locked edit, the log) passed in, so nothing here touches a real queue. ownerStop and the red-base guard exit
// right after it with the stop's own code, so it must never exit itself, also not when the lock is busy (die exits 1).
describe('fileAwayStop (the merge wiring)', () => {
  const load = async () => (await import('../../../../plugin/scripts/orchestrator/cli/baseHealth.mjs')).fileAwayStop;
  const world = (o: { away?: boolean; queue?: Record<string, unknown>; edit?: (fn: (q: unknown) => unknown) => unknown } = {}) => {
    const lines: string[] = [];
    const queue = o.queue ?? { tasks: [{ id: 'JAM-9' }], question: {} };
    let edits = 0;
    const io = {
      awayOn: () => o.away ?? true,
      readQueue: () => queue,
      editQueue: (fn: (q: unknown) => unknown) => {
        edits += 1;
        return o.edit ? o.edit(fn) : fn(queue);
      },
      log: (s: string) => lines.push(s),
    };
    return { io, queue, lines, edits: () => edits };
  };

  it('away: files the stop once, prints FILED, and a second identical stop takes no lock', async () => {
    const fileAwayStop = await load();
    const w = world();
    expect(fileAwayStop({ id: 'JAM-9', text: RED_BASE, exitCode: 9 }, w.io)).toEqual(['stop-JAM-9-red-base']);
    expect(w.lines.join('\n')).toMatch(/^FILED stop-JAM-9-red-base /);
    expect(fileAwayStop({ id: 'JAM-9', text: RED_BASE, exitCode: 9 }, w.io)).toEqual([]);
    expect(w.edits()).toBe(1);
  });

  it('not away: files nothing and takes no lock', async () => {
    const fileAwayStop = await load();
    const w = world({ away: false });
    expect(fileAwayStop({ id: 'JAM-9', text: RED_BASE, exitCode: 9 }, w.io)).toEqual([]);
    expect(w.edits()).toBe(0);
    expect(w.lines).toEqual([]);
  });

  it('the batch merge\'s guard (id "batch", no such task) files nothing', async () => {
    const fileAwayStop = await load();
    const w = world();
    expect(fileAwayStop({ id: 'batch', text: RED_BASE.replaceAll('JAM-9', 'batch'), exitCode: 9 }, w.io)).toEqual([]);
    expect(w.edits()).toBe(0);
  });

  it('a busy lock (die exits 1 inside the edit) is a WARNING: no exit, process.exit put back', async () => {
    const fileAwayStop = await load();
    const realExit = process.exit;
    const w = world({
      edit: () => {
        process.exit(1);
        return { filed: [], error: [] };
      },
    });
    expect(fileAwayStop({ id: 'JAM-9', text: RED_BASE, exitCode: 9 }, w.io)).toEqual([]);
    expect(process.exit).toBe(realExit);
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatch(/^WARNING: the away stop item could not be registered \(the queue step stopped \(exit 1\)/);
  });
});

describe('stopsFirst', () => {
  it('puts the away stop items first and keeps the rest in order', () => {
    const items = [{ id: 'Q-1' }, { id: 'stop-A-1-red-base' }, { id: 'Q-2' }, { id: 'stop-B-gate-red' }, { id: 'stop-light' }];
    expect(AS.stopsFirst(items).map((x: { id: string }) => x.id)).toEqual(['stop-A-1-red-base', 'stop-B-gate-red', 'Q-1', 'Q-2', 'stop-light']);
  });
});

// AUTO-UNBLOCK-1: the open stops on a task, so lib/autoUnblock.js parks it while one is open and continues it after.
describe('openStops', () => {
  it('lists the registered stops of the task that are not resolved, by kind', () => {
    const questions = { 'stop-JAM-9-gate-red': {}, 'stop-JAM-9-red-base': {}, 'stop-OTHER-gate-red': {}, 'Q-1': {} };
    expect(AS.openStops('JAM-9', questions, [])).toEqual([
      { id: 'stop-JAM-9-red-base', kind: 'red-base' },
      { id: 'stop-JAM-9-gate-red', kind: 'gate-red' },
    ]);
    expect(AS.openStops('JAM-9', questions, ['stop-JAM-9-red-base'])).toEqual([{ id: 'stop-JAM-9-gate-red', kind: 'gate-red' }]);
    expect(AS.openStops('JAM-9', questions, new Set(['stop-JAM-9-red-base', 'stop-JAM-9-gate-red']))).toEqual([]);
    expect(AS.openStops('JAM-9', null)).toEqual([]);
  });
});
