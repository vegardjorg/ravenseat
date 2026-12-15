// =============================================================
// claimSsotFlow.test.ts: CLAIM-SSOT-1 against a temporary git repo (never the main repo or the real queue).
// The default readers (lib/logic/conflicts.js gitDiffReader, gitMergedReader): a review task whose branch was merged
// into the base and then deleted holds no file (before: the diff read null and it held its whole list, SETTINGS-CUT-B
// held 89 files); a deleted branch whose merge_commit is not in the base, or a task with no merge_commit, still holds
// its whole list (fail closed).
// Starts git processes, so it lives here and not in the pure unit file (tests/orchestrator/lib/__tests__/claimSsot.test.ts).
// =============================================================
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;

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

/** A repo on main with a.txt and b.txt; queue/M changes a.txt. */
function repo() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-claimssot-'));
  temporary.push(folder);
  const dir = path.join(folder, 'repo');
  fs.mkdirSync(dir);
  const g = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv() }).trim();
  g('init', '-q', '-b', 'main');
  for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(dir, f), `${f}\n`);
  g('add', '--', 'a.txt', 'b.txt');
  g('commit', '-q', '-m', 'start');
  g('switch', '-q', '-c', 'queue/M');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a from M\n');
  g('add', '--', 'a.txt');
  g('commit', '-q', '-m', 'feat: M');
  g('switch', '-q', 'main');
  return { dir, g };
}

const reviewTask = (extra: Record<string, unknown> = {}) => ({
  id: 'M',
  title: 'Task M',
  class: 'K',
  status: 'review',
  owned_files: ['a.txt', 'b.txt'],
  branch: 'queue/M',
  delivered: '2026-01-01T02:00:00.000Z',
  attempts: [{ id: 'a1', state: 'ended', reserved: '2026-01-01T00:00:00.000Z', outcome: 'delivered' }],
  ...extra,
});

describe('a merged task whose branch is gone holds no files (CLAIM-SSOT-1, real git)', () => {
  const savedGit = process.env.QUEUE_GIT;
  const savedOff = process.env.RAVENSEAT_CLAIM_SHRINK;
  afterEach(() => {
    if (savedGit === undefined) delete process.env.QUEUE_GIT;
    else process.env.QUEUE_GIT = savedGit;
    if (savedOff === undefined) delete process.env.RAVENSEAT_CLAIM_SHRINK;
    else process.env.RAVENSEAT_CLAIM_SHRINK = savedOff;
    C.setClaimDiffReader(null);
    C.setMergedReader(null);
  });

  it('merged into main and the branch deleted: holds []; not merged and deleted: the full list', () => {
    const { dir, g } = repo();
    process.env.QUEUE_GIT = dir;
    delete process.env.RAVENSEAT_CLAIM_SHRINK;
    const tip = g('rev-parse', 'queue/M');
    // Deleted before any merge: the commit is not in main, so the task holds its whole list.
    g('branch', '-q', '-D', 'queue/M');
    C.setClaimDiffReader(null);
    C.setMergedReader(null);
    expect(C.claimOf(reviewTask({ merge_commit: tip }), Date.now())).toEqual(['a.txt', 'b.txt']);
    // Merged into main (the merge commit recorded), then the branch is gone: it holds none.
    g('merge', '-q', '--no-ff', '--no-edit', tip);
    const mergeCommit = g('rev-parse', 'HEAD');
    C.setClaimDiffReader(null);
    C.setMergedReader(null);
    expect(C.claimOf(reviewTask({ merge_commit: mergeCommit }), Date.now())).toEqual([]);
    expect(C.effectiveClaims(reviewTask({ merge_commit: mergeCommit }))).toEqual([]);
    // No merge_commit on the task: the full list (nothing says it was merged).
    expect(C.claimOf(reviewTask(), Date.now())).toEqual(['a.txt', 'b.txt']);
    // A merge_commit git does not know (a real git error): the full list.
    C.setMergedReader(null);
    expect(C.claimOf(reviewTask({ merge_commit: 'f'.repeat(40) }), Date.now() + 10_000)).toEqual(['a.txt', 'b.txt']);
  });
});
