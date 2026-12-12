// =============================================================
// questionBuilders.test.ts: every owner question the code builds itself carries the full card (audit gap 3,
// plans/owner-questions-audit-2026-12-05.md).
//
// The owner's rule: a question that reaches the owner says what it is about, why it matters and what is affected
// (context), what follows from yes and from no (if_yes, if_no), its category, and a recommendation that is one of its
// choices. Each builder below is run through setQuestion with strict on, the same check `ravenseat question` uses, so a
// new builder (or a changed one) without the card fails here. Add every new builder to BUILDERS.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
type Q = Record<string, unknown>;
type Queue = { tasks: Record<string, unknown>[]; resolved?: string[]; question?: Record<string, Q>; [k: string]: unknown };
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as {
  setQuestion: (queue: Queue, input: unknown, now?: string, opts?: { strict?: boolean }) => { set: string[]; error: string[] };
  syncFocusEnd: (queue: Queue, o?: { now?: string }) => { question: string | null; created: boolean };
};
const T = require('../../../../plugin/scripts/orchestrator/lib/queueTriage.js');
const PR = require('../../../../plugin/scripts/orchestrator/lib/planReview.js');
const CW = require('../../../../plugin/scripts/orchestrator/lib/ciWatch.js');
const GB = require('../../../../plugin/scripts/orchestrator/lib/gateBroken.js');
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');
const FP = require('../../../../plugin/scripts/orchestrator/lib/fixPlateau.js');
const CP = require('../../../../plugin/scripts/orchestrator/lib/checkpoint.js');
const PC = require('../../../../plugin/scripts/orchestrator/lib/planPostCheck.js');
const TOL = require('../../../../plugin/scripts/orchestrator/lib/planTolerance.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = '2026-12-05T10:00:00.000Z';
const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const LONG = 'A very long task title that goes on and on '.repeat(6).trim();
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: LONG,
  domain: 'd',
  class: 'K',
  status: 'waiting',
  mission: 'Do it.',
  value: 5,
  content_min: 30,
  added_at: NOW,
  ...extra,
});
/** The question a builder put into a queue, as setQuestion input. */
const registered = (queue: Queue, id: string) => {
  const { added_at: _a, track: _t, ...q } = queue.question?.[id] ?? {};
  return { [id]: q };
};

/** A focus on one project whose only task is done (the focus has ended), and two ready tasks outside it. */
const focusQueue = ({ withRest = true } = {}): Queue => ({
  projects: { warehouse: { title: 'Warehouse', prefixes: ['SB-'] }, tool: { title: 'Tool', prefixes: ['VK-'] } },
  limits: { maxConcurrent: 10, maxDPlus: 4, maxPerDomain: 7, maxDb: 6 },
  tasks: [task('SB-1', { status: 'done', domain: 'sb' }), ...(withRest ? [task('VK-1', { domain: 'vk1' }), task('VK-2', { domain: 'vk2' })] : [])],
  focus: { name: 'Goods', from: NOW, to: null, order: ['project:warehouse'], rest: 'fill' },
});

