// =============================================================
// explainShared.test.ts: `ravenseat explain` and `fill --ids` name the task whose file puts a waiting task behind the
// others (lib/logic/explain.js softLockWaits, FR-275).
//
// Locks: (1) what selectNext does: a task that shares a file with an active one is tried after every task that shares
// none, whatever its score; (2) explain names the file and the task then, also through a folder; (3) without a shared file
// the text is as before; (4) a task that something else holds is never said to wait for a file.
// Pure. The real fill --ids and start: __tests__/queueAttempt.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
const EX = require('../../../../plugin/scripts/orchestrator/lib/logic/explain.js');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOW = Date.parse('2026-12-28T12:00:00.000Z');
const DOC = 'docs/guide.md';
const task = (id: string, over: Any = {}) => ({ id, title: id, domain: `d-${id}`, class: 'K', status: 'waiting', value: 5, content_min: 30, depends_on: [], owned_files: [`src/${id}.ts`], ...over });
/** RUN runs with `held`; TOP has the highest score and owns `wants`; two more wait. Two of the three slots are free. */
const queue = ({ held = [DOC], wants = [DOC], top = {} }: Any = {}) => ({
  tasks: [task('RUN', { status: 'running', owned_files: held }), task('TOP', { value: 9, owned_files: wants, ...top }), task('X'), task('Y')],
  limits: { maxConcurrent: 3, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 },
  resolved: [],
});
const chosen = (q: Any) => L.selectNext(q, NOW).map((v: Any) => v.id);
const explain = (q: Any) => EX.explainTask(q, 'TOP', { L, now: NOW });
const waits = (q: Any) => EX.softLockWaits(q, q.tasks[1], { L, now: NOW, chosen: chosen(q) });

describe('a waiting task that shares a file with a running one (FR-275)', () => {
  it('selectNext starts the tasks that share no file first, and TOP as soon as the file is off its list', () => {
    expect(chosen(queue())).toEqual(['X', 'Y']);
    expect(chosen(queue({ wants: ['src/TOP.ts'] }))[0]).toBe('TOP');
  });

  it('explain names the file and the task that holds it', () => {
    const r = explain(queue());
    expect(r.lines.join('\n')).toContain(`shares ${DOC} with RUN (running)`);
    expect(r.lines.join('\n')).toContain('Place 3 of 3');
    expect(r.verdict).toBe('waiting for a slot, after the tasks that share no file');
  });

  it('names it too when the running task owns the folder the file is in', () => {
    const q = queue({ held: ['docs/'] });
    expect(chosen(q)).toEqual(['X', 'Y']);
    expect(explain(q).lines.join('\n')).toContain(`shares ${DOC} with RUN (running)`);
  });

  it('names a task of the same round that took the file first', () => {
    const q = queue({ held: ['src/RUN.ts'] });
    q.tasks[2] = task('X', { value: 20, owned_files: [DOC] });
    q.tasks.push(task('Z'));
    q.limits.maxConcurrent = 3;
    expect(chosen(q)).toEqual(['X', 'Y']);
    expect(waits(q)).toEqual([`shares ${DOC} with X (starts first)`]);
  });
});

