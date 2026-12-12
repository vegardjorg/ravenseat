// =============================================================
// gateInFlow.test.ts: `gates.mjs --quick --in <id>` runs the gates in that task's worktree, started from the project root.
//
// Locks (PERM-2): the gate command runs in the task's worktree (found the way receive finds it: the task's branch
// checked out), not in the folder the command was started from; an unknown id and a task without a worktree end with
// exit 1 and the reason, and no gate command runs; --in together with --cwd is refused. Real gates.mjs, real git.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { cleanEnv } from './helpers/runNode';

const HERE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const GATES = path.join(HERE, 'gates.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either. */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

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

/** Writes the folder it runs in to the file named first. */
const WHERE = "require('node:fs').appendFileSync(process.argv[2], process.cwd() + '\\n');\n";

function project() {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-in-flow-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  const seen = path.join(folder, 'seen.txt');
  for (const d of [repo, data]) fs.mkdirSync(d);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() });
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'where.cjs'), WHERE);
  g(['add', '--', 'where.cjs']);
  g(['commit', '-q', '-m', 'start']);
  const worktree = path.join(folder, 'wt-T');
  g(['worktree', 'add', '-q', '-b', 'queue/T', worktree]);
  g(['branch', 'queue/U']);
  fs.writeFileSync(
    path.join(data, 'queue.json'),
    JSON.stringify({ limits: {}, resolved: [], projects: {}, tasks: [{ id: 'T', status: 'active' }, { id: 'U', status: 'active' }] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', gates: { quick: [`node where.cjs ${JSON.stringify(seen)}`] } }));
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    QUEUE_GATE_QUEUE: 'off',
    QUEUE_LOAD: 'free=50',
  };
  delete env.QUEUE_GATE_QUEUE_DIR;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [GATES, '--quick', ...args], { env: env as NodeJS.ProcessEnv, cwd: repo, encoding: 'utf8', timeout: 60_000 });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const folders = () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split(/\r?\n/) : []);
  return { repo, worktree, run, folders };
}

// .native expands a Windows 8.3 short name (CI's tmpdir is C:\Users\RUNNER~1\...); the JS realpathSync keeps it.
const same = (a: string, b: string) => fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase();

describe('gates --quick --in <id>', () => {
  it('runs the gate commands in the task\'s worktree, started from the project root', () => {
    const p = project();
    const r = p.run('--in', 'T');
    expect(r.code, r.out).toBe(0);
    const ran = p.folders();
    expect(ran).toHaveLength(1);
    expect(same(ran[0], p.worktree)).toBe(true);
  });

  it('without --in it still runs where it was started (unchanged)', () => {
    const p = project();
    const r = p.run();
    expect(r.code, r.out).toBe(0);
    expect(same(p.folders()[0], p.repo)).toBe(true);
  });

  it('an unknown id: exit 1 with the reason, nothing runs', () => {
    const p = project();
    const r = p.run('--in', 'NOPE');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Unknown task NOPE/);
    expect(p.folders()).toEqual([]);
  });

  it('a task without a worktree: exit 1 with the reason, nothing runs', () => {
    const p = project();
    const r = p.run('--in', 'U');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Task U has no worktree/);
    expect(p.folders()).toEqual([]);
  });

  it('a task whose branch is checked out in the main checkout: exit 1, nothing runs (review PERM-2 M1)', () => {
    const p = project();
    execFileSync('git', ['-C', p.repo, 'switch', '-q', 'queue/U'], { stdio: 'ignore', env: childEnv() });
    const r = p.run('--in', 'U');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/main checkout/);
    expect(p.folders()).toEqual([]);
  });

  it('--in with --cwd, or without an id, is a usage error', () => {
    const p = project();
    expect(p.run('--in', 'T', '--cwd', p.repo).code).toBe(2);
    expect(p.run('--in').code).toBe(2);
    expect(p.folders()).toEqual([]);
  });
});
