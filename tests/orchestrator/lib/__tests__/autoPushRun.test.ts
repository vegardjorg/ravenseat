// =============================================================
// autoPushRun.test.ts: PPM-2, the background push of push mode per-merge (cli/autoPush.mjs) against a local bare
// remote in a temporary folder. Never the main repo, the real queue or a network remote.
//
// Locks: coalescing (a tip merged while a push runs, or while the lock is held, ends on the remote); a secret-scan hit,
// a red base and a merge hold send nothing; a remote that is ahead or offline fails only the push (a status line, never
// a throw); owner mode spawns nothing; a linked worktree never pushes. Two smoke runs through the real `ravenseat merge`:
// the detached worker pushes the merge (exit 0), and an offline remote leaves merge at exit 0 with push-check's
// failure line.
// /* e2e-ok: runs git against a local bare remote and two smoke runs of queue.mjs merge (the detached push worker) */
// =============================================================
import { describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GATE, ORCH, project, registerTempCleanup, temporary } from '../../__tests__/helpers/gateEvidenceFlowProject';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { externalAhead, localStops, pulseAutoPush, readStatus, runAutoPush, SHARE, statusLineOf, triggerAutoPush, WAITS } from '../../../../plugin/scripts/orchestrator/cli/autoPush.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js') as any;

registerTempCleanup();

const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const GIT_ENV = cleanEnv();
const git = (cwd: string, args: string[]) =>
  execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, env: GIT_ENV }).trim();

type Cfg = Record<string, unknown>;
const clean = () => ({ hits: [] as unknown[], scanner: 'built-in' });

/**
 * The start every setup() copies: a repo on develop with a bare remote that has develop, and a data folder with an
 * empty queue. Built once per file (8 git runs), then copied (TEST-SPEED-CLEAN-1: was 8 git runs per test).
 */
