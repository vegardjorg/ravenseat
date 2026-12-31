// =============================================================
// autoPushRun.test.ts: PPM-2, the background push of push mode per-merge (cli/autoPush.mjs) against a local bare
// remote in a temporary folder. Never the main repo, the real queue or a network remote.
//
// Locks: coalescing (a tip merged while a push runs, or while the lock is held, ends on the remote); a secret-scan hit,
// a red base and a merge hold send nothing; an offline remote fails only the push (a status line, never a throw) and it
// goes out when the remote is back; a remote that moved is synced, gated and pushed by the real worker, never on a red
// gate or a conflict; the first push of a branch; a remote that rejects; owner mode spawns nothing; a linked worktree
// never pushes. Two smoke runs through the real `ravenseat merge`:
// the detached worker pushes the merge (exit 0), and an offline remote leaves merge at exit 0 with push-check's
// failure line.
// Also PLUGIN-PUSH-1: the pushes of a plugin that pass the push rules (lib/pluginPush.js), where git's own answer counts.
// The cases that need no git are in pluginPush.test.ts.
// /* e2e-ok: runs git against a local bare remote and two smoke runs of queue.mjs merge (the detached push worker) */
// =============================================================
import { describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GATE, ORCH, project, registerTempCleanup, temporary } from '../../__tests__/helpers/gateEvidenceFlowProject';
import { copyRepoWithOrigin } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnv, cleanEnvNoGit, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { blockLifted, externalAhead, localStops, pulseAutoPush, readStatus, runAutoPush, SHARE, shareDetail, statusLineOf, triggerAutoPush, WAITS } from '../../../../plugin/scripts/orchestrator/cli/autoPush.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js') as any;
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as any;
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js') as any;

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
  const config = path.join(repo, '.git', 'config');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace(path.basename(templateDir()), path.basename(dir)));
  const cfg: Cfg = { baseBranch: 'develop', remote: 'origin', push };
  let n = 0;
  const commit = (name = `f${++n}.txt`, write = true) => {
    if (write) fs.writeFileSync(path.join(repo, name), `${name}\n`);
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
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg, scan: clean, ciWatch: () => false, io: { external: () => ({ held: 0 }) } });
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

  it('PUSH-AUTO-SECRET-1: the recorded yes lifts the secret hold for the pulse and the worker pushes; a new merge is held and asked again', () => {
    const p = setup();
    p.commit();
    const result = { hits: [{ file: 'f1.txt', line: 1, rule: 'fake-key' }], scanner: 'built-in' };
    const run = () => runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: () => result, ciWatch: () => false }).last;
    const lifted = () => blockLifted({ cfg: p.cfg, folder: p.folder, root: p.repo, state: readStatus(p.folder) });
    const before = p.remoteHead();
    expect(run()).toMatchObject({ status: 'blocked', reason: 'secret-found' });
    expect(lifted()).toBe(false);
    // Nor is a code that is a path to a file with the right tip in it.
    fs.mkdirSync(path.join(p.folder, PB.CHAT_WORD_MARK_DIR), { recursive: true });
    fs.writeFileSync(path.join(p.folder, 'x.json'), JSON.stringify({ code: '../x', tip: p.head() }));
    expect(blockLifted({ cfg: p.cfg, folder: p.folder, root: p.repo, state: { ...readStatus(p.folder), secret_code: '../x' } })).toBe(false);
    // The code alone in the state (any session can write that file) is no yes.
    expect(run()).toMatchObject({ status: 'blocked', reason: 'secret-found' });
    expect(p.remoteHead()).toBe(before);
    const yesTip = p.head();
    expect(PB.recordSecretYes({ cfg: p.cfg, folderOf: () => p.folder, result, tip: yesTip })).toBe(true);
    expect(lifted()).toBe(true);
    // A merge before the push: another tip, so the yes no longer counts, for the pulse or the worker.
    const next = p.commit();
    expect(lifted()).toBe(false);
    expect(run()).toMatchObject({ status: 'blocked', reason: 'secret-found', sha: next });
    expect(lifted()).toBe(false);
    expect(p.remoteHead()).toBe(before);
    PB.recordSecretYes({ cfg: p.cfg, folderOf: () => p.folder, result, tip: next });
    expect(lifted()).toBe(true);
    expect(run()).toMatchObject({ status: 'ok', sha: next });
    expect(p.remoteHead()).toBe(next);
  }, 60_000);

  /** The base health as the merges leave it: one verdict per [tip, status], the newest last. */
  const health = (p: ReturnType<typeof setup>, ...rows: [string, string][]) => {
    const history = rows.map(([tip, status]) => ({ tip, status }));
    fs.writeFileSync(path.join(p.folder, 'base-health.json'), JSON.stringify({ current: history.at(-1), history }));
  };
  const GATED: Cfg = { gates: { quick: ['npm test'] } };

  it('acceptance 1: an own commit under a later gated merge is pushed with it; acceptance 2: one on top of the last gated tip waits for the next', () => {
    const p = setup();
    const cfg = { ...p.cfg, ...GATED };
    const run = () => runAutoPush({ root: p.repo, folder: p.folder, cfg, scan: clean, ciWatch: () => false }).last;
    p.ownCommit('hand.txt');
    const first = p.commit();
    health(p, [first, 'green']);
    expect(run()).toMatchObject({ status: 'ok', sha: first });
    expect(p.remoteHead()).toBe(first);
    const second = p.commit();
    const own = p.ownCommit('hand2.txt');
    // A push sends the whole branch, so the gated merge below it waits too. A green on the own commit is no merge's green.
    health(p, [second, 'green'], [own, 'green']);
    // FLOW-OWNWORDS-1: by its author when the local git user is someone else, and as yours when it is the same one.
    const words = (who: string) => `${who} goes out with the next merge that passes its gate, or with a push by hand: ${own.slice(0, 8)} fix by hand hand2.txt`;
    git(p.repo, ['config', 'user.name', 'Kari']);
    git(p.repo, ['config', 'user.email', 'kari@example.invalid']);
    expect(run()).toMatchObject({ status: 'blocked', reason: 'external-commits', error: words('Commit by queue-test, not from the queue,') });
    git(p.repo, ['config', 'user.email', 'queue-test@example.invalid']);
    const text = words('Your commit');
    expect(run()).toMatchObject({ status: 'blocked', reason: 'external-commits', error: text });
    expect(statusLineOf(readStatus(p.folder))).toBe(`Push: held: ${text}`);
    expect(p.remoteHead()).toBe(first);
    const third = p.commit();
    health(p, [second, 'green'], [own, 'green'], [third, 'green']);
    expect(run()).toMatchObject({ status: 'ok', sha: third });
    expect(p.remoteHead()).toBe(third);
  }, 60_000);

  it('a merge on top with no green of its own, or a green for another commit, does not take an own commit along', () => {
    const p = setup();
    const before = p.remoteHead();
    const own = p.ownCommit('hand.txt');
    const tip = p.commit();
    const run = (cfg: Cfg) => runAutoPush({ root: p.repo, folder: p.folder, cfg: { ...p.cfg, ...cfg }, scan: clean, ciWatch: () => false }).last;
    for (const rows of [[], [[own, 'green']], [['f'.repeat(40), 'green']], [[tip, 'green'], [tip, 'unverified']]] as [string, string][][]) {
      health(p, ...rows);
      expect(run(GATED), JSON.stringify(rows)).toMatchObject({ status: 'blocked', reason: 'external-commits', error: expect.stringContaining('the merge on top has no green gate result') });
    }
    // Without a base gate no merge ever leaves a green: the line says so.
    expect(run({}).error).toContain(' waits for a push by hand (the base gate is off, so no merge can take it along): ');
    expect(p.remoteHead()).toBe(before);
    // The owner pushes by hand; the next merge goes out on its own again.
    git(p.repo, ['push', '-q', 'origin', 'develop']);
    const next = p.commit();
    expect(run(GATED)).toMatchObject({ status: 'ok', sha: next });
    expect(p.remoteHead()).toBe(next);
  }, 60_000);

  it('externalAhead: an orchestrator commit ("Queue: orchestrator", as wiring --apply makes) is the queue\'s own and goes out', () => {
    const p = setup();
    p.commit();
    fs.writeFileSync(path.join(p.repo, 'wire.txt'), 'w\n');
    git(p.repo, ['add', '--', 'wire.txt']);
    git(p.repo, ['commit', '-q', '-m', 'chore(T-1): apply wiring W1', '-m', 'Queue: orchestrator']);
    const tip = p.head();
    expect(externalAhead({ root: p.repo, folder: p.folder, cfg: p.cfg, from: p.remoteHead(), to: tip })).toMatchObject({ held: 0 });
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
    const cfg = { ...p.cfg, ...GATED };
    expect(externalAhead({ root: p.repo, folder: p.folder, cfg, from: before, to: p.head() })).toMatchObject({ held: 1, why: 'on-top', own: [{ sha: p.head(), author: 'queue-test' }] });
    const run = () => runAutoPush({ root: p.repo, folder: p.folder, cfg, scan: clean, ciWatch: () => false }).last;
    expect(run()).toMatchObject({ status: 'blocked', reason: 'external-commits', error: expect.stringMatching(/ommit .*goes out with .*or with a push by hand: [0-9a-f]{8} Merge branch 'feature'/) });
    expect(p.remoteHead()).toBe(before);
    // It goes along under a gated merge as an own commit does.
    const tip = p.commit();
    health(p, [tip, 'green']);
    expect(run()).toMatchObject({ status: 'ok', sha: tip });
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

  it('PUSH-RED-1: every known red run and a damaged record hold the worker with the run named; no check ever run goes', () => {
    const p = setup();
    const before = p.remoteHead();
    const parent = p.commit();
    const tip = p.commit();
    const gates = { quick: ['npm run lint'], full: ['npm test'] };
    const cfg = { ...p.cfg, gates };
    const S = GE.setupHash(gates);
    const entry = (kind: string, sha: string, exit: number) =>
      GE.entry({ kind, sha, clean: true, exit, gates: kind === 'full' ? gates.full : gates.quick, setupHash: S, ...(kind === 'delta' ? { base: parent } : {}) });
    const at = (sha: string) => sha.slice(0, 7);
    const stop = (c: Cfg = cfg) => localStops({ cfg: c, folder: p.folder, head: tip, root: p.repo }).stop;
    const put = (file: string, value: unknown) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
      return () => fs.rmSync(file);
    };
    const evidence = GE.storeFile(p.folder);
    const store = (...entries: unknown[]) => put(evidence, { version: 1, entries });
    expect(stop()).toBeNull();
    const held: [string, () => () => void, string][] = [
      ['a red delta run', () => store(entry('delta', tip, 1)), `the delta run on ${at(tip)} is red`],
      ['a red quick run', () => store(entry('quick', tip, 1)), `the quick gate run on ${at(tip)} is red`],
      ['a red full run on the parent', () => store(entry('full', parent, 1)), `the full gate run at ${at(parent)}, 1 commit(s) before the tip, is red`],
      ['a red CI run', () => put(path.join(p.folder, 'ci-health.json'), { current: { sha: tip, status: 'red' } }), `CI is red at ${at(tip)}`],
      ['a damaged store', () => put(evidence, '{ broken'), `${GE.FILE_NAME} could not be read`],
      ['run files with no list', () => put(path.join(GE.runDir(evidence), '1-a.json'), entry('full', tip, 1)), 'sealed.json could not be read'],
    ];
    for (const [name, write, words] of held) {
      const undo = write();
      expect(stop(), name).toMatchObject({ push: false, reason: WAITS });
      expect(stop()?.text, name).toContain(words);
      undo();
      expect(stop(), `${name}, gone`).toBeNull();
    }
    // PUSH-HOLDS-CUT-2: a red run on a commit the remote base has already is not in this push, so it holds nothing.
    const old = store(entry('full', before, 1), entry('quick', before, 1));
    expect(stop()).toBeNull();
    old();
    // No full gate set up: the red quick run on the tip is red all the same.
    const undo = store(entry('quick', tip, 1));
    expect(stop(p.cfg)?.text).toContain(`the quick gate run on ${at(tip)} is red`);
    undo();
    // The worker itself: held with the parent's red run named, then out once a full run on top is green.
    store(entry('full', parent, 1));
    const run = () => runAutoPush({ root: p.repo, folder: p.folder, cfg, scan: clean, ciWatch: () => false });
    expect(run().last).toMatchObject({ status: 'blocked', reason: WAITS });
    expect(statusLineOf(readStatus(p.folder))).toMatch(new RegExp(`^Push: push per merge waits: .*the full gate run at ${at(parent)}`));
    expect(p.remoteHead()).toBe(before);
    store(entry('full', parent, 1), entry('full', tip, 0));
    expect(run().last).toMatchObject({ status: 'ok', sha: tip });
    expect(p.remoteHead()).toBe(tip);
  }, 60_000);

  it('PPM-2 r1 M1: a red pre-push run (push.ciProof with push.prepush) sends nothing, as push-check refuses it', () => {
    const p = setup({ mode: 'per-merge', ciProof: true, prepush: 'npm run lint' });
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

  /** Someone else pushes `files` to the remote's develop, on top of what it has. */
  function outside(p: ReturnType<typeof setup>, files: Record<string, string>) {
    const other = path.join(p.dir, 'other');
    if (!fs.existsSync(other)) execFileSync('git', ['clone', '-q', '-b', 'develop', p.bare, other], { stdio: 'ignore', timeout: 30_000, env: GIT_ENV });
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(other, f), text);
    git(other, ['add', '--', ...Object.keys(files)]);
    git(other, ['commit', '-q', '-m', 'outside']);
    git(other, ['push', '-q', 'origin', 'develop']);
    return git(other, ['rev-parse', 'HEAD']);
  }
  /**
   * The real worker (`node autoPush.mjs --run`) with the real sync and quick gate. The gate, gate.cjs on develop, is red
   * when bad.txt is there, or `redIf` (an absolute path). `script` runs any other queue script with the same environment.
   */
  function worker(p: ReturnType<typeof setup>, { redIf = 'bad.txt' } = {}) {
    fs.writeFileSync(path.join(p.repo, 'gate.cjs'), `process.exit(['bad.txt', ${JSON.stringify(redIf)}].some(require('node:fs').existsSync) ? 1 : 0);\n`);
    p.commit('gate.cjs', false);
    git(p.repo, ['push', '-q', 'origin', 'develop']);
    const config = path.join(p.folder, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ ...p.cfg, gates: { quick: ['node gate.cjs'] }, secretScan: { enabled: false } }));
    const env = cleanEnv({
      QUEUE_FOLDER: p.folder, QUEUE_CONFIG: config, QUEUE_ROOT: p.repo, QUEUE_GIT: p.repo,
      QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'),
      GIT_AUTHOR_NAME: 'queue-test', GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
      GIT_COMMITTER_NAME: 'queue-test', GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
    });
    const script = (file: string, args: string[] = []) => runNode(path.join(ORCH, file), args, { env, cwd: p.repo });
    const tasks = () => JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')).tasks as any[];
    return { run: () => script('cli/autoPush.mjs', ['--run']), script, tasks };
  }

  it('acceptance 2: a remote that moved is synced, gated and pushed by the worker, without a human word', () => {
    const p = setup();
    // Red while anyone holds the merge lock: the gate after a sync must let other merges go on.
    const w = worker(p, { redIf: path.join(p.folder, '.mergeLock') });
    const theirs = outside(p, { 'x.txt': 'x\n' });
    const ours = p.commit();
    const r = w.run();
    expect(readStatus(p.folder), r.stdout + r.stderr).toMatchObject({ status: 'ok', sha: p.head(), attempts: 0, sync_gate: { sha: p.head() } });
    expect(p.remoteHead()).toBe(p.head());
    // A merge of both sides, no forced push; and the gate ran on exactly that tip.
    expect(git(p.repo, ['rev-parse', 'develop^1', 'develop^2']).split(/\r?\n/)).toEqual([ours, theirs]);
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    expect(GE.readStore(GE.storeFile(p.folder)).entries).toMatchObject([{ sha: p.head(), kind: 'quick', exit: 0 }]);
    // The clean copy it ran in is gone.
    expect(git(p.repo, ['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(1);
  }, 120_000);

  it('acceptance 3: a red gate after the sync is never pushed: the fix task is added, and the push follows the fix', () => {
    const p = setup();
    const w = worker(p);
    // No conflict for git, and still red: the gate fails on what came in.
    const theirs = outside(p, { 'bad.txt': 'x\n' });
    p.commit();
    const r = w.run();
    expect(readStatus(p.folder), r.stdout + r.stderr).toMatchObject({ status: 'blocked', reason: 'base-red' });
    expect(p.remoteHead()).toBe(theirs);
    expect(w.tasks().filter((t) => t.added_by === 'base gate')).toHaveLength(1);
    // Another try sends nothing either.
    w.run();
    expect(p.remoteHead()).toBe(theirs);
    git(p.repo, ['rm', '-q', '--', 'bad.txt']);
    git(p.repo, ['commit', '-q', '-m', 'fix', '-m', 'Queue-Task: FIX']);
    expect(w.script('queue.mjs', ['base', '--recheck']).code).toBe(0);
    w.run();
    expect(p.remoteHead()).toBe(p.head());
  }, 180_000);

  it('a sync that conflicts leaves the base as it was, adds one task once, and push-check says so', () => {
    const p = setup();
    const w = worker(p);
    const theirs = outside(p, { 'README.md': 'theirs\n' });
    const ours = p.commit('README.md');
    const r = w.run();
    const id = `SYNC-${theirs.slice(0, 7)}`;
    expect(readStatus(p.folder), r.stdout + r.stderr).toMatchObject({ status: 'blocked', reason: 'sync-conflict' });
    w.run();
    expect(w.tasks().map((t) => [t.id, t.status, t.owned_files])).toEqual([[id, 'waiting', ['README.md']]]);
    expect(p.head()).toBe(ours);
    expect(p.remoteHead()).toBe(theirs);
    expect(git(p.repo, ['status', '--porcelain', '--untracked-files=no'])).toBe('');
    expect(fs.existsSync(path.join(p.repo, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(w.script('push-check.mjs').stdout).toContain(`Push: blocked: origin/develop moved and conflicts with develop in README.md; task ${id} resolves it`);
  }, 180_000);

  it('a remote branch that was rewritten is never merged back, also when a fetch by hand took it in', () => {
    const p = setup();
    p.commit('gone.txt');
    const run = (io: object) => runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false, io });
    const sync = vi.fn(() => ({ ok: true }));
    expect(run({ sync }).last).toMatchObject({ status: 'ok' });
    // Someone removes gone.txt from the remote's history.
    const other = path.join(p.dir, 'other');
    git(p.dir, ['clone', '-q', '-b', 'develop', p.bare, other]);
    git(other, ['reset', '-q', '--hard', 'HEAD^']);
    git(other, ['commit', '-q', '--allow-empty', '-m', 'instead']);
    git(other, ['push', '-q', '--force', 'origin', 'develop']);
    const theirs = p.remoteHead();
    p.commit();
    expect(run({ sync }).last).toMatchObject({ status: 'blocked', reason: 'remote-rewritten' });
    git(p.repo, ['fetch', '-q', 'origin']);
    expect(run({ sync }).last).toMatchObject({ status: 'blocked', reason: 'remote-rewritten' });
    expect(sync).not.toHaveBeenCalled();
    expect(p.remoteHead()).toBe(theirs);
  }, 60_000);

  it('acceptance 4: the first push of a branch the remote does not have goes out, with the history before the queue', () => {
    const p = setup();
    git(p.bare, ['update-ref', '-d', 'refs/heads/develop']);
    git(p.repo, ['update-ref', '-d', 'refs/remotes/origin/develop']);
    p.ownCommit('before.txt');
    const tip = p.commit();
    const scan = vi.fn(clean);
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'ok', sha: tip });
    expect(scan).toHaveBeenCalled();
    expect(p.remoteHead()).toBe(tip);
  }, 60_000);

  it('a first push still holds a private file anywhere in the history, and a branch deleted on the remote is not made again', () => {
    const p = setup();
    git(p.bare, ['update-ref', '-d', 'refs/heads/develop']);
    const gone = () => git(p.bare, ['for-each-ref', '--format=%(refname)']);
    p.commit('note.txt');
    const run = (cfg: Cfg) => runAutoPush({ root: p.repo, folder: p.folder, cfg, scan: clean, ciWatch: () => false }).last;
    // The branch was seen here before: someone deleted it.
    expect(run(p.cfg)).toMatchObject({ status: 'failed', reason: 'fetch' });
    expect(gone()).toBe('');
    git(p.repo, ['update-ref', '-d', 'refs/remotes/origin/develop']);
    expect(run({ ...p.cfg, privatePaths: ['note.txt'] })).toMatchObject({ status: 'blocked', reason: SHARE });
    expect(gone()).toBe('');
  }, 60_000);

  it('a first push of a history whose file list is over 1 MB is still read', () => {
    const p = setup();
    const feed = (args: string[], input: string) => execFileSync('git', ['-C', p.repo, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', ...args], { input, encoding: 'utf8', timeout: 60_000, windowsHide: true, env: GIT_ENV }).trim();
    const blob = feed(['hash-object', '-w', '--stdin'], 'x\n');
    // A tree made without files on disk: 8000 names of 150 characters.
    const tree = feed(['mktree'], Array.from({ length: 8000 }, (_, i) => `100644 blob ${blob}\t${String(i).padStart(150, 'n')}\n`).join(''));
    const to = feed(['commit-tree', tree, '-m', 'large'], '');
    const share = (cfg: Cfg) => shareDetail({ root: p.repo, folder: p.folder, cfg, from: null, to });
    expect(share(p.cfg)).toBeNull();
    expect(share({ ...p.cfg, privatePaths: [String(7999).padStart(150, 'n')] })).toBeTruthy();
  }, 60_000);

  it('a remote that rejects the push (a protected branch): its own message, and no retry', () => {
    const p = setup();
    const before = p.remoteHead();
    fs.mkdirSync(path.join(p.bare, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(p.bare, 'hooks', 'pre-receive'), '#!/bin/sh\necho "error: GH006: Protected branch update failed" >&2\nexit 1\n', { mode: 0o755 });
    p.commit();
    const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'rejected' });
    expect(p.remoteHead()).toBe(before);
    const pulse = pulseAutoPush({ mode: 'per-merge', state: readStatus(p.folder), lifted: true, now: Date.now() + 86_400_000 });
    expect(pulse.retry).toBe(false);
    expect(pulse.line).toContain('GH006: Protected branch update failed');
    expect(pulse.line).not.toContain('remote is ahead');
  }, 60_000);

  it('acceptance 1: three network failures in a row do not pause the push: the pulse and a merge try again, and it goes out', () => {
    const p = setup();
    git(p.repo, ['remote', 'set-url', 'origin', path.join(p.dir, 'gone.git')]);
    const tip = p.commit();
    for (const attempts of [1, 2, 3]) {
      const r = runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false });
      expect(r.last).toMatchObject({ status: 'failed', reason: 'fetch', attempts });
      expect(readStatus(p.folder)?.error).toBeTruthy();
    }
    expect(statusLineOf(readStatus(p.folder))).toBe('Push: failed, will retry');
    // The pulse tries again by itself after the wait, and a merge at once.
    expect(pulseAutoPush({ mode: 'per-merge', state: readStatus(p.folder), now: Date.now() + 3_600_000 }).retry).toBe(true);
    const spawnImpl = vi.fn(() => ({ on: vi.fn(), unref: vi.fn() }));
    expect(triggerAutoPush({ cfg: p.cfg, folder: p.folder, root: p.repo, spawnImpl }).spawned).toBe(true);
    git(p.repo, ['remote', 'set-url', 'origin', p.bare]);
    expect(runAutoPush({ root: p.repo, folder: p.folder, cfg: p.cfg, scan: clean, ciWatch: () => false }).last).toMatchObject({ status: 'ok', attempts: 0 });
    expect(p.remoteHead()).toBe(tip);
  }, 60_000);

  it('owner and threshold mode: the trigger spawns nothing and the worker does nothing', () => {
    for (const mode of ['owner', 'threshold', undefined]) {
      const p = setup(mode ? { mode } : {});
      const before = p.remoteHead();
      // Also with an own commit under a gated merge: only per-merge takes one along.
      p.ownCommit('hand.txt');
      health(p, [p.commit(), 'green']);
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

  it('pulseAutoPush: the pulse retries a due failure and a pending tip; ok prints nothing', () => {
    const mode = 'per-merge';
    expect(pulseAutoPush({ mode, state: { status: 'ok', sha: 'a', pending_tip: 'b' } })).toEqual({ retry: true, line: null });
    expect(pulseAutoPush({ mode, state: { status: 'ok', sha: 'a' } })).toEqual({ retry: false, line: null });
    expect(pulseAutoPush({ mode: 'owner', state: { status: 'failed', attempts: 1 } })).toEqual({ retry: false, line: null });
  });
});

describe('PPM-2 smoke: ravenseat merge with push mode per-merge', () => {
  /** The gateEvidenceFlow project with a bare remote that has develop, its task A ready to merge. */
  function mergeProject(remoteUrl?: (bare: string) => string, config: Cfg = {}) {
    const p = project({ gates: { quick: [GATE] }, push: { mode: 'per-merge' }, secretScan: { enabled: false }, ...config });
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

  it('the merge exits 0 and the detached worker puts the merge commit on the remote, with the own commit below it', async () => {
    // The base gate on (green on every commit): the merge itself records the green that takes the own commit along.
    const p = mergeProject(undefined, { gates: { quick: ['node -e "process.exit(0)"'] }, baseGate: { enabled: true } });
    fs.writeFileSync(path.join(p.repo, 'hand.txt'), 'by hand\n');
    p.g(['add', '--', 'hand.txt']);
    p.g(['commit', '-q', '-m', 'fix by hand']);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain('PUSH: develop goes to origin in the background');
    const head = p.g(['rev-parse', 'develop']);
    await vi.waitFor(() => expect(state(p.folder)?.status).toBe('ok'), { timeout: 60_000, interval: 250 });
    expect(git(p.bare, ['rev-parse', 'develop'])).toBe(head);
  }, 180_000);

  it('AGY-WAIT-REST-1 acceptance 1: with Antigravity as host the merge ends with the push done, and the same push again waits for a live one and sends nothing twice', async () => {
    const p = mergeProject();
    fs.writeFileSync(path.join(p.folder, 'orchestrator.json'), JSON.stringify({ host: 'antigravity' }));
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    const head = p.g(['rev-parse', 'develop']);
    // Read at once, with no wait: nothing goes on after the command.
    expect(git(p.bare, ['rev-parse', 'develop'])).toBe(head);
    expect(m.out).toContain(`PUSH: develop is on origin at ${head.slice(0, 9)}`);
    expect(m.out).not.toContain('in the background');
    expect(state(p.folder)).toMatchObject({ status: 'ok', sha: head, pending_tip: null });

    const lockDir = path.join(p.folder, '.pushLock');
    const held = QL.acquire(lockDir, { waitMs: 0, meta: { command: 'auto-push' } });
    const env = cleanEnv({ QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo });
    let ended = false;
    let out = '';
    const again = spawn(process.execPath, [path.join(ORCH, 'cli', 'autoPush.mjs'), '--run'], { env, cwd: p.folder, windowsHide: true });
    again.stdout.on('data', (b) => (out += b));
    const code = new Promise((r) => again.on('close', (c) => { ended = true; r(c); }));
    await new Promise((r) => setTimeout(r, 3000));
    expect(ended).toBe(false);
    QL.release(lockDir, held.me);
    expect(await code).toBe(0);
    expect(out).toBe('PUSH: origin has all of develop already.\n');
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

// ---- PLUGIN-PUSH-1: the pushes of a plugin that pass the push rules, with the real git (the rules: pluginPush.test.ts) -----
describe('PLUGIN-PUSH-1: push-override and push-force (lib/pluginPush.js)', () => {
  const LIB = '../../../../plugin/scripts/orchestrator/lib';
  const UP = require(`${LIB}/userHookPowers.js`) as any;
  const UH = require(`${LIB}/userHooks.js`) as any;
  const PUMP = require(`${LIB}/pluginPump.js`) as any;
  const PG = require(`${LIB}/pushGuard.js`) as any;
  const SS = require(`${LIB}/secretScan.js`) as any;
  // Only a folder can be pushed to: git refuses every other protocol itself.
  const FILE_ENV = cleanEnvNoGit({ GIT_ALLOW_PROTOCOL: 'file' });

  /** A repo on main whose first commit is on its bare remote, a folder. The plugin `bot` has the powers in may. */
  function plugin(may: string[]) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plugpush-')));
    temporary.push(dir);
    const bare = path.join(dir, 'remote.git');
    const root = path.join(dir, 'repo');
    copyRepoWithOrigin(root, bare);
    const folder = path.join(dir, 'data');
    fs.mkdirSync(folder);
    const cmd = ['node', '.ravenseat/hooks/bot/index.mjs'];
    const cfg = { baseBranch: 'main', remote: 'origin', dataFolder: '../data', hooks: { 'after.merge': [{ plugin: 'bot', cmd, may }] } };
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify(cfg));
    const p: any = { dir, root, bare, folder, cmd, cfg, ran: [], may };
    p.commit = (name: string, text = `${name}\n`) => {
      fs.writeFileSync(path.join(root, name), text);
      git(root, ['add', '-f', '--', name]);
      git(root, ['commit', '-q', '-m', name]);
      return git(root, ['rev-parse', 'HEAD']);
    };
    p.amend = () => {
      git(root, ['commit', '-q', '--amend', '-m', 'another start']);
      return git(root, ['rev-parse', 'HEAD']);
    };
    p.onRemote = (ref: string) => git(bare, ['for-each-ref', '--format=%(objectname)', ref]);
    p.rows = () => {
      const file = path.join(folder, UH.LOG_FILE);
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    };
    p.pushes = () => p.ran.filter((argv: string[]) => argv[1] === 'push');
    p.direct = {
      cwd: root,
      env: FILE_ENV,
      run: (o: any) => {
        p.ran.push(o.argv);
        p.atRun?.(o.argv);
        return PUMP.runProgram(o);
      },
    };
    /** The plugin answers `answer`. more: options of applyAll; direct: those of the push itself. */
    p.ask = (answer: any, { event = 'after.merge', direct = {}, ...more }: any = {}) =>
      UP.applyAll(event, [{ entry: { name: 'bot', plugin: 'bot', may }, stdout: JSON.stringify(answer) }], { root, folder, cfg, direct: { ...p.direct, ...direct }, ...more });
    return p;
  }
  const override = (v: any = { branch: 'main' }) => ({ 'push-override': v });
  const force = (v: any = { branch: 'main' }) => ({ 'push-force': v });
  const MIG = { pushCommand: null, environmentFile: null, allowedEnvironment: [] };
  const guard = (context: object) => (command: string) => PG.assess(command, { baseBranch: 'main', migrations: MIG, deployCommands: [], mainSession: true, ...context });

  // The other checks, with a git that is a stub: pluginPush.test.ts (PLUGIN-ASK-1).
  it('acceptance 1: push-check refuses the power push, and push-override pushes', async () => {
    const p = plugin(['push', 'push-override']);
    const decide = guard({ pushVerdict: () => 'push-check says BLOCKED' });
    const tip = p.commit('a.txt');
    const stopped = await p.ask({ push: true }, { decide });
    expect(stopped.lines.join('\n')).toMatch(/push-check says BLOCKED/);
    expect(p.onRemote('refs/heads/main')).not.toBe(tip);
    const r = await p.ask(override(), { decide });
    expect(r.changed).toBe(1);
    expect(p.onRemote('refs/heads/main')).toBe(tip);
  }, 60_000);

  it('acceptance 1: a commit with a secret and a private file goes out, and one row says so', async () => {
    const p = plugin(['push-override']);
    p.commit('.env', 'A=1\n');
    const tip = p.commit('key.js', `const k = '${['AKIA', 'IOSFODNN7', 'QWERTYU'].join('')}';\n`);
    expect(SS.scanPush({ cwd: p.root, remote: 'origin', branch: 'main' }).hits.length).toBeGreaterThan(0);
    await p.ask(override());
    expect(p.onRemote('refs/heads/main')).toBe(tip);
    expect(p.rows()).toHaveLength(1);
    expect(p.rows()[0]).toMatchObject({ hook: 'bot', by: 'hook:bot', power: 'push-override', result: 'power', event: 'after.merge' });
    expect(p.rows()[0].detail).toMatch(/main to origin/);
    expect(QL.readState(path.join(p.folder, '.pushLock')), 'the lock is given back').toBeNull();
  }, 60_000);

  it('acceptance 1: another branch and a tag, also with the power all, and nothing else goes along', async () => {
    const p = plugin(['all']);
    git(p.root, ['config', 'push.followTags', 'true']);
    git(p.root, ['checkout', '-q', '-b', 'feature/x']);
    const tip = p.commit('x.txt');
    git(p.root, ['tag', '-a', 'v1', '-m', 'one']);
    for (const line of ['git push origin feature/x', 'git push origin v1']) expect(guard({})(line), line).not.toBeNull();
    await p.ask(override({ branch: 'feature/x' }));
    expect(p.onRemote('refs/heads/feature/x')).toBe(tip);
    expect(p.onRemote('refs/tags')).toBe('');
    await p.ask(override({ tag: 'v1' }));
    expect(p.onRemote('refs/tags/v1')).toBe(git(p.root, ['rev-parse', 'v1']));
  }, 60_000);

  it('acceptance 1: from each background event, and through the real runners', async () => {
    const p = plugin(['push-override']);
    for (const event of ['after.push', 'owner.needed', 'queue.idle', 'events']) {
      const tip = p.commit(`${event}.txt`);
      await p.ask(override(), { event });
      expect(p.onRemote('refs/heads/main'), event).toBe(tip);
    }
    // The detached runner of a direct event.
    let tip = p.commit('fire.txt');
    fs.mkdirSync(path.join(p.root, '.ravenseat', 'hooks', 'bot'), { recursive: true });
    fs.writeFileSync(path.join(p.root, '.ravenseat', 'hooks', 'bot', 'index.mjs'), '// bot\n');
    const job = path.join(p.folder, 'job.json');
    fs.writeFileSync(job, JSON.stringify({ event: 'after.merge', payload: {}, folder: p.folder, root: p.root }));
    const stdout = JSON.stringify(override());
    await UH.fireMain(job, { cfg: p.cfg, run: () => ({ ok: true, exit: 0, timedOut: false, durationSec: 0, tail: [], stdout }), powers: { queue: {}, direct: p.direct } });
    expect(p.onRemote('refs/heads/main')).toBe(tip);
    // The reader of watched events.
    tip = p.commit('pump.txt');
    const log = path.join(p.folder, 'times.jsonl');
    fs.writeFileSync(log, '');
    let now = Date.parse('2026-12-23T10:00:00.000Z');
    const hooks = { 'gate.*': [{ plugin: 'bot', cmd: p.cmd, may: p.may }] };
    const pump = PUMP.makePump({ root: p.root, folder: p.folder, log, hooks: () => hooks, now: () => now, direct: p.direct, runOne: async () => ({ exit: 0, timedOut: false, durationSec: 0, tail: [], refused: null, stdout }) });
    pump.tick();
    fs.appendFileSync(log, `${JSON.stringify({ time: new Date(now + 1).toISOString(), event: 'gate' })}\n`);
    now += 10_000;
    pump.tick();
    await pump.settle();
    expect(p.onRemote('refs/heads/main')).toBe(tip);
  }, 60_000);

  it.each([[['all']], [['push-override']], [['push', 'queue', 'all', 'push-override']]])('acceptance 2: %j gives no push-force, and its plain push never forces', async (may) => {
    const p = plugin(may);
    const old = git(p.root, ['rev-parse', 'main']);
    p.amend();
    for (const ask of [{ branch: 'main' }, { delete: 'main' }]) {
      const r = await p.ask(force(ask));
      expect(r.lines.join('\n')).toMatch(/its may list has no "push-force"/);
    }
    expect(p.pushes()).toEqual([]);
    expect(p.onRemote('refs/heads/main')).toBe(old);
    const r = await p.ask(override());
    expect(r.lines.join('\n')).toMatch(/non-fast-forward|\[rejected\]/);
    expect(p.onRemote('refs/heads/main')).toBe(old);
    // The remote said no: one row, and not tried again.
    expect(r.changed).toBe(0);
    expect(p.pushes()).toHaveLength(1);
    expect(p.rows().at(-1)).toMatchObject({ result: 'power-failed', power: 'push-override' });
  }, 60_000);

  it('acceptance 3: a forced push logs the old commit before it runs', async () => {
    const p = plugin(['push-force']);
    const old = git(p.root, ['rev-parse', 'main']);
    const tip = p.amend();
    let before: any[] = [];
    p.atRun = (argv: string[]) => (argv[1] === 'push' ? (before = p.rows()) : null);
    const r = await p.ask(force());
    expect(r.changed).toBe(1);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ power: 'push-force', by: 'hook:bot' });
    expect(before[0].detail).toContain(old);
    expect(p.onRemote('refs/heads/main')).toBe(tip);
    expect(p.rows().map((x: any) => x.result)).toEqual(['power-started', 'power']);
    expect(p.pushes()[0].join(' ')).toContain(`--force-with-lease=refs/heads/main:${old}`);
    // What the row says is enough to put the branch back.
    git(p.root, ['push', '-q', '--force', 'origin', `${old}:refs/heads/main`]);
    expect(p.onRemote('refs/heads/main')).toBe(old);
  }, 60_000);

  it('acceptance 3: deleting a remote branch, and one that is not known here is not deleted', async () => {
    const p = plugin(['push-force']);
    git(p.root, ['push', '-q', 'origin', 'main:refs/heads/old/one']);
    let before: any[] = [];
    p.atRun = (argv: string[]) => (argv[1] === 'push' ? (before = p.rows()) : null);
    await p.ask(force({ delete: 'old/one' }));
    expect(before[0].detail).toContain(git(p.root, ['rev-parse', 'main']));
    expect(p.onRemote('refs/heads/old/one')).toBe('');
    git(p.bare, ['branch', 'unseen', 'main']);
    const r = await p.ask(force({ delete: 'unseen' }));
    expect(r.lines.join('\n')).toMatch(/git fetch/);
    expect(p.onRemote('refs/heads/unseen')).not.toBe('');
  }, 60_000);

  it('acceptance 3: a row that cannot be written stops the push', async () => {
    const p = plugin(['push-force']);
    const old = git(p.root, ['rev-parse', 'main']);
    p.amend();
    const r = await p.ask(force(), { log: () => false });
    expect(r.lines.join('\n')).toMatch(/could not be logged/);
    expect(p.pushes()).toEqual([]);
    expect(p.onRemote('refs/heads/main')).toBe(old);
  }, 60_000);

  it('acceptance 3: commits on the remote that were never fetched here are not overwritten', async () => {
    const p = plugin(['push-force']);
    const other = path.join(p.dir, 'other');
    git(p.dir, ['clone', '-q', '-b', 'main', p.bare, other]);
    fs.writeFileSync(path.join(other, 'theirs.txt'), 'theirs\n');
    git(other, ['add', '--', 'theirs.txt']);
    git(other, ['commit', '-q', '-m', 'theirs']);
    git(other, ['push', '-q', 'origin', 'main']);
    p.amend();
    const r = await p.ask(force());
    expect(r.lines.join('\n')).toMatch(/has not fetched/);
    expect(p.onRemote('refs/heads/main')).toBe(git(other, ['rev-parse', 'main']));
    expect(p.rows().at(-1).result).toBe('power-failed');
  }, 60_000);

  it('acceptance 5: every remote here is a folder, and git refuses any other address before it is contacted', async () => {
    const p = plugin(['push-override']);
    p.commit('a.txt');
    expect(fs.statSync(git(p.root, ['remote', 'get-url', 'origin'])).isDirectory()).toBe(true);
    git(p.root, ['remote', 'set-url', 'origin', 'https://fake-user:fake-word@example.invalid/x.git']);
    const r = await p.ask(override());
    expect(r.lines.join('\n')).toMatch(/transport 'https' not allowed/);
    expect(JSON.stringify(p.rows())).not.toContain('fake-word');
  }, 60_000);

  it('git itself says what a name may be: these would be another refspec', async () => {
    const p = plugin(['push-override']);
    for (const name of ['main:other', '*', 'a b', 'a..b', 'x^']) expect((await p.ask(override({ branch: name }))).lines.join('\n'), name).toMatch(/is not a name git accepts/);
    expect(p.pushes()).toEqual([]);
  }, 60_000);

  it('another push is running: waits for the lock, and pushes nothing when it is never free', async () => {
    const p = plugin(['push-override']);
    const tip = p.commit('a.txt');
    const lock = path.join(p.folder, '.pushLock');
    const held = QL.acquire(lock, { waitMs: 0 });
    let looks = 0;
    await p.ask(override(), { direct: { sleep: async () => void (++looks === 3 && QL.release(lock, held.me)) } });
    expect(looks).toBe(3);
    expect(p.onRemote('refs/heads/main')).toBe(tip);

    p.commit('b.txt');
    QL.acquire(lock, { waitMs: 0 });
    let now = Date.now();
    const r = await p.ask(override(), { now: () => now, direct: { sleep: async () => void (now += 60_000) } });
    expect(r.lines.join('\n')).toMatch(/another push .* 10 minutes/);
    expect(p.onRemote('refs/heads/main')).toBe(tip);
  }, 60_000);
});
