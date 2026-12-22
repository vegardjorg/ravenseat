/* e2e-ok: runs queue.mjs merge --batch in a temporary repo (BATCH-QUICK-1's gate set through the real CLI) */
// =============================================================
// batchQuick.test.ts: BATCH-QUICK-1 (owner 13.12) and BATCH-FAST-1 (22.12). A merge --batch of U, K and D tracks that must
// run a gate runs the quick gate set on the batch tip, never --full, whatever push.ciProof says; the culprit search after
// a red batch uses the same set. A raised path runs the D+ list. With the evidence off nothing is reused; the last block
// has it on: the batch lands on the tasks' own green gates by the single merge's rule (the pure rules: batchFast.test.ts).
// BATCH-LOCK-TIDY-1: the merge lock during the cleanup, and the search after a red linter (gates.mjs not injected there).
// Temporary queues and repos only (QUEUE_FOLDER, QUEUE_GIT), the gate injected (QUEUE_MERGE_RUNNING), the reuse rule the
// real merge-track.mjs. Never the main repo.
// =============================================================

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';

import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');

type Task = Record<string, unknown> & { id: string; status: string };

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
/** The temp project's gates, and lines far enough apart for two tracks to change one file without a conflict. */
const GATES = { quick: ['node check.js'], full: ['node check.js', 'node suite.js'] };
const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}`);
const changed = (at: number, text: string) => `${LINES.map((l, i) => (i === at ? text : l)).join('\n')}\n`;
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

/** A temporary project on develop; the injected gate logs each batch-gate's args and is red on a tip with broken.txt. `realGate`: gates.mjs itself. */
function project(extra: Record<string, unknown>, { realGate = false } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bq-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'shared.txt'), `${LINES.join('\n')}\n`);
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
      baseBranch: 'develop', gates: GATES, baseGate: { enabled: false },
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
      'export default ({ step, cmd, tip, args, at, env }) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, JSON.stringify({ step, tip, args: args ?? [], gateBase: env?.QUEUE_GATE_BASE ?? null }) + '\\n');`,
      // BATCH-FAST-1: the reuse rule is the real one (merge-track.mjs in the staging copy).
      "  if (step === 'batch-reuse') {",
      "    const r = spawnSync(cmd, args, { cwd: at(), encoding: 'utf8', windowsHide: true });",
      '    return { code: r.status, out: r.stdout + r.stderr };',
      '  }',
      // BATCH-RECHECK-1: the task named in park-at-gate is parked while the first gate runs, so it may not land.
      `  const [park, queue] = ${JSON.stringify([path.join(folder, 'park-at-gate'), path.join(folder, 'queue.json')])};`,
      "  if (step === 'batch-gate' && fs.existsSync(park)) {",
      "    const q = JSON.parse(fs.readFileSync(queue, 'utf8'));",
      "    q.tasks.find((t) => t.id === fs.readFileSync(park, 'utf8')).parked = { by: 'owner', at: '2026-01-02T00:00:00.000Z', reason: 'wait' };",
      '    fs.writeFileSync(queue, JSON.stringify(q));',
      '    fs.rmSync(park);',
      '  }',
      "  if (step === 'batch-gate' || step === 'batch-files') {",
      "    const broken = spawnSync('git', ['-C', process.env.QUEUE_GIT, 'cat-file', '-e', tip + ':broken.txt']).status === 0;",
      "    if (!broken) return { code: 0, out: 'ALL GREEN' };",
      // No red files named: the culprit search runs the batch's own gate on each step. With name-red-files it runs the file.
      `    const named = fs.existsSync(${JSON.stringify(path.join(folder, 'name-red-files'))});`,
      "    return { code: 1, out: 'RED: 1 of 1 gate(s) failed\\n' + (named ? 'Red test files (1): x.test.ts. Run only them: npx vitest run x.test.ts\\n' : '') };",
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
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'), ...(realGate ? {} : { QUEUE_MERGE_RUNNING: runnerFile }),
  });
  const node = (script: string, ...args: string[]) => nodeWith({}, script, ...args);
  const nodeWith = async (more: Record<string, string>, script: string, ...args: string[]) => {
    const r = await spawnAsync(process.execPath, [path.join(ORCH, script), ...args], { env: { ...env, ...more }, cwd: repo, timeout: 200_000 });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const run = (...args: string[]) => node('queue.mjs', ...args);
  // BATCH-FAST-1: a trusted green quick run on `tip` in the evidence store (read only with gateEvidence.mode own).
  const entries: Record<string, unknown>[] = [];
  const addGreen = (tip: string, commands: string[]) => {
    entries.push({
      id: `ge-${entries.length}`, sha: tip, kind: 'quick', ok: true, clean: true, setup_hash: GE.setupHash(extra.gates ?? GATES), writer: 'orchestrator',
      commands, gates: commands, time: '2026-01-01T00:00:00.000Z',
    });
    fs.writeFileSync(path.join(folder, 'gate-evidence.json'), JSON.stringify({ version: 1, entries }));
  };
  /** A commit on develop itself: the base moves. */
  const onBase = (file: string, text: string) => {
    fs.writeFileSync(path.join(repo, file), text);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', `base: ${file}`]);
  };
  const stepRuns = (step: string) =>
    (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8') : '')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { step: string; tip: string; args: string[]; gateBase: string | null })
      .filter((s) => s.step === step);
  const gateRuns = () => stepRuns('batch-gate');
  const gateArgs = () => gateRuns().map((s) => s.args);
  const find = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((t) => t.id === id) as Task;
  const track = (id: string, files: Record<string, string>, cls = 'K', { green = GATES.quick, more = {} }: { green?: string[]; more?: Record<string, unknown> } = {}) => {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), text);
    }
    g(['add', '--', ...Object.keys(files)]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
    const tip = g(['rev-parse', `queue/${id}`]);
    addGreen(tip, green);
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: cls, status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: Object.keys(files), started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${tasks.length}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip }, ...more,
    } as Task);
    writeQueue();
    return tip;
  };
  const parkAtGate = (id: string) => fs.writeFileSync(path.join(folder, 'park-at-gate'), id);
  /** The gate layer rows merge wrote: one per reused gate. */
  const layers = () => {
    const file = path.join(folder, 'times.jsonl');
    const rows = (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event?: string; source?: string; track?: string; sha?: string });
    return rows.filter((x) => x.event === 'gateLayer' && x.source === 'merge');
  };
  return { folder, g, node, nodeWith, run, gateArgs, gateRuns, stepRuns,find, track, addGreen, onBase, parkAtGate, layers };
}

