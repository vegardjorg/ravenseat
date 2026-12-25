/* e2e-ok: runs queue.mjs pulse-check and merge --batch in temporary repos, and spies on fs.writeFileSync for the half-write cases of BM-AUDIT-2 */
// =============================================================
// batchMergeAudit2.e2e.test.ts: the CLI smoke tests of BM-AUDIT-2 (plans/batch-merge-audit-2026-12-12.md P1-1,
// P1-4.2, P1-6) and the half-write cases of the auto batch's files (P1-4.3). The pure rules are in
// batchMergeAudit2.test.ts.
//
// Locks: (P1-1) one `pulse-check` with five tasks in review reads queue.json once and gate-evidence.json once (counted
// by a --require preload that wraps fs.readFileSync in the child), for the whole pulse; before, batchFacts read
// queue.json two to four times and the evidence store once or twice per task, and cli/conflicts.mjs and
// cli/inspection.mjs read queue.json three more times. (P1-4.1) the auto batch's count (pulseCheck autoReady) leaves
// out a task with a red evidence entry on its tip, whatever receive's record says.
// (P1-4.2) `merge --batch --plan --json` prints the plan as one JSON line, which the auto batch's run reads instead of
// a regex on the text. (P1-6) `merge --batch` reads the time log for t_review while the queue lock is NOT held.
// (P1-4.3) the auto batch's lock and memory are written whole: a write that dies part way leaves the old file, or none.
// (BATCH-CLOG-1) the pulse after a batch that hit the time limit, a batch that cannot fit in gates.timeoutSec, and
// `merge --batch-stop` on a real running batch.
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
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
const { pidAlive } = require('../../../../plugin/scripts/orchestrator/lib/pidIdentity.js');
/** The temp config's gates, and the setup hash a trusted entry under them carries. */
const GATES = { quick: ['node check.js'] };
const SETUP = GE.setupHash(GATES);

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

/**
 * The environment a child gets: the test identity, and none of the caller's GIT_*, QUEUE_* or RAVENSEAT_*. NODE_OPTIONS
 * stays as the run set it, with the hidden-window preload (vitest.config.mjs, lib/hideWindows.cjs): removing it opened a
 * console window for every git and gate child on Windows (TEST-HYGIENE-BUGS-1, audit 18.12 1.5). The read counter is
 * its own --require on argv.
 */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;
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
 * The preload: counts fs.readFileSync calls per file name (queue.json, gate-evidence.json), and the reads of the time
 * log (times.jsonl) made while the queue lock folder (.lockState) exists, and writes them at exit.
 */
const PRELOAD = [
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  'const out = process.env.BM_AUDIT2_COUNTS;',
  "const lock = path.join(process.env.QUEUE_FOLDER, '.lockState');",
  'const counts = {};',
  'const orig = fs.readFileSync;',
  'const exists = fs.existsSync;',
  'fs.readFileSync = function (file, ...rest) {',
  "  if (typeof file === 'string' || file instanceof URL) {",
  '    const name = path.basename(String(file));',
  "    if (name === 'queue.json' || name === 'gate-evidence.json') counts[name] = (counts[name] ?? 0) + 1;",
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
  // BATCH-LOCK-REFRESH-1: every rename onto the auto batch's lock fails (EIO: a code that is not retried, so no waiting),
  // after BM_AUDIT2_LOCK has changed the lock: taken (another live pid), gone, stale (a year old), or busy (as it was).
  'const mode = process.env.BM_AUDIT2_LOCK;',
  'const origRename = fs.renameSync;',
  'if (mode) fs.renameSync = function (from, to) {',
  "  if (path.basename(String(to)) !== 'auto-batch.lock') return origRename.call(this, from, to);",
  "  const lock = JSON.parse(orig(to, 'utf8'));",
  "  if (mode === 'taken') fs.writeFileSync(to, JSON.stringify({ ...lock, pid: process.ppid }));",
  "  if (mode === 'gone') fs.rmSync(to);",
  "  if (mode === 'stale') fs.writeFileSync(to, JSON.stringify({ ...lock, at: new Date(Date.now() - 365 * 86400000).toISOString() }));",
  "  throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });",
  '};',
  // MERGE-BUSY-TREE-1: a run that starts after the pulse looked: its done file goes when the named file is first written.
  'const late = process.env.BM_AUDIT2_RUN_AT;',
  'const beforeLate = fs.renameSync;',
  'if (late) fs.renameSync = function (from, to) {',
  "  if (path.basename(String(to)) === late) fs.rmSync(path.join(process.env.QUEUE_FOLDER, 'runs', 'heavy-abc123.done.json'), { force: true });",
  '  return beforeLate.call(this, from, to);',
  '};',
  "require('node:module').syncBuiltinESMExports();",
  "process.on('exit', () => fs.writeFileSync(out, JSON.stringify(counts)));",
  '',
].join('\n');

