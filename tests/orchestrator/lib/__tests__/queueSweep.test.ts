// =============================================================
// queueSweep.test.ts: the queue sweep (QUEUE-SWEEP-1, lib/queueSweep.js), on queue fixtures.
//
// Locks: (1) a dependency on a parked, cancelled (also archived) or hand-run task is flagged with an edit fix that
// keeps the other dependencies; a done or plain waiting dependency is not; (2) a dependency cycle is flagged once;
// (3) a waiting task held only by a read overlap is flagged, one with a real file conflict too is not; (4) a running
// task with no agent and a delivered running task are flagged; (5) one open owner question holding 3 or more tasks is
// flagged, 2 or a resolved one is not; (6) sweepDue: at most every 30 min, sooner when a slot is free and nothing starts.
// (7) the pulse says a dead dependency once a day or when its line changes, with its record in a real folder.
// No process; only (7) writes a file, in a temporary folder.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QS = require('../../../../plugin/scripts/orchestrator/lib/queueSweep.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = Date.parse('2026-12-17T12:00:00Z');
const MIN = 60_000;
const t = (id: string, more: object = {}) => ({ id, status: 'waiting', class: 'K', owned_files: [], ...more });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const kinds = (found: any[], kind: string) => found.filter((f) => f.kind === kind);
const sweep = (queue: object, facts: object = {}) => QS.sweepFindings(queue, { now: NOW, ...facts });

describe('dead dependencies', () => {
  it('flags a dependency on a parked task, keeping the other dependencies in the fix', () => {
    const queue = {
      tasks: [t('B8-4', { depends_on: ['CACHE-TTL-AGENT-2', 'OK-1'] }), t('CACHE-TTL-AGENT-2', { parked: { by: 'owner', at: '2026-12-10', reason: 'waits for a Claude Code feature' } }), t('OK-1')],
    };
    const f = kinds(sweep(queue), 'dead-dependency');
    expect(f).toHaveLength(1);
    expect(f[0].ids).toEqual(['B8-4', 'CACHE-TTL-AGENT-2']);
    expect(f[0].text).toContain('parked');
    expect(f[0].fix).toBe(`ravenseat edit B8-4 --json '{"depends_on":["OK-1"]}'`);
  });

  it('flags a dependency on a cancelled task, in the list or only in the archive', () => {
    const queue = { tasks: [t('A', { depends_on: ['X'] }), t('X', { status: 'cancelled' }), t('B', { depends_on: ['GONE'] })], archived: { GONE: 'cancelled' } };
    const f = kinds(sweep(queue), 'dead-dependency');
    expect(f.map((x: { ids: string[] }) => x.ids)).toEqual([['A', 'X'], ['B', 'GONE']]);
  });

  it('flags a dependency on a hand-run task (picked, or a client the host does not start as an agent)', () => {
    const queue = {
      tasks: [t('CXW-2', { depends_on: ['CXW-1'] }), t('CXW-1', { client: 'codex' }), t('P', { depends_on: ['H'] }), t('H', { status: 'picked', picked_by: 'owner' })],
    };
    const f = kinds(sweep(queue), 'dead-dependency');
    expect(f.map((x: { ids: string[] }) => x.ids[0])).toEqual(['CXW-2', 'P']);
    expect(f[0].text).toContain('run by hand');
  });

  it('leaves a done dependency, a plain waiting one and a park that has ended alone', () => {
    const queue = {
      tasks: [t('A', { depends_on: ['D', 'W', 'E'] }), t('D', { status: 'done' }), t('W'), t('E', { parked: { by: 'owner', to: '2026-12-01T00:00:00Z' } })],
    };
    expect(kinds(sweep(queue), 'dead-dependency')).toEqual([]);
  });
});

describe('dependency cycles', () => {
  it('flags a ring once, with all its members', () => {
    const queue = { tasks: [t('A', { depends_on: ['B'] }), t('B', { depends_on: ['C'] }), t('C', { depends_on: ['A'] }), t('D', { depends_on: ['A'] })] };
    const f = kinds(sweep(queue), 'dependency-cycle');
    expect(f).toHaveLength(1);
    expect(f[0].ids).toEqual(['A', 'B', 'C']);
    expect(f[0].fix).toBe(`ravenseat edit A --json '{"depends_on":[]}'`);
  });

  it('flags a self-dependency and ignores a chain without a ring', () => {
    expect(kinds(sweep({ tasks: [t('S', { depends_on: ['S'] })] }), 'dependency-cycle')).toHaveLength(1);
    expect(kinds(sweep({ tasks: [t('A', { depends_on: ['B'] }), t('B', { depends_on: ['C'] }), t('C')] }), 'dependency-cycle')).toEqual([]);
  });
});