/**
 * BATCH-LOCK-TIDY-1: runs `body` (node code) in the middle of the batch's tidy step: the remote's pre-receive hook, which
 * the delete of task A's cloud branch waits for. `out(name, text)` in it writes a file `probe(name)` reads.
 */
function duringTidy(p: ReturnType<typeof project>, body: string) {
  const origin = path.join(p.folder, 'origin.git');
  const hooks = path.join(p.folder, 'hooks');
  fs.mkdirSync(hooks);
  p.g(['init', '-q', '--bare', origin]);
  p.g(['remote', 'add', 'origin', origin]);
  p.g(['push', '-q', 'origin', 'develop:cloud/A']);
  execFileSync('git', ['-C', origin, 'config', 'core.hooksPath', hooks.replaceAll('\\', '/')], { env: cleanEnv({}) });
  const script = path.join(p.folder, 'probe.mjs');
  fs.writeFileSync(script, [
    "import { spawnSync } from 'node:child_process';",
    "import fs from 'node:fs';",
    `const folder = ${JSON.stringify(p.folder)};`,
    'const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));',
    'const out = (name, text) => fs.writeFileSync(`${folder}/probe-${name}`, text);',
    `const state = () => JSON.parse(fs.readFileSync(\`\${folder}/merge-state---batch.json\`, 'utf8'));`,
    'const merge = (...args) => {',
    `  const r = spawnSync(process.execPath, [${JSON.stringify(path.join(ORCH, 'queue.mjs'))}, 'merge', ...args], { cwd: ${JSON.stringify(path.join(p.folder, 'repo'))}, env, encoding: 'utf8', windowsHide: true });`,
    '  return `exit ${r.status}\\n${r.stdout}${r.stderr}`;',
    '};',
    body,
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(hooks, 'pre-receive'), `#!/bin/sh\n"${process.execPath.replaceAll('\\', '/')}" "${script.replaceAll('\\', '/')}"\n`, { mode: 0o755 });
  const file = (name: string) => path.join(p.folder, `probe-${name}`);
  return { probe: (name: string) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : null), state: path.join(p.folder, 'merge-state---batch.json') };
}

describe('BATCH-LOCK-TIDY-1: the merge lock goes back before the cleanup', { concurrent: true, timeout: 240_000 }, () => {
  const CLOUD = { more: { cloud: { branch: 'cloud/A' } } };

  it('AC1: the lock is free while the batch tidies, and a second batch and a resume wait until it has ended', async () => {
    const p = project({});
    p.track('A', { 'a.txt': 'A\n' }, 'K', CLOUD);
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    p.track('D', { 'd.txt': 'D\n' });
    p.track('S', { 's.txt': 'S\n' });
    const t = duringTidy(p, [
      `const ML = (await import('node:module')).createRequire(${JSON.stringify(path.join(ORCH, 'queue.mjs'))})('./lib/mergeLock.js');`,
      "out('lock', String(fs.existsSync(ML.lockFile(folder))));",
      "out('resume', merge('--batch', '--resume'));",
      "out('second', merge('--batch', 'C', 'D'));",
      "out('state', JSON.stringify(state()));",
      "out('solo', merge('S', '--without-fill'));",
    ].join('\n'));
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(t.probe('lock'), r.out).toBe('false');
    for (const name of ['resume', 'second']) expect(t.probe(name)).toMatch(/^exit 1\n[\s\S]*The batch A B is on develop, and its run \(pid \d+ on .*\) still tidies/);
    expect(JSON.parse(t.probe('state') ?? '{}')).toMatchObject({ current: 'tidy', steps_done: ['ff', 'verdict', 'done'], lock_released: { pid: expect.any(Number) } });
    expect(['C', 'D'].map((id) => p.find(id).status)).toEqual(['review', 'review']);
    // The batch is on the base, so a merge of another task alone is not held by its state: it reaches its own merge step
    // (where the injected runner merges nothing, so it ends there).
    expect(t.probe('solo')).toMatch(/^MERGE S \(queue\/S\): merge/m);
    expect(t.probe('solo')).not.toMatch(/BATCH CUT OFF|cut off after its gate/);
    // It ended: the state is gone, so the second batch runs.
    expect(fs.existsSync(t.state)).toBe(false);
    const next = await p.run('merge', '--batch', 'C', 'D');
    expect(next.code, next.out).toBe(0);
  });

  it('AC2: a crash in tidy is finished by merge --batch --resume', async () => {
    const p = project({});
    p.track('A', { 'a.txt': 'A\n' }, 'K', CLOUD);
    p.track('B', { 'b.txt': 'B\n' });
    // Killed on the first try only: the resume deletes the cloud branch again.
    const t = duringTidy(p, "if (!fs.existsSync(`${folder}/probe-killed`)) { out('killed', 'x'); process.kill(state().lock_released.pid, 'SIGKILL'); process.exit(1); }");
    const cut = await p.run('merge', '--batch', 'A', 'B');
    expect(t.probe('killed'), cut.out).toBe('x');
    expect(cut.out).not.toContain('BATCH DONE');
    expect(JSON.parse(fs.readFileSync(t.state, 'utf8'))).toMatchObject({ current: 'tidy', steps_done: ['ff', 'verdict', 'done'] });
    expect(p.g(['branch', '--list', 'queue/B'])).not.toBe('');
    const r = await p.run('merge', '--batch', '--resume');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('BATCH DONE: 2 task(s)');
    expect(p.g(['branch', '--list', 'queue/*'])).toBe('');
    expect(fs.existsSync(t.state)).toBe(false);
  });

  it('a state that cannot be written keeps the lock, one failed cleanup stops no other, and the lock goes back before the first', async () => {
    const { tidyBatch } = await import('../../../../plugin/scripts/orchestrator/cli/merge.mjs');
    const tidyWith = (writable: boolean) => {
      const seen: string[] = [];
      const state: { landed: object[]; lock_released?: object } = { landed: [{ id: 'A', branch: 'queue/A' }, { id: 'B', branch: 'queue/B' }] };
      tidyBatch({
        state, save: () => writable, lockCtl: { release: () => seen.push('released') }, say: (l: string) => seen.push(l),
        tidy: (branch: string) => {
          seen.push(branch);
          if (branch === 'queue/A') throw new Error('EBUSY');
        },
      });
      return { seen, released: state.lock_released };
    };
    const A = ['queue/A', 'Tidy A: the cleanup failed, the merge stands: EBUSY', 'queue/B'];
    expect(tidyWith(true)).toEqual({ seen: ['released', ...A], released: expect.objectContaining({ pid: process.pid }) });
    expect(tidyWith(false)).toEqual({ seen: A, released: undefined });
  });
});

