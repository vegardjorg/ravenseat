/* e2e-ok: runs queue.mjs merge --batch in a temporary repo (BATCH-QUICK-1's gate set through the real CLI) */
// =============================================================
// batchQuick.test.ts: BATCH-QUICK-1 (owner 13.12). A merge --batch of tracks whose own class gate is quick (U, K, D not
// raised, no migration) runs the quick gate set on the batch tip when push.ciProof is on, never --full; the culprit
// search after a red batch uses the same set. ciProof off, a D+ task, a raised path or a migration keep --full.
// Temporary queues and repos only (QUEUE_FOLDER, QUEUE_GIT), the gate injected (QUEUE_MERGE_RUNNING). Never the main repo.
// =============================================================

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

type Task = Record<string, unknown> & { id: string; status: string };

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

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

/** A temporary project on develop; the injected gate logs each batch-gate's args and is red on a tip with broken.txt. */
function project(extra: Record<string, unknown>) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bq-')));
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
      baseBranch: 'develop', gates: { quick: ['node check.js'], full: ['node check.js', 'node suite.js'] }, baseGate: { enabled: false },
      gateEvidence: { mode: 'off' }, identity: { allow: ['queue-test@example.invalid'] }, ...extra,
    }),
  );
  const steps = path.join(folder, 'steps.jsonl');
  const runnerFile = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runnerFile,
    [
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
      'export default ({ step, tip, args }) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, JSON.stringify({ step, tip, args: args ?? [] }) + '\\n');`,
      "  if (step === 'batch-gate' || step === 'batch-files') {",
      "    const broken = spawnSync('git', ['-C', process.env.QUEUE_GIT, 'cat-file', '-e', tip + ':broken.txt']).status === 0;",
      "    if (!broken) return { code: 0, out: 'ALL GREEN' };",
      // No red files named: the culprit search runs the batch's own gate on each step.
      "    return { code: 1, out: 'RED: 1 of 1 gate(s) failed\\n' };",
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
  const run = async (...args: string[]) => {
    const r = await spawnAsync(process.execPath, [QUEUE, ...args], { env, cwd: repo, timeout: 200_000 });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const gateRuns = () =>
    (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8') : '')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { step: string; tip: string; args: string[] })
      .filter((s) => s.step === 'batch-gate');
  const gateArgs = () => gateRuns().map((s) => s.args);
  const find = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((t) => t.id === id) as Task;
  const track = (id: string, files: Record<string, string>, cls = 'K') => {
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
      id, title: `Task ${id}`, domain: 'dom', class: cls, status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: Object.keys(files), started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${tasks.length}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip },
    } as Task);
    writeQueue();
    return tip;
  };
  return { folder, g, run, gateArgs, gateRuns, find, track };
}

const CI = { push: { ciProof: true, ciProofWorkflows: ['CI'] } };

