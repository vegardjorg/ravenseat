// =============================================================
// routeFlow.test.ts: the client chosen for Build and Investigate (clientRoutes, ROUTE-BUILD-CLIENT-1) through the real fill,
// start and resume, with a launcher or a codex program that is a stand-in. Never a real codex. The rules themselves are
// tested without a process in lib/__tests__/clientRoutes.test.ts and routeCommand.test.ts.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT). Never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { seedQueue } from './helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

type Attempt = { client: string; state: string; routed?: { model: string | null } };
type Task = { id: string; status: string; client?: string; attempts: Attempt[] };

const LAUNCHER = [process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-1'}))"];
/** Codex with a launcher of the user's own, so nothing asks if codex is installed on this machine. */
const WITH_LAUNCHER = { tracks: { launchPrepareWorktree: false }, clients: { codex: { launch: LAUNCHER } } };

function setup(config: Record<string, unknown>, tasks: Record<string, unknown>[]) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'route-flow-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  copyRepo(repo, { branch: 'develop' });
  seedQueue(folder, { projects: {}, extra: { next_migr: 3600 }, now: '2026-01-01T00:00:00.000Z' });
  const configFile = path.join(folder, 'queue.config.json');
  const configure = (more: Record<string, unknown>) => fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', ...config, ...more }));
  configure({});
  const scratch = path.join(folder, 'scratch');
  // Without any codex of this machine: its folders leave PATH, and its keys and home are not passed on.
  const env = cleanGitEnv({ QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'), CODEX_HOME: path.join(folder, 'codex-home'), OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined });
  const pathName = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const has = (dir: string) => ['codex', 'codex.exe', 'codex.cmd'].some((f) => fs.existsSync(path.join(dir, f)));
  env[pathName] = (env[pathName] ?? '').split(path.delimiter).filter((d) => d && !has(d)).join(path.delimiter);
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
    return { code: r.status, out: r.stdout ?? '', all: (r.stderr ?? '') + (r.stdout ?? '') };
  };
  const taskOf = (id: string) => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks as Task[]).find((t) => t.id === id) as Task;
  const launchOf = (name: string) => fs.readFileSync(path.join(scratch, `launch-${name}.json`), 'utf8');
  /** A codex first on PATH that only answers the question whether it is signed in. */
  const signedOutCodex = () => {
    const bin = path.join(folder, 'bin');
    const js = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    fs.mkdirSync(path.dirname(js), { recursive: true });
    fs.writeFileSync(js, "console.error('Not logged in');\nprocess.exit(1);\n");
    fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 1\r\n');
    fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\necho "Not logged in" >&2\nexit 1\n', { mode: 0o755 });
    env[pathName] = `${bin}${path.delimiter}${env[pathName]}`;
  };
  const added = run('add', '--approved', '--json', JSON.stringify({ tasks: tasks.map((t) => ({ title: `Task ${t.id}`, domain: `dom-${t.id}`, class: 'K', mission: `The mission for ${t.id}.`, value: 6, content_min: 100, done_when: 'node -v', ...t })) }));
  expect(added.code, added.all).toBe(0);
  return { run, configure, taskOf, launchOf, scratch, repo, signedOutCodex };
}

const agentLineOf = (out: string, id: string) => out.split('\n').some((l) => l.includes(`You are track ${id} `));

describe('a client chosen for Build and Investigate (ROUTE-BUILD-CLIENT-1)', () => {
  it('acceptance 1 and 5: fill starts a task without a client with Codex and sends no Claude model; one that names a client keeps it', () => {
    const p = setup({ ...WITH_LAUNCHER, clientRoutes: { build: 'codex' }, models: { byClass: { K: 'opus' } } }, [{ id: 'FREE' }, { id: 'MINE', client: 'claude' }]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^LAUNCHED FREE \(/m);
    expect(agentLineOf(r.out, 'FREE')).toBe(false);
    expect(p.taskOf('FREE')).toMatchObject({ status: 'running', attempts: [{ client: 'codex', routed: { model: null } }] });
    expect(p.taskOf('FREE')).not.toHaveProperty('client');
    expect(JSON.parse(p.launchOf('FREE'))).toMatchObject({ client: 'codex' });
    expect(p.launchOf('FREE')).not.toMatch(/opus|sonnet|haiku/i);

    expect(agentLineOf(r.out, 'MINE')).toBe(true);
    expect(r.out).not.toMatch(/LAUNCHED MINE/);
    expect(p.taskOf('MINE')).toMatchObject({ client: 'claude', attempts: [{ client: 'claude' }] });
    expect(p.taskOf('MINE').attempts[0]).not.toHaveProperty('routed');
  }, 120_000);

  it('start follows the choice with its model, and a later round stays with that client when the choice is taken away', () => {
    const p = setup({ ...WITH_LAUNCHER, clientRoutes: { investigate: { client: 'codex', model: 'gpt-5' } } }, [{ id: 'ASK', class: 'U' }]);
    const r = p.run('start', 'ASK', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^LAUNCHED ASK \(/m);
    expect(JSON.parse(p.launchOf('ASK'))).toMatchObject({ client: 'codex', model: 'gpt-5' });

    p.configure({ clientRoutes: {} });
    expect(p.run('attempt', 'close', 'ASK', '--outcome', 'interrupted').code).toBe(0);
    const branch = spawnSync('git', ['-C', p.repo, 'branch', 'queue/ASK'], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true });
    expect(branch.status, branch.stderr).toBe(0);
    const again = p.run('resume', 'ASK', '--reason', 'context', '--scratchpad', p.scratch);
    expect(again.code, again.all).toBe(0);
    expect(again.out).toMatch(/^LAUNCHED ASK-r1 \(/m);
    expect(JSON.parse(p.launchOf('ASK-r1'))).toMatchObject({ client: 'codex', model: 'gpt-5' });
    expect(p.taskOf('ASK').attempts.at(-1)).toMatchObject({ client: 'codex', routed: { model: 'gpt-5' } });
  }, 120_000);

  it('acceptance 4: Codex is not here: fill leaves the task to the client that leads, with one line saying why', () => {
    const p = setup({ clientRoutes: { build: 'codex' } }, [{ id: 'FREE' }]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out.match(/^FREE: Codex cannot do this now: .+\. Claude does it\.$/gm)).toHaveLength(1);
    expect(agentLineOf(r.out, 'FREE')).toBe(true);
    expect(p.taskOf('FREE')).toMatchObject({ status: 'running', attempts: [{ client: 'claude' }] });
    expect(p.taskOf('FREE').attempts[0]).not.toHaveProperty('routed');
  }, 120_000);

  it('acceptance 4: Codex is signed out: start does the same and says that', () => {
    const p = setup({ clientRoutes: { build: 'codex' } }, [{ id: 'FREE' }]);
    p.signedOutCodex();
    const r = p.run('start', 'FREE', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^FREE: Codex cannot do this now: it is not signed in\. Claude does it\.$/m);
    expect(p.taskOf('FREE')).toMatchObject({ status: 'running', attempts: [{ client: 'claude' }] });
  }, 120_000);

  it('a name in the file that is no client: the leader builds, and the line names the mistake', () => {
    const p = setup({ clientRoutes: { build: 'codexx' } }, [{ id: 'FREE' }]);
    const r = p.run('fill', '--scratchpad', p.scratch);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^FREE: the choice on the Routing tab is wrong, so Claude does it: clientRoutes\.build names the unknown client "codexx"/m);
    expect(agentLineOf(r.out, 'FREE')).toBe(true);
  }, 120_000);
});
