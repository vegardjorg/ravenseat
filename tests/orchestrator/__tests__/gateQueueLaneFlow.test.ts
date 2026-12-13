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
    const run = (env: Record<string, string> = {}, args: string[] = ['--quick', '--timeout-sec', '60']) =>
      runNode(path.join(ORCH, 'gates.mjs'), args, {
        env: cleanEnv({ QUEUE_TIME_LOG: timeLog, QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: queueRoot, ...env }),
        cwd: repo,
      });
    return { run, slotDir, repo, queueRoot };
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

  // Hotfix 13.12 (P0-2): the fast lane has gate slots of its own, not an evidence lock of its own: a live holder of the
  // lock still holds up a fast-lane receive (EVIDENCE-LOCK-1: a run holds it only to open its window and to record, so
  // that is a holder that never lets go). Seeded here with both holders.
  it('A1-LOCK: a same-project run holding the evidence lock still holds up the fast lane, and the run says so', () => {
    const p = laneRepo('node -e "0"');
    const lockSlot = path.join(p.repo, 'data', 'gate-evidence.json.lock', 'slot-0');
    fs.mkdirSync(lockSlot, { recursive: true });
    fs.writeFileSync(
      path.join(lockSlot, 'holder.json'),
      JSON.stringify({ pid: process.pid, started: new Date().toISOString(), kind: 'full', project: 'x', track: 'BM-AUDIT-1', beatSec: 30, staleSec: 300 }),
    );
    const r = p.run({ QUEUE_GATE_LANE: 'fast' });
    expect(r.out).toMatch(/FAST LANE: this quick gate runs in the fast lane/);
    // It took a fast-lane slot at once, met the evidence lock, and gave the slot back while it waits (LH-1).
    expect(r.out).toMatch(/the evidence lock of this project is held by another run, so this run gives its slot back/);
    expect(r.out).toMatch(/EVIDENCE: another gate run of this project is recording evidence \(BM-AUDIT-1, pid \d+\)/);
    expect(r.out).toMatch(/The fast lane has gate slots of its own, not an evidence lock of its own, so it does not skip that run\./);
    expect(r.out).toMatch(/NOT COMPLETED: waited \d+ min for the evidence lock of this project/);
    expect(r.code, r.out).toBe(3);
    expect(fs.existsSync(path.join(p.queueRoot, 'fast', 'slot-0', 'holder.json'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(lockSlot, 'holder.json'), 'utf8')).pid).toBe(process.pid);
  }, 120_000);

  // Hotfix 13.12 (P1-7): only the lane's cap gives no verdict. A caller's own --timeout-sec under fastMaxMin is the
  // run's budget, so a gate that reaches it is a timeout like any other, not a rerun in the normal lane.
  it('L4: a --timeout-sec under fastMaxMin is the run\'s own budget: reaching it is a verdict, no fallback', () => {
    const p = laneRepo('node -e "setTimeout(() => {}, 8000)"', { fastMaxMin: 1 }, { holder: false });
    const r = p.run({ QUEUE_GATE_LANE: 'fast' }, ['--quick', '--timeout-sec', '3']);
    expect(r.out).toMatch(/FAST LANE: this quick gate runs in the fast lane; its budget is at most 60 s/);
    expect(r.out).not.toMatch(/runs again in the normal lane/);
    expect(r.code, r.out).toBe(1);
    expect(r.out.split('FAST LANE: this quick gate runs in the fast lane').length - 1, r.out).toBe(1);
  }, 120_000);

  // Hotfix 13.12 (P1-7): the run's most budget (MAX_BUDGET_SEC) is taken after the lane cap, so the lease ceiling follows
  // the fast lane's cap (3 x 30 s + 10 min), not a full-suite budget (about 85 min) a fast run never gets.
  // EVIDENCE-LOCK-1: the ceiling is the run window's (the lock is back while the commands run).
  it('L5: the evidence window lease of a fast-lane run follows the lane cap, not the full-suite budget', () => {
    const check =
      'node -e "const fs=require(\'fs\'),d=\'data/gate-evidence.d/windows\';const h=JSON.parse(fs.readFileSync(d+\'/\'+fs.readdirSync(d).find((n)=>n.endsWith(\'.json\')),\'utf8\'));' +
      'console.log(\'ceilingSec\',h.ceilingSec);process.exit(h.ceilingSec>0&&h.ceilingSec<=1000?0:7)"';
    const p = laneRepo(check, { fastMaxMin: 0.5 }, { holder: false });
    const r = p.run({ QUEUE_GATE_LANE: 'fast' }, ['--quick', '--timeout-sec', '900', '--dynamic-budget']);
    expect(r.out).toMatch(/its budget is at most 30 s/);
    expect(r.code, r.out).toBe(0);
  }, 120_000);

  // Hotfix 13.12 (P1-7): the fallback gives back what the first run made before the rerun starts: its clean copy is
  // removed (and its load sampler stopped), so the rerun never runs beside a second copy of the same commit.
  it('L6: the clean copy of the capped fast-lane run is gone before the rerun in the normal lane starts', () => {
    const check =
      'node -e "const fs=require(\'fs\'),p=require(\'path\'),base=p.dirname(process.cwd()),m=p.join(base,\'..\',\'first-copy.txt\');' +
      'if(!fs.existsSync(m)){fs.writeFileSync(m,p.basename(process.cwd()));setTimeout(()=>{},8000)}' +
      'else{const left=fs.existsSync(p.join(base,fs.readFileSync(m,\'utf8\')));console.log(\'first copy left\',left);process.exit(left?7:0)}"';
    const p = laneRepo(check, { fastMaxMin: 0.05 }, { holder: false });
    const r = p.run({ QUEUE_GATE_LANE: 'fast' }, ['--quick', '--clean', '--timeout-sec', '60']);
    expect(r.out).toMatch(/reached the fast lane's cap of 3 s/);
    expect(r.out).toMatch(/CLEAN COPY: /);
    expect(r.code, r.out).toBe(0);
  }, 120_000);
});
