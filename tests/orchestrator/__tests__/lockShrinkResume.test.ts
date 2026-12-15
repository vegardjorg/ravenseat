// =============================================================
// lockShrinkResume.test.ts: LOCK-SHRINK-1 end to end, against temporary git repos (never the main repo or the real queue).
//
// (1) The default branch diff reader (lib/logic/conflicts.js gitDiffReader) on a real repo: a review task owning 3
//     files whose branch changed 2 holds those 2; after the branch is merged into main it holds none; the heads are read
//     from the ref files (also packed-refs), and `git diff` runs once per (base head, branch head) pair.
//     CLAIM-SSOT-1: with its branch deleted after the merge (merge_commit in main) it holds none, else its whole list.
// (2) `ravenseat resume <id>` of a shrunk review task refuses with exit 1 when another active task owns one of its full
//     owned_files (it claims the full list again with a conflict check).
// REMINDER: the change that wires the claim check into cli/run.mjs cmdResume (the LOCK-SHRINK-1 WIRE line) sets
// RESUME_OPEN to null here in the same commit; that turns the assert in (2) on. While the gap is open the case says so
// on the console and returns, so it never fails.
// =============================================================
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;

const RESUME_OPEN: string | null = null;

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

/** The parent's env without GIT_* (the fixture's git must not read the parent's repo or index). */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  return env;
}

/** A temporary repo on `base` with a.txt, b.txt, c.txt, and branch queue/R that changed `changed`. */
function repoWith(base: string, changed: string[]) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lockshrink-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv() }).trim();
  g('init', '-q', '-b', base);
  for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(repo, f), `${f}\n`);
  g('add', '--', 'a.txt', 'b.txt', 'c.txt');
  g('commit', '-q', '-m', 'start');
  g('switch', '-q', '-c', 'queue/R');
  for (const f of changed) fs.writeFileSync(path.join(repo, f), `${f} from R\n`);
  g('add', '--', ...changed);
  g('commit', '-q', '-m', 'feat: R');
  g('switch', '-q', base);
  return { folder, repo, g };
}

const reviewTask = (owned: string[]) => ({
  id: 'R',
  title: 'Task R',
  domain: 'd-R',
  class: 'K',
  status: 'review',
  mission: 'The mission for R.',
  value: 5,
  content_min: 30,
  depends_on: [],
  waiting_on: [],
  owned_files: owned,
  project: 'app',
  started: '2026-01-01T00:00:00.000Z',
  delivered: '2026-01-01T02:00:00.000Z',
  branch: 'queue/R',
  attempts: [{ id: 'a1', state: 'ended', reserved: '2026-01-01T00:00:00.000Z', outcome: 'delivered' }],
});

