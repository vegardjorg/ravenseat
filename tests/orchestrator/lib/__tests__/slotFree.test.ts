// =============================================================
// slotFree.test.ts: SLOT-FREE-1, waiting work never holds a run slot.
//
// Owner 12.12: "Noe som venter kan absolutt ikke holde på en plass." All 4 slots were held by review tasks that waited
// on the owner or on a base conflict while 0 tracks ran. A review task that waits (open owner question, conflict with
// the base, owner card; SLOT-FREE-2: anything with no round, reviewer or gate running) is set aside: no run slot, counted only against maxReview. One that
// is being received or merged still holds its slot. Pins logic/reviewHold.js (reviewWaitReason, setAsideList,
// setAsideLines), guards.js (spaceUse, parseLimit, limitText) and limitHint.js (the maxConcurrent hint).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cleanEnv } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

// Hermetic (HE-1): a child this test starts never inherits the parent's GIT_*, HOME or RAVENSEAT_* (a gate run sets them).
const hermeticEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return env;
};

/* eslint-disable @typescript-eslint/no-require-imports */
const SEL = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');
const GU = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js');
const RH = require('../../../../plugin/scripts/orchestrator/lib/logic/reviewHold.js');
const LH = require('../../../../plugin/scripts/orchestrator/lib/limitHint.js');

type Task = Record<string, unknown> & { id: string; status: string };
const MIN = 60_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

const task = (id: string, extra: Record<string, unknown> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  ...extra,
});
const ownerWait = (id: string) =>
  task(id, {
    status: 'review',
    review_at: iso(now - 2 * MIN),
    blocks: [{ code: 'track-question', from: iso(now - 2 * MIN), registered: [id] }],
  });
const queueOf = (tasks: Task[], limits: Record<string, unknown> = {}) => ({
  tasks,
  limits: { maxConcurrent: 4, maxDPlus: 2, maxPerDomain: 7, maxDb: 6, maxReview: 18, ...limits },
  resolved: [] as string[],
});

describe('a review task that waits takes no run slot', () => {
  it('4 owner-waiting review tasks with maxConcurrent 4: a ready task starts', () => {
    const q = queueOf([ownerWait('R1'), ownerWait('R2'), ownerWait('R3'), ownerWait('R4'), task('NEW')]);
    expect(SEL.selectNext(q).map((v: { id: string }) => v.id)).toEqual(['NEW']);
    const use = GU.spaceUse(q);
    expect(use.available).toBe(4);
    // Still counted against maxReview.
    expect(use.review).toBe(4);
    expect(use.setAside.map((x: { id: string }) => x.id)).toEqual(['R1', 'R2', 'R3', 'R4']);
  });

  it('a base conflict, an owner card and a ready task each set the task aside', () => {
    const base = task('B', { status: 'review', review_at: iso(now), blocks: [{ code: 'merge-conflict', from: iso(now) }] });
    const card = task('C', { status: 'review', review_at: iso(now), merge_waiting_on: ['Q-1'] });
    const idle = task('I', { status: 'review', review_at: iso(now - 40 * MIN) });
    const q = queueOf([base, card, idle], { spinMin: 15 });
    const why = Object.fromEntries(GU.spaceUse(q).setAside.map((x: { id: string; why: string }) => [x.id, x.why]));
    expect(why.B).toMatch(/conflict with the base/);
    expect(why.C).toMatch(/owner card \(Q-1\)/);
    // SLOT-FREE-2: an old touch is no longer the reason; nothing runs for it, so it is ready and waits for merge.
    expect(why.I).toBe('ready, waits for merge');
    // An answered card no longer waits on the owner: nothing runs for it, so it is ready (SLOT-FREE-2).
    expect(RH.reviewWaitReason(card, { now, resolved: ['Q-1'] })).toBe('ready, waits for merge');
  });

  it('SLOT-FREE-2: a recent touch alone holds no slot; busy (a receive, merge or gate running) does', () => {
    const fresh = task('F', { status: 'review', review_at: iso(now - 2 * MIN) });
    const q = queueOf([fresh, ownerWait('W'), task('NEW')], { maxConcurrent: 1 });
    expect(GU.spaceUse(q, { busy: null }).available).toBe(1);
    expect(SEL.selectNext(q).map((v: { id: string }) => v.id)).toEqual(['NEW']);
    // busy (received or merged now) wins over the open block and over "ready".
    expect(GU.spaceUse(queueOf([ownerWait('W')], { maxConcurrent: 1 }), { busy: new Set(['W']) }).available).toBe(0);
    expect(GU.spaceUse(q, { busy: new Set(['F']) }).available).toBe(0);
    // No spinMin wait, and a task with no known time is ready too.
    expect(RH.reviewWaitReason(task('X', { status: 'review', review_at: iso(now - 999 * MIN) }), { now, spinMin: 0 })).toBe('ready, waits for merge');
    expect(RH.reviewWaitReason(task('Y', { status: 'review' }), { now })).toBe('ready, waits for merge');
  });

  it('a held (parked) task stays out of the set-aside list; a waiting task is never a review holder', () => {
    const held = task('H', { status: 'review', parked: { by: 'owner', at: iso(now) }, blocks: [{ code: 'track-question', from: iso(now) }] });
    expect(RH.setAsideList([held, task('Z')], { now })).toEqual([]);
  });

  it('fill and next get one line per task set aside, with the reason', () => {
    const lines = GU.spaceUse(queueOf([ownerWait('R1')])).setAsideLines;
    expect(lines).toEqual([
      'SET ASIDE R1: waits on the owner (open block track-question); takes no run slot (counts only against maxReview)',
    ]);
  });
});

