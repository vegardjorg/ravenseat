// =============================================================
// testRun.test.ts: `ravenseat test <id> <files...>` (cli/testRun.mjs).
//
// Locks (PERM-2): a good file runs the configured runner (tests.runFiles) with the file, in the task's worktree, through
// the heavy slot; a path outside the worktree, a `..` part, a missing file and a name with a shell character (`;`) are
// refused before anything runs; no runner set names the setting; no files points at `gates --quick --in <id>`; the
// worktree lookup matches receive's (branch checked out, else detached at its tip). Real git for the flow cases.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const TEST_RUN = path.join(ORCH, 'cli', 'testRun.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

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

/** Writes its folder, its arguments and whether it ran under heavy (QUEUE_GATE_QUEUE=off from heavy) to SEEN_FILE. */
const SEEN = [
  "const fs = require('node:fs');",
  'fs.writeFileSync(process.env.SEEN_FILE, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), queue: process.env.QUEUE_GATE_QUEUE }));',
  '',
].join('\n');

function project(runFiles: string | null = 'node seen.cjs {files}') {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'test-run-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  const seen = path.join(folder, 'seen.json');
  const gateQueue = path.join(folder, 'gate-queue');
  for (const d of [repo, data]) fs.mkdirSync(d);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() });
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'seen.cjs'), SEEN);
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.test.ts'), '// a test\n');
  g(['add', '--', 'seen.cjs', 'src/a.test.ts']);
  g(['commit', '-q', '-m', 'start']);
  const worktree = path.join(folder, 'wt-T');
  g(['worktree', 'add', '-q', '-b', 'queue/T', worktree]);
  fs.writeFileSync(path.join(folder, 'outside.test.ts'), '// outside\n');
  fs.writeFileSync(
    path.join(data, 'queue.json'),
    JSON.stringify({ limits: {}, resolved: [], projects: {}, tasks: [{ id: 'T', status: 'active' }, { id: 'U', status: 'active' }] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', ...(runFiles === null ? {} : { tests: { runFiles } }) }));
  const env: Record<string, string | undefined> = childEnv({
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    QUEUE_GATE_QUEUE: 'on',
    QUEUE_GATE_QUEUE_DIR: gateQueue,
    SEEN_FILE: seen,
  });
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [TEST_RUN, ...args], { env: env as NodeJS.ProcessEnv, cwd: repo, encoding: 'utf8', timeout: 60_000 });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const seenRun = () => (fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen, 'utf8')) : null);
  return { folder, repo, worktree, gateQueue, run, seenRun };
}

// .native expands a Windows 8.3 short name (CI's tmpdir is C:\Users\RUNNER~1\...); the JS realpathSync keeps it.
const same = (a: string, b: string) => fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase();

describe('ravenseat test <id> <files>', () => {
  it('a good file runs the configured runner with the file, in the worktree, through the heavy slot', () => {
    const p = project();
    const r = p.run('T', 'src/a.test.ts');
    expect(r.code, r.out).toBe(0);
    const s = p.seenRun();
    expect(s, r.out).not.toBeNull();
    expect(same(s.cwd, p.worktree)).toBe(true);
    expect(s.args).toEqual(['src/a.test.ts']);
    // heavy gives its command QUEUE_GATE_QUEUE=off (the slot is its own), and the slot was taken in the gate queue folder.
    expect(s.queue).toBe('off');
    expect(fs.existsSync(p.gateQueue)).toBe(true);
    expect(fs.existsSync(path.join(p.gateQueue, 'slot-0'))).toBe(false);
  });

  it.each([
    ['outside the worktree', '../outside.test.ts'],
    ['a .. part', 'src/../../outside.test.ts'],
    ['an absolute path', '/etc/passwd'],
    ['a missing file', 'src/none.test.ts'],
    ['a ; in the name', 'src/a.test.ts;echo'],
    ['a space in the name', 'src/a b.test.ts'],
  ])('refuses %s, and nothing runs', (_what, file) => {
    const p = project();
    const r = p.run('T', file);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Refused/);
    expect(p.seenRun()).toBeNull();
  });

  it('no runner set: exit 1 naming tests.runFiles, nothing runs', () => {
    const p = project(null);
    const r = p.run('T', 'src/a.test.ts');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/tests\.runFiles/);
    expect(p.seenRun()).toBeNull();
  });

  it('no files: refused, pointing at the quick gate with --in', () => {
    const p = project();
    const r = p.run('T');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/gates --quick --in T/);
    expect(p.seenRun()).toBeNull();
  });

  it('an unknown task or one without a worktree: exit 1 with the reason; no id: usage, exit 2', () => {
    const p = project();
    expect(p.run('NOPE', 'src/a.test.ts').out).toMatch(/Unknown task NOPE/);
    const u = p.run('U', 'src/a.test.ts');
    expect(u.code).toBe(1);
    expect(u.out).toMatch(/Task U has no worktree/);
    expect(p.run().code).toBe(2);
    expect(p.seenRun()).toBeNull();
  });
});

