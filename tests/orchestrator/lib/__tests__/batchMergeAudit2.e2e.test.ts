/* e2e-ok: runs queue.mjs pulse-check and merge --batch in temporary repos, and spies on fs.writeFileSync for the half-write cases of BM-AUDIT-2 */
// =============================================================
// batchMergeAudit2.e2e.test.ts: the CLI smoke tests of BM-AUDIT-2 (plans/batch-merge-audit-2026-12-12.md P1-1,
// P1-4.2, P1-6) and the half-write cases of the auto batch's files (P1-4.3). The pure rules are in
// batchMergeAudit2.test.ts.
//
// Locks: (P1-1) one `pulse-check` with five tasks in review reads queue.json once and gate-evidence.json once (counted
// by a --require preload that wraps fs.readFileSync in the child), apart from two modules outside this task
// (OTHER_READERS); before, batchFacts read queue.json two to four times and the evidence store once or twice per task.
// (P1-4.2) `merge --batch --plan --json` prints the plan as one JSON line, which the auto batch's run reads instead of
// a regex on the text. (P1-6) `merge --batch` reads the time log for t_review while the queue lock is NOT held.
// (P1-4.3) the auto batch's lock and memory are written whole: a write that dies part way leaves the old file, or none.
// Temporary queues and repos only (QUEUE_FOLDER, QUEUE_GIT). Never the main repo.
// =============================================================

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** The environment a child gets: the test identity, and none of the caller's GIT_*, QUEUE_*, RAVENSEAT_* or NODE_OPTIONS. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_|RAVENSEAT_|NODE_OPTIONS$)/.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    GIT_AUTHOR_NAME: 'queue-test', GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
    GIT_COMMITTER_NAME: 'queue-test', GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
    ...extra,
  };
}

/**
 * The modules outside BM-AUDIT-2's files that read queue.json once more each pulse on their own (cli/conflicts.mjs
 * predictionNow twice, cli/inspection.mjs allTasks once; reported as a finding, not this task's to change). Their reads
 * are counted apart, under "other", so the count below is the pulse's own read plus everything the batch merge reads.
 */
const OTHER_READERS = ['conflicts.mjs', 'inspection.mjs'];

/**
 * The preload: counts fs.readFileSync calls per file name (queue.json, gate-evidence.json), and the reads of the time
 * log (times.jsonl) made while the queue lock folder (.lockState) exists, and writes them at exit.
 */
const PRELOAD = [
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  'const out = process.env.BM_AUDIT2_COUNTS;',
  "const lock = path.join(process.env.QUEUE_FOLDER, '.lockState');",
  `const other = ${JSON.stringify(OTHER_READERS)};`,
  'const counts = {};',
  'const orig = fs.readFileSync;',
  'const exists = fs.existsSync;',
  'fs.readFileSync = function (file, ...rest) {',
  "  if (typeof file === 'string' || file instanceof URL) {",
  '    const name = path.basename(String(file));',
  "    if (name === 'queue.json' || name === 'gate-evidence.json') {",
  "      const stack = String(new Error().stack ?? '');",
  "      const key = other.some((m) => stack.includes(m)) ? `other ${name}` : name;",
  '      counts[key] = (counts[key] ?? 0) + 1;',
  '    }',
  "    if (name === 'times.jsonl') {",
  "      const key = exists(lock) ? 'times.jsonl under lock' : 'times.jsonl';",
  '      counts[key] = (counts[key] ?? 0) + 1;',
  '    }',
  '  }',
  '  return orig.call(this, file, ...rest);',
  '};',
  // The git diff calls (their argv joined), so a test can see which tips were diffed.
  "const cp = require('node:child_process');",
  'const origSpawn = cp.spawnSync;',
  'cp.spawnSync = function (cmd, args, ...rest) {',
  "  if (cmd === 'git' && Array.isArray(args) && args.includes('diff')) (counts.diffs ??= []).push(args.join(' '));",
  '  return origSpawn.call(this, cmd, args, ...rest);',
  '};',
  "require('node:module').syncBuiltinESMExports();",
  "process.on('exit', () => fs.writeFileSync(out, JSON.stringify(counts)));",
  '',
].join('\n');

/**
 * A temporary project on develop with `ids` in review, each with its own file on queue/<id> and receive's green
 * gate_check on its tip, and (mode own) a green quick entry in gate-evidence.json. The injected runner
 * (QUEUE_MERGE_RUNNING) is green on every step. `run` starts queue.mjs under the counting preload.
 */
