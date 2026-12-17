// =============================================================
// gitSurfaceProject.ts: the temporary project and shared checks for the gitSurfaceBaseline*.test.ts files, moved out of
// gitSurfaceBaseline.test.ts when it was split (TEST-SPLIT-1). Real git repos and real child processes; the global and
// system git config are switched off (a temporary GIT_CONFIG_GLOBAL), never the developer's own.
// =============================================================
import { afterAll, expect } from 'vitest';
import { copyRepoWithWorktree } from '../fixtures/gitTemplate';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
export const QUEUE = path.join(ORCH, 'queue.mjs');
export const GATES = path.join(ORCH, 'gates.mjs');
export const PUSH_CHECK = path.join(ORCH, 'push-check.mjs');
export const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
export const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
export const OK_GATE = 'node -e "process.exit(0)"';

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

type Task = Record<string, unknown> & { id: string; status: string };

/** A temporary project: a repo on develop, queue/A in a worktree with one commit, a queue with task A running. */
export function project(config: Record<string, unknown> = { gates: { quick: [OK_GATE] } }, files: Record<string, string> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-git-surface-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const globalConfig = path.join(folder, 'global-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  delete env.QUEUE_MERGE_RUNNING;
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  copyRepoWithWorktree(repo, worktree, {
    branch: 'develop',
    files: { 'README.md': 'start\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n', ...files }, message: 'feat: A' },
  });
  const task: Task = {
    id: 'A', title: 'Task A', domain: 'dom-A', class: 'K', status: 'running', mission: 'The mission for A.', value: 5,
    content_min: 60, depends_on: [], waiting_on: [], owned_files: ['lib/A.ts'], started: '2026-01-01T00:00:00.000Z',
    branch: 'queue/A', migr_block: null, scratchpad: scratch,
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
  );
  // SEC-EASE-3 (owner 17.12): the shipped default is warn, so the full-mode stop cases pin stop (a test's own value
  // still wins; a lite config keeps no value, to test what lite gives on its own).
  const setConfig = (c: Record<string, unknown>) =>
    fs.writeFileSync(
      env.QUEUE_CONFIG as string,
      JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, ...(c.mode === 'lite' ? {} : { gitSurface: 'stop' }), ...c }),
    );
  setConfig(config);
  fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), `${RES}\n`);
  const run = (args: string[], opts: { cwd?: string; extraEnv?: NodeJS.ProcessEnv } = {}) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], {
      encoding: 'utf8',
      env: { ...env, ...opts.extraEnv },
      cwd: opts.cwd ?? folder,
    });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const gates = () => {
    const r = spawnSync(process.execPath, [GATES, '--quick', '--evidence', '--cwd', worktree, '--track', 'A'], {
      cwd: worktree,
      encoding: 'utf8',
      env,
    });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const pushCheck = (...args: string[]) => {
    const r = spawnSync(process.execPath, [PUSH_CHECK, '--from', 'develop', '--to', 'develop', ...args], {
      cwd: folder,
      encoding: 'utf8',
      env,
    });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const evidence = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    } catch {
      return [];
    }
  };
  const find = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks[0] as Task;
  const hooksDir = () => path.resolve(repo, g(['rev-parse', '--git-path', 'hooks']));
  /** Plants a hook by hand, as an agent's own Bash could; it writes `marker` when it runs. */
  const plant = (name = 'post-merge', marker = path.join(folder, 'hook-fired.txt')) => {
    fs.mkdirSync(hooksDir(), { recursive: true });
    const f = path.join(hooksDir(), name);
    fs.writeFileSync(f, `#!/bin/sh\necho fired > "${marker.split(path.sep).join('/')}"\n`);
    fs.chmodSync(f, 0o755);
    return { file: f, marker };
  };
  const baselineFile = path.join(folder, 'git-surface.json');
  return { folder, repo, worktree, scratch, env, g, run, gates, pushCheck, evidence, find, hooksDir, plant, setConfig, baselineFile, globalConfig };
}

/** A gate script that plants a post-merge hook in the effective hooks folder. Re-planting writes the same bytes. */
export const PLANT_GATE = [
  "const cp = require('child_process'), fs = require('fs'), path = require('path');",
  "const hooks = path.resolve(cp.execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { encoding: 'utf8' }).trim());",
  'fs.mkdirSync(hooks, { recursive: true });',
  "fs.writeFileSync(path.join(hooks, 'post-merge'), '#!/bin/sh\\nexit 0\\n');",
  '',
].join('\n');

/** What a person who did nothing wrong must read: no accusation and no queue vocabulary. */
export function expectFriendly(text: string) {
  expect(text).not.toMatch(/tamper/i);
  expect(text).not.toMatch(/\btracks?\b/i);
  expect(text).not.toMatch(/\bclass\b/i);
  expect(text).toMatch(/normal after installing a hook tool/);
  expect(text).toMatch(/run code at the next git command/);
  expect(text).toContain('surface accept --by owner');
  expect(text).toMatch(/Nothing changed/);
}
