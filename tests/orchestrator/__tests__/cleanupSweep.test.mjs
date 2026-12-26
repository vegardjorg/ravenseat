// CLEANUP-1: the one registry of cleanup rules and its sweep (plugin/scripts/orchestrator/cli/cleanupSweep.mjs), against
// a real temporary git repo: a merged, clean worktree goes with its node_modules link unlinked first; a dirty one and an
// active task's one stay; a dry run changes nothing; the data folder kinds keep what their rules keep.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import { contextFor, RULES, LOG, MARKER, reportLines, sweep, taskByBranch } from '../../../plugin/scripts/orchestrator/cli/cleanupSweep.mjs';
import { cacheOnlyFolder } from '../../../plugin/scripts/orchestrator/cleanup-worktree.mjs';
import { seedQueue } from './helpers/seedQueue';

const made = [];
afterEach(() => {
  for (const d of made.splice(0)) {
    // The link first (never followed), then the rest.
    for (const wt of ['t1', 't2', 't3']) {
      const l = path.join(d, 'repo', '.claude', 'worktrees', wt, 'node_modules');
      try {
        if (fs.lstatSync(l).isSymbolicLink()) fs.unlinkSync(l);
      } catch {
        // gone already
      }
    }
    fs.rmSync(d, { recursive: true, force: true });
  }
});

// Hermetic (HE-1): a child this test starts never inherits the parent's GIT_*, HOME or RAVENSEAT_* (a gate run sets them).
const hermeticEnv = () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return env;
};

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: hermeticEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A repo with three worktrees under .claude/worktrees: t1 merged and clean, t2 merged but dirty, t3 an active task's. */
function fixture({ caches = false } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-sweep-')));
  made.push(root);
  const repo = path.join(root, 'repo');
  const data = path.join(root, 'data');
  fs.mkdirSync(repo);
  fs.mkdirSync(data);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'fake-test@example.invalid');
  git(repo, 'config', 'user.name', 'fake-test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n.claude/\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  fs.mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
  const wts = path.join(repo, '.claude', 'worktrees');
  for (const [wt, id] of [['t1', 'T1'], ['t2', 'T2'], ['t3', 'T3']]) {
    git(repo, 'worktree', 'add', '-q', '-b', `queue/${id}`, path.join(wts, wt), 'main');
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(wts, wt, 'node_modules'), 'junction');
  }
  // t1: a commit, merged into main.
  fs.writeFileSync(path.join(wts, 't1', 'b.txt'), 'b\n');
  git(path.join(wts, 't1'), 'add', 'b.txt');
  git(path.join(wts, 't1'), 'commit', '-q', '-m', 'work');
  git(repo, 'merge', '-q', '--ff-only', 'queue/T1');
  // t2: merged (at main), but uncommitted work.
  fs.writeFileSync(path.join(wts, 't2', 'work.txt'), 'not committed\n');
  if (caches) {
    // t4: merged and clean, node_modules a real folder with only a vitest cache (the link was gone when vitest ran).
    // t5: the same, but node_modules holds a package (an npm install in the worktree): kept.
    for (const [wt, id] of [['t4', 'T4'], ['t5', 'T5']]) git(repo, 'worktree', 'add', '-q', '-b', `queue/${id}`, path.join(wts, wt), 'main');
    fs.mkdirSync(path.join(wts, 't4', 'node_modules', '.vite', 'vitest'), { recursive: true });
    fs.writeFileSync(path.join(wts, 't4', 'node_modules', '.vite', 'vitest', 'results.json'), '{}');
    fs.mkdirSync(path.join(wts, 't4', 'node_modules', '.vite-temp'));
    fs.mkdirSync(path.join(wts, 't5', 'node_modules', '.vite'), { recursive: true });
    fs.mkdirSync(path.join(wts, 't5', 'node_modules', 'left-pad'));
  }
  const ctx = {
    main: repo,
    folder: data,
    base: 'main',
    prefix: 'queue/',
    tasks: [{ id: 'T2', status: 'done' }, { id: 'T3', status: 'running' }],
    minAgeHours: 0,
  };
  return { root, repo, data, wts, ctx };
}

const kindOf = (report, kind) => report.kinds.find((k) => k.kind === kind);
const isLink = (p) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

