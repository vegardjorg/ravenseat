// Tests for lib/rescuePulse.js (RESCUE-1, the rescue pulse).
//   - the loop lines: /loop and CronCreate prompts that name the checklist and end by pulse-check --until
//   - the marker: the owner-back hook leaves the rescue loop running; rescue off ends only its own loop
//   - GUARD-FOLD-B2: the stall offer (guard B-2) is folded into the stuck sweep (its tests are in stuckSweep.test.ts):
//     no offer is left, after a compaction neither, and the old offer's memory keys are dropped
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const R = require('../../../../plugin/scripts/orchestrator/lib/rescuePulse.js');
const OW = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js');

const NOW = Date.parse('2026-12-09T22:00:00.000Z');
const MIN = 60_000;

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rescue-'));
});
afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe('the stall offer is folded into the stuck sweep (GUARD-FOLD-B2)', () => {
  it('no offer function is left; after a compaction there is no offer line', () => {
    expect(R.pulseOffer).toBeUndefined();
    expect(R.stallReasons).toBeUndefined();
    expect(R.afterCompactOffer({ folder, cfg: {}, now: NOW })).toBeNull();
  });

  it('the old offer memory (stall, offered) is dropped on the next write; the loop marker stays', () => {
    fs.writeFileSync(path.join(folder, R.MEMORY_FILE), JSON.stringify({ stall: { at: 'x', reasons: [] }, offered: { a: { pulse: 'x' } } }));
    R.markOn(folder, { until: '2026-12-10T08:00:00.000Z', everyMin: 5, now: NOW });
    const m = R.readMemory(folder);
    expect(Object.keys(m)).toEqual(['loop']);
    expect(R.status(folder, { now: NOW })).not.toHaveProperty('stall');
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

  it('settings: the defaults and the overrides; rescue.offer is no setting any more', () => {
    expect(R.setupFrom({})).toEqual({ everyMin: 5, maxHours: 10 });
    expect(R.setupFrom({ rescue: { offer: false, everyMin: 15, maxHours: 2 } })).toEqual({ everyMin: 15, maxHours: 2 });
    expect(R.setupFrom({ rescue: { everyMin: -1, maxHours: 'x' } })).toEqual({ everyMin: 5, maxHours: 10 });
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
