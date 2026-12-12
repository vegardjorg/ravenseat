// =============================================================
// slotFree.test.ts: SLOT-FREE-1, waiting work never holds a run slot.
//
// Owner 12.12: "Noe som venter kan absolutt ikke holde på en plass." All 4 slots were held by review tasks that waited
// on the owner or on a base conflict while 0 tracks ran. A review task that waits (open owner question, conflict with
// the base, owner card, no activity past spinMin) is set aside: no run slot, counted only against maxReview. One that
// is being received or merged still holds its slot. Pins logic/reviewHold.js (reviewWaitReason, setAsideList,
// setAsideLines), guards.js (spaceUse, parseLimit, limitText) and limitHint.js (the maxConcurrent hint).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

  it('a base conflict, an owner card and no activity past spinMin each set the task aside', () => {
    const base = task('B', { status: 'review', review_at: iso(now), blocks: [{ code: 'merge-conflict', from: iso(now) }] });
    const card = task('C', { status: 'review', review_at: iso(now), merge_waiting_on: ['Q-1'] });
    const idle = task('I', { status: 'review', review_at: iso(now - 40 * MIN) });
    const q = queueOf([base, card, idle], { spinMin: 15 });
    const why = Object.fromEntries(GU.spaceUse(q).setAside.map((x: { id: string; why: string }) => [x.id, x.why]));
    expect(why.B).toMatch(/conflict with the base/);
    expect(why.C).toMatch(/owner card \(Q-1\)/);
    expect(why.I).toMatch(/no activity for 40 min/);
    // An answered card no longer waits.
    expect(RH.reviewWaitReason(card, { now, resolved: ['Q-1'] })).toBe(null);
  });

  it('a review task being worked on still holds its slot (recent activity, or busy: gates running)', () => {
    const fresh = task('F', { status: 'review', review_at: iso(now - 2 * MIN) });
    const q = queueOf([fresh, ownerWait('W'), task('NEW')], { maxConcurrent: 1 });
    expect(GU.spaceUse(q).available).toBe(0);
    expect(SEL.selectNext(q)).toEqual([]);
    // busy (received or merged now) wins over the open block.
    expect(GU.spaceUse(queueOf([ownerWait('W')], { maxConcurrent: 1 }), { busy: new Set(['W']) }).available).toBe(0);
    // spinMin 0 turns the idle rule off; a task with no known time is never called idle.
    expect(RH.reviewWaitReason(task('X', { status: 'review', review_at: iso(now - 999 * MIN) }), { now, spinMin: 0 })).toBe(null);
    expect(RH.reviewWaitReason(task('Y', { status: 'review' }), { now })).toBe(null);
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

describe('limits.reviewTakesSlot is settable', () => {
  it('ravenseat limit reviewTakesSlot on|off', () => {
    expect(GU.parseLimit('reviewTakesSlot', 'off')).toEqual({ val: false });
    expect(GU.parseLimit('reviewTakesSlot', 'on')).toEqual({ val: true });
    expect(GU.parseLimit('reviewTakesSlot', 'x').error).toMatch(/on.*off/);
    expect(GU.limitText('reviewTakesSlot', undefined)).toBe('on');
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
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ ...q, next_migr: 100 }));
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ loadGuard: { minFreeMemoryPct: null } }));
    fs.mkdirSync(path.join(folder, 'docs'));
    fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
    const run = (args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          QUEUE_FOLDER: folder,
          QUEUE_CONFIG: configFile,
          QUEUE_ROOT: folder,
          QUEUE_GIT: repo,
          QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
          QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
          QUEUE_LOAD: 'free=100',
        },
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
    // Without a live run the old touch sets it aside, and NEW is offered.
    const before = run(['next']);
    expect(before.code, before.error).toBe(0);
    expect(before.out).toContain('SET ASIDE R1: no activity for 120 min');
    expect(before.out).toMatch(/^NEW\b/m);
    // A live wait-mode receive run for R1 (lib/waitMode.js: <dataFolder>/runs/<id>.json and a live pid).
    const runs = path.join(folder, 'runs');
    fs.mkdirSync(runs, { recursive: true });
    const id = 'receive-test1';
    fs.writeFileSync(
      path.join(runs, `${id}.json`),
      JSON.stringify({ id, command: 'receive', args: ['R1', '--scratchpad', 'x'], startedAt: new Date().toISOString(), hardSec: 3600 }),
    );
    fs.writeFileSync(path.join(runs, `${id}.pid`), String(process.pid));
    const during = run(['next']);
    expect(during.code, during.error).toBe(0);
    expect(during.out).not.toContain('SET ASIDE R1');
    expect(during.out).not.toMatch(/^NEW\b/m);
    // The same reading as a unit: liveBusyIds sees R1.
    expect([...GU.liveBusyIds({ folder, fresh: true })]).toContain('R1');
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
