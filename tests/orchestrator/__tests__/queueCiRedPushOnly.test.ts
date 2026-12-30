// =============================================================
// queueCiRedPushOnly.test.ts: JAM-2 (owner 07.12, FR-28). A red CI run stops the push, not the merges; a newer green run
// of the same workflow clears it without a human.
//
// Locks: (1) CI red at the tip (push-check --watch-ci, the default push.ciRedBlocksMerge false): the CI task and a CI
// red in ci-health.json, no red base; `ravenseat merge` of an unrelated track goes through, and push-check says BLOCKED
// with the CI line; (2) push.ciRedBlocksMerge true: the merge is refused as before (exit 9); (3) newest run wins: runs
// [red attempt 1, green attempt 2] of the same workflow and sha clear the red on the next push-check, with one gh read
// and no second watch command, and the waiting CI task is cancelled; `--ci-recheck` (the pulse) keeps a red that is
// still red; (4) a cancelled run alone is not red. Plus the pure rules in lib/baseHealth.js.
// gh is the stub module of queueCiWatch.test.ts (QUEUE_CI_GH); temporary queue and repo only (QUEUE_FOLDER, QUEUE_GIT),
// with the merge runner of queueBaseGate.test.ts (QUEUE_MERGE_RUNNING: plain git merge, the other steps as merge runs them).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cleanEnvNoGit } from './helpers/runNode';

type Task = Record<string, unknown> & { id: string; status: string };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const PUSH_CHECK = path.join(ROOT, 'scripts', 'orchestrator', 'push-check.mjs');
const QUEUE = path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const req = createRequire(__filename);
const BH = req(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'baseHealth.js'));
const WG = req(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'writeGuard.js'));
const GE = req(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'gateEvidence.js'));
const HOOK = path.join(ROOT, 'scripts', 'orchestrator', 'hook-push-guard.mjs');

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

const RED_LOG = 'test\tRun tests\tFAIL src/a.test.ts\ntest\tRun tests\tAssertionError: expected 1 to be 2';
const RED_JOBS = [{ name: 'test', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }];

