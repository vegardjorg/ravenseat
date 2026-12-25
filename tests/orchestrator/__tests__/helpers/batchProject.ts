// =============================================================
// batchProject.ts: the temporary project the batch merge tests build (LESS-BATCH-TEST-1).
//
// Five files run `merge --batch` on the same small project: a repo on develop, tracks in review, a config and an injected
// gate. The shared parts are here. Each file keeps its own git init line (eslint-rules/no-raw-git-init-in-tests.mjs counts
// them per file), its runner text, its config and what it reads back. batchMerge.test.ts copies a template repo and writes
// its queue and commits by hand, so it uses the small parts only, not batchProject().
// =============================================================
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

import { seedQueue } from './seedQueue';

export type Task = Record<string, unknown> & { id: string; status: string };
type Fields = Record<string, unknown>;
type Files = Record<string, string>;
type Git = (args: string[]) => string;

export const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
export const QUEUE = path.join(ORCH, 'queue.mjs');
export const MERGE_LOCK = path.join(ORCH, 'lib', 'mergeLock.js');
export const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

/** A list of paths that are removed after the calling test file. Call it at the top level of the file. */
export function registerTempCleanup(): string[] {
  const list: string[] = [];
  afterAll(() => {
    for (const m of list) {
      try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
    }
  });
  return list;
}

/** spawnSync's result without blocking the worker, so tests can run side by side. `timeout` kills the child as spawnSync did. */
export function spawnAsync(cmd: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout?: number }) {
  const { timeout, ...rest } = options;
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    // hermetic-env: options.env is required by this helper's signature and goes in through `rest` (every caller passes cleanEnv)
    const child = spawn(cmd, args, { ...rest, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = timeout ? setTimeout(() => child.kill(), timeout) : null;
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
    child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ status: null, stdout, stderr: stderr + String(e) }); });
    child.on('close', (status) => { if (timer) clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

/**
 * The environment a child gets: the test identity, and none of the caller's GIT_*, QUEUE_* or RAVENSEAT_* settings
 * (`keepRavenseat` lets RAVENSEAT_* through). NODE_OPTIONS stays as the run set it, with the hidden-window preload
 * (vitest.config.mjs, lib/hideWindows.cjs): removing it opened a console window for every git and gate child on Windows
 * (TEST-HYGIENE-BUGS-1, audit 18.12 1.5).
 */
export function cleanEnv(extra: Record<string, string>, { keepRavenseat = false } = {}): NodeJS.ProcessEnv {
  const drop = keepRavenseat ? /^(GIT_|QUEUE_)/ : /^(GIT_|QUEUE_|RAVENSEAT_)/;
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.test(k))),
    GIT_AUTHOR_NAME: 'queue-test', GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
    GIT_COMMITTER_NAME: 'queue-test', GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
    ...extra,
  };
}

/** Git in `repo` with the test identity; returns the trimmed output, throws on a red exit. */
export const gitIn = (repo: string, env = cleanEnv): Git => (args) =>
  execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: env({}), windowsHide: true }).trim();

/** A new temporary folder with an empty `repo` in it, not a git repo yet: the caller runs its own git init. */
export function tempRepo(prefix: string, temporary: string[]) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  return { folder, repo, g: gitIn(repo) };
}

/** Writes queue.config.json (base gate and evidence off, the test identity allowed) with `extra` over it; returns the file. */
export function writeConfig(folder: string, extra: Fields): string {
  const file = path.join(folder, 'queue.config.json');
  fs.writeFileSync(file, JSON.stringify({
    baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' },
    identity: { allow: ['queue-test@example.invalid'] }, ...extra,
  }));
  return file;
}

/** The variables that point queue.mjs at the project; the run times come from the project's file, never the caller's log (MB-1). */
export const queueVars = (folder: string, repo: string, configFile: string): Record<string, string> => ({
  QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
  QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  QUEUE_LOAD: 'free=100,cpu=5', QUEUE_WAIT: 'off', RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'),
});

/** Task `id` in review on queue/<id>, receive's gate green on `tip`; `n` is its place in the delivery order. */
export const reviewTask = (id: string, files: Files, tip: string, n: number, fields: Fields = {}) => ({
  id, title: `Task ${id}`, domain: 'dom', class: 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
  depends_on: [], waiting_on: [], owned_files: Object.keys(files), started: '2026-01-01T00:00:00.000Z',
  delivered: `2026-01-01T00:0${n}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip }, ...fields,
}) as Task;

/** A task as queue.json has it now. */
export const findTask = (folder: string, id: string) =>
  (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((t) => t.id === id) as Task;

/** Runs a node script and gives its exit code and its output, stdout first. */
export async function runScript(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number }) {
  const r = await spawnAsync(process.execPath, args, options);
  return { code: r.status, out: r.stdout + r.stderr };
}

/** The non-empty lines of a file; none when it does not exist. */
export const linesOf = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').filter(Boolean);

/**
 * The project in a repo from tempRepo() that the caller has run git init in: `files` committed on develop, an empty queue,
 * the config and the runner. `runner` is the injected gate's source; with `injected` false the real gate runs.
 */
export function batchProject(
  { folder, repo, g }: { folder: string; repo: string; g: Git },
  { files = { 'shared.txt': 'base\n' }, config = {}, runner, injected = true, vars = {} }: { files?: Files; config?: Fields; runner: string; injected?: boolean; vars?: Record<string, string> },
) {
  const commit = (add: Files, message: string) => {
    for (const [f, text] of Object.entries(add)) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), text);
    }
    g(['add', '--', ...Object.keys(add)]);
    g(['commit', '-q', '-m', message]);
  };
  commit(files, 'start');
  const tasks: Task[] = [];
  // seedQueue validates each task as `add` would and writes the queue file the way the CLI does (SEED-QUEUE-2).
  const writeQueue = () =>
    seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  writeQueue();
  const runnerFile = path.join(folder, 'runner.mjs');
  fs.writeFileSync(runnerFile, runner);
  const env = cleanEnv({
    ...queueVars(folder, repo, writeConfig(folder, config)),
    QUEUE_GATE_QUEUE: 'off', QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
    ...(injected ? { QUEUE_MERGE_RUNNING: runnerFile } : {}), ...vars,
  });
  const run = (...args: string[]) => runScript([QUEUE, ...args], { env, cwd: repo, timeout: 200_000 });
  const find = (id: string) => findTask(folder, id);
  /** A track in review: branch queue/<id> from develop with the files committed, its quick gate green on its tip. */
  const track = (id: string, add: Files, fields: Fields = {}) => {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    commit(add, `feat: ${id}`);
    g(['switch', '-q', 'develop']);
    const tip = g(['rev-parse', `queue/${id}`]);
    tasks.push(reviewTask(id, add, tip, tasks.length, fields));
    writeQueue();
    return tip;
  };
  return { folder, repo, g, tasks, writeQueue, env, run, find, track, commit };
}
