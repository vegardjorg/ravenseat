// =============================================================
// clientLaunchFill-e2e.test.ts: smoke test of the CLIENT-LAUNCH-1 wiring in cli/run.mjs (CLIENT-LAUNCH-WIRE-1, review M2).
// `ravenseat fill` against a temporary queue and repo: with clients.codex.autoLaunch on, launchDescriptors launches the
// Codex U task through clients.codex.launch (CLN.plan, launchCfg) while the Claude task keeps its Agent line; a failing
// launcher puts the Codex task back to waiting with the attempt closed as launch-failed (CLN.applyLaunchFailed).
// The launcher is an injected `node -e` one-liner, never a real codex.
// =============================================================
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnvNoGit } from './helpers/runNode';

const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const GIT_ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

type Attempt = { state?: string; outcome?: string; session_id?: string };
type Task = { id: string; status: string; attempts?: Attempt[] };

function fill(launch: string[]) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-client-fill-')));
  temps.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const gitEnv = cleanEnvNoGit();
  const git = (args: string[]) => execFileSync('git', ['-C', repo, ...GIT_ID, ...args], { env: gitEnv, stdio: 'ignore', timeout: 30_000 });
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
  git(['add', 'README.md']);
  git(['commit', '-q', '-m', 'init']);
  const task = (id: string, extra: object) => ({ id, title: id, domain: id.toLowerCase(), class: 'K', status: 'waiting', mission: 'x', waiting_on: [], ...extra });
  const queue = {
    tasks: [task('CL', {}), task('CX', { client: 'codex', class: 'U' })],
    question: {},
    resolved: [],
    resolutions: {},
    limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 },
  };
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify(queue, null, 2));
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      gateEvidence: { mode: 'off' },
      baseGate: { enabled: false },
      gitSurface: 'off',
      tracks: { launchPrepareWorktree: false },
      clients: { codex: { autoLaunch: true, launch } },
    }),
  );
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_WAIT: 'off',
    RAVENSEAT_HOST: 'claude',
    TZ: 'UTC',
  });
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(scratch);
  return new Promise<{ code: number | null; out: string; tasks: Task[] }>((resolve) => {
    execFile(process.execPath, [QUEUE_MJS, 'fill', '--scratchpad', scratch], { cwd: repo, env, timeout: 90_000, encoding: 'utf8' }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
      const tasks = (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks;
      resolve({ code, out: `${stdout ?? ''}\n${stderr ?? ''}`, tasks });
    });
  });
}

const byId = (tasks: Task[], id: string) => tasks.find((t) => t.id === id) as Task;

describe('fill launches a Codex task through its client next to Claude agents (CLIENT-LAUNCH-1)', { concurrent: true, timeout: 120_000 }, () => {
  it('a ready Codex U task is launched with clients.codex.launch; the Claude task keeps its Agent line', async () => {
    const r = await fill([process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-1'}))"]);
    expect(r.out).toMatch(/LAUNCHED CX \(/);
    expect(r.out).not.toMatch(/LAUNCHED CL/);
    const sameTurn = r.out.slice(r.out.indexOf('Start these in the SAME turn'));
    expect(sameTurn).toContain('You are track CL ');
    expect(sameTurn).not.toContain('You are track CX ');
    expect(byId(r.tasks, 'CX').status).toBe('running');
    expect(byId(r.tasks, 'CX').attempts?.at(-1)).toMatchObject({ state: 'running', session_id: 'cx-1' });
    expect(byId(r.tasks, 'CL').status).toBe('running');
  });

  it('a failing launcher puts the Codex task back to waiting with the attempt closed as launch-failed', async () => {
    const r = await fill([process.execPath, '-e', 'process.exit(3)']);
    expect(r.out).toContain('LAUNCH FAILED CX');
    expect(r.code).toBe(1);
    expect(byId(r.tasks, 'CX').status).toBe('waiting');
    expect(byId(r.tasks, 'CX').attempts?.at(-1)).toMatchObject({ outcome: 'launch-failed' });
    expect(byId(r.tasks, 'CL').status).toBe('running');
  });
});