describe('the worktree rule', () => {
  test('a merged, clean worktree is removed with its node_modules link unlinked first; dirty and active ones stay', () => {
    const { repo, data, wts, ctx } = fixture();
    const report = sweep(ctx, { execute: true, now: Date.now() });
    const k = kindOf(report, 'worktrees');
    expect(k.error).toBeNull();
    expect(k.removed.map((r) => path.basename(r.path))).toEqual(['t1']);
    expect(k.removed[0].unlinked).toEqual(['node_modules']);
    expect(fs.existsSync(path.join(wts, 't1'))).toBe(false);
    // The main tree's node_modules is untouched (the link was removed as a link, never followed).
    expect(fs.readFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'utf8')).toContain('module.exports');
    // t2 (uncommitted work) and t3 (its task is running) stay, with their links.
    expect(fs.existsSync(path.join(wts, 't2', 'work.txt'))).toBe(true);
    expect(isLink(path.join(wts, 't2', 'node_modules'))).toBe(true);
    expect(isLink(path.join(wts, 't3', 'node_modules'))).toBe(true);
    expect(Object.keys(k.kept)).toEqual(expect.arrayContaining(['uncommitted changes (n)', 'its task is active (running)']));
    expect(git(repo, 'worktree', 'list')).not.toMatch(/worktrees\/t1\b/);
    // One log row per removal, naming the links unlinked before the remove.
    const rows = fs.readFileSync(path.join(data, LOG), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'worktrees', unlinked: ['node_modules'] });
    expect(path.basename(rows[0].path)).toBe('t1');
  });

  test('a detached worktree at an active task branch tip stays', () => {
    const { repo, wts, ctx } = fixture();
    git(path.join(wts, 't1'), 'switch', '-q', '--detach');
    const report = sweep({ ...ctx, tasks: [{ id: 'T1', status: 'review' }, ...ctx.tasks] }, { execute: false });
    const k = kindOf(report, 'worktrees');
    expect(k.remove).toEqual([]);
    expect(k.kept['its task is active (review)']).toBe(1);
    expect(k.kept['its task is active (running)']).toBe(1);
    expect(git(repo, 'worktree', 'list')).toMatch(/worktrees\/t1\b/);
  });

  test('a node_modules folder with only tool caches no longer keeps a worktree; one with a package does', () => {
    const { repo, wts, ctx } = fixture({ caches: true });
    const k = kindOf(sweep(ctx, { execute: true, now: Date.now() }), 'worktrees');
    expect(k.removed.map((r) => path.basename(r.path)).sort()).toEqual(['t1', 't4']);
    expect(fs.existsSync(path.join(wts, 't4'))).toBe(false);
    expect(fs.existsSync(path.join(wts, 't5', 'node_modules', 'left-pad'))).toBe(true);
    expect(k.kept['node_modules is not a link']).toBe(1);
    expect(fs.existsSync(path.join(repo, 'node_modules', 'pkg', 'index.js'))).toBe(true);
  });

  test('a junction is never a cache-only folder: it is unlinked as a link, and its target (even caches only) survives', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-cache-')));
    made.push(root);
    const target = path.join(root, 'main-node_modules');
    fs.mkdirSync(path.join(target, '.vite', 'vitest'), { recursive: true });
    fs.writeFileSync(path.join(target, '.vite', 'vitest', 'results.json'), '{}');
    const link = path.join(root, 'wt-node_modules');
    fs.symlinkSync(target, link, 'junction');
    // The target alone is a cache folder; the junction to it is not (lstat sees a link), so the sweep unlinks it first.
    expect(cacheOnlyFolder(target)).toBe(true);
    expect(cacheOnlyFolder(link)).toBe(false);
    // A cache folder with a link anywhere inside is no cache folder either (the delete could reach through it).
    const real = path.join(root, 'real-node_modules');
    fs.mkdirSync(path.join(real, '.vite'), { recursive: true });
    fs.symlinkSync(target, path.join(real, '.vite', 'deps'), 'junction');
    expect(cacheOnlyFolder(real)).toBe(false);
    fs.unlinkSync(path.join(real, '.vite', 'deps'));
    fs.unlinkSync(link);
    expect(fs.existsSync(path.join(target, '.vite', 'vitest', 'results.json'))).toBe(true);
  });

  test('no worktree is touched when the queue could not be read', () => {
    const { wts, ctx } = fixture();
    const k = kindOf(sweep({ ...ctx, tasks: null }, { execute: true, now: Date.now() }), 'worktrees');
    expect(k.removed).toEqual([]);
    expect(k.note).toMatch(/could not be read/);
    const outside = kindOf(sweep({ ...ctx, queueInMain: false }, { execute: true, force: true, now: Date.now() }), 'worktrees');
    expect(outside.removed).toEqual([]);
    expect(outside.note).toMatch(/outside this repo/);
    expect(fs.existsSync(path.join(wts, 't1'))).toBe(true);
  });
});

