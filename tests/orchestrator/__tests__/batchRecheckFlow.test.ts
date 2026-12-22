// =============================================================
// batchRecheckFlow.test.ts: merge --batch asks again, under the merge lock, whether each task may still land
// (BATCH-RECHECK-1). The rules themselves are unit tested in lib/__tests__/batchRecheck.test.ts; here only the real entry.
//
// Locks: (1) a task parked while the batch gate runs does not land, the output names it and the reason, and the rest is
// gated once more without it and lands; (2) a task that got a new commit while the gate ran does not land, also through
// a merge lock that was held for a moment, and a rest too small for a batch stays in review with its own next command.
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

const ORCHESTRATOR = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

/** The environment a child gets: the test identity, and none of the caller's GIT_* or QUEUE_* settings. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) env[k] = v;
  const who = { NAME: 'queue-test', EMAIL: 'queue-test@example.invalid' };
  return {
    ...env,
    GIT_AUTHOR_NAME: who.NAME, GIT_AUTHOR_EMAIL: who.EMAIL, GIT_COMMITTER_NAME: who.NAME, GIT_COMMITTER_EMAIL: who.EMAIL,
    ...extra,
  };
}

/**
 * A temporary project on develop with tracks in review and an injected green gate. `atGate` is done once, while the
 * first batch gate runs: `patch` fields on tasks in queue.json, a new commit on `commitOn`'s branch, and `holdLock`
 * (the merge lock taken for the test's own live process, which gives it back).
 */
function project() {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bm-recheck-')));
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
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' },
      identity: { allow: ['queue-test@example.invalid'] },
    }),
  );
  const steps = path.join(folder, 'steps.log');
  const spec = path.join(folder, 'at-gate.json');
  const runnerFile = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runnerFile,
    [
      "import fs from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "import { createRequire } from 'node:module';",
      `const [folder, repo, steps, spec, lock, ID] = ${JSON.stringify([folder, repo, steps, spec, path.join(ORCHESTRATOR, 'lib', 'mergeLock.js'), ID])};`,
      "const git = (...args) => spawnSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8' }).stdout.trim();",
      'export default ({ step }) => {',
      "  fs.appendFileSync(steps, step + '\\n');",
      "  if (step === 'batch-gate' && fs.existsSync(spec)) {",
      "    const x = JSON.parse(fs.readFileSync(spec, 'utf8'));",
      '    fs.rmSync(spec);',
      "    const file = folder + '/queue.json';",
      "    const q = JSON.parse(fs.readFileSync(file, 'utf8'));",
      '    for (const t of q.tasks) Object.assign(t, x.patch?.[t.id] ?? {});',
      '    fs.writeFileSync(file, JSON.stringify(q));',
      '    if (x.commitOn) {',
      "      const ref = 'refs/heads/queue/' + x.commitOn;",
      "      git('update-ref', ref, git('commit-tree', ref + '^{tree}', '-p', ref, '-m', 'more work'));",
      '    }',
      "    if (x.holdLock) createRequire(import.meta.url)(lock).acquire(folder, { task: 'SOLO', command: 'merge', pid: process.ppid, retryMs: 0 });",
      '  }',
      "  return { code: 0, out: 'ALL GREEN' };",
      '};',
      '',
    ].join('\n'),
  );
  const env = cleanEnv({
    QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5', QUEUE_WAIT: 'off', QUEUE_GATE_QUEUE: 'off', QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'), QUEUE_MERGE_RUNNING: runnerFile,
  });
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, [path.join(ORCHESTRATOR, 'queue.mjs'), ...args], { env, cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const timer = setTimeout(() => child.kill(), 200_000);
      child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
      child.stderr.setEncoding('utf8').on('data', (d: string) => { out += d; });
      child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, out: out + String(e) }); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
    });
  /** A track in review: branch queue/<id> from develop with one file committed, its quick gate green on its tip. */
  const track = (id: string) => {
    const file = `${id.toLowerCase()}.txt`;
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    fs.writeFileSync(path.join(repo, file), `${id}\n`);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: [file], started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${tasks.length}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip: g(['rev-parse', `queue/${id}`]) },
    } as Task);
    seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  };
  const find = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((t) => t.id === id) as Task;
  const start = g(['rev-parse', 'develop']);
  return {
    folder, g, run, track, find, start,
    atGate: (x: Record<string, unknown>) => fs.writeFileSync(spec, JSON.stringify(x)),
    gates: () => fs.readFileSync(steps, 'utf8').split('\n').filter((s) => s === 'batch-gate').length,
    landed: () => g(['log', '--first-parent', '--format=%s', `${start}..develop`]).split('\n').filter(Boolean).reverse(),
  };
}

describe('BATCH-RECHECK-1: merge --batch looks at each task again right before it lands', { concurrent: true, timeout: 240_000 }, () => {
  it('a task parked while the gate ran does not land; the rest is gated again without it and lands', async () => {
    const p = project();
    for (const id of ['A', 'B', 'C']) p.track(id);
    p.atGate({ patch: { A: { parked: { by: 'owner', at: '2026-01-02T00:00:00.000Z', reason: 'two open findings' } } } });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(p.landed(), r.out).toEqual(["Merge branch 'queue/B' into develop", "Merge branch 'queue/C' into develop"]);
    expect(r.out).toMatch(/NOT MERGED A: held in review by owner since [^\n]*: two open findings/);
    expect(r.out).toMatch(/B, C: the gate runs once more, without A/);
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(r.code, r.out).toBe(0);
    expect(p.gates()).toBe(2);
    expect(p.find('A').status).toBe('review');
    for (const id of ['B', 'C']) expect(p.find(id).status).toBe('done');
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
  });

  it('a new commit while the gate ran keeps the task out, after waiting for a merge lock held for a moment; nothing lands', async () => {
    const p = project();
    for (const id of ['A', 'B']) p.track(id);
    p.atGate({ commitOn: 'B', holdLock: true });
    const lock = path.join(p.folder, '.mergeLock');
    let seen = false;
    const poll = setInterval(() => {
      if (seen || !fs.existsSync(lock)) return;
      seen = true;
      setTimeout(() => fs.rmSync(lock, { recursive: true, force: true }), 1500);
    }, 50);
    const r = await p.run('merge', '--batch', 'A', 'B');
    clearInterval(poll);
    expect(r.out).toMatch(/The merge lock is held by merge SOLO [^\n]*waiting up to \d+ s/);
    expect(r.out).toMatch(/NOT MERGED B: its branch has new commits since the gate/);
    expect(r.out).toMatch(/A stays in review[^\n]*merge A/);
    expect(r.code).toBe(1);
    expect(p.landed()).toEqual([]);
    expect(p.gates()).toBe(1);
    for (const id of ['A', 'B']) expect(p.find(id).status).toBe('review');
    expect(fs.existsSync(path.join(p.folder, 'merge-state---batch.json'))).toBe(false);
    expect(fs.existsSync(lock)).toBe(false);
  });
});
