// =============================================================
// queueArchive.test.ts: done and cancelled tasks older than history.archiveDoneAfterDays move from queue.json to
// <dataFolder>/queue-archive/, one file per month (lib/queueArchive.js, owner decision B5, ARCHIVE-SHARDS-1).
//
// Locks: which tasks move (terminal, untouched for N days, no open task depends on them or fixes them, no QA waiting);
// the archive is written before the queue lets go of them, so a crash in between leaves a task in both places, which
// the next pass and every reader handle without a duplicate; a broken archive is never written over and nothing moves;
// queue.archived keeps each moved id and its status; lookups and the read-only view find archived tasks; restore brings
// one back for a new dependency; the owner log records nothing for a pass and stops on nothing it moved.
// QUEUE-ARCHIVE-3: one test per reader family (board, statistics, stats rounds, catalog, checks, since, inspection,
// resolutions) that a task moved to the archive still counts or shows (the end of this file).
// =============================================================
import { execFileSync, spawn } from 'node:child_process';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QA = require('../../../../plugin/scripts/orchestrator/lib/queueArchive.js') as any;
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
const OL = require('../../../../plugin/scripts/orchestrator/lib/ownerLog.js') as any;
const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js') as any;
const RC = require('../../../../plugin/scripts/orchestrator/lib/roundCause.js') as any;
const CAT = require('../../../../plugin/scripts/orchestrator/lib/catalog.js') as any;
const RPR = require('../../../../plugin/scripts/orchestrator/lib/recipePrecision.js') as any;
const ST = require('../../../../plugin/scripts/orchestrator/lib/store/index.js') as any;
const INSP = require('../../../../plugin/scripts/orchestrator/lib/inspection.js') as any;
const FSIG = require('../../../../plugin/scripts/orchestrator/lib/failureSignature.js') as any;
const KBG = require('../../../../plugin/scripts/orchestrator/lib/knownBugGate.js') as any;
const KS = require('../../../../plugin/scripts/orchestrator/lib/kickstart.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-12T12:00:00.000Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
let folder = '';
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-archive-'));
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const task = (id: string, o: Record<string, unknown> = {}) => ({
  id, title: id, class: 'K', status: 'done', added_at: ago(60), started: ago(59), done: ago(58), depends_on: [], ...o,
});
// Every finished task in a fixture was first seen finished long ago (queue.terminal_since), unless a test says otherwise.
const queueOf = (tasks: any[], extra: Record<string, unknown> = {}) => ({
  tasks,
  changelog: [],
  terminal_since: Object.fromEntries(tasks.filter((t) => ['done', 'cancelled'].includes(t.status)).map((t) => [t.id, ago(58)])),
  ...extra,
});
const ids = (q: any) => q.tasks.map((t: any) => t.id);
const MARKER = 'queue-archive.json';
const KEPT = 'queue-archive-before-months.json';
const fileText = (name: string) => fs.readFileSync(path.join(folder, name), 'utf8');
const month = (name: string) => JSON.parse(fileText(`queue-archive/${name}.json`));

describe('candidates', () => {
  it('done and cancelled tasks untouched for more than N days; open ones, recent ones and N = null never', () => {
    const q = queueOf([
      task('OLD'),
      task('GONE', { status: 'cancelled', done: undefined }),
      task('NEW', { done: ago(5) }),
      task('OPEN', { status: 'waiting', done: undefined }),
      task('RUN', { status: 'running', done: undefined }),
    ]);
    expect(QA.candidates(q, { days: 30, now: NOW }).map((t: any) => t.id)).toEqual(['OLD', 'GONE']);
    expect(QA.candidates(q, { days: null, now: NOW })).toEqual([]);
  });

  it('a task an open task depends on, fixes or is a QA fix of, and a done task with QA waiting, stay', () => {
    const q = queueOf([
      task('DEP'),
      task('FIXED'),
      task('QAORIG'),
      task('QA', { qa_status: 'waiting' }),
      task('FREE'),
      task('A', { status: 'waiting', done: undefined, depends_on: ['DEP'], fixes: ['FIXED'], qa_original: 'QAORIG' }),
    ]);
    expect(QA.candidates(q, { days: 30, now: NOW }).map((t: any) => t.id)).toEqual(['FREE']);
  });

  it('a part folded into an open host stays; once the host is done it can move (audit P0-3)', () => {
    const part = task('PART', { status: 'cancelled', done: undefined, folded_into: 'HOST' });
    const open = queueOf([part, task('HOST', { status: 'waiting', done: undefined })]);
    expect(QA.candidates(open, { days: 1, now: NOW }).map((t: any) => t.id)).toEqual([]);
    const closed = queueOf([part, task('HOST')]);
    expect(QA.candidates(closed, { days: 1, now: NOW }).map((t: any) => t.id).sort()).toEqual(['HOST', 'PART']);
  });

  it('a task without a time stays', () => {
    expect(QA.candidates(queueOf([{ id: 'NOTIME', status: 'done' }]), { days: 30, now: NOW })).toEqual([]);
  });

  it('ARCHIVE-GATE-1: gate and kickstart tasks move like any other (their readers read the archive)', () => {
    const q = queueOf([
      task('GATE-1', { status: 'cancelled', labels: ['gate'] }),
      task('KICK', { status: 'cancelled', labels: ['kickstart'] }),
    ]);
    expect(QA.candidates(q, { days: 30, now: NOW }).map((t: any) => t.id)).toEqual(['GATE-1', 'KICK']);
  });

  it('a changelog entry (or an undo) that touched the task recently keeps it: it can still be undone', () => {
    const q = queueOf([task('OLD'), task('OTHER')], {
      changelog: [
        { nr: 1, at: ago(2), by: 'owner', action: 'set', changes: [{ id: 'OLD', field: 'status', before: 'waiting', after: 'done' }] },
        { nr: 2, at: ago(90), by: 'owner', action: 'set', changes: [{ id: 'OTHER', field: 'value' }], undone: { at: ago(1), by: 'owner' } },
      ],
    });
    expect(QA.candidates(q, { days: 30, now: NOW })).toEqual([]);
  });
});

describe('terminal_since: a cancel leaves no time on the task, so the archive counts from when it first saw it finished', () => {
  it('a finished task not seen before is stamped now and stays; it moves N days later; an open one again loses its stamp', () => {
    const q: any = queueOf([task('OLD'), task('BACK', { status: 'waiting', done: undefined })], {
      terminal_since: { BACK: ago(90) },
    });
    expect(QA.archiveDone(q, { folder, days: 30, now: NOW }).moved).toEqual([]);
    expect(q.terminal_since).toEqual({ OLD: new Date(NOW).toISOString() });
    expect(QA.archiveDone(q, { folder, days: 30, now: NOW + 31 * DAY }).moved).toEqual(['OLD']);
    expect(q.terminal_since).toEqual({});
  });

  it('any other time on the task (a QA close) counts as a touch', () => {
    const q = queueOf([task('OLD', { qa_closed_at: ago(1) })]);
    expect(QA.candidates(q, { days: 30, now: NOW })).toEqual([]);
  });
});

describe('the kept copy (the board reads the archive at every state rebuild)', () => {
  const put = (...names: string[]) => fs.writeFileSync(QA.archiveFile(folder), QA.archiveText(names.map((n) => task(n, { files: ['a.js'] }))));
  /** The real file system, with the reads counted; during: runs after a read, before the reader looks at the file again. */
  const counting = (during = () => undefined as unknown) => {
    const io = {
      reads: 0,
      statSync: (f: string) => fs.statSync(f),
      readdirSync: (f: string) => fs.readdirSync(f),
      readFileSync: (f: string, enc: BufferEncoding) => {
        io.reads += 1;
        const text = fs.readFileSync(f, enc);
        during();
        return text;
      },
    };
    return io;
  };
  const read = (fsImpl: object) => QA.load(folder, { fsImpl }).tasks.map((t: any) => t.id);

  it('the file is read once, and again only when its time or its size changed', () => {
    put('A');
    const io = counting();
    expect([read(io), read(io), read(io)]).toEqual([['A'], ['A'], ['A']]);
    expect(io.reads).toBe(1);
    const { atime, mtime } = fs.statSync(QA.archiveFile(folder));
    put('A', 'B');
    fs.utimesSync(QA.archiveFile(folder), atime, mtime); // the size alone
    expect(read(io)).toEqual(['A', 'B']);
    put('A', 'C');
    fs.utimesSync(QA.archiveFile(folder), atime, new Date(mtime.getTime() + 5000)); // the time alone
    expect(read(io)).toEqual(['A', 'C']);
    expect(io.reads).toBe(3);
  });

  it('no reader can change it: not a task from load, nor what lies inside one from withArchive or lookup', () => {
    put('A');
    QA.load(folder);
    expect(() => (QA.load(folder).tasks[0].title = 'x')).toThrow(TypeError);
    expect(() => QA.load(folder).tasks.push({})).toThrow(TypeError);
    const joined = QA.withArchive({ tasks: [] }, folder).tasks[0];
    joined.title = 'x'; // the reader's own copy of the task
    expect(() => joined.files.push('b.js')).toThrow(TypeError);
    expect(() => QA.lookup(folder, 'A').files.push('b.js')).toThrow(TypeError);
    expect(QA.load(folder).tasks[0]).toMatchObject({ title: 'A', files: ['a.js'] });
  });

  it('a task that comes back to the queue can be changed there, and the kept copy is as it was', () => {
    put('A');
    QA.load(folder);
    const q: any = { tasks: [], archived: { A: 'done' } };
    expect(QA.restore(q, folder, ['A']).restored).toEqual(['A']);
    q.tasks[0].files.push('b.js');
    expect(QA.load(folder).tasks[0].files).toEqual(['a.js']);
  });

  it('replaced while it was read: the answer is what was read, and it is not kept', () => {
    put('A');
    const io = counting(() => io.reads === 1 && put('A', 'B'));
    expect(read(io)).toEqual(['A']);
    expect(read(io)).toEqual(['A', 'B']);
    expect(io.reads).toBe(2);
  });

  it('broken after a good read, then gone, then good: each time the answer of the file as it is', () => {
    put('A');
    QA.load(folder);
    fs.writeFileSync(QA.archiveFile(folder), '{ broken');
    expect(QA.load(folder)).toMatchObject({ state: 'broken', tasks: [], error: expect.stringContaining('does not parse') });
    fs.rmSync(QA.archiveFile(folder));
    expect(QA.load(folder)).toEqual({ state: 'missing', tasks: [], questions: {} });
    put('B');
    expect(QA.load(folder)).toMatchObject({ state: 'ok', tasks: [{ id: 'B' }] });
  });
});

describe('archiveDone', () => {
  it('moves the tasks to the current month file, keeps their ids and status in queue.archived, and says which moved', () => {
    const q = queueOf([task('OLD'), task('GONE', { status: 'cancelled' }), task('OPEN', { status: 'waiting', done: undefined })]);
    const r = QA.archiveDone(q, { folder, days: 30, now: NOW });
    expect(r.moved).toEqual(['OLD', 'GONE']);
    expect(ids(q)).toEqual(['OPEN']);
    expect(q.archived).toEqual({ OLD: 'done', GONE: 'cancelled' });
    const file = month('2026-11');
    expect(file.version).toBe(1);
    expect(file.tasks.map((t: any) => t.id)).toEqual(['OLD', 'GONE']);
    expect(file.tasks[0].archived_at).toBe(new Date(NOW).toISOString());
    expect(file.tasks[0].title).toBe('OLD');
  });

  it('nothing to move: no archive file is written', () => {
    const q = queueOf([task('NEW', { done: ago(1) })]);
    expect(QA.archiveDone(q, { folder, days: 30, now: NOW }).moved).toEqual([]);
    expect(fs.existsSync(path.join(folder, 'queue-archive.json'))).toBe(false);
    expect(q.archived).toBeUndefined();
  });

  it('a crash after the archive write (the task in both files): no duplicate in the view, and the next pass replaces it', () => {
    const q = queueOf([task('OLD')]);
    const copy = JSON.parse(JSON.stringify(q));
    QA.archiveDone(copy, { folder, days: 30, now: NOW }); // archive written, but this queue copy is "never published"
    const view = QA.withArchive(q, folder);
    expect(view.tasks.map((t: any) => t.id)).toEqual(['OLD']);
    expect(view.tasks[0].archived).toBeUndefined(); // the queue's own copy wins
    QA.archiveDone(q, { folder, days: 30, now: NOW + 1000 });
    expect(month('2026-11').tasks.map((t: any) => t.id)).toEqual(['OLD']);
    expect(ids(q)).toEqual([]);
  });

  it('a broken archive file is never written over, and nothing leaves the queue', () => {
    fs.writeFileSync(path.join(folder, 'queue-archive.json'), '{ broken');
    const q = queueOf([task('OLD')]);
    const r = QA.archiveDone(q, { folder, days: 30, now: NOW });
    expect(r.moved).toEqual([]);
    expect(r.error).toMatch(/does not parse/);
    expect(ids(q)).toEqual(['OLD']);
    expect(fs.readFileSync(path.join(folder, 'queue-archive.json'), 'utf8')).toBe('{ broken');
  });

  it('an archive with a newer version, or one that is no number, is never written over; it can still be read', () => {
    const file = path.join(folder, 'queue-archive.json');
    for (const version of [3, 'two', null]) {
      const text = JSON.stringify({ version, tasks: [task('KEPT')] });
      fs.writeFileSync(file, text);
      const q = queueOf([task('OLD')]);
      let staged = 0;
      for (const save of [null, () => staged++]) {
        const r = QA.archiveDone(q, { folder, days: 30, now: NOW, save });
        expect(r.moved).toEqual([]);
        expect(r.error).toMatch(/^queue-archive\.json has .*newer Ravenseat.*: update the plugin\. The file was not changed\.$/);
      }
      expect(staged).toBe(0);
      expect(ids(q)).toEqual(['OLD']);
      expect(fs.readFileSync(file, 'utf8')).toBe(text);
      expect(QA.lookup(folder, 'KEPT')).toMatchObject({ id: 'KEPT' });
      expect(QA.stats(folder)).toMatchObject({ state: 'ok', tasks: 1, newer: expect.stringMatching(/update the plugin/) });
    }
    // A shape this version does not know: the text says update, not that the file is broken.
    fs.writeFileSync(file, '{"version":3,"years":{}}');
    expect(QA.archiveDone(queueOf([task('OLD')]), { folder, days: 30, now: NOW }).error).toContain('has version 3, written by a newer Ravenseat');
    // doctor says to update, never to put an older copy back.
    const [row] = SV.historyLines({}, { cli: 'ravenseat', archive: QA.stats(folder) });
    expect(row).toMatchObject({ status: 'WARN', message: expect.stringContaining('written by a newer Ravenseat'), fix: 'update the plugin' });
  });

  it('an archive without a version is written as before', () => {
    fs.writeFileSync(path.join(folder, 'queue-archive.json'), JSON.stringify({ tasks: [task('KEPT')] }));
    const r = QA.archiveDone(queueOf([task('OLD')]), { folder, days: 30, now: NOW });
    expect(r).toMatchObject({ moved: ['OLD'] });
    expect(r.error).toBeUndefined();
    expect(QA.load(folder).tasks.map((t: any) => t.id)).toEqual(['KEPT', 'OLD']);
  });

  it('days null (never): nothing moves', () => {
    const q = queueOf([task('OLD')]);
    expect(QA.archiveDone(q, { folder, days: null, now: NOW }).moved).toEqual([]);
    expect(ids(q)).toEqual(['OLD']);
  });
});

describe('SCAN-HIST-1: an ordinary write archives in groups', () => {
  const HOUR_DAYS = 1 / 24;
  const due = (n: number) => Array.from({ length: n }, (_, i) => task(`T${i}`, { done: ago(1 + HOUR_DAYS) }));
  const write = (q: any, o: object = {}) => QA.archiveDone(q, { folder, days: 1, now: NOW, grouped: true, ...o });

  it('24 just due wait and no file is written; the 25th moves them all, and so does one that has been due for a day', () => {
    const q = queueOf(due(24));
    expect(write(q)).toEqual({ moved: [], questions: [] });
    expect(ids(q)).toHaveLength(24);
    expect(fs.readdirSync(folder)).toEqual([]);
    expect(write(queueOf(due(25))).moved).toHaveLength(25);
    expect(write(queueOf([...due(2), task('LATE', { done: ago(2 + HOUR_DAYS) })])).moved).toEqual(['T0', 'T1', 'LATE']);
    // `ravenseat archive` (not grouped) takes the 24 at once.
    expect(write(q, { grouped: false }).moved).toHaveLength(24);
  });

  it('a due question waits with the tasks, and counts in the group', () => {
    const withQuestion = (n: number, answered: number) =>
      queueOf(due(n), { resolved: ['Q'], question: { Q: { text: 'x', added_at: ago(9) } }, resolutions: { Q: { time: ago(answered), answer: 'y', logged: true } } });
    expect(write(withQuestion(3, 1 + HOUR_DAYS)).questions).toEqual([]);
    expect(write(withQuestion(24, 1 + HOUR_DAYS))).toMatchObject({ questions: ['Q'], moved: { length: 24 } });
    expect(write(withQuestion(0, 2 + HOUR_DAYS)).questions).toEqual(['Q']);
  });
});

describe('ARCHIVE-RUN-1: with archiveDoneAfterDays 1, old finished work leaves queue.json', () => {
  it('a task done more than a day ago leaves; one an active task depends on, fixes or names as QA original stays', () => {
    const q = queueOf([
      task('OLD', { done: ago(3) }),
      task('RECENT', { done: ago(0.5) }),
      task('DEP', { done: ago(3) }),
      task('FIXED', { status: 'cancelled', done: ago(3) }),
      task('ACTIVE', { status: 'running', done: undefined, depends_on: ['DEP'], fixes: ['FIXED'] }),
    ]);
    const r = QA.archiveDone(q, { folder, days: 1, now: NOW });
    expect(r.moved).toEqual(['OLD']);
    expect(ids(q)).toEqual(['RECENT', 'DEP', 'FIXED', 'ACTIVE']);
    expect(QA.lookup(folder, 'OLD').id).toBe('OLD');
  });
});

describe('ARCHIVE-GATE-1: finished gate tasks leave queue.json, and the gate reader still finds them in the archive', () => {
  it('a gate task done more than archiveDoneAfterDays ago leaves queue.json; an open one stays', () => {
    const q = queueOf([
      task('GATE-1', { title: 'Unchecked error', labels: ['gate'], done: ago(3) }),
      task('GATE-2', { title: 'Wrong lock', labels: ['gate'], status: 'waiting', done: undefined }),
    ]);
    expect(QA.archiveDone(q, { folder, days: 1, now: NOW }).moved).toEqual(['GATE-1']);
    expect(ids(q)).toEqual(['GATE-2']);
    expect(QA.lookup(folder, 'GATE-1').labels).toEqual(['gate']);
  });

  it('a cancelled gate task in the archive still makes decide answer declined (cli/gate.mjs reads withArchive)', () => {
    const q = queueOf([task('GATE-3', { title: 'Missing timeout', labels: ['gate'], status: 'cancelled', done: ago(3) })]);
    QA.archiveDone(q, { folder, days: 1, now: NOW });
    expect(ids(q)).toEqual([]);
    expect(KBG.decide({ title: 'Missing timeout', tasks: q.tasks, mode: 'propose' }).action).toBe('add'); // queue.json alone forgets
    const d = KBG.decide({ title: 'Missing timeout', tasks: QA.withArchive(q, folder).tasks, mode: 'propose' });
    expect(d.action).toBe('declined');
    expect(d.task.id).toBe('GATE-3');
  });

  it('an archived done gate task still counts in summary.done (kickstart and checks show "Gates from known bugs")', () => {
    const q = queueOf([task('GATE-4', { title: 'Lost write', labels: ['gate'], done: ago(3) })]);
    QA.archiveDone(q, { folder, days: 1, now: NOW });
    expect(KBG.summary(q.tasks, 'propose').done).toBe(0); // queue.json alone forgets
    expect(KBG.summary(QA.withArchive(q, folder).tasks, 'propose')).toEqual({ mode: 'propose', proposed: 0, open: 0, done: 1 });
  });

  it('a cancelled kickstart task in the archive keeps its step declined (lib/kickstart.js steps over withArchive)', () => {
    const facts = { git: true, remote: 'github', stacks: ['Node'], checks: [], hasGates: true, ciHosts: [], secretsOk: true };
    const ci = (tasks: any[]) => KS.steps({ facts, tasks }).find((s: any) => s.key === 'ci').state;
    const q = queueOf([task('KS-CI', { labels: ['kickstart'], status: 'cancelled', done: ago(3) })]);
    QA.archiveDone(q, { folder, days: 1, now: NOW });
    expect(ids(q)).toEqual([]);
    expect(ci(q.tasks)).toBe('next'); // queue.json alone would ask again
    expect(ci(QA.withArchive(q, folder).tasks)).toBe('declined');
  });
});

describe('ARCHIVE-RUN-1: resolved questions and their resolutions move to the archive', () => {
  const qn = (added: string) => ({ type: 'question', text: 'Ship it?', added_at: added });
  const answered = (time: string, logged = true) => ({ time, answer: 'yes', by: 'owner', logged });
  const qQueue = (tasks: any[], extra: Record<string, unknown> = {}) =>
    queueOf(tasks, {
      question: { OLDQ: qn(ago(10)), OPENQ: qn(ago(10)), WAITQ: qn(ago(10)), UNLOG: qn(ago(10)), NEWQ: qn(ago(0.5)) },
      resolutions: { OLDQ: answered(ago(9)), WAITQ: answered(ago(9)), UNLOG: answered(ago(9), false), NEWQ: answered(ago(0.2)) },
      resolved: ['OLDQ', 'WAITQ', 'UNLOG', 'NEWQ'],
      ...extra,
    });

  it('an old resolved question no open task waits on moves; open, waited on and recent ones stay', () => {
    const q: any = qQueue([task('W', { status: 'waiting', done: undefined, waiting_on: ['WAITQ'] })]);
    const r = QA.archiveDone(q, { folder, days: 1, now: NOW });
    expect(r.questions).toEqual(['OLDQ', 'UNLOG']);
    expect(Object.keys(q.question).sort()).toEqual(['NEWQ', 'OPENQ', 'WAITQ']);
    expect(q.resolved).toContain('OLDQ'); // the blockers still read it as resolved
    expect(q.archived_questions).toEqual(['OLDQ', 'UNLOG']);
    const file = month('2026-11');
    expect(file.questions.OLDQ.question.text).toBe('Ship it?');
    expect(file.questions.OLDQ.resolution.answer).toBe('yes');
  });

  it('an answer not yet in the decision log stays in the queue (only its text moves), and follows once logged', () => {
    const q: any = qQueue([]);
    QA.archiveDone(q, { folder, days: 1, now: NOW });
    expect(Object.keys(q.resolutions).sort()).toEqual(['NEWQ', 'UNLOG']);
    expect(QA.load(folder).questions.UNLOG.resolution).toBeUndefined();
    expect(QA.withArchivedQuestions(q, folder).question.UNLOG.text).toBe('Ship it?'); // resolutions --unlogged shows it
    q.resolutions.UNLOG = { ...q.resolutions.UNLOG, logged: true };
    expect(QA.archiveDone(q, { folder, days: 1, now: NOW + 1000 }).questions).toEqual(['UNLOG']);
    expect(q.resolutions.UNLOG).toBeUndefined();
    const kept = QA.load(folder).questions.UNLOG;
    expect(kept.question.text).toBe('Ship it?');
    expect(kept.resolution.logged).toBe(true);
  });

  it('the readers still find it: withArchivedQuestions (ravenseat resolutions, board history) and withArchive', () => {
    const q: any = qQueue([]);
    QA.archiveDone(q, { folder, days: 1, now: NOW });
    const view = QA.withArchivedQuestions(q, folder);
    expect(view.resolutions.OLDQ.answer).toBe('yes');
    expect(view.resolutions.OLDQ.archived).toBe(true);
    expect(view.question.OLDQ.text).toBe('Ship it?');
    const rows = Object.entries(view.resolutions).map(([sp]) => sp);
    expect(rows).toContain('OLDQ');
    expect(QA.withArchive(q, folder).resolutions.OLDQ.answer).toBe('yes');
    expect(q.resolutions.OLDQ).toBeUndefined(); // the view is a new object
  });

  it('merge_waiting_on and a block\'s registered list hold a question too; a done task does not', () => {
    const q: any = qQueue([
      task('M', { status: 'review', done: undefined, merge_waiting_on: ['OLDQ'] }),
      task('B', { status: 'running', done: undefined, blocks: [{ code: 'owner-question', registered: ['WAITQ'] }] }),
    ]);
    const due = (queue: any) => QA.dueQuestions(queue, { days: 1, now: NOW }).map((d: any) => d.id);
    expect(due(q)).toEqual(['UNLOG']);
    const done: any = qQueue([task('D', { waiting_on: ['OLDQ'] })]);
    expect(due(done)).toEqual(['OLDQ', 'WAITQ', 'UNLOG']);
  });

  it('a later pass that moves only tasks keeps the archived questions; an open task naming one brings it back', () => {
    const q: any = qQueue([task('OLD', { done: ago(3) })]);
    QA.archiveDone(q, { folder, days: 1, now: NOW });
    q.tasks.push(task('OLD2', { done: ago(3) }));
    q.terminal_since.OLD2 = ago(3);
    QA.archiveDone(q, { folder, days: 1, now: NOW + 1000 });
    expect(QA.load(folder).questions.OLDQ.resolution.answer).toBe('yes');
    q.tasks.push(task('NEWW', { status: 'waiting', done: undefined, waiting_on: ['OLDQ'] }));
    const r = QA.archiveDone(q, { folder, days: 1, now: NOW + 2000 });
    expect(r.restoredQuestions).toEqual(['OLDQ']);
    expect(q.question.OLDQ.text).toBe('Ship it?');
    expect(q.resolutions.OLDQ.answer).toBe('yes');
    expect(q.archived_questions).toEqual(['WAITQ', 'UNLOG']); // no open task waits on these in this queue
  });

  it('a read-only view written back loses the archived copies again; nothing moves without days', () => {
    const q: any = qQueue([]);
    QA.archiveDone(q, { folder, days: 1, now: NOW });
    const back: any = QA.withArchivedQuestions(q, folder);
    QA.archiveDone(back, { folder, days: 1, now: NOW + 1000 });
    expect(back.question.OLDQ).toBeUndefined();
    expect(back.resolutions.OLDQ).toBeUndefined();
    const off: any = qQueue([]);
    expect(QA.archiveDone(off, { folder, days: null, now: NOW }).questions).toEqual([]);
    expect(off.question.OLDQ).toBeDefined();
  });

  // KS-S35 (cicd-RV57 gap L2): the two helpers on their own, not only through dueQuestions and archiveDone.
  it('namedQuestions: waiting_on, merge_waiting_on and a block\'s registered of open tasks only; junk is skipped', () => {
    const q: any = { tasks: [
      task('W', { status: 'waiting', done: undefined, waiting_on: ['Q1'], merge_waiting_on: ['Q2'] }),
      task('R', { status: 'running', done: undefined, blocks: [{ code: 'owner-question', registered: ['Q3'] }, null, 'x', { code: 'hung' }] }),
      task('D', { waiting_on: ['QD'], blocks: [{ registered: ['QD2'] }] }),
      task('C', { status: 'cancelled', merge_waiting_on: ['QC'] }),
      null,
      task('N', { status: 'review', done: undefined, waiting_on: 'Q4' }), // a single id, not in a list, counts too
    ] };
    expect([...QA.namedQuestions(q)].sort()).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
    expect([...QA.namedQuestions({})]).toEqual([]);
    expect([...QA.namedQuestions(null)]).toEqual([]);
  });

  it('archivedQuestionIds: the ids as strings, [] when the list is missing or not a list', () => {
    expect(QA.archivedQuestionIds({ archived_questions: ['A', 7] })).toEqual(['A', '7']);
    expect(QA.archivedQuestionIds({ archived_questions: 'A' })).toEqual([]);
    expect(QA.archivedQuestionIds({})).toEqual([]);
    expect(QA.archivedQuestionIds(null)).toEqual([]);
  });

  it('an archive written as a plain task list (older files) still reads, with no questions', () => {
    fs.writeFileSync(QA.archiveFile(folder), QA.archiveText([task('X')]));
    expect(QA.load(folder).questions).toEqual({});
    expect(JSON.parse(QA.archiveText({ tasks: [], questions: {} }))).toEqual({ version: 1, tasks: [] });
  });
});

// ARCHIVE-READERS-1: every reader of queue.resolutions, through the queue its caller hands it (withArchive or
// withArchivedQuestions), gives the same answer after the pass that moved the answered question as before it.
describe('ARCHIVE-READERS-1: readers of queue.resolutions still see an archived answer', () => {
  const answered = (time: string) => ({ time, answer: 'Keep the lock in lib/', by: 'owner', logged: true });
  /** A done task D that waited on OLDQ (answered 9 days ago) and the fix-round cap question of D; nothing open. */
  const live = () =>
    queueOf([task('D', { waiting_on: ['OLDQ'], started: ago(12), done: ago(8) })], {
      question: { OLDQ: { type: 'question', text: 'Where does the lock live?', added_at: ago(10) }, 'D.fixcap2': { type: 'question', text: 'One more round?', added_at: ago(11) } },
      resolutions: { OLDQ: answered(ago(9)), 'D.fixcap2': answered(ago(10.5)) },
      resolved: ['OLDQ', 'D.fixcap2'],
    });
  /** The same queue after the archive pass (both questions and D moved). */
  const archived = () => {
    const q: any = live();
    const r = QA.archiveDone(q, { folder, days: 1, now: NOW });
    expect(r.questions.sort()).toEqual(['D.fixcap2', 'OLDQ']);
    expect(q.resolutions).toEqual({}); // queue.json alone forgets the answers
    return q;
  };
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const ES = require('../../../../plugin/scripts/orchestrator/lib/eventStatistics.js') as any;
  const HIST = require('../../../../plugin/scripts/orchestrator/lib/taskHistory.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  it('queueStatistics responseTimesOf (statistics, schedule): the same answer times over withArchive', () => {
    const before = S.responseTimesOf(live());
    expect(before).toHaveLength(2);
    const q = archived();
    expect(S.responseTimesOf(q)).toEqual([]);
    expect(S.responseTimesOf(QA.withArchive(q, folder))).toEqual(before);
    // TIME-HONEST-1: the wait counts from the question's own time, so the archived questions alone are enough.
    expect(S.responseTimesOf(QA.withArchivedQuestions(q, folder))).toEqual(before);
    // A question with no time counts from the first task waiting on it, and D moved too: then only withArchive will do
    // (what queue-board/data/statistics.mjs reads).
    const noTime = (x: any) => {
      delete x.question.OLDQ.added_at;
      return x;
    };
    const old = S.responseTimesOf(noTime(live()));
    expect(old).toHaveLength(2);
    expect(S.responseTimesOf(noTime(QA.withArchive(q, folder)))).toEqual(old);
    expect(S.responseTimesOf(noTime(QA.withArchivedQuestions(q, folder)))).toHaveLength(1);
  });

  it('eventStatistics ownerActionTimes and ownerTouched (the autonomy figures): the same over withArchive', () => {
    const before = ES.ownerActionTimes(live());
    expect(before).toHaveLength(2);
    const q = archived();
    expect(ES.ownerActionTimes(q)).toEqual([]);
    const view = QA.withArchive(q, folder);
    expect(ES.ownerActionTimes(view)).toEqual(before);
    const d = view.tasks.find((o: any) => o.id === 'D');
    expect(ES.ownerTouched(task('D', { waiting_on: ['OLDQ'], started: ago(12), done: ago(8) }), live())).toBe(true);
    expect(ES.ownerTouched(d, view)).toBe(true);
  });

  it('taskHistory (info --history, the board card): the answered step is still there over withArchive', () => {
    const steps = (q: any) => HIST.taskHistory({ task: q.tasks.find((o: any) => o.id === 'D'), queue: q, now: NOW }).steps.filter((s: any) => s.kind === 'answered' || s.kind === 'question');
    const before = steps(live());
    expect(before.map((s: any) => s.kind).sort()).toEqual(['answered', 'answered', 'question', 'question']);
    expect(steps(QA.withArchive(archived(), folder))).toEqual(before);
  });

  it('catalog propose --from-answer (cli/catalog.mjs draftFromAnswer): the archived answer is still the draft', async () => {
    const { draftFromAnswer } = await import('../../../../plugin/scripts/orchestrator/cli/catalog.mjs');
    const before = draftFromAnswer(live(), 'OLDQ', {}, { folder });
    expect(JSON.stringify(before)).toContain('Keep the lock in lib/');
    const q = archived();
    expect(draftFromAnswer(q, 'OLDQ', {}, { folder })).toEqual(before);
    // Without the archive folder the answer is gone, as it was before this change.
    expect(() => draftFromAnswer(q, 'OLDQ', {}, { folder: null })).toThrow(/has no stored answer/);
  });
});