describe('BATCH-LOCK-TIDY-1: the culprit search after a red linter, with the real gates.mjs', { timeout: 240_000 }, () => {
  it('a red quick command that ran vitest is never named as the command to run alone, though its name is no test gate', async () => {
    const p = project({ gates: { quick: ['node check.js'], full: ['node check.js'] } });
    const red = async (print: string) => {
      p.onBase('check.js', `console.log(${JSON.stringify(print)});\nprocess.exitCode = 1;\n`);
      return (await p.nodeWith({ QUEUE_GATE_FAIL_FAST: '1' }, 'gates.mjs', '--quick')).out;
    };
    expect(await red('a.txt: 1 error')).toContain('Run only them: node check.js');
    const ran = await red(' Test Files  1 failed (1)\n      Tests  1 failed (1)');
    expect(ran).toContain('Red test files of `node check.js`: not known');
    expect(ran).not.toContain('Run only them');
  });

  it('AC3: it runs the lint command only, and the test suite never runs on the base', async () => {
    const p = project({ gates: { quick: ['node lint.js', 'node suite.js'], full: ['node suite.js'] } }, { realGate: true });
    const ran = path.join(p.folder, 'ran.log');
    const script = (name: string, red: string) =>
      `const { execFileSync } = require('node:child_process');\nconst fs = require('node:fs');\n` +
      `fs.appendFileSync(${JSON.stringify(ran)}, '${name} ' + execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }));\n${red}\n`;
    p.onBase('lint.js', script('lint', "if (fs.existsSync('broken.txt')) { console.log('broken.txt: 1 error'); process.exitCode = 1; }"));
    p.onBase('suite.js', script('suite', ''));
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'red\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const base = p.g(['rev-parse', 'develop']);
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.out).toMatch(/CULPRIT B/);
    expect(r.out).toContain('Red test files (1): node lint.js. Run only them: node lint.js');
    const runs = fs.readFileSync(ran, 'utf8').trim().split('\n');
    expect(runs).toContain(`lint ${base}`);
    // The suite ran once: in the gate of the rest, on the tip that landed.
    expect(runs.filter((l) => l.startsWith('suite '))).toEqual([`suite ${p.g(['rev-parse', 'develop'])}`]);
    expect(['A', 'B', 'C'].map((id) => p.find(id).status)).toEqual(['done', 'review', 'done']);
  });
});

const CI = { push: { ciProof: true, ciProofWorkflows: ['CI'] } };

describe('BATCH-QUICK-1: a batch of quick-class tracks runs the quick gate set', { concurrent: true, timeout: 240_000 }, () => {
  it('A1: K tracks with ciProof on run --quick (test-changed from the base head) on the batch tip, never --full', async () => {
    const p = project(CI);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const base = p.g(['rev-parse', 'develop']);
    const r = await p.run('merge', '--batch', 'A', 'B');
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
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    const runs = p.gateArgs();
    expect(runs[0]).toEqual(expect.arrayContaining(['--quick', '--class', 'D']));
  });

  it('A2 (BATCH-FAST-1): with ciProof off the gate is quick too, a raised path runs the D+ list, and no quick commands means --full', async () => {
    const off = project({});
    off.track('A', { 'a.txt': 'A\n' });
    off.track('B', { 'b.txt': 'B\n' });
    const r1 = await off.run('merge', '--batch', 'A', 'B');
    expect(r1.code, r1.out).toBe(0);
    expect(off.gateArgs().length).toBe(1);
    expect(off.gateArgs()[0]).toContain('--quick');
    expect(off.gateArgs()[0]).not.toContain('--full');

    const raised = project({ gates: { quick: ['node check.js'], full: ['node suite.js'], byClass: { K: ['node k.js'], 'D+': ['node dplus.js'] }, raisePaths: ['special/'] } });
    raised.track('A', { 'a.txt': 'A\n' });
    raised.track('B', { 'special/b.txt': 'B\n' });
    const r2 = await raised.run('merge', '--batch', 'A', 'B');
    expect(r2.code, r2.out).toBe(0);
    expect(r2.out).toMatch(/BATCH GATE quick \(class D\+\): B is raised to D\+ by special\/b\.txt/);
    expect(raised.gateArgs()[0]).toEqual(expect.arrayContaining(['--quick', '--class', 'D+']));

    const none = project({ gates: { full: ['node suite.js'] } });
    none.track('A', { 'a.txt': 'A\n' });
    none.track('B', { 'b.txt': 'B\n' });
    const r3 = await none.run('merge', '--batch', 'A', 'B');
    expect(r3.code, r3.out).toBe(0);
    expect(r3.out).toContain('BATCH GATE full: no quick gate commands are set up');
    expect(none.gateArgs()[0]).toContain('--full');
  });

  it('A3: the culprit search after a red quick batch runs the quick set on every step, never --full', async () => {
    const p = project(CI);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'red\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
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
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.out).toMatch(/CULPRIT B/);
    const onBase = p.gateRuns().filter((s) => s.tip === base);
    expect(onBase.length).toBe(1);
    expect(onBase[0].args).toContain('--quick');
    expect(onBase[0].args).not.toContain('--track-base');
    expect(onBase[0].args).not.toContain('--track-tip');
    // Every other step keeps its own diff from the base head.
    for (const s of p.gateRuns().filter((x) => x.tip !== base)) expect(s.args[s.args.indexOf('--track-base') + 1]).toBe(base);
  });
});

