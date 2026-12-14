/* e2e-ok: runs queue.mjs merge --batch --plan --json in a temporary repo, one CLI smoke test */
// =============================================================
// batchGuardAlwaysStop.e2e.test.ts: the batch plan in cli/merge.mjs keeps the merge guard at stop when the config still
// says mergeGuard.mode "warn" (SAFETY-ALWAYS-ON-1, review rest cicd-RV12 reviewer#1:L3). With "warn" in force a task
// whose branch touches a protected path outside its owned_files would ride in the batch; now it goes solo, where
// merge-track.mjs stops it as well. The pure rule is in alwaysOnGuards.test.ts. Temporary queue and repo only.
// =============================================================

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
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

describe('mergeGuard.mode "warn" in the config: the batch plan still stops (SAFETY-ALWAYS-ON-1)', { timeout: 120_000 }, () => {
  it('a task whose branch changes a protected path it does not own goes solo, the clean ones batch', () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-guard-stop-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
    g(['init', '-q', '-b', 'develop']);
    fs.mkdirSync(path.join(repo, 'guarded'));
    fs.writeFileSync(path.join(repo, 'guarded', 'g.txt'), 'base\n');
    g(['add', '--', 'guarded/g.txt']);
    g(['commit', '-q', '-m', 'start']);
    const tasks: Record<string, unknown>[] = [];
    for (const [n, id] of ['A', 'B', 'C'].entries()) {
      g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
      fs.writeFileSync(path.join(repo, `${id}.txt`), `${id}\n`);
      // B also changes guarded/g.txt: a protected path (the config's protectedPaths) it does not own.
      if (id === 'B') fs.writeFileSync(path.join(repo, 'guarded', 'g.txt'), 'changed by B\n');
      g(['add', '--', `${id}.txt`, 'guarded/g.txt']);
      g(['commit', '-q', '-m', `feat: ${id}`]);
      g(['switch', '-q', 'develop']);
      const tip = g(['rev-parse', `queue/${id}`]);
      tasks.push({
        id, title: `Task ${id}`, domain: 'dom', class: 'K', status: 'review', mission: `The mission for ${id}.`, value: 5,
        depends_on: [], waiting_on: [], owned_files: [`${id}.txt`], started: '2026-01-01T00:00:00.000Z',
        delivered: `2026-01-01T00:0${n}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip },
      });
    }
    seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({
      baseBranch: 'develop', gates: { quick: ['node check.js'] }, baseGate: { enabled: false }, gateEvidence: { mode: 'off' },
      identity: { allow: ['queue-test@example.invalid'] }, protectedPaths: ['guarded/**'], mergeGuard: { mode: 'warn' },
    }));
    const times = path.join(folder, 'times.jsonl');
    fs.writeFileSync(times, `${JSON.stringify({ time: '2026-01-01T00:00:00.000Z', event: 'start', label: 'x' })}\n`);
    const env = cleanEnv({
      QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
      QUEUE_TIME_LOG: times, QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      QUEUE_LOAD: 'free=100,cpu=5', QUEUE_WAIT: 'off', QUEUE_GATE_QUEUE: 'off', QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
      RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'),
    });
    // hermetic-env: env is cleanEnv's, built above
    const r = spawnSync(process.execPath, [QUEUE, 'merge', '--batch', '--plan', '--json', 'A', 'B', 'C'], { cwd: repo, env, encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const plan = BM.planFromJson(r.stdout);
    expect(plan, r.stdout + r.stderr).not.toBeNull();
    // With "warn" read from the config, B rode in the chain (A B C) and only merge-track.mjs stopped it later.
    expect(plan.chain).toEqual(['A', 'C']);
    const b = plan.solo.find((s: { id: string }) => s.id === 'B');
    expect(b?.reason).toMatch(/merge guard stops its own diff: guarded\/g\.txt/);
  });
});
