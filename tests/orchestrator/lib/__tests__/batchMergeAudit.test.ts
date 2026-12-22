// =============================================================
// batchMergeAudit.test.ts: the P0 findings of the batch merge audit (plans/batch-merge-audit-2026-12-12.md), BM-AUDIT-1.
//
// Locks: (P0-1) runTimes gives F from test-phases rows (phase main) and adds the other full gate commands (lint,
// redteam) from the time log's full gate rows, and pulse-check raises MERGE BATCH on a seeded log with only test-phases
// suite rows; (P0-2, P0-3) a real merge --batch (no injected runner, gates.mjs in the staging copy): a red lint in a
// batch of three names the culprit with lint runs only (the suite and redteam commands never start before the culprit
// is named), an untracked file a step leaves in the staging copy is gone before the next step, and the node_modules
// junction stays; (P0-4) a base the culprit search proves red is recorded red in base-health.json, and a green batch
// records BASE GREEN only when the batch gate ran every baseGate command.
// Temporary queues and repos only (QUEUE_FOLDER, QUEUE_GIT). Never the main repo.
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
 * A temporary project on develop with tracks in review. `runner`: the injected gate (QUEUE_MERGE_RUNNING) red on a tip
 * whose tree has broken.txt, as in batchMerge.test.ts; without it the real staging copy and gates.mjs run.
 * `baseFiles` are committed on develop before the tracks branch off.
 */
function project({ extra = {}, runner = true, baseFiles = {} }: { extra?: Record<string, unknown>; runner?: boolean; baseFiles?: Record<string, string> } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bm-audit-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  g(['init', '-q', '-b', 'develop']);
  const files = { 'shared.txt': 'base\n', ...baseFiles };
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, f), text);
  g(['add', '--', ...Object.keys(files)]);
  g(['commit', '-q', '-m', 'start']);
  const tasks: Task[] = [];
  // seedQueue validates each task as `add` would and writes the queue file the way the CLI does (SEED-QUEUE-2).
  const writeQueue = () =>
    seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  writeQueue();
  const configFile = path.join(folder, 'queue.config.json');
  const cfg: Record<string, unknown> = {
    baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' },
    identity: { allow: ['queue-test@example.invalid'] },
    ...extra,
  };
  fs.writeFileSync(configFile, JSON.stringify(cfg));
  const steps = path.join(folder, 'steps.log');
  const runnerFile = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runnerFile,
    [
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
      'export default ({ step, tip }) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, step + '\\n');`,
      '  const repo = process.env.QUEUE_GIT;',
      "  if (step === 'batch-gate' || step === 'batch-files') {",
      // move-base: a commit lands on develop while the first batch gate runs (the base moves mid-batch).
      `    const move = ${JSON.stringify(path.join(folder, 'move-base'))};`,
      "    if (step === 'batch-gate' && fs.existsSync(move)) {",
      '      fs.rmSync(move);',
      "      const c = spawnSync('git', ['-C', repo, 'commit-tree', 'develop^{tree}', '-p', 'develop', '-m', 'moved'], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } }).stdout.trim();",
      "      spawnSync('git', ['-C', repo, 'update-ref', 'refs/heads/develop', c]);",
      '    }',
      "    const broken = spawnSync('git', ['-C', repo, 'cat-file', '-e', tip + ':broken.txt']).status === 0;",
      "    if (!broken) return { code: 0, out: 'ALL GREEN' };",
      // red-out.txt: the gate's own red line (else a red test file and its vitest run-only command).
      `    const redFile = ${JSON.stringify(path.join(folder, 'red-out.txt'))};`,
      "    if (step === 'batch-gate' && fs.existsSync(redFile)) return { code: 1, out: fs.readFileSync(redFile, 'utf8') };",
      "    return { code: 1, out: 'RED: 1 of 1 gate(s) failed\\nRed test files (1): test/broken.test.ts. Run only them: npx vitest run test/broken.test.ts\\n' };",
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
    ...(runner ? { QUEUE_MERGE_RUNNING: runnerFile } : {}),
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
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, f), text);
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
  /** base-health.json with one green record on the current develop tip (the base gate's guard then lets the batch go). */
  const seedGreenBase = () => {
    const tip = g(['rev-parse', 'develop']);
    const entry = { tip, branch: 'develop', status: 'green', at: new Date().toISOString(), commands: ['node check.js'] };
    fs.writeFileSync(path.join(folder, 'base-health.json'), JSON.stringify({ current: entry, history: [entry] }));
    return tip;
  };
  const health = () => JSON.parse(fs.readFileSync(path.join(folder, 'base-health.json'), 'utf8'));
  return { folder, repo, g, run, ranSteps, find, track, tasks, env, seedGreenBase, health };
}

