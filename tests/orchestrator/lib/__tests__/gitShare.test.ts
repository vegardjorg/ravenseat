// =============================================================
// gitShare.test.ts: one git answer per question in a command (GIT-SHARE-1), the rule in cli/tracks.mjs shareGit.
//
// Why: pulse-check and show asked for the same worktree list and the same last commit several times in one command, and
// every ask is a new process. An answer is shared only while the ref files it came from are unchanged. Tested here with
// a counting runner and ref files written by hand; real git and the two commands are in queueNoAgent.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shareGit } from '../../../../plugin/scripts/orchestrator/cli/tracks.mjs';

type Git = (args: string[]) => string | null;

const LIST = ['worktree', 'list', '--porcelain'];
const lastCommit = (branch: string) => ['log', '-1', '--format=%ct', `refs/heads/${branch}`, '--'];
const SHA = (c: string) => `${c.repeat(40)}\n`;
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

/** The ref files of a repo with main and queue/A, and one linked worktree on queue/A. */
function refFiles() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gitshare-'));
  temporary.push(folder);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), text);
  };
  write('repo/.git/HEAD', 'ref: refs/heads/main\n');
  write('repo/.git/refs/heads/main', SHA('a'));
  write('repo/.git/refs/heads/queue/A', SHA('a'));
  write('repo/.git/worktrees/wt-A/HEAD', 'ref: refs/heads/queue/A\n');
  write('repo/.git/worktrees/wt-A/gitdir', `${path.join(folder, 'wt-A', '.git')}\n`);
  write('repo/.git/worktrees/wt-A/commondir', '../..\n');
  write('wt-A/.git', `gitdir: ${path.join(folder, 'repo', '.git', 'worktrees', 'wt-A')}\n`);
  return { folder, repo: path.join(folder, 'repo'), wt: path.join(folder, 'wt-A'), write };
}

/** A runner that numbers its answers, so a shared one is told from a new one; `fail` gives null as makeGit does. */
function counter() {
  const state = { calls: 0, fail: false };
  const git: Git = () => {
    state.calls += 1;
    return state.fail ? null : `answer ${state.calls}`;
  };
  return { state, git };
}

describe('shareGit', () => {
  it('asks once for the worktree list and once per branch, also from a linked worktree', () => {
    const { repo, wt, write } = refFiles();
    write('repo/.git/refs/heads/queue/B', SHA('b'));
    for (const root of [repo, wt]) {
      const { state, git } = counter();
      const ask = shareGit(git, root) as Git;
      for (let i = 0; i < 3; i++) {
        expect(ask(LIST)).toBe('answer 1');
        expect(ask(lastCommit('queue/A'))).toBe('answer 2');
        expect(ask(lastCommit('queue/B'))).toBe('answer 3');
      }
      expect(state.calls).toBe(3);
    }
  });

  it('asks again once the branch moved, loose or packed, and when a worktree came, switched or went', () => {
    const { repo, write } = refFiles();
    const { git } = counter();
    const ask = shareGit(git, repo) as Git;
    let last = ask(lastCommit('queue/A'));
    const isNew = (args: string[]) => {
      const now = ask(args);
      expect(now).not.toBe(last);
      expect(ask(args)).toBe(now);
      last = now;
    };
    write('repo/.git/refs/heads/queue/A', SHA('b'));
    isNew(lastCommit('queue/A'));
    write('repo/.git/packed-refs', `# pack-refs\n${SHA('b').trim()} refs/heads/queue/A\n`);
    fs.rmSync(path.join(repo, '.git/refs/heads/queue/A'));
    isNew(lastCommit('queue/A'));
    write('repo/.git/packed-refs', `# pack-refs\n${SHA('c').trim()} refs/heads/queue/A\n${SHA('c').trim()} refs/heads/x\n`);
    isNew(lastCommit('queue/A'));

    last = ask(LIST);
    write('repo/.git/worktrees/wt-B/HEAD', 'ref: refs/heads/queue/B\n');
    write('repo/.git/worktrees/wt-B/gitdir', 'wt-B/.git\n');
    isNew(LIST);
    write('repo/.git/worktrees/wt-B/HEAD', SHA('b'));
    isNew(LIST);
    fs.rmSync(path.join(repo, '.git/worktrees/wt-B'), { recursive: true });
    isNew(LIST);
    write('repo/.git/HEAD', 'ref: refs/heads/side\n');
    isNew(LIST);
  });

  it('a failed git call is null as before and is not kept: the next ask runs git again', () => {
    const { repo } = refFiles();
    const { state, git } = counter();
    const ask = shareGit(git, repo) as Git;
    state.fail = true;
    expect(ask(LIST)).toBeNull();
    expect(ask(LIST)).toBeNull();
    expect(ask(lastCommit('queue/A'))).toBeNull();
    state.fail = false;
    expect(ask(LIST)).toBe('answer 4');
    expect(ask(lastCommit('queue/A'))).toBe('answer 5');
  });

  it('an answer belongs to one shareGit only: nothing is left for the next command', () => {
    const { repo } = refFiles();
    const { state, git } = counter();
    (shareGit(git, repo) as Git)(LIST);
    (shareGit(git, repo) as Git)(LIST);
    expect(state.calls).toBe(2);
  });

  it('asks every time when the ref files do not tell: another question, no .git, a symbolic or missing ref, a reftable repo', () => {
    const { folder, repo, write } = refFiles();
    write('repo/.git/refs/heads/link', 'ref: refs/heads/main\n');
    const twice = (root: string, args: string[]) => {
      const { state, git } = counter();
      const ask = shareGit(git, root) as Git;
      ask(args);
      ask(args);
      expect(state.calls, args.join(' ')).toBe(2);
    };
    twice(repo, ['status', '--porcelain', '-z']);
    twice(repo, lastCommit('link'));
    twice(repo, lastCommit('gone'));
    twice(folder, LIST);
    fs.mkdirSync(path.join(repo, '.git', 'reftable'));
    twice(repo, LIST);
    twice(repo, lastCommit('queue/A'));
  });
});
