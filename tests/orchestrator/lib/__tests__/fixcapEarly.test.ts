// FIXCAP-EARLY-1 (FR-203): the fix round question is registered when the last reviewer report of the round is in, so the
// orchestrator asks the owner once, with its id. Unit level: no process and no file. The way through the CLI and the stop
// hook's child is in tests/orchestrator/__tests__/reviewItemsFlow.test.ts (FIXCAP-EARLY-1).
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { capQuestionFromStop, startCapCheck } from '../../../../plugin/scripts/orchestrator/hook-time.mjs';

const require = createRequire(import.meta.url);
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');
const ER = require('../../../../plugin/scripts/orchestrator/lib/errorRoute.js');
const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');

type Any = Record<string, unknown>;
const SHA = 'a'.repeat(40);
const REVIEW_AT = '2026-12-26T01:43:00.000Z';
const finding = (cls: string, more: Any = {}) => ({
  key: 'reviewer#1:M1', code: 'M1', severity: 'M', mark: 'fix-round', class: cls, text: 'The refusal is too wide.', status: 'open', reviewer: 'reviewer', round: 1, ...more,
});
const task = (more: Any = {}) => ({
  id: 'T-1', title: 'Task T-1', class: 'D', status: 'review', review_at: REVIEW_AT, review_sha: SHA, review_reviewers: ['reviewer', 'reviewer-security'], review_items: [finding('security-design')], ...more,
});
const report = (type: string, more: Any = {}) => ({
  type, time: '2026-12-26T01:46:00.000Z', bound: { sha: SHA, round: 1 }, report: { counts: { H: 0, M: 1, L: 0 }, items: [], note: null }, ...more,
});
const BOTH = [report('reviewer'), report('reviewer-security')];
const queueOf = (o: Any, more: Any = {}) => ({ tasks: [o], resolved: [], question: {}, ...more }) as Any & { question: Record<string, Any> };
const capOf = (o: Any, { queue = queueOf(o), reports = BOTH as unknown, cfg = {} }: { queue?: Any; reports?: unknown; cfg?: Any } = {}) =>
  DC.capToAsk(o, queue, cfg, { reports, causes: ER.resumeCauses(o) });

describe('capToAsk: when the next fix round needs the owner', () => {
  it('asks once the last reviewer report is in, not before', () => {
    expect(capOf(task(), { reports: [report('reviewer')] })).toBeNull();
    expect(capOf(task(), { reports: null })).toBeNull();
    expect(capOf(task())).toMatchObject({ allowed: false, questionId: 'T-1.fixcap0', reason: 'owner-call' });
  });

  it('a report for another commit or round is not in', () => {
    expect(capOf(task(), { reports: [report('reviewer'), report('reviewer-security', { bound: { sha: 'b'.repeat(40), round: 1 } })] })).toBeNull();
  });

  it('a round that needs no owner registers no question', () => {
    expect(capOf(task({ review_items: [finding('correctness')] }))).toBeNull();
    expect(capOf(task({ review_items: [] }))).toBeNull();
    expect(capOf(task({ review_items: [finding('security-design', { status: 'fixed' })] }))).toBeNull();
    expect(capOf(task({ review_items: [finding('security-design', { mark: 'defer', severity: 'L' })] }))).toBeNull();
  });

  it('a task that is not waiting for its next round registers no question', () => {
    expect(capOf(task({ status: 'running' }))).toBeNull();
    expect(capOf(task({ review_reviewers: [] }))).toBeNull();
    // The round has started: the task is still in review until its agent runs.
    expect(capOf(task({ resumed: [{ round: 1, reason: 'fix', time: '2026-12-26T01:47:00.000Z' }] }))).toBeNull();
    expect(capOf(task({ attempts: [{ state: 'reserved', round: 1 }] }))).toBeNull();
  });

  it('at the hard limit code findings ask too, as resume does', () => {
    const o = task({ review_items: [finding('correctness')] });
    expect(capOf(o, { cfg: { maxFixRounds: 0, errorRoute: { mode: 'ask' } } })).toMatchObject({ questionId: 'T-1.fixcap0', reason: 'mode-ask' });
  });

  it('an answered question is not asked again, yes or no', () => {
    const o = task();
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }));
    for (const answer of ['Keep the guard as it is today', 'Take it over']) {
      const said = { ...queue, resolved: ['T-1.fixcap0'], resolutions: { 'T-1.fixcap0': { answer, by: 'owner', time: '2026-12-26T01:50:00.000Z' } } };
      expect(capOf(o, { queue: said })).toBeNull();
    }
  });
});