let template: string | null = null;
function templateDir() {
  if (template) return template;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm2-tpl-'));
  temporary.push(dir);
  const repo = path.join(dir, 'repo');
  const bare = path.join(dir, 'remote.git');
  const folder = path.join(dir, 'data');
  fs.mkdirSync(repo);
  fs.mkdirSync(folder);
  git(dir, ['init', '-q', '--bare', bare]);
  git(repo, ['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  git(repo, ['add', '--', 'README.md']);
  git(repo, ['commit', '-q', '-m', 'start']);
  git(repo, ['remote', 'add', 'origin', bare]);
  git(repo, ['push', '-q', 'origin', 'develop']);
  git(repo, ['fetch', '-q', 'origin']);
  seedQueue(folder);
  template = dir;
  return dir;
}

/** A copy of the template in its own folder, its origin pointed at its own bare remote. */
function setup(push: Cfg = { mode: 'per-merge' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm2-'));
  temporary.push(dir);
  fs.cpSync(templateDir(), dir, { recursive: true });
  const repo = path.join(dir, 'repo');
  const bare = path.join(dir, 'remote.git');
  const folder = path.join(dir, 'data');
  git(repo, ['remote', 'set-url', 'origin', bare]);
  const cfg: Cfg = { baseBranch: 'develop', remote: 'origin', push };
  let n = 0;
  const commit = (name = `f${++n}.txt`) => {
    fs.writeFileSync(path.join(repo, name), `${name}\n`);
    git(repo, ['add', '--', name]);
    // A queue merge carries its Queue-Task trailer (lib/logic/commits.js): only those go out (AUTOPUSH-SAFE-1).
    git(repo, ['commit', '-q', '-m', `merge ${name}`, '-m', `Queue-Task: ${name.replace(/\W/g, '-')}`]);
    return git(repo, ['rev-parse', 'develop']);
  };
  /** A commit the queue did not merge (the owner's own, on the base). */
  const ownCommit = (name: string) => {
    fs.writeFileSync(path.join(repo, name), `${name}\n`);
    git(repo, ['add', '--', name]);
    git(repo, ['commit', '-q', '-m', `fix by hand ${name}`]);
    return git(repo, ['rev-parse', 'develop']);
  };
  const remoteHead = () => git(bare, ['rev-parse', 'develop']);
  const head = () => git(repo, ['rev-parse', 'develop']);
  return { dir, repo, bare, folder, cfg, commit, ownCommit, remoteHead, head };
}

/**
 * cicd-RV115 (TEST-SPEED-CLEAN-1 rest): a test whose trigger never reaches git (a stubbed spawn, no lock, no failure
 * state) needs no repo copy or git set-url: a data folder and a repo path that is only handed to the spawn.
 */
function light() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm2-light-'));
  temporary.push(dir);
  const folder = path.join(dir, 'data');
  fs.mkdirSync(folder);
  return { repo: path.join(dir, 'repo'), folder, cfg: { baseBranch: 'develop', remote: 'origin', push: { mode: 'per-merge' } } as Cfg };
}

describe('PPM-2: the background push worker (runAutoPush)', () => {
  it('pushes the base, and a tip merged during the checks is read again before the push: the newest HEAD ends on the remote', () => {
    const p = setup();
    p.commit();
    let calls = 0;
    // The scan runs before the push: the first one lands a second merge (a merge close by). AUTOPUSH-SAFE-1: the push
    // never sends a tip its checks did not read, so the round reads the base again (two scans) and pushes the new tip.
    const scan = () => {
      calls += 1;
      if (calls === 1) p.commit();
      return clean();
    };
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan, ciWatch: () => false });
    expect(r.action).toBe('done');
    expect(calls).toBe(2);
    expect(p.remoteHead()).toBe(p.head());
    expect(readStatus(p.folder)).toMatchObject({ status: 'ok', sha: p.head(), attempts: 0 });
    // The lock is given back.
    expect(QL.holderToken(QL.readState(path.join(p.folder, '.pushLock')))).toBeNull();
  }, 60_000);

  it('a merge that lands during the push itself gives a second round, and its tip ends on the remote', () => {
    const p = setup();
    const first = p.commit();
    const pushed: string[] = [];
    // The real git; the first push is followed by a merge before the worker reads the base again.
    const io = {
      git: (root: string, args: string[]) => {
        const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30_000, env: GIT_ENV });
        if (args[0] === 'push') {
          pushed.push(p.remoteHead());
          if (pushed.length === 1) p.commit();
        }
        return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim(), timedOut: false };
      },
    };
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false, io });
    expect(r).toMatchObject({ action: 'done', rounds: 2, last: { status: 'ok', sha: p.head() } });
    expect(pushed).toEqual([first, p.head()]);
    expect(p.head()).not.toBe(first);
  }, 60_000);

  it('a hook added after the baseline stops the real surface check: blocked git-surface, nothing sent, and the pulse says it', () => {
    const p = setup();
    // The check reads gitSurface from the project's config (the default is warn), not from cfg.
    const config = path.join(p.dir, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ gitSurface: 'stop' }));
    const was = process.env.QUEUE_CONFIG;
    process.env.QUEUE_CONFIG = config;
    try {
      p.commit();
      // The first run records the baseline and pushes.
      expect(runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false }).last).toMatchObject({ status: 'ok' });
      const before = p.remoteHead();
      const hooks = path.join(p.repo, '.git', 'hooks');
      fs.mkdirSync(hooks, { recursive: true });
      fs.writeFileSync(path.join(hooks, 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      p.commit();
      const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
      expect(r.last).toMatchObject({ status: 'blocked', reason: 'git-surface' });
      expect(p.remoteHead()).toBe(before);
      expect(pulseAutoPush({ mode: 'per-merge', state: readStatus(p.folder) })).toMatchObject({ retry: false, line: expect.stringMatching(/git hooks or config differ/) });
    } finally {
      if (was === undefined) delete process.env.QUEUE_CONFIG;
      else process.env.QUEUE_CONFIG = was;
    }
  }, 60_000);

  it('a private file added while a merge conflict was resolved is held, though no single commit of the branch has it', () => {
    const p = setup();
    git(p.repo, ['checkout', '-q', '-b', 'side']);
    fs.writeFileSync(path.join(p.repo, 'README.md'), 'side\n');
    git(p.repo, ['commit', '-q', '-m', 'side', '--', 'README.md']);
    git(p.repo, ['checkout', '-q', 'develop']);
    fs.writeFileSync(path.join(p.repo, 'README.md'), 'base\n');
    git(p.repo, ['commit', '-q', '-m', 'base', '-m', 'Queue-Task: base', '--', 'README.md']);
    expect(() => git(p.repo, ['merge', '-q', '--no-ff', 'side'])).toThrow();
    fs.writeFileSync(path.join(p.repo, 'README.md'), 'both\n');
    fs.mkdirSync(path.join(p.repo, 'secret'));
    fs.writeFileSync(path.join(p.repo, 'secret', 'note.txt'), 'x\n');
    git(p.repo, ['add', '--', 'README.md', 'secret/note.txt']);
    git(p.repo, ['commit', '-q', '-m', 'merge side', '-m', 'Queue-Task: side']);
    const before = p.remoteHead();
    // Without the merge diff the file is in no listed commit: this is what the first-parent flag is for.
    expect(git(p.repo, ['log', '--format=', '--name-only', 'origin/develop..develop'])).not.toContain('secret/note.txt');
    const cfg = { ...p.cfg, privatePaths: ['secret/'] };
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg, scan: clean, ciWatch: () => false, io: { external: () => 0 } });
    expect(r.last).toMatchObject({ status: 'blocked', reason: SHARE });
    expect(r.last.error).toContain('secret/note.txt');
    expect(p.remoteHead()).toBe(before);
  }, 60_000);

  it('the push lock held: trigger and worker leave the tip pending and push nothing; the next run takes it along', () => {
    const p = setup();
    const lockDir = path.join(p.folder, '.pushLock');
    const held = QL.acquire(lockDir, { waitMs: 0, meta: { command: 'auto-push' } });
    expect(held.ok).toBe(true);
    const tip = p.commit();
    const spawnImpl = vi.fn();
    const t = triggerAutoPush({ cfg: p.cfg, folder: p.folder, root: p.repo, spawnImpl });
    expect(t).toMatchObject({ spawned: false, reason: 'leave-pending' });
    expect(spawnImpl).not.toHaveBeenCalled();
    const w = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(w.action).toBe('leave-pending');
    expect(readStatus(p.folder)).toMatchObject({ pending_tip: tip });
    expect(p.remoteHead()).not.toBe(tip);
    QL.release(lockDir, held.me);
    const tip2 = p.commit();
    runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(p.remoteHead()).toBe(tip2);
    expect(readStatus(p.folder)).toMatchObject({ status: 'ok', sha: tip2, pending_tip: null });
  }, 60_000);

  it('a secret-scan hit sends nothing: blocked secret-found', () => {
    const p = setup();
    const before = p.remoteHead();
    p.commit();
    const scan = () => ({ hits: [{ file: 'f1.txt', line: 1, rule: 'fake-key' }], scanner: 'built-in' });
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'secret-found' });
    expect(p.remoteHead()).toBe(before);
  }, 60_000);

  it('AUTOPUSH-SAFE-1 acceptance 1: a commit on the base the queue did not merge is never pushed, with the queue merge after it held too', () => {
    const p = setup();
    const before = p.remoteHead();
    p.ownCommit('hand.txt');
    p.commit();
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'external-commits', error: '1 commit not from the queue: push by hand' });
    expect(p.remoteHead()).toBe(before);
    expect(statusLineOf(readStatus(p.folder))).toBe('Push: held: 1 commit not from the queue: push by hand');
    // The owner pushes by hand; the next merge goes out on its own again.
    git(p.repo, ['push', '-q', 'origin', 'develop']);
    const tip = p.commit();
    expect(runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false }).last).toMatchObject({ status: 'ok', sha: tip });
    expect(p.remoteHead()).toBe(tip);
  }, 60_000);

  it('externalAhead: an orchestrator commit ("Queue: orchestrator", as wiring --apply makes) is the queue\'s own and goes out', () => {
    const p = setup();
    p.commit();
    fs.writeFileSync(path.join(p.repo, 'wire.txt'), 'w\n');
    git(p.repo, ['add', '--', 'wire.txt']);
    git(p.repo, ['commit', '-q', '-m', 'chore(T-1): apply wiring W1', '-m', 'Queue: orchestrator']);
    const tip = p.head();
    expect(externalAhead({ root: p.repo, from: p.remoteHead(), to: tip })).toBe(0);
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'ok', sha: tip });
    expect(p.remoteHead()).toBe(tip);
  }, 60_000);

  it('externalAhead: an owner merge of a feature branch with an untrailered commit holds the push with the not-from-the-queue line', () => {
    const p = setup();
    const before = p.remoteHead();
    p.commit();
    git(p.repo, ['switch', '-q', '-c', 'feature']);
    fs.writeFileSync(path.join(p.repo, 'feat.txt'), 'f\n');
    git(p.repo, ['add', '--', 'feat.txt']);
    git(p.repo, ['commit', '-q', '-m', 'feat: by hand']);
    git(p.repo, ['switch', '-q', 'develop']);
    git(p.repo, ['merge', '-q', '--no-ff', '--no-edit', 'feature']);
    expect(externalAhead({ root: p.repo, from: before, to: p.head() })).toBe(1);
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'external-commits' });
    expect(r.last.error).toMatch(/not from the queue: push by hand$/);
    expect(p.remoteHead()).toBe(before);
  }, 60_000);

  it('review 18.12 M3: a queue.json saved with a BOM is read, not taken for an unreadable queue (merge-hold)', () => {
    const p = setup();
    const tip = p.commit();
    const file = path.join(p.folder, 'queue.json');
    fs.writeFileSync(file, `﻿${fs.readFileSync(file, 'utf8')}`);
    expect(localStops({ cfg: p.cfg, folder: p.folder, head: tip, root: p.repo }).stop).toBeNull();
    fs.rmSync(file);
    expect(localStops({ cfg: p.cfg, folder: p.folder, head: tip, root: p.repo }).stop).toMatchObject({ reason: 'merge-hold' });
  }, 60_000);

  it('an incomplete secret scan is no result: blocked, nothing sent (fails closed)', () => {
    const p = setup();
    const before = p.remoteHead();
    p.commit();
    const scan = () => ({ hits: [], scanner: 'none', incomplete: 'the scan took too long' });
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'secret-scan-missing' });
    expect(p.remoteHead()).toBe(before);
  }, 60_000);

  it('a red base sends nothing and reads no scan', () => {
    const p = setup();
    const before = p.remoteHead();
    const tip = p.commit();
    fs.writeFileSync(path.join(p.folder, 'base-health.json'), JSON.stringify({ current: { tip, status: 'red', at: new Date().toISOString() }, history: [] }));
    const scan = vi.fn(clean);
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'base-red' });
    expect(scan).not.toHaveBeenCalled();
    expect(p.remoteHead()).toBe(before);
  }, 60_000);

  it('a merge hold (pause --merges) sends nothing', () => {
    const p = setup();
    const before = p.remoteHead();
    p.commit();
    seedQueue(p.folder, { extra: { merge_hold: { since: new Date().toISOString(), reason: 'push proof' } } });
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'merge-hold' });
    expect(p.remoteHead()).toBe(before);
  }, 60_000);

  it('PPM-2 r1 M1: an open CI red (JAM-2) sends nothing: a push-check wait, and the block lifts once the red is gone', () => {
    const p = setup();
    const before = p.remoteHead();
    const tip = p.commit();
    const ciFile = path.join(p.folder, 'ci-health.json');
    fs.writeFileSync(ciFile, JSON.stringify({ current: { sha: tip, status: 'red', fix_task: 'CI-abc1234', at: new Date().toISOString() }, history: [] }));
    const scan = vi.fn(clean);
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: WAITS });
    expect(r.last.error).toMatch(/^push per merge waits: .*CI is red/);
    expect(statusLineOf(readStatus(p.folder))).toMatch(/^Push: push per merge waits: /);
    expect(scan).not.toHaveBeenCalled();
    expect(p.remoteHead()).toBe(before);
    expect(localStops({ cfg: p.cfg, folder: p.folder, head: tip, root: p.repo }).stop).toMatchObject({ reason: WAITS });
    fs.rmSync(ciFile);
    expect(localStops({ cfg: p.cfg, folder: p.folder, head: tip, root: p.repo }).stop).toBeNull();
  }, 60_000);

  it('PPM-2 r1 M1: a red pre-push run (push.ciProof with push.prepush) sends nothing, as push-check refuses it', () => {
    const p = setup({ mode: 'per-merge', ciProof: true, prepush: 'npm run lint', fullGateAsk: false });
    const before = p.remoteHead();
    const tip = p.commit();
    fs.writeFileSync(path.join(p.folder, 'prepush-evidence.json'), JSON.stringify({ v: 1, sha: tip, ok: false, exit: 1, command: 'npm run lint', startedAt: new Date().toISOString(), sec: 3 }));
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: WAITS });
    expect(r.last.error).toMatch(/pre-push/);
    expect(p.remoteHead()).toBe(before);
  }, 60_000);

  it('PPM-2 r1 M2: a scan that throws is a failed push with its reason, never a pushing state left behind', () => {
    const p = setup();
    const before = p.remoteHead();
    p.commit();
    const scan = () => {
      throw new Error('scanner crashed');
    };
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'failed', reason: 'scan', attempts: 1 });
    expect(readStatus(p.folder)).toMatchObject({ status: 'failed', reason: 'scan' });
    expect(readStatus(p.folder)?.error).toMatch(/scanner crashed/);
    expect(p.remoteHead()).toBe(before);
    expect(QL.holderToken(QL.readState(path.join(p.folder, '.pushLock')))).toBeNull();
  }, 60_000);

  it('a remote that is ahead fails only the push: blocked remote-ahead, the paused line, no throw', () => {
    const p = setup();
    // Someone else pushed to the remote.
    const other = path.join(p.dir, 'other');
    execFileSync('git', ['clone', '-q', '-b', 'develop', p.bare, other], { stdio: 'ignore', timeout: 30_000, env: GIT_ENV });
    fs.writeFileSync(path.join(other, 'x.txt'), 'x\n');
    git(other, ['add', '--', 'x.txt']);
    git(other, ['commit', '-q', '-m', 'outside']);
    git(other, ['push', '-q', 'origin', 'develop']);
    const remote = p.remoteHead();
    p.commit();
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'remote-ahead' });
    expect(p.remoteHead()).toBe(remote);
    const AP = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js');
    expect(AP.statusLine(readStatus(p.folder))).toBe('Push: paused: remote is ahead, pull and push by hand');
    // cicd-RV93: push-check (the owner's view) shows the same paused line for the remote-ahead block.
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify(p.cfg));
    const env = cleanEnv({
      QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo,
      QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'),
    });
    const c = runNode(path.join(ORCH, 'push-check.mjs'), [], { env, cwd: p.folder });
    expect(c.stdout).toContain('Push: paused: remote is ahead, pull and push by hand');
  }, 60_000);

  it('an offline remote fails the push with attempts counted and no throw', () => {
    const p = setup();
    git(p.repo, ['remote', 'set-url', 'origin', path.join(p.dir, 'gone.git')]);
    p.commit();
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'failed', attempts: 1 });
    expect(readStatus(p.folder)?.error).toBeTruthy();
    // The next try counts on.
    runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(readStatus(p.folder)).toMatchObject({ status: 'failed', attempts: 2 });
  }, 60_000);

  it('owner and threshold mode: the trigger spawns nothing and the worker does nothing', () => {
    for (const mode of ['owner', 'threshold', undefined]) {
      const p = setup(mode ? { mode } : {});
      const before = p.remoteHead();
      p.commit();
      const spawnImpl = vi.fn();
      const t = triggerAutoPush({ cfg: p.cfg, folder: p.folder, root: p.repo, spawnImpl });
      expect(t).toMatchObject({ spawned: false, reason: 'not-per-merge', line: null });
      expect(spawnImpl).not.toHaveBeenCalled();
      expect(runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean }).action).toBe('not-per-merge');
      expect(fs.existsSync(path.join(p.folder, 'push-async.json'))).toBe(false);
      expect(p.remoteHead()).toBe(before);
    }
  }, 60_000);

  it('per-merge: the trigger starts one detached, hidden worker in the main tree', () => {
    const p = light();
    const child = { pid: 4242, on: vi.fn(), unref: vi.fn() };
    const spawnImpl = vi.fn(() => child);
    const t = triggerAutoPush({ cfg: p.cfg, folder: p.folder, root: p.repo, spawnImpl });
    expect(t).toMatchObject({ spawned: true, pid: 4242 });
    const [cmd, args, opts] = spawnImpl.mock.calls[0] as unknown as [string, string[], Record<string, any>];
    expect(cmd).toBe(process.execPath);
    expect(args[0]).toMatch(/autoPush\.mjs$/);
    expect(args[1]).toBe('--run');
    expect(opts).toMatchObject({ cwd: p.repo, detached: true, stdio: 'ignore', windowsHide: true });
    expect(opts.env.QUEUE_GIT).toBe(p.repo);
    expect(child.unref).toHaveBeenCalled();
  });

  it('a spawn that throws never reaches the merge: a line, no throw', () => {
    const p = light();
    const t = triggerAutoPush({ cfg: p.cfg, folder: p.folder, root: p.repo, spawnImpl: () => { throw new Error('EAGAIN'); } });
    expect(t.spawned).toBe(false);
    expect(t.line).toContain('the merge stands');
  });

  it('a linked worktree (a track) never pushes', () => {
    const p = setup();
    const wt = path.join(p.dir, 'wt');
    git(p.repo, ['worktree', 'add', '-q', '-b', 'queue/X', wt]);
    const before = p.remoteHead();
    p.commit();
    const r = runAutoPush({ root: wt, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.action).toBe('refused');
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'not-main-tree' });
    expect(p.remoteHead()).toBe(before);
  }, 60_000);

  it('after MAX_FAILURES the trigger waits for a push by hand, then tries again', () => {
    const p = setup();
    fs.writeFileSync(path.join(p.folder, 'push-async.json'), JSON.stringify({ status: 'failed', attempts: 3, at: new Date().toISOString(), remote_sha: p.remoteHead() }));
    const spawnImpl = vi.fn(() => ({ on: vi.fn(), unref: vi.fn() }));
    expect(triggerAutoPush({ cfg: p.cfg, folder: p.folder, root: p.repo, spawnImpl })).toMatchObject({ spawned: false, reason: 'paused' });
    expect(spawnImpl).not.toHaveBeenCalled();
    // A push by hand moves the remote-tracking ref.
    p.commit();
    git(p.repo, ['push', '-q', 'origin', 'develop']);
    expect(triggerAutoPush({ cfg: p.cfg, folder: p.folder, root: p.repo, spawnImpl }).spawned).toBe(true);
    expect(readStatus(p.folder)?.attempts).toBe(0);
  }, 60_000);

  it('pulseAutoPush: the pulse retries a due failure and a pending tip; ok prints nothing', () => {
    const mode = 'per-merge';
    expect(pulseAutoPush({ mode, state: { status: 'ok', sha: 'a', pending_tip: 'b' } })).toEqual({ retry: true, line: null });
    expect(pulseAutoPush({ mode, state: { status: 'ok', sha: 'a' } })).toEqual({ retry: false, line: null });
    expect(pulseAutoPush({ mode: 'owner', state: { status: 'failed', attempts: 1 } })).toEqual({ retry: false, line: null });
  });
});

