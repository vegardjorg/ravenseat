/* e2e-ok: runs queue.mjs fill and two orchestrator pulse processes at once in a temporary repo (the CLI smoke of PULSE-SELF-1) */
// =============================================================
// pulseSelf.e2e.test.ts: the orchestrator pulse does the full sweep itself (PULSE-SELF-1), through the real commands:
//   - `fill` with a heartbeat 5 h old prints no PULSE STOPPED line (criterion 1);
//   - two `orchestrator pulse` at the same time update the heartbeat and do the safe fix once (criterion 2).
// The rules themselves (a failed or slow sweep, the lock, the board's line) are unit tested in
// lib/__tests__/stuckPiggyback.test.ts and queueBoardStuckSweep.test.ts.
// =============================================================
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnvNoGit } from './helpers/runNode';

const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const GIT_ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const HOUR = 3_600_000;

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A repo and a queue whose waiting task W depends on a cancelled task that was merged into R; the last sweep is 5 h old. */
function setup(config: object = {}) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pulse-self-')));
  temps.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...GIT_ID, ...args], { env: cleanEnvNoGit(), stdio: 'ignore', timeout: 30_000 });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  const at = new Date(Date.now() - 6 * HOUR).toISOString();
  const task = (id: string, status: string, extra: object = {}) => ({
    id, title: `Task ${id}`, domain: `dom-${id}`, class: 'K', status, branch: `queue/${id}`, value: 5, content_min: 30, migr_tens: 0,
    depends_on: [], waiting_on: [], owned_files: [`lib/${id}.ts`], ...extra,
  });
  const file = (name: string) => path.join(folder, name);
  const json = (name: string) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  const tasks = [task('C', 'cancelled'), task('R', 'proposed', { merged_from: ['C'] }), task('W', 'waiting', { depends_on: ['C'] })];
  fs.writeFileSync(file('queue.json'), JSON.stringify({ created: at, limits: {}, next_migr: 1, resolved: [], tasks }));
  fs.writeFileSync(file('queue.config.json'), JSON.stringify({ gateEvidence: { mode: 'off' }, baseGate: { enabled: false }, gitSurface: 'off', ...config }));
  const heartbeat = new Date(Date.now() - 5 * HOUR).toISOString();
  fs.writeFileSync(file('stuck-sweep.json'), JSON.stringify({ heartbeat }));
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder, QUEUE_CONFIG: file('queue.config.json'), QUEUE_ROOT: folder, QUEUE_GIT: repo, QUEUE_TIME_LOG: file('times.jsonl'),
    QUEUE_TRANSCRIPTS: file('transcripts'), QUEUE_WAIT: 'off', QUEUE_LOAD: 'free=80,cpu=5',
  });
  const run = (...args: string[]) =>
    new Promise<{ code: number | string; out: string }>((resolve) => {
      execFile(process.execPath, [QUEUE_MJS, ...args], { cwd: repo, env, timeout: 90_000, encoding: 'utf8' }, (e, stdout, stderr) =>
        resolve({ code: e ? (e.code ?? 'killed') : 0, out: `${stdout}\n${stderr}` }));
    });
  return { folder, heartbeat, run, json, file };
}

describe('the orchestrator pulse does the full sweep itself', { timeout: 120_000 }, () => {
  it('criterion 1: fill with a heartbeat 5 h old runs its own short sweep and prints no PULSE STOPPED line', async () => {
    const p = setup();
    const r = await p.run('fill', '--scratchpad', p.folder);
    expect(r.out).not.toMatch(/PULSE STOPPED/);
    expect(p.json('stuck-sweep.json').piggyback_at, r.out).toBeTruthy();
    expect(p.json('stuck-sweep.json').heartbeat).toBe(p.heartbeat);
  });

  it('criterion 2: two orchestrator pulses at once update the heartbeat and do the safe fix once', async () => {
    const p = setup();
    const both = await Promise.all([p.run('orchestrator', 'pulse', '--session', 'one'), p.run('orchestrator', 'pulse', '--session', 'one')]);
    const out = both.map((r) => r.out).join('\n');
    expect(both.map((r) => r.code), out).toEqual([0, 0]);
    expect(out).not.toMatch(/PULSE STOPPED/);
    expect(out.match(/FIXED cancelledDep W/g), out).toHaveLength(1);
    expect(Date.now() - Date.parse(p.json('stuck-sweep.json').heartbeat)).toBeLessThan(HOUR);
    expect(p.json('queue.json').tasks.find((t: { id: string }) => t.id === 'W').depends_on).toEqual(['R']);
    const rows = fs.readFileSync(p.file('times.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"stuck-fixed"'));
    expect(rows).toHaveLength(1);
  });

  it('a second pulse on an unchanged queue prints no more lines than the first', async () => {
    // The fix is off, so the dead dependency stays: the queue is the same for both pulses.
    const p = setup({ stuck: { cancelledDep: false } });
    const first = await p.run('orchestrator', 'pulse', '--session', 'one');
    const queue = p.json('queue.json').tasks;
    const second = await p.run('orchestrator', 'pulse', '--session', 'one');
    expect(p.json('queue.json').tasks).toEqual(queue);
    const count = (out: string) => out.split('\n').filter((l) => l.trim()).length;
    expect(count(second.out), `${first.out}\n---\n${second.out}`).toBeLessThanOrEqual(count(first.out));
    for (const { out } of [first, second]) {
      expect(out).toMatch(/^STUCK SWEEP: 1 stuck state\(s\) need a look: \(1\) cancelledDep W: .*Next: /m);
      expect(out).not.toMatch(/^SWEEP |AUTO RECEIVE|output was read already/m);
    }
  });
});