function project(push: Record<string, unknown>) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-cired-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnvNoGit() }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  // The remote branch at the first commit, so push-check has a batch to judge.
  g(['update-ref', 'refs/remotes/origin/develop', 'develop']);
  const writeQueue = (tasks: Task[]) =>
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], projects: { app: { title: 'App', prefixes: ['A-'] } }, tasks }),
    );
  writeQueue([]);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ baseBranch: 'develop', gates: { quick: ['node -e "process.exit(0)"'] }, gateEvidence: { mode: 'off' }, push: { ciWatch: 'github', ...push } }),
  );
  const state = path.join(folder, 'gh-state.json');
  const calls = path.join(folder, 'gh-calls.log');
  const gh = path.join(folder, 'gh.mjs');
  // The fake gh (as queueCiWatch.test.ts): `run list` answers the next entry of `lists` (the last one again when they run
  // out), `run view --log-failed` the log, `run view --json jobs` the jobs. Every call is logged.
  fs.writeFileSync(
    gh,
    [
      "import fs from 'node:fs';",
      'export default (args) => {',
      `  fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');`,
      `  const s = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));`,
      "  if (args[0] === 'run' && args[1] === 'list') {",
      `    const n = fs.readFileSync(${JSON.stringify(calls)}, 'utf8').split('\\n').filter((l) => l.startsWith('run list')).length;`,
      '    const list = s.lists[Math.min(n - 1, s.lists.length - 1)];',
      '    return { code: 0, out: JSON.stringify(list) };',
      '  }',
      "  if (args.includes('--log-failed')) return { code: 0, out: s.log ?? '' };",
      "  if (args.includes('--json')) return { code: 0, out: JSON.stringify({ jobs: s.jobs ?? [] }) };",
      "  return { code: 1, out: 'unknown gh call' };",
      '};',
      '',
    ].join('\n'),
  );
  // The merge runner (as queueBaseGate.test.ts): a real merge with plain git, every other step as ravenseat merge runs it.
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      `const ID = ${JSON.stringify(ID)};`,
      'export default ({ step, cmd, args }) => {',
      '  const repo = process.env.QUEUE_GIT;',
      "  const r = step === 'merge'",
      "    ? spawnSync('git', ['-C', repo, ...ID, 'merge', '--no-ff', '--no-edit', args[1]], { encoding: 'utf8' })",
      "    : spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });",
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') + (step === 'merge' && r.status === 0 ? '\\nMerged by the test runner' : '') };",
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
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_CI_GH: gh,
    QUEUE_MERGE_RUNNING: runner,
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const node = (script: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env, cwd: repo, timeout: 120_000 });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const setGh = (s: { lists: unknown[][]; log?: string; jobs?: unknown[] }) => fs.writeFileSync(state, JSON.stringify(s));
  const watch = (sha: string) => node(PUSH_CHECK, '--watch-ci', sha, '--interval', '0.05');
  const pushCheck = (...extra: string[]) => node(PUSH_CHECK, ...extra);
  const merge = (id: string) => node(QUEUE, 'merge', id, '--without-fill');
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] };
  const readJson = (name: string) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
    } catch {
      return { current: null };
    }
  };
  const ghCalls = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) : []);
  const tip = () => g(['rev-parse', 'develop']);
  const commit = (file: string) => {
    fs.writeFileSync(path.join(repo, file), `${file}\n`);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', `add ${file}`, '-m', 'Queue: orchestrator']);
    return tip();
  };
  /** A track: branch queue/<id> from the base tip with one file, and its task in review. */
  const track = (id: string, file: string) => {
    g(['branch', `queue/${id}`, 'develop']);
    const wt = path.join(folder, `wt-${id}`);
    g(['worktree', 'add', '-q', wt, `queue/${id}`]);
    fs.writeFileSync(path.join(wt, file), `${id}\n`);
    g(['add', '--', file], wt);
    g(['commit', '-q', '-m', `feat: ${id}`], wt);
    const q = queue();
    q.tasks.push({
      id,
      title: `Task ${id}`,
      domain: 'dom',
      project: 'app',
      class: 'K',
      status: 'review',
      mission: `The mission for ${id}.`,
      value: 5,
      content_min: 30,
      depends_on: [],
      waiting_on: [],
      owned_files: [file],
      started: '2026-01-01T00:00:00.000Z',
      branch: `queue/${id}`,
      scratchpad: scratch,
    } as Task);
    writeQueue(q.tasks);
  };
  /** The push guard hook (hook-push-guard.mjs) on a Bash command from the main session: its hookSpecificOutput or null. */
  const hook = (command: string) => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_input: { command }, cwd: repo }), encoding: 'utf8', env, timeout: 120_000 });
    expect(r.status).toBe(0);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  const pulse = () => node(QUEUE, 'pulse-check');
  const wakeStep = () => node(QUEUE, 'wait', '--pulse-step');
  return { folder, setGh, watch, pushCheck, pulse, wakeStep, merge, queue, ci: () => readJson('ci-health.json'), health: () => readJson('base-health.json'), ghCalls, tip, commit, track, hook };
}