describe('askCapQuestion: the one way to register it', () => {
  it('twice (the last report and resume) is one question with the same id, text and time', () => {
    const o = task() as Any;
    const queue = queueOf(o);
    expect(DC.askCapQuestion(queue, o, capOf(o, { queue })).error).toEqual([]);
    const first = structuredClone(queue.question);
    expect(DC.askCapQuestion(queue, o, DC.fixCap(o, queue, {}, { causes: ER.resumeCauses(o) })).error).toEqual([]);
    expect(queue.question).toEqual(first);
    expect(Object.keys(queue.question)).toEqual(['T-1.fixcap0']);
    expect(o.waiting_on).toEqual(['T-1.fixcap0']);
    expect(o.blocks).toMatchObject([{ code: 'owner-question', registered: ['T-1.fixcap0'] }]);
  });

  it('capQuestionLines prints the whole question and asks for the id in the question sentence', () => {
    const o = task();
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }));
    const text = DC.capQuestionLines(queue, 'T-1.fixcap0', { cli: 'ravenseat' }).join('\n');
    const q = queue.question['T-1.fixcap0'] as { text: string; choices: string[]; context: string };
    for (const part of [q.text, q.context, ...q.choices]) expect(text).toContain(part);
    expect(text).toContain('T-1.fixcap0 in the sentence that ends in "?"');
  });
});

describe('capNotNeeded: the question goes away with the finding it asked about', () => {
  const asked = () => {
    const o = task() as Any;
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }));
    return { o, queue };
  };
  const idle = (o: Any, queue: Any) => DC.capNotNeeded(queue, o);

  it('kept while the finding is open, withdrawn when it is closed, never when it is answered', () => {
    const { o, queue } = asked();
    expect(idle(o, queue)).toBe(false);
    o.review_items = [finding('security-design', { status: 'rejected' })];
    expect(idle(o, queue)).toBe(true);
    expect(idle(o, { ...queue, resolved: ['T-1.fixcap0'] })).toBe(false);
  });

  it('a plateau question of the task is never taken away with it', () => {
    const { o, queue } = asked();
    queue.question['T-1.plateau1'] = { text: 'T-1 (x): stuck?', source: 'fix-round plateau (T-1)' };
    o.review_items = [];
    expect(idle(o, queue)).toBe(false);
  });

  it('a hard limit question names no finding: it goes when the review asked it, and stays when resume did', () => {
    const cfg = { maxFixRounds: 0, errorRoute: { mode: 'ask' } };
    for (const [early, gone] of [[true, true], [false, false]]) {
      const o = task({ review_items: [finding('correctness')] }) as Any;
      const queue = queueOf(o);
      DC.askCapQuestion(queue, o, capOf(o, { queue, cfg }), { early: true });
      if (!early) DC.askCapQuestion(queue, o, DC.fixCap(o, queue, cfg, { causes: ER.resumeCauses(o) }));
      expect(idle(o, queue)).toBe(false);
      o.review_items = [finding('correctness', { status: 'fixed' })];
      expect(idle(o, queue)).toBe(gone);
    }
  });

  it('an early question leaves a blocker of another kind open', () => {
    const o = task({ blocks: [{ code: 'gate-red', from: REVIEW_AT }] }) as Any;
    const queue = queueOf(o);
    DC.askCapQuestion(queue, o, capOf(o, { queue }), { early: true });
    expect(Object.keys(queue.question)).toEqual(['T-1.fixcap0']);
    expect(o.blocks).toEqual([{ code: 'gate-red', from: REVIEW_AT }]);
  });
});

