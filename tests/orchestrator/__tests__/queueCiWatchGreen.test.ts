// =============================================================
// queueCiWatchGreen.test.ts: a green CI watch clears the red base it set itself (cli/ciWatch.mjs, FR-28).
//
// Locks: (1) red by the CI watch, then green by the CI watch at the same tip (the failed jobs rerun green) gives a
// green base, lets `ravenseat merge` through (lib/baseHealth.js mergeAllowed) and settles the waiting CI-<sha7> task;
// (2) a red set by the local base gate is never cleared by a green CI watch (it needs a local green run);
// (3) JAM-1b settleUnverified: a base left unverified (its check stopped at the time budget) at the watched sha, or at an
// ancestor of it, is green at the watched sha after a green CI; a newer unverified tip the watched sha does not contain
// stays unverified.
// gh is replaced by a module (QUEUE_CI_GH) that answers from a JSON file the test writes. Runs against a temporary
// queue (QUEUE_FOLDER) and git repo (QUEUE_GIT); never the main repo, the real queue or GitHub.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const BH = require('../../../plugin/scripts/orchestrator/lib/baseHealth.js');

type Task = Record<string, unknown> & { id: string; status: string };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const PUSH_CHECK = path.join(ROOT, 'scripts', 'orchestrator', 'push-check.mjs');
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

const run = (over: Record<string, unknown> = {}) => ({
  databaseId: 101,
  name: 'CI',
  workflowName: 'CI',
  status: 'completed',
  conclusion: 'failure',
  url: 'https://github.com/o/r/actions/runs/101',
  attempt: 1,
  event: 'push',
  ...over,
});

function project() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-ciwatch-green-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({
      created: '2026-01-01T00:00:00.000Z',
      limits: {},
      next_migr: 3600,
      resolved: [],
      projects: { app: { title: 'App', prefixes: ['A-'] } },
      tasks: [],
    }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ baseBranch: 'develop', gates: { quick: ['node -e "process.exit(0)"'] }, push: { ciWatch: 'github', ciRedBlocksMerge: true } }),
  );
  const state = path.join(folder, 'gh-state.json');
  const calls = path.join(folder, 'gh-calls.log');
  const gh = path.join(folder, 'gh.mjs');
  // The fake gh: `run list` answers `list`, `run view --log-failed` the log, `run view --json jobs` the jobs.
  fs.writeFileSync(
    gh,
    [
      "import fs from 'node:fs';",
      'export default (args) => {',
      `  fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');`,
      `  const s = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));`,
      "  if (args[0] === 'run' && args[1] === 'list') return { code: 0, out: JSON.stringify(s.list) };",
      "  if (args.includes('--log-failed')) return { code: 0, out: s.log ?? '' };",
      "  if (args.includes('--json')) return { code: 0, out: JSON.stringify({ jobs: s.jobs ?? [] }) };",
      "  return { code: 1, out: 'unknown gh call' };",
      '};',
      '',
    ].join('\n'),
  );
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_CI_GH: gh,
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const red = () =>
    fs.writeFileSync(
      state,
      JSON.stringify({
        list: [run()],
        log: 'test\tRun tests\tFAIL src/a.test.ts',
        jobs: [{ name: 'test', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }],
      }),
    );
  const green = () => fs.writeFileSync(state, JSON.stringify({ list: [run({ conclusion: 'success', attempt: 2 })] }));
  const watch = (sha: string) => {
    const r = spawnSync(process.execPath, [PUSH_CHECK, '--watch-ci', sha, '--interval', '0.05'], {
      encoding: 'utf8',
      env,
      timeout: 60_000,
    });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] };
  const healthFile = path.join(folder, 'base-health.json');
  const health = () => JSON.parse(fs.readFileSync(healthFile, 'utf8'));
  const tip = () => g(['rev-parse', 'develop']);
  /** One more commit on develop; returns its sha. */
  const commit = (file: string) => {
    fs.writeFileSync(path.join(repo, file), `${file}\n`);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', file]);
    return tip();
  };
  /** The health file with an unverified current entry at `at` (the base check stopped at its time budget). */
  const unverified = (at: string) => {
    const entry = {
      tip: at,
      branch: 'develop',
      status: 'unverified',
      at: '2026-12-09T10:00:00.000Z',
      commands: ['node -e "process.exit(0)"'],
      timed_out: true,
      timed_out_gates: ['node -e "process.exit(0)"'],
      unverified_by: 'A-1',
    };
    fs.writeFileSync(healthFile, JSON.stringify({ current: entry, history: [entry] }));
  };
  return { folder, healthFile, red, green, watch, queue, health, tip, commit, unverified };
}

