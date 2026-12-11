// =============================================================
// queueCloudTracksProject.ts: the temporary repo with a fake origin, the queue and the fake routine endpoint for the
// queueCloudTracks*.test.ts files, moved out of queueCloudTracks.test.ts when it was split (TEST-SPLIT-1).
// No real session starts here.
// =============================================================
import { afterAll } from 'vitest';
import { copyRepoWithOrigin } from '../../../__tests__/fixtures/gitTemplate';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

export type Task = Record<string, unknown> & { id: string; status: string; cloud?: Record<string, string> };
export type Queue = { tasks: Task[]; resolved?: string[]; projects?: object };

export const NOW = '2026-11-07T10:00:00.000Z';
const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..', 'plugin');
const SCRIPTS = path.join(ROOT, 'scripts', 'orchestrator');
const ID = ['-c', 'user.email=t@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false'];

export const o = (id: string, extra: object = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: 'app',
  class: 'K',
  status: 'waiting',
  mission: `Mission for ${id}.`,
  value: 5,
  content_min: 30,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  owner_db: [],
  shared_patch: [],
  project: 'app',
  feature: 'x',
  ...extra,
});

// ---- The commands against a temporary repo with a fake origin -------------------------------------------------------
export const cleanup: string[] = [];
export function registerCleanup(): void {
  afterAll(() => {
    for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  });
}
export const tmp = (prefix: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanup.push(d);
  return d;
};

/** A repo with a bare origin, a queue with the given tasks and the given config. */
export function project(tasks: Task[], config: object = {}, extraEnv: Record<string, string> = {}) {
  const origin = tmp('queue-ct-origin-');
  const repo = tmp('queue-ct-repo-');
  const folder = tmp('queue-ct-folder-');
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  copyRepoWithOrigin(repo, origin, { branch: 'main', files: { 'README.md': 'start\n' }, message: 'start' });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ features: { cloud: true }, ...config }));
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: NOW, limits: {}, next_migr: 1, resolved: [], tasks }),
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_CONFIG: configFile,
    QUEUE_FOLDER: folder,
    QUEUE_GIT: repo,
    QUEUE_ROOT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_SCRATCHPAD: path.join(folder, 'scratch'),
    RAVENSEAT_CLOUD_TOKEN: undefined,
    // A path that does not exist: claude counts as not installed, so no test runs the real one.
    QUEUE_CLOUD_FAKE_CLAUDE: path.join(folder, 'no-claude.cjs'),
    ...extraEnv,
  };
  const script = (name: string, args: string[], more: object = {}) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, name), ...args], {
      encoding: 'utf8',
      env: { ...env, ...more },
      cwd: repo,
    });
    return { code: r.status, out: r.stdout, error: r.stderr };
  };
  const run = (...args: string[]) => script('queue.mjs', args);
  /** The same, without blocking this process: the fake endpoint lives here. */
  const runAsync = (args: string[], more: object = {}) =>
    new Promise<{ code: number | null; out: string; error: string }>((resolve) => {
      const c = spawn(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), ...args], {
        env: { ...env, ...more },
        cwd: repo,
      });
      let out = '';
      let error = '';
      c.stdout.on('data', (x) => (out += x));
      c.stderr.on('data', (x) => (error += x));
      c.on('close', (code) => resolve({ code, out, error }));
    });
  const task = (id: string): Task =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue).tasks.find((x) => x.id === id)!;
  /** What a cloud session does: a branch from the pushed base with a change, and (optionally) the finish marker. */
  const cloudPush = (branch: string, file: string, marker: string | null) => {
    g(['checkout', '-q', '-b', 'cloud-work', 'origin/main']);
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), 'from the cloud\n');
    g(['add', '--', file]);
    g(['commit', '-q', '-m', `edit ${file}`]);
    if (marker) g(['commit', '-q', '--allow-empty', '-m', marker]);
    g(['push', '-q', 'origin', `cloud-work:refs/heads/${branch}`]);
    const sha = g(['rev-parse', 'HEAD']);
    g(['checkout', '-q', 'main']);
    g(['branch', '-q', '-D', 'cloud-work']);
    return sha;
  };
  return { repo, folder, configFile, g, run, runAsync, script, task, cloudPush };
}

/** A local stand-in for the routine endpoint. */
export async function fakeEndpoint(status: number, body: object | string, headers: Record<string, string> = {}) {
  const calls: { auth?: string; body: string }[] = [];
  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (x) => (text += x));
    req.on('end', () => {
      calls.push({ auth: req.headers.authorization, body: text });
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/fire`, calls, close: () => new Promise((r) => server.close(r)) };
}

const FUTURE = () => new Date(Date.now() + 3_600_000).toISOString();
export const pause = (folder: string) =>
  fs.writeFileSync(path.join(folder, 'usage-limit.json'), JSON.stringify({ until: FUTURE(), type: 'seven_day', source: 'test' }));