describe('reading archived tasks', () => {
  it('lookup finds an archived task by id, read-only (a copy); withArchive marks them archived and adds them last', () => {
    const q = queueOf([task('OLD'), task('OPEN', { status: 'waiting', done: undefined })]);
    QA.archiveDone(q, { folder, days: 30, now: NOW });
    const o = QA.lookup(folder, 'OLD');
    expect(o).toMatchObject({ id: 'OLD', status: 'done' });
    expect(QA.lookup(folder, 'NOPE')).toBeNull();
    const view = QA.withArchive(q, folder);
    expect(view.tasks.map((t: any) => [t.id, !!t.archived])).toEqual([['OPEN', false], ['OLD', true]]);
    expect(ids(q)).toEqual(['OPEN']); // the queue itself is unchanged
  });

  it('an archive saved with a byte order mark (Notepad, PowerShell) still reads as ok', () => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(QA.archiveFile(folder), String.fromCharCode(0xfeff) + QA.archiveText([task('OLD')]));
    const a = QA.load(folder);
    expect(a.state).toBe('ok');
    expect(a.tasks.map((t: any) => t.id)).toEqual(['OLD']);
  });

  it('withArchive with no archive file is the queue as it is', () => {
    const q = queueOf([task('A', { status: 'waiting' })]);
    expect(QA.withArchive(q, folder).tasks).toEqual(q.tasks);
  });

  it('restore puts an archived task back in the queue (a new task depends on it) and takes it off queue.archived', () => {
    const q = queueOf([task('OLD'), task('X')]);
    QA.archiveDone(q, { folder, days: 30, now: NOW });
    const r = QA.restore(q, folder, ['OLD', 'NOPE']);
    expect(r).toEqual({ restored: ['OLD'], missing: ['NOPE'] });
    expect(ids(q)).toEqual(['OLD']);
    expect(q.tasks[0].archived_at).toBeUndefined();
    expect(q.archived).toEqual({ X: 'done' });
  });
});