describe('fix round 3: live rounds and running reviewers keep the slot; red gates free it', () => {
  const old = iso(now - 40 * MIN);
  const opt = { now, spinMin: 15 };

  it('H1: a continue-mode fix round 1 min old keeps the slot, though review_at is 40 min old', () => {
    const o = task('C', { status: 'review', review_at: old, resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: iso(now - MIN) }] });
    expect(RH.reviewWaitReason(o, opt)).toBe(null);
    // Without the round it is idle.
    expect(RH.reviewWaitReason({ ...o, resumed: [] }, opt)).toBe('ready, waits for merge');
  });

  it('round 5: a continue-mode round resumed 25 min ago keeps the slot until a newer report; 120 min ceiling', () => {
    const resumedAt = now - 25 * MIN;
    const o = task('K', {
      status: 'review',
      review_at: old,
      report_received: now - 60 * MIN,
      resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: iso(resumedAt) }],
    });
    expect(RH.reviewWaitReason(o, opt)).toBe(null);
    // A newer report arrived 20 min ago: the normal rules again (idle past spinMin 15).
    expect(RH.reviewWaitReason({ ...o, report_received: now - 20 * MIN }, opt)).toBe('ready, waits for merge');
    // Past the ceiling with no report: set aside.
    const late = { ...o, resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: iso(now - 121 * MIN) }] };
    expect(RH.reviewWaitReason(late, opt)).toBe('ready, waits for merge');
  });

  it('H1: a merge-conflict block with a running attempt (the fix round) keeps the slot', () => {
    const o = task('M', {
      status: 'review',
      review_at: old,
      blocks: [{ code: 'merge-conflict', from: old }],
      attempts: [{ id: 'a1', state: 'ended' }, { id: 'a2', state: 'running', started: old }],
    });
    expect(RH.reviewWaitReason(o, opt)).toBe(null);
    expect(RH.reviewWaitReason({ ...o, attempts: [{ id: 'a1', state: 'ended' }] }, opt)).toMatch(/conflict with the base/);
  });

  it('H1: a new-agent fix round started 20 min ago keeps the slot while its attempt runs', () => {
    const o = task('N', {
      status: 'review',
      review_at: old,
      resumed: [{ round: 1, reason: 'fix', mode: 'new', time: iso(now - 20 * MIN) }],
      attempts: [{ id: 'a2', state: 'running', started: iso(now - 20 * MIN) }],
    });
    expect(RH.reviewWaitReason(o, opt)).toBe(null);
    expect(GU.spaceUse(queueOf([o], { maxConcurrent: 1, spinMin: 15 }), { busy: null }).available).toBe(0);
  });

  it('M2 (SLOT-FREE-2): the slot stays while a started reviewer has not answered, read from the time log', () => {
    const o = task('V', {
      status: 'review',
      review_at: iso(now - 20 * MIN),
      review_package: 'scratch/V-review',
      review_reviewers: ['reviewer'],
      blocks: [{ code: 'track-question', from: iso(now - 20 * MIN) }],
    });
    const start = { time: iso(now - 19 * MIN), track: 'a1b2c3d4e5f6', event: 'start', agent_id: 'a1b2c3d4e5f6789', agent_type: 'reviewer' };
    const done = { time: iso(now - 2 * MIN), track: 'V', event: 'done', agent_id: 'a1b2c3d4e5f6789', agent_type: 'reviewer' };
    expect(RH.reviewWaitReason(o, { ...opt, reviewRows: [start] })).toBe(null);
    // Answered, not read (no rows), or past the 30 min upper bound: it waits like any other.
    expect(RH.reviewWaitReason(o, { ...opt, reviewRows: [start, done] })).toMatch(/waits on the owner/);
    expect(RH.reviewWaitReason(o, opt)).toMatch(/waits on the owner/);
    expect(RH.reviewWaitReason(o, { ...opt, reviewRows: [{ ...start, time: iso(now - 31 * MIN) }] })).toMatch(/waits on the owner/);
  });

  it('addendum: ANY open block frees the slot (gate-red, gate-broken, merge-stopped, a future code) unless busy', () => {
    for (const code of ['gate-red', 'gate-broken', 'merge-stopped', 'some-future-code']) {
      const o = task('G', { status: 'review', review_at: iso(now), blocks: [{ code, from: iso(now) }] });
      expect(RH.reviewWaitReason(o, opt)).toBe(`waits on an open block (${code})`);
      expect(RH.reviewWaitReason(o, { ...opt, busy: new Set(['G']) })).toBe(null);
      expect(GU.spaceUse(queueOf([o], { maxConcurrent: 1 }), { busy: null }).available).toBe(1);
    }
  });

  it('M1: overLine says when live work is over maxConcurrent; slotHolderIds leaves out set-aside tasks', () => {
    const run = task('RUN', { status: 'running', started: iso(now), attempts: [{ id: 'a', state: 'running', reserved: iso(now) }] });
    const fix = task('F', { status: 'review', review_at: old, resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: iso(now) }] });
    const use = GU.spaceUse(queueOf([run, fix, ownerWait('W')], { maxConcurrent: 1 }), { busy: null });
    expect(use.overLine).toBe('Over the slot limit: 2 of 1 slots in use (limit maxConcurrent).');
    expect(use.slotHolderIds).toEqual(['RUN', 'F']);
    expect(GU.spaceUse(queueOf([ownerWait('W')], { maxConcurrent: 1 }), { busy: null }).overLine).toBe(null);
  });
});

