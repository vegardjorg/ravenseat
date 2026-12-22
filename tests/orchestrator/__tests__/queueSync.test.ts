// =============================================================
// queueSync.test.ts: `ravenseat sync` (cli/sync.mjs) end to end, against temporary repos: a bare "origin", the main
// checkout cloned from it, and a colleague's clone that moves origin/main.
//
// Locks the three acceptance criteria of GIT-SYNC-1: (1) origin ahead and main with nothing unpushed: a fast-forward,
// no merge commit; (2) origin ahead and main with an unpushed queue merge on other files: a merge commit (first parent
// the old main, second the origin tip, the orchestrator trailer), the base health reset (no current verdict, a
// `synced` history entry) and a git-sync row in the time log; (3) both changed the same file: STOP with the path,
// exit 2, main, the working tree and the base health unchanged, no merge in progress.
// The pure part (plan, trial-merge output, health reset, lines): tests/orchestrator/lib/__tests__/gitSync.test.ts.
// Never the main repo or the real queue: QUEUE_FOLDER, QUEUE_CONFIG, QUEUE_GIT point into os.tmpdir().
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv } from './fixtures/gitTemplate';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

/** spawnSync's result shape without blocking the worker (the tests run concurrently). */
function spawnAsync(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, onOut: (out: string) => void = () => {}) {
  return new Promise<{ status: number | null; out: string }>((resolve) => {
    // hermetic-env: options.env is the project's own env (setup().env)
    const child = spawn(process.execPath, [QUEUE, ...args], { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; onOut(out); });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.on('error', (e) => resolve({ status: null, out: out + String(e) }));
    child.on('close', (status) => resolve({ status, out }));
  });
}

/** origin (bare) with main at "start", the main checkout and a colleague's clone, a queue folder and a config. */
function setup() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-sync-'));
  temporary.push(folder);
  const origin = path.join(folder, 'origin.git');
  const repo = path.join(folder, 'repo');
  const other = path.join(folder, 'other');
  const gitEnv = cleanGitEnv();
  const g = (cwd: string, args: string[]) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (cwd: string, file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  };
  const commit = (cwd: string, files: Record<string, string>, message: string) => {
    for (const [f, t] of Object.entries(files)) write(cwd, f, t);
    g(cwd, ['add', '--', ...Object.keys(files)]);
    g(cwd, ['commit', '-q', '-m', message]);
    return g(cwd, ['rev-parse', 'HEAD']);
  };
  fs.mkdirSync(origin);
  g(origin, ['init', '-q', '--bare', '-b', 'main']);
  fs.mkdirSync(repo);
  g(repo, ['init', '-q', '-b', 'main']);
  commit(repo, { 'lib/a.js': 'a\n', 'shared.txt': 'one\n' }, 'start');
  g(repo, ['remote', 'add', 'origin', origin]);
  g(repo, ['push', '-q', 'origin', 'main']);
  g(repo, ['fetch', '-q', 'origin']);
  g(folder, ['clone', '-q', origin, other]);
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks: [] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', remote: 'origin' }));
  const timeLog = path.join(folder, 'times.jsonl');
  const env: NodeJS.ProcessEnv = {
    ...gitEnv,
    // commit-tree in the sync needs an identity; the test never touches the user's git config.
    GIT_AUTHOR_NAME: 'queue-test', GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
    GIT_COMMITTER_NAME: 'queue-test', GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
    QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: timeLog, QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  };
  const healthFile = path.join(folder, 'base-health.json');
  return {
    folder, repo, other, g, commit, env, healthFile, timeLog,
    tip: (cwd: string, ref = 'refs/heads/main') => g(cwd, ['rev-parse', ref]),
    /** The colleague moves origin/main (a PR merge, Dependabot). */
    colleague: (files: Record<string, string>, message: string) => {
      const sha = commit(other, files, message);
      g(other, ['push', '-q', 'origin', 'main']);
      return sha;
    },
    /** An unpushed queue merge on main (a --no-ff merge of queue/X, as ravenseat merge leaves it). */
    queueMerge: (files: Record<string, string>) => {
      g(repo, ['checkout', '-q', '-b', 'queue/X']);
      commit(repo, files, 'feat(X): work');
      g(repo, ['checkout', '-q', 'main']);
      g(repo, ['merge', '-q', '--no-ff', '-m', "Merge branch 'queue/X'", 'queue/X']);
      return g(repo, ['rev-parse', 'HEAD']);
    },
    sync: (...args: string[]) => spawnAsync(['sync', ...args], { cwd: repo, env }),
  };
}

