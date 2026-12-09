// =============================================================
// runOnce.test.ts: stateless ravenseat run --once supervisor rules, exit codes and lock (HL-0 & SEAM-5), and the
// tracks.autoMerge on/off for --auto-merge with tracks.launch (AM-1).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const SUP = require('../supervisor.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

describe('lib/supervisor.js (ravenseat run --once, SEAM-5)', () => {
  it('findReadyToMerge excludes partial deliveries, open blockers, and unresolved waiting_on/merge_waiting_on', () => {
    const queue = {
      resolved: ['Q-DONE'],
      tasks: [
        { id: 'OK', status: 'review', waiting_on: ['Q-DONE'], merge_waiting_on: [] },
        { id: 'PARTIAL', status: 'review', delivered_partial: true },
        { id: 'BLOCKED', status: 'review', blocks: [{ code: 'merge-hold', from: '2026-12-08T10:00:00Z' }] },
        { id: 'HOLD', status: 'review', merge_waiting_on: ['Q-OPEN'] },
        { id: 'FORCE-WAIT', status: 'review', waiting_on: ['Q-OPEN'] },
        { id: 'RUN', status: 'running' },
      ],
    };
    expect(SUP.findReadyToMerge(queue)).toEqual(['OK']);
  });

  it('decideTickExit returns 0 (work), 3 (idle), 14 (waiting on owner) and 1 (error)', () => {
    expect(SUP.EXIT_WORK_LEFT).toBe(0);
    expect(SUP.EXIT_IDLE).toBe(3);
    expect(SUP.EXIT_WAITING_OWNER).toBe(14);
    expect(SUP.EXIT_ERROR).toBe(1);

    expect(SUP.decideTickExit({ queue: { tasks: [{ id: 'A', status: 'done' }], resolved: [] } })).toBe(3);
    expect(SUP.decideTickExit({ queue: { tasks: [{ id: 'A', status: 'running' }], resolved: [] } })).toBe(0);
    expect(
      SUP.decideTickExit({
        queue: { tasks: [{ id: 'A', status: 'waiting', waiting_on: ['Q1'] }], question: { Q1: { text: 'Need call' } }, resolved: [] },
      }),
    ).toBe(14);
    expect(
      SUP.decideTickExit({
        queue: { tasks: [{ id: 'A', status: 'review', merge_waiting_on: ['Q1'] }], question: { Q1: { text: 'Hold' } }, resolved: [] },
      }),
    ).toBe(14);
    expect(SUP.decideTickExit({ queue: { tasks: [] }, advanced: 0, errors: 1 })).toBe(1);
  });

  it('acquireTickLock blocks a live concurrent tick and takes over a stale lock from a dead process', () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-runlock-')));
    temps.push(dir);
    const first = SUP.acquireTickLock(dir, { pid: process.pid });
    expect(first.ok).toBe(true);
    const second = SUP.acquireTickLock(dir, { pid: process.pid + 1, isAlive: () => true });
    expect(second.ok).toBe(false);
    expect(second.reason).toContain('another ravenseat run --once is active');

    // Simulate dead holder -> cleanly taken over
    const takeover = SUP.acquireTickLock(dir, { pid: process.pid + 2, isAlive: () => false });
    expect(takeover.ok).toBe(true);
    takeover.release();
  });
});

describe('run --once --auto-merge with tracks.launch (AM-1, owner decision 08.12)', () => {
  const launch = { launch: ['node', 'launch.mjs'], launchRoles: ['track'] };
  const load = () => import('../../cli/runOnce.mjs');

  it('off (default): refused while tracks.launch is on, as before, and the STOP text names the setting', async () => {
    const { autoMergeRefusal } = await load();
    for (const tracks of [launch, { ...launch, autoMerge: false }, { ...launch, autoMerge: 'on' }]) {
      const stop = autoMergeRefusal({ tracks }, true);
      expect(stop, JSON.stringify(tracks)).toMatch(/^STOP: .* run --once --auto-merge is refused while tracks\.launch is on/);
      expect(stop).toMatch(/settings set tracks\.autoMerge on --i-understand --by owner/);
    }
  });

  it('nothing to refuse without --auto-merge or without a launcher', async () => {
    const { autoMergeRefusal } = await load();
    expect(autoMergeRefusal({ tracks: launch }, false)).toBeNull();
    expect(autoMergeRefusal({ tracks: { launch: null } }, true)).toBeNull();
    expect(autoMergeRefusal({ tracks: { ...launch, launchRoles: ['reviewer'] } }, true)).toBeNull();
  });

  it('on: not refused, and the tick merges a launched task like an in-chat one, with no class limit', async () => {
    const { autoMergeRefusal } = await load();
    expect(autoMergeRefusal({ tracks: { ...launch, autoMerge: true } }, true)).toBeNull();
    const queue = {
      resolved: [],
      tasks: [
        { id: 'LAUNCHED-DPLUS', status: 'review', class: 'D+', attempts: [{ id: 'a1', launched: { mode: 'local' } }] },
        { id: 'IN-CHAT-K', status: 'review', class: 'K' },
      ],
    };
    expect(SUP.findReadyToMerge(queue)).toEqual(['LAUNCHED-DPLUS', 'IN-CHAT-K']);
  });
});