describe('read overlaps', () => {
  const holder = t('OWNER', { status: 'running', owned_files: ['src/a.js'] });

  it('flags a waiting task held only by a read overlap, with start --force as the fix', () => {
    const queue = { tasks: [holder, t('READER', { reads: ['src/a.js'], owned_files: ['src/b.js'] })] };
    const f = kinds(sweep(queue), 'read-overlap');
    expect(f).toHaveLength(1);
    expect(f[0].ids).toEqual(['READER', 'OWNER']);
    expect(f[0].fix).toBe('ravenseat start READER --force');
  });

  it('does not flag a task that also has a real ownership conflict or an open dependency', () => {
    const queue = {
      tasks: [
        holder,
        // A DB function is always a hard claim (a shared source file may be a soft lock, LOCK-SOFT-1).
        t('OTHER', { status: 'running', owner_db: ['public.fn_x'] }),
        t('BOTH', { reads: ['src/a.js'], owner_db: ['fn_x'] }),
        t('DEP', { reads: ['src/a.js'], depends_on: ['W'] }),
        t('W'),
      ],
    };
    expect(kinds(sweep(queue), 'read-overlap')).toEqual([]);
  });
});

describe('stuck slots', () => {
  it('flags a running task with no agent (pulse facts or a gone mark) and a delivered running task', () => {
    const queue = {
      tasks: [
        t('AUD-B6-6', { status: 'running' }),
        t('HOOK-CHATWORD-1', { status: 'running', attempts: [{ state: 'running', gone: { at: '2026-12-17T11:00:00Z', sign: 'quiet' } }] }),
        t('DELIV', { status: 'running' }),
        t('BUSY', { status: 'running', attempts: [{ state: 'running' }] }),
      ],
    };
    const found = sweep(queue, { noAgent: ['AUD-B6-6'], delivered: ['DELIV'] });
    expect(kinds(found, 'no-agent').map((f: { ids: string[] }) => f.ids[0])).toEqual(['AUD-B6-6', 'HOOK-CHATWORD-1']);
    const d = kinds(found, 'delivered-slot');
    expect(d).toHaveLength(1);
    expect(d[0].ids).toEqual(['DELIV']);
    expect(d[0].fix).toContain('ravenseat receive DELIV');
    expect(kinds(found, 'no-agent')[0].fix).toBe('ravenseat resume AUD-B6-6');
  });

  it('names a delivered task once, as delivered, even when no agent runs on it', () => {
    const found = sweep({ tasks: [t('D', { status: 'running' })] }, { noAgent: ['D'], delivered: ['D'] });
    expect(found.map((f: { kind: string }) => f.kind)).toEqual(['delivered-slot']);
  });
});

describe('one owner question holding many tasks', () => {
  it('flags a question that holds 3 or more tasks', () => {
    const q = 'AUD-B3-5.fixcap3';
    const queue = { tasks: [t('AUD-B3-6', { waiting_on: [q] }), t('AUD-B3-7', { waiting_on: [q] }), t('B8-2', { merge_waiting_on: [q] })] };
    const f = kinds(sweep(queue), 'question-blocks');
    expect(f).toHaveLength(1);
    expect(f[0].ids).toEqual([q, 'AUD-B3-6', 'AUD-B3-7', 'B8-2']);
    expect(f[0].fix).toContain(`ravenseat resolve ${q}`);
  });

  it('does not flag 2 tasks, a resolved question or done tasks', () => {
    const queue = {
      tasks: [t('A', { waiting_on: ['Q1', 'Q2'] }), t('B', { waiting_on: ['Q1', 'Q2'] }), t('C', { waiting_on: ['Q2'], status: 'done' }), t('E', { waiting_on: ['Q3'] }), t('F', { waiting_on: ['Q3'] }), t('G', { waiting_on: ['Q3'] })],
      resolved: ['Q3'],
    };
    expect(kinds(sweep(queue), 'question-blocks')).toEqual([]);
  });
});

describe('a clean queue and the line', () => {
  it('finds nothing in a healthy queue and prints kind, text and fix on one line', () => {
    expect(sweep({ tasks: [t('A'), t('B', { depends_on: ['A'] })] })).toEqual([]);
    expect(QS.findingLine({ kind: 'no-agent', text: 'X is marked running', fix: 'ravenseat resume X' })).toBe('no-agent: X is marked running; fix: ravenseat resume X');
  });
});

