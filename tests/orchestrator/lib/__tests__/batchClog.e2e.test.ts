/* e2e-ok: runs queue.mjs pulse-check, merge --batch and merge --batch-stop in temporary repos, with a real batch process to stop */
// =============================================================
// batchClog.e2e.test.ts: the commands of batchClog.test.ts, end to end: the pulse after a batch that hit the time limit,
// a batch that cannot fit in gates.timeoutSec, and a real running batch that the pulse calls late and --batch-stop ends.
//
// WHY: the rules are pure and locked in batchClog.test.ts; what can still break is the wiring (which file the memory is
// in, which lock the stop reads, what the pulse prints), so each command runs once here for real. The batch gate is
// injected (QUEUE_MERGE_RUNNING). Temporary queues and repos only, never the main repo.
// =============================================================

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { seedQueue } from '../../__tests__/helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temporary: string[] = [];
const started: ChildProcess[] = [];
afterAll(() => {
  for (const c of started) c.kill('SIGKILL');
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

/** The child's environment: the test identity, and none of the caller's GIT_*, QUEUE_* or RAVENSEAT_*. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) env[k] = v;
  return {
    ...env,
    GIT_AUTHOR_NAME: 'queue-test', GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
    GIT_COMMITTER_NAME: 'queue-test', GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
    ...extra,
  };
}

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Waits until `check` holds, at most `ms`. */
async function until(check: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return check();
}

/** A temporary project on develop; `track(id)` puts a task in review with a green receive gate. `gate`: the body of the injected batch gate. */
function project({ config = {}, gate, runs = [] }: { config?: Record<string, unknown>; gate: string; runs?: Record<string, unknown>[] }) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batchclog-e2e-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}), windowsHide: true }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'shared.txt'), 'base\n');
  g(['add', '--', 'shared.txt']);
  g(['commit', '-q', '-m', 'start']);
  const tasks: Record<string, unknown>[] = [];
  const save = () => seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  const track = (id: string) => {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    fs.writeFileSync(path.join(repo, `${id}.txt`), `${id}\n`);
    g(['add', '--', `${id}.txt`]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: [`${id}.txt`], started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${tasks.length}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip: g(['rev-parse', `queue/${id}`]) },
    });
    save();
  };
  save();
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' },
    identity: { allow: ['queue-test@example.invalid'] }, ...config,
  }));
  const gates = path.join(folder, 'gates.log');
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(runner, [
    "import fs from 'node:fs';",
    "import { spawnSync } from 'node:child_process';",
    'export default ({ step }) => {',
    `  if (step === 'batch-gate') { fs.appendFileSync(${JSON.stringify(gates)}, 'gate\\n'); ${gate} }`,
    "  return { code: 0, out: 'ALL GREEN' };",
    '};',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(folder, 'test-runs.jsonl'), runs.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const env = cleanEnv({
    QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5', QUEUE_WAIT: 'off', QUEUE_GATE_QUEUE: 'off', QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'), QUEUE_MERGE_RUNNING: runner, RAVENSEAT_AUTO_BATCH: 'inline',
  });
  const begin = (...args: string[]) => {
    // hermetic-env: env is cleanEnv's, built above
    const child = spawn(process.execPath, [QUEUE, ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    started.push(child);
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { out += d; });
    const done = new Promise<{ code: number | null; out: string }>((resolve) => child.on('close', (code) => resolve({ code, out })));
    return { child, done };
  };
  return {
    folder, track,
    begin,
    run: (...args: string[]) => begin(...args).done,
    gateRuns: () => (fs.existsSync(gates) ? fs.readFileSync(gates, 'utf8').split('\n').filter(Boolean).length : 0),
    head: () => g(['rev-parse', 'refs/heads/develop']),
    status: (id: string) => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Record<string, unknown>[] }).tasks.find((t) => t.id === id)?.status,
    memory: () => JSON.parse(fs.readFileSync(path.join(folder, 'auto-batch.json'), 'utf8')),
  };
}

const TIMEOUT = "return { code: 1, out: 'TIMEOUT: 1 of 1 gate(s) --full stopped at the time budget (3600 s, gates.timeoutSec); not green' };";