describe('BATCH-QUICK-1: a batch of quick-class tracks runs the quick gate set when CI proves the push', { concurrent: true, timeout: 240_000 }, () => {
  it('A1: K tracks with ciProof on run --quick (test-changed from the base head) on the batch tip, never --full', async () => {
    const p = project(CI);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const base = p.g(['rev-parse', 'develop']);
    const r = await p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/BATCH GATE quick \(class K\): every task's own class gate is quick/);
    const runs = p.gateArgs();
    expect(runs.length).toBe(1);
    expect(runs[0]).toContain('--quick');
    expect(runs[0]).not.toContain('--full');
    // test-changed's pick is the batch's whole diff: --track-base is the base head the batch was packed on.
    expect(runs[0][runs[0].indexOf('--track-base') + 1]).toBe(base);
    expect(r.out).toMatch(/BATCH DONE: 2 task\(s\) on develop at \w+ with 1 quick gate run\(s\)/);
    expect(p.find('A').status).toBe('done');
  });

  it('A1: with gates.byClass the heaviest class of the batch is the list (--class D)', async () => {
    const p = project({ ...CI, gates: { quick: ['node check.js'], full: ['node check.js', 'node suite.js'], byClass: { K: ['node k.js'], D: ['node d.js'] } } });
    p.track('A', { 'a.txt': 'A\n' }, 'K');
    p.track('B', { 'b.txt': 'B\n' }, 'D');
    const r = await p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code, r.out).toBe(0);
    const runs = p.gateArgs();
    expect(runs[0]).toEqual(expect.arrayContaining(['--quick', '--class', 'D']));
  });

  it('A2: ciProof off, or a raised path, keeps --full', async () => {
    const off = project({});
    off.track('A', { 'a.txt': 'A\n' });
    off.track('B', { 'b.txt': 'B\n' });
    const r1 = await off.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r1.code, r1.out).toBe(0);
    expect(r1.out).toContain('BATCH GATE full: push.ciProof is off');
    expect(off.gateArgs()[0]).toContain('--full');

    const raised = project({ ...CI, gates: { quick: ['node check.js'], full: ['node check.js'], raisePaths: ['special/'] } });
    raised.track('A', { 'a.txt': 'A\n' });
    raised.track('B', { 'special/b.txt': 'B\n' });
    const r2 = await raised.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r2.code, r2.out).toBe(0);
    expect(r2.out).toMatch(/BATCH GATE full: B is raised to D\+ by special\/b\.txt/);
    expect(raised.gateArgs()[0]).toContain('--full');
    expect(raised.gateArgs()[0]).not.toContain('--quick');
  });

  it('A2: gateKindFor keeps full for D+, a migration, a raise, an unknown class and ciProof off; quick for U, K, D', () => {
    const on = { ciProof: true };
    expect(BM.gateKindFor([{ id: 'A', class: 'K' }, { id: 'B', class: 'D+' }], on)).toMatchObject({ kind: 'full', why: 'B is class D+' });
    expect(BM.gateKindFor([{ id: 'A', class: 'K', migr_block: 'M3600' }], on).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'D', raised: 'x (y)' }], on).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: null }], on).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K' }], { ciProof: false }).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'U' }, { id: 'B', class: 'D' }, { id: 'C', class: 'K' }], on)).toMatchObject({ kind: 'quick', cls: 'D' });
  });

  it('A3: the culprit search after a red quick batch runs the quick set on every step, never --full', async () => {
    const p = project(CI);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'red\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C', '--without-fill');
    expect(r.out).toMatch(/CULPRIT B/);
    const runs = p.gateArgs();
    expect(runs.length).toBeGreaterThan(2);
    for (const a of runs) {
      expect(a).toContain('--quick');
      expect(a).not.toContain('--full');
    }
    expect(r.out).toMatch(/Gate runs: \d+ quick/);
  });

  it('P1-2: the culprit search checks the base head without --track-base/--track-tip (an empty diff would pick no test and pass)', async () => {
    const p = project(CI);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'red\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const base = p.g(['rev-parse', 'develop']);
    const r = await p.run('merge', '--batch', 'A', 'B', 'C', '--without-fill');
    expect(r.out).toMatch(/CULPRIT B/);
    const onBase = p.gateRuns().filter((s) => s.tip === base);
    expect(onBase.length).toBe(1);
    expect(onBase[0].args).toContain('--quick');
    expect(onBase[0].args).not.toContain('--track-base');
    expect(onBase[0].args).not.toContain('--track-tip');
    // Every other step keeps its own diff from the base head.
    for (const s of p.gateRuns().filter((x) => x.tip !== base)) expect(s.args[s.args.indexOf('--track-base') + 1]).toBe(base);
  });

  it('P2: push.ciProof on with an empty ciProofWorkflows list proves nothing, so the batch keeps --full', async () => {
    const p = project({ push: { ciProof: true, ciProofWorkflows: [] } });
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.run('merge', '--batch', 'A', 'B', '--without-fill');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/BATCH GATE full: push\.ciProofWorkflows is empty/);
    expect(p.gateArgs()[0]).toContain('--full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K' }], { ciProof: true, workflows: [] }).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K' }], { ciProof: true, workflows: ['CI'] }).kind).toBe('quick');
  });
});
