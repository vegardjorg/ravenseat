// =============================================================
// gateLeaseFlow.test.ts: GT-LEASE-1, the lease ceiling an evidence lock holder starts with, with the real gates.mjs.
//
// BATCH-S5 review L2: GT-1b started the ceiling at 3 x the floor budget + 10 min, so a --quick command whose pick is the
// full suite outlived it whenever raiseLease could not write holder.json. Locks: a dynamic-budget run starts at least at
// one full-suite budget (the default 75 min, no history) + 10 min; a run without the dynamic budget keeps 3 x its own
// budget + 10 min (LH-T2c, unchanged).
// =============================================================
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';
import { ID, ORCH, registerTempCleanup, temporary } from './helpers/gateEvidenceFlowProject';

registerTempCleanup();

/**
 * A main checkout whose quick gate copies the run's window file while it runs. EVIDENCE-LOCK-1: the lock is held only to
 * open the window and to record, so the lease ceiling is the window's (lib/gateEvidence.js openWindow, extendWindow).
 */
function leaseRepo() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lease-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const copy = path.join(folder, 'holder-copy.json');
  const script = path.join(folder, 'copy.js');
  fs.writeFileSync(
    script,
    "const fs = require('fs'), p = require('path'); const d = process.argv[2];\n" +
      "fs.copyFileSync(p.join(d, fs.readdirSync(d).find((n) => n.endsWith('.json'))), process.argv[3]);\n",
  );
  const holder = path.join(repo, 'data', 'gate-evidence.d', 'windows');
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(
    path.join(repo, 'queue.config.json'),
    JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gates: { quick: [`node "${script}" "${holder}" "${copy}"`], full: ['node -e "0"'], flakyRerun: false } }),
  );
  fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
  g(['add', '--', 'queue.config.json', '.gitignore']);
  g(['commit', '-q', '-m', 'start']);
  const env = cleanEnv({ QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_GATE_QUEUE: 'off' });
  const run = (...args: string[]) => runNode(path.join(ORCH, 'gates.mjs'), args, { env, cwd: repo });
  const ceiling = () => JSON.parse(fs.readFileSync(copy, 'utf8')).ceilingSec;
  return { run, ceiling };
}

describe('GT-LEASE-1: the lease ceiling covers a long full run from the start', () => {
  it('a dynamic-budget run starts at one full-suite budget + 10 min, never at 3 x its floor + 10 min', () => {
    const p = leaseRepo();
    const r = p.run('--quick', '--timeout-sec', '60', '--dynamic-budget');
    expect(r.code, r.out).toBe(0);
    // 3 x 60 + 600 = 780 would end before a 75 min full suite; the start is 4,500 + 600.
    expect(p.ceiling(), r.out).toBe(5100);
  }, 120_000);

  it('a run without the dynamic budget keeps 3 x its own budget + 10 min', () => {
    const p = leaseRepo();
    const r = p.run('--quick', '--timeout-sec', '60');
    expect(r.code, r.out).toBe(0);
    expect(p.ceiling(), r.out).toBe(780);
  }, 120_000);
});
