// =============================================================
// statusView.test.ts: TOKEN-6, `ravenseat status --gates|--runs|--agents` shapes the queue's own data (lib/statusView.js)
// and reads it (lib/pulseRuns.js runList, lib/gateQueueView.js snapshot's ageSec, waitSec and running).
//
// Locks: a gate row has task, kind, test file count, elapsed and slot or position; the planned level (the run's kind, a
// targeted heavy run) and the actually running level (the slot's progress note) are both shown, unknown without a
// note; the full suite and the slots are named; runs carry their id and next command; an agent row says where the task
// is now. runList reads a run's meta, done and pid files and output sizes only. The CLI smoke is in
// tests/orchestrator/__tests__/statusCli.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const SV = require('../../../../plugin/scripts/orchestrator/lib/statusView.js');
const PR = require('../../../../plugin/scripts/orchestrator/lib/pulseRuns.js');
const V = require('../../../../plugin/scripts/orchestrator/lib/gateQueueView.js');

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
const tmp = () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'status-view-'));
  roots.push(r);
  return r;
};
const NOW = Date.parse('2026-12-14T12:00:00Z');
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();

describe('levelOf and plannedOf (planned versus running test level)', () => {
  it('a vitest run with files is targeted with the count; test-phases or a bare vitest run is the full suite', () => {
    expect(SV.levelOf('npx vitest run tests/a.test.ts tests/b.test.ts')).toEqual({ level: 'targeted', files: 2 });
    expect(SV.levelOf('node scripts/test-phases.mjs')).toEqual({ level: 'full suite', files: null });
    expect(SV.levelOf('npx vitest run')).toEqual({ level: 'full suite', files: null });
    expect(SV.levelOf('npm run lint').level).toBe('other');
    expect(SV.levelOf(null)).toEqual({ level: 'unknown', files: null });
  });

  it('a heavy run is planned as targeted when its own command names test files', () => {
    expect(SV.plannedOf({ kind: 'heavy', command: 'npx vitest run x.test.ts' })).toBe('targeted');
    expect(SV.plannedOf({ kind: 'heavy', command: 'npm run build' })).toBe('heavy');
    expect(SV.plannedOf({ kind: 'quick (receive lane)' })).toBe('quick');
  });
});