describe('the dry run', () => {
  test('lists what would go and changes nothing', () => {
    const { data, wts, ctx } = fixture();
    const runs = path.join(data, 'runs');
    fs.mkdirSync(runs);
    const oldKey = path.join(runs, 'key-abc.run');
    fs.writeFileSync(oldKey, 'gates-gone1');
    const old = new Date(Date.now() - 2 * 86_400_000);
    fs.utimesSync(oldKey, old, old);
    const before = fs.readdirSync(data).concat(fs.readdirSync(runs));
    const report = sweep(ctx, { execute: false });
    expect(report.execute).toBe(false);
    expect(kindOf(report, 'worktrees').remove.map((r) => path.basename(r.path))).toEqual(['t1']);
    expect(kindOf(report, 'run-keys').remove.map((r) => path.basename(r.path))).toEqual(['key-abc.run']);
    // Nothing changed: the worktree and its link, the pointer, and no marker or log written.
    expect(fs.existsSync(path.join(wts, 't1', 'b.txt'))).toBe(true);
    expect(isLink(path.join(wts, 't1', 'node_modules'))).toBe(true);
    expect(fs.readdirSync(data).concat(fs.readdirSync(runs))).toEqual(before);
    expect(fs.existsSync(path.join(data, MARKER))).toBe(false);
    expect(fs.existsSync(path.join(data, LOG))).toBe(false);
    const lines = reportLines(report);
    expect(lines[0]).toMatch(/DRY RUN/);
    expect(lines.some((l) => /worktrees: 3 found, 1 would go/.test(l))).toBe(true);
  });
});

describe('the data folder kinds and the throttle', () => {
  test('stale run keys, old tmp files and gate logs past the keep rule go; fresh ones stay', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-data-')));
    made.push(root);
    const data = path.join(root, 'data');
    const runs = path.join(data, 'runs');
    const logs = path.join(data, 'gate-logs');
    fs.mkdirSync(runs, { recursive: true });
    fs.mkdirSync(logs);
    let now = Date.now();
    const t0 = now;
    const age = (file, ms) => fs.utimesSync(file, new Date(t0 - ms), new Date(t0 - ms));
    fs.writeFileSync(path.join(runs, 'key-old.run'), 'gates-gone1');
    age(path.join(runs, 'key-old.run'), 13 * 3600e3);
    fs.writeFileSync(path.join(runs, 'key-new.run'), 'gates-gone2');
    fs.writeFileSync(path.join(runs, 'x.json.1.tmp'), '{');
    age(path.join(runs, 'x.json.1.tmp'), 2 * 3600e3);
    fs.writeFileSync(path.join(data, 'y.json.2.tmp'), '{');
    for (let i = 0; i < 22; i += 1) {
      const f = path.join(logs, `20261201T0000${String(i).padStart(2, '0')}Z-1-1.log`);
      fs.writeFileSync(f, 'log');
    }
    const ctx = { main: root, folder: data, base: 'main', prefix: 'queue/', tasks: [], now };
    const report = sweep(ctx, { execute: true, now, rules: RULES.filter((r) => ['run-keys', 'tmp', 'gate-logs'].includes(r.kind)) });
    expect(kindOf(report, 'run-keys').removed.map((r) => path.basename(r.path))).toEqual(['key-old.run']);
    expect(fs.existsSync(path.join(runs, 'key-new.run'))).toBe(true);
    expect(kindOf(report, 'tmp').removed.map((r) => path.basename(r.path))).toEqual(['x.json.1.tmp']);
    expect(fs.existsSync(path.join(data, 'y.json.2.tmp'))).toBe(true);
    expect(kindOf(report, 'gate-logs').removed.map((r) => path.basename(r.path)).sort()).toEqual([
      '20261201T000000Z-1-1.log',
      '20261201T000001Z-1-1.log',
    ]);
    // A throttled sweep removes at most 100 run-key pointers; the rest wait for the next one.
    for (let i = 0; i < 105; i += 1) {
      const f = path.join(runs, `key-bulk${i}.run`);
      fs.writeFileSync(f, `gates-bulk${i}`);
      age(f, 13 * 3600e3);
    }
    const capped = kindOf(sweep(ctx, { execute: true, now: now + 16 * 60_000, rules: RULES.filter((r) => r.kind === 'run-keys') }), 'run-keys');
    expect(capped.removed).toHaveLength(100);
    expect(capped.kept['left for the next sweep (at most 100 a sweep)']).toBe(5);
    // Within 15 minutes the next sweep is skipped; force (the hand-run CLI) runs it.
    now += 16 * 60_000;
    expect(sweep(ctx, { execute: true, now: now + 60_000 }).skipped).toBe('throttled');
    expect(sweep(ctx, { execute: true, now: now + 16 * 60_000, rules: [] }).skipped).toBeNull();
    expect(sweep(ctx, { execute: true, force: true, now: now + 17 * 60_000, rules: [] }).skipped).toBeNull();
  });
});