describe.concurrent('ravenseat sync', () => {
  it('(1) origin ahead, main clean: a fast-forward, no merge commit', async () => {
    const p = setup();
    const before = p.tip(p.repo);
    const theirs = p.colleague({ 'dep.txt': 'bumped\n' }, 'chore(deps): bump');
    const r = await p.sync();
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('origin/main has 1 commit(s) not in main; main has 0 not pushed.');
    expect(r.out).toContain(`SYNCED: main fast-forwarded ${before.slice(0, 12)} -> ${theirs.slice(0, 12)}`);
    expect(p.tip(p.repo)).toBe(theirs);
    expect(fs.readFileSync(path.join(p.repo, 'dep.txt'), 'utf8')).toBe('bumped\n');
    expect(p.g(p.repo, ['status', '--porcelain', '--untracked-files=no'])).toBe('');
    // A second run has nothing to do.
    const again = await p.sync();
    expect(again.status, again.out).toBe(0);
    expect(again.out).toMatch(/nothing to sync/);
  }, 60_000);

  it('(2) origin ahead, main with an unpushed queue merge: a merge commit, the base health reset', async () => {
    const p = setup();
    const ours = p.queueMerge({ 'lib/x.js': 'x\n' });
    const theirs = p.colleague({ 'dep.txt': 'bumped\n' }, 'chore(deps): bump');
    const green = { tip: ours, branch: 'main', status: 'green', at: '2026-12-14T09:00:00.000Z', commands: ['node check.js'] };
    fs.writeFileSync(p.healthFile, JSON.stringify({ current: green, history: [green] }));
    // The dry run reports and changes nothing.
    const dry = await p.sync('--dry-run');
    expect(dry.status, dry.out).toBe(0);
    expect(dry.out).toMatch(/DRY RUN: the trial merge is clean/);
    expect(p.tip(p.repo)).toBe(ours);
    const r = await p.sync();
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('origin/main has 1 commit(s) not in main; main has 2 not pushed.');
    expect(r.out).toMatch(/SYNCED: merged origin\/main \(1 commit\(s\)\) into main/);
    const tip = p.tip(p.repo);
    expect(p.g(p.repo, ['rev-parse', `${tip}^1`, `${tip}^2`]).split(/\r?\n/)).toEqual([ours, theirs]);
    expect(p.g(p.repo, ['log', '-1', '--format=%B', tip])).toMatch(/^Queue: orchestrator$/m);
    expect(fs.readFileSync(path.join(p.repo, 'dep.txt'), 'utf8')).toBe('bumped\n');
    expect(fs.readFileSync(path.join(p.repo, 'lib/x.js'), 'utf8')).toBe('x\n');
    // The base health: the old green no longer describes the base, so no current verdict; the history says why.
    const health = JSON.parse(fs.readFileSync(p.healthFile, 'utf8'));
    expect(health.current).toBeNull();
    expect(health.history.at(-1)).toMatchObject({ tip, status: 'synced', synced_from: ours, mode: 'merge', was: { status: 'green' } });
    expect(r.out).toMatch(/BASE: health reset/);
    const rows = fs.readFileSync(p.timeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.filter((x) => x.event === 'git-sync').at(-1)).toMatchObject({ mode: 'merge', from: ours, to: tip, behind: 1, ahead: 2 });
  }, 60_000);

  it('(3) a conflict: STOP with the paths, exit 2, main and the base health unchanged', async () => {
    const p = setup();
    const ours = p.queueMerge({ 'shared.txt': 'ours\n' });
    p.colleague({ 'shared.txt': 'theirs\n' }, 'edit shared');
    const red = { tip: ours, branch: 'main', status: 'red', at: '2026-12-14T09:00:00.000Z', fix_task: 'X-BASE1' };
    const healthBefore = JSON.stringify({ current: red, history: [red] });
    fs.writeFileSync(p.healthFile, healthBefore);
    const r = await p.sync();
    expect(r.status, r.out).toBe(2);
    expect(r.out).toMatch(/STOP: merging origin\/main into main has conflicts in 1 path/);
    expect(r.out).toContain('  shared.txt');
    expect(r.out).toContain(`main is unchanged at ${ours.slice(0, 12)}`);
    expect(p.tip(p.repo)).toBe(ours);
    expect(fs.readFileSync(path.join(p.repo, 'shared.txt'), 'utf8')).toBe('ours\n');
    expect(p.g(p.repo, ['status', '--porcelain', '--untracked-files=no'])).toBe('');
    expect(fs.existsSync(path.join(p.repo, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(fs.readFileSync(p.healthFile, 'utf8')).toBe(healthBefore);
  }, 60_000);

  // KS-S7-REST-1 (GIT-SYNC-1 review L2): the fetch runs --quiet, so the rewritten-remote line must still be told apart
  // from any other fetch failure, and nothing may follow the rewritten history.
  it('(4) a force-pushed origin/main: STOP with the rewritten line, exit 1, main and origin/main unchanged', async () => {
    const p = setup();
    p.colleague({ 'dep.txt': 'bumped\n' }, 'chore(deps): bump');
    // main has seen that tip once (the last fetch), so the remote-tracking ref points at it.
    p.g(p.repo, ['fetch', '-q', 'origin']);
    const fetched = p.tip(p.repo, 'refs/remotes/origin/main');
    const mainBefore = p.tip(p.repo);
    // The colleague rewrites it: the commit replaced, pushed with force.
    p.g(p.other, ['commit', '-q', '--amend', '-m', 'chore(deps): bump (rewritten)']);
    p.g(p.other, ['push', '-q', '--force', 'origin', 'main']);
    const r = await p.sync();
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/origin\/main was rewritten on origin \(not a fast-forward of the last fetched tip\)/);
    expect(r.out).toContain('sync never follows rewritten history');
    expect(r.out).not.toMatch(/SYNCED/);
    expect(p.tip(p.repo)).toBe(mainBefore);
    expect(p.tip(p.repo, 'refs/remotes/origin/main')).toBe(fetched);
    expect(fs.existsSync(p.timeLog) ? fs.readFileSync(p.timeLog, 'utf8') : '').not.toContain('git-sync');
  }, 60_000);
});

// SYNC-BATCH-LOCK-1 (review 18.12 H7; review M1): the real `sync --auto` against real lock files in the data folder, so a
// wrong lock name or folder, or a merge lock of its own read as someone else's (selfPid), shows here.
describe.concurrent('ravenseat sync --auto and the merge family', () => {
  // The writer merge --batch itself uses, so the file name and format are the real ones; this process is the live holder.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const BM = require('../../../plugin/scripts/orchestrator/lib/batchMerge.js');

  it('(5) a batch gating (a live batch-run.lock): no fetch, no SYNC line, main unchanged, no throttle time kept', async () => {
    const p = setup();
    const before = p.tip(p.repo);
    const fetchedBefore = p.tip(p.repo, 'refs/remotes/origin/main');
    p.colleague({ 'dep.txt': 'bumped\n' }, 'chore(deps): bump');
    expect(BM.takeAutoLock(p.folder, { name: BM.BATCH_RUN_LOCK, key: 'T-1 T-2' })).toMatchObject({ ok: true });
    const r = await p.sync('--auto');
    expect(r.status, r.out).toBe(0);
    // A hand-run --auto says the one line (owner 18.12: a manual sync during a batch says one line); never a SYNC line.
    expect(r.out.trim()).toBe('A merge is under way: main was not changed; the pulse tries again (or ravenseat sync waits for it).');
    expect(r.out).not.toMatch(/SYNC/);
    expect(p.tip(p.repo)).toBe(before);
    expect(p.tip(p.repo, 'refs/remotes/origin/main')).toBe(fetchedBefore); // no fetch ran
    expect(fs.existsSync(path.join(p.folder, 'git-sync-auto.json'))).toBe(false);
    expect(fs.existsSync(p.timeLog) ? fs.readFileSync(p.timeLog, 'utf8') : '').not.toContain('git-sync');
  }, 60_000);

  it('(6) nothing busy: synced under its own merge lock (not read as a merge in the way), the throttle time kept', async () => {
    const p = setup();
    const before = p.tip(p.repo);
    const theirs = p.colleague({ 'dep.txt': 'bumped\n' }, 'chore(deps): bump');
    const r = await p.sync('--auto');
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`SYNCED (auto): main fast-forwarded ${before.slice(0, 12)} -> ${theirs.slice(0, 12)}`);
    expect(p.tip(p.repo)).toBe(theirs);
    const kept = JSON.parse(fs.readFileSync(path.join(p.folder, 'git-sync-auto.json'), 'utf8'));
    expect(kept).toMatchObject({ state: 'synced' });
    expect(Number.isFinite(Date.parse(kept.fetched_at))).toBe(true);
  }, 60_000);

  it('(7) the real fetch runs without a prompt, whatever the environment says', async () => {
    const p = setup();
    p.colleague({ 'dep.txt': 'bumped\n' }, 'chore(deps): bump');
    // The remote side of the fetch is a child of git, so it sees the environment sync gave git.
    const seen = path.join(p.folder, 'seen-env.txt').split(path.sep).join('/');
    const script = path.join(p.folder, 'upload-pack.sh').split(path.sep).join('/');
    fs.writeFileSync(script, `printf '%s %s' "$GIT_TERMINAL_PROMPT" "$GCM_INTERACTIVE" > "${seen}"\nexec git upload-pack "$@"\n`);
    p.g(p.repo, ['config', 'remote.origin.uploadpack', `sh "${script}"`]);
    p.env.GIT_TERMINAL_PROMPT = '1';
    p.env.GCM_INTERACTIVE = 'always';
    const r = await p.sync('--auto');
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('SYNCED (auto)');
    expect(fs.readFileSync(seen, 'utf8')).toBe('0 never');
  }, 60_000);

  it('(8) the automatic batch lock, another process\'s merge lock and a cut-off merge each stop sync --auto', async () => {
    const p = setup();
    const before = p.tip(p.repo);
    p.colleague({ 'dep.txt': 'bumped\n' }, 'chore(deps): bump');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ML = require('../../../plugin/scripts/orchestrator/lib/mergeLock.js');
    const busy = async (what: string) => {
      const r = await p.sync('--auto');
      expect(r.out.trim(), what).toMatch(/^A merge is under way: main was not changed/);
      expect(p.tip(p.repo), what).toBe(before);
    };
    expect(BM.takeAutoLock(p.folder, { key: 'T-1' })).toMatchObject({ ok: true });
    await busy('auto-batch.lock');
    BM.releaseAutoLock(p.folder);
    const held = ML.acquire(p.folder, { task: 'T-1' });
    expect(held.ok).toBe(true);
    await busy('.mergeLock');
    ML.release(p.folder, held.lock);
    const state = path.join(p.folder, 'merge-state-T-1.json');
    fs.writeFileSync(state, '{}');
    await busy('merge-state-T-1.json');
    fs.rmSync(state);
    // The control: nothing left, so it syncs.
    expect((await p.sync('--auto')).out).toContain('SYNCED (auto)');
  }, 60_000);

  it('(9) a manual sync during a batch says WAIT once, changes nothing, and goes on when the batch lock is gone', async () => {
    const p = setup();
    const before = p.tip(p.repo);
    const theirs = p.colleague({ 'dep.txt': 'bumped\n' }, 'chore(deps): bump');
    expect(BM.takeAutoLock(p.folder, { name: BM.BATCH_RUN_LOCK, key: 'T-1 T-2' })).toMatchObject({ ok: true });
    let atWait: string | null = null;
    const r = await spawnAsync(['sync'], { cwd: p.repo, env: p.env }, (out) => {
      if (atWait !== null || !out.includes('WAIT: ')) return;
      atWait = p.tip(p.repo);
      BM.releaseAutoLock(p.folder, { name: BM.BATCH_RUN_LOCK });
    });
    expect(r.status, r.out).toBe(0);
    expect(atWait).toBe(before);
    expect(r.out.match(/^WAIT: a batch merge is running \(batch-run\.lock\)/gm)).toHaveLength(1);
    expect(r.out.indexOf('WAIT: ')).toBeLessThan(r.out.indexOf('SYNCED: '));
    expect(p.tip(p.repo)).toBe(theirs);
  }, 60_000);
});