function project(ids: string[], { mode = 'own', dplus = [] }: { mode?: 'own' | 'off'; dplus?: string[] } = {}) {
  const tips: Record<string, string> = {};
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bm-audit2-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'shared.txt'), 'base\n');
  g(['add', '--', 'shared.txt']);
  g(['commit', '-q', '-m', 'start']);
  const tasks: Record<string, unknown>[] = [];
  const entries: Record<string, unknown>[] = [];
  for (const [n, id] of ids.entries()) {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    fs.writeFileSync(path.join(repo, `${id}.txt`), `${id}\n`);
    g(['add', '--', `${id}.txt`]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
    const tip = g(['rev-parse', `queue/${id}`]);
    tips[id] = tip;
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: dplus.includes(id) ? 'D+' : 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: [`${id}.txt`], started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${n}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip },
    });
    entries.push({ id: `ge-${id}`, sha: tip, kind: 'quick', ok: true, writer: 'orchestrator', commands: ['node check.js'], gates: ['node check.js'] });
  }
  seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  fs.writeFileSync(path.join(folder, 'gate-evidence.json'), JSON.stringify({ version: 1, entries }));
  const times = path.join(folder, 'times.jsonl');
  fs.writeFileSync(times, `${JSON.stringify({ time: '2026-01-01T00:00:00.000Z', event: 'start', label: 'x' })}\n`);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode },
    identity: { allow: ['queue-test@example.invalid'] },
  }));
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(runner, "export default () => ({ code: 0, out: 'ALL GREEN' });\n");
  const preload = path.join(folder, 'count-reads.cjs');
  fs.writeFileSync(preload, PRELOAD);
  const counts = path.join(folder, 'counts.json');
  const env = cleanEnv({
    QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: times, QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5', QUEUE_WAIT: 'off', QUEUE_GATE_QUEUE: 'off', QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'), BM_AUDIT2_COUNTS: counts, QUEUE_MERGE_RUNNING: runner,
  });
  const run = (...args: string[]) =>
    new Promise<{ status: number | null; out: string; stdout: string; counts: Record<string, number> & { diffs?: string[] } }>((resolve) => {
      fs.rmSync(counts, { force: true });
      // hermetic-env: env is cleanEnv's, built above
      const child = spawn(process.execPath, ['--require', preload, QUEUE, ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill(), 200_000);
      child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
      child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
      child.on('close', (status) => {
        clearTimeout(timer);
        const seen = fs.existsSync(counts) ? JSON.parse(fs.readFileSync(counts, 'utf8')) : {};
        resolve({ status, out: stdout + stderr, stdout, counts: seen });
      });
    });
  const find = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Record<string, unknown>[] }).tasks.find((t) => t.id === id);
  return { run, find, tips };
}

describe('BM-AUDIT-2: the batch merge CLI (temp repos)', { concurrent: true, timeout: 240_000 }, () => {
  it('P1-1: one pulse-check with five tasks in review reads queue.json and gate-evidence.json once each', async () => {
    const p = project(['A', 'B', 'C', 'D', 'E']);
    const r = await p.run('pulse-check');
    expect(r.out).not.toMatch(/Error|does not parse/);
    // Main's code read queue.json 12 times here outside the other readers, and the evidence store 5 times.
    expect({ 'queue.json': r.counts['queue.json'], 'gate-evidence.json': r.counts['gate-evidence.json'] }).toEqual({ 'queue.json': 1, 'gate-evidence.json': 1 });
    expect(r.counts['other gate-evidence.json']).toBeUndefined();
  });

  it('P1-1: a task already ruled out (D+) costs no git diff, and an eligible one no second diff of the same range', async () => {
    // Evidence off: receive's green gate_check on the tip is the gate, so A, B and C go the whole way through batchFacts.
    const p = project(['A', 'B', 'C', 'D', 'E'], { mode: 'off', dplus: ['D', 'E'] });
    const r = await p.run('pulse-check');
    const diffsOf = (id: string) => (r.counts.diffs ?? []).filter((d) => d.includes(p.tips[id]));
    // Main's code ran the name-status diff, the full diff and the ACMR diff for D and E too.
    expect(diffsOf('D')).toEqual([]);
    expect(diffsOf('E')).toEqual([]);
    // A: the name-status diff and the full diff (focus markers, catalog), no --diff-filter=ACMR run of its own.
    expect(diffsOf('A').some((d) => d.includes('--name-status'))).toBe(true);
    expect(diffsOf('A').some((d) => / diff refs\/heads\/develop\.\.\./.test(d))).toBe(true);
    expect(diffsOf('A').some((d) => d.includes('--diff-filter=ACMR'))).toBe(false);
  });

  it('P1-4.2: merge --batch --plan --json prints the plan as one JSON line (the auto batch reads it, no text regex)', async () => {
    const p = project(['A', 'B', 'C'], { mode: 'off' });
    const r = await p.run('merge', '--batch', '--plan', '--json', 'A', 'B', 'C');
    expect(r.status).toBe(0);
    const plan = BM.planFromJson(r.stdout);
    // Main's code ignored --json and printed only text: no JSON line, so planFromJson gave null.
    expect(plan).not.toBeNull();
    expect(plan.verdict).toBe('BATCH');
    expect(plan.chain).toEqual(['A', 'B', 'C']);
    expect(plan.solo).toEqual([]);
    expect(plan.lines.some((l: string) => l.startsWith('VERDICT: BATCH A B C'))).toBe(true);
    // The text lines are inside the JSON, not printed beside it.
    expect(r.stdout).not.toMatch(/^VERDICT: /m);
  });

  it('P1-6: merge --batch reads the time log for t_review outside the queue lock', async () => {
    const p = project(['A', 'B'], { mode: 'off' });
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.out).toMatch(/BATCH DONE: 2 task\(s\)/);
    expect(p.find('A')?.status).toBe('done');
    // Main's code read it inside edit(), under the lock: one read per landed task.
    expect(r.counts['times.jsonl under lock'] ?? 0).toBe(0);
    expect(r.counts['times.jsonl']).toBeGreaterThan(0);
  });
});

