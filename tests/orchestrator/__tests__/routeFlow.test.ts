// =============================================================
// routeFlow.test.ts (ROUTE-BOARD-1): `ravenseat route` as a real command on a temporary queue, and a task's client_routes on
// its way through a real `ravenseat receive`. The rules: lib/__tests__/routeCommand.test.ts; the tab: boardRouting.test.ts.
// No other client is started: the choices here are the leading client with a model, and one that is always refused.
// =============================================================
import { afterAll, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { cleanEnvNoGit, runNode } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

function project(config: object, tasks: object[] = []) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'route-flow-')));
  temporary.push(base);
  const at = (...parts: string[]) => path.join(base, ...parts);
  copyRepo(at('repo'));
  seedQueue(at('data'), {
    tasks,
    after: (queue: { tasks: Record<string, unknown>[] }) => {
      for (const t of queue.tasks) t.scratchpad = at('scratch');
    },
  });
  const file = at('data', 'queue.config.json');
  fs.writeFileSync(file, `${JSON.stringify({ baseBranch: 'main', ...config }, null, 2)}\n`);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', at(cwd), '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', ...args], { env: cleanGitEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const run = (...args: string[]) =>
    runNode(QUEUE, args, {
      cwd: at('repo'),
      env: cleanEnvNoGit({ QUEUE_ROOT: at('repo'), QUEUE_FOLDER: at('data'), QUEUE_CONFIG: file, QUEUE_GIT: at('repo'), QUEUE_TIME_LOG: at('data', 'times.jsonl'), TEMP: base, TMP: base, TMPDIR: base }),
    });
  return { at, git, run, saved: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

// e2e-ok: the command, its file and its exit code are the subject
it('acceptance 4: `ravenseat route` prints the rows, and one with a kind and a client changes one', () => {
  const { run, saved } = project({});
  const before = run('route');
  expect(before.code, before.out).toBe(0);
  for (const title of ['Build', 'Investigate', 'Review', 'Security review', 'Plan check', 'Adversarial review', 'Check of findings']) expect(before.out).toContain(title);

  const set = run('route', 'review', 'claude', 'haiku');
  expect(set.code, set.out).toBe(0);
  expect(saved().clientRoutes).toEqual({ review: { client: 'claude', model: 'haiku' } });
  expect(run('route').out).toContain('Review (review): Claude, model haiku.');

  const refused = run('route', 'security', 'antigravity');
  expect(refused.code).toBe(1);
  expect(refused.out).toContain('Nothing was changed.');
  expect(saved().clientRoutes).toEqual({ review: { client: 'claude', model: 'haiku' } });

  expect(run('route', 'reset').code).toBe(0);
  expect(saved()).toEqual({ baseBranch: 'main' });
}, 180_000);

// e2e-ok: the way from the task in the queue to the reviewer's start line runs through all of receive (M2)
it('receive starts the reviewer with what the task\'s client_routes says', () => {
  const task = { id: 'A', title: 'Task A', mission: 'Change one line.', class: 'K', domain: 'a', project: 'example', status: 'running', branch: 'queue/A', owned_files: ['src/a.ts'], client_routes: { reviewer: { client: 'claude', model: 'haiku' } } };
  const { at, git, run } = project({ reviewers: { K: ['reviewer'] } }, [task]);
  git('repo', 'worktree', 'add', '-q', '-b', 'queue/A', at('wt-A'));
  fs.mkdirSync(at('wt-A', 'src'), { recursive: true });
  fs.writeFileSync(at('wt-A', 'src', 'a.ts'), 'export const a = 1;\n');
  git('wt-A', 'add', '--', 'src/a.ts');
  git('wt-A', 'commit', '-q', '-m', 'feat: A');
  fs.mkdirSync(at('scratch', 'A'), { recursive: true });
  fs.writeFileSync(at('scratch', 'A', 'track-result.md'), 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\n\n# Report A\n');
  const r = run('receive', 'A');
  expect(r.code, r.out).toBe(0);
  expect(r.out).toMatch(/reviewer.*model=haiku/);
}, 180_000);