describe('gatesView and gatesText', () => {
  const lanes = {
    enabled: true,
    lanes: [
      {
        name: 'gate',
        slots: 2,
        holders: [
          { slot: 1, pid: 11, project: 'p', kind: 'quick', track: 'CTX-1', ageSec: 221, running: 'npx vitest run a.test.ts b.test.ts c.test.ts' },
          { slot: 2, pid: 12, project: 'p', kind: 'full', track: 'MRG-1', merge: true, ageSec: 3700, running: null },
        ],
        waiters: [{ position: 1, pid: 13, project: 'p', kind: 'quick', track: 'FF-1', waitSec: 72 }],
      },
      { name: 'fast', slots: 2, holders: [], waiters: [{ position: 1, pid: 14, project: 'p', kind: 'heavy', command: 'npx vitest run z.test.ts', waitSec: 5 }] },
    ],
    lock: { holders: [{ pid: 12, kind: 'full', track: 'MRG-1', merge: true, ageSec: 60 }], waiters: [{ position: 1, pid: 11, kind: 'quick', track: 'CTX-1', waitSec: 30 }] },
  };

  it('running and queued rows with kind, file count, elapsed and slot or position', () => {
    const v = SV.gatesView(lanes);
    expect(v.running).toBe(2);
    expect(v.queued).toBe(2);
    expect(v.rows[0]).toMatchObject({ state: 'running', track: 'CTX-1', kind: 'quick', files: 3, elapsedSec: 221, slot: 1, planned: 'quick', actual: 'targeted' });
    expect(v.rows[1]).toMatchObject({ state: 'running', track: 'MRG-1', actual: 'unknown', files: null });
    expect(v.rows[1].note).toMatch(/unknown/);
    expect(v.rows[2]).toMatchObject({ state: 'queued', track: 'FF-1', position: 1, elapsedSec: 72 });
    expect(v.rows[3]).toMatchObject({ state: 'queued', lane: 'fast', planned: 'targeted', files: 1 });
    expect(v.fullSuite.map((r: { track: string }) => r.track)).toEqual(['MRG-1']);
    expect(v.slots).toEqual([{ lane: 'gate', held: 2, slots: 2 }, { lane: 'fast', held: 0, slots: 2 }]);
  });

  it('the lines: header, one per run, full suite, slots and the evidence lock', () => {
    const t = SV.gatesText(SV.gatesView(lanes)).join('\n');
    expect(t).toMatch(/^GATES 2 running, 2 waiting/);
    expect(t).toMatch(/CTX-1\s+quick\s+3 files {2}03:41 {2}slot 1 {2}planned quick, running targeted/);
    // cicd-RV14: a full run runs the whole suite, so its column says so even before a progress note.
    expect(t).toMatch(/MRG-1\s+merge full\s+all files {2}1:01:40/);
    expect(t).toMatch(/FF-1\s+QUEUED\s+\? files {2}01:12 {2}position 1 {2}planned quick/);
    expect(t).toMatch(/position 1 \[fast lane\]/);
    expect(t).toMatch(/Full suite: MRG-1 \(full, 1:01:40\)/);
    expect(t).toMatch(/Machine slots: gate 2\/2, fast lane 0\/2/);
    expect(t).toMatch(/Evidence lock: held by merge full of MRG-1 .*1 waiting \(1\. CTX-1 quick 00:30\)/);
  });

  it('cicd-RV14: the file column says all files for a full run (queued too), no tests for a lint step, ? only when unknown', () => {
    const t = SV.gatesText(
      SV.gatesView({
        enabled: true,
        lanes: [
          {
            name: 'gate',
            slots: 2,
            holders: [{ slot: 1, kind: 'quick', track: 'L-1', ageSec: 5, running: 'npm run lint' }],
            waiters: [
              { position: 1, kind: 'full', track: 'F-1', waitSec: 3 },
              { position: 2, kind: 'quick', track: 'Q-1', waitSec: 2 },
            ],
          },
        ],
      }),
    ).join('\n');
    expect(t).toMatch(/L-1\s+quick\s+no tests {2}00:05/);
    expect(t).toMatch(/F-1\s+QUEUED\s+all files {2}00:03/);
    expect(t).toMatch(/Q-1\s+QUEUED\s+\? files {2}00:02/);
  });

  it('a queue that is off says so in one line', () => {
    expect(SV.gatesText(SV.gatesView({ enabled: false, lanes: [], lock: null }))).toEqual([expect.stringMatching(/^GATES the machine gate queue is off/)]);
  });

  it('a targeted heavy run that runs the full suite gets a note', () => {
    const v = SV.gatesView({ enabled: true, lanes: [{ name: 'gate', slots: 1, holders: [{ slot: 1, kind: 'heavy', command: 'npx vitest run a.test.ts', running: 'npx vitest run', ageSec: 1 }], waiters: [] }] });
    expect(v.rows[0].note).toMatch(/planned targeted, but it runs the full suite/);
  });
});