describe('JAM-2: a red CI stops the push, not the merges', { timeout: 240_000 }, () => {
  it('CI red at the tip: an unrelated merge goes through, and push-check stops with the CI line', () => {
    const p = project({});
    const sha = p.commit('x.txt');
    p.setGh({ lists: [[run()]], log: RED_LOG, jobs: RED_JOBS });
    const w = p.watch(sha);
    expect(w.out).toContain('CI RED');
    expect(w.code).toBe(9);
    const id = `CI-${sha.slice(0, 7)}`;
    expect(p.queue().tasks.map((t) => t.id)).toEqual([id]);
    expect(p.ci().current).toMatchObject({ sha, status: 'red', fix_task: id, workflows: ['CI'] });
    // No red base verdict: the CI verdict is kept apart from the local one.
    expect(p.health().current?.status ?? null).not.toBe('red');

    p.track('B', 'b.txt');
    const m = p.merge('B');
    expect(m.out).toContain('MERGE B (queue/B)');
    expect(m.code).toBe(0);
    expect(p.queue().tasks.find((t) => t.id === 'B')?.status).toBe('done');

    // The push stops: CI is still red at the red sha (the newest run is the failed one).
    const before = p.ghCalls().filter((c) => c.startsWith('run list')).length;
    const pc = p.pushCheck();
    expect(pc.out).toContain(`CI RED: CI is red at ${sha.slice(0, 7)} (CI)`);
    expect(pc.out).toMatch(/Verdict: BLOCKED \([^)]*CI is red at/);
    // One gh read for the recheck, never a rerun or another write.
    expect(p.ghCalls().filter((c) => c.startsWith('run list')).length).toBe(before + 1);
    expect(p.ghCalls().at(-1)).toMatch(/^run list --commit /);
    expect(p.ci().current).toMatchObject({ sha, status: 'red' });
    const json = JSON.parse(p.pushCheck('--json').out);
    expect(json.batch.ci_red).toMatchObject({ sha, fix_task: id });
    expect(json.batch.verdict).toBe('BLOCKED');
  });

  it('push.ciRedBlocksMerge true: the merge is refused as before', () => {
    const p = project({ ciRedBlocksMerge: true });
    const sha = p.commit('x.txt');
    p.setGh({ lists: [[run()]], log: RED_LOG, jobs: RED_JOBS });
    expect(p.watch(sha).code).toBe(9);
    expect(p.health().current).toMatchObject({ tip: sha, status: 'red', fix_task: `CI-${sha.slice(0, 7)}` });
    p.track('B', 'b.txt');
    const m = p.merge('B');
    expect(m.code).toBe(9);
    expect(p.queue().tasks.find((t) => t.id === 'B')?.status).toBe('review');
  });

  it('newest run wins: [red attempt 1, green attempt 2] clears the red on the next push-check, no second watch', () => {
    const p = project({ ciRedBlocksMerge: true });
    const sha = p.commit('x.txt');
    p.setGh({ lists: [[run()]], log: RED_LOG, jobs: RED_JOBS });
    expect(p.watch(sha).code).toBe(9);
    const id = `CI-${sha.slice(0, 7)}`;

    // The pulse's recheck while CI is still red: the red stays.
    const still = p.pushCheck('--ci-recheck');
    expect(still.code).toBe(0);
    expect(still.out).toContain('still red');
    expect(p.ci().current).toMatchObject({ sha, status: 'red' });

    // The failed job is rerun green (attempt 2 of the same run); push-check reads it once and clears the red.
    p.setGh({ lists: [[run({ attempt: 1 }), run({ attempt: 2, conclusion: 'success' })]] });
    const watches = p.ghCalls().filter((c) => c.includes('--log-failed')).length;
    const pc = p.pushCheck();
    expect(pc.out).toContain('CI GREEN AGAIN');
    expect(pc.out).not.toContain('CI RED:');
    expect(p.ci().current).toMatchObject({ sha, status: 'green', cleared: sha });
    // The red base the watch set (ciRedBlocksMerge) is cleared too, and the waiting CI task is cancelled.
    expect(p.health().current).toMatchObject({ status: 'green' });
    expect(p.queue().tasks.find((t) => t.id === id)?.status).toBe('cancelled');
    // No second watch: no failed log was fetched again.
    expect(p.ghCalls().filter((c) => c.includes('--log-failed')).length).toBe(watches);
    // Nothing open any more: the next push-check asks GitHub nothing.
    const n = p.ghCalls().length;
    p.pushCheck();
    expect(p.ghCalls().length).toBe(n);
  });

  it('CI-SCHEDULED-1: the pulse tells a red scheduled run once, asks GitHub once, and nothing is stopped', () => {
    const p = project({});
    p.setGh({ lists: [[run({ event: 'schedule', headBranch: 'develop', workflowName: 'CI weekly', createdAt: '2026-12-28T03:17:09Z' })]], log: RED_LOG });
    const first = p.pulse();
    expect(first.out).toMatch(/SCHEDULED CI RED: CI weekly on develop.*src\/a\.test\.ts/);
    expect(first.code).toBe(13);
    const calls = p.ghCalls();
    expect(calls.map((c) => c.split(' ').slice(0, 2).join(' '))).toEqual(['run list', 'run view']);
    expect(p.pulse().out).not.toContain('SCHEDULED CI RED');
    expect(p.wakeStep().out).not.toContain('SCHEDULED CI RED');
    expect(p.ghCalls()).toEqual(calls);
    expect(p.ci().current).toBeNull();
    expect(p.health().current).toBeNull();
    expect(p.queue().tasks).toHaveLength(0);
    // The event pulse of `wait` tells it as well, when it is the first to see it.
    fs.rmSync(path.join(p.folder, 'ci-scheduled.json'));
    expect(p.wakeStep().out).toContain('SCHEDULED CI RED: CI weekly');
  });

  it('a cancelled run alone is not red', () => {
    const p = project({});
    const sha = p.commit('x.txt');
    p.setGh({ lists: [[run({ conclusion: 'cancelled' })]], log: '' });
    const w = p.watch(sha);
    expect(w.code).toBe(0);
    expect(w.out).toContain('CI INFRA');
    expect(p.ci().current).toBeNull();
    expect(p.queue().tasks).toHaveLength(0);
    expect(p.pushCheck().out).not.toContain('CI RED');
  });
});

