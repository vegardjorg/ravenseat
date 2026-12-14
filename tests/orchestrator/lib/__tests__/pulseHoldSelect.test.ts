// =============================================================
// pulseHoldSelect.test.ts: PULSE-HOLD-2, a task the owner holds (`hold: { reason, from }`, pulse-check --hold) is
// never started: selectNext (fill, start, the loop) and the cloud auto-send leave it out, the next task gets the
// slot, and state() gives it the HELD blocker line that show prints. Pure logic, no process.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;
const CAS = require('../../../../plugin/scripts/orchestrator/lib/cloudAutoSend.js') as any;
const CL = require('../../../../plugin/scripts/orchestrator/lib/logic/cloud.js') as any;
const { spaceUse } = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js');
const { rankingContext, ranking, score } = require('../../../../plugin/scripts/orchestrator/lib/logic/ranking.js');
const { clientWait } = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');
const { isBatched } = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
const { uncommittedCollision } = require('../../../../plugin/scripts/orchestrator/lib/logic/commits.js');
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const HOLD = { reason: 'owner reviews it by hand', from: '2026-12-14T10:00:00.000Z' };

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'app',
  class: 'K',
  status: 'waiting',
  mission: `Mission for ${id}.`,
  value: 5,
  content_min: 30,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  ...extra,
});

const queueOf = (tasks: object[], limits: Record<string, number> = {}) => ({
  tasks,
  resolved: [],
  projects: {},
  limits: { maxConcurrent: 10, maxDPlus: 4, maxPerDomain: 7, maxDb: 6, ...limits },
});

describe('selectNext leaves out a held task (PULSE-HOLD-2)', () => {
  it('a held waiting task is not started; the next task takes its slot', () => {
    // A has the higher value, so without the hold it is first, and with one slot it is the only one.
    const q = queueOf([task('A', { value: 9, hold: HOLD }), task('B', { value: 2 })], { maxConcurrent: 1 });
    expect(L.selectNext(q, NOW).map((v: { id: string }) => v.id)).toEqual(['B']);
  });

  it('without the hold the same task starts (the hold is the only reason)', () => {
    const q = queueOf([task('A', { value: 9 }), task('B', { value: 2 })], { maxConcurrent: 1 });
    expect(L.selectNext(q, NOW).map((v: { id: string }) => v.id)).toEqual(['A']);
  });

  it('a hold without a reason, or on a done task, holds nothing', () => {
    const q = queueOf([task('A', { hold: { reason: '  ' } }), task('B', { hold: 'yes' })]);
    expect(L.selectNext(q, NOW).map((v: { id: string }) => v.id).sort()).toEqual(['A', 'B']);
  });

  it('state() counts it as blocked, with the HELD line first and the way to clear it', () => {
    const q = queueOf([task('A', { hold: HOLD, depends_on: ['B'] }), task('B', { hold: HOLD })]);
    const t = L.state(q, undefined, { now: NOW });
    expect(t.canStart).toBe(0);
    const b = t.blocked.find((x: { id: string }) => x.id === 'B');
    expect(b.blockers).toHaveLength(1);
    expect(b.blockers[0]).toMatch(/^HELD by the owner: owner reviews it by hand/);
    expect(b.blockers[0]).toContain('pulse-check --unhold B');
    expect(b.blockers[0]).toContain('edit B --unhold');
    // Held and waiting on a dependency: the hold is said first, the dependency still after it.
    const a = t.blocked.find((x: { id: string }) => x.id === 'A');
    expect(a.blockers[0]).toMatch(/^HELD by the owner/);
    expect(a.blockers.length).toBeGreaterThan(1);
  });
});

describe('cloud auto-send leaves out a held task (PULSE-HOLD-2)', () => {
  const LM = { spaceUse, rankingContext, ranking, score, clientWait, isBatched, uncommittedCollision };
  const assess = (q: { tasks: unknown[] }, o: { id: string; mission: string }) => ({
    suitability: CL.cloudSuitable(q, o.id, { pushedHead: 'abc1234', changed: [], missionText: o.mission }),
  });
  const pick = (queue: object) =>
    CAS.pickAutoCloudCandidates(queue, { cfg: { cloud: { sendClasses: ['K', 'U'] } }, L: LM, assess, now: NOW, max: 5 }).map(
      (c: { o: { id: string } }) => c.o.id,
    );

  it('a held task is not sent; the others are', () => {
    expect(pick({ tasks: [task('A', { hold: HOLD }), task('B')], resolved: [], projects: {} })).toEqual(['B']);
  });
});
