// =============================================================
// queueGateEvidenceProject.ts: the temporary queue and git repo for the queueGateEvidence*.test.ts files, moved out of
// queueGateEvidence.test.ts when it was split (TEST-SPLIT-1). A repo on develop, queue/A in a worktree with one commit,
// a queue with task A running. Never the main repo or the real queue.
// =============================================================
import { afterAll } from 'vitest';
import { copyRepo } from '../fixtures/gitTemplate';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Task = Record<string, unknown> & { id: string; status: string };
export type Queue = { tasks: Task[] };

export const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
export const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
// Green only where lib/OK.ts exists (the track adds it in its fix); red otherwise.
export const GATE = `node -e "process.exit(require('fs').existsSync('lib/OK.ts')?0:1)"`;

const temporary: string[] = [];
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
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gate-evidence-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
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
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, ...config }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const timeLog = path.join(folder, 'times.jsonl');
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: timeLog,
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: folder,
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const find = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue).tasks[0];
  let n = 0;
  const report = (dir: string, text: string) => {
    fs.mkdirSync(path.join(scratch, dir), { recursive: true });
    const f = path.join(scratch, dir, 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60 * ++n;
    fs.utimesSync(f, later, later);
  };
  const evidence = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    } catch {
      return [];
    }
  };
  const tip = () => g(['rev-parse', 'queue/A']);
  return { folder, repo, worktree, scratch, g, run, find, report, evidence, tip, timeLog, env };
}