// ---- ARCHIVE-SHARDS-1: one file per month --------------------------------------------------------------------------------

describe('the archive is one file per month (ARCHIVE-SHARDS-1)', () => {
  /** An archive as the plugin before the split wrote it: two months, a task without archived_at, a question. */
  const oldArchive = () => ({
    version: 1,
    tasks: [
      task('NODATE', { title: 'No time' }),
      task('SEP', { mission: 'Æøå, "quotes"', cost: { usd: 3.5 }, archived_at: '2026-09-30T23:30:00.000Z' }),
      task('OCT', { files: ['a.js'], archived_at: '2026-10-01T00:00:00.000Z' }),
      task('OCT2', { status: 'cancelled', archived_at: '2026-10-20T08:00:00.000Z' }),
    ],
    questions: { Q1: { question: { text: 'Which?', added_at: ago(70) }, resolution: { answer: 'this', time: ago(69), logged: true }, archived_at: '2026-10-02T00:00:00.000Z' } },
  });
  const putOld = (text = `${JSON.stringify(oldArchive())}\n`) => {
    fs.writeFileSync(path.join(folder, MARKER), text);
    return text;
  };
  /** The queue that goes with it: NEW is due now. */
  const live = () => queueOf([task('NEW')], { archived: { NODATE: 'done', SEP: 'done', OCT: 'done', OCT2: 'cancelled' }, archived_questions: ['Q1'] });
  const step = (q: any, o: object = {}) => QA.archiveDone(q, { folder, days: 30, now: NOW, ...o });
  /** Every file under the data folder with its text. */
  const files = () =>
    Object.fromEntries(
      (fs.readdirSync(folder, { recursive: true }) as string[])
        .map((n) => n.replace(/\\/g, '/'))
        .filter((n) => fs.statSync(path.join(folder, n)).isFile())
        .map((n) => [n, fileText(n)]),
    );
  /** The real fs, stopped at the n-th rename (before it lands). */
  const stopAt = (n: number) => {
    let left = n;
    return { ...fs, renameSync: (a: string, b: string) => {
      left -= 1;
      if (left <= 0) throw Object.assign(new Error('ECRASH'), { code: 'ECRASH' });
      return fs.renameSync(a, b);
    } };
  };
  const byId = (tasks: any[]) => [...tasks].sort((x, y) => (x.id < y.id ? -1 : 1));

  it('criterion 1: every task of the old file is there after the split with the same content, and the old file is kept as it was', () => {
    const text = putOld();
    const q = live();
    expect(step(q)).toMatchObject({ moved: ['NEW'] });
    const after = QA.load(folder);
    expect(after.state).toBe('ok');
    expect(after.tasks.filter((t: any) => t.id !== 'NEW')).toEqual(oldArchive().tasks);
    expect(after.questions).toEqual(oldArchive().questions);
    expect(month('undated').tasks.map((t: any) => t.id)).toEqual(['NODATE']);
    expect(month('2026-09').tasks.map((t: any) => t.id)).toEqual(['SEP']);
    expect(month('2026-10').tasks.map((t: any) => t.id)).toEqual(['OCT', 'OCT2']);
    expect(Object.keys(month('2026-10').questions)).toEqual(['Q1']);
    expect(month('2026-11').tasks.map((t: any) => t.id)).toEqual(['NEW']);
    expect(fileText(KEPT)).toBe(text);
    expect(QA.stats(folder)).toMatchObject({ state: 'ok', tasks: 5 });
  });

  it('criterion 2: lookup, the joined queue, the search list, restore and the cost figures are the same before and after the split', () => {
    const CM = require('../../../../plugin/scripts/orchestrator/lib/costMeasures.js') as any; // eslint-disable-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
    putOld();
    const q = live();
    const answers = () => {
      const view = QA.withArchive({ ...q, tasks: [] }, folder);
      const back: any = { tasks: [], archived: { SEP: 'done' } };
      const restored = QA.restore(back, folder, ['SEP', 'NOPE']);
      const keep = (t: any) => t.id !== 'NEW';
      return {
        lookup: ['NODATE', 'SEP', 'OCT', 'OCT2', 'NOPE'].map((id) => QA.lookup(folder, id)),
        list: QA.load(folder).tasks.filter(keep),
        view: view.tasks.filter(keep),
        questions: [view.question, view.resolutions],
        restored,
        back,
        cost: CM.measuredQueue({ tasks: view.tasks.filter(keep) }),
      };
    };
    const before = answers();
    expect(before.list).toHaveLength(4);
    expect(step(q).moved).toEqual(['NEW']);
    expect(JSON.parse(fileText(MARKER)).tasks).toBeUndefined(); // it was split
    expect(answers()).toEqual(before);
  });

  it('criterion 3: after the split an archive step writes the current month file and nothing else', () => {
    putOld();
    step(live());
    const before = files();
    const second = queueOf([task('NEXT')]);
    const names: string[] = [];
    const fsImpl = { ...fs, renameSync: (a: string, b: string) => {
      names.push(path.relative(folder, b).replace(/\\/g, '/'));
      return fs.renameSync(a, b);
    } };
    expect(step(second, { fsImpl }).moved).toEqual(['NEXT']);
    expect([...new Set(names)].sort()).toEqual(['queue-archive/2026-11.json', 'queue-archive/2026-11.json.prev']);
    const after = files();
    const changed = Object.keys(after).filter((n) => after[n] !== before[n]);
    expect(changed.sort()).toEqual(['queue-archive/2026-11.json', 'queue-archive/2026-11.json.prev']);
    expect(month('2026-11').tasks.map((t: any) => t.id)).toEqual(['NEW', 'NEXT']);
    // The store transaction stages the same single file.
    let staged: any[] = [];
    step(queueOf([task('THIRD')]), { save: (f: any[]) => (staged = f), now: NOW + 30 * DAY });
    expect(staged.map((f) => [f.family, f.id])).toEqual([['archive-months', '2026-12.json']]);
  });

  it('criterion 4: a split cut off at any write loses and doubles no task, and the next step finishes it', () => {
    let stops = 0;
    for (let n = 1; n < 40; n++) {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder);
      const text = putOld();
      const q = live();
      const r = step(q, { fsImpl: stopAt(n) });
      if (!r.error) break;
      stops += 1;
      expect(r.moved).toEqual([]);
      expect(ids(q)).toEqual(['NEW']);
      // A reader between the two runs: each task once, with its content.
      const mid = QA.withArchive(q, folder).tasks;
      expect(byId(mid.map(({ archived, ...t }: any) => t)), `stopped at rename ${n}`).toEqual(byId([task('NEW'), ...oldArchive().tasks]));
      expect(step(q, { now: NOW + 1000 }).moved).toEqual(['NEW']);
      const all = QA.load(folder).tasks;
      expect(byId(all.filter((t: any) => t.id !== 'NEW'))).toEqual(byId(oldArchive().tasks));
      expect(all.map((t: any) => t.id).sort()).toEqual(['NEW', 'NODATE', 'OCT', 'OCT2', 'SEP']);
      expect(fileText(KEPT)).toBe(text);
    }
    expect(stops).toBeGreaterThanOrEqual(6); // four month files, the kept file, the marker
  });

  it('criterion 5: the plugin before the split stops at the marker with a clear line, and the tasks stay where they are', () => {
    putOld();
    step(live());
    const before = files();
    // A COPY of the old rule, not a run of the old plugin: newerFormat in lib/formatVersion.js (KNOWN = 1, the number case)
    // and the two outcomes of readFresh in lib/queueArchive.js, copied by hand from commit e6dee042c. That its archiveDone
    // returns the error before it writes was read there, and is not run here.
    const newerFormat = (data: any, file: string) => {
      const v = data?.version;
      if (v === undefined || (Number.isFinite(v) && v <= 1)) return null;
      return `${file} has version ${v}, written by a newer Ravenseat: update the plugin. The file was not changed.`;
    };
    const s = JSON.parse(fileText(MARKER));
    const newer = newerFormat(s, MARKER);
    const old = Array.isArray(s.tasks) ? { state: 'ok', newer } : { state: 'broken', error: newer };
    // broken: every reader of the older plugin says the line.
    expect(old).toEqual({ state: 'broken', error: 'queue-archive.json has version 2, written by a newer Ravenseat: update the plugin. The file was not changed.' });
    expect(files()).toEqual(before);
    // And this version stops the same way at a month file a newer one wrote.
    const file = path.join(folder, 'queue-archive', '2026-11.json');
    fs.writeFileSync(file, JSON.stringify({ version: 2, tasks: [task('LATER')] }));
    const q = queueOf([task('NEXT')]);
    expect(step(q).error).toBe('queue-archive/2026-11.json has version 2, written by a newer Ravenseat: update the plugin. The file was not changed.');
    expect(ids(q)).toEqual(['NEXT']);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).tasks.map((t: any) => t.id)).toEqual(['LATER']);
  });

  it('an unreadable month file is named, reads as a broken archive and is never written over', () => {
    putOld();
    step(live());
    const file = path.join(folder, 'queue-archive', '2026-11.json');
    fs.writeFileSync(file, '{ broken');
    expect(QA.load(folder)).toMatchObject({ state: 'broken', tasks: [], error: expect.stringContaining(`${file} does not parse`) });
    const q = queueOf([task('NEXT')]);
    expect(step(q)).toMatchObject({ moved: [], error: expect.stringContaining(`${file} does not parse`) });
    expect(ids(q)).toEqual(['NEXT']);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
    // Another month: this month's step goes on, and the broken file is still named.
    expect(step(queueOf([task('NEXT')]), { now: NOW + 30 * DAY }).moved).toEqual(['NEXT']);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
    expect(QA.stats(folder)).toMatchObject({ state: 'broken', error: expect.stringContaining('2026-11.json') });
  });

  it('a split with an unreadable month file next to the old one writes nothing', () => {
    const text = putOld();
    fs.mkdirSync(path.join(folder, 'queue-archive'));
    fs.writeFileSync(path.join(folder, 'queue-archive', '2026-10.json'), '{ broken');
    const before = files();
    const q = live();
    expect(step(q)).toMatchObject({ moved: [], error: expect.stringContaining('2026-10.json does not parse') });
    expect(ids(q)).toEqual(['NEW']);
    expect(files()).toEqual(before);
    expect(fileText(MARKER)).toBe(text);
  });

  it('the month folder gone, or not listable: a broken archive that says so, never an empty one', () => {
    putOld();
    step(live());
    const denied = { ...fs, readdirSync: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } };
    expect(QA.load(folder, { fsImpl: denied })).toMatchObject({ state: 'broken', error: expect.stringMatching(/queue-archive cannot be read \(EACCES\)/) });
    expect(step(queueOf([task('NEXT')]), { fsImpl: denied })).toMatchObject({ moved: [], error: expect.stringContaining('EACCES') });
    fs.rmSync(path.join(folder, 'queue-archive'), { recursive: true });
    expect(QA.load(folder)).toMatchObject({ state: 'broken', error: expect.stringContaining('is missing') });
    expect(step(queueOf([task('NEXT')]))).toMatchObject({ moved: [], error: expect.stringContaining('put the folder back') });
    expect(fs.existsSync(path.join(folder, 'queue-archive'))).toBe(false);
  });

  /** Split, then OCT restored from 2026-10 and changed since; its next archive step (LATER) is due. */
  const LATER = NOW + 30 * DAY; // 2026-12
  /** queue.json as restored() had it right before the restore. */
  let beforeRestore = '';
  const restored = () => {
    putOld();
    const q: any = live();
    step(q);
    beforeRestore = JSON.stringify(q);
    expect(QA.restore(q, folder, ['OCT']).restored).toEqual(['OCT']);
    q.terminal_since = { OCT: ago(58) };
    q.tasks[0].title = 'Changed since';
    return q;
  };
  const oct = () => QA.load(folder).tasks.filter((t: any) => t.id === 'OCT');
  /** The board's archive list (/api/archive) for a queue. */
  const boardList = async (queue: object) => {
    const { taskRoutes } = await import('../../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs');
    const FILE = path.join(folder, 'queue.json');
    fs.writeFileSync(FILE, JSON.stringify(queue));
    let body: any = null;
    taskRoutes({ FILE, FOLDER: folder, json: (_res: unknown, _code: number, b: unknown) => (body = b) } as any).getArchive({}, {}, new URL('http://x/api/archive'));
    return { total: body.total, ids: body.tasks.map((t: any) => t.id).sort(), titles: body.tasks.map((t: any) => t.title) };
  };
  /** An archive step and queue.json in one real store commit, as cli/context.mjs write does it: the store picks the write order. */
  const commitStep = (q: any, now: number, f: object) => {
    let staged: any[] = [];
    expect(step(q, { now, save: (x: any[]) => (staged = x) }).moved).toEqual(['OCT']);
    ST.openStore({ folder, lockWaitMs: 0, io: { fs: f } }).transaction(['archive-months', 'archive-old', 'queue', 'queue-archive'], (tx: any) => {
      for (const x of staged) {
        if (x.id === undefined) tx.put(x.family, x.text);
        else tx.put(x.family, x.id, x.text);
      }
      tx.put('queue', JSON.stringify(q));
    });
  };
  /** The real fs of a process that is gone right before its n-th change on disk. */
  const crashAt = (n: number) => {
    let left = n;
    let dead = false;
    const writes = new Set(['writeFileSync', 'appendFileSync', 'renameSync', 'copyFileSync', 'rmSync', 'unlinkSync', 'mkdirSync', 'rmdirSync']);
    const gone = () => Object.assign(new Error('ECRASH'), { code: 'ECRASH' });
    const f = new Proxy(fs, {
      get: (target: any, key: string) => {
        if (typeof target[key] !== 'function') return target[key];
        return (...args: any[]) => {
          if (dead) throw gone();
          if (writes.has(key)) left -= 1;
          if (left <= 0) {
            dead = true;
            throw gone();
          }
          return target[key](...args);
        };
      },
    });
    return { fs: f, crashed: () => dead };
  };

  it('a restored task stays in its month file; the readers take the queue\'s copy, and a queue.json from before finds it', async () => {
    const q = restored();
    expect(month('2026-10').tasks.map((t: any) => t.id)).toEqual(['OCT', 'OCT2']);
    expect(QA.withArchive(q, folder).tasks.filter((t: any) => t.id === 'OCT')).toEqual([expect.objectContaining({ title: 'Changed since' })]);
    expect(QA.notInQueue(q, folder).map((t: any) => t.id)).toEqual(['NODATE', 'SEP', 'OCT2', 'NEW']);
    expect(QA.lookup(folder, 'OCT')).toMatchObject({ title: 'OCT', archived_at: '2026-10-01T00:00:00.000Z' });
    // The board's archive list: the task is in the queue, so it is not listed as archived too.
    expect(await boardList(q)).toMatchObject({ total: 4, ids: ['NEW', 'NODATE', 'OCT2', 'SEP'] });
    expect(await boardList({ tasks: [] })).toMatchObject({ total: 5, ids: ['NEW', 'NODATE', 'OCT', 'OCT2', 'SEP'] });
  });

  it('archived again in a later month: only that month is written, the older row stays, and every reader counts the newest once', async () => {
    const q = restored();
    const before = files();
    expect(step(q, { now: LATER }).moved).toEqual(['OCT']);
    const after = files();
    expect(Object.keys(after).filter((n) => after[n] !== before[n])).toEqual(['queue-archive/2026-12.json']);
    expect(month('2026-10').tasks.map((t: any) => [t.id, t.title])).toEqual([['OCT', 'OCT'], ['OCT2', 'OCT2']]);
    expect(month('2026-12').tasks).toEqual([expect.objectContaining({ id: 'OCT', title: 'Changed since', archived_at: new Date(LATER).toISOString() })]);

    const newest = [expect.objectContaining({ title: 'Changed since', archived_at: new Date(LATER).toISOString() })];
    expect(oct()).toEqual(newest);
    expect(QA.readFresh(folder).tasks.filter((t: any) => t.id === 'OCT')).toEqual(newest);
    expect(QA.withArchive(q, folder).tasks.filter((t: any) => t.id === 'OCT')).toEqual(newest);
    expect(QA.notInQueue(q, folder).filter((t: any) => t.id === 'OCT')).toEqual(newest);
    expect(QA.stats(folder)).toMatchObject({ state: 'ok', tasks: 5 });
    expect(QA.fileOf(folder, QA.lookup(folder, 'OCT'))).toBe(path.join(folder, 'queue-archive', '2026-12.json'));
    const board = await boardList(q);
    expect(board).toMatchObject({ total: 5, ids: ['NEW', 'NODATE', 'OCT', 'OCT2', 'SEP'] });
    expect(board.titles).toContain('Changed since');
    expect(board.titles).not.toContain('OCT');
    const { queueTexts } = await import('../../../../scripts/friction-open.mjs');
    expect(queueTexts(folder).filter((t: string) => /^(OCT|Changed since)\n/.test(t))).toEqual(['Changed since\n']);
  });

  it('restored again and archived a third time, and once more in the same month: the newest row is shown and restored', () => {
    const q = restored();
    step(q, { now: LATER });
    const again = (title: string, now: number) => {
      expect(QA.restore(q, folder, ['OCT'])).toEqual({ restored: ['OCT'], missing: [] });
      const from = q.tasks[0].title;
      q.tasks[0].title = title;
      q.terminal_since = { OCT: ago(58) };
      expect(step(q, { now }).moved).toEqual(['OCT']);
      expect(oct()).toEqual([expect.objectContaining({ title, archived_at: new Date(now).toISOString() })]);
      expect(QA.stats(folder).tasks).toBe(5);
      return from;
    };
    const FEB = NOW + 95 * DAY;
    expect(again('Third', FEB)).toBe('Changed since');
    expect(again('Fourth', FEB + DAY)).toBe('Third');
    expect(month('2027-02').tasks.map((t: any) => t.title)).toEqual(['Fourth']);
    expect(month('2026-12').tasks.map((t: any) => t.title)).toEqual(['Changed since']);
    expect(month('2026-10').tasks.map((t: any) => t.title)).toEqual(['OCT', 'OCT2']);
  });

  it('archived again, the store commit cut off at any write, then a queue.json from before the restore: the task is found', () => {
    const FILE = path.join(folder, 'queue.json');
    let stops = 0;
    let n = 1;
    for (; n < 100; n++) {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder);
      const q = restored();
      fs.writeFileSync(FILE, JSON.stringify(q));
      const c = crashAt(n);
      try {
        commitStep(q, LATER, c.fs);
      } catch (e) {
        expect(c.crashed(), String(e)).toBe(true); // a crash while it takes the lock says it got no lock
      }
      if (!c.crashed()) break;
      stops += 1;
      // The crashed process is this one (alive): its locks go the way a dead holder's would.
      for (const d of [ST.LOCK_DIR, '.lockState']) fs.rmSync(path.join(folder, d), { recursive: true, force: true });
      const found = () => QA.withArchive(JSON.parse(fs.readFileSync(FILE, 'utf8')), folder).tasks.filter((t: any) => t.id === 'OCT').length;
      expect(found(), `cut off at write ${n}`).toBe(1);
      fs.writeFileSync(FILE, beforeRestore);
      expect(found(), `cut off at write ${n}, the older queue.json put back`).toBe(1);
      ST.openStore({ folder, lockWaitMs: 0 }).recover();
      expect(found(), `cut off at write ${n}, after the recovery`).toBe(1);
    }
    expect(n).toBeLessThan(100); // the last round ran to its end
    expect(stops).toBeGreaterThanOrEqual(5); // at least two new files, the journal and two renames
    expect(oct()).toEqual([expect.objectContaining({ title: 'Changed since' })]);
  }, 60_000);

  it('the split undone by hand: nothing archived after it is lost, and the next step splits again', () => {
    const text = putOld();
    step(live());
    fs.copyFileSync(path.join(folder, KEPT), path.join(folder, MARKER));
    expect(QA.load(folder).tasks.map((t: any) => t.id).sort()).toEqual(['NEW', 'NODATE', 'OCT', 'OCT2', 'SEP']);
    expect(step(queueOf([task('NEXT')])).moved).toEqual(['NEXT']);
    expect(QA.load(folder).tasks.map((t: any) => t.id).sort()).toEqual(['NEW', 'NEXT', 'NODATE', 'OCT', 'OCT2', 'SEP']);
    expect(fileText(KEPT)).toBe(text);
  });

  it('a repeated split keeps the rows in the month files: cut off at any write, the older queue.json still finds the task', () => {
    let stops = 0;
    let n = 1;
    for (; n < 40; n++) {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder);
      const q = restored();
      // The split undone by hand, with a kept file from before OCT was archived: only its month file has OCT.
      const old = oldArchive();
      fs.writeFileSync(path.join(folder, MARKER), JSON.stringify({ ...old, tasks: old.tasks.filter((t) => t.id !== 'OCT') }));
      const r = step(q, { now: LATER, fsImpl: stopAt(n) });
      expect(month('2026-10').tasks.map((t: any) => t.id).sort(), `stopped at rename ${n}`).toEqual(['OCT', 'OCT2']);
      expect(QA.withArchive(JSON.parse(beforeRestore), folder).tasks.filter((t: any) => t.id === 'OCT')).toHaveLength(1);
      if (!r.error) break;
      stops += 1;
    }
    expect(n).toBeLessThan(40); // the last round ran to its end
    expect(stops).toBeGreaterThanOrEqual(5);
    expect(JSON.parse(fileText(MARKER))).toMatchObject({ version: 2 });
    expect(oct()).toEqual([expect.objectContaining({ title: 'Changed since' })]);
    expect(QA.stats(folder).tasks).toBe(5);
  });

  /** OCT archived in 2026-12, restored and changed; the clock then says NOW again (2026-11). */
  const clockBack = () => {
    const q = restored();
    q.tasks[0].title = 'In December';
    expect(step(q, { now: LATER }).moved).toEqual(['OCT']);
    expect(QA.restore(q, folder, ['OCT']).restored).toEqual(['OCT']);
    q.tasks[0].title = 'Newest';
    q.tasks.push(task('NEXT'));
    q.terminal_since = { OCT: ago(58), NEXT: ago(58) };
    return q;
  };

  it('the clock set back between two archivings: the row archived last is the one shown, counted and restored', () => {
    const q = clockBack();
    expect(step(q, { now: NOW + 1000 }).moved).toEqual(['OCT', 'NEXT']);
    expect(oct()).toEqual([expect.objectContaining({ title: 'Newest', archived_at: new Date(LATER + 1).toISOString() })]);
    // Its month is the one of its archived_at; a task without a newer row keeps the clock's time.
    expect(QA.fileOf(folder, QA.lookup(folder, 'OCT'))).toBe(path.join(folder, 'queue-archive', '2026-12.json'));
    expect(month('2026-12').tasks.map((t: any) => t.title)).toEqual(['Newest']);
    expect(month('2026-11').tasks.map((t: any) => [t.id, t.archived_at])).toEqual([['NEW', new Date(NOW).toISOString()], ['NEXT', new Date(NOW + 1000).toISOString()]]);
    expect(QA.stats(folder).tasks).toBe(6);
    expect(QA.restore(q, folder, ['OCT']).restored).toEqual(['OCT']);
    expect(q.tasks[0].title).toBe('Newest');
  });

  it('the clock set back and a repeated split: the row archived last still wins', () => {
    const q = clockBack();
    fs.copyFileSync(path.join(folder, KEPT), path.join(folder, MARKER));
    expect(step(q, { now: NOW + 1000 }).moved).toEqual(['OCT', 'NEXT']);
    expect(oct()).toEqual([expect.objectContaining({ title: 'Newest' })]);
  });

  it('the clock set back and a question archived again: its last answer wins', () => {
    putOld();
    step(live());
    const answered = (answer: string) => queueOf([], { resolved: ['Q2'], question: { Q2: { text: 'Which?', added_at: ago(70) } }, resolutions: { Q2: { answer, time: ago(69), logged: true } } });
    expect(step(answered('first'), { now: LATER }).questions).toEqual(['Q2']);
    expect(step(answered('last'), { now: NOW + 1000 }).questions).toEqual(['Q2']);
    expect(QA.load(folder).questions.Q2.resolution.answer).toBe('last');
  });

  it('the clock set back with an unreadable later month: this month is written as before, and the file is left alone', () => {
    const q = clockBack();
    const file = path.join(folder, 'queue-archive', '2026-12.json');
    fs.writeFileSync(file, '{ broken');
    expect(step(q, { now: NOW + 1000 }).moved).toEqual(['OCT', 'NEXT']);
    expect(month('2026-11').tasks.map((t: any) => t.id)).toEqual(['NEW', 'OCT', 'NEXT']);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
  });

  it('stats (doctor) says when tasks or questions queue.json has as archived are in no archive file', () => {
    putOld();
    const q = live();
    step(q);
    const inDir = (name: string) => path.join(folder, 'queue-archive', name);
    // No queue.json, or one that does not parse: nothing to compare with (doctor has its own row for that).
    expect(QA.stats(folder)).toMatchObject({ state: 'ok', tasks: 5 });
    fs.writeFileSync(path.join(folder, 'queue.json'), '{ broken');
    expect(QA.stats(folder)).toMatchObject({ state: 'ok', tasks: 5 });
    seedQueue(folder, { extra: { archived: (q as any).archived, archived_questions: (q as any).archived_questions } });
    expect(QA.stats(folder)).toMatchObject({ state: 'ok', tasks: 5 });
    expect(QA.stats(folder).error).toBeUndefined();

    fs.renameSync(inDir('2026-10.json'), path.join(folder, 'away.json'));
    const gone = QA.stats(folder);
    expect(gone).toMatchObject({ state: 'broken', tasks: 3, error: expect.stringContaining('2 archived task(s) and 1 archived question(s)') });
    expect(gone.error).toContain('OCT, OCT2, Q1');
    // The row doctor prints from it.
    expect(SV.doctorRows({ config: {}, queue: q, own: {}, history: { archive: gone } }).filter((r: any) => r.name === 'history' && r.status === 'WARN')).toEqual([
      expect.objectContaining({ message: expect.stringContaining('are in no archive file') }),
    ]);
    // Reading and archiving go on.
    expect(QA.load(folder).state).toBe('ok');
    expect(step(queueOf([task('NEXT')])).moved).toEqual(['NEXT']);

    // An emptied folder, and no archive at all.
    for (const n of fs.readdirSync(path.join(folder, 'queue-archive'))) fs.rmSync(inDir(n));
    expect(QA.stats(folder)).toMatchObject({ state: 'broken', tasks: 0, error: expect.stringContaining('5 archived task(s)') });
    fs.rmSync(path.join(folder, 'queue-archive'), { recursive: true });
    fs.rmSync(path.join(folder, MARKER));
    expect(QA.stats(folder)).toMatchObject({ state: 'broken', error: expect.stringContaining('5 archived task(s)') });
  });
});