// ---- P0-1: run times from test-phases rows, redteam counted --------------------------------------------------------

const FULL = ['npm run lint', 'node scripts/test-phases.mjs', 'npm run redteam'];
/** A full gate row of the time log, as gates.mjs writes it (lib/timeLogRows.js gateRow). */
const gateRow = (durations: Record<string, number>, failed: string[] = []) => ({
  event: 'gate', kind: 'full', gates: Object.keys(durations), failed, durations, duration_s: Object.values(durations).reduce((t, s) => t + s, 0), exit: failed.length ? 1 : 0,
});
/** test-runs.jsonl as the repo writes it since CONSIST-PHASE-1: test-phases rows, no direct vitest full rows. */
function phaseRows(quick: number, suite: number): string {
  const rows = [
    { via: 'test:changed', mode: 'full', gate: true, run_s: quick },
    { via: 'test-phases', phase: 'consistency', mode: 'some', run_s: 12 },
    { via: 'test-phases', phase: 'main', mode: 'full', run_s: suite, exit: 1 },
    { via: 'vitest', mode: 'some', picked: 9, run_s: 20 }, // npm run redteam: a vitest run on nine files
  ];
  return `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

describe('BM-AUDIT-1 P0-1: runTimes reads the test-phases rows and counts the whole batch gate', { concurrent: true, timeout: 240_000 }, () => {
  it('F is non-null from test-phases rows alone', () => {
    const rows = phaseRows(600, 2400).trim().split('\n').map((l) => JSON.parse(l));
    expect(BM.runTimes(rows)).toEqual({ Q: 600, F: 2400 });
  });

  it('with the full gate rows, F adds lint and redteam to the suite (red runs of the suite still count its time)', () => {
    const rows = phaseRows(600, 2400).trim().split('\n').map((l) => JSON.parse(l));
    const gateRows = [
      gateRow({ 'npm run lint': 10, 'node scripts/test-phases.mjs': 2600, 'npm run redteam': 20 }, ['node scripts/test-phases.mjs']),
      gateRow({ 'npm run lint': 12, 'node scripts/test-phases.mjs': 2700, 'npm run redteam': 24 }, ['node scripts/test-phases.mjs']),
      { event: 'gate', kind: 'quick', durations: { 'npm run lint': 999 } },
    ];
    // The suite (2400 s from test-phases main) + lint median 11 + redteam median 22.
    expect(BM.runTimes(rows, { gateRows, commands: FULL }).F).toBe(2433);
    // Without any suite row, F is the sum only when every command has a green time.
    expect(BM.runTimes([], { gateRows, commands: FULL }).F).toBeNull();
    const green = [gateRow({ 'npm run lint': 10, 'node scripts/test-phases.mjs': 2000, 'npm run redteam': 30 })];
    expect(BM.runTimes([], { gateRows: green, commands: FULL }).F).toBe(2040);
    // No gate rows: the suite alone, as before.
    expect(BM.runTimes(rows, { gateRows: [], commands: FULL }).F).toBe(2400);
    // Review L1: the suite has no gate-row times (only lint and redteam ran): redteam is still added, not taken as the suite.
    const noSuite = [gateRow({ 'npm run lint': 10, 'npm run redteam': 20 })];
    expect(BM.runTimes(rows, { gateRows: noSuite, commands: FULL }).F).toBe(2430);
  });

  it('fullGateSec: per command the median of the newest runs, green apart from all; not_run and other kinds left out', () => {
    const rows = [
      gateRow({ lint: 10, suite: 100 }),
      gateRow({ lint: 20, suite: 300 }, ['suite']),
      { ...gateRow({ lint: 30, suite: 999 }), not_run: ['suite'] },
      { event: 'gate', kind: 'quick', durations: { lint: 500 } },
      { event: 'gate', kind: 'full', durations: { lint: -1 } },
    ];
    const per = BM.fullGateSec(rows, ['lint', 'suite', 'redteam']);
    expect(per.lint).toEqual({ green: 20, any: 20 });
    expect(per.suite).toEqual({ green: 100, any: 200 });
    expect(per.redteam).toEqual({ green: null, any: null });
    // Only the newest RUN_ROWS (5) rows count.
    const many = [1000, 1, 2, 3, 4, 5].map((s) => gateRow({ lint: s }));
    expect(BM.fullGateSec(many, ['lint']).lint).toEqual({ green: 3, any: 3 });
    expect(BM.fullGateSec(null, null)).toEqual({});
  });

  it('pulse-check raises MERGE BATCH on a seeded log that has only test-phases suite rows', async () => {
    const p = project();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    p.track('C', { 'c.txt': 'C\n' });
    fs.writeFileSync(path.join(p.folder, 'test-runs.jsonl'), phaseRows(600, 600));
    const r = await p.run('pulse-check');
    expect(r.out).toMatch(/MERGE BATCH A B C: 3 task\(s\) in review/);
  });
});

// ---- P0-2 and P0-3: the real staging copy and gates.mjs, a red lint in a batch of three ----------------------------

describe('BM-AUDIT-1 P0-2 and P0-3: a real merge --batch with a red lint (staging copy, gates.mjs, heavy)', { timeout: 300_000 }, () => {
  it('names the culprit with lint runs only, cleans what a step left in the copy, and keeps the node_modules junction', async () => {
    const steps = path.join(os.tmpdir(), `bm-audit-steps-${process.pid}-${Date.now()}.jsonl`);
    temporary.push(steps);
    // Each command logs what it saw: the file an earlier step left in its folder, and the linked node_modules.
    const script = (name: string, red: string | null) =>
      [
        "const fs = require('fs');",
        `fs.appendFileSync(${JSON.stringify(steps)}, JSON.stringify({ step: ${JSON.stringify(name)}, left: fs.existsSync('left-by-step.txt'), nm: fs.existsSync('node_modules/marker.txt') }) + '\\n');`,
        "fs.writeFileSync('left-by-step.txt', 'x');",
        red ? `process.exit(fs.existsSync(${JSON.stringify(red)}) ? 1 : 0);` : 'process.exit(0);',
        '',
      ].join('\n');
    const p = project({
      runner: false,
      extra: {
        // BATCH-FAST-1: the batch runs the quick list, so all three steps are in it here.
        gates: { quick: ['node lint.js', 'node suite.js', 'node redteam.js'], full: ['node lint.js', 'node suite.js', 'node redteam.js'] },
        sharedLinks: ['node_modules'],
      },
      baseFiles: { 'lint.js': script('lint', 'lintbad.txt'), 'suite.js': script('suite', null), 'redteam.js': script('redteam', null) },
    });
    fs.mkdirSync(path.join(p.repo, 'node_modules'));
    fs.writeFileSync(path.join(p.repo, 'node_modules', 'marker.txt'), 'shared\n');
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n', 'lintbad.txt': 'x\n' });
    p.track('C', { 'c.txt': 'C\n' });
    const r = await p.run('merge', '--batch', 'A', 'B', 'C');
    expect(r.out, r.out).toContain('CULPRIT B');
    expect(r.code, r.out).toBe(0);
    const rows = fs.readFileSync(steps, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) as { step: string; left: boolean; nm: boolean }[];
    // Round 1: the gate's lint (red, fail-fast), then lint alone on the tip, the base and the prefixes. Round 2 (A and C):
    // lint, the suite and redteam, green. So the suite and redteam ran once each, after every lint run of the search.
    const firstOther = rows.findIndex((x) => x.step !== 'lint');
    expect(rows.filter((x) => x.step === 'suite')).toHaveLength(1);
    expect(rows.filter((x) => x.step === 'redteam')).toHaveLength(1);
    expect(rows.slice(0, firstOther).filter((x) => x.step === 'lint').length).toBeGreaterThanOrEqual(5);
    // Every step after the first starts in a clean copy: the file the step before left is gone; the junction stays.
    const lintRuns = rows.filter((x) => x.step === 'lint');
    expect(lintRuns.map((x) => x.left)).toEqual(lintRuns.map(() => false));
    expect(rows.every((x) => x.nm)).toBe(true);
    // The main tree's node_modules is still there (the copy's junction was never followed).
    expect(fs.existsSync(path.join(p.repo, 'node_modules', 'marker.txt'))).toBe(true);
    expect(p.find('B').status).toBe('review');
    expect(p.find('A').status).toBe('done');
    expect(p.find('C').status).toBe('done');
  });
});

// ---- P0-4: base-health.json after a batch -------------------------------------------------------------------------

describe('BM-AUDIT-1 P0-4: base-health.json says red after a proven red base, green only when baseGate ran', { concurrent: true, timeout: 240_000 }, () => {
  const on = (commands: string[]) => ({
    gates: { quick: ['node check.js'], full: ['node check.js'] },
    baseGate: { enabled: true, commands },
  });

  it('a base the culprit search proves red is recorded red on that tip', async () => {
    const p = project({ extra: on(['node check.js']), baseFiles: { 'broken.txt': 'on the base\n' } });
    const base = p.seedGreenBase();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT MERGED');
    expect(r.out).toContain('BASE RED');
    const h = p.health();
    expect(h.current).toMatchObject({ tip: base, status: 'red' });
    expect(String(h.current.note)).toMatch(/merge --batch: .*the base, not a task/);
    expect(p.find('A').status).toBe('review');
  });

  // Review M1: red is recorded only when the base gate would see it, as green is recorded only when it ran.
  // BATCH-FAST-1: the batch gate is the quick list, so that is the list wider than the base gate.
  const wider = { gates: { quick: ['node check.js', 'node redteam.js'], full: ['node check.js', 'node redteam.js'] }, baseGate: { enabled: true, commands: ['node check.js'] } };

  it('M1: a base red in a base gate command (named by the gate) is recorded red, though the batch gate runs more', async () => {
    const p = project({ extra: wider, baseFiles: { 'broken.txt': 'on the base\n' } });
    const base = p.seedGreenBase();
    fs.writeFileSync(path.join(p.folder, 'red-out.txt'), 'RED: 1 of 2 gate(s) failed\nRed test files (1): node check.js. Run only them: node check.js\n');
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code).toBe(1);
    expect(r.out).toContain('BASE RED');
    expect(p.health().current).toMatchObject({ tip: base, status: 'red', failed: 'node check.js' });
  });

  it('M1: a base red in a command the base gate never runs (redteam) is not recorded: BASE UNCHECKED', async () => {
    const p = project({ extra: wider, baseFiles: { 'broken.txt': 'on the base\n' } });
    const base = p.seedGreenBase();
    fs.writeFileSync(path.join(p.folder, 'red-out.txt'), 'RED: 1 of 2 gate(s) failed\nRed test files (1): node redteam.js. Run only them: node redteam.js\n');
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/BASE UNCHECKED: develop at \w+ is red under the batch gate \(node redteam\.js\)/);
    expect(r.out).not.toContain('BASE RED');
    expect(p.health().current).toMatchObject({ tip: base, status: 'green' });
    // A red test file (no command the base gate names) under a full gate the base gate does not cover: not recorded.
    expect(BM.baseRedCovered({ commands: ['npx vitest run test/broken.test.ts'] }, ['node check.js'], wider.gates.full).covered).toBe(false);
  });

  it('nothing is recorded with the base gate off, or when the base moved during the batch', async () => {
    const off = project({ extra: { gates: { quick: ['node check.js'], full: ['node check.js'] } }, baseFiles: { 'broken.txt': 'on the base\n' } });
    off.track('A', { 'a.txt': 'A\n' });
    off.track('B', { 'b.txt': 'B\n' });
    const r1 = await off.run('merge', '--batch', 'A', 'B');
    expect(r1.out).toContain('NOT MERGED');
    // The culprit search got as far as proving the base red (review L2): only the recording is left out.
    expect(r1.out).toMatch(/red on the base \w+ too: the base, not a task/);
    expect(r1.out).not.toContain('BASE RED');
    expect(fs.existsSync(path.join(off.folder, 'base-health.json'))).toBe(false);

    const moved = project({ extra: on(['node check.js']), baseFiles: { 'broken.txt': 'on the base\n' } });
    const base = moved.seedGreenBase();
    moved.track('A', { 'a.txt': 'A\n' });
    moved.track('B', { 'b.txt': 'B\n' });
    fs.writeFileSync(path.join(moved.folder, 'move-base'), '');
    const r2 = await moved.run('merge', '--batch', 'A', 'B');
    expect(r2.out).toContain('NOT MERGED');
    expect(r2.out).toMatch(/red on the base \w+ too: the base, not a task/);
    expect(moved.g(['rev-parse', 'develop'])).not.toBe(base);
    expect(r2.out).not.toContain('BASE RED');
    expect(moved.health().current).toMatchObject({ tip: base, status: 'green' });
  });

  it('a green batch whose gate ran every baseGate command records BASE GREEN on the tip', async () => {
    const p = project({ extra: on(['node check.js']) });
    p.seedGreenBase();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    const tip = p.g(['rev-parse', 'develop']);
    expect(p.health().current).toMatchObject({ tip, status: 'green' });
  });

  it('a green batch whose gate did not run a baseGate command records no green: the base stays unchecked', async () => {
    const p = project({ extra: on(['node check.js', 'node smoke.js']) });
    const before = p.seedGreenBase();
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/BASE UNCHECKED: develop at \w+: the batch gate did not run the base gate command\(s\) node smoke\.js/);
    const tip = p.g(['rev-parse', 'develop']);
    expect(tip).not.toBe(before);
    expect(p.health().current.tip).not.toBe(tip);
  });

  it('sweepTemps removes the temp files of a dead writer only (review L2)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-sweep-'));
    temporary.push(dir);
    const files = ['auto-batch.lock.tmp-111-1-abc', 'auto-batch.json.tmp-222-1-abc', `auto-batch.lock.tmp-${process.pid}-1-abc`, 'auto-batch.lock', 'other.tmp-111-1-abc'];
    for (const f of files) fs.writeFileSync(path.join(dir, f), 'x');
    expect(BM.sweepTemps(dir, ['auto-batch.lock', 'auto-batch.json'], { alive: (pid: number) => pid === 222 })).toBe(1);
    expect(fs.readdirSync(dir).sort()).toEqual(files.filter((f) => !f.includes('-111-') || f.startsWith('other')).sort());
    expect(BM.sweepTemps(path.join(dir, 'missing'), ['auto-batch.lock'])).toBe(0);
    // takeAutoLock sweeps first: the dead writer's memory temp file goes too.
    expect(BM.takeAutoLock(dir, { alive: () => false, name: 'run.lock' }).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, 'auto-batch.json.tmp-222-1-abc'))).toBe(false);
  });

  it('baseCovered: each base gate command must be one of the full gate commands', () => {
    expect(BM.baseCovered(['npm run lint'], ['npm  run lint ', 'npm test'])).toEqual({ covered: true, missing: [] });
    expect(BM.baseCovered(['npm run lint', 'node smoke.js'], ['npm run lint'])).toEqual({ covered: false, missing: ['node smoke.js'] });
    expect(BM.baseCovered([], ['npm run lint']).covered).toBe(false);
    // baseRedCovered (review M1): a named red base gate command, or a base gate that runs every full gate command.
    const full = ['npm run lint', 'node scripts/test-phases.mjs', 'npm run redteam'];
    expect(BM.baseRedCovered({ commands: ['npm run lint'] }, ['npm run lint'], full)).toEqual({ covered: true, red: ['npm run lint'] });
    expect(BM.baseRedCovered({ commands: ['npm run redteam'] }, ['npm run lint'], full).covered).toBe(false);
    expect(BM.baseRedCovered({ commands: [] }, ['npm run lint'], full).covered).toBe(false);
    expect(BM.baseRedCovered({ commands: [] }, full, full).covered).toBe(true);
  });
});
