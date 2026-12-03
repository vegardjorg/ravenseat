// =============================================================
// awayLoop.test.ts: the away loop has an end (FL-5).
//
// Why: an orchestrator may set up its own recurring check (CronCreate or /loop) while the owner is away. Nothing stopped
// that loop when the owner came back, so it kept firing, and costing tokens, next to the owner's own conversation.
//
// Locks, where each rule is enforced (lib/ownerWait.js, the pure rules):
//   - parseUntil: HH:MM is the next such local time (today, or tomorrow when it has passed), an ISO time is itself, and
//     anything else is null;
//   - awayLoopTick: a new loop starts at tick 1; the same loop counts on; the end comes when the time has passed or
//     after max ticks (the tick after the last allowed one); a loop the hook ended stays ended;
//   - isLoopPrompt: the loop's own scheduled prompt (it names pulse-check --until) is not the owner.
// The pulse-check flow is in __tests__/pulseCheckFlow.test.ts, the hook in the hook section below.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const W = require('../ownerWait.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const at = (h: number, m = 0) => {
  const d = new Date(2026, 11, 4, h, m, 0, 0);
  return d.getTime();
};

describe('parseUntil', () => {
  it('HH:MM later today is today; one that has passed is tomorrow', () => {
    const now = at(22, 0);
    expect(W.parseUntil('23:30', now)).toBe(at(23, 30));
    expect(W.parseUntil('07:00', now)).toBe(at(7, 0) + 24 * 3600_000);
    expect(W.parseUntil('7:05', now)).toBe(at(7, 5) + 24 * 3600_000);
  });

  it('an ISO time is itself; anything else is null', () => {
    expect(W.parseUntil('2026-12-05T06:00:00.000Z', at(22))).toBe(Date.parse('2026-12-05T06:00:00.000Z'));
    for (const bad of ['', 'soon', '25:00', '7', '12:61', null]) expect(W.parseUntil(bad, at(22)), String(bad)).toBeNull();
  });
});

describe('awayLoopTick', () => {
  const until = at(23, 0);

  it('a new loop starts at tick 1 and goes on before the time', () => {
    const r = W.awayLoopTick(null, { until, maxTicks: null, now: at(22, 0) });
    expect(r.end).toBeNull();
    expect(r.state).toMatchObject({ until: new Date(until).toISOString(), ticks: 1, max_ticks: null });
    const r2 = W.awayLoopTick(r.state, { until, maxTicks: null, now: at(22, 30) });
    expect(r2.end).toBeNull();
    expect(r2.state.ticks).toBe(2);
    expect(r2.state.started).toBe(r.state.started);
  });

  it('ends when the time has passed, and records why', () => {
    const r = W.awayLoopTick(null, { until, maxTicks: null, now: at(22, 0) });
    const end = W.awayLoopTick(r.state, { until, maxTicks: null, now: at(23, 0) });
    expect(end.end).toMatch(/23:00 has passed/);
    expect(end.state.ended).toMatchObject({ why: end.end });
    expect(W.loopEndLine(end.end)).toBe(`LOOP END: ${end.end}. Stop the recurring check.`);
  });

  it('ends on the tick after max ticks', () => {
    let s = null;
    for (let i = 1; i <= 3; i += 1) {
      const r = W.awayLoopTick(s, { until, maxTicks: 3, now: at(22, i) });
      expect(r.end, `tick ${i}`).toBeNull();
      s = r.state;
    }
    const end = W.awayLoopTick(s, { until, maxTicks: 3, now: at(22, 4) });
    expect(end.end).toMatch(/3 ticks/);
  });

  it('another --until is a new loop; an ended loop stays ended', () => {
    const r = W.awayLoopTick({ until: new Date(at(20)).toISOString(), ticks: 9, max_ticks: null, ended: { at: 'x', why: 'old' } }, { until, maxTicks: null, now: at(22) });
    expect(r.end).toBeNull();
    expect(r.state.ticks).toBe(1);
    const ended = W.awayLoopTick({ ...r.state, ended: { at: 'x', why: 'the owner is back' } }, { until, maxTicks: null, now: at(22, 5) });
    expect(ended.end).toBe('the owner is back');
    expect(W.awayLoopRunning(ended.state)).toBe(false);
    expect(W.awayLoopRunning(r.state)).toBe(true);
    expect(W.awayLoopRunning(null)).toBe(false);
  });
});

describe('isLoopPrompt', () => {
  it('the scheduled prompt names pulse-check --until; the owner\'s words do not', () => {
    expect(W.isLoopPrompt('Run `ravenseat pulse-check --until 07:00` and act on it.')).toBe(true);
    expect(W.isLoopPrompt('node scripts/orchestrator/queue.mjs pulse-check --scratchpad x --until 2026-12-05T06:00:00Z')).toBe(true);
    expect(W.isLoopPrompt('I am back, what happened?')).toBe(false);
    expect(W.isLoopPrompt('run pulse-check')).toBe(false);
  });
});