describe('the owner log stays consistent', () => {
  it('an archiving write records nothing new, and a check of the next task finds nothing missing', () => {
    const owner = { nr: 1, at: ago(90), by: 'owner', action: 'edit', changes: [{ id: 'OLD', field: 'value', before: 5, after: 6 }] };
    const q = queueOf([task('OLD', { added_by: 'owner' }), task('NEXT', { status: 'review', done: undefined })], { changelog: [owner] });
    // The first write: the baseline.
    OL.recordWrite(folder, { before: new Set(), after: q });
    const before = OL.keySet(q);
    QA.archiveDone(q, { folder, days: 30, now: NOW });
    expect(OL.recordWrite(folder, { before, after: q }).recorded).toBe(0);
    expect(OL.check(folder, q, 'NEXT').missing).toEqual([]);
    expect(OL.check(folder, q, 'OLD').missing).toEqual([]); // not in the queue: no rows to stop on
  });
});

describe('daysOf', () => {
  it('a whole number of days, or null for never; anything else is never too (doctor names it)', () => {
    expect(QA.daysOf({ history: { archiveDoneAfterDays: 30 } })).toBe(30);
    expect(QA.daysOf({ history: { archiveDoneAfterDays: null } })).toBeNull();
    expect(QA.daysOf({ history: { archiveDoneAfterDays: -1 } })).toBeNull();
    expect(QA.daysOf({ history: { archiveDoneAfterDays: 'x' } })).toBeNull();
    expect(QA.daysOf({})).toBeNull();
  });
});

