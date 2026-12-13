// =============================================================
// batchUserWork.test.ts: merge --batch checks the user's own work in the main checkout before any gate runs, and again
// before its fast-forward (LOG-11, BATCH-USERWORK-1).
//
// Why: the batch matched dirty paths exactly, so an incoming file under a wholly untracked folder ("?? newdir/") passed
// the check, the batch gate ran, and the fast-forward failed after it; staged changes were not checked at all. The solo
// merge has one check for both (lib/mergeUserWork.js checkUserWork) with its own texts.
// Locks: (1) a staged change stops merge --batch before any gate with the solo merge's text, nothing moves; (2) an
// uncommitted change in a file a batch task changes stops it the same way; (3) an untracked file a task adds, inside an
// untracked folder, stops it before any gate; (4) another file in that folder does not; (5) work that appears after
// the gate stops the fast-forward, keeps the green batch, and `merge --batch --resume` lands it once settled.
// Temporary queues and repos only (QUEUE_FOLDER, QUEUE_GIT), the gate an injected runner (QUEUE_MERGE_RUNNING).
// =============================================================
/* e2e-ok: runs merge --batch as a process in temporary repos */
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { seedQueue } from './helpers/seedQueue';

type Task = Record<string, unknown> & { id: string; status: string };

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

/** spawnSync's result without blocking the worker. */
function spawnAsync(cmd: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout?: number }) {
  const { timeout, ...rest } = options;
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    // hermetic-env: options.env is required by this helper's signature and goes in through `rest` (every caller passes cleanEnv)
    const child = spawn(cmd, args, { ...rest, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = timeout ? setTimeout(() => child.kill(), timeout) : null;
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
    child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ status: null, stdout, stderr: stderr + String(e) }); });
    child.on('close', (status) => { if (timer) clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

/** The environment a child gets: the test identity, and none of the caller's GIT_* or QUEUE_* settings. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    GIT_AUTHOR_NAME: 'queue-test',
    GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
    GIT_COMMITTER_NAME: 'queue-test',
    GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
    ...extra,
  };
}

/**
 * A temporary project on develop with tracks in review and an injected green gate that notes each step it runs. When
 * the file `dirty-at-gate` names a path, the batch gate writes that file into the main checkout (work that appears
 * while the gate runs).
 */
function project() {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bm-userwork-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'shared.txt'), 'base\n');
  g(['add', '--', 'shared.txt']);
  g(['commit', '-q', '-m', 'start']);
  const tasks: Task[] = [];
  const writeQueue = () =>
    seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  writeQueue();
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' },
      identity: { allow: ['queue-test@example.invalid'] },
    }),
  );
  const steps = path.join(folder, 'steps.log');
  const dirtyAt = path.join(folder, 'dirty-at-gate');
  const runnerFile = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runnerFile,
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      'export default ({ step }) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, step + '\\n');`,
      `  const dirtyAt = ${JSON.stringify(dirtyAt)};`,
      "  if (step === 'batch-gate' && fs.existsSync(dirtyAt)) {",
      "    const rel = fs.readFileSync(dirtyAt, 'utf8').trim();",
      '    fs.rmSync(dirtyAt);',
      `    fs.writeFileSync(path.join(${JSON.stringify(repo)}, rel), 'the user\\'s own work\\n');`,
      '  }',
      "  return { code: 0, out: 'ALL GREEN' };",
      '};',
      '',
    ].join('\n'),
  );
  const env = cleanEnv({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5',
    QUEUE_WAIT: 'off',
    QUEUE_GATE_QUEUE: 'off',
    QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'),
    QUEUE_MERGE_RUNNING: runnerFile,
  });
  const run = async (...args: string[]) => {
    const r = await spawnAsync(process.execPath, [QUEUE, ...args], { env, cwd: repo, timeout: 200_000 });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const ranSteps = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8') : '').split('\n').filter(Boolean);
  const find = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((t) => t.id === id) as Task;
  /** A track in review: branch queue/<id> from develop with the files committed, its quick gate green on its tip. */
  const track = (id: string, files: Record<string, string>) => {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), text);
    }
    g(['add', '--', ...Object.keys(files)]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
    const tip = g(['rev-parse', `queue/${id}`]);
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: Object.keys(files), started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${tasks.length}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip },
    } as Task);
    writeQueue();
    return tip;
  };
  const write = (rel: string, text = 'mine\n') => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  return { folder, repo, g, run, ranSteps, find, track, write, dirtyAt, start: g(['rev-parse', 'develop']) };
}

const batchSteps = (p: ReturnType<typeof project>) => p.ranSteps().filter((s) => s.startsWith('batch-'));

describe('LOG-11 / BATCH-USERWORK-1: merge --batch checks the checkout before any gate', { concurrent: true, timeout: 240_000 }, () => {
  it('a staged change stops the batch before any gate, with the solo merge text; nothing moves', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.write('a.txt', 'staged by the user\n');
    p.g(['add', '--', 'a.txt']);
    const r = await p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('Not merged: the checkout has staged changes that are not committed: a.txt');
    expect(r.out).toContain('Nothing was touched.');
    expect(batchSteps(p)).toEqual([]);
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
    expect(p.find('A').status).toBe('review');
  });

  it('uncommitted work in a tracked file a batch task changes stops it before any gate', async () => {
    const p = project();
    p.track('A', { 'shared.txt': 'from A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.write('shared.txt', 'the user edits it\n');
    const r = await p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('Not merged: the batch (A, B) changes files that have uncommitted work in this checkout: shared.txt');
    expect(batchSteps(p)).toEqual([]);
    expect(fs.readFileSync(path.join(p.repo, 'shared.txt'), 'utf8')).toBe('the user edits it\n');
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
  });

  it('an incoming file under a wholly untracked folder stops the batch before any gate', async () => {
    const p = project();
    p.track('A', { 'newdir/x.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.write('newdir/x.txt');
    // git status names the folder once ("?? newdir/"): the clash is behind that entry.
    expect(p.g(['status', '--porcelain'])).toBe('?? newdir/');
    const r = await p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('changes files that have uncommitted work in this checkout: newdir/x.txt (untracked)');
    expect(batchSteps(p)).toEqual([]);
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
  });

  it('another file in the same untracked folder is no conflict: the batch lands', async () => {
    const p = project();
    p.track('A', { 'newdir/x.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.write('newdir/y.txt');
    const r = await p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('BATCH DONE');
    expect(fs.readFileSync(path.join(p.repo, 'newdir', 'y.txt'), 'utf8')).toBe('mine\n');
    expect(p.find('A').status).toBe('done');
  });

  it('work that appears during the gate stops the fast-forward, keeps the green batch, and --resume lands it', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    fs.writeFileSync(p.dirtyAt, 'a.txt');
    const r = await p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('changes files that have uncommitted work in this checkout: a.txt (untracked)');
    expect(r.out).toMatch(/The green batch is kept: \S*\s?merge --batch --resume lands it/);
    expect(batchSteps(p)).toEqual(['batch-gate']);
    expect(p.g(['rev-parse', 'develop'])).toBe(p.start);
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(true);
    fs.rmSync(path.join(p.repo, 'a.txt'));
    const again = await p.run('merge', '--batch', '--resume', '--without-fill');
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('BATCH DONE');
    expect(batchSteps(p)).toEqual(['batch-gate']);
    expect(p.find('A').status).toBe('done');
  });
});
