// Tests for lib/rescuePulse.js (RESCUE-1, the rescue pulse).
//   - the stall trigger: the stuck sweep's own "acted once already" / "tried and failed" lines (made by stuckSweep.act,
//     so a wording change there breaks this test), a gate slot holder with `stuck` set, a delivery not received for
//     2 x stuck.receiveAfterMin; nothing else is a stall
//   - the once-per-stall rule: one offer line per stall per surface (pulse-check, after-compact), none for the same
//     stall again, a new line for a new stall; rescue.offer false and a running loop give none
//   - the loop lines: /loop and CronCreate prompts that name the checklist and end by pulse-check --until
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const R = require('../../../../plugin/scripts/orchestrator/lib/rescuePulse.js');
const SW = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js');
const OW = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js');

const NOW = Date.parse('2026-12-09T22:00:00.000Z');
const MIN = 60_000;

/** The sweep's real line for a finding it already acted on once (step 'again'). */
function againLine(state = 'delivered', task = 'T-1') {
  const f = { state, task, key: `${state}:${task}:1`, text: 'still here', next: 'do it', action: { kind: 'run', command: 'receive', args: [task] }, step: 'again' };
  return SW.act([f], { memory: { done: { [f.key]: '2026-12-09T21:50:00.000Z' } }, now: NOW }).items[0];
}

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rescue-'));
});
afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe('the stall trigger', () => {
  it('the sweep finding the same item twice is a stall', () => {
    const r = R.stallReasons({ sweepItems: [againLine('delivered', 'T-1')], now: NOW });
    expect(r).toHaveLength(1);
    expect(r[0].key).toBe('again:delivered:T-1');
    expect(r[0].text).toMatch(/stuck sweep found delivered T-1 again/);
  });

  it('a sweep fix that failed is a stall; a first fix or a plain STUCK line is not', () => {
    const f = { state: 'silent', task: 'T-2', key: 'silent:T-2', text: 'quiet', next: 'resume', action: { kind: 'sync', args: ['resume'] }, step: 'act' };
    const failed = SW.act([f], { deps: { runSync: () => { throw new Error('boom'); } }, now: NOW }).items[0];
    const fixed = SW.act([{ ...f, action: { kind: 'spawn', args: ['x'] } }], { deps: { spawn: () => {} }, now: NOW }).lines[0];
    expect(R.stallReasons({ sweepItems: [failed], now: NOW }).map((x) => x.key)).toEqual(['again:silent:T-2']);
    expect(R.stallReasons({ sweepItems: [fixed, 'STUCK pickedLong T-3: picked. Next: x', 'RECEIVE T-4: ...'], now: NOW })).toEqual([]);
  });

  it('a gate slot holder with no progress is a stall; a working holder is not', () => {
    const gate = { holders: [{ slot: 1, pid: 42, track: 'T-5', ageMin: 50, stuck: 'STUCK: pid 42 is alive but ...' }, { slot: 2, pid: 43, track: 'T-6', ageMin: 5, stuck: null }] };
    const r = R.stallReasons({ gate, now: NOW });
    expect(r.map((x) => x.key)).toEqual(['gate:1:42']);
    expect(r[0].text).toMatch(/gate slot 1 held by T-5 with no progress/);
  });

  it('a delivery not received for 2 x stuck.receiveAfterMin is a stall; a younger one is not', () => {
    const deliveries = [
      { id: 'T-7', status: 'DONE', mtimeMs: NOW - 31 * MIN },
      { id: 'T-8', status: 'DONE', mtimeMs: NOW - 29 * MIN },
    ];
    const r = R.stallReasons({ deliveries, now: NOW, receiveAfterMin: 15 });
    expect(r.map((x) => x.key)).toEqual([`receive:T-7:${NOW - 31 * MIN}`]);
    expect(r[0].text).toMatch(/T-7 delivered 31 min ago, not received/);
  });

  it('nothing stalled gives no reason', () => {
    expect(R.stallReasons({ sweepItems: [], gate: { holders: [] }, deliveries: [], now: NOW })).toEqual([]);
    expect(R.stallReasons({})).toEqual([]);
  });
});