/**
 * A temporary project on develop with `ids` in review, each with its own file on queue/<id> and receive's green
 * gate_check on its tip, and (mode own) a green quick entry in gate-evidence.json. The injected runner
 * (QUEUE_MERGE_RUNNING) is green on every step. `run` starts queue.mjs under the counting preload.
 * Options: `red` ids get a red quick entry on their tip instead, `missing` ids none; `deferred` ids have receive's
 * record deferred on their tip (ok null) instead of green; `merge` is the config's merge block (merge.autoBatch);
 * `runnerText(folder)` is the injected runner's source instead of the all-green one.
 */
type Options = {
  mode?: 'own' | 'off'; dplus?: string[]; red?: string[]; missing?: string[]; deferred?: string[]; merge?: Record<string, unknown>;
  runnerText?: (folder: string) => string;
  /** cicd-RV12: more keys for the temp config, and per id extra files its branch adds (outside its owned_files). */
  config?: Record<string, unknown>; extra?: Record<string, string[]>;
  /** BATCH-LOCK-1: more environment for the child (RAVENSEAT_AUTO_BATCH=inline). */
  env?: Record<string, string>;
};
function project(ids: string[], { mode = 'own', dplus = [], red = [], missing = [], deferred = [], merge, runnerText, config = {}, extra = {}, env: more = {} }: Options = {}) {
  const tips: Record<string, string> = {};
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bm-audit2-')));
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
  const entries: Record<string, unknown>[] = [];
  for (const [n, id] of ids.entries()) {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    fs.writeFileSync(path.join(repo, `${id}.txt`), `${id}\n`);
    for (const rel of extra[id] ?? []) {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), `${id}\n`);
    }
    g(['add', '--', `${id}.txt`, ...(extra[id] ?? [])]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
    const tip = g(['rev-parse', `queue/${id}`]);
    tips[id] = tip;
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: dplus.includes(id) ? 'D+' : 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: [`${id}.txt`], started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${n}:00.000Z`, branch: `queue/${id}`,
      gate_check: deferred.includes(id) ? { ok: null, state: 'deferred', tip } : { ok: true, tip },
    });
    if (!missing.includes(id))
      entries.push({
        id: `ge-${id}`, sha: tip, kind: 'quick', ok: !red.includes(id), clean: true, setup_hash: SETUP,
        writer: 'orchestrator', commands: GATES.quick, gates: GATES.quick,
      });
  }
  seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  fs.writeFileSync(path.join(folder, 'gate-evidence.json'), JSON.stringify({ version: 1, entries }));
  const times = path.join(folder, 'times.jsonl');
  fs.writeFileSync(times, `${JSON.stringify({ time: '2026-01-01T00:00:00.000Z', event: 'start', label: 'x' })}\n`);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    baseBranch: 'develop', gates: GATES, baseGate: { enabled: false }, gateEvidence: { mode },
    identity: { allow: ['queue-test@example.invalid'] }, ...(merge ? { merge } : {}), ...config,
  }));
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(runner, runnerText ? runnerText(folder) : "export default () => ({ code: 0, out: 'ALL GREEN' });\n");
  const preload = path.join(folder, 'count-reads.cjs');
  fs.writeFileSync(preload, PRELOAD);
  const counts = path.join(folder, 'counts.json');
  const env = cleanEnv({
    QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: times, QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5', QUEUE_WAIT: 'off', QUEUE_GATE_QUEUE: 'off', QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'), BM_AUDIT2_COUNTS: counts, QUEUE_MERGE_RUNNING: runner,
    ...more,
  });
  const run = (...args: string[]) =>
    new Promise<{ status: number | null; out: string; stdout: string; counts: Record<string, number> & { diffs?: string[] } }>((resolve) => {
      fs.rmSync(counts, { force: true });
      // hermetic-env: env is cleanEnv's, built above
      const child = spawn(process.execPath, ['--require', preload, QUEUE, ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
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
  return { run, find, tips, folder, head: () => g(['rev-parse', 'refs/heads/develop']) };
}

describe('BM-AUDIT-2: the batch merge CLI (temp repos)', { concurrent: true, timeout: 240_000 }, () => {
  it('P1-1: one pulse-check with five tasks in review reads queue.json and gate-evidence.json once each', async () => {
    const p = project(['A', 'B', 'C', 'D', 'E']);
    const r = await p.run('pulse-check');
    expect(r.out).not.toMatch(/Error|does not parse/);
    // Main's code read queue.json 15 times here (12 in the batch merge, 3 in conflicts.mjs and inspection.mjs), and the
    // evidence store 5 times. Now the whole pulse reads each once.
    expect({ 'queue.json': r.counts['queue.json'], 'gate-evidence.json': r.counts['gate-evidence.json'] }).toEqual({ 'queue.json': 1, 'gate-evidence.json': 1 });
  });

  it('P1-1: a task out for a red or missing gate costs no full git diff (only the name-status read before the gate)', async () => {
    const p = project(['A', 'B', 'C', 'D', 'E'], { red: ['D'], missing: ['E'] });
    const r = await p.run('pulse-check');
    const diffsOf = (id: string) => (r.counts.diffs ?? []).filter((d) => d.includes(p.tips[id]));
    const full = (id: string) => diffsOf(id).filter((d) => / diff refs\/heads\/develop\.\.\./.test(d));
    // Main's code ran the full diff (and the guard on it) for every task in review, D and E too.
    expect(full('D')).toEqual([]);
    expect(full('E')).toEqual([]);
    expect(diffsOf('D').every((d) => d.includes('--name-status'))).toBe(true);
    expect(diffsOf('E').every((d) => d.includes('--name-status'))).toBe(true);
    // A green task still goes the whole way: the full diff is read for it.
    expect(full('A').length).toBeGreaterThan(0);
  });

  it('P1-4.1: the auto batch count leaves out a red evidence entry on a tip, after a green or a deferred receive record', async () => {
    // A: receive green, evidence red. B: receive deferred, evidence red. C, D: green. A live lock (this test's pid) keeps
    // the pulse read-only, and its AUTO BATCH running line names the tasks ready to merge.
    const own = project(['A', 'B', 'C', 'D'], { red: ['A', 'B'], deferred: ['B'], merge: { autoBatch: 1 } });
    fs.writeFileSync(path.join(own.folder, 'auto-batch.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), key: 'x' }));
    const o = (await own.run('pulse-check', '--include-owner')).out;
    // Main's code counted receive's record only: 4 task(s) ready to merge (A B C D).
    expect(o).toMatch(/AUTO BATCH running: .*; 2 task\(s\) ready to merge \(C D\)\./);
    expect(own.find('A')?.status).toBe('review');

    // Evidence off (evidenceGate null): receive's record decides, as before; the red entries are not read.
    const off = project(['A', 'B', 'C', 'D'], { mode: 'off', red: ['A', 'B'], deferred: ['B'], merge: { autoBatch: 1 } });
    fs.writeFileSync(path.join(off.folder, 'auto-batch.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), key: 'x' }));
    expect((await off.run('pulse-check', '--include-owner')).out).toMatch(/AUTO BATCH running: .*; 4 task\(s\) ready to merge \(A B C D\)\./);
  });

  it('BATCH-LOCK-1 (FR-105): a held merge lock makes the auto batch wait, with no memory; the next pulse after it starts', async () => {
    const p = project(['A', 'B'], { merge: { autoBatch: 1 }, env: { RAVENSEAT_AUTO_BATCH: 'inline' } });
    // A live merge lock: a lib/queueLock.js token of this test's process, as `merge BATCH-S20` held it.
    const lockDir = path.join(p.folder, '.mergeLock');
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, 'owner-1.json'), JSON.stringify({
      task: 'BATCH-S20', command: 'merge', generation: 1, pid: process.pid, nonce: 'fake-nonce', hostname: os.hostname(), started: new Date().toISOString(),
    }));
    const memory = path.join(p.folder, 'auto-batch.json');
    const held = (await p.run('pulse-check', '--include-owner')).out;
    // Main's code started the batch here, and every merge in it exited 1 on the lock.
    expect(held).toMatch(new RegExp(`AUTO BATCH waits for merge BATCH-S20 \\(pid ${process.pid}\\): the merge lock is held; 2 task\\(s\\) ready to merge \\(A B\\)`));
    expect(held).not.toMatch(/AUTO BATCH started/);
    expect(fs.existsSync(memory)).toBe(false);
    expect(p.find('A')?.status).toBe('review');

    fs.rmSync(lockDir, { recursive: true, force: true });
    const free = (await p.run('pulse-check', '--include-owner')).out;
    expect(free).toMatch(/AUTO BATCH started for A B /);
    expect(fs.existsSync(memory)).toBe(true);
  });

  it('BATCH-LOCK-REFRESH-1: a lock that cannot be written but is still this run\'s does not stop the batch, and the log has the error code', async () => {
    const p = project(['A', 'B'], { merge: { autoBatch: 1 }, env: { RAVENSEAT_AUTO_BATCH: 'inline', BM_AUDIT2_LOCK: 'busy' } });
    const { out } = await p.run('pulse-check', '--include-owner');
    expect(out).toMatch(/AUTO BATCH: the lock could not be refreshed \(EIO\), but it is still this run's; going on with \S+ merge --batch A B/);
    expect(out).toMatch(/AUTO BATCH \S+ merge --batch A B[^\n]*: exit 0/);
    expect(out).not.toMatch(/stopped before/);
    expect(p.find('A')?.status).toBe('done');
    expect(p.find('B')?.status).toBe('done');
  });

  it.each([
    ['taken', /AUTO BATCH: the lock is no longer this run's; stopped before \S+ merge --batch A B/],
    ['gone', /AUTO BATCH: the lock is no longer this run's; stopped before \S+ merge --batch A B/],
    ['stale', /AUTO BATCH: the lock is so old that another run may take it, and it could not be refreshed \(EIO\); stopped before \S+ merge --batch A B/],
  ])('BATCH-LOCK-REFRESH-1: a failed refresh with the lock %s stops the batch before the next merge', async (mode, line) => {
    const p = project(['A', 'B'], { merge: { autoBatch: 1 }, env: { RAVENSEAT_AUTO_BATCH: 'inline', BM_AUDIT2_LOCK: mode } });
    const head = p.head();
    const { out } = await p.run('pulse-check', '--include-owner');
    expect(out).toMatch(line);
    expect(out).not.toMatch(/AUTO BATCH \S+ merge [^\n]*: exit/);
    expect(p.head()).toBe(head);
    for (const id of ['A', 'B']) expect(p.find(id)?.status).toBe('review');
  });

  it('P1-1: a task already ruled out (D+) costs no git diff,and an eligible one no second diff of the same range', async () => {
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

  it('cicd-RV12: mergeGuard.mode "warn" in the config is ignored; a task changing a protected path it does not own goes solo', async () => {
    // SAFETY-ALWAYS-ON-1: the batch plan reads the guard as "stop", never "warn". With "warn" read from the config, B rode in the chain
    // (A B C) and only merge-track.mjs stopped it later.
    const p = project(['A', 'B', 'C'], { mode: 'off', config: { protectedPaths: ['guarded/**'], mergeGuard: { mode: 'warn' } }, extra: { B: ['guarded/g.txt'] } });
    const r = await p.run('merge', '--batch', '--plan', '--json', 'A', 'B', 'C');
    expect(r.status, r.out).toBe(0);
    const plan = BM.planFromJson(r.stdout);
    expect(plan, r.out).not.toBeNull();
    expect(plan.chain).toEqual(['A', 'C']);
    // SEC-EASE-2 (owner 17.12): off the stop floor a protected path is eased to a warning; the solo merge warns and
    // merges it, so the batch reason says so (cicd-RV95) and B still goes solo.
    expect(plan.solo.find((s: { id: string }) => s.id === 'B')?.reason).toBe(
      'the merge guard warns on a protected path, so it merges solo: guarded/g.txt (a protected path eased to a warning; the solo merge warns and merges it)',
    );
  });

  it('cicd-RV12: with mergeGuard.stopAll true the guard stops a protected path again, and the batch reason says it stops', async () => {
    const p = project(['A', 'B', 'C'], { mode: 'off', config: { protectedPaths: ['guarded/**'], mergeGuard: { mode: 'warn', stopAll: true } }, extra: { B: ['guarded/g.txt'] } });
    const r = await p.run('merge', '--batch', '--plan', '--json', 'A', 'B', 'C');
    expect(r.status, r.out).toBe(0);
    const plan = BM.planFromJson(r.stdout);
    expect(plan, r.out).not.toBeNull();
    expect(plan.chain).toEqual(['A', 'C']);
    const reason = plan.solo.find((s: { id: string }) => s.id === 'B')?.reason;
    expect(reason).toMatch(/^the merge guard stops its own diff: guarded\/g\.txt/);
    expect(reason).not.toMatch(/eased to a warning/);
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

  it('P1-3.2: a red batch gate runs its red files with the gate env (QUEUE_GATE_BASE = the base head, the run kind)', async () => {
    // The injected runner: the batch gate is red with one red file; each batch-files run writes the env it got.
    const runnerText = (folder: string) => [
      "import fs from 'node:fs';",
      `const out = ${JSON.stringify(path.join(folder, 'files-env.jsonl'))};`,
      'export default ({ step, base, env }) => {',
      "  if (step === 'batch-gate') return { code: 1, out: 'RED: 1 of 1 gate(s) failed\\nRed test files (1): test/broken.test.ts. Run only them: npx vitest run test/broken.test.ts\\n' };",
      "  if (step === 'batch-files') {",
      '    fs.appendFileSync(out, JSON.stringify({ base, gateBase: env?.QUEUE_GATE_BASE ?? null, run: env?.QUEUE_GATE_RUN ?? null }) + "\\n");',
      "    return { code: 0, out: 'ALL GREEN' };",
      '  }',
      "  return { code: 0, out: 'ALL GREEN' };",
      '};',
      '',
    ].join('\n');
    const p = project(['A', 'B'], { mode: 'off', runnerText });
    const mainHead = p.head();
    await p.run('merge', '--batch', 'A', 'B');
    const file = path.join(p.folder, 'files-env.jsonl');
    expect(fs.existsSync(file)).toBe(true);
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.length).toBeGreaterThan(0);
    // Main's code ran the red files with the caller's env: no QUEUE_GATE_BASE (the batch gate had one) and no run kind.
    for (const row of rows) {
      expect(row.base).toBe(mainHead);
      expect(row.gateBase).toBe(mainHead);
      expect(row.run).toBe(BM.filesRunEnv({}, { base: mainHead }).QUEUE_GATE_RUN);
    }
  });
});

// On its own, so its pulses do not load the tests below, which are timed against processes that end.
describe('PLUGIN-DECIDE-2: the pulse with a task a launcher started (temp repos)', () => {
  // e2e-ok: the step reads the real queue file, config and locks. The rule itself: batchMerge.unit.test.ts.
  it('it is in no automatic batch and no merge of one; the NO NEW BATCH line names it', async () => {
    const launch = (p: { folder: string }, id: string) => {
      const file = path.join(p.folder, 'queue.json');
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      q.tasks.find((t: { id: string }) => t.id === id).launcher_started = { at: '2026-01-01T00:00:00.000Z', mode: 'local' };
      fs.writeFileSync(file, JSON.stringify(q));
    };
    const env = { RAVENSEAT_AUTO_BATCH: 'inline' };
    const runnerText = () => "export default ({ step }) => (step === 'batch-gate' ? { code: 1, out: 'TIMEOUT: 1 of 1 gate(s) --full stopped at the time budget (3600 s, gates.timeoutSec); not green' } : { code: 0, out: 'ALL GREEN' });\n";
    const p = project(['A', 'B', 'C'], { merge: { autoBatch: 1 }, env, runnerText });
    launch(p, 'C');
    expect((await p.run('pulse-check')).out).toMatch(/AUTO BATCH started for A B /);
    const second = await p.run('pulse-check');
    expect(second.out).toMatch(/NO NEW BATCH: .* merge A --wait, then the same for B\..* A launcher started C: merge by hand after a look, one at a time: \S+ merge C --wait\./);
    expect(p.find('C')?.status).toBe('review');

    const one = project(['A'], { merge: { autoBatch: 3 }, env, config: { autonomy: { transitions: 'safe' } } });
    launch(one, 'A');
    const head = one.head();
    expect((await one.run('pulse-check')).out).not.toMatch(/AUTO MERGE started|AUTO BATCH started/);
    expect(one.head()).toBe(head);
    // The same task with tracks.autoMerge on is merged, so it was the launcher that held it.
    const file = path.join(one.folder, 'queue.config.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), tracks: { autoMerge: true } }));
    expect((await one.run('pulse-check')).out).toMatch(/AUTO MERGE started for A /);
  }, 240_000);
});

describe('MERGE-BUSY-TREE-1: the pulse with a live run in a ready task\'s worktree (temp repos)', () => {
  // e2e-ok: the step reads the real run files and git's worktree list. The rule itself: autonomyWire.test.ts.
  const withRun = (more: Record<string, string> = {}) => {
    const p = project(['A'], { merge: { autoBatch: 3 }, env: { RAVENSEAT_AUTO_BATCH: 'inline', ...more }, config: { autonomy: { transitions: 'safe' } } });
    const tree = path.join(p.folder, 'tree-a');
    execFileSync('git', ['-C', path.join(p.folder, 'repo'), 'worktree', 'add', '-q', tree, 'queue/A'], { env: cleanEnv({}), stdio: 'ignore', windowsHide: true });
    const file = (ext: string) => path.join(p.folder, 'runs', `heavy-abc123${ext}`);
    fs.mkdirSync(path.join(p.folder, 'runs'), { recursive: true });
    fs.writeFileSync(file('.json'), JSON.stringify({ id: 'heavy-abc123', command: 'heavy', args: ['--', `npx vitest run --root ${tree}`], keyCwd: p.folder, cwd: p.folder, startedAt: new Date().toISOString(), hardSec: 3600 }));
    fs.writeFileSync(file('.pid'), String(process.pid));
    return { p, tree, file, head: p.head() };
  };

  it.each([
    ['before the merge run starts', 'auto-batch.json', /AUTO BATCH: A run heavy-abc123 still uses its worktree.*Nothing was done; /],
    ['right before the merge step', 'auto-batch.lock', /AUTO BATCH left A: run heavy-abc123 still uses its worktree/],
  ])('a run that appears after the pulse looked, %s: nothing is merged', async (_when, at, line) => {
    const { p, tree, file, head } = withRun({ BM_AUDIT2_RUN_AT: at });
    fs.writeFileSync(file('.done.json'), JSON.stringify({ exit: 0 }));
    const { out } = await p.run('pulse-check');
    expect(out).toMatch(/AUTO MERGE started for A /); // the pulse itself saw no live run
    expect(out).toMatch(line);
    expect(out).not.toMatch(/AUTO BATCH \S+ merge A [^\n]*: exit/);
    expect(p.head()).toBe(head);
    expect(fs.existsSync(tree)).toBe(true);
  }, 240_000);

  it('it does not merge and says why once; the pulse after the run has ended merges', async () => {
    const { p, tree, file, head } = withRun();
    const held = (await p.run('pulse-check')).out;
    expect(held.match(/^AUTO SKIP .*run heavy-abc123 still uses its worktree/gm), held).toHaveLength(1);
    expect(held).not.toMatch(/AUTO MERGE started/);
    expect(p.head()).toBe(head);
    expect(fs.existsSync(tree)).toBe(true);
    fs.writeFileSync(file('.done.json'), JSON.stringify({ exit: 0 }));
    const free = (await p.run('pulse-check')).out;
    expect(free).toMatch(/AUTO MERGE started for A /);
    expect(free).toMatch(/^AUTO BATCH \S+ merge A --without-fill: exit /m); // the merge step ran (the injected runner makes no merge commit)
  }, 240_000);
});

// The rules are pure and locked in batchClog.test.ts; these run the commands once for real, so the wiring is checked too
// (which file the memory is in, which locks the stop reads, what the pulse prints).
describe('BATCH-CLOG-1: a batch that gives no verdict (temp repos)', { concurrent: true, timeout: 240_000 }, () => {
  const memoryOf = (folder: string) => JSON.parse(fs.readFileSync(path.join(folder, 'auto-batch.json'), 'utf8'));
  /** Waits until `check` holds, at most `ms`. */
  const until = async (check: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    return check();
  };

  it('after a time limit one more ready task starts no batch on that head; the pulse names the single merges', async () => {
    const runnerText = (folder: string) => [
      "import fs from 'node:fs';",
      'export default ({ step }) => {',
      "  if (step !== 'batch-gate') return { code: 0, out: 'ALL GREEN' };",
      `  fs.appendFileSync(${JSON.stringify(path.join(folder, 'gate-runs.txt'))}, 'x');`,
      "  return { code: 1, out: 'TIMEOUT: 1 of 1 gate(s) --full stopped at the time budget (3600 s, gates.timeoutSec); not green' };",
      '};',
      '',
    ].join('\n');
    const p = project(['A', 'B', 'C', 'D', 'E', 'F'], { missing: ['F'], merge: { autoBatch: 3 }, env: { RAVENSEAT_AUTO_BATCH: 'inline' }, runnerText });
    const gateRuns = () => fs.readFileSync(path.join(p.folder, 'gate-runs.txt'), 'utf8').length;
    const head = p.head();
    const first = await p.run('pulse-check');
    expect(first.out).toMatch(/AUTO BATCH started for A B C D E /);
    expect(gateRuns()).toBe(1);
    expect(memoryOf(p.folder).runs).toMatchObject([{ ids: ['A', 'B', 'C', 'D', 'E'], end: 'timeout', kind: 'quick' }]);

    // F gets its green gate: six ready now, a new set of tasks on the same head.
    const evidence = path.join(p.folder, 'gate-evidence.json');
    const store = JSON.parse(fs.readFileSync(evidence, 'utf8'));
    store.entries.push({ ...store.entries.find((e: { id: string }) => e.id === 'ge-A'), id: 'ge-F', sha: p.tips.F });
    fs.writeFileSync(evidence, JSON.stringify(store));
    const second = await p.run('pulse-check');
    expect(gateRuns()).toBe(1);
    expect(second.out).not.toMatch(/AUTO BATCH started|merge --batch --plan/);
    expect(second.out).toMatch(/NO NEW BATCH: the batch of A B C D E hit the gate's time limit on this base head\. Next, one at a time: \S+ merge A --wait, then the same for B C D E F\./);
    expect(second.status).toBe(13);
    expect(p.head()).toBe(head);
  });

  it('a batch whose estimate is over gates.timeoutSec is not started, and the plan says SOLO with why', async () => {
    // BATCH-FAST-1: only a project with no quick gate commands runs the full gate for a batch.
    const full = { full: ['node check.js'] };
    const p = project(['A', 'B'], { mode: 'off', config: { gates: { ...full, timeoutSec: 3600 } } });
    const rows = [
      { time: '2026-12-16T20:51:15.380Z', via: 'test-phases', phase: 'main', mode: 'full', picked: 705, run_s: 3013.8, exit: 0 },
      { time: '2026-12-21T20:51:15.380Z', via: 'test:changed', mode: 'some', gate: true, picked: 9, total: 900, run_s: 30, exit: 0 },
    ];
    fs.writeFileSync(path.join(p.folder, 'test-runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    const r = await p.run('merge', '--batch', 'A', 'B');
    expect(r.out).toMatch(/NOT STARTED: one gate run takes about 64\.\d min, and gates\.timeoutSec stops it at 60\.0 min/);
    expect(r.out).toMatch(/merge A, then the same for B/);
    expect(r.status).toBe(1);
    expect((await p.run('merge', '--batch', '--plan', 'A', 'B')).out).toMatch(/VERDICT: SOLO A B \(one gate run takes about 64/);
    // With the default settings gates.mjs falls back to baseGate.timeoutSec, and so does the check.
    const byDefault = project(['A', 'B'], { mode: 'off', config: { gates: full } });
    fs.copyFileSync(path.join(p.folder, 'test-runs.jsonl'), path.join(byDefault.folder, 'test-runs.jsonl'));
    expect((await byDefault.run('merge', '--batch', 'A', 'B')).out).toMatch(/NOT STARTED: .*baseGate\.timeoutSec stops it at 15\.0 min.*Or raise baseGate\.timeoutSec\./s);
  });

  it('a real batch over 1.5 times its estimate is an ACTION, and --batch-stop ends only its own processes', async () => {
    // The batch gate is a real child that writes its pid and waits.
    const child = "require('node:fs').writeFileSync(process.env.QUEUE_FOLDER + '/gate.pid', String(process.pid)); setTimeout(() => {}, 180000)";
    const runnerText = () => [
      "import { spawnSync } from 'node:child_process';",
      'export default ({ step }) => {',
      `  if (step === 'batch-gate') spawnSync(process.execPath, ['-e', ${JSON.stringify(child)}], { windowsHide: true });`,
      "  return { code: 0, out: 'ALL GREEN' };",
      '};',
      '',
    ].join('\n');
    // timeoutSec 0: no limit, so the 20 minute estimate below may start.
    const p = project(['A', 'B'], { mode: 'off', runnerText, config: { gates: { full: ['node check.js'], timeoutSec: 0 } } });
    fs.writeFileSync(path.join(p.folder, 'test-runs.jsonl'), `${JSON.stringify({ via: 'vitest', mode: 'full', run_s: 1200 })}\n`);
    const head = p.head();
    // hermetic-env: a process that is no part of the batch, with cleanEnv's environment; it must live through the stop
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 180000)'], { env: cleanEnv({}), stdio: 'ignore', windowsHide: true });
    try {
      const batch = p.run('merge', '--batch', 'A', 'B');
      const file = path.join(p.folder, 'gate.pid');
      expect(await until(() => fs.existsSync(file) && Number(fs.readFileSync(file, 'utf8')) > 0, 90_000)).toBe(true);
      const gatePid = Number(fs.readFileSync(file, 'utf8'));
      const m = memoryOf(p.folder);
      expect(m.runs).toMatchObject([{ ids: ['A', 'B'], end: 'running', est_s: 1200 }]);

      // The batch began 31 minutes ago (its own entry moved back), with merge.autoBatch off.
      m.runs[0].started = new Date(Date.now() - 31 * 60_000).toISOString();
      fs.writeFileSync(path.join(p.folder, 'auto-batch.json'), JSON.stringify(m));
      const pulse = await p.run('pulse-check');
      expect(pulse.out).toMatch(/ACTION BATCH LATE: the batch of A B has gone 31 min against an estimate of 20 min/);
      expect(pulse.out).toContain('merge --batch-stop');
      expect(pulse.status).toBe(13);

      const stop = await p.run('merge', '--batch-stop');
      expect(stop.out).toContain(`STOPPED the batch (pid ${m.runs[0].pid})`);
      expect(stop.status).toBe(0);
      await batch;
      expect(await until(() => !pidAlive(gatePid), 15_000)).toBe(true);
      expect(pidAlive(other.pid as number)).toBe(true);
      for (const f of ['batch-run.lock', 'auto-batch.lock']) expect(fs.existsSync(path.join(p.folder, f))).toBe(false);
      expect(p.head()).toBe(head);
      for (const id of ['A', 'B']) expect(p.find(id)?.status).toBe('review');
      expect(memoryOf(p.folder).runs).toMatchObject([{ ids: ['A', 'B'], end: 'stopped' }]);
      expect((await p.run('merge', '--batch-stop')).out).toMatch(/No batch is running/);
    } finally {
      other.kill();
    }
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
    // The next refresh writes the whole lock with the new time. The rename is injected: on the real file another process
    // may hold it for a moment (red on main 22.12, after all of renameWithRetry's tries).
    let put: unknown = null;
    const renameSync = (from: string, to: string) => { put = [to, JSON.parse(fs.readFileSync(from, 'utf8'))]; };
    expect(BM.refreshAutoLock(f, { now: Date.parse('2026-12-14T10:06:00Z'), rename: { fs: { renameSync } } })).toBe(true);
    expect(put).toEqual([path.join(f, 'auto-batch.lock'), { ...lock, at: '2026-12-14T10:06:00.000Z' }]);
    BM.releaseAutoLock(f);
  });

  it('BATCH-LOCK-REFRESH-1: a refresh that fails says whether the lock is kept, stale, lost or unreadable', () => {
    const f = folder();
    const file = path.join(f, 'auto-batch.lock');
    const T0 = Date.parse('2026-12-14T10:00:00Z');
    const write = (lock: object) => fs.writeFileSync(file, JSON.stringify(lock));
    const mine = { pid: process.pid, at: new Date(T0).toISOString(), key: 'k' };
    /** A refresh at `now` whose rename always fails as on a busy file, after `before` ran. */
    const renew = (now: number, before = () => {}) => {
      let tries = 0;
      const renameSync = () => {
        if (!tries++) before();
        throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' });
      };
      return { ...BM.renewAutoLock(f, { now, rename: { fs: { renameSync }, sleep: () => {} } }), tries };
    };
    write(mine);
    expect(renew(T0 + BM.AUTO_STALE_MS)).toEqual({ state: 'kept', code: 'EBUSY', tries: 8 });
    expect(renew(T0 + BM.AUTO_STALE_MS + 1)).toEqual({ state: 'stale', code: 'EBUSY', tries: 8 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(mine);
    expect(renew(T0, () => write({ ...mine, pid: process.pid + 1 }))).toMatchObject({ state: 'lost' });
    // Another pid's lock from the start is never written.
    expect(renew(T0)).toEqual({ state: 'lost', code: null, tries: 0 });
    write({ ...mine, at: 'no time' });
    expect(renew(T0)).toMatchObject({ state: 'stale' });
    write(mine);
    expect(renew(T0, () => fs.rmSync(file))).toMatchObject({ state: 'lost' });
    expect(renew(T0)).toEqual({ state: 'lost', code: null, tries: 0 });
    // A lock that cannot be read (here a folder) is not known to be ours: not kept.
    fs.mkdirSync(file);
    expect(renew(T0)).toMatchObject({ state: 'unreadable', code: expect.stringMatching(/^E/), tries: 0 });
    expect(fs.readdirSync(f)).toEqual(['auto-batch.lock']);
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
