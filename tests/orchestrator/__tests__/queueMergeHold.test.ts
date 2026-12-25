// =============================================================
// queueMergeHold.test.ts: the merge hold (MERGE-HOLD-1), `ravenseat pause --merges [--reason "..."]` and
// `ravenseat pause --merges --off`.
//
// Why: the owner wants push testing never to freeze the queue. While a push is proven, only merges into main wait (the
// proven tip stays the tip, so a red proof is fixed on main with no rebase); tracks, deliveries, receive and reviews go on.
//
// Locks: (1) the guard (pure): one MERGE HOLD line with reason, since and the time it ends, exit 15, and it ends by
// itself; (2) while held, merge and merge --batch print the line and exit 15 and nothing changes; merge --plan and
// --resume are not held; fill, start and receive are not held; (3) pause --merges --off lifts it and merge is no longer
// held; (4) an expired hold holds nothing; (5) pulse-check shows the line while held, and not after.
// Runs ravenseat.mjs against a temporary queue and repo. Never the main repo.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnvNoGit } from './helpers/runNode';

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const OLD_ISO = new Date(Date.now() - 3 * 3600_000).toISOString();
const EXIT_HELD = 15;
const LINE = /^MERGE HOLD: merges wait while the push is tested \(proof run, since \d{4}-\d\d-\d\d \d\d:\d\d UTC\); ravenseat pause --merges --off lifts it, or it ends by itself at \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/m;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../plugin/scripts/orchestrator/lib/queueLogic.js');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

type Task = Record<string, unknown> & { id: string; status: string };

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  content_min: 60,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  added_by: 'owner',
  added_at: new Date().toISOString(),
  ...extra,
});

function project(tasks: Task[] = [], queueExtra: object = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-mergehold-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnvNoGit() }).trim();
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  const queueFile = path.join(folder, 'queue.json');
  fs.writeFileSync(
    queueFile,
    JSON.stringify({ created: OLD_ISO, limits: {}, next_migr: 3600, resolved: [], tasks, ...queueExtra }, null, 2),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  });
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [RAVENSEAT, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const queue = () => JSON.parse(fs.readFileSync(queueFile, 'utf8'));
  return { folder, repo, scratch, g, run, queue };
}

const inReview = (id: string) => task(id, { status: 'review', branch: `queue/${id}`, started: OLD_ISO, migr_block: null });

describe('the merge hold guard (pure)', () => {
  const since = '2026-12-16T10:00:00.000Z';
  const until = '2026-12-16T12:00:00.000Z';
  const held = { tasks: [], merge_hold: { since, until, reason: 'proof run' } };
  const at = Date.parse('2026-12-16T11:00:00.000Z');

  it('holds with exit 15 and one line that names the reason, since, the off command and when it ends', () => {
    const g = L.mergeHoldGuard(held, 'ravenseat', at);
    expect(g?.code).toBe(EXIT_HELD);
    expect(g?.stop).toBe('mergeHold');
    expect(g?.message).not.toContain('\n');
    expect(g?.message).toMatch(LINE);
    expect(g?.message).toContain('since 2026-12-16 10:00 UTC');
    expect(g?.message).toContain('ends by itself at 2026-12-16 12:00 UTC');
    expect(L.mergeHoldGuard({ tasks: [] }, 'ravenseat', at)).toBeNull();
  });

  it('ends by itself at until, and after MERGE_HOLD_MS when until is missing', () => {
    expect(L.mergeHoldOf(held, Date.parse(until))).toBeNull();
    expect(L.mergeHoldOf(held, Date.parse(until) - 1)).toBeTruthy();
    const noUntil = { merge_hold: { since } };
    expect(L.MERGE_HOLD_MS).toBe(2 * 3600_000);
    expect(L.mergeHoldOf(noUntil, Date.parse(since) + L.MERGE_HOLD_MS - 1)).toBeTruthy();
    expect(L.mergeHoldOf(noUntil, Date.parse(since) + L.MERGE_HOLD_MS)).toBeNull();
  });

  it('the drain is not touched: a merge hold is no start stop', () => {
    expect(L.startGuard(held, 0, { now: at })).toBeNull();
  });
});