describe('push-check --watch-ci, green after its own red (FR-28)', () => {
  it('red by the CI watch, then green by the CI watch at the same tip: the base is green and merge goes through', () => {
    const p = project();
    const sha = p.tip();
    const id = `CI-${sha.slice(0, 7)}`;
    p.red();
    expect(p.watch(sha).code).toBe(9);
    expect(p.health().current).toMatchObject({ tip: sha, status: 'red', fix_task: id });
    expect(BH.mergeAllowed({ state: p.health(), tip: sha, id: 'A-1' }).allow).toBe(false);

    // The failed jobs are rerun green: the watch of the same sha clears the red it set itself.
    p.green();
    const w = p.watch(sha);
    expect(w.code).toBe(0);
    expect(w.out).toContain('CI GREEN');
    expect(p.health().current).toMatchObject({ tip: sha, status: 'green', note: `ci watch: CI green at ${sha.slice(0, 7)} (rerun)` });
    expect(BH.mergeAllowed({ state: p.health(), tip: sha, id: 'A-1' }).allow).toBe(true);
    // The waiting CI task has nothing left to fix: cancelled, as a green base gate settles its own base fix task.
    const ci = p.queue().tasks.find((t) => t.id === id);
    expect(ci?.status).toBe('cancelled');
    expect(w.out).toContain(`${id}: cancelled`);
  });

  it('a red set by the local base gate is not cleared by a green CI watch', () => {
    const p = project();
    const sha = p.tip();
    const local = {
      tip: sha,
      branch: 'develop',
      status: 'red',
      at: '2026-12-06T10:00:00.000Z',
      commands: ['node -e "process.exit(0)"'],
      fix_task: 'A-BASE1',
      made_red_by: { task: 'A-1', merge_commit: sha },
      failed: 'node -e "process.exit(0)"',
    };
    fs.writeFileSync(p.healthFile, JSON.stringify({ current: local, history: [local] }));
    p.green();
    const w = p.watch(sha);
    expect(w.code).toBe(0);
    expect(w.out).toContain('CI GREEN');
    expect(p.health().current).toMatchObject({ tip: sha, status: 'red', fix_task: 'A-BASE1' });
    expect(BH.mergeAllowed({ state: p.health(), tip: sha, id: 'A-1' }).allow).toBe(false);
  });
});

describe('push-check --watch-ci, green after an unverified base (JAM-1b settleUnverified)', () => {
  it('unverified at the watched sha: a green CI records green there with the ci watch note', () => {
    const p = project();
    const sha = p.tip();
    p.unverified(sha);
    p.green();
    const w = p.watch(sha);
    expect(w.code, w.out).toBe(0);
    expect(w.out).toContain('BASE GREEN');
    expect(p.health().current).toMatchObject({ tip: sha, status: 'green', note: `ci watch: CI green at ${sha.slice(0, 7)}` });
    expect(BH.mergeAllowed({ state: p.health(), tip: sha, id: 'A-1' }).allow).toBe(true);
  });

  it('unverified at the parent of the watched sha: a green CI on the newer commit records green at the watched sha', () => {
    const p = project();
    const parent = p.tip();
    const sha = p.commit('b.txt');
    p.unverified(parent);
    p.green();
    const w = p.watch(sha);
    expect(w.code, w.out).toBe(0);
    expect(w.out).toContain('BASE GREEN');
    expect(p.health().current).toMatchObject({ tip: sha, status: 'green', note: `ci watch: CI green at ${sha.slice(0, 7)}` });
  });

  it('an unverified tip the watched sha does not contain stays unverified', () => {
    const p = project();
    const sha = p.tip();
    const newer = p.commit('b.txt');
    p.unverified(newer);
    p.green();
    const w = p.watch(sha);
    expect(w.code, w.out).toBe(0);
    expect(w.out).toContain('CI GREEN');
    expect(w.out).not.toContain('BASE GREEN');
    expect(p.health().current).toMatchObject({ tip: newer, status: 'unverified' });
  });
});