describe('BATCH-SAFE-PACK-1: the batch through real processes (the pure rules: batchSafePack.test.ts)', { concurrent: true, timeout: 240_000 }, () => {
  const BY_CLASS = { gates: { ...GATES, byClass: { K: ['node k.js'], D: ['node d.js'] } } };
  const gateClasses = (p: ReturnType<typeof project>) => p.gateArgs().map((x) => x[x.indexOf('--class') + 1]);

  it('a heavier task the size limit cut off does not raise the gate of the batch it is not in', async () => {
    const p = project(BY_CLASS);
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' }, 'D');
    const r = await p.run('merge', '--batch', '--max', '2', 'A', 'B', 'C');
    expect(r.code, r.out).toBe(0);
    expect(gateClasses(p), r.out).toEqual(['K']);
    expect(['A', 'B', 'C'].map((id) => p.find(id).status)).toEqual(['done', 'done', 'review']);
    expect(r.out).toMatch(/NEXT BATCH C: it needs a heavier gate/);
  });

  it('a heavier task that takes the place of one that conflicts is in the batch, so its gate runs', async () => {
    const p = project(BY_CLASS);
    p.track('A', { 'shared.txt': 'from A\n' });
    p.track('B', { 'shared.txt': 'from B\n' });
    p.track('C', { 'c.txt': 'C\n' }, 'D');
    const r = await p.run('merge', '--batch', '--max', '2', 'A', 'B', 'C');
    expect(r.code, r.out).toBe(0);
    expect(gateClasses(p), r.out).toEqual(['D']);
    expect(['A', 'B', 'C'].map((id) => p.find(id).status)).toEqual(['done', 'review', 'done']);
  });

  it('the pulse does not count a task whose receive claim is live, and counts it again when the claim is gone', async () => {
    const p = project({});
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const script = path.join(p.folder, 'ready.mjs');
    fs.writeFileSync(script, [
      "import fs from 'node:fs';",
      `const C = await import(${JSON.stringify(pathToFileURL(path.join(ORCH, 'cli', 'pulse', 'collect.mjs')).href)});`,
      `const queue = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(p.folder, 'queue.json'))}, 'utf8'));`,
      "console.log('READY ' + C.autoReady(queue, []).join(' '));",
      '',
    ].join('\n'));
    const claims = path.join(p.folder, 'receive-claims');
    fs.mkdirSync(claims);
    const at = new Date().toISOString();
    fs.writeFileSync(path.join(claims, 'default--B.json'), JSON.stringify({ id: 'B', pid: process.pid, started: at, at }));
    const repo = path.join(p.folder, 'repo');
    const env = cleanEnv({ QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: repo });
    const ready = async () => {
      const r = await spawnAsync(process.execPath, [script], { cwd: repo, env, timeout: 100_000 });
      return /^READY (.*)$/m.exec(r.stdout)?.[1] ?? r.stderr;
    };
    expect(await ready()).toBe('A');
    fs.rmSync(claims, { recursive: true });
    expect(await ready()).toBe('A B');
  });

  it('merge and merge --batch stop on a receive claim the disk refuses to read', async () => {
    const p = project({});
    p.track('A', { 'a.txt': 'A\n' });
    // A folder in the claim's place: reading it is refused (EISDIR), as a locked file is (EBUSY).
    fs.mkdirSync(path.join(p.folder, 'receive-claims', 'default--A.json'), { recursive: true });
    for (const args of [['merge', '--batch', 'A'], ['merge', 'A', '--without-fill']]) {
      const r = await p.run(...args);
      expect(r.code, `${args.join(' ')}\n${r.out}`).not.toBe(0);
      expect(r.out, args.join(' ')).toMatch(/default--A\.json could not be read \(E[A-Z]+\)/);
      expect(p.find('A').status, args.join(' ')).toBe('review');
    }
  });

  it('two processes that write the batch run file at the same time keep each other\'s rows', async () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bq-')));
    temporary.push(folder);
    const script = path.join(folder, 'writer.cjs');
    const ROWS = 9; // two writers stay under the 20 runs the file keeps
    fs.writeFileSync(script, [
      "const fs = require('node:fs');",
      `const BM = require(${JSON.stringify(path.join(ORCH, 'lib', 'batchMerge.js'))});`,
      'const [me, other] = process.argv.slice(2);',
      `const folder = ${JSON.stringify(folder)};`,
      // Both have loaded the module before either writes.
      "fs.writeFileSync(`${folder}/up-${me}`, '');",
      'const until = Date.now() + 30000;',
      'while (!fs.existsSync(`${folder}/up-${other}`) && Date.now() < until);',
      `for (let i = 0; i < ${ROWS}; i++) BM.batchRunTracker(folder, { base: '${'1'.repeat(40)}', kind: 'quick', pid: Number(me) * 100 + i, waitMs: 30000 }).begin([me + '-' + i]);`,
      '',
    ].join('\n'));
    const write = (me: string, other: string) => spawnAsync(process.execPath, [script, me, other], { cwd: folder, env: cleanEnv({}), timeout: 100_000 });
    const ends = await Promise.all([write('1', '2'), write('2', '1')]);
    expect(ends.map((e) => e.status), ends.map((e) => e.stdout + e.stderr).join('')).toEqual([0, 0]);
    const { runs } = JSON.parse(fs.readFileSync(path.join(folder, 'auto-batch.json'), 'utf8')) as { runs: { ids: string[] }[] };
    expect(runs.flatMap((x) => x.ids).sort()).toEqual(['1', '2'].flatMap((w) => Array.from({ length: ROWS }, (_, i) => `${w}-${i}`)));
  });
});