// Review r1 (M1, M2): the CI verdict is trusted state like base-health.json, and the push guard hook reads it. Both are
// in files this track does not own (WIRE lines in its report); these stay red until those lines are applied.
describe('JAM-2: ci-health.json is guarded, and the push guard asks while a CI red is open', { timeout: 240_000 }, () => {
  it('a queue agent may not write ci-health.json, with the file tools or a shell write', () => {
    const folder = path.resolve(os.tmpdir(), 'ravenseat-jam2', 'q');
    for (const name of ['ci-health.json', 'ci-health.json.123.tmp'])
      expect(WG.assessWrite({ agentType: 'track', filePath: path.join(folder, name), folder })?.reason, name).toMatch(/ci-health\.json/);
    expect(GE.tamperReason('echo {"current":{"status":"green"}} > ci-health.json')).toMatch(/ci-health\.json/);
    expect(GE.tamperReason('cat ci-health.json')).toBeNull();
  });

  it('a plain push of the base branch asks while ci-health.json holds an open CI red, not before', () => {
    // Mode threshold, so nothing but the CI red can ask (owner mode asks every push).
    const p = project({ mode: 'threshold', minTasks: 0, controlsWarning: false });
    const sha = p.commit('x.txt');
    expect(p.hook('git push origin develop')).toBeNull();
    fs.writeFileSync(
      path.join(p.folder, 'ci-health.json'),
      JSON.stringify({ current: { sha, status: 'red', at: new Date().toISOString(), fix_task: `CI-${sha.slice(0, 7)}`, workflows: ['CI'] }, history: [] }),
    );
    const h = p.hook('git push origin develop');
    expect(h?.permissionDecision).toBe('ask');
    expect(h?.permissionDecisionReason).toContain(sha.slice(0, 7));
  });
});

describe('JAM-2: the pure rules (lib/baseHealth.js)', () => {
  it('newestPerWorkflow: a rerun replaces the older run of the same workflow', () => {
    const kept = BH.newestPerWorkflow([run({ attempt: 1 }), run({ attempt: 2, conclusion: 'success' }), run({ databaseId: 7, workflowName: 'Lint', name: 'Lint', conclusion: 'success' })]);
    expect(kept.map((r: { workflowName: string; attempt: number }) => `${r.workflowName}:${r.attempt}`)).toEqual(['CI:2', 'Lint:1']);
    // A newer run (higher id) wins over an older one, whatever the order.
    expect(BH.newestPerWorkflow([run({ databaseId: 200, conclusion: 'success' }), run({ databaseId: 100 })])[0].databaseId).toBe(200);
  });

  it('ciRunsVerdict: red, green, pending, cancelled (never red), none', () => {
    expect(BH.ciRunsVerdict([run()]).verdict).toBe('red');
    expect(BH.ciRunsVerdict([run(), run({ attempt: 2, conclusion: 'success' })]).verdict).toBe('green');
    expect(BH.ciRunsVerdict([run({ status: 'in_progress', conclusion: '' })]).verdict).toBe('pending');
    expect(BH.ciRunsVerdict([run({ conclusion: 'cancelled' })]).verdict).toBe('cancelled');
    expect(BH.ciRunsVerdict([]).verdict).toBe('none');
  });

  it('ciPushBlock: open until the fix task is done; ciRedBlocksMerge defaults to false', () => {
    const state = { current: { sha: 'a'.repeat(40), status: 'red', fix_task: 'CI-aaaaaaa', workflows: ['CI'] }, history: [] };
    expect(BH.ciPushBlock({ state, tasks: [{ id: 'CI-aaaaaaa', status: 'waiting' }] })?.text).toContain('CI is red at aaaaaaa (CI)');
    expect(BH.ciPushBlock({ state, tasks: [{ id: 'CI-aaaaaaa', status: 'done' }] })).toBeNull();
    expect(BH.ciPushBlock({ state: { current: { ...state.current, status: 'green' } } })).toBeNull();
    expect(BH.ciRedBlocksMerge({})).toBe(false);
    expect(BH.ciRedBlocksMerge({ push: { ciRedBlocksMerge: true } })).toBe(true);
  });
});