// The queue archive itself was never broken: it counts from queue.terminal_since, and the live queue's first finished
// task was stamped 2026-12-05, so with 30 days nothing is due before 2027-01-04. These lock that the clock is the only
// thing between the live queue and the move, and that a pass moves exactly the right tasks once it has run.
describe('the queue archive moves on time once the clock has run (QUEUE-ARCHIVE-1)', () => {
  it('stamped on the day it was done: not due a day before N days, due a day after, and every task is still readable', () => {
    const DONE = Date.parse('2026-12-05T19:36:13.552Z');
    const q: any = {
      tasks: [
        { id: 'A', title: 'A', status: 'done', added_at: '2026-12-05T10:00:00.000Z', done: new Date(DONE).toISOString() },
        { id: 'B', title: 'B', status: 'waiting', added_at: '2026-12-05T10:00:00.000Z' },
      ],
      changelog: [],
    };
    expect(QA.archiveDone(q, { folder, days: 30, now: DONE }).moved).toEqual([]); // stamps A
    expect(q.terminal_since).toEqual({ A: new Date(DONE).toISOString() });
    expect(QA.archiveDone(q, { folder, days: 30, now: DONE + 29 * DAY }).moved).toEqual([]);
    expect(QA.archiveDone(q, { folder, days: 30, now: DONE + 31 * DAY }).moved).toEqual(['A']);
    expect(ids(q)).toEqual(['B']);
    expect(QA.withArchive(q, folder).tasks.map((t: any) => t.id)).toEqual(['B', 'A']);
  });

  it('with 7 days (this project: history.archiveDoneAfterDays 7) the same task moves on 12 December, not in January', () => {
    const DONE = Date.parse('2026-12-05T19:36:13.552Z');
    const q: any = {
      tasks: [{ id: 'A', title: 'A', status: 'done', added_at: '2026-12-05T10:00:00.000Z', done: new Date(DONE).toISOString() }],
      changelog: [],
    };
    const days = QA.daysOf({ history: { archiveDoneAfterDays: 7 } });
    expect(days).toBe(7);
    expect(QA.archiveDone(q, { folder, days, now: DONE }).moved).toEqual([]); // stamps A
    expect(QA.archiveDone(q, { folder, days, now: Date.parse('2026-12-11T12:00:00.000Z') }).moved).toEqual([]);
    expect(QA.archiveDone(q, { folder, days, now: Date.parse('2026-12-12T20:00:00.000Z') }).moved).toEqual(['A']);
    expect(ids(q)).toEqual([]);
    expect(QA.withArchive(q, folder).tasks.map((t: any) => t.id)).toEqual(['A']);
  });
});