describe('the owner line check is as strict as before (FR-203)', () => {
  const call = { name: 'resolve', args: ['T-1.fixcap0', '--answer', 'Option B', '--by', 'owner'] };
  const at = Date.parse('2026-12-26T01:48:50.000Z');
  const later = () => ({ added_at: '2026-12-26T01:48:57.000Z' });
  const earlier = () => ({ added_at: '2026-12-26T01:46:40.000Z' });
  // What the orchestrator wrote on 26.12: the id in a line that ends in a colon, the question without it.
  const asked = 'Only T-1 is left, and it is waiting for your answer:\n\n**1. How should we close the gap?**\n- **B.** Fix the refusals.';

  it('an owner line older than the question that does not name it is refused', () => {
    expect(OC.lateQuestions(call, { text: 'The local board. Option b', at, asked }, later)).toEqual(['T-1.FIXCAP0']);
  });

  it('the same line answers a question that was registered before it', () => {
    expect(OC.lateQuestions(call, { text: 'The local board. Option b', at, asked }, earlier)).toEqual([]);
  });

  it('the task id counts only inside the question sentence', () => {
    expect(OC.lateQuestions(call, { text: 'Option b', at, asked: 'How should we close the gap in T-1?' }, later)).toEqual([]);
  });
});

describe('capQuestionFromStop: the reviewer stop starts the check', () => {
  const run = (type: string, o: Any | null = task(), trackId: string | null = 'T-1') => {
    const started: Any[] = [];
    const deps = { main: () => '/main', queue: () => ({ tasks: o ? [o] : [] }), startCheck: (x: Any) => started.push(x) };
    const r = capQuestionFromStop({ agent: { type }, cwd: '/wt' }, { trackId, deps });
    return { r, started };
  };

  it('a chosen reviewer of a task in review starts one child in the main checkout', () => {
    expect(run('ravenseat:reviewer-security')).toMatchObject({ r: { started: true }, started: [{ id: 'T-1', cwd: '/main' }] });
  });

  it.each([
    ['a track agent', 'ravenseat:track', task(), 'T-1'],
    ['a reviewer receive did not choose', 'ravenseat:reviewer-tests', task(), 'T-1'],
    ['a task that is not in review', 'ravenseat:reviewer', task({ status: 'done' }), 'T-1'],
    ['no task', 'ravenseat:reviewer', null, 'T-1'],
    ['no track id', 'ravenseat:reviewer', task(), null],
  ])('%s starts nothing', (_name, type, o, id) => {
    expect(run(type as string, o as Any | null, id as string | null)).toMatchObject({ r: { started: false }, started: [] });
  });

  it('the child is one detached, hidden start of the hook with the task id, and a failed start is a line in its log', () => {
    const runs = mkdtempSync(join(tmpdir(), 'cap-check-'));
    try {
      const seen: Any[] = [];
      const log = startCapCheck({ id: 'T-1', cwd: runs }, {
        runs,
        now: 7,
        spawnFn: (_node: string, args: string[], opts: Any) => {
          seen.push({ args: args.slice(1), detached: opts.detached, windowsHide: opts.windowsHide, cwd: opts.cwd });
          throw new Error('no such program');
        },
      });
      expect(seen).toEqual([{ args: ['--ask-cap', 'T-1'], detached: true, windowsHide: true, cwd: runs }]);
      expect(basename(log)).toBe('cap-check-T-1-7.log');
      expect(readFileSync(log, 'utf8')).toContain('cap check T-1: spawn error');
    } finally {
      rmSync(runs, { recursive: true, force: true });
    }
  });

  it('an error starts nothing and never throws', () => {
    const deps = { main: () => '/main', queue: () => { throw new Error('locked'); }, startCheck: () => undefined };
    expect(capQuestionFromStop({ agent: { type: 'reviewer' } }, { trackId: 'T-1', deps })).toMatchObject({ started: false, reason: 'error: locked' });
  });
});