describe('BATCH-FAST-1: with trusted evidence the batch reuses the green quick gates, push.ciProof off', { concurrent: true, timeout: 240_000 }, () => {
  const OWN = { gateEvidence: { mode: 'own' } };

  it('AC1, AC2, AC5, AC6: green U, K and D tasks with no shared file land with no gate run, and push-check still asks for the full gate', async () => {
    const p = project(OWN);
    const origin = path.join(p.folder, 'origin.git');
    p.g(['init', '-q', '--bare', origin]);
    p.g(['remote', 'add', 'origin', origin]);
    p.g(['push', '-q', 'origin', 'develop']);
    const tips = [p.track('A', { 'a.txt': 'A\n' }, 'U'), p.track('B', { 'b.txt': 'B\n' }), p.track('C', { 'c.txt': 'C\n' }, 'D')];
    p.onBase('other.txt', 'the base moved since the gates, in a file no task has\n');
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.code, r.out).toBe(0);
    expect(p.gateArgs()).toEqual([]);
    expect(r.out).toMatch(/BATCH DONE: 3 task\(s\) on develop at \w+ with no new gate run \(reused the tasks' green quick gates\) in [\d.]+ (s|min): the green quick gates of A, B, C hold/);
    expect(['A', 'B', 'C'].map((id) => p.find(id).status)).toEqual(['done', 'done', 'done']);
    for (const t of tips) expect(() => p.g(['merge-base', '--is-ancestor', t, 'develop'])).not.toThrow();
    // AC5: neither the reuse nor a green quick run on the very tip is a proof for the push.
    expect((await p.node('push-check.mjs')).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    p.addGreen(p.g(['rev-parse', 'develop']), GATES.quick);
    expect((await p.node('push-check.mjs')).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
  });

  it('AC3, AC6: tasks that share a file get one quick gate, which picks its tests from what they change on top of the reused ones', async () => {
    const p = project(OWN);
    p.track('A', { 'shared.txt': changed(2, 'A') });
    p.track('B', { 'shared.txt': changed(25, 'B') });
    const tipC = p.track('C', { 'c.txt': 'C\n' });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.code, r.out).toBe(0);
    // A and C may land on their own gates, B shares shared.txt with A: B goes last and its changes pick the tests.
    const from = p.g(['rev-parse', 'develop^1']);
    expect(() => p.g(['merge-base', '--is-ancestor', tipC, from])).not.toThrow();
    expect(p.g(['diff', '--name-only', from, 'develop'])).toBe('shared.txt');
    const runs = p.gateArgs();
    expect(runs.length).toBe(1);
    expect(runs[0]).toContain('--quick');
    expect(runs[0]).not.toContain('--full');
    expect(runs[0][runs[0].indexOf('--track-base') + 1]).toBe(from);
    expect(runs[0][runs[0].indexOf('--track-tip') + 1]).toBe(p.g(['rev-parse', 'develop']));
    expect(r.out).toMatch(/BATCH DONE: 3 task\(s\) on develop at \w+ with 1 quick gate run\(s\) in [\d.]+ (s|min): B: .*changed on both sides.*\(shared\.txt\).*the green gates of A, C are reused, so the tests are picked from the changes of B\b/);
  });

  it('a task whose file the base changed since its gate is gated again, and a red one is found with quick gates only', async () => {
    const p = project(OWN);
    p.track('A', { 'shared.txt': changed(2, 'A') });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'red\n' });
    p.track('C', { 'c.txt': 'C\n' });
    p.onBase('shared.txt', changed(25, 'base'));
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.out).toMatch(/CULPRIT B/);
    expect(p.gateArgs().length).toBeGreaterThan(2);
    for (const a of p.gateArgs()) {
      expect(a).toContain('--quick');
      expect(a).not.toContain('--full');
    }
    expect(['A', 'B', 'C'].map((id) => p.find(id).status)).toEqual(['done', 'review', 'done']);
  });

  it('a batch packed again after a landing stop is judged on its new tip: a task that shares a file is gated again, from the new chain', async () => {
    const p = project(OWN);
    p.track('A', { 'shared.txt': changed(2, 'A') });
    p.track('B', { 'shared.txt': changed(25, 'B') });
    p.track('C', { 'c.txt': 'C\n' });
    p.parkAtGate('C');
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/NOT MERGED C: held in review by owner/);
    expect(['A', 'B', 'C'].map((id) => p.find(id).status)).toEqual(['done', 'done', 'review']);
    const [first, second, ...more] = p.gateRuns();
    expect(more).toEqual([]);
    // The second gate ran on the tip that landed and started from the new chain's A, not from the first try's commits.
    const [tip, from] = [p.g(['rev-parse', 'develop']), p.g(['rev-parse', 'develop^1'])];
    expect(second.tip).toBe(tip);
    expect(first.tip).not.toBe(tip);
    expect(second.args[second.args.indexOf('--track-base') + 1]).toBe(from);
    expect(first.args[first.args.indexOf('--track-base') + 1]).not.toBe(from);
  });

  it('the real trial merge (no injected runner): both green gates are reused, and none of the gate commands runs', async () => {
    const p = project(OWN, { realGate: true });
    const tips = ['A', 'B'].map((id) => p.track(id, { [`${id}.txt`]: `${id}\n` }));
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('the green quick gates of A, B hold');
    expect(['A', 'B'].map((id) => p.find(id).status)).toEqual(['done', 'done']);
    expect(p.layers().map((l) => [l.track, l.sha])).toEqual([['A', tips[0]], ['B', tips[1]]]);
  });

  it('a partly reused batch logs one gate layer row for each task that kept its own gate', async () => {
    const p = project(OWN);
    const tip = p.track('A', { 'shared.txt': changed(2, 'A') });
    p.track('B', { 'shared.txt': changed(25, 'B') });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(p.gateArgs().length).toBe(1);
    expect(p.layers().map((l) => [l.track, l.sha])).toEqual([['A', tip]]);
  });

  it('a batch in which nothing can be packed starts no gate and is in the memory as a run without a verdict', async () => {
    const p = project(OWN);
    for (const id of ['A', 'B']) p.track(id, { 'shared.txt': changed(2, id) });
    p.onBase('shared.txt', changed(2, 'base'));
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.out).toContain('nothing left to merge in this batch');
    expect(p.gateArgs()).toEqual([]);
    const memory = fs.readdirSync(p.folder).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(p.folder, f), 'utf8')).find((t) => t.includes('"no-verdict"'));
    expect(JSON.parse(memory ?? '{}').runs).toMatchObject([{ ids: ['A', 'B'], end: 'no-verdict', gates: 0 }]);
  });

  it('a batch packed again after a red gate and a landing stop reuses nothing: its new tip is gated', async () => {
    const p = project(OWN);
    p.track('A', { 'shared.txt': changed(2, 'A') });
    p.track('B', { 'shared.txt': changed(25, 'B'), 'broken.txt': 'red\n' });
    p.track('C', { 'c.txt': 'C\n' });
    p.track('D', { 'd.txt': 'D\n' });
    p.parkAtGate('C');
    const r = await p.run('merge', '--batch', 'A', 'B', 'C', 'D');
    expect(r.out).toMatch(/CULPRIT B/);
    expect(r.out).toMatch(/NOT MERGED C: held in review by owner/);
    expect(['A', 'B', 'C', 'D'].map((id) => p.find(id).status)).toEqual(['done', 'review', 'review', 'done']);
    expect(p.gateRuns().at(-1)?.tip).toBe(p.g(['rev-parse', 'develop']));
    expect(r.out).toContain('a gate of this run was red, so the rest is gated again');
  });

  it('with the base gate on, a batch that ran no gate records the base as unverified, never green', async () => {
    const p = project({ ...OWN, baseGate: { enabled: true } });
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const health = path.join(p.folder, 'base-health.json');
    const entry = { tip: p.g(['rev-parse', 'develop']), branch: 'develop', status: 'green', at: new Date().toISOString(), commands: GATES.quick };
    fs.writeFileSync(health, JSON.stringify({ current: entry, history: [entry] }));
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(p.gateArgs()).toEqual([]);
    expect(r.out).toContain('BASE UNVERIFIED: develop at');
    expect(JSON.parse(fs.readFileSync(health, 'utf8')).current).toMatchObject({ tip: p.g(['rev-parse', 'develop']), status: 'unverified' });
    // BATCH-LOCK-TIDY-1: the next batch reuses nothing, and its gate picks tests from the last green commit, so everything
    // the reused batch brought in is tested too: its green makes the base green again.
    p.track('C', { 'c.txt': 'C\n' });
    p.track('D', { 'd.txt': 'D\n' });
    const next = await p.run('merge', '--batch', 'C', 'D');
    expect(next.code, next.out).toBe(0);
    expect(p.gateArgs().length).toBe(1);
    const args = p.gateArgs()[0];
    expect(args[args.indexOf('--track-base') + 1]).toBe(entry.tip);
    expect(next.out).toContain(`develop is unverified, so the gate runs from its newest green commit ${entry.tip.slice(0, 12)}`);
    expect(JSON.parse(fs.readFileSync(health, 'utf8')).current).toMatchObject({ tip: p.g(['rev-parse', 'develop']), status: 'green' });
    // And the batch after it may reuse gates again.
    p.track('E', { 'e.txt': 'E\n' });
    p.track('F', { 'f.txt': 'F\n' });
    const third = await p.run('merge', '--batch', 'E', 'F');
    expect(third.code, third.out).toBe(0);
    expect(p.gateArgs().length).toBe(1);
  });

  it('the plan promises "none when their green gates can be reused" only where the run may reuse one', async () => {
    const planOf = async (extra: Record<string, unknown>) => {
      const p = project(extra);
      for (const id of ['A', 'B']) p.track(id, { [`${id}.txt`]: `${id}\n` });
      const r = await p.run('merge', '--batch', '--plan', 'A', 'B');
      expect(r.code, r.out).toBe(0);
      return /^BATCH A B on develop \w+: (.*)$/m.exec(r.out)?.[1];
    };
    const [own, off, hook, full] = await Promise.all([
      planOf(OWN),
      planOf({}),
      planOf({ ...OWN, hooks: { 'before.merge': [{ cmd: ['node', '-e', '0'] }] } }),
      planOf({ ...OWN, gates: { full: ['node suite.js'] } }),
    ]);
    expect(own).toBe('at most one gate run for 2 merge(s), none when their green gates can be reused.');
    expect([off, hook, full]).toEqual(Array(3).fill('one gate run for 2 merge(s).'));
  });

  it.each([false, true])('BATCH-LOCK-TIDY-1: a red batch on an unverified base: the culprit search starts from the green commit too (red files named: %s)', async (named) => {
    const p = project({ ...OWN, baseGate: { enabled: true } });
    if (named) fs.writeFileSync(path.join(p.folder, 'name-red-files'), '');
    const green = p.g(['rev-parse', 'develop']);
    p.onBase('other.txt', 'landed on reused gates\n');
    const head = p.g(['rev-parse', 'develop']);
    const entry = (tip: string, status: string) => ({ tip, branch: 'develop', status, at: new Date().toISOString(), commands: GATES.quick });
    const unverified = { ...entry(head, 'unverified'), not_completed: true };
    fs.writeFileSync(path.join(p.folder, 'base-health.json'), JSON.stringify({ current: unverified, history: [entry(green, 'green'), unverified] }));
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'red\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.out).toMatch(/CULPRIT B/);
    const steps = [...p.gateRuns(), ...p.stepRuns('batch-files')];
    expect(p.stepRuns('batch-files').length > 0).toBe(named);
    expect(steps.length).toBeGreaterThan(2);
    expect([...new Set(steps.map((s) => s.gateBase))]).toEqual([green]);
  });

  it('BATCH-LOCK-TIDY-1: an unverified base with no green commit behind it stays unverified after a green quick batch', async () => {
    const p = project({ ...OWN, baseGate: { enabled: true } });
    p.track('A', { 'shared.txt': changed(2, 'A') });
    p.track('B', { 'shared.txt': changed(25, 'B') });
    const health = path.join(p.folder, 'base-health.json');
    const head = p.g(['rev-parse', 'develop']);
    const entry = { tip: head, branch: 'develop', status: 'unverified', at: new Date().toISOString(), commands: GATES.quick, not_completed: true };
    fs.writeFileSync(health, JSON.stringify({ current: entry, history: [entry] }));
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    // B needed a gate, and its green says nothing of what was there before.
    expect(p.gateArgs().length).toBe(1);
    expect(JSON.parse(fs.readFileSync(health, 'utf8')).current).toMatchObject({ tip: p.g(['rev-parse', 'develop']), status: 'unverified' });
  });

  it('with before.merge hooks no trial merge asks the reuse rule (it would run each hook a second time), so the quick gate runs', async () => {
    const p = project({ ...OWN, hooks: { 'before.merge': [{ cmd: ['node', '-e', '0'] }] } });
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(p.gateArgs().length).toBe(1);
    expect(r.out).toContain('which a trial merge would run twice');
  });

  it('AC4: a raised path reuses only a green D+ list, and class D+ and a migration stay out of the batch', async () => {
    const gates = { ...GATES, byClass: { K: ['node k.js'], 'D+': ['node dplus.js'] }, raisePaths: ['special/'] };
    const K = { green: ['node k.js'] };
    const DPLUS = { green: ['node dplus.js'] };
    // R is raised with only its class K list green: no reuse of it, whatever receive's record says; the D+ list runs.
    const weak = project({ ...OWN, gates });
    weak.track('A', { 'a.txt': 'A\n' }, 'K', K);
    weak.track('R', { 'special/r.txt': 'R\n' }, 'K', K);
    weak.track('C', { 'c.txt': 'C\n' }, 'K', K);
    const r1 = await weak.run('merge', '--batch', 'A', 'R', 'C');
    expect(r1.code, r1.out).toBe(0);
    expect(weak.gateArgs().length).toBe(1);
    expect(weak.gateArgs()[0]).toEqual(expect.arrayContaining(['--quick', '--class', 'D+']));
    expect(r1.out).toMatch(/BATCH DONE: .* with 1 quick gate run\(s\) .*: R: no green quick gate on its tip to reuse/);

    // With the D+ list green on its tip it may, as in its single merge. D+ and a migration are single merges.
    const strong = project({ ...OWN, gates });
    strong.track('A', { 'a.txt': 'A\n' }, 'K', K);
    strong.track('R', { 'special/r.txt': 'R\n' }, 'K', DPLUS);
    strong.track('P', { 'p.txt': 'P\n' }, 'D+', DPLUS);
    strong.track('M', { 'm.txt': 'M\n' }, 'K', { ...K, more: { migr_block: 'M3600' } });
    const r2 = await strong.run('merge', '--batch', 'A', 'R', 'P', 'M');
    expect(r2.code, r2.out).toBe(0);
    expect(r2.out).toContain('class D+ always merges solo');
    expect(r2.out).toContain('a migration (M3600) merges solo');
    expect(r2.out).toContain('the green quick gates of A, R hold');
    expect(['A', 'R', 'P', 'M'].map((id) => strong.find(id).status)).toEqual(['done', 'done', 'review', 'review']);
  });
});