describe('the offer, once per stall', () => {
  const stall = { sweepItems: [againLine('delivered', 'T-1')], found: [], gate: {} };

  it('pulse-check: a stall gives exactly one line, the same stall again gives none', () => {
    const first = R.pulseOffer({ folder, cfg: {}, ...stall, now: NOW });
    expect(first).toEqual(['The queue looks stalled (the stuck sweep found delivered T-1 again). A rescue pulse checks it every 5 min: ravenseat rescue on']);
    expect(R.pulseOffer({ folder, cfg: {}, ...stall, now: NOW + 5 * MIN })).toEqual([]);
    expect(R.pulseOffer({ folder, cfg: {}, ...stall, now: NOW + 10 * MIN })).toEqual([]);
  });

  it('pulse-check: no stall gives none and writes nothing', () => {
    expect(R.pulseOffer({ folder, cfg: {}, sweepItems: [], found: [], gate: {}, now: NOW })).toEqual([]);
    expect(fs.existsSync(path.join(folder, R.MEMORY_FILE))).toBe(false);
  });

  it('a new stall gives a new line; two reasons at once are one line', () => {
    R.pulseOffer({ folder, cfg: {}, ...stall, now: NOW });
    const gate = { holders: [{ slot: 1, pid: 42, track: 'T-5', stuck: 'STUCK' }] };
    const two = R.pulseOffer({ folder, cfg: {}, ...stall, gate, now: NOW + 5 * MIN });
    expect(two).toHaveLength(1);
    expect(two[0]).toMatch(/gate slot 1 held by T-5/);
    const three = R.pulseOffer({ folder, cfg: {}, sweepItems: [againLine('silent', 'T-9'), againLine('delivered', 'T-10')], found: [], gate: {}, now: NOW + 10 * MIN });
    expect(three).toHaveLength(1);
    expect(three[0]).toMatch(/silent T-9 again; and 1 more\)/);
  });

  it('after-compact: the stall the last pulse-check saw gives one line, once', () => {
    expect(R.afterCompactOffer({ folder, cfg: {}, now: NOW })).toBeNull();
    R.pulseOffer({ folder, cfg: {}, ...stall, now: NOW });
    const line = R.afterCompactOffer({ folder, cfg: {}, now: NOW + MIN });
    expect(line).toMatch(/^The queue looks stalled \(the stuck sweep found delivered T-1 again\)\. A rescue pulse checks it every 5 min: ravenseat rescue on$/);
    expect(R.afterCompactOffer({ folder, cfg: {}, now: NOW + 2 * MIN })).toBeNull();
  });

  it('after-compact: no stall (or a stall pulse-check has since cleared, or an old one) gives none', () => {
    R.pulseOffer({ folder, cfg: {}, ...stall, now: NOW });
    R.pulseOffer({ folder, cfg: {}, sweepItems: [], found: [], gate: {}, now: NOW + 5 * MIN });
    expect(R.afterCompactOffer({ folder, cfg: {}, now: NOW + 6 * MIN })).toBeNull();
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'rescue-'));
    try {
      R.pulseOffer({ folder: other, cfg: {}, ...stall, now: NOW });
      expect(R.afterCompactOffer({ folder: other, cfg: {}, now: NOW + 61 * MIN })).toBeNull();
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('rescue.offer false gives no offer anywhere', () => {
    const cfg = { rescue: { offer: false } };
    expect(R.pulseOffer({ folder, cfg, ...stall, now: NOW })).toEqual([]);
    expect(R.afterCompactOffer({ folder, cfg, now: NOW + MIN })).toBeNull();
  });

  it('a running loop (the rescue pulse or an away loop) gives no offer', () => {
    OW.writeAwayLoop(folder, { started: new Date(NOW).toISOString(), until: new Date(NOW + 3600_000).toISOString(), ticks: 1 });
    expect(R.pulseOffer({ folder, cfg: {}, ...stall, now: NOW })).toEqual([]);
    expect(R.afterCompactOffer({ folder, cfg: {}, now: NOW + MIN })).toBeNull();
  });

  it('the line names rescue.everyMin and the cli', () => {
    expect(R.pulseOffer({ folder, cfg: { rescue: { everyMin: 10 } }, ...stall, cli: 'node rs.mjs', now: NOW })[0]).toMatch(/every 10 min: node rs\.mjs rescue on$/);
  });
});