// QUEUE-ARCHIVE-3 (QUEUE-ARCHIVE-1 criterion 2): one test per reader family. Each reads the same fixture twice, once
// with the finished task in queue.json and once after it moved to queue-archive.json, the way each reader composes
// the two files (withArchive, load or lookup), and gets the same answer. __tests__/historyFlow.test.ts covers info,
// explain, undo, id reuse, dependencies and cost.
describe('every reader family still sees an archived task (QUEUE-ARCHIVE-3)', () => {
  /** What a pass does (the archive first, then the queue lets go), for any task, including the kept labels. */
  const moveToArchive = (q: any, moveIds: string[]) => {
    const at = ago(1);
    const moved = q.tasks.filter((t: any) => moveIds.includes(t.id)).map((t: any) => ({ ...t, archived_at: at }));
    fs.writeFileSync(QA.archiveFile(folder), QA.archiveText([...QA.load(folder).tasks, ...moved]));
    return {
      ...q,
      tasks: q.tasks.filter((t: any) => !moveIds.includes(t.id)),
      archived: { ...(q.archived ?? {}), ...Object.fromEntries(moved.map((t: any) => [t.id, t.status])) },
    };
  };

  it('board: the task panel and the archive search find it (api/tasks.mjs), the statistics count it as before', async () => {
    const live = queueOf([
      task('OLD', { project: 'p1', feature: 'f-old', content_min: 30, started: ago(60), done: ago(58) }),
      task('NOW', { status: 'waiting', done: undefined, started: undefined }),
    ]);
    const archived = moveToArchive(live, ['OLD']);
    const file = path.join(folder, 'queue.json');
    fs.writeFileSync(file, JSON.stringify(archived));
    const { taskRoutes } = await import('../../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs');
    const answers: any[] = [];
    const ctx = {
      FILE: file,
      FOLDER: folder,
      json: (_res: unknown, code: number, body: unknown) => answers.push({ code, body }),
      branchFor: (o: any) => `queue/${o.id}`,
      branchInfo: () => ({}),
      historyFor: () => null,
      missionFor: () => null,
    };
    const routes = taskRoutes(ctx);
    routes.getTask({}, {}, new URL('http://x/api/task?id=OLD'));
    expect(answers[0].code).toBe(200);
    expect(answers[0].body).toMatchObject({ ok: true, archived: true, task: { id: 'OLD', status: 'done' } });
    routes.getArchive({}, {}, new URL('http://x/api/archive?q=f-old'));
    expect(answers[1].body).toMatchObject({ ok: true, total: 1, tasks: [{ id: 'OLD', status: 'done', feature: 'f-old' }] });
    // queue-board/data/statistics.mjs: S.statistics over withArchive.
    const strip = (q: any) => ({ ...q, tasks: q.tasks.map(({ archived: _a, archived_at: _b, ...t }: any) => t) });
    // A fixed clock: the cost window (from, to) is read from `now`, so two calls a millisecond apart would differ.
    const before = S.statistics(live, [], { now: NOW });
    const after = S.statistics(strip(QA.withArchive(archived, folder)), [], { now: NOW });
    expect(after).toEqual(before);
  });

  it('stats rounds: the fix rounds of an archived task still count (lib/roundCause.js over withArchive)', () => {
    const resumed = [{ cause: 'review-H', round: 1, usd: 0.5, severity: { H: 1 } }];
    const live = queueOf([task('OLD', { resumed }), task('NOW', { status: 'waiting', done: undefined })]);
    const archived = moveToArchive(live, ['OLD']);
    const before = RC.causeSummary(live.tasks);
    expect(before.some((c: any) => c.rounds === 1)).toBe(true);
    expect(RC.causeSummary(QA.withArchive(archived, folder).tasks)).toEqual(before);
  });
  // cli/cost.mjs cmdStats `stats rounds` still reads read().tasks without the archive: WIRE line in the QUEUE-ARCHIVE-3
  // report (cost.mjs is owned by another task). When it lands, a CLI test here can compare the two runs.
  it.todo('ravenseat stats rounds --json prints the same before and after a task moves to the archive');

  it('catalog check: an applies value only an archived task carries is still known (cli/catalog.mjs knownApplies)', () => {
    const live = queueOf([task('OLD', { domain: 'd-old', feature: 'f-old', labels: ['l-old'] }), task('NOW', { status: 'waiting', done: undefined })]);
    const archived = moveToArchive(live, ['OLD']);
    const before = CAT.knownValues(live);
    expect(before.feature.has('f-old')).toBe(true);
    expect(CAT.knownValues(archived, QA.load(folder).tasks)).toEqual(before);
    expect(CAT.knownValues(archived).feature.has('f-old')).toBe(false); // without the archive it would be lost
  });

  it('checks: the recipe precision counts an archived proposal (cli/checks.mjs precisionFacts)', () => {
    const proposal = (id: string, status: string) =>
      task(id, { status, labels: ['gate', RPR.LABEL], source: `${RPR.LABEL} unchecked-error@src/a.js`, recipe: { id: 'check-errors' } });
    const live = queueOf([proposal('G-1', 'done'), proposal('G-2', 'cancelled'), proposal('G-3', 'proposed')]);
    const archived = moveToArchive(live, ['G-1', 'G-2']);
    const facts = (tasks: any[]) => RPR.facts({ tasks, setup: {}, overrides: {}, recipes: [] });
    const before = facts(live.tasks);
    expect(before.recipes[0]).toMatchObject({ id: 'check-errors', proposals: 3, accepted: 1, declined: 1, pending: 1 });
    expect(facts([...archived.tasks, ...QA.load(folder).tasks])).toEqual(before);
  });

  it('inspection: a proposal task that moved to the archive still settles its entry (cli/inspection.mjs allTasks)', () => {
    const now = NOW;
    const state = {
      version: 1,
      entries: { 'sig-1': { id: 'sig-1', status: 'proposed', proposal: 'INSP-1', taskStatus: 'proposed', count: 3, incidents: 3 } },
    };
    const live = queueOf([task('INSP-1', { status: 'cancelled', done: undefined }), task('NOW', { status: 'waiting', done: undefined })]);
    const archived = moveToArchive(live, ['INSP-1']);
    const setup = INSP.setupOf({});
    const before = INSP.scan(state, { occurrences: [], tasks: live.tasks, now, setup });
    expect(before.state.entries['sig-1']).toMatchObject({ status: 'rejected', taskStatus: 'cancelled' });
    const archivedById = Object.fromEntries(QA.load(folder).tasks.map((o: any) => [o.id, o]));
    expect(INSP.scan(state, { occurrences: [], tasks: archived.tasks, archived: archivedById, now, setup })).toEqual(before);
  });

  describe('through the CLI (ravenseat.mjs, a temporary queue)', () => {
    const H = 3_600_000;
    const hoursAgo = (h: number) => new Date(Date.now() - h * H).toISOString();
    const GIT_ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

    function project(q: any) {
      const repo = path.join(folder, 'repo');
      fs.mkdirSync(repo);
      const g = (args: string[]) => execFileSync('git', ['-C', repo, ...GIT_ID, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() });
      g(['init', '-q', '-b', 'main']);
      fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
      g(['add', '--', 'README.md']);
      g(['commit', '-q', '-m', 'start']);
      const configFile = path.join(folder, 'queue.config.json');
      fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
      fs.writeFileSync(path.join(folder, 'times.jsonl'), '');
      const write = (x: any) => fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify(x, null, 2));
      write(q);
      const env = {
        ...process.env,
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: configFile,
        QUEUE_ROOT: folder,
        QUEUE_GIT: repo,
        QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
        QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
        DISABLE_UPDATES: '1',
      } as NodeJS.ProcessEnv;
      delete env.QUEUE_SESSION;
      /** Async (spawnSync blocks the vitest worker on a loaded machine). */
      const run = (args: string[]) =>
        new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
          const p = spawn(process.execPath, [path.join(ORCH, 'ravenseat.mjs'), ...args], { cwd: folder, env });
          let out = '';
          let err = '';
          p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
          p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
          p.on('error', reject);
          p.on('close', (code) => resolve({ code, out, err }));
        });
      return { write, run };
    }

    const cliTask = (id: string, o: Record<string, unknown> = {}) => ({
      id, title: `Task ${id}`, domain: `dom-${id}`, class: 'K', status: 'done', mission: `The mission for ${id}.`, value: 5,
      content_min: 60, depends_on: [], waiting_on: [], owned_files: [`lib/${id}.ts`], added_by: 'owner',
      added_at: hoursAgo(48), started: hoursAgo(9), done: hoursAgo(7), ...o,
    });

    it('since: the counts and the events of the window are the same after a done task moves (cli/since.mjs)', async () => {
      const live = { created: hoursAgo(72), limits: {}, resolved: [], tasks: [cliTask('EX-1'), cliTask('EX-2', { started: hoursAgo(8), done: hoursAgo(5) })] };
      // Distinct start times: two events at the same moment keep the order of the task list, which the move changes.
      const p = project(live);
      const pick = (r: { code: number | null; out: string; err: string }) => {
        expect(r.code, r.err).toBe(0);
        const j = JSON.parse(r.out);
        return { counts: j.counts, events: j.events.map((e: any) => [e.kind, e.task ?? e.id ?? null]) };
      };
      const before = pick(await p.run(['since', '--json', '--window', '7d']));
      expect(before.counts.merged).toBe(2);
      p.write(moveToArchive(live, ['EX-1']));
      expect(pick(await p.run(['since', '--json', '--window', '7d']))).toEqual(before);
    }, 60_000);

    it('inspection: a repeat adds no task and no pulse line; old INSP tasks are shown, approved and cancelled (cli/inspection.mjs)', async () => {
      const insp = (id: string, status = 'proposed') => cliTask(id, { status, started: undefined, done: undefined, added_by: 'inspection agent', labels: ['guard', 'inspection'] });
      const p = project({ created: hoursAgo(72), limits: {}, resolved: [], tasks: [insp('INSP-1'), insp('INSP-2'), insp('INSP-3', 'cancelled')] });
      const red = (track: string, cmd: string) => JSON.stringify({ time: hoursAgo(3), event: 'gate', track, branch: `queue/${track}`, failed: [cmd], errors: { [cmd]: 'Error: boom' } });
      fs.writeFileSync(path.join(folder, 'times.jsonl'), `${['A-1', 'B-2'].flatMap((t) => [red(t, 'npm run scan'), red(t, 'npm run late')]).join('\n')}\n`);
      const late = FSIG.signatureId('npm run late', 'Error: boom');
      const entry = (id: string, n: number, o: object) => ({ [id]: { id, name: id, count: 2, incidents: 2, proposal: `INSP-${n}`, ...o } });
      const state = { version: 1, entries: { ...entry('sig-1', 1, { status: 'proposed', taskStatus: 'proposed' }), ...entry(late, 3, { status: 'snoozed', taskStatus: 'cancelled', snoozedUntil: hoursAgo(1), held: { from: 'INSP-3', files: ['a.js'], questions: [] } }) } };
      fs.writeFileSync(path.join(folder, 'inspection.json'), JSON.stringify(state));
      const ok = async (...args: string[]) => {
        const r = await p.run(args);
        expect(r.code, `${args.join(' ')}: ${r.out}${r.err}`).toBe(0);
        return r.out;
      };
      expect(await ok('pulse-check', '--agent')).not.toContain('INSPECTION');
      expect(await ok('orchestrator', 'pulse')).not.toContain('INSPECTION');
      const shown = JSON.parse(await ok('inspection', '--json'));
      expect(shown.proposed).toEqual([]);
      expect(Object.fromEntries(shown.entries.map((e: any) => [e.name, e.status]))).toEqual({ 'npm run scan': 'due', 'npm run late': 'snoozed', 'sig-1': 'proposed' });
      expect(await ok('info', 'INSP-1')).toContain('INSP-1');
      await ok('approve', 'INSP-1');
      await ok('cancel', 'INSP-2');
      const { tasks } = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
      expect(tasks.map((t: any) => [t.id, t.status])).toEqual([['INSP-1', 'waiting'], ['INSP-2', 'cancelled'], ['INSP-3', 'cancelled']]);
    }, 120_000);

    it('SCAN-HIST-1: a write leaves one just due task in queue.json, and ravenseat archive moves it', async () => {
      const at = hoursAgo(30 * 24 + 1);
      const p = project({
        created: hoursAgo(72), limits: {}, resolved: [], terminal_since: { 'EX-1': at },
        tasks: [cliTask('EX-1', { added_at: at, started: at, done: at }), cliTask('EX-2', { status: 'waiting', started: undefined, done: undefined })],
      });
      const left = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks.map((t: any) => t.id);
      const edit = await p.run(['cancel', 'EX-2']);
      expect(edit.code, edit.err).toBe(0);
      expect(left()).toEqual(['EX-1', 'EX-2']);
      expect(fs.existsSync(path.join(folder, 'queue-archive'))).toBe(false);
      const pass = await p.run(['archive']);
      expect(pass.out, pass.err).toContain('Archive moved 1 task(s) to the archive (queue-archive/): EX-1');
      expect(left()).toEqual(['EX-2']);
    }, 60_000);

    it('resolutions: an answered question about a task survives the pass that archives the task', async () => {
      const live: any = queueOf([cliTask('EX-1', { added_at: ago(60), started: ago(59), done: ago(58) }), cliTask('EX-2', { status: 'waiting', done: undefined })], {
        created: ago(72),
        limits: {},
        resolved: [],
        question: { 'SP-1': { text: 'Keep EX-1 as it is?', type: 'question', task: 'EX-1' } },
        resolutions: { 'SP-1': { time: ago(58), by: 'owner', answer: 'yes', logged: true } },
      });
      const p = project(live);
      const before = await p.run(['resolutions']);
      expect(before.code, before.err).toBe(0);
      expect(before.out).toMatch(/SP-1 .*\[logged\]/);
      const q = JSON.parse(JSON.stringify(live));
      expect(QA.archiveDone(q, { folder, days: 30, now: NOW }).moved).toEqual(['EX-1']);
      p.write(q);
      const after = await p.run(['resolutions']);
      expect(after.code, after.err).toBe(0);
      expect(after.out).toBe(before.out);
    }, 60_000);
  });
});

