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