describe('runsView, agentsView', () => {
  const list = [
    { id: 'receive-aaa', command: 'receive', track: 'CTX-1', state: 'running', exit: null, startedAt: iso(60_000), ageSec: 60, unread: true },
    { id: 'merge-bbb', command: 'merge', track: 'MRG-1', state: 'done', exit: 0, startedAt: iso(120_000), ageSec: 120, unread: true },
    { id: 'gates-ccc', command: 'gates', track: null, state: 'done', exit: 1, startedAt: iso(300_000), ageSec: 300, unread: false },
  ];

  it('runs with run id and next command; read finished runs only with --all', () => {
    const v = SV.runsView(list, { cli: 'ravenseat' });
    expect(v.rows.map((r: { id: string }) => r.id)).toEqual(['receive-aaa', 'merge-bbb']);
    expect(v.rows[0].next).toBe('ravenseat receive --wait receive-aaa');
    expect(v.hidden).toBe(1);
    expect(SV.runsView(list, { all: true }).rows).toHaveLength(3);
    const t = SV.runsText(v).join('\n');
    expect(t).toMatch(/^RUNS 1 running, 1 finished to read/);
    expect(t).toMatch(/merge-bbb {2}merge MRG-1 {2}finished exit 0, output unread {2}02:00 {2}Next: ravenseat merge --wait merge-bbb/);
  });

  it('an agent row says where the task is now', () => {
    const gates = SV.gatesView({
      enabled: true,
      lanes: [{ name: 'gate', slots: 1, holders: [], waiters: [{ position: 1, kind: 'quick', track: 'FF-1', waitSec: 10 }] }],
      lock: { holders: [], waiters: [{ position: 1, kind: 'quick', track: 'CTX-1', waitSec: 3 }] },
    });
    const runs = SV.runsView(list);
    const queue = {
      tasks: [
        { id: 'CTX-1', status: 'running', class: 'K', started: iso(600_000) },
        { id: 'FF-1', status: 'review', class: 'U', started: iso(60_000) },
        { id: 'IDLE-1', status: 'running', class: 'K', started: iso(1000) },
        { id: 'OLD-1', status: 'done' },
      ],
    };
    const v = SV.agentsView(queue, gates, runs, { now: NOW });
    expect(v.rows.map((r: { id: string }) => r.id)).toEqual(['CTX-1', 'FF-1', 'IDLE-1']);
    expect(v.rows[0].where.join('; ')).toMatch(/waits for the evidence lock, position 1.*run receive-aaa \(receive\) running/);
    expect(v.rows[0].next).toBe('ravenseat receive --wait receive-aaa');
    expect(v.rows[1].where[0]).toMatch(/waits for a gate slot, position 1/);
    expect(SV.agentsText(v).join('\n')).toMatch(/IDLE-1 {2}running {2}K {2}00:01 {2}no gate or run of its own now/);
  });

  // CDX-STATUS-1: `status` alone said a finished builder had "no gate or run of its own now", so the orchestrator waited.
  describe('CDX-STATUS-1: a finished builder and the slots', () => {
    const running = (id: string, more: object = {}) => ({ id, status: 'running', class: 'K', started: iso(60_000), ...more });
    const text = (v: object) => SV.agentsText(v).join('\n');

    it('a delivered builder says so and prints the receive command; a receive that runs keeps its own next step', () => {
      const queue = { tasks: [running('CTX-1'), running('DONE-1'), running('BUSY-1'), running('HELD-1', { hold: { reason: 'leave it', from: iso(0) } })] };
      const delivered = ['CTX-1', 'DONE-1', 'HELD-1'].map((id) => ({ id, status: 'DONE' }));
      const v = SV.agentsView(queue, null, SV.runsView(list), { now: NOW, cli: 'ravenseat', delivered });
      expect(text(v)).toMatch(/DONE-1 {2}running {2}K {2}01:00 {2}delivered \(DONE\), not received yet {2}Next: ravenseat receive DONE-1$/m);
      expect(v.rows[0].next).toBe('ravenseat receive --wait receive-aaa');
      expect(text(v)).toMatch(/BUSY-1 .*no gate or run of its own now$/m);
      expect(text(v)).toMatch(/HELD-1 .*delivered \(DONE\), not received yet; held by the owner$/m);
    });

    it('a builder that ended with no delivery gives its reason and its next step', () => {
      const ended = [{ id: 'GONE-1', key: 'k', line: 'BUILDER NOT DONE GONE-1: the usage limit was reached. Next: ravenseat resume GONE-1 --reason context' }];
      const v = SV.agentsView({ tasks: [running('GONE-1')] }, null, null, { now: NOW, ended });
      expect(text(v)).toMatch(/GONE-1 .*its builder has ended: the usage limit was reached {2}Next: ravenseat resume GONE-1 --reason context$/m);
    });

    it('one slot line with the count fill uses (spaceUse), also with a review task set aside', async () => {
      const { spaceUse } = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js');
      const { agentFacts } = (await import('../../../../plugin/scripts/orchestrator/cli/status.mjs')) as any;
      const queue = { limits: { maxConcurrent: 3 }, tasks: [running('A-1'), { id: 'R-1', status: 'review', class: 'K', started: iso(60_000) }] };
      const use = spaceUse(queue, { busy: null });
      const facts = agentFacts(queue, { deliveries: () => [], builders: () => [], slots: () => use });
      const lines = SV.agentsText(SV.agentsView(queue, null, null, { now: NOW, ...facts })) as string[];
      expect(lines.filter((l) => l.startsWith('SLOTS'))).toEqual([`SLOTS ${use.usedSlots} of 3 in use (A-1), ${use.available} free`]);
      expect(use).toMatchObject({ usedSlots: 1, available: 2 });
    });

    it('failure path: run records that cannot be read give the lines as today, and the reason', async () => {
      const { agentFacts } = (await import('../../../../plugin/scripts/orchestrator/cli/status.mjs')) as any;
      const queue = { tasks: [running('A-1')] };
      const errors: string[] = [];
      const broken = () => {
        throw new Error('fake-unreadable');
      };
      const facts = agentFacts(queue, { deliveries: broken, builders: broken, slots: broken, onError: (e: string) => errors.push(e) });
      expect(SV.agentsText(SV.agentsView(queue, null, null, { now: NOW, ...facts }))).toEqual(SV.agentsText(SV.agentsView(queue, null, null, { now: NOW })));
      expect(errors).toEqual(['deliveries: fake-unreadable', 'builder runs: fake-unreadable', 'slots: fake-unreadable']);
    });
  });

  it('partsOf: no flag or --all is every part', () => {
    expect(SV.partsOf([])).toEqual({ gates: true, runs: true, agents: true });
    expect(SV.partsOf(['--gates'])).toEqual({ gates: true, runs: false, agents: false });
    expect(SV.partsOf(['--runs', '--all'])).toEqual({ gates: true, runs: true, agents: true });
  });
});