describe('B7-TIDY-SWEEP-SAFE', () => {
  const dataOnly = () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-b7-')));
    made.push(root);
    const data = path.join(root, 'data');
    fs.mkdirSync(data, { recursive: true });
    return { root, data, ctx: { main: root, folder: data, base: 'main', prefix: 'queue/', tasks: [], queueInMain: false } };
  };
  const old = (file, ms = 2 * 3600e3) => fs.utimesSync(file, new Date(Date.now() - ms), new Date(Date.now() - ms));

  test('the tmp rule keeps a .tmp over 1 h old that an open .journal entry names, and removes an unreferenced one', () => {
    const { data, ctx } = dataOnly();
    const named = path.join(data, `queue.json.${process.pid}.aaaaaaaaaaaa.tmp`);
    const loose = path.join(data, 'owner-log.json.99.bbbbbbbbbbbb.tmp');
    const trash = path.join(data, '.journal', 'tx1.0.removed.tmp');
    fs.mkdirSync(path.join(data, '.journal'));
    for (const f of [named, loose, trash]) {
      fs.writeFileSync(f, '{}');
      old(f);
    }
    fs.writeFileSync(
      path.join(data, '.journal', 'tx1.json'),
      JSON.stringify({ id: 'tx1', families: ['queue'], targets: [{ family: 'queue', path: path.join(data, 'queue.json'), op: 'put', tmp: named }, { op: 'remove', trash }] }),
    );
    const k = kindOf(sweep(ctx, { execute: true, now: Date.now(), rules: RULES.filter((r) => r.kind === 'tmp') }), 'tmp');
    expect(k.removed.map((r) => path.basename(r.path))).toEqual([path.basename(loose)]);
    expect(fs.existsSync(named)).toBe(true);
    expect(fs.existsSync(trash)).toBe(true);
    expect(k.kept['an open store journal names it (its recovery needs it)']).toBe(1);
    // A journal that cannot be read keeps every .tmp (it could name any of them).
    const another = path.join(data, 'queue-archive.json.7.cccccccccccc.tmp');
    fs.writeFileSync(another, '{}');
    old(another);
    fs.writeFileSync(path.join(data, '.journal', 'tx2.json'), '{ broken');
    const k2 = kindOf(sweep(ctx, { execute: true, force: true, now: Date.now(), rules: RULES.filter((r) => r.kind === 'tmp') }), 'tmp');
    expect(k2.removed).toEqual([]);
    expect(fs.existsSync(another)).toBe(true);
  });

  test('the pulse sweep removes a clean agent-locked worktree; a manual lock and a fresh transcript keep theirs', () => {
    const { repo, wts, ctx } = fixture();
    // t1 is merged and clean: Claude Code's own agent lock on it.
    git(repo, 'worktree', 'lock', '--reason', 'claude agent agent-abc123 (pid 4242)', path.join(wts, 't1'));
    // t6, t7: merged (at main) and clean, one with a manual lock, one whose agent transcript changed just now.
    git(repo, 'worktree', 'add', '-q', '-b', 'queue/T6', path.join(wts, 't6'), 'main');
    git(repo, 'worktree', 'lock', '--reason', 'kept by hand', path.join(wts, 't6'));
    git(repo, 'worktree', 'add', '-q', '-b', 'queue/T7', path.join(wts, 't7'), 'main');
    git(repo, 'worktree', 'lock', '--reason', 'claude agent agent-fff999 (pid 4243)', path.join(wts, 't7'));
    const transcripts = path.join(repo, '..', 'transcripts');
    fs.mkdirSync(path.join(transcripts, 'session-1', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(transcripts, 'session-1', 'subagents', 'agent-fff999.jsonl'), '{}\n');
    const k = kindOf(sweep({ ...ctx, transcriptsDir: transcripts }, { execute: true, now: Date.now() }), 'worktrees');
    expect(k.error).toBeNull();
    expect(k.removed.map((r) => path.basename(r.path))).toEqual(['t1']);
    expect(fs.existsSync(path.join(wts, 't1'))).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toMatch(/worktrees\/t1\b/);
    expect(fs.existsSync(path.join(wts, 't6'))).toBe(true);
    expect(fs.existsSync(path.join(wts, 't7'))).toBe(true);
    expect(Object.keys(k.kept).join(' | ')).toMatch(/locked/);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toMatch(/locked claude agent agent-fff999/);
    expect(fs.readFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'utf8')).toContain('module.exports');
  });

  test('the clean-gate rule removes an old copy and prove patch of a run that is gone, and keeps a live or young one', () => {
    const { data, ctx } = dataOnly();
    const base = path.join(data, 'clean-gate');
    fs.mkdirSync(base);
    const dead = '99999999-abcdef12-abc123';
    fs.mkdirSync(path.join(base, dead));
    fs.writeFileSync(path.join(base, dead, 'file.txt'), 'x');
    fs.writeFileSync(path.join(base, `${dead}.json`), JSON.stringify({ pid: 99999999, start: new Date(Date.now() - 3 * 3600e3).toISOString(), links: [] }));
    for (const p of [path.join(base, dead), path.join(base, `${dead}.json`)]) old(p);
    const live = `${process.pid}-abcdef12-def456`;
    fs.mkdirSync(path.join(base, live));
    fs.writeFileSync(path.join(base, `${live}.json`), JSON.stringify({ pid: process.pid, start: new Date(Date.now() - process.uptime() * 1000).toISOString(), links: [] }));
    for (const p of [path.join(base, live), path.join(base, `${live}.json`)]) old(p);
    const patch = path.join(base, `prove-99999999-${Date.now() - 3 * 3600e3}.patch`);
    fs.writeFileSync(patch, 'diff');
    old(patch);
    const young = path.join(base, `prove-99999998-${Date.now()}.patch`);
    fs.writeFileSync(young, 'diff');
    const other = path.join(base, 'notes.txt');
    fs.writeFileSync(other, 'mine');
    old(other);
    const rules = RULES.filter((r) => r.kind === 'clean-gate');
    const dry = kindOf(sweep(ctx, { execute: false, rules }), 'clean-gate');
    expect(dry.remove.map((r) => path.basename(r.path)).sort()).toEqual([dead, path.basename(patch)].sort());
    expect(fs.existsSync(path.join(base, dead))).toBe(true);
    const k = kindOf(sweep(ctx, { execute: true, force: true, now: Date.now(), rules }), 'clean-gate');
    expect(k.removed.map((r) => path.basename(r.path)).sort()).toEqual([dead, path.basename(patch)].sort());
    expect(fs.existsSync(path.join(base, dead))).toBe(false);
    expect(fs.existsSync(path.join(base, `${dead}.json`))).toBe(false);
    for (const f of [path.join(base, live), young, other]) expect(fs.existsSync(f), f).toBe(true);
  });
});