// OUTPUT-REPEAT-1: a dead dependency is said once a day, or when its line changes; the other kinds every time.
describe('deadOnceADay (the pulse lines)', () => {
  const HOUR = 60 * MIN;
  const dead = (text: string, fix = 'ravenseat edit A') => ({ kind: 'dead-dependency', text, fix });
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/sweep.mjs');

  it('says a dead dependency once, again after a day, and a changed one at once', async () => {
    const { deadOnceADay } = await load();
    const other = { kind: 'no-agent', text: 'X is marked running' };
    const first = deadOnceADay([dead('A waits on B'), other], {}, NOW);
    expect(first.show).toHaveLength(2);
    const soon = deadOnceADay([dead('A waits on B'), other], first.dead, NOW + HOUR);
    expect(soon.show).toEqual([other]);
    // The time is when it was last said, not when it was last seen.
    expect(deadOnceADay([dead('A waits on B')], soon.dead, NOW + 24 * HOUR).show).toHaveLength(1);
    expect(deadOnceADay([dead('A waits on B, C')], soon.dead, NOW + HOUR).show).toHaveLength(1);
    // Gone and back: a new line.
    expect(deadOnceADay([dead('A waits on B')], deadOnceADay([], soon.dead, NOW + HOUR).dead, NOW + 2 * HOUR).show).toHaveLength(1);
  });

  it('a time that is not one, or lies ahead, means the line is said', async () => {
    const { deadOnceADay } = await load();
    const key = QS.findingLine(dead('t'));
    expect(deadOnceADay([dead('t')], { [key]: new Date(NOW - HOUR).toISOString() }, NOW).show).toHaveLength(0);
    for (const at of ['x', null, new Date(NOW + HOUR).toISOString()]) expect(deadOnceADay([dead('t')], { [key]: at }, NOW).show).toHaveLength(1);
  });

  it('a changed fix is a changed line: said at once', async () => {
    const { deadOnceADay } = await load();
    const first = deadOnceADay([dead('A waits on B', 'keep C')], {}, NOW);
    expect(deadOnceADay([dead('A waits on B', 'keep C, D')], first.dead, NOW + HOUR).show).toHaveLength(1);
  });

  it('sweepPulseLines keeps the record in the folder: said once, again after 24 h, and with a corrupt file', async () => {
    const { sweepPulseLines, STAMP_FILE } = await load();
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-sweep-'));
    try {
      const queue = { tasks: [t('A', { depends_on: ['X'] }), t('X', { status: 'cancelled' })] };
      const at = (now: number) => sweepPulseLines(queue, { now, folder });
      const line = [expect.stringMatching(/^SWEEP dead-dependency: A depends on X, which is cancelled/)];
      expect(at(NOW)).toEqual(line);
      // An hour later the sweep is due again (over 30 min), so only the record keeps the line back.
      expect(at(NOW + HOUR)).toEqual([]);
      expect(JSON.parse(fs.readFileSync(path.join(folder, STAMP_FILE), 'utf8'))).toMatchObject({ at: new Date(NOW + HOUR).toISOString(), findings: 1 });
      expect(at(NOW + 24 * HOUR)).toEqual(line);
      expect(at(NOW + 25 * HOUR)).toEqual([]);
      fs.writeFileSync(path.join(folder, STAMP_FILE), '{ not json');
      expect(at(NOW + 26 * HOUR)).toEqual(line);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('sweepDue (pulse-check trigger)', () => {
  it('runs when there was no sweep, and at most every 30 min otherwise', () => {
    expect(QS.sweepDue({ lastAt: NaN, now: NOW })).toBe(true);
    expect(QS.sweepDue({ lastAt: NOW - 10 * MIN, now: NOW })).toBe(false);
    expect(QS.sweepDue({ lastAt: NOW - 29 * MIN, now: NOW, slotsFree: 0 })).toBe(false);
    expect(QS.sweepDue({ lastAt: NOW - 30 * MIN, now: NOW })).toBe(true);
    expect(QS.sweepDue({ lastAt: NOW + 5 * MIN, now: NOW })).toBe(true);
  });

  it('runs sooner when a slot is free and nothing starts, but not on every pulse', () => {
    expect(QS.sweepDue({ lastAt: NOW - 10 * MIN, now: NOW, slotsFree: 1, starting: 0 })).toBe(true);
    expect(QS.sweepDue({ lastAt: NOW - 10 * MIN, now: NOW, slotsFree: 1, starting: 1 })).toBe(false);
    expect(QS.sweepDue({ lastAt: NOW - 1 * MIN, now: NOW, slotsFree: 1, starting: 0 })).toBe(false);
  });
});