describe('a limit is full and a file is shared: the limit is the cause, so no file is named (EXT-REST-1)', () => {
  /** RUN has the class and domain TOP needs; without the shared file TOP is still not chosen. */
  const full = (limits: Any, over: Any = {}) => {
    const q = queue({ top: over });
    Object.assign(q.tasks[0], over);
    Object.assign(q.limits, limits);
    return q;
  };
  it.each([
    ['the slots', full({ maxConcurrent: 1 }), 'limit maxConcurrent'],
    ['the domain', full({ maxPerDomain: 1 }, { domain: 'core' }), 'limit maxPerDomain 1'],
    ['D+', full({ maxDPlus: 1 }, { class: 'D+' }), 'limit maxDPlus 1'],
  ])('%s', (_what, q, limit) => {
    expect(chosen(q)).not.toContain('TOP');
    const r = explain(q);
    const text = r.lines.join('\n');
    expect(text).toContain(limit);
    expect(text).not.toContain('shares');
    expect(text).not.toContain('conflicts with it');
    expect(r.verdict).toBe('waiting for a slot');
    expect(waits(q)).toEqual([]);
  });

  it('the load holds every free slot: no file is named', () => {
    const q = queue();
    const load = { cpu: 0, memFreeGb: 0, diskFreeGb: 0 };
    const io = { L: { ...L, selectNext: (x: Any, now: number, o: Any) => (o.load ? [] : L.selectNext(x, now, o)) }, now: NOW };
    expect(EX.softLockWaits(q, q.tasks[1], io)).toEqual([`shares ${DOC} with RUN (running)`]);
    expect(EX.softLockWaits(q, q.tasks[1], { ...io, load })).toEqual([]);
  });

  it('a task ahead of it fills the limit in the same round: said so, not as a conflict', () => {
    const q = queue({ wants: ['src/TOP.ts'], top: { domain: 'core' } });
    q.tasks[2] = task('X', { value: 20, domain: 'core' });
    q.limits.maxPerDomain = 1;
    expect(chosen(q)).toEqual(['X', 'Y']);
    expect(explain(q).lines).toEqual(['A task picked ahead of it in the same round fills a limit it needs (maxDPlus, maxDb or maxPerDomain).']);
  });
});

describe('a task that never takes a slot by itself: the reason is named, not a file or a slot', () => {
  const free = (top: Any) => {
    const q = queue({ wants: ['src/TOP.ts'], top });
    q.limits.maxConcurrent = 6;
    return q;
  };
  it.each([
    ['the owner holds it', { hold: { reason: 'wait for Bob', at: '2026-12-28T10:00:00.000Z' } }, 'Blocked: HELD by the owner: wait for Bob (clear: ravenseat pulse-check --unhold TOP'],
    ['it is for another client', { client: 'codex' }, 'Blocked: waiting for codex: not started as an agent here'],
    ['its client is unknown', { client: 'nobody' }, 'Blocked: unknown client "nobody"'],
  ])('%s', (_what, top, reason) => {
    const q = free(top);
    expect(chosen(q)).toEqual(['X', 'Y']);
    const r = explain(q);
    expect(r.verdict).toBe('blocked');
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toContain(reason);
  });

  it('it waits for a triage verdict', () => {
    const r = EX.explainTask(free({}), 'TOP', { L, now: NOW, skip: new Set(['TOP']) });
    expect(r).toMatchObject({ verdict: 'blocked', lines: ['Blocked: it waits for a triage verdict (ravenseat triage).'] });
    expect(explain(free({})).verdict).toBe('ready: starts at the next fill');
  });

  it('another task waits for a triage verdict: explain says ready for exactly the tasks fill starts, and counts no place for it', () => {
    const q = queue({ wants: ['src/TOP.ts'] });
    q.limits.maxConcurrent = 2;
    const io = { L, now: NOW, skip: new Set(['TOP']) };
    const starts = L.selectNext(q, NOW, { skip: io.skip }).map((v: Any) => v.id);
    expect(starts).toEqual(['X']);
    const ready = ['TOP', 'X', 'Y'].filter((id) => EX.explainTask(q, id, io).verdict.startsWith('ready'));
    expect(ready).toEqual(starts);
    expect(EX.explainTask(q, 'Y', io).lines.join('\n')).toContain('Place 2 of 2');
  });
});

describe('the text is as before', () => {
  it('when no file is shared', () => {
    const q = queue({ wants: ['src/TOP.ts'], top: { value: 1 } });
    expect(chosen(q)).toEqual(['X', 'Y']);
    expect(explain(q)).toMatchObject({ verdict: 'waiting for a slot', lines: ['Place 3 of 3 among the tasks that could start (by focus step, then score).'] });
    expect(waits(q)).toEqual([]);
  });

  it('when something else holds the task: the owner\'s hold is not a wait for a file', () => {
    expect(waits(queue({ top: { hold: { reason: 'later', at: '2026-12-28T10:00:00.000Z' } } }))).toEqual([]);
  });
});
