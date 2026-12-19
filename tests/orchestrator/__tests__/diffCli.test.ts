// =============================================================
// diffCli.test.ts: DX-1 smoke tests against temp projects.
//   - `ravenseat diff <id>` (cli/diff.mjs): a task in review shows <base>...<branch>, a merged one its merge commit's two
//     sides (the same rule as ask, cli/diff.mjs taskRange); unknown and never-started tasks give one line and exit 1.
//     Run through the real `queue.mjs diff` dispatch; the temp repo is built in beforeAll, never at collection.
//   - lite `ravenseat add --mission -` (cli/tasks.mjs): the mission comes from stdin.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { seedQueue } from './helpers/seedQueue';

const DIR = path.join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const roots: string[] = [];
const tmp = (name: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), name));
  roots.push(d);
  return d;
};
afterAll(() => {
  for (const d of roots) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const cleanEnv = (root: string): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(e)) if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k)) delete e[k];
  return {
    ...e,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: path.join(root, 'q'),
    QUEUE_CONFIG: path.join(root, 'queue.config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
};

describe('ravenseat diff <id>', () => {
  let root = '';
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, env: cleanEnv(root), encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  const write = (file: string, text: string) => fs.writeFileSync(path.join(root, file), text);
  const diff = (...args: string[]) =>
    spawnSync(process.execPath, [path.join(DIR, 'queue.mjs'), 'diff', ...args], { cwd: root, env: cleanEnv(root), encoding: 'utf8', timeout: 60_000, windowsHide: true });

  // The repo is built once, when the tests run (never while vitest only collects them, e.g. `vitest --list`).
  beforeAll(() => {
    root = tmp('rs-diff-');
    git('init', '-q', '-b', 'main');
    write('queue.config.json', `${JSON.stringify({ baseBranch: 'main' })}\n`);
    write('.gitignore', 'q/\ntimes.jsonl\n');
    write('base.txt', 'base\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    // T-2: built on its branch and merged with the queue's merge message, branch deleted afterwards.
    git('checkout', '-q', '-b', 'queue/T-2');
    write('merged.txt', 'merged work\n');
    git('add', 'merged.txt');
    git('commit', '-q', '-m', 'T-2 work');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', "Merge branch 'queue/T-2'", 'queue/T-2');
    git('branch', '-q', '-D', 'queue/T-2');
    // A later commit on main: must not show up in T-2's diff.
    write('later.txt', 'later on main\n');
    git('add', 'later.txt');
    git('commit', '-q', '-m', 'later');
    // T-1: in review on its own branch.
    git('checkout', '-q', '-b', 'queue/T-1');
    write('review.txt', 'review work\n');
    git('add', 'review.txt');
    git('commit', '-q', '-m', 'T-1 work');
    git('checkout', '-q', 'main');

    const task = (id: string, status: string) => ({ id, title: id, domain: 'queue', mission: `task ${id}`, status, class: 'K' });
    seedQueue(path.join(root, 'q'), { projects: {}, tasks: [task('T-1', 'review'), task('T-2', 'done'), task('T-3', 'waiting')] });
  }, 60_000);

  it('a task in review shows <base>...<branch>', () => {
    const r = diff('T-1');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('+review work');
    expect(r.stdout).not.toContain('later on main');
    expect(r.stdout).not.toMatch(/\x1b\[/);
    const names = diff('T-1', '--name-only');
    expect(names.stdout.trim()).toBe('review.txt');
  });

  it('a merged task shows its merge commit\'s two sides, not later base commits', () => {
    const r = diff('T-2', '--stat');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('merged.txt');
    expect(r.stdout).not.toContain('later.txt');
    expect(r.stdout).not.toContain('review.txt');
  });

  it('an unknown or never-started task gives one line and exit 1', () => {
    const unknown = diff('T-9');
    expect(unknown.status).toBe(1);
    expect(unknown.stderr.trim()).toBe('Unknown task T-9');
    const never = diff('T-3');
    expect(never.status).toBe(1);
    expect(never.stderr.trim().split('\n')).toHaveLength(1);
    expect(never.stderr).toMatch(/T-3 has no work to show/);
  });
});

describe('lite add --mission - (stdin)', () => {
  it('takes the mission from stdin, cuts the trailing newline, and a title from its first line when none is given', () => {
    const root = tmp('rs-lite-stdin-');
    fs.writeFileSync(path.join(root, 'queue.config.json'), `${JSON.stringify({ mode: 'lite' }, null, 2)}\n`);
    seedQueue(path.join(root, 'q'), { mode: 'lite', tasks: [] });
    const add = (input: string, ...args: string[]) =>
      spawnSync(process.execPath, [path.join(DIR, 'queue.mjs'), 'add', ...args], { cwd: root, env: cleanEnv(root), input, encoding: 'utf8', timeout: 60_000, windowsHide: true });
    const text = 'Fix the login bug\n\nThe form "submits" twice on Enter.\n';
    const r = add(text, 'Login', '--mission', '-');
    expect(r.status, r.stderr).toBe(0);
    const r2 = add(text, '--mission', '-');
    expect(r2.status, r2.stderr).toBe(0);
    const tooBig = add('x'.repeat(21 * 1024), 'Big', '--mission', '-');
    expect(tooBig.status).not.toBe(0);
    expect(tooBig.stderr + tooBig.stdout).toMatch(/over 20 kB/);
    const tasks = JSON.parse(fs.readFileSync(path.join(root, 'q', 'queue.json'), 'utf8')).tasks;
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({ title: 'Login', mission: 'Fix the login bug\n\nThe form "submits" twice on Enter.' });
    expect(tasks[1]).toMatchObject({ title: 'Fix the login bug', mission: 'Fix the login bug\n\nThe form "submits" twice on Enter.' });
  });
});