/** Every builder of a system question: name -> the setQuestion input it makes. */
const BUILDERS: Record<string, () => Record<string, Q>> = {
  'triage done': () => {
    const q: Queue = { tasks: [task('A1')] };
    const r = T.recordVerdict(q, 'A1', { verdict: 'done', note: `Already in src/a.ts:12. ${'More evidence. '.repeat(60)}`, now: NOW });
    return registered(q, r.question);
  },
  'triage stale': () => {
    const q: Queue = { tasks: [task('A1')] };
    const r = T.recordVerdict(q, 'A1', { verdict: 'stale', note: 'The module was removed in src/b.ts:3', now: NOW });
    return registered(q, r.question);
  },
  'plan review ask': () => {
    const q: Queue = { tasks: [task('DB1')] };
    const r = PR.recordPlanReview(q, 'DB1', { result: 'ask', note: 'The schema in db/x.sql:4 is shared', setup: { mode: 'block' }, now: NOW });
    return registered(q, r.question);
  },
  'ci infra': () => {
    const items = [{ run: { databaseId: 11, name: 'CI', workflowName: 'CI' }, kind: 'infra', reason: 'cancelled '.repeat(80) }];
    const x = CW.infraQuestion({ sha: SHA, branch: 'develop', items, reportFile: '/q/'.padEnd(300, 'x') });
    return { [x.id]: x.question };
  },
  'gate broken (program missing)': () => {
    const v = { commands: ['npm test'], program: 'npm', question: 'T1.nogateabcdef01' };
    return GB.question(task('T1'), v);
  },
  'gate broken (clean setup)': () => {
    const v = GB.setupVerdict({ id: 'T1', reason: 'the install failed '.repeat(40), setupHash: 'abcdef0123456789' });
    return GB.question(task('T1'), v);
  },
  'done-check cap': () => {
    const cap = DC.fixCap({ id: 'A', resumed: [1, 2, 3].map((round) => ({ round, reason: 'fix' })) }, {}, {});
    return DC.capQuestion(task('A'), cap, { lastFailure: 'the done command was red (exit 1)' });
  },
  'fix plateau': () => FP.plateauQuestion(task('A'), { kind: 'tip', previous: 1, questionId: 'A.plateau1' }),
  'focus end (ready work outside the focus)': () => {
    const q = focusQueue();
    const e = L.syncFocusEnd(q, { now: NOW });
    return registered(q, e.question as string);
  },
  'focus end (nothing ready)': () => {
    const q = focusQueue({ withRest: false });
    const e = L.syncFocusEnd(q, { now: NOW });
    return registered(q, e.question as string);
  },
  'plan post-check (no recommendation by design)': () => {
    const x = PC.postCheckQuestion({ id: 'P-1', title: 'Plan one', size: 'M' }, 'users can sign in');
    return { [x.id]: x.question };
  },
  'checkpoint (condition)': () => {
    const x = CP.checkpointQuestion({ plan: 'P-1', stage: ['S1', 'S2'], success: 'users can sign in' });
    return { [x.id]: x.question };
  },
  'plan tolerance': () => {
    const q: Queue = { tasks: Array.from({ length: 11 }, (_, i) => task(`PX-${i + 1}`, { plan: 'PX' })) };
    TOL.apply(q, { id: 'PX', size: 'L' }, { now: NOW });
    return registered(q, 'TOL-PX');
  },
};

describe('the focus-end question (audit gap 4)', () => {
  it('recommends continuing when ready tasks wait outside the focus, and a new focus when none do; the context counts them', () => {
    const ready = BUILDERS['focus end (ready work outside the focus)']();
    const [a] = Object.values(ready);
    expect(a.recommendation).toBe('Continue the regular queue');
    expect(a.context).toMatch(/2 tasks are ready outside the focus/);
    const none = BUILDERS['focus end (nothing ready)']();
    const [b] = Object.values(none);
    expect(b.recommendation).toBe('Set a new focus');
    expect(b.context).toMatch(/no task is ready outside the focus/);
  });
});

describe('every system question builder passes the strict card check', () => {
  for (const [name, build] of Object.entries(BUILDERS))
    it(name, () => {
      const input = build();
      const [id] = Object.keys(input);
      expect(id, name).toBeTruthy();
      const q = input[id];
      const r = L.setQuestion({ tasks: [] }, input, NOW, { strict: true });
      expect(r.error, name).toEqual([]);
      expect(String(q.context ?? '').trim(), `${name}: context`).not.toBe('');
      if ((q.type ?? 'question') !== 'question') return;
      const choices = (q.choices as string[] | undefined) ?? [];
      if (q.recommendation == null) {
        expect(String(q.no_recommendation_reason ?? '').trim(), `${name}: no recommendation needs a reason`).not.toBe('');
        return;
      }
      expect(choices.length, `${name}: choices`).toBeGreaterThanOrEqual(2);
      expect(choices, `${name}: the recommendation is a choice`).toContain(q.recommendation);
    });
});