describe('a batch that gives no verdict (temp repos)', { concurrent: true, timeout: 240_000 }, () => {
  it('criteria 1 and 2: after a time limit one more ready task starts no batch on that head; the pulse names the single merges', async () => {
    const p = project({ config: { merge: { autoBatch: 3 } }, gate: TIMEOUT });
    for (const id of ['A', 'B', 'C', 'D', 'E']) p.track(id);
    const head = p.head();
    const first = await p.run('pulse-check');
    expect(first.out).toMatch(/AUTO BATCH started for A B C D E/);
    expect(p.gateRuns(), first.out).toBe(1);
    expect(p.memory().runs).toMatchObject([{ ids: ['A', 'B', 'C', 'D', 'E'], end: 'timeout', kind: 'full' }]);

    p.track('F');
    const second = await p.run('pulse-check');
    expect(p.gateRuns()).toBe(1);
    expect(second.out).not.toMatch(/AUTO BATCH started|merge --batch --plan/);
    expect(second.out).toMatch(/NO NEW BATCH: the batch of A B C D E hit the gate's time limit on this base head\. Next, one at a time: \S+ merge A --wait, then the same for B C D E F\./);
    expect(second.code).toBe(13);
    expect(p.head()).toBe(head);
  });

  it('criterion 4: a batch whose estimate is over gates.timeoutSec is not started, and the plan says SOLO with why', async () => {
    const p = project({
      config: { gates: { quick: ['node check.js'], timeoutSec: 3600 } }, gate: '',
      runs: [{ time: '2026-12-16T20:51:15.380Z', via: 'test-phases', phase: 'main', mode: 'full', picked: 705, run_s: 3013.8, exit: 0 },
        { time: '2026-12-21T20:51:15.380Z', via: 'test:changed', mode: 'some', gate: true, picked: 9, total: 900, run_s: 30, exit: 0 }],
    });
    for (const id of ['A', 'B']) p.track(id);
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.out).toMatch(/NOT STARTED: one gate run takes about 64\.\d min, and gates\.timeoutSec stops it at 60\.0 min/);
    expect(r.out).toMatch(/merge A, then the same for B/);
    expect(r.code).toBe(1);
    expect(p.gateRuns()).toBe(0);
    const plan = await p.run('merge', '--batch', '--plan', 'A', 'B');
    expect(plan.out).toMatch(/VERDICT: SOLO A B \(one gate run takes about 64/);
  });

  it('criteria 5 and 6: a real batch over 1.5 times its estimate is an ACTION, and --batch-stop ends only its own processes', async () => {
    const pidFile = 'gate.pid';
    const p = project({
      gate: `spawnSync(process.execPath, ['-e', "require('node:fs').writeFileSync(process.env.QUEUE_FOLDER + '/${pidFile}', String(process.pid)); setTimeout(() => {}, 600000)"], { windowsHide: true });`,
      runs: [{ via: 'vitest', mode: 'full', run_s: 1200 }],
    });
    for (const id of ['A', 'B']) p.track(id);
    const head = p.head();
    // hermetic-env: a process of its own that is no part of the batch; it must live through the stop
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { env: cleanEnv({}), stdio: 'ignore', windowsHide: true });
    started.push(other);
    const batch = p.begin('merge', '--batch', 'A', 'B');
    const file = path.join(p.folder, pidFile);
    expect(await until(() => fs.existsSync(file) && Number(fs.readFileSync(file, 'utf8')) > 0, 90_000)).toBe(true);
    const gatePid = Number(fs.readFileSync(file, 'utf8'));
    expect(p.memory().runs).toMatchObject([{ ids: ['A', 'B'], end: 'running', pid: batch.child.pid, est_s: 1200 }]);

    // The batch began 31 minutes ago (its own entry moved back): over 1.5 times 20 minutes, with merge.autoBatch off too.
    const m = p.memory();
    m.runs[0].started = new Date(Date.now() - 31 * 60_000).toISOString();
    fs.writeFileSync(path.join(p.folder, 'auto-batch.json'), JSON.stringify(m));
    const pulse = await p.run('pulse-check');
    expect(pulse.out).toMatch(/ACTION BATCH LATE: the batch of A B has gone 31 min against an estimate of 20 min/);
    expect(pulse.out).toContain('merge --batch-stop');
    expect(pulse.code).toBe(13);

    const stop = await p.run('merge', '--batch-stop');
    expect(stop.out).toMatch(new RegExp(`STOPPED the batch \\(pid ${batch.child.pid}\\)`));
    expect(stop.code).toBe(0);
    await batch.done;
    expect(await until(() => !running(gatePid), 15_000)).toBe(true);
    expect(running(other.pid as number)).toBe(true);
    for (const f of ['batch-run.lock', 'auto-batch.lock']) expect(fs.existsSync(path.join(p.folder, f))).toBe(false);
    expect(p.head()).toBe(head);
    for (const id of ['A', 'B']) expect(p.status(id)).toBe('review');
    expect(p.memory().runs).toMatchObject([{ ids: ['A', 'B'], end: 'stopped' }]);
    expect((await p.run('merge', '--batch-stop')).out).toMatch(/No batch is running/);
  });
});
