// =============================================================
// queueAttemptProject.ts: shared temporary-project harness for the queueAttempt*.test.ts files (TSP-5).
//
// Uses the shared git template (fixtures/gitTemplate.ts) and a scrubbed hermetic env (helpers/runNode.ts cleanEnv)
// so each split file runs fast on its own worker and passes HE-1 (redteam/hermeticEnv.test.ts) with zero hits.
// =============================================================
import { afterAll } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from '../fixtures/gitTemplate';
import { cleanEnv } from './runNode';

export type Attempt = Record<string, unknown> & { id: string; state: string; round: number };
export type Task = Record<string, unknown> & { id: string; status: string; attempts?: Attempt[] };
export type Run = { code: number | null; out: string; error: string };

export const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
export const SCRIPTS = path.join(ROOT, 'scripts', 'orchestrator');
export const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temporary: string[] = [];

export function trackTemp(dir: string): string {
  temporary.push(dir);
  return dir;
}

export function registerTempCleanup(): void {
  afterAll(() => {
    for (const m of temporary) {
      try {
        fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch {
        /* left for the OS */
      }
    }
    // Many real repos to remove, and Windows is slow at it under load.
  }, 120_000);
}

export const task = (id: string, over: Record<string, unknown> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `domain-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `Mission text for ${id}.`,
  value: 5,
  owned_files: [`src/${id}.ts`],
  ...over,
});

export function project(tasks: Task[], config: Record<string, unknown> = {}) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-at-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  const gitEnv = cleanGitEnv();
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  copyRepo(repo, { branch: 'main', files: { 'README.md': 'start\n' }, message: 'start' });
  const file = path.join(folder, 'queue.json');
  fs.writeFileSync(
    file,
    JSON.stringify({ tasks, limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 }, next_migr: 100, resolved: [] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', ...config }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const timeLog = path.join(folder, 'times.jsonl');
  const transcripts = path.join(folder, 'transcripts');
  const env = cleanEnv({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: timeLog,
    QUEUE_TRANSCRIPTS: transcripts,
    QUEUE_SCRATCHPAD: scratch,
    QUEUE_LOAD: 'free=100',
    QUEUE_WAIT: 'off',
  });
  const queueArgs = (args: string[]) => [path.join(SCRIPTS, 'queue.mjs'), ...args];
  const run = (args: string[], cwd = folder): Run => {
    const r = spawnSync(process.execPath, queueArgs(args), { encoding: 'utf8', env, cwd });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  /** Several queue.mjs processes at the same time (real concurrency, not one after the other). */
  const concurrent = (list: string[][]) =>
    Promise.all(
      list.map(
        (args) =>
          new Promise<Run>((resolve) => {
            const c = spawn(process.execPath, queueArgs(args), { env, cwd: folder });
            let out = '';
            let error = '';
            c.stdout.on('data', (d) => (out += d));
            c.stderr.on('data', (d) => (error += d));
            c.on('close', (code) => resolve({ code, out, error }));
          }),
      ),
    );
  /** The real SubagentStart/SubagentStop hook with a hook payload on stdin. */
  const hook = (event: 'SubagentStart' | 'SubagentStop', payload: Record<string, unknown>) =>
    spawnSync(process.execPath, [path.join(SCRIPTS, 'hook-time.mjs')], {
      input: JSON.stringify({ hook_event_name: event, ...payload }),
      encoding: 'utf8',
      env,
      cwd: folder,
    });
  /** A transcript whose first message is the agent message for a prompt file (what hook-time reads the label from). */
  const transcript = (agent: string, trackId: string, at = 'fixed') => {
    const dir = at === 'fixed' ? path.join(transcripts, 'session', 'subagents') : at;
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, `agent-${agent}.jsonl`);
    const text = `Read ${path.join(scratch, `prompt-${trackId}.md`)} and follow it.`;
    fs.writeFileSync(
      p,
      JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: text } }) + '\n',
    );
    return p;
  };
  const queue = () => JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks: Task[]; changed?: string };
  const find = (id: string) => queue().tasks.find((x) => x.id === id) as Task;
  /** Edits queue.json directly (a test's way of aging a reservation). */
  const patch = (id: string, fn: (o: Task) => void) => {
    const q = queue();
    fn(q.tasks.find((x) => x.id === id) as Task);
    fs.writeFileSync(file, JSON.stringify(q));
  };
  /** A branch for the task, one commit ahead of main (what a track leaves). */
  const branch = (id: string) => {
    g(['branch', `queue/${id}`]);
    g(['checkout', '-q', `queue/${id}`]);
    fs.writeFileSync(path.join(repo, `${id}.txt`), 'work\n');
    g(['add', '--', `${id}.txt`]);
    g(['commit', '-q', '-m', `work on ${id}`]);
    g(['checkout', '-q', 'main']);
    return g(['rev-parse', `queue/${id}`]);
  };
  /** A worktree with the task's branch checked out (where receive runs the gates). */
  const worktree = (id: string) => {
    const wt = path.join(folder, `wt-${id}`);
    g(['worktree', 'add', '-q', wt, `queue/${id}`]);
    return wt;
  };
  const report = (dir: string, text: string) => {
    fs.mkdirSync(path.join(scratch, dir), { recursive: true });
    fs.writeFileSync(path.join(scratch, dir, 'track-result.md'), `${text}\n`);
  };
  return { folder, repo, scratch, file, timeLog, env, run, concurrent, hook, transcript, queue, find, patch, branch, worktree, report, g };
}

export const RESULT = (id: string, status = 'DONE') =>
  `RESULT status=${status} branch=queue/${id} commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-`;

export const startPayload = (agent: string, transcriptPath: string | null) => ({
  agent_id: agent,
  agent_type: 'ravenseat:track',
  ...(transcriptPath ? { agent_transcript_path: transcriptPath } : {}),
});