describe('the reads (lib/pulseRuns.js runList, lib/gateQueueView.js snapshot)', () => {
  it('runList: a finished and a lost run with their state, track, age and whether the output is unread', () => {
    const data = tmp();
    const runs = path.join(data, 'runs');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'merge-abc.json'), JSON.stringify({ id: 'merge-abc', command: 'merge', args: ['MRG-1'], startedAt: iso(90_000) }));
    fs.writeFileSync(path.join(runs, 'merge-abc.done.json'), JSON.stringify({ exit: 0 }));
    fs.writeFileSync(path.join(runs, 'merge-abc.out'), 'secret output text');
    fs.writeFileSync(path.join(runs, 'receive-def.json'), JSON.stringify({ id: 'receive-def', command: 'receive', args: ['CTX-1'], startedAt: iso(3_600_000) }));
    fs.writeFileSync(path.join(runs, 'note.txt'), 'not a run');
    const list = PR.runList(data, { now: NOW });
    expect(list).toHaveLength(2);
    expect(list.find((r: { id: string }) => r.id === 'merge-abc')).toMatchObject({ command: 'merge', track: 'MRG-1', state: 'done', exit: 0, ageSec: 90, unread: true });
    expect(list.find((r: { id: string }) => r.id === 'receive-def')).toMatchObject({ state: 'lost', track: 'CTX-1' });
    expect(JSON.stringify(list)).not.toContain('secret output text');
    expect(PR.runList(path.join(data, 'none'), { now: NOW })).toEqual([]);
  });

  it('snapshot: a holder has ageSec and the command of its progress note, a waiter waitSec', () => {
    const root = path.join(tmp(), 'q');
    const slot = path.join(root, 'slot-0');
    fs.mkdirSync(slot, { recursive: true });
    fs.writeFileSync(path.join(slot, 'holder.json'), JSON.stringify({ pid: 101, started: iso(125_000), project: 'p', kind: 'quick', track: 'A-1' }));
    fs.writeFileSync(path.join(slot, 'progress.json'), JSON.stringify({ command: 'npx vitest run a.test.ts', commandAt: iso(1000) }));
    const s = V.snapshot({ root, slots: 1, now: NOW, alive: () => true });
    expect(s.holders[0]).toMatchObject({ slot: 1, track: 'A-1', ageSec: 125, ageMin: 2, running: 'npx vitest run a.test.ts' });
  });

  it('reads no Claude Code task-output file: the status code names none', () => {
    const dir = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
    for (const f of ['cli/status.mjs', 'lib/statusView.js'])
      expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).not.toMatch(/\.output\b|[\\/]tasks[\\/]|TaskOutput|CLAUDE_TASK/);
  });
});
