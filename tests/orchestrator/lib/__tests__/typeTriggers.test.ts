// =============================================================
// typeTriggers.test.ts: a task type makes its own task after a merge or on a schedule (lib/typeTriggers.js). The state file is a
// real one in a temp folder; the queue is an object and the clock a number. The form and the owner's yes through the board's save
// are in boardTaskTypes.test.ts, the pulse itself in pulseHoldEdit.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const TG = require(`${LIB}/typeTriggers.js`) as any;
const PR = require(`${LIB}/queueProposals.js`) as any;

const temps: string[] = [];
afterAll(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-03-02T08:00:00Z'); // node-safety-ok: a fixed text

/** A project with these types and a clock. `pulse(ms)` moves the clock and takes one look. */
function project(taskTypes: object) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-triggers-'));
  temps.push(folder);
  const cfg: any = { taskTypes };
  const queue: any = { tasks: [] };
  const p = {
    folder, cfg, queue, now: T0, writes: 0, breakWrite: false,
    file: path.join(folder, TG.FILE),
    state: () => JSON.parse(fs.readFileSync(p.file, 'utf8')),
    merge: (id: string, more: object = {}) => queue.tasks.push({ id, status: 'done', class: 'K', merge_commit: `c-${id}`, t_merge: new Date(p.now).toISOString(), changed_files: ['src/a.js'], ...more }),
    pulse: (ms = 0): string[] => {
      p.now += ms;
      const before = JSON.stringify(queue);
      const edit = (fn: any) => {
        const answer = fn(queue);
        if (p.breakWrite) {
          queue.tasks = JSON.parse(before).tasks;
          throw new Error('the disk is full');
        }
        p.writes += 1;
        return answer;
      };
      return TG.tick({ folder, cfg, queue, edit, now: p.now, dayOf: (iso: string) => String(iso).slice(0, 10) }).lines;
    },
    made: () => queue.tasks.filter((o: any) => String(o.added_by ?? '').startsWith(TG.BY)),
    close: (id: string) => { queue.tasks.find((o: any) => o.id === id).status = 'done'; },
  };
  return p;
}
const weekly = { base: 'K', triggers: [{ on: 'schedule', every: '7d', title: 'Look at the dependencies', mission: 'List the old ones.' }] };
const onMerge = (more: object = {}) => ({ base: 'D', triggers: [{ on: 'merge', ...more }] });

describe('criterion 1: a merge and a schedule each make one proposal', () => {
  it('a merge: one proposal that names what was merged, and none for the same merge again', () => {
    const p = project({ docs: onMerge({ paths: ['src/**'], title: 'Check the docs', mission: 'Read what changed.' }) });
    p.merge('OLD');
    expect(p.pulse()).toEqual([]); // what is merged before the trigger is seen is past
    p.merge('A-1', { project: 'site' });
    p.merge('B-1', { changed_files: ['docs/x.md'] });
    expect(p.pulse(HOUR)).toEqual(['TRIGGER docs: made DOCS-AUTO-1 after the merge of A-1 (c-A-1), a proposal.']);
    expect(p.made()).toEqual([expect.objectContaining({
      id: 'DOCS-AUTO-1', status: 'proposed', class: 'D', type: 'docs', project: 'site', title: 'Check the docs',
      mission: 'Read what changed.\n\nThe task type docs made this task by itself, after the merge of A-1 (c-A-1).',
    })]);
    p.close('DOCS-AUTO-1');
    expect([p.pulse(HOUR), p.pulse(DAY)]).toEqual([[], []]);
    expect(p.made()).toHaveLength(1);
  });

  it('a schedule: at the first look after it is due, and one task after a long pause', () => {
    const p = project({ deps: weekly });
    expect([p.pulse(), p.pulse(6 * DAY)]).toEqual([[], []]);
    expect(p.pulse(DAY)).toEqual(['TRIGGER deps: made DEPS-AUTO-1 on its schedule, every 7d, a proposal.']);
    expect(p.made()[0]).toMatchObject({ status: 'proposed', class: 'K', title: 'Look at the dependencies' });
    p.close('DEPS-AUTO-1');
    expect(p.pulse(60 * DAY)).toHaveLength(1);
    p.close('DEPS-AUTO-2');
    expect(p.pulse(HOUR)).toEqual([]);
    expect(p.made().map((o: any) => o.id)).toEqual(['DEPS-AUTO-1', 'DEPS-AUTO-2']);
  });

  it('a merge that still runs its checks is read when its record is written', () => {
    const p = project({ docs: onMerge() });
    p.pulse();
    p.merge('A-1', { verification: { sha: 'c-before' } });
    expect(p.pulse(HOUR)).toEqual([]);
    p.queue.tasks[0].verification.sha = 'c-A-1';
    expect(p.pulse(HOUR)).toHaveLength(1);
  });

  it('nothing is read or written without a trigger, and a look with no news writes nothing', () => {
    const none = project({ docs: { base: 'K' } });
    none.merge('A-1');
    none.pulse();
    expect(fs.readdirSync(none.folder)).toEqual([]);
    const p = project({ docs: onMerge() });
    p.pulse();
    const before = fs.statSync(p.file).mtimeMs;
    p.pulse(HOUR);
    expect([p.writes, fs.statSync(p.file).mtimeMs]).toEqual([0, before]);
  });
});

