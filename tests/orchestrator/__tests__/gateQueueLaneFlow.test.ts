// =============================================================
// gateQueueLaneFlow.test.ts: GATE-FASTLANE-1 with the real gates.mjs (the pure lane rules are in
// lib/__tests__/gateQueueLane.test.ts). Locks: (A1) with a long run holding gate slot 1, a --quick run in the fast lane
// (QUEUE_GATE_LANE=fast, set by receive for a small plan) runs at once; (A2) without the lane the same run waits for the
// normal slot; a fast-lane run that overruns gateQueue.fastMaxMin stops over budget.
// Temporary folders only: never the real queue or the machine's real gate queue.
// =============================================================
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';
import { ID, ORCH, registerTempCleanup, temporary } from './helpers/gateEvidenceFlowProject';

registerTempCleanup();

// A live run holds gate slot 1 (this test process), and quick runs are heavy (the time log's last quick run took 500 s),
// so a --quick run needs a slot.
describe('GATE-FASTLANE-1 (A1/A2): gates.mjs in the fast lane', () => {
  function laneRepo(gate: string, gateQueue: Record<string, unknown> = {}, { holder = true } = {}) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-fastlane-flow-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gateQueue: { maxWaitMin: 0.1, ...gateQueue }, gates: { quick: [gate], full: ['node -e "0"'], flakyRerun: false } }),
    );
    fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
    g(['add', '--', 'queue.config.json', '.gitignore']);
    g(['commit', '-q', '-m', 'start']);
    const timeLog = path.join(folder, 'times.jsonl');
    fs.writeFileSync(timeLog, `${JSON.stringify({ event: 'gate', kind: 'quick', duration_s: 500 })}\n`);
    const queueRoot = path.join(folder, 'gq');
    // A live holder of gate slot 1: this test process (a long merge's full run).
    const slotDir = path.join(queueRoot, 'slot-0');
    if (holder) {
      fs.mkdirSync(slotDir, { recursive: true });
      fs.writeFileSync(path.join(slotDir, 'holder.json'), JSON.stringify({ pid: process.pid, started: new Date().toISOString(), kind: 'full', project: 'x', track: 'BM-AUDIT-1' }));
    }
    const run = (env: Record<string, string> = {}) =>
      runNode(path.join(ORCH, 'gates.mjs'), ['--quick', '--timeout-sec', '60'], {
        env: cleanEnv({ QUEUE_TIME_LOG: timeLog, QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: queueRoot, ...env }),
        cwd: repo,
      });
    return { run, slotDir };
  }

  it('A1: with a long run holding gate slot 1, the fast-lane quick gate runs at once', () => {
    const p = laneRepo('node -e "0"');
    const r = p.run({ QUEUE_GATE_LANE: 'fast' });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/FAST LANE: this quick gate runs in the fast lane/);
    expect(r.out).not.toMatch(/waiting for a free slot/);
    expect(r.ms, r.out).toBeLessThan(30_000);
    expect(JSON.parse(fs.readFileSync(path.join(p.slotDir, 'holder.json'), 'utf8')).pid).toBe(process.pid);
  }, 120_000);

  it('A2: without the lane the same run waits for the normal slot (and its wait ends NOT COMPLETED here)', () => {
    const p = laneRepo('node -e "0"');
    const r = p.run();
    expect(r.out).toMatch(/waiting for a free slot/);
    expect(r.out).toMatch(/NOT COMPLETED/);
    expect(r.code, r.out).toBe(3);
  }, 120_000);

  it('L3: a fast-lane run that reaches gateQueue.fastMaxMin is no verdict: it runs again in the normal lane, whose verdict stands', () => {
    const p = laneRepo('node -e "setTimeout(() => {}, 6000)"', { fastMaxMin: 0.05 }, { holder: false });
    const r = p.run({ QUEUE_GATE_LANE: 'fast' });
    expect(r.out).toMatch(/its budget is at most 3 s/);
    expect(r.out).toMatch(/reached the fast lane's cap of 3 s \(gateQueue\.fastMaxMin\); that is no verdict, so this gate runs again in the normal lane/);
    expect(r.code, r.out).toBe(0);
    // The normal-lane run has no lane cap, and only it is logged.
    expect(r.out.split('FAST LANE: this quick gate runs in the fast lane').length - 1, r.out).toBe(1);
    expect(r.ms, r.out).toBeLessThan(60_000);
  }, 120_000);
});