describe('the loop lines (rescue on)', () => {
  it('a /loop line and a CronCreate prompt that point at the checklist and end by --until', () => {
    const l = R.loopLines({ everyMin: 5, hours: 10, now: NOW, cli: 'ravenseat', checklist: 'C:/p/docs/pulse-checklist.md' });
    expect(l.until).toBe('2026-12-10T08:00Z');
    expect(l.loop).toBe(`/loop 5m ${l.prompt}`);
    expect(l.cron).toBe('*/5 * * * *');
    expect(l.prompt).toMatch(/C:\/p\/docs\/pulse-checklist\.md/);
    expect(l.prompt).toMatch(/ravenseat pulse-check --agent --include-owner --until 2026-12-10T08:00Z/);
    // The away loop's own rules read it as the loop's prompt (so the owner-back hook and LOOP END work on it).
    expect(OW.isLoopPrompt(l.prompt)).toBe(true);
    expect(OW.parseUntil(l.until, NOW)).toBe(NOW + 10 * 3600_000);
    expect(l.prompt).not.toMatch(/\n/);
  });

  it('hours and every map to /loop and cron', () => {
    expect(R.loopLines({ everyMin: 60, hours: 1, now: NOW, checklist: 'x' })).toMatchObject({ cron: '0 */1 * * *', loop: expect.stringMatching(/^\/loop 1h /) });
    expect(R.parseEvery('5m')).toBe(5);
    expect(R.parseEvery('10')).toBe(10);
    expect(R.parseEvery('2h')).toBe(120);
    for (const bad of ['0', '61m', '90m', 'soon', '', '25h']) expect(R.parseEvery(bad), bad).toBeNull();
  });

  it('settings: the defaults and the overrides', () => {
    expect(R.setupFrom({})).toEqual({ offer: true, everyMin: 5, maxHours: 10 });
    expect(R.setupFrom({ rescue: { offer: false, everyMin: 15, maxHours: 2 } })).toEqual({ offer: false, everyMin: 15, maxHours: 2 });
    expect(R.setupFrom({ rescue: { everyMin: -1, maxHours: 'x' } })).toEqual({ offer: true, everyMin: 5, maxHours: 10 });
  });

  it('the marker: the owner-back hook leaves the rescue loop running, not an away loop', () => {
    const until = '2026-12-10T08:00:00.000Z';
    R.markOn(folder, { until, everyMin: 5, now: NOW });
    expect(R.isRescueLoop({ until, ticks: 1 }, folder)).toBe(true);
    expect(R.isRescueLoop({ until: '2026-12-10T09:00:00.000Z', ticks: 1 }, folder)).toBe(false);
    expect(R.isRescueLoop({ until, ended: { why: 'x' } }, folder)).toBe(false);
    R.markOff(folder, { now: NOW });
    expect(R.isRescueLoop({ until, ticks: 1 }, folder)).toBe(false);
  });

  it('rescue off before the first tick: that tick (pulse-check --until) ends the loop', () => {
    const l = R.loopLines({ everyMin: 5, hours: 2, now: NOW, checklist: 'x' });
    R.markOn(folder, { until: l.until, everyMin: 5, now: NOW });
    expect(R.status(folder, { now: NOW }).on).toBe(true);
    R.markOff(folder, { now: NOW + MIN });
    const tick = OW.awayLoopTick(OW.readAwayLoop(folder), { until: OW.parseUntil(l.until, NOW), now: NOW + 5 * MIN });
    expect(tick.end).toBe('rescue off');
    expect(R.status(folder, { now: NOW + 5 * MIN }).on).toBe(false);
  });

  // Salvaged from reviewFixesS12.test.ts (TC-1c, RV-SMALL C2): rescue off never ends someone else's away loop.
  it('rescue off ends its own away loop, and leaves a live loop with another end running', () => {
    const until = new Date(NOW + 8 * 3600_000).toISOString();
    R.markOn(folder, { until, everyMin: 5, now: NOW });
    const other = { started: new Date(NOW).toISOString(), until: new Date(NOW + 10 * 3600_000).toISOString(), max_ticks: null, ticks: 3 };
    OW.writeAwayLoop(folder, other);
    R.markOff(folder, { now: NOW });
    expect(OW.readAwayLoop(folder).ended).toBeUndefined();
    expect(OW.readAwayLoop(folder).until).toBe(other.until);
    R.markOn(folder, { until, everyMin: 5, now: NOW });
    OW.writeAwayLoop(folder, { started: new Date(NOW).toISOString(), until, max_ticks: null, ticks: 2 });
    R.markOff(folder, { now: NOW });
    expect(OW.readAwayLoop(folder).ended.why).toBe('rescue off');
  });
});