describe('PPM-2 smoke: ravenseat merge with push mode per-merge', () => {
  /** The gateEvidenceFlow project with a bare remote that has develop, its task A ready to merge. */
  function mergeProject(remoteUrl?: (bare: string) => string) {
    const p = project({ gates: { quick: [GATE] }, push: { mode: 'per-merge' }, secretScan: { enabled: false } });
    const bare = path.join(p.folder, 'remote.git');
    git(p.folder, ['init', '-q', '--bare', bare]);
    p.g(['remote', 'add', 'origin', bare]);
    p.g(['push', '-q', 'origin', 'develop']);
    p.g(['fetch', '-q', 'origin']);
    if (remoteUrl) p.g(['remote', 'set-url', 'origin', remoteUrl(bare)]);
    p.commitOk();
    const q = p.queue();
    q.tasks[0].status = 'review';
    p.setQueue(q);
    return { ...p, bare };
  }
  const state = (folder: string) => readStatus(folder) as Record<string, any> | null;

  it('the merge exits 0 and the detached worker puts the merge commit on the remote', async () => {
    const p = mergeProject();
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain('PUSH: develop goes to origin in the background');
    const head = p.g(['rev-parse', 'develop']);
    await vi.waitFor(() => expect(state(p.folder)?.status).toBe('ok'), { timeout: 60_000, interval: 250 });
    expect(git(p.bare, ['rev-parse', 'develop'])).toBe(head);
  }, 180_000);

  it('an offline remote: the merge still exits 0, and push-check shows the failure line', async () => {
    const p = mergeProject((bare) => `${bare}-gone`);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    await vi.waitFor(() => expect(state(p.folder)?.status).toBe('failed'), { timeout: 60_000, interval: 250 });
    const env = cleanEnv({
      QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo,
      QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'),
    });
    const c = runNode(path.join(ORCH, 'push-check.mjs'), [], { env, cwd: p.folder });
    expect(c.stdout).toContain('Push: failed, will retry');
  }, 180_000);
});
