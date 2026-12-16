// =============================================================
// pushGuardBatchSource.test.ts: the push guard's tracking deny and secret check on a push from a source to a branch
// with no local ref (HF2-PUSH A1, confirmed live 16.12).
//
// Locks: `git push origin <sha>:refs/heads/batch/<day>-<n>` (and the proofStep form `main:refs/heads/batch/...`) is
// checked on the commits the source has and the remote lacks, so it is no longer denied with "could not read" and,
// with push.ciProof on, gets no push-branch question; a private path in those commits still denies; a source git cannot
// read still denies; a push to another remote keeps the whole-history check; the secret check reads the source too.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { seedQueue } from './helpers/seedQueue';

const HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const AWS = ['AK', 'IA', 'QX7TFAKE', 'KEY4PUSH'].join('');
const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

/**
 * A repo with origin/main at c1 (holding secret/old.txt, already on the remote), main at c2 (one new clean file) and a
 * loose commit c3 on c2 that adds secret/new.txt. Built with git plumbing; no remote is ever contacted.
 */
function setup(push: Record<string, unknown>, secretScan: Record<string, unknown> = { enabled: false }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-batchsrc-'));
  temporary.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[], input?: string) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', input }).trim();
  g(['init', '-q', '-b', 'main']);
  const blob = (text: string) => g(['hash-object', '-w', '--stdin'], text);
  const x = blob('x\n');
  const secretOld = g(['mktree'], `100644 blob ${x}\told.txt\n`);
  const c1 = g(['commit-tree', g(['mktree'], `100644 blob ${x}\ta.txt\n040000 tree ${secretOld}\tsecret\n`), '-m', 'one']);
  const t2 = g(['mktree'], `100644 blob ${x}\ta.txt\n100644 blob ${blob(`key = "${AWS}"\n`)}\tb.txt\n040000 tree ${secretOld}\tsecret\n`);
  const c2 = g(['commit-tree', t2, '-p', c1, '-m', 'two']);
  const secretNew = g(['mktree'], `100644 blob ${x}\tnew.txt\n100644 blob ${x}\told.txt\n`);
  const c3 = g(['commit-tree', g(['mktree'], `100644 blob ${x}\ta.txt\n040000 tree ${secretNew}\tsecret\n`), '-p', c2, '-m', 'three']);
  g(['update-ref', 'refs/heads/main', c2]);
  g(['update-ref', 'refs/remotes/origin/main', c1]);
  g(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ baseBranch: 'main', privatePaths: ['secret/'], secretScan, push: { controlsWarning: false, minTasks: 0, ...push } }),
  );
  const env = { ...process.env, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_SECRET_SCANNER: 'builtin' };
  const run = (command: string) => {
    const r = spawnSync(process.execPath, [HOOK], {
      cwd: repo,
      env,
      encoding: 'utf8',
      input: JSON.stringify({ tool_input: { command }, cwd: repo }),
      timeout: 60_000,
    });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput ?? null : null;
  };
  return { c2, c3, run };
}

const PROOF = { ciProof: true, ciProofWorkflows: ['CI'] };

describe('push guard: a push from a source to a new batch/ branch (HF2-PUSH A1)', () => {
  it('passes a sha source and the proofStep form with the CI proof on; a private path in the new commits still denies', () => {
    const r = setup(PROOF);
    // c2 adds only b.txt; secret/old.txt is already on origin/main, so nothing private leaves.
    expect(r.run(`git push origin ${r.c2}:refs/heads/batch/2026-12-16-1`)?.permissionDecision ?? null).toBeNull();
    expect(r.run('git push origin main:refs/heads/batch/2026-12-16-1')?.permissionDecision ?? null).toBeNull();
    const deny = r.run(`git push origin ${r.c3}:refs/heads/batch/2026-12-16-2`);
    expect(deny?.permissionDecision).toBe('deny');
    expect(deny?.permissionDecisionReason).toMatch(/secret\/new\.txt/);
    expect(deny?.permissionDecisionReason).not.toMatch(/secret\/old\.txt/);
  }, 90_000);

  it('a source git cannot read is denied; another remote keeps the whole-history check', () => {
    const r = setup(PROOF);
    const missing = r.run(`git push origin ${'0123456789abcdef'.repeat(3).slice(0, 40)}:refs/heads/batch/2026-12-16-1`);
    expect(missing?.permissionDecision).toBe('deny');
    expect(missing?.permissionDecisionReason).toMatch(/could not read/);
    const other = r.run(`git push other ${r.c2}:refs/heads/batch/2026-12-16-1`);
    expect(other?.permissionDecision).toBe('deny');
    expect(other?.permissionDecisionReason).toMatch(/secret\/old\.txt/);
  }, 90_000);

  it('without the CI proof the batch push asks (push-branch); the secret check reads the source', () => {
    const r = setup({}, { enabled: true });
    const out = r.run(`git push origin ${r.c2}:refs/heads/batch/2026-12-16-1`);
    expect(out?.permissionDecision).toBe('ask');
    expect(out?.permissionDecisionReason).toMatch(/not the base branch/);
    // c2 adds b.txt with a key: the secret question names it (never the value).
    expect(out?.permissionDecisionReason).toMatch(/b\.txt:1 \(aws-access-key\)/);
    expect(out?.permissionDecisionReason).not.toContain(AWS);
  }, 90_000);
});