// The version check of lib/formatVersion.js on all three files (queue.json, queue-archive.json, plans.json) through the
// real command line. The pure rules are in formatVersion.test.ts.
describe('files written by a newer Ravenseat, through the command line (FORMAT-NEWER-1)', () => {
  const OLD = '2026-01-01T10:00:00.000Z';
  const NEWER = 'has version 2, written by a newer Ravenseat: update the plugin. The file was not changed.';
  const NEWER_3 = NEWER.replace('version 2', 'version 3');
  const at = (name: string) => path.join(folder, 'q', name);
  const text = (name: string) => fs.readFileSync(at(name), 'utf8');
  const json = (name: string) => JSON.parse(text(name));
  const ravenseat = (...args: string[]) =>
    runNode(path.join(ORCH, 'queue.mjs'), args, {
      cwd: folder,
      env: cleanEnv({
        QUEUE_ROOT: folder,
        QUEUE_FOLDER: path.join(folder, 'q'),
        QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
        QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
        QUEUE_GIT: folder,
        DISABLE_UPDATES: '1',
      }),
    });
  /** `plan new` with one valid entry. */
  const planNew = (id: string) => {
    const file = path.join(folder, `${id}.json`);
    fs.writeFileSync(file, JSON.stringify({ id, title: `Plan ${id}`, project: 'example', priority: 'later', priority_reason: 'No deadline.', maturity: 'idea' }));
    return ravenseat('plan', 'new', '--file', file);
  };
  beforeEach(() => fs.writeFileSync(path.join(folder, 'queue.config.json'), '{}\n'));

  it('queue.json and plans.json with version 2: the write stops with one line, nothing changes, and reading goes on', () => {
    const open = { id: 'EX-1', title: 'Open', class: 'K', domain: 'general', mission: 'm', project: 'example', feature: 'f', status: 'waiting', added_at: OLD };
    seedQueue(path.join(folder, 'q'), { tasks: [open], extra: { version: 2 } });
    const queue = text('queue.json');
    const limit = ravenseat('limit', 'maxConcurrent', '2');
    expect(limit.code, limit.out).toBe(1);
    expect(limit.stderr.trim()).toBe(`queue.json ${NEWER}`);
    expect(text('queue.json')).toBe(queue);
    expect(ravenseat('show').code).toBe(0);
    // The read under the lock stops, before the command does its work: merge begins with this same owner row check.
    const check = ravenseat('owner-log', 'EX-1');
    expect(check.code, check.out).toBe(1);
    expect(check.stderr.trim()).toBe(`queue.json ${NEWER}`);
    expect(fs.existsSync(at('owner-log.json'))).toBe(false);

    seedQueue(path.join(folder, 'q'));
    const first = planNew('PL-EX-1');
    expect(first.code, first.out).toBe(0);
    fs.writeFileSync(at('plans.json'), JSON.stringify({ ...json('plans.json'), version: 2 }));
    const plans = text('plans.json');
    const second = planNew('PL-EX-2');
    expect(second.code, second.out).toBe(1);
    expect(second.stderr).toContain(`plans.json ${NEWER}`);
    expect(text('plans.json')).toBe(plans);
    expect(ravenseat('plan', 'show').out).toContain('PL-EX-1');
    // A rename touches both files, so it stops before the first one is written.
    const before = text('queue.json');
    const rename = ravenseat('project', 'example', '--rename', 'webshop');
    expect(rename.code, rename.out).toBe(1);
    expect(rename.stderr.trim()).toBe(`plans.json ${NEWER}`);
    expect(text('queue.json')).toBe(before);
    expect(text('plans.json')).toBe(plans);
  }, 120_000);

  it('queue-archive.json with version 3 stays as it is, with a warning; files with version 1 or none are split into months', () => {
    const done = { id: 'EX-1', title: 'Old', class: 'K', domain: 'general', mission: 'm', project: 'example', feature: 'f', status: 'done', added_at: OLD, done: OLD };
    const seed = () => seedQueue(path.join(folder, 'q'), { tasks: [done], extra: { terminal_since: { 'EX-1': OLD } } });
    seed();
    fs.writeFileSync(at('queue-archive.json'), '{"version":3,"tasks":[]}\n');
    const r = ravenseat('limit', 'maxConcurrent', '2');
    expect(r.code, r.out).toBe(0);
    expect(r.stderr).toContain(`queue-archive.json ${NEWER_3}`);
    expect(text('queue-archive.json')).toBe('{"version":3,"tasks":[]}\n');
    expect(ids(json('queue.json'))).toEqual(['EX-1']);
    expect(json('queue.json').limits.maxConcurrent).toBe(2);
    const dry = ravenseat('archive', '--dry-run');
    expect(dry.stdout.trim()).toBe(`Archive would move nothing: queue-archive.json ${NEWER_3}`);
    expect(JSON.parse(ravenseat('archive', '--dry-run', '--json').stdout)).toMatchObject({ moved: [], newer: `queue-archive.json ${NEWER_3}` });

    for (const archive of ['{"version":1,"tasks":[]}\n', '{"tasks":[]}\n']) {
      seed();
      fs.rmSync(at('queue-archive'), { recursive: true, force: true });
      fs.writeFileSync(at('queue-archive.json'), archive);
      const ok = ravenseat('limit', 'maxConcurrent', '2');
      expect(ok.code, ok.out).toBe(0);
      expect(ok.stderr).not.toContain('newer Ravenseat');
      expect(json('queue.json')).not.toHaveProperty('version');
      expect(json('queue.json').tasks).toEqual([]);
      expect(json(`queue-archive/${new Date().toISOString().slice(0, 7)}.json`)).toMatchObject({ version: 1, tasks: [{ id: 'EX-1' }] });
      expect(json('queue-archive.json')).toMatchObject({ version: 2, layout: 'months' });
      expect(text('queue-archive-before-months.json')).toBe(archive);
    }
  }, 120_000);
});
