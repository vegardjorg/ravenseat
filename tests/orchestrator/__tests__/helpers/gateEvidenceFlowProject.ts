// =============================================================
// gateEvidenceFlowProject.ts: the temporary queue, git repo and merge runner for the gateEvidenceFlow*.test.ts files,
// moved out of gateEvidenceFlow.test.ts when it was split (TEST-SPLIT-1). Never the main repo, the real queue or GitHub.
// =============================================================
import { afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './runNode';
import { copyRepo } from '../fixtures/gitTemplate';

type Task = Record<string, unknown> & { id: string; status: string };
export type Queue = Record<string, unknown> & { tasks: Task[]; changelog?: Record<string, unknown>[] };

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
export const ORCH = path.join(ROOT, 'scripts', 'orchestrator');
export const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
export const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
export const RES_NO_GATES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=0 edge=-';
// Green only where lib/OK.ts exists (the track adds it); red otherwise.
export const GATE = `node -e "process.exit(require('fs').existsSync('lib/OK.ts')?0:1)"`;

export const temporary: string[] = [];
export function registerTempCleanup(): void {
  afterAll(() => {
    for (const m of temporary) {
      try {
        fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch {
        /* left for the OS */
      }
    }
  });
}

export function project(config: Record<string, unknown>) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-b2-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  // SPD-4: a copy of a per-worker template (develop with README.md, queue/A with lib/A.ts) instead of init + 5 git calls.
  copyRepo(repo, {
    branch: 'develop',
    files: { 'README.md': 'start\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  const task: Task = {
    id: 'A',
    title: 'Task A',
    domain: 'dom-A',
    class: 'K',
    status: 'running',
    mission: 'The mission for A.',
    value: 5,
    content_min: 60,
    depends_on: [],
    waiting_on: [],
    owned_files: ['lib/A.ts', 'lib/OK.ts'],
    started: '2026-01-01T00:00:00.000Z',
    branch: 'queue/A',
    migr_block: null,
    scratchpad: scratch,
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  // The base gate is off: its check of the base branch (no lib/OK.ts there) is red by design here, and is not what is tested.
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, baseGate: { enabled: false }, ...config }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  // The merge runner: the merge step merges for real (merge checks the tip is in base), every step is logged.
  const steps = path.join(folder, 'steps.log');
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runner,
    [
      "import fs from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      'export default (x) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, x.step + '\\n');`,
      "  if (x.step === 'merge') spawnSync('git', ['-C', process.env.QUEUE_GIT, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', 'merge', '--no-ff', '--no-edit', x.args[1]], { encoding: 'utf8' });",
      "  return { code: 0, out: '' };",
      '};',
      '',
    ].join('\n'),
  );
  // TSP-1: a clean env (no QUEUE_* or RAVENSEAT_* of a gate run this test may run inside) and a time limit on every spawn.
  const env = cleanEnv({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_MERGE_RUNNING: runner,
  });
  const run = (...args: string[]) => {
    const r = runNode(path.join(ORCH, 'queue.mjs'), args, { env, cwd: folder });
    return { code: r.code, out: r.timedOut ? r.out : r.stdout, error: r.stderr };
  };
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue;
  const setQueue = (q: Queue) => fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify(q));
  const find = () => queue().tasks[0];
  let n = 0;
  const report = (dir: string, text: string) => {
    fs.mkdirSync(path.join(scratch, dir), { recursive: true });
    const f = path.join(scratch, dir, 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60 * ++n;
    fs.utimesSync(f, later, later);
  };
  const stepsRun = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').split('\n').filter(Boolean) : []);
  const tip = () => g(['rev-parse', 'queue/A']);
  const commitOk = () => {
    fs.writeFileSync(path.join(worktree, 'lib', 'OK.ts'), 'export const ok = 1;\n');
    g(['add', '--', 'lib/OK.ts'], worktree);
    g(['commit', '-q', '-m', 'feat: ok'], worktree);
  };
  return { folder, repo, worktree, scratch, g, run, queue, setQueue, find, report, stepsRun, tip, commitOk };
}