describe('criterion 2: the limits', () => {
  it('one open task for a trigger: later merges wait for it, and then give one task', () => {
    const p = project({ docs: onMerge() });
    p.pulse();
    p.merge('A-1');
    p.pulse(HOUR);
    p.merge('A-2');
    p.pulse(HOUR);
    p.merge('A-3');
    expect(p.pulse(DAY)).toEqual([]);
    expect(p.made()).toHaveLength(1);
    // Packed into another task it is still open.
    Object.assign(p.made()[0], { status: 'cancelled' });
    p.queue.tasks.push({ id: 'PACK', status: 'waiting', merged_from: ['DOCS-AUTO-1'] });
    expect(p.pulse(HOUR)).toEqual([]);
    p.close('PACK');
    expect(p.pulse(HOUR)).toEqual(['TRIGGER docs: made DOCS-AUTO-2 after the merge of A-2 (c-A-2), A-3 (c-A-3), a proposal.']);
  });

  it('a schedule that is due while its task is open makes no second one', () => {
    const p = project({ deps: weekly });
    p.pulse();
    p.pulse(7 * DAY);
    expect([p.pulse(7 * DAY), p.pulse(7 * DAY)]).toEqual([[], []]);
    expect(p.made()).toHaveLength(1);
  });

  it('three a day in all: one line, and the rest is made the next day', () => {
    const p = project(Object.fromEntries(['t1', 't2', 't3', 't4', 't5'].map((n) => [n, onMerge()])));
    p.pulse();
    p.merge('M-1');
    const first = p.pulse(HOUR);
    expect(first).toHaveLength(4);
    expect(first[3]).toBe('TRIGGER: 3 tasks were made by task types today, which is the most for a day. Tried again tomorrow: t4/merge/1, t5/merge/1.');
    p.made().forEach((o: any) => p.close(o.id));
    p.merge('M-2');
    expect(p.pulse(HOUR)).toEqual([]);
    fs.rmSync(p.file); // without its memory the day is still counted, from the queue
    p.pulse(HOUR);
    p.merge('M-3');
    expect(p.pulse(HOUR)).toHaveLength(1);
    expect(p.made()).toHaveLength(3);
    p.pulse(DAY);
    expect(p.made()).toHaveLength(6);
  });

  it.each([
    ['the task itself', {}],
    ['a proposal of its track', { added_by: 'DOCS-AUTO-1' }],
    ['a proposal of a later round of its track', { added_by: 'DOCS-AUTO-1-r2' }],
    ['a fix of it', { fixes: ['DOCS-AUTO-1'] }],
    ['a rest of it', { split_from: 'DOCS-AUTO-1' }],
    ['a pack with it', { merged_from: ['X', 'DOCS-AUTO-1'] }],
    ['a fix of a proposal of it', { fixes: 'CHILD' }],
  ])('never set off by a task from a trigger: %s', (_what, from) => {
    const p = project({ docs: onMerge() });
    p.pulse();
    p.merge('A-1');
    p.pulse(HOUR);
    const [own] = p.made();
    if (Object.keys(from).length) {
      own.status = 'done';
      p.queue.tasks.push({ id: 'CHILD', status: 'cancelled', added_by: 'DOCS-AUTO-1' });
      p.merge('NEXT', from);
    } else Object.assign(own, { status: 'done', merge_commit: 'c-own', t_merge: new Date(p.now).toISOString(), changed_files: ['src/b.js'] });
    expect(p.pulse(DAY)).toEqual([]);
    expect(p.made()).toHaveLength(1);
  });

  it('a task from a trigger that has left the queue is still known', () => {
    const p = project({ docs: onMerge() });
    p.pulse();
    p.merge('A-1');
    p.pulse(HOUR);
    p.queue.tasks = [];
    p.merge('NEXT', { fixes: ['DOCS-AUTO-1'] });
    expect(p.pulse(DAY)).toEqual([]);
  });
});