describe('round 5: liveBusyIds never fails open on an unreadable run', () => {
  it('a half-written run file: BUSY CHECK line (code only, no path) and its id words count as busy', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-slotfree-busy-'));
    try {
      const runs = path.join(folder, 'runs');
      fs.mkdirSync(runs);
      fs.writeFileSync(path.join(runs, 'receive-half1.json'), '{"id":"receive-half1","command":"receive","args":["R9","A.b-2","x/y"');
      // Hermetic: the gate queue is given (empty), never the machine's own.
      const ids = GU.liveBusyIds({ folder, fresh: true, gate: { holders: [], line: [] } });
      expect([...ids].sort()).toEqual(['A.b-2', 'R9']);
      const line = GU.busyErrorLine();
      expect(line).toContain('run receive-half1 (unreadable)');
      expect(line).not.toContain(folder);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('L4: a future resume time is clamped to now; a bad date is expired', () => {
    const base = { status: 'review', review_at: iso(now - 40 * MIN) };
    const future = task('FU', { ...base, resumed: [{ round: 1, time: iso(now + 500 * MIN) }] });
    expect(RH.reviewWaitReason(future, { now, spinMin: 15 })).toBe(null);
    const bad = task('BD', { ...base, resumed: [{ round: 1, time: 'not a date' }] });
    expect(RH.reviewWaitReason(bad, { now, spinMin: 15 })).toBe('ready, waits for merge');
  });
});

describe('limits.reviewTakesSlot is settable', () => {
  it('ravenseat limit reviewTakesSlot on|off', () => {
    expect(GU.parseLimit('reviewTakesSlot', 'off')).toEqual({ val: false });
    expect(GU.parseLimit('reviewTakesSlot', 'on')).toEqual({ val: true });
    expect(GU.parseLimit('reviewTakesSlot', 'x').error).toMatch(/on.*off/);
    expect(GU.limitText('reviewTakesSlot', undefined)).toBe('on');
    expect(GU.LIMIT_EXTRA).toContain('reviewTakesSlot');
    expect(GU.parseLimit('nope', '1').error).toContain('reviewTakesSlot');
  });

  it('off: no review task takes a slot, and none is listed as set aside', () => {
    const fresh = task('F', { status: 'review', review_at: iso(now) });
    const use = GU.spaceUse(queueOf([fresh, ownerWait('W')], { maxConcurrent: 1, reviewTakesSlot: false }));
    expect(use.available).toBe(1);
    expect(use.setAside).toEqual([]);
  });
});

describe('queue.mjs fill and next print the set-aside lines, and fill starts past waiting review work', () => {
  const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
  const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
  const temporary: string[] = [];
  afterAll(() => temporary.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

  function setup(q: ReturnType<typeof queueOf>) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-slotfree-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: hermeticEnv() });
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    // Seeded the way init and add write it (SEED-QUEUE-2), with the test's limits and its review tasks' fields kept.
    seedQueue(folder, { tasks: q.tasks, limits: q.limits, extra: { next_migr: 100 } });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ loadGuard: { minFreeMemoryPct: null } }));
    fs.mkdirSync(path.join(folder, 'docs'));
    fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
    const run = (args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env: cleanEnv(
          {
            QUEUE_FOLDER: folder,
            QUEUE_CONFIG: configFile,
            QUEUE_ROOT: folder,
            QUEUE_GIT: repo,
            QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
            QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
            QUEUE_LOAD: 'free=100',
          },
          hermeticEnv(),
        ),
      });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    return { folder, run };
  }

  it('4 owner-waiting review tasks with maxConcurrent 4: SET ASIDE lines, and the ready task starts', () => {
    const { folder, run } = setup(queueOf([ownerWait('R1'), ownerWait('R2'), ownerWait('R3'), ownerWait('R4'), task('NEW')]));
    const line = 'SET ASIDE R1: waits on the owner (open block track-question); takes no run slot (counts only against maxReview)';
    const n = run(['next']);
    expect(n.code).toBe(0);
    expect(n.out).toContain(line);
    const f = run(['fill', '--scratchpad', path.join(folder, 'scratch')]);
    expect(f.code, f.error).toBe(0);
    expect(f.out).toContain(line);
    expect(f.out).toContain('SET ASIDE R4:');
    const after = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] };
    expect(after.tasks.find((x) => x.id === 'NEW')?.status).toBe('running');
  }, 180_000);

  it('review fix M1: a review task with a live receive run and an old touch keeps its slot', () => {
    const old = task('R1', { status: 'review', review_at: iso(now - 120 * MIN) });
    const { folder, run } = setup(queueOf([old, task('NEW')], { maxConcurrent: 1, spinMin: 15 }));
    // Without a live run nothing runs for it (SLOT-FREE-2: ready, waits for merge), and NEW is offered.
    const before = run(['next']);
    expect(before.code, before.error).toBe(0);
    expect(before.out).toContain('SET ASIDE R1: ready, waits for merge');
    expect(before.out).toMatch(/^NEW\b/m);
    // A live wait-mode receive run for R1 (lib/waitMode.js: <dataFolder>/runs/<id>.json and a live pid).
    const runs = path.join(folder, 'runs');
    fs.mkdirSync(runs, { recursive: true });
    const id = 'receive-test1';
    fs.writeFileSync(
      path.join(runs, `${id}.json`),
      JSON.stringify({ id, command: 'receive', args: ['R1', '--scratchpad', 'x/y'], startedAt: new Date().toISOString(), hardSec: 3600 }),
    );
    fs.writeFileSync(path.join(runs, `${id}.pid`), String(process.pid));
    // A second run, so the id with dots is that run's first id (A5: one slot per run, on its first id).
    fs.writeFileSync(
      path.join(runs, 'receive-test2.json'),
      JSON.stringify({ id: 'receive-test2', command: 'receive', args: ['V1.2'], startedAt: new Date().toISOString(), hardSec: 3600 }),
    );
    fs.writeFileSync(path.join(runs, 'receive-test2.pid'), String(process.pid));
    const during = run(['next']);
    expect(during.code, during.error).toBe(0);
    expect(during.out).not.toContain('SET ASIDE R1');
    expect(during.out).not.toMatch(/^NEW\b/m);
    // The same reading as a unit: liveBusyIds sees R1.
    const live = [...GU.liveBusyIds({ folder, fresh: true, gate: { holders: [], line: [] } })];
    expect(live).toContain('R1');
    // External 4: ids with dots count too; a path word does not.
    expect(live).toContain('V1.2');
    expect(live).not.toContain('x/y');
    expect(GU.busyErrorLine()).toBe(null);
  }, 180_000);
});

describe('the fill hint says what is true', () => {
  it('only review work that is being received or merged holds a slot', () => {
    const text = LH.fullLines(4).join('\n');
    expect(text).toContain('Review tasks being received or merged hold a slot');
    expect(text).not.toContain('also hold a slot until they are merged');
    for (const l of LH.ceilingLines('maxConcurrent')) expect(`  ${l}`.length).toBeLessThanOrEqual(110);
  });
});