// cicd-RV127: cli/pulse/act.mjs in this process, with a data folder of its own (cli/context.mjs fixes it at load, so this
// needs the isolated fork; batchSafePack.test.ts shares its thread). No process starts: spawn and spawnSync are stubs.
describe('cicd-RV127: every place the pulse gives a start back keeps the rows of others and says when it could not', () => {
  const cp = require('node:child_process');
  const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
  const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');
  const MLK = require('../../../../plugin/scripts/orchestrator/lib/mergeLock.js');
  const BASE = '1'.repeat(40);
  const ids = ['A', 'B'];
  const key = BM.autoKey(ids, BASE);
  type Say = { say: (l: string) => void };
  type Started = { started: boolean; lines: string[] };
  let folder = '';
  let A: {
    runAutoBatch: (ids: string[], x: Say) => { ran: boolean; refused?: string };
    autoRunSteps: (ids: string[], x: Say & { key: string }) => { held: boolean };
    startAutoRun: (ids: string[], x: object) => Started;
  };
  let C: { beginPulseRound: (x: object) => void; endPulseRound: () => void };

  beforeAll(async () => {
    folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bq-')));
    temporary.push(folder);
    vi.stubEnv('QUEUE_FOLDER', folder);
    // Not this checkout: in a track worktree startAutoRun starts nothing.
    vi.spyOn(process, 'cwd').mockReturnValue(folder);
    // An earlier test in this file loads cli/merge.mjs, and with it a context.mjs that has another data folder.
    vi.resetModules();
    A = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs')) as unknown as typeof A;
    C = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs')) as unknown as typeof C;
    const ctx = (await import('../../../../plugin/scripts/orchestrator/cli/context.mjs')) as unknown as { FOLDER: string };
    expect(ctx.FOLDER).toBe(folder);
    C.beginPulseRound({ git: (args: string[]) => (args[0] === 'rev-parse' ? `${BASE}\n` : null) });
    // The give-back waits 2 s for a held store lock: 60 ms here.
    const write = BM.writeAutoMemory;
    vi.spyOn(BM, 'writeAutoMemory').mockImplementation((...a: unknown[]) => write(a[0], a[1], { ...(a[2] as object), waitMs: 60 }));
  });
  afterAll(() => {
    C?.endPulseRound();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const memory = () => BM.readAutoMemory(folder);
  /** What happens between the start and the give-back: another batch run saves its row and, with `locked`, one holds the store lock. */
  let release = () => {};
  const row = (pid: number, id: string) => expect(BM.batchRunTracker(folder, { base: BASE, kind: 'quick', pid }).begin([id])).toBe(true);
  /** The tasks of the saved rows: W is from before the start, X from after it. */
  const rows = () => (memory().runs as { ids: string[] }[]).flatMap((x) => x.ids).sort();
  const meanwhile = (locked: boolean) => {
    row(101, 'X');
    if (!locked) return;
    const lock = path.join(folder, '.storeLock');
    const got = QL.acquire(lock, { waitMs: 0 });
    expect(got.ok).toBe(true);
    release = () => QL.release(lock, got.me);
  };
  let restore = () => {};
  /** Until the test ends: another call of the same function later (a git read) must not run this test's stub. */
  const stub = (name: 'spawn' | 'spawnSync', fn: (...a: never[]) => unknown) => {
    const spy = vi.spyOn(cp, name).mockImplementation(fn);
    syncBuiltinESMExports();
    restore = () => {
      spy.mockRestore();
      syncBuiltinESMExports();
    };
  };
  /** The pulse's start is in the memory, then `meanwhile`. */
  const begun = (locked: boolean) => {
    expect(BM.startMemory(folder, { key, at: new Date().toISOString(), ids })).toBe(true);
    meanwhile(locked);
  };
  const startWith = (spawnStub: () => unknown) => {
    stub('spawn', spawnStub);
    return A.startAutoRun(ids, { key, head: 'AUTO BATCH started', now: Date.now(), none: { started: false, lines: [] } });
  };

  type Out = { status: number; stdout: string; stderr: string };
  type Step = { command: string; code: number };
  /** The pulse's start, then a run of its steps with `cli` as every command it runs. */
  const stepsWith = (cli: (args: string[]) => Out) => {
    expect(BM.startMemory(folder, { key, at: new Date().toISOString(), ids })).toBe(true);
    fs.rmSync(path.join(folder, 'auto-batch.lock'), { force: true });
    expect(BM.takeAutoLock(folder, { key }).ok).toBe(true);
    stub('spawnSync', (_cmd: string, args: string[]) => cli(args));
    const said: string[] = [];
    try {
      const r = A.autoRunSteps(ids, { say: (l) => said.push(l), key }) as unknown as { steps: Step[]; held: boolean };
      return { ...r, said: said.join('\n') };
    } finally {
      restore();
    }
  };
  /** A run whose plan command ends with `out`. */
  const planEnds = (locked: boolean, out: Out) =>
    stepsWith((args) => {
      expect(args).toContain('--plan');
      meanwhile(locked);
      return out;
    });
  const soloPlan = JSON.stringify({ verdict: 'SOLO', chain: ids, solo: [], next: [], lines: [] });
  /** A run of two single merges, both red; another merge takes the merge lock once `after` of them have run. */
  const stepsWithLock = (locked: boolean, after: number) => {
    let ran = -1;
    let lock: unknown = null;
    try {
      return stepsWith((args) => {
        ran++;
        if (ran === after) {
          meanwhile(locked);
          const got = MLK.acquire(folder, { task: 'Z' });
          expect(got.ok).toBe(true);
          lock = got.lock;
        }
        return args.includes('--plan') ? { status: 0, stdout: soloPlan, stderr: '' } : { status: 1, stdout: '', stderr: '' };
      });
    } finally {
      if (lock) MLK.release(folder, lock);
    }
  };

  /** Each place: what it does, returning what it said. */
  const sites: Record<string, (locked: boolean) => string> = {
    'runAutoBatch with a held merge lock': (locked) => {
      begun(locked);
      const got = MLK.acquire(folder, { task: 'Z' });
      expect(got.ok).toBe(true);
      const said: string[] = [];
      try {
        expect(A.runAutoBatch(ids, { say: (l) => said.push(l) })).toMatchObject({ ran: false, refused: 'the merge lock is held' });
      } finally {
        MLK.release(folder, got.lock);
      }
      return said.join('\n');
    },
    'runAutoBatch with a merge hold': (locked) => {
      seedQueue(folder, { extra: { merge_hold: { since: new Date().toISOString() } } });
      begun(locked);
      const said: string[] = [];
      expect(A.runAutoBatch(ids, { say: (l) => said.push(l) })).toMatchObject({ ran: false, refused: 'merges are held' });
      return said.join('\n');
    },
    'autoRunSteps when a step finds a merge hold': (locked) => {
      expect(BM.startMemory(folder, { key, at: new Date().toISOString(), ids })).toBe(true);
      expect(BM.takeAutoLock(folder, { key }).ok).toBe(true);
      const plan = JSON.stringify({ verdict: 'BATCH', chain: ids, solo: [], next: [], lines: [] });
      stub('spawnSync', (_cmd: string, args: string[]) => {
        if (args.includes('--plan')) return { status: 0, stdout: plan, stderr: '' };
        meanwhile(locked);
        return { status: 15, stdout: '', stderr: '' };
      });
      const said: string[] = [];
      expect(A.autoRunSteps(ids, { say: (l) => said.push(l), key })).toMatchObject({ held: true });
      return said.join('\n');
    },
    'autoRunSteps when the plan command fails': (locked) => planEnds(locked, { status: 1, stdout: '', stderr: 'Unknown task A' }).said,
    'autoRunSteps when the plan gives no JSON': (locked) => planEnds(locked, { status: 0, stdout: 'VERDICT: BATCH A B', stderr: '' }).said,
    'autoRunSteps when another merge takes the lock before the first merge': (locked) => {
      const r = stepsWithLock(locked, 0);
      expect(r.steps).toEqual([]);
      return r.said;
    },
    'startAutoRun when the start throws': (locked) => {
      const r = startWith(() => {
        meanwhile(locked);
        throw new Error('spawn EAGAIN');
      });
      expect(r.started).toBe(false);
      return r.lines.join('\n');
    },
  };

  beforeEach(() => {
    release = () => {};
    restore = () => {};
    for (const f of ['auto-batch.json', 'auto-batch.lock']) fs.rmSync(path.join(folder, f), { force: true });
    seedQueue(folder);
    row(100, 'W');
  });
  afterEach(() => {
    restore();
    release();
  });

  for (const [name, run] of Object.entries(sites)) {
    // e2e-ok: act.mjs needs a data folder of its own at load (an isolated fork); no process starts
    it(`${name}: the start is given back and the row of another run stays`, () => {
      const said = run(false);
      expect(said).toMatch(/tries again\b/i);
      expect(said).not.toMatch(/could not be taken back/);
      expect(memory().key).toBeUndefined();
      expect(rows()).toEqual(['W', 'X']);
    });

    // e2e-ok: as above
    it(`${name}: a give-back that fails is said, never "tries again"`, () => {
      const said = run(true);
      release();
      expect(said).toMatch(/could not be taken back in auto-batch\.json/);
      expect(said).not.toMatch(/tries again/i);
      expect(memory().key).toBe(key);
      expect(rows()).toEqual(['W', 'X']);
    });

    // e2e-ok: as above
    it(`BATCH-RETRY-GIVEBACK-1: ${name}: the batch tried before it stays tried, and these tasks may start again`, () => {
      expect(BM.startMemory(folder, { key: BM.autoKey(['R', 'S'], BASE), ids: ['R', 'S'] })).toBe(true);
      run(false);
      const next = (ready: string[]) => BM.autoBatchDecision({ threshold: 1, ready, base: BASE, memory: memory() });
      expect(next(['R', 'S'])).toMatchObject({ start: false, state: 'once' });
      expect(next(ids)).toMatchObject({ start: true, key });
    });
  }

  // e2e-ok: as above
  it('BATCH-RETRY-GIVEBACK-1: a plan that keeps failing is given back three times, then the start counts as made', () => {
    const fail = () => planEnds(false, { status: 1, stdout: '', stderr: '' }).said;
    for (const n of [1, 2, 3]) {
      expect(fail()).toContain(`Failed plan ${n} for these tasks on this base head; the next pulse tries again.`);
      expect(memory().key).toBeUndefined();
    }
    const last = fail();
    expect(last).toMatch(/Failed plan 4 .*this start counts as made/);
    expect(last).not.toMatch(/tries again/);
    expect(BM.autoBatchDecision({ threshold: 1, ready: ids, base: BASE, memory: memory() })).toMatchObject({ start: false, state: 'once' });
  });

  // e2e-ok: as above
  it('BATCH-RETRY-GIVEBACK-1: after a merge has run, neither a merge lock nor a merge hold gives the start back', () => {
    const lock = stepsWithLock(false, 1);
    expect(lock.steps).toHaveLength(1);
    expect(lock.said).toMatch(/the merge lock is held.*Stopped before .*merge B/);
    expect(lock.said).not.toMatch(/tries again/i);
    expect(memory().key).toBe(key);

    const codes = [0, 1, 15]; // the plan, a red merge of A, B held
    const hold = stepsWith((args) => ({ status: codes.shift() as number, stdout: args.includes('--plan') ? soloPlan : '', stderr: '' }));
    expect(hold).toMatchObject({ held: true, steps: [{ code: 1 }, { code: 15 }] });
    expect(hold.said).toMatch(/merges are held now; stopped\. A merge of this run has run, so the start counts/);
    expect(hold.said).not.toMatch(/tries again/i);
    expect(memory().key).toBe(key);
  });

  // e2e-ok: as above
  it('BATCH-RETRY-GIVEBACK-1: a batch that ran and went red keeps its start', () => {
    const plan = JSON.stringify({ verdict: 'BATCH', chain: ids, solo: [], next: [], lines: [] });
    const r = stepsWith((args) => (args.includes('--plan') ? { status: 0, stdout: plan, stderr: '' } : { status: 1, stdout: 'RED', stderr: '' }));
    expect(r.steps).toEqual([{ command: 'merge --batch A B', code: 1 }]);
    expect(BM.autoBatchDecision({ threshold: 1, ready: ids, base: BASE, memory: memory() })).toMatchObject({ start: false, state: 'once' });
  });

  // e2e-ok: as above
  it('startAutoRun when the process reports an error after the start: the start is given back too', () => {
    let failed = () => {};
    const r = startWith(() => ({ on: (_name: string, fn: () => void) => { failed = fn; }, unref: () => {} }));
    expect(r.started).toBe(true);
    meanwhile(false);
    failed();
    expect(memory().key).toBeUndefined();
    expect(rows()).toEqual(['W', 'X']);
  });
});