describe('criterion 3: a task starts by itself only when the owner set it for the type', () => {
  const starts = () => ({ base: 'K', triggers: [{ on: 'schedule', every: '1d', start: true }] });

  it('start in the file alone is no yes, whoever wrote it: a proposal, and what to do is said', () => {
    const p = project({ deps: starts() });
    p.pulse();
    expect(p.pulse(DAY)).toEqual(['TRIGGER deps: made DEPS-AUTO-1 on its schedule, every 1d, a proposal. It does not start by itself: save the type deps in Settings > Task types on the board to say yes to that.']);
    expect(p.made()[0].status).toBe('proposed');
  });

  it('with the yes it is approved at once; any change of the type after that takes the yes away', () => {
    const p = project({ deps: starts() });
    expect(TG.keepStart(p.folder, 'deps', p.cfg.taskTypes.deps)).toBeNull();
    p.pulse();
    expect(p.pulse(DAY)).toEqual(['TRIGGER deps: made DEPS-AUTO-1 on its schedule, every 1d, approved, as you set for this type.']);
    expect(p.made()[0]).toMatchObject({ status: 'waiting', approved: new Date(p.now).toISOString() });
    p.close('DEPS-AUTO-1');
    p.cfg.taskTypes.deps = { ...starts(), mission: 'Also do this.' };
    p.pulse(DAY);
    expect(p.made()[1].status).toBe('proposed');
  });

  it('a save without start takes the yes away, also for the old text put back', () => {
    const p = project({ deps: starts() });
    TG.keepStart(p.folder, 'deps', p.cfg.taskTypes.deps);
    TG.keepStart(p.folder, 'deps', { base: 'K' });
    p.pulse();
    p.pulse(DAY);
    expect(p.made()[0].status).toBe('proposed');
  });

  it('the rules that accept proposals by themselves leave it to the owner', () => {
    const p = project({ deps: weekly });
    p.pulse();
    p.pulse(7 * DAY);
    const rules = { enabled: true, classes: ['K', 'U', 'D', 'D+'], maxEstimateMin: null, maxValue: null };
    const decide = (o: object) => PR.autoAcceptDecision(o, rules, { protectedPaths: [], openLegalPlans: new Set(), tasks: p.queue.tasks });
    expect(decide({ ...p.made()[0], added_by: 'A-1' }).accept).toBe(true);
    expect(decide(p.made()[0]).accept).toBe(false);
  });
});

describe('criterion 4: a damaged state file makes nothing and says so', () => {
  it.each([
    ['not JSON', '{"version": 1,'],
    ['empty', ''],
    ['another shape', '{"version":1,"rows":[]}'],
    ['a time that is none', JSON.stringify({ version: 1, yes: {}, seen: null, rows: { 'deps/schedule/1': { at: 'soon', last: null, waiting: [] } }, made: [], family: [], capSaid: null })],
  ])('%s', (_what, text) => {
    const p = project({ deps: weekly, docs: onMerge() });
    p.pulse();
    p.merge('A-1');
    fs.writeFileSync(p.file, text);
    const [line, ...more] = p.pulse(30 * DAY);
    expect(more).toEqual([]);
    expect(line).toContain(`TRIGGER: no task type made a task: ${p.file} is damaged. Delete the file to start again`);
    expect([p.made(), p.writes, fs.readFileSync(p.file, 'utf8')]).toEqual([[], 0, text]);
    expect(TG.view({ folder: p.folder, cfg: p.cfg, queue: p.queue }).fault).toContain('is damaged, so no trigger makes a task');
    expect(TG.keepStart(p.folder, 'deps', { base: 'K', triggers: [{ on: 'merge', start: true }] })).toContain('is damaged');
    // What the line says to do works, and gives no flood.
    fs.rmSync(p.file);
    expect(p.pulse()).toEqual([]);
    expect(p.pulse(7 * DAY)).toHaveLength(1);
  });
});

describe('a clock that was changed, a broken interval, a write that fails', () => {
  it('a clock set back: the count starts again, it neither runs at once nor stands still', () => {
    const p = project({ deps: weekly });
    p.pulse();
    p.pulse(7 * DAY);
    p.close('DEPS-AUTO-1');
    expect([p.pulse(-300 * DAY), p.pulse(6 * DAY)]).toEqual([[], []]);
    expect(p.pulse(DAY)).toHaveLength(1);
  });

  it('a clock set far ahead gives one task', () => {
    const p = project({ deps: weekly });
    p.pulse();
    expect(p.pulse(3000 * DAY)).toHaveLength(1);
    p.close('DEPS-AUTO-1');
    expect(p.pulse(-3000 * DAY)).toEqual([]);
  });

  it('a broken interval makes nothing, and the other triggers go on', () => {
    const p = project({ deps: { base: 'K', triggers: [{ on: 'schedule', every: '0d' }, { on: 'schedule', every: 'often' }, { on: 'merge' }] } });
    p.pulse();
    expect(p.pulse(90 * DAY)).toEqual([]);
    p.merge('A-1');
    expect(p.pulse(HOUR)).toHaveLength(1);
  });

  it('a queue that could not be written: one line, and the merge is tried again', () => {
    const p = project({ docs: onMerge() });
    p.pulse();
    p.merge('A-1');
    p.breakWrite = true;
    expect(p.pulse(HOUR)).toEqual(['TRIGGER: no task type made a task: the disk is full.']);
    p.breakWrite = false;
    expect(p.pulse(HOUR)).toHaveLength(1);
    expect(p.made()).toHaveLength(1);
  });

  it('a type that is off makes nothing, and turned on again it counts from then', () => {
    const p = project({ deps: weekly, docs: onMerge() });
    p.pulse();
    p.queue.taskTypes = { deps: { off: true }, docs: { off: true } };
    p.merge('A-1');
    expect(p.pulse(30 * DAY)).toEqual([]);
    delete p.queue.taskTypes;
    expect([p.pulse(HOUR), p.pulse(DAY)]).toEqual([[], []]);
    expect(p.pulse(6 * DAY)).toHaveLength(1);
  });
});
