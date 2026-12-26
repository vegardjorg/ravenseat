// =============================================================
// cli/diff.mjs: `ravenseat diff <id> [--stat] [--name-only]` (DX-1): what a task changed, without hunting for its
// worktree or merge commit.
//
// The range follows one rule, shared with `ravenseat ask` (cli/ask.mjs gitPart) through taskRange below:
//   - the task's branch exists and has commits ahead of baseBranch (running, review): <baseBranch>...<branch>;
//   - otherwise its merge commit on baseBranch ("Merge branch '<branch>'"): <merge>^1...<merge>^2;
//   - otherwise nothing: an unknown or never-started task gives one line and exit 1.
// The output goes straight from git to the terminal: no pager, colour only when stdout is a TTY. Read-only.
//
// Used by: queue.mjs (`diff`). Tested in: tests/orchestrator/__tests__/diffCli.test.ts.
// =============================================================
import { spawnSync } from 'node:child_process';

import { a, BASE, branchFor, commitCount, FOLDER, GIT_ROOT, positional, read, require } from './context.mjs';
import { gitLarge } from './tracks.mjs';

/**
 * The git ranges of a task's work, or null when there is none (no branch ahead of base, no merge commit).
 * `git(args)` returns git's stdout or null on a failure (cli/tracks.mjs gitLarge).
 * `uncounted`: the branch exists, but git could not count its commits, so whether it is ahead of base is not known; `how`
 * says so (ask prints it), and it is never read as a branch without work.
 * @returns {{ kind: 'branch'|'merge', log: string, diff: string, how: string, merge?: string, uncounted?: true } | null}
 */
export function taskRange(branch, { git = gitLarge, base = BASE } = {}) {
  const exists = git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) != null;
  const ahead = exists ? commitCount(git(['rev-list', '--count', `${base}..${branch}`])) : 0;
  if (ahead !== 0) {
    const range = { kind: 'branch', log: `${base}..${branch}`, diff: `${base}...${branch}`, how: `branch ${branch}, ${base}..${branch}` };
    return ahead === null ? { ...range, how: `${range.how} (could not count its commits)`, uncounted: true } : range;
  }
  const merge = String(git(['log', base, '--merges', '-F', `--grep=Merge branch '${branch}'`, '-n', '1', '--format=%H']) ?? '').trim();
  if (!merge) return null;
  return {
    kind: 'merge',
    merge,
    log: `${merge}^1..${merge}^2`,
    diff: `${merge}^1...${merge}^2`,
    how: `merge commit ${merge.slice(0, 10)} on ${base} (${branch} is merged)`,
  };
}

/** `ravenseat diff`: see the top of the file. */
export function cmdDiff() {
  const fail = (message) => {
    console.error(message);
    process.exit(1);
  };
  const [id] = positional(1);
  if (!id) fail('diff <id> [--stat] [--name-only]');
  const queue = require('./lib/queueArchive.js').withArchive(read(), FOLDER);
  const o = (queue.tasks ?? []).find((x) => x.id === id);
  if (!o) fail(`Unknown task ${id}`);
  const branch = o.branch ?? branchFor(id);
  const range = taskRange(branch);
  if (!range) fail(`${id} has no work to show: no branch ${branch} ahead of ${BASE} and no merge commit (never started?)`);
  if (range.uncounted) fail(`${id}: could not count the commits of ${branch} ahead of ${BASE} (git rev-list failed), so nothing is shown. Run it again.`);
  // The only flags passed on; the call below turns core.quotepath off, so --name-only prints plain UTF-8 paths.
  const PASSED = ['--stat', '--name-only'];
  const flags = PASSED.filter((f) => a.includes(f));
  const r = spawnSync(
    'git',
    ['--no-pager', '-c', 'core.quotepath=off', 'diff', process.stdout.isTTY ? '--color=auto' : '--no-color', ...flags, range.diff],
    { cwd: GIT_ROOT, stdio: 'inherit' },
  );
  if (r.error) fail(`git diff failed: ${r.error.message}`);
  process.exitCode = r.status ?? 1;
}
