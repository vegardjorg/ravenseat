// =============================================================
// gateChildTimeout.test.ts: the kill cap of a gates.mjs child (cli/merge/evidence.mjs gateChildTimeoutMs).
//
// V2 (review P1-9): the cap counted gateQueue.maxWaitMin once, and maxWaitMin 0 as no wait. But with budgetAfterWait (every
// priority since U2) maxWaitMin 0 ends a wait at the run's budget from the wait's start (lib/gateQueue.js waitEnd), and a
// run can wait three times (the slot, the evidence lock with the slot given back, the slot again). The cap was below what
// the run may take by its own rules, so a run still waiting was killed (STEP TIMEOUT). Runs evidence.mjs in a child
// against a temporary config (QUEUE_CONFIG) and folder, never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanEnv } from './helpers/runNode';

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const EVIDENCE = pathToFileURL(path.join(ROOT, 'scripts', 'orchestrator', 'cli', 'merge', 'evidence.mjs')).href;
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

/** gateChildTimeoutMs(budgetSec) in seconds, with this gateQueue config. */
function capSec(gateQueue: Record<string, unknown>, budgetSec: number) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-child-cap-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'develop', repo], { stdio: 'ignore', env: cleanEnv() });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', gateQueue }));
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ tasks: [] }));
  const script = path.join(folder, 'cap.mjs');
  fs.writeFileSync(script, `const E = await import(${JSON.stringify(EVIDENCE)});\nconsole.log('CAP ' + E.gateChildTimeoutMs(Number(process.argv[2])));\n`);
  const env = { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo };
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const r = spawnSync(process.execPath, [script, String(budgetSec)], { cwd: repo, env, encoding: 'utf8' });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('CAP '));
  expect(line, `${r.stdout}${r.stderr}`).toBeTruthy();
  return Number(String(line).slice(4)) / 1000;
}

describe('gateChildTimeoutMs', { timeout: 60_000 }, () => {
  it('maxWaitMin 0: each of the three waits may last the budget, so the cap covers them', () => {
    // 3 budgets for the run and its reruns, 3 waits of one budget each, and the margin.
    expect(capSec({ maxWaitMin: 0 }, 600)).toBe(3 * 600 + 3 * 600 + 120);
  });

  it('maxWaitMin 30: three waits of 30 min each', () => {
    expect(capSec({ maxWaitMin: 30 }, 600)).toBe(3 * 600 + 3 * 30 * 60 + 120);
  });
});