describe('ravenseat pause --merges', () => {
  it('holds merge and merge --batch (exit 15, the line, nothing changes); fill, start and receive still run', () => {
    const p = project([inReview('A'), task('T1'), task('T2')]);
    p.g(['branch', 'queue/A']);
    const r = p.run('pause', '--merges', '--reason', 'proof run');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^MERGE HOLD: .* Only merges wait; fill, start, receive, reviews, resume and continue go on\.$/m);
    expect(p.queue().merge_hold?.reason).toBe('proof run');
    expect(Date.parse(p.queue().merge_hold?.until) - Date.parse(p.queue().merge_hold?.since)).toBeGreaterThan(3600_000);

    const m = p.run('merge', 'A', '--scratchpad', p.scratch);
    expect(m.code).toBe(EXIT_HELD);
    expect(m.out).toMatch(LINE);
    expect(p.queue().tasks.find((o: Task) => o.id === 'A').status).toBe('review');

    const b = p.run('merge', '--batch', '--scratchpad', p.scratch);
    expect(b.code).toBe(EXIT_HELD);
    expect(b.out).toMatch(LINE);

    // Only reads, or finishes what started: not held.
    expect(p.run('merge', '--batch', '--plan').all).not.toContain('MERGE HOLD');
    // --without-fill: the finished merge would fill T1 and T2 (a scratchpad is always found since SCRATCH-OUT-TEMP), and
    // the start below proves start by hand.
    expect(p.run('merge', 'A', '--resume', '--without-fill').all).not.toContain('MERGE HOLD');
    expect(p.queue().tasks.find((o: Task) => o.id === 'T1').status).toBe('waiting');

    // The rest of the queue goes on.
    const s = p.run('start', 'T1');
    expect(s.code).toBe(0);
    expect(p.queue().tasks.find((o: Task) => o.id === 'T1').status).toBe('running');
    const f = p.run('fill', '--scratchpad', p.scratch);
    expect(f.code).not.toBe(EXIT_HELD);
    expect(f.all).not.toContain('MERGE HOLD');
    expect(p.run('receive', 'A', '--scratchpad', p.scratch).all).not.toContain('MERGE HOLD');
    expect(p.queue().merge_hold).toBeTruthy();
  });

  it('the fill after a finished merge --resume is not held either: it marks the next task running', () => {
    const p = project([inReview('A'), task('T1')]);
    p.g(['branch', 'queue/A']);
    p.run('pause', '--merges', '--reason', 'proof run');
    expect(p.run('merge', 'A', '--scratchpad', p.scratch).code).toBe(EXIT_HELD);
    const r = p.run('merge', 'A', '--resume');
    expect(r.all).not.toContain('MERGE HOLD');
    expect(r.all).toMatch(/fill: FILLED 1 track/);
    expect(p.queue().tasks.find((o: Task) => o.id === 'T1').status).toBe('running');
    expect(p.queue().merge_hold).toBeTruthy();
  });

  it('pause --merges --off lifts it: merge is no longer held; off again says so', () => {
    const p = project([inReview('A')]);
    p.g(['branch', 'queue/A']);
    p.run('pause', '--merges', '--reason', 'proof run');
    expect(p.run('merge', 'A', '--scratchpad', p.scratch).code).toBe(EXIT_HELD);
    const off = p.run('pause', '--merges', '--off');
    expect(off.code).toBe(0);
    expect(off.out).toMatch(/Merge hold lifted/);
    expect(p.queue().merge_hold).toBeUndefined();
    const m = p.run('merge', 'A', '--scratchpad', p.scratch);
    expect(m.code).not.toBe(EXIT_HELD);
    expect(m.all).not.toContain('MERGE HOLD');
    expect(p.run('pause', '--merges', '--off').out).toMatch(/not held/);
  });

  it('an expired hold holds nothing', () => {
    const p = project([inReview('A')], {
      merge_hold: { since: OLD_ISO, until: new Date(Date.now() - 60_000).toISOString(), reason: 'proof run' },
    });
    p.g(['branch', 'queue/A']);
    const m = p.run('merge', 'A', '--scratchpad', p.scratch);
    expect(m.code).not.toBe(EXIT_HELD);
    expect(m.all).not.toContain('MERGE HOLD');
    expect(p.run('pulse-check').out).not.toContain('MERGE HOLD');
  });

  it('pulse-check shows one MERGE HOLD line while held, and none after --off', () => {
    const p = project([inReview('A')]);
    p.run('pause', '--merges', '--reason', 'proof run');
    const pc = p.run('pulse-check');
    expect(pc.out.split('\n').filter((l) => l.startsWith('MERGE HOLD')).length).toBe(1);
    expect(pc.out).toMatch(LINE);
    expect(pc.out).not.toMatch(/^STALL/m);
    // HF-FLOW-A: the idle review task's merge would exit 15, so its IDLE line is a display line, never an ACTION item.
    expect(pc.out).toMatch(/^IDLE A .*merges are held, so ravenseat merge A waits for the hold to end/m);
    expect(pc.out).not.toMatch(/^IDLE A .*Next: /m);
    p.run('pause', '--merges', '--off');
    expect(p.run('pulse-check').out).not.toContain('MERGE HOLD');
  });

  it('--task holds one task only: a merge by hand still goes; unknown, finished or no reason is refused and writes nothing', () => {
    const p = project([inReview('A'), inReview('B'), task('D', { status: 'done' })]);
    for (const id of ['A', 'B']) p.g(['branch', `queue/${id}`]);
    const before = JSON.stringify(p.queue());
    const refused: [RegExp, string[]][] = [
      [/no task NOPE/, ['--task', 'NOPE', '--reason', 'x']],
      [/D is done/, ['--task', 'D', '--reason', 'x']],
      [/--reason/, ['--task', 'A']],
      [/--task takes/, ['--task']],
      [/--task takes/, ['--task', '--off']],
    ];
    for (const [why, args] of refused) {
      const r = p.run('pause', '--merges', ...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err.trim()).toMatch(why);
      expect(r.err.trim()).not.toContain('\n');
      expect(JSON.stringify(p.queue())).toBe(before);
    }
    const set = p.run('pause', '--merges', '--task', 'A', '--reason', 'asked in\nchat');
    expect(set.out).toMatch(/^MERGE HOLD A: held back from automatic merge since .*: asked in chat/);
    expect(L.mergeHoldOf(p.queue())).toBeNull();
    // The pulse points at the merge of B only: A is a display line, after the items, with the reason.
    const pulse = p.run('pulse-check').out;
    expect(pulse).toMatch(/^IDLE A .*held back from automatic merge since .*: asked in chat/m);
    expect(pulse).not.toContain('ravenseat merge A');
    expect(pulse).toMatch(/^IDLE B .*then ravenseat merge B/m);
    expect(pulse.indexOf('IDLE B '), pulse).toBeLessThan(pulse.indexOf('IDLE A '));
    for (const id of ['A', 'B']) expect(p.run('merge', id, '--scratchpad', p.scratch).all).not.toContain('MERGE HOLD');
    // The hold on every merge comes and goes beside it.
    p.run('pause', '--merges', '--reason', 'proof run');
    expect(p.run('pause', '--merges', '--off').out).toMatch(/Merge hold lifted.*still held back by --task: A/);
    expect(Object.keys(p.queue().merge_hold.tasks)).toEqual(['A']);
    expect(p.run('pause', '--merges', '--off', '--task', 'A').out).toMatch(/A is no longer held back/);
    expect(p.queue().merge_hold).toBeUndefined();
    expect(p.run('pause', '--merges', '--off', '--task', 'A').out).toMatch(/A is not held back; nothing changed/);
  });

  it('taskMergeHold (pure): a merge after the hold, or a finished task, ends it; one that cannot be read holds', async () => {
    const { taskMergeHold } = await import('../../../plugin/scripts/orchestrator/cli/projects.mjs');
    const since = '2026-12-24T10:00:00.000Z';
    const q = (tasks: unknown) => ({ tasks: [], merge_hold: { tasks } });
    const one = q({ A: { since, reason: 'asked in chat' } });
    expect(taskMergeHold(one, inReview('A'))).toMatch(/since 2026-12-24 10:00 UTC: asked in chat/);
    expect(taskMergeHold(one, { ...inReview('A'), t_merge: '2026-12-24T09:00:00.000Z' })).toBeTruthy();
    expect(taskMergeHold(one, { ...inReview('A'), t_merge: '2026-12-24T11:00:00.000Z' })).toBeNull();
    expect(taskMergeHold(one, task('A', { status: 'done' }))).toBeNull();
    expect(taskMergeHold(one, inReview('B'))).toBeNull();
    expect(taskMergeHold({ tasks: [] }, inReview('A'))).toBeNull();
    for (const bad of [q({ A: null }), q({ A: { since: 'x' } }), q('A'), q(['A']), { merge_hold: 'A' }]) expect(taskMergeHold(bad, inReview('A')), JSON.stringify(bad)).toMatch(/cannot be read/);
    // It names the way out: one bad entry goes with --task, a store that cannot be read only with the plain --off.
    for (const bad of [q({ A: null }), q({ A: { since: 'x' } })]) expect(taskMergeHold(bad, inReview('A'))).toMatch(/cannot be read \(.* pause --merges --off --task A lifts it\)$/);
    for (const bad of [q('A'), q(['A']), { merge_hold: 'A' }]) expect(taskMergeHold(bad, inReview('A'))).toMatch(/cannot be read \(.* pause --merges --off clears it\)$/);
  });

  it('help pause names --merges', () => {
    const p = project();
    expect(p.run('help', 'pause').out).toContain('pause --merges');
  });
});
