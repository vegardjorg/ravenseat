// lib/gitHead.js (AUD-B3-7, audit bolk 3 C1): the branch from the HEAD file, as `git rev-parse --abbrev-ref HEAD`
// prints it, without a git spawn; undefined (ask git) for every case the reader is not sure of. Hand-made .git folders
// in a temp folder, no git process.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { headBranch } from '../../../../plugin/scripts/orchestrator/lib/gitHead.js';

const SHA = 'a'.repeat(40);
const roots: string[] = [];
const noEnv = {};

/** A repository folder with a .git folder: HEAD text, loose refs and packed-refs lines. */
function repo({ head, loose = [], packed = [] }: { head: string; loose?: string[]; packed?: string[] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'githead-'));
  roots.push(root);
  const git = path.join(root, '.git');
  fs.mkdirSync(path.join(git, 'refs', 'heads'), { recursive: true });
  fs.mkdirSync(path.join(git, 'objects'), { recursive: true });
  fs.writeFileSync(path.join(git, 'HEAD'), `${head}\n`);
  for (const ref of loose) {
    fs.mkdirSync(path.dirname(path.join(git, ref)), { recursive: true });
    fs.writeFileSync(path.join(git, ref), `${SHA}\n`);
  }
  if (packed.length) fs.writeFileSync(path.join(git, 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted\n${packed.map((r) => `${SHA} ${r}`).join('\n')}\n`);
  return root;
}

afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

describe('headBranch', () => {
  it('a branch with a loose or a packed ref at the repo root: its short name; a subfolder: undefined (no walk up)', () => {
    const r = repo({ head: 'ref: refs/heads/queue/X-1', loose: ['refs/heads/queue/X-1'] });
    expect(headBranch(r, noEnv)).toBe('queue/X-1');
    fs.mkdirSync(path.join(r, 'src', 'a'), { recursive: true });
    expect(headBranch(path.join(r, 'src', 'a'), noEnv)).toBeUndefined();
    expect(headBranch(repo({ head: 'ref: refs/heads/main', packed: ['refs/heads/main'] }), noEnv)).toBe('main');
  });

  it('a detached HEAD: HEAD; an unborn branch: null (git rev-parse fails there)', () => {
    expect(headBranch(repo({ head: SHA }), noEnv)).toBe('HEAD');
    expect(headBranch(repo({ head: 'ref: refs/heads/main' }), noEnv)).toBeNull();
  });

  it('a linked worktree (.git file, commondir): HEAD from its own folder, refs from the common one', () => {
    const main = repo({ head: 'ref: refs/heads/main', loose: ['refs/heads/main', 'refs/heads/queue/T'] });
    const wtGit = path.join(main, '.git', 'worktrees', 't');
    fs.mkdirSync(wtGit, { recursive: true });
    fs.writeFileSync(path.join(wtGit, 'HEAD'), 'ref: refs/heads/queue/T\n');
    fs.writeFileSync(path.join(wtGit, 'commondir'), '../..\n');
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'githead-wt-'));
    roots.push(wt);
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${wtGit}\n`);
    expect(headBranch(wt, noEnv)).toBe('queue/T');
  });

  // Fix round 1 (security review M): git skips a .git that is no valid git dir and goes to the parent; the reader must
  // never answer from such a folder (a planted sub/.git with a track branch in HEAD), it asks git instead.
  it('a planted sub/.git without objects/ (or refs/): undefined, so git decides', () => {
    const r = repo({ head: 'ref: refs/heads/main', loose: ['refs/heads/main'] });
    const sub = path.join(r, 'sub');
    fs.mkdirSync(path.join(sub, '.git', 'refs', 'heads', 'queue'), { recursive: true });
    fs.writeFileSync(path.join(sub, '.git', 'HEAD'), 'ref: refs/heads/queue/X\n');
    fs.writeFileSync(path.join(sub, '.git', 'refs', 'heads', 'queue', 'X'), `${SHA}\n`);
    expect(headBranch(sub, noEnv)).toBeUndefined();
    fs.mkdirSync(path.join(sub, '.git', 'objects'));
    fs.rmSync(path.join(sub, '.git', 'refs'), { recursive: true });
    expect(headBranch(sub, noEnv)).toBeUndefined();
    expect(headBranch(r, noEnv)).toBe('main');
  });

  // Fix round 2 (security review, owner decision option A): git also takes a folder as a bare repository (HEAD,
  // objects/, refs/); a planted bare repo as cwd, even next to a .git, must not answer from the .git.
  it('cwd that is a planted bare repo (also with a .git beside): undefined', () => {
    const r = repo({ head: 'ref: refs/heads/main', loose: ['refs/heads/main'] });
    const bare = path.join(r, 'sub');
    fs.mkdirSync(path.join(bare, 'objects'), { recursive: true });
    fs.mkdirSync(path.join(bare, 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(bare, 'HEAD'), 'ref: refs/heads/other\n');
    expect(headBranch(bare, noEnv)).toBeUndefined();
    fs.writeFileSync(path.join(r, 'HEAD'), 'ref: refs/heads/other\n');
    fs.mkdirSync(path.join(r, 'objects'));
    fs.mkdirSync(path.join(r, 'refs'));
    expect(headBranch(r, noEnv)).toBeUndefined();
  });

  it('a .git file whose gitdir line is not the only first line: undefined', () => {
    const main = repo({ head: 'ref: refs/heads/main', loose: ['refs/heads/main'] });
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'githead-wt2-'));
    roots.push(wt);
    fs.writeFileSync(path.join(wt, '.git'), `# note\ngitdir: ${path.join(main, '.git')}\n`);
    expect(headBranch(wt, noEnv)).toBeUndefined();
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git')}\nextra\n`);
    expect(headBranch(wt, noEnv)).toBeUndefined();
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git')}\n`);
    expect(headBranch(wt, noEnv)).toBe('main');
  });

  it('a short name another ref also has (a tag, a remote, refs/<name>): undefined, git prints the longer name', () => {
    expect(headBranch(repo({ head: 'ref: refs/heads/v1', loose: ['refs/heads/v1', 'refs/tags/v1'] }), noEnv)).toBeUndefined();
    expect(headBranch(repo({ head: 'ref: refs/heads/v1', loose: ['refs/heads/v1'], packed: ['refs/tags/v1'] }), noEnv)).toBeUndefined();
    expect(headBranch(repo({ head: 'ref: refs/heads/up', loose: ['refs/heads/up', 'refs/remotes/up/HEAD'] }), noEnv)).toBeUndefined();
  });

  it('not sure: a missing folder, a git variable set, a reftable store or a HEAD that is no branch', () => {
    expect(headBranch(path.join(os.tmpdir(), `githead-missing-${process.pid}`, 'x'), noEnv)).toBeUndefined();
    const r = repo({ head: 'ref: refs/heads/main', loose: ['refs/heads/main'] });
    expect(headBranch(r, { GIT_DIR: path.join(r, '.git') })).toBeUndefined();
    expect(headBranch(repo({ head: 'ref: refs/remotes/origin/main' }), noEnv)).toBeUndefined();
    const t = repo({ head: 'ref: refs/heads/main', loose: ['refs/heads/main'] });
    fs.mkdirSync(path.join(t, '.git', 'reftable'));
    expect(headBranch(t, noEnv)).toBeUndefined();
  });
});