describe('the pure parts', async () => {
  const T = await import('../../../../plugin/scripts/orchestrator/cli/testRun.mjs');

  it('runLine puts the files at {files}, or appends them; no runner gives null', () => {
    expect(T.runLine('npx vitest run {files} --reporter dot', ['a.test.ts', 'b/c.test.ts'])).toBe('npx vitest run a.test.ts b/c.test.ts --reporter dot');
    expect(T.runLine('npx vitest run', ['a.test.ts'])).toBe('npx vitest run a.test.ts');
    expect(T.runLine('', ['a.test.ts'])).toBeNull();
    expect(T.runLine(undefined, ['a.test.ts'])).toBeNull();
  });

  it('heavyArgv runs the line through queue.mjs heavy', () => {
    const argv = T.heavyArgv('npx vitest run a.test.ts', '/x');
    expect(argv.slice(1)).toEqual(['heavy', '--', 'npx vitest run a.test.ts']);
    expect(path.basename(argv[0])).toBe('queue.mjs');
  });

  it('findTrackWorktree: the checked-out branch, else detached at its tip, else the reason', () => {
    const porcelain = ['worktree /main', 'HEAD aaa', 'branch refs/heads/main', '', 'worktree /wt/T', 'HEAD bbb', 'branch refs/heads/queue/T', '', 'worktree /wt/D', 'HEAD ccc', 'detached', ''].join('\n');
    const tips: Record<string, string> = { 'queue/T': 'bbb', 'queue/D': 'ccc', 'own/X': 'ddd' };
    const tipOf = (b: string) => tips[b] ?? null;
    const tasks = [{ id: 'T' }, { id: 'D' }, { id: 'X', branch: 'own/X' }];
    expect(T.findTrackWorktree({ tasks, id: 'T', porcelain, tipOf }).folder).toBe(path.resolve('/wt/T'));
    const d = T.findTrackWorktree({ tasks, id: 'D', porcelain, tipOf });
    expect(d.folder).toBe(path.resolve('/wt/D'));
    expect(d.detached).toBe(true);
    expect(T.findTrackWorktree({ tasks, id: 'X', porcelain, tipOf }).error).toMatch(/own\/X/);
    expect(T.findTrackWorktree({ tasks, id: 'Q', porcelain, tipOf }).error).toMatch(/Unknown task Q/);
    expect(T.findTrackWorktree({ tasks, id: 'a;b', porcelain, tipOf }).error).toMatch(/not a task id/);
  });

  it('findTrackWorktree refuses the main checkout, even with the task branch checked out there', () => {
    const porcelain = ['worktree /main', 'HEAD aaa', 'branch refs/heads/queue/M', '', 'worktree /wt/T', 'HEAD bbb', 'branch refs/heads/queue/T', ''].join('\n');
    const tipOf = (b: string) => ({ 'queue/M': 'aaa', 'queue/T': 'bbb' } as Record<string, string>)[b] ?? null;
    const tasks = [{ id: 'M' }, { id: 'T' }];
    expect(T.findTrackWorktree({ tasks, id: 'M', porcelain, tipOf }).error).toMatch(/main checkout/);
    expect(T.findTrackWorktree({ tasks, id: 'T', porcelain, tipOf }).folder).toBe(path.resolve('/wt/T'));
  });

  it('checkFiles refuses a file name that starts with "-"', () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'test-run-dash-')));
    temporary.push(folder);
    fs.writeFileSync(path.join(folder, '-a.test.ts'), '');
    expect(T.checkFiles(folder, ['-a.test.ts'], { platform: 'linux' }).error).toMatch(/may not start with "-"/);
    expect(T.checkFiles(folder, ['--reporter=x'], { platform: 'linux' }).error).toMatch(/Refused/);
  });

  it('checkFiles on Windows reads a backslash as a slash; elsewhere it is refused', () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'test-run-files-')));
    temporary.push(folder);
    fs.mkdirSync(path.join(folder, 'src'));
    fs.writeFileSync(path.join(folder, 'src', 'a.test.ts'), '');
    expect(T.checkFiles(folder, ['src\\a.test.ts'], { platform: 'win32' })).toEqual({ files: ['src/a.test.ts'] });
    expect(T.checkFiles(folder, ['src\\a.test.ts'], { platform: 'linux' }).error).toMatch(/Refused/);
    expect(T.checkFiles(folder, ['src'], { platform: 'linux' }).error).toMatch(/not a file/);
  });
});