describe('contextFor (RESILIENCE-CLEANUP-1)', () => {
  test('merges archived tasks from queue-archive.json so ended archived worktrees are recognized', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-sweep-ctx-'));
    made.push(dir);
    const prev = process.env.QUEUE_FOLDER;
    try {
      const { file } = seedQueue(dir, {
        projects: { live: { title: 'Live', prefixes: ['LIVE-'] } },
        tasks: [{ id: 'LIVE-1', title: 'Live task', class: 'K', domain: 'client', source: 'test', mission: 'x', status: 'running' }],
      });
      // A BOM first, as an editor on Windows may leave it: contextFor still reads the queue.
      fs.writeFileSync(file, String.fromCharCode(0xfeff) + fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(
        path.join(dir, 'queue-archive.json'),
        JSON.stringify({ version: 1, tasks: [{ id: 'ARCH-1', status: 'cancelled', branch: 'queue/ARCH-1' }] }),
      );
      process.env.QUEUE_FOLDER = dir;
      const ctx = contextFor({ main: dir });
      expect(ctx.tasks?.map((t) => t.id)).toEqual(['LIVE-1', 'ARCH-1']);
      expect(taskByBranch(ctx).get('queue/ARCH-1')).toMatchObject({ id: 'ARCH-1', status: 'cancelled' });
    } finally {
      if (prev === undefined) delete process.env.QUEUE_FOLDER;
      else process.env.QUEUE_FOLDER = prev;
    }
  });
});

describe('the registry', () => {
  test('every kind the queue leaves behind has exactly one rule, with where, keep, safety and owner', () => {
    const kinds = ['worktrees', 'branches', 'runs', 'run-keys', 'gate-logs', 'run-leftovers', 'changelog-archive', 'tmp', 'clean-gate', 'processes', 'review-folders', 'scratch'];
    expect(RULES.map((r) => r.kind).sort()).toEqual([...kinds].sort());
    for (const r of RULES) {
      for (const field of ['where', 'keep', 'safety', 'owner']) expect(typeof r[field]).toBe('string');
      expect(['remove', 'report']).toContain(r.action);
      expect(typeof r.run).toBe('function');
    }
  });
});