describe('the default branch diff reader on a real repo (LOCK-SHRINK-1)', () => {
  const savedGit = process.env.QUEUE_GIT;
  const savedOff = process.env.RAVENSEAT_CLAIM_SHRINK;
  afterEach(() => {
    if (savedGit === undefined) delete process.env.QUEUE_GIT;
    else process.env.QUEUE_GIT = savedGit;
    if (savedOff === undefined) delete process.env.RAVENSEAT_CLAIM_SHRINK;
    else process.env.RAVENSEAT_CLAIM_SHRINK = savedOff;
    C.setClaimDiffReader(null);
  });

  it('holds the 2 changed files of 3, one git diff per head pair, and none after the branch is merged', () => {
    // The base branch is the config's (this repo: main), so the temporary repo uses it too.
    const { repo, g } = repoWith('main', ['a.txt', 'b.txt']);
    process.env.QUEUE_GIT = repo;
    delete process.env.RAVENSEAT_CLAIM_SHRINK;
    C.setClaimDiffReader(null);
    const r = reviewTask(['a.txt', 'b.txt', 'c.txt']);
    const t0 = Date.now();
    expect([...C.claimOf(r, t0)].sort()).toEqual(['a.txt', 'b.txt']);
    expect(C.claimDiffRuns()).toBe(1);
    // A poll later: the refs are read again, the pair is the same, so no new git diff.
    for (let i = 1; i <= 5; i++) C.claimOf(r, t0 + i * 3000);
    const w = { ...reviewTask(['c.txt']), id: 'W', status: 'waiting', branch: 'queue/W', attempts: [] };
    expect(C.conflictPart(w, r)).toBeNull();
    expect(C.claimDiffRuns()).toBe(1);
    // Merged: the merge base is the branch tip, so nothing is left and the task holds no file.
    g('merge', '-q', '--no-ff', '--no-edit', 'queue/R');
    expect(C.claimOf(r, t0 + 30_000)).toEqual([]);
    expect(C.claimDiffRuns()).toBe(2);
    // Packed refs read the same (git gc packs them); the pair is unchanged, so still no new diff.
    g('pack-refs', '--all');
    expect(C.claimOf(r, t0 + 40_000)).toEqual([]);
    expect(C.claimDiffRuns()).toBe(2);
  });

  it('fails closed: a missing branch keeps the full claim and starts no git', () => {
    const { repo } = repoWith('main', ['a.txt']);
    process.env.QUEUE_GIT = repo;
    C.setClaimDiffReader(null);
    const r = { ...reviewTask(['a.txt', 'b.txt']), branch: 'queue/NOT-THERE' };
    expect(C.claimOf(r, Date.now())).toEqual(['a.txt', 'b.txt']);
    expect(C.claimDiffRuns()).toBe(0);
  });

  // CLAIM-SSOT-1 (gitMergedReader): SETTINGS-CUT-B's branch was deleted after its merge and it held all 89 files again.
  it('a merged task whose branch is gone holds none; not merged, no merge_commit or an unknown commit: the full list', () => {
    const { repo, g } = repoWith('main', ['a.txt']);
    process.env.QUEUE_GIT = repo;
    delete process.env.RAVENSEAT_CLAIM_SHRINK;
    const owned = ['a.txt', 'b.txt'];
    const tip = g('rev-parse', 'queue/R');
    // Deleted before any merge: the commit is not in main, so the task holds its whole list.
    g('branch', '-q', '-D', 'queue/R');
    C.setClaimDiffReader(null);
    expect(C.claimOf({ ...reviewTask(owned), merge_commit: tip }, Date.now())).toEqual(owned);
    // Merged into main, the branch gone: it holds none.
    g('merge', '-q', '--no-ff', '--no-edit', tip);
    const mergeCommit = g('rev-parse', 'HEAD');
    C.setClaimDiffReader(null);
    expect(C.claimOf({ ...reviewTask(owned), merge_commit: mergeCommit }, Date.now())).toEqual([]);
    expect(C.effectiveClaims({ ...reviewTask(owned), merge_commit: mergeCommit })).toEqual([]);
    // No merge_commit: nothing says it was merged. A commit git does not know: a git error. Both fail closed.
    expect(C.claimOf(reviewTask(owned), Date.now())).toEqual(owned);
    expect(C.claimOf({ ...reviewTask(owned), merge_commit: 'f'.repeat(40) }, Date.now())).toEqual(owned);
  });

  it('RAVENSEAT_CLAIM_SHRINK=off keeps the old rule (full claim)', () => {
    const { repo } = repoWith('main', ['a.txt']);
    process.env.QUEUE_GIT = repo;
    process.env.RAVENSEAT_CLAIM_SHRINK = 'off';
    C.setClaimDiffReader(null);
    expect(C.claimOf(reviewTask(['a.txt', 'b.txt']), Date.now())).toEqual(['a.txt', 'b.txt']);
    expect(C.claimDiffRuns()).toBe(0);
  });
});

describe('ravenseat resume claims the full list again with a conflict check (LOCK-SHRINK-1)', () => {
  it('resume of a shrunk review task refuses with exit 1 when another active task owns one of its full owned_files', () => {
    const { folder, repo } = repoWith('develop', ['a.txt']);
    const other = {
      ...reviewTask(['b.txt']),
      id: 'O',
      title: 'Task O',
      domain: 'd-O',
      status: 'running',
      branch: 'queue/O',
      attempts: [],
    };
    const noProject = ({ project: _p, ...t }: Record<string, any>) => t;
    const { file: queueFile } = seedQueue(folder, { tasks: [noProject(reviewTask(['a.txt', 'b.txt'])), noProject(other)] });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop' }));
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      QUEUE_LOAD: 'free=100,cpu=5',
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    delete env.RAVENSEAT_CLAIM_SHRINK;
    const before = fs.readFileSync(queueFile, 'utf8');
    const scratch = path.join(folder, 'scratch');
    const r = spawnSync(process.execPath, [QUEUE, 'resume', 'R', '--reason', 'fix', '--scratchpad', scratch], {
      encoding: 'utf8',
      env,
      cwd: folder,
      timeout: 60_000,
    });
    const refused = r.status === 1 && /R: cannot resume: file b\.txt is owned by O/.test(r.stderr ?? '');
    if (RESUME_OPEN) {
      // Open gap: say what happened; once it refuses, the WIRE line is in and RESUME_OPEN must be set to null.
      console.info(
        refused
          ? `${RESUME_OPEN}: resume refuses now; set RESUME_OPEN to null so this case guards cmdResume`
          : `${RESUME_OPEN} (exit ${r.status})`,
      );
      return;
    }
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(1);
    expect(r.stderr).toMatch(/R: cannot resume: file b\.txt is owned by O/);
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(before);
  });
});