describe('BM-AUDIT-2 P1-4.3: the auto batch lock and memory are written whole', () => {
  const folder = () => {
    const f = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bm-audit2-auto-')));
    temporary.push(f);
    return f;
  };
  /** fs.writeFileSync that writes the first 5 characters and then fails (a write that dies part way). */
  const dyingWrites = () => {
    const real = fs.writeFileSync;
    return vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView) => {
      real(file, String(data).slice(0, 5));
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }) as typeof fs.writeFileSync);
  };

  it('a memory write that dies part way leaves the last memory readable', () => {
    const f = folder();
    expect(BM.writeAutoMemory(f, { key: 'A,B@abc', at: 'x', ids: ['A', 'B'] })).toBe(true);
    dyingWrites();
    expect(BM.writeAutoMemory(f, { key: 'A,B,C@abc', at: 'y', ids: ['A', 'B', 'C'] })).toBe(false);
    vi.restoreAllMocks();
    // Main's code wrote straight into auto-batch.json: half a file, read as no memory at all.
    expect(BM.readAutoMemory(f)).toMatchObject({ key: 'A,B@abc' });
    expect(fs.readdirSync(f).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('a lock refresh that dies part way leaves the lock whole', () => {
    const f = folder();
    expect(BM.takeAutoLock(f, { now: Date.parse('2026-12-14T10:00:00Z'), key: 'k' }).ok).toBe(true);
    dyingWrites();
    expect(BM.refreshAutoLock(f, { now: Date.parse('2026-12-14T10:05:00Z') })).toBe(false);
    vi.restoreAllMocks();
    const lock = JSON.parse(fs.readFileSync(path.join(f, 'auto-batch.lock'), 'utf8'));
    expect(lock).toMatchObject({ pid: process.pid, at: '2026-12-14T10:00:00.000Z', key: 'k' });
    expect(BM.refreshAutoLock(f, { now: Date.parse('2026-12-14T10:06:00Z') })).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(f, 'auto-batch.lock'), 'utf8')).at).toBe('2026-12-14T10:06:00.000Z');
    BM.releaseAutoLock(f);
  });

  it('a lock take that dies part way leaves no half lock behind', () => {
    const f = folder();
    dyingWrites();
    expect(BM.takeAutoLock(f, { key: 'k' }).ok).toBe(false);
    vi.restoreAllMocks();
    // Main's code left a five-character auto-batch.lock, read as held by a run that has just started.
    expect(fs.existsSync(path.join(f, 'auto-batch.lock'))).toBe(false);
    expect(fs.readdirSync(f)).toEqual([]);
    expect(BM.takeAutoLock(f, { key: 'k' }).ok).toBe(true);
    // The create stays exclusive: a second take finds it held.
    expect(BM.takeAutoLock(f, { key: 'k', pid: process.pid + 1 }).ok).toBe(false);
    BM.releaseAutoLock(f);
  });
});
