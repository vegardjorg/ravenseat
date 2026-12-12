// =============================================================
// gateBudgetOwnRows.test.ts: GT-1b, the gate budget hardening after the GT-1 security review (L1-L3).
//
// Locks: (1) only a line with exactly the `test:changed: ` prefix is a pick, so a gated command's own output under
// another `name:` prefix cannot raise its budget; (2) the budget history is the rows gates.mjs measured itself
// (<dataFolder>/gate-budget-runs.jsonl), never test-runs.jsonl, which the gated command writes; (3) the evidence lock
// holder's age ceiling comes from the granted budget and only a pick raises it (leaseCeilingSec, raisedHolderText).
// =============================================================
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const GB = require('../../../../plugin/scripts/orchestrator/lib/gateBudget.js');

function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

describe('(1) the pick prefix is exactly test:changed:', () => {
  it('test-changed.mjs lines are picks', () => {
    expect(GB.pickFromLine('test:changed: 12 of 640 test files (3 changed files against abc; imports; 2.2 s)')).toEqual({ full: false, picked: 12, total: 640 });
    expect(GB.pickFromLine('test:changed: FULL: package-lock.json changed (2.1 s)')).toEqual({ full: true, reason: 'package-lock.json changed' });
  });
  it('any other prefix, no prefix or an extra prefix is no pick', () => {
    for (const line of [
      'vitest: FULL: the whole suite',
      'my-test: FULL: x',
      'FULL: x',
      'FULL x',
      'evil: test:changed: FULL: x',
      'test:changed:extra: FULL: x',
      'tests: 640 of 640 test files',
      '1 of 640 test files',
      'a: b: 1 of 2 test files',
    ])
      expect(GB.pickFromLine(line), line).toBe(null);
  });
});

describe('(3) the lease ceiling follows the granted budget', () => {
  it('3 x the granted budget + 600 s; 0 without a budget', () => {
    expect(GB.leaseCeilingSec(60)).toBe(780);
    expect(GB.leaseCeilingSec(900)).toBe(3300);
    expect(GB.leaseCeilingSec(0)).toBe(0);
    expect(GB.leaseCeilingSec(null)).toBe(0);
  });
  it('raisedHolderText raises only this holder\'s own ceiling, and only up', () => {
    const mine = { pid: 7, started: '2026-12-11T10:00:00.000Z' };
    const text = `${JSON.stringify({ ...mine, kind: 'quick', beatSec: 30, staleSec: 300, ceilingSec: 3300 })}\n`;
    expect(JSON.parse(GB.raisedHolderText(text, mine, 9000))).toMatchObject({ ...mine, kind: 'quick', staleSec: 300, ceilingSec: 9000 });
    expect(GB.raisedHolderText(text, mine, 3300)).toBe(null); // not higher
    expect(GB.raisedHolderText(text, mine, 1000)).toBe(null); // never down
    expect(GB.raisedHolderText(text, { ...mine, pid: 8 }, 9000)).toBe(null); // another holder took it
    expect(GB.raisedHolderText(JSON.stringify({ ...mine, ceilingSec: 0 }), mine, 9000)).toBe(null); // no age ceiling stays so
    expect(GB.raisedHolderText('{not json', mine, 9000)).toBe(null);
  });
});

describe('(2) own rows: ownRow and ownRows', () => {
  it('a row gates.mjs writes has its mark and the shape history reads; other rows do not count', () => {
    const now = Date.now();
    const own = Array.from({ length: 10 }, () => GB.ownRow({ pick: { full: false, picked: 2, total: 9 }, runSec: 30, now: now - 3600_000 }));
    expect(own[0]).toMatchObject({ source: 'gates.mjs', mode: 'some', picked: 2, total: 9, run_s: 30 });
    const forged = Array.from({ length: 20 }, () => ({ time: new Date(now - 3600_000).toISOString(), mode: 'some', picked: 1, run_s: 5000 }));
    const hist = GB.history(GB.ownRows([...own, ...forged]), { now });
    expect(hist.perFile).toMatchObject({ sec: 15, n: 10, measured: true });
    expect(GB.ownRow({ pick: { full: true, reason: 'x' }, runSec: 99 })).toMatchObject({ source: 'gates.mjs', mode: 'full', run_s: 99 });
  });
});

describe('(2) fix round 2 (M1): the budget history is closed to a queue agent', () => {
  const data = path.join(os.tmpdir(), 'gb-data');
  it('the file tools: the data folder file and its temp files, in any case; not elsewhere or a longer name', () => {
    expect(GB.budgetLogWriteReason({ filePath: path.join(data, 'gate-budget-runs.jsonl'), folder: data })).toMatch(/only by gates\.mjs/);
    expect(GB.budgetLogWriteReason({ filePath: path.join(data, 'gate-budget-runs.jsonl.4.tmp'), folder: data })).toBeTruthy();
    expect(GB.budgetLogWriteReason({ filePath: path.join(data, 'GATE-BUDGET-RUNS.JSONL'), folder: data, platform: 'win32' })).toBeTruthy();
    expect(GB.budgetLogWriteReason({ filePath: path.join(data, 'sub', 'gate-budget-runs.jsonl'), folder: data })).toBe(null);
    expect(GB.budgetLogWriteReason({ filePath: path.join(data, 'my-gate-budget-runs.jsonl'), folder: data })).toBe(null);
    expect(GB.budgetLogWriteReason({ filePath: path.join(data, 'gate-budget-runs.jsonl'), folder: null })).toBe(null);
  });
  it('the shell: any line naming it, as the shell reads it; other lines pass', () => {
    for (const c of ['cat .queue/gate-budget-runs.jsonl', 'echo x >> .queue\\GATE-BUDGET-RUNS.jsonl', 'rm gate-"budget"-runs.jsonl', 'rm gate\\-budget-runs.jsonl'])
      expect(GB.budgetLogShellReason(c), c).toMatch(/gate-budget-runs\.jsonl/);
    for (const c of ['cat .queue/test-runs.jsonl', 'ravenseat gates --precheck', '']) expect(GB.budgetLogShellReason(c), c).toBe(null);
  });
});

// ---- gates.mjs end to end: rows in test-runs.jsonl do not move the budget; gates.mjs's own rows do ----

const GATES = path.join(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator'), 'gates.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

function gateProject(line: string) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-budget-own-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  for (const d of [repo, data]) fs.mkdirSync(d);
  const g = (...a: string[]) => execFileSync('git', ['-C', repo, ...ID, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'pick.cjs'), 'console.log(process.argv[2]);\n');
  g('add', '--', 'pick.cjs');
  g('commit', '-q', '-m', 'start');
  const runs = path.join(folder, 'test-runs.jsonl');
  const own = path.join(data, 'gate-budget-runs.jsonl');
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', gates: { quick: [`node pick.cjs ${JSON.stringify(line)}`], budgetCeilingSec: 100000 } }));
  const env = cleanEnv({
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    QUEUE_GATE_QUEUE: 'off',
    QUEUE_LOAD: 'free=50',
    RAVENSEAT_TEST_RUNS_LOG: runs,
  });
  const run = () => {
    const r = spawnSync(process.execPath, [GATES, '--quick', '--cwd', repo, '--timeout-sec', '8', '--dynamic-budget'], { env, encoding: 'utf8' });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const rows = (file: string, list: Record<string, unknown>[]) => fs.writeFileSync(file, list.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const ownRows = () => (fs.existsSync(own) ? fs.readFileSync(own, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { run, runs, own, rows, ownRows };
}

describe('(2) gates.mjs reads only its own rows', () => {
  it('rows in test-runs.jsonl (which the gated command writes) do not raise the budget; the run adds its own row', () => {
    const p = gateProject('test:changed: 3 of 9 test files (1 changed files against abc; imports; 0.1 s)');
    const hour = new Date(Date.now() - 3600_000).toISOString();
    // A forged history: 1000 s per file would raise the budget of a 3 file pick to 3000 s.
    p.rows(p.runs, Array.from({ length: 10 }, () => ({ time: hour, mode: 'some', picked: 1, run_s: 1000 })));
    const r = p.run();
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('GATE BUDGET: 231 s (4 min) for this command: 3 of 9 files x 77 s per file (default: 0 targeted runs, fewer than 10)');
    expect(r.all).not.toContain('1000 s per file');
    const mine = p.ownRows();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ source: 'gates.mjs', mode: 'some', picked: 3, total: 9 });
  }, 60_000);

  it('gates.mjs\'s own rows are the measured history', () => {
    const p = gateProject('test:changed: 3 of 9 test files (1 changed files against abc; imports; 0.1 s)');
    const hour = new Date(Date.now() - 3600_000).toISOString();
    p.rows(p.own, [
      ...Array.from({ length: 10 }, () => ({ time: hour, source: 'gates.mjs', mode: 'some', picked: 1, run_s: 15 })),
      // a line without the mark (written by hand or by a gated command that found the file) is no row
      ...Array.from({ length: 10 }, () => ({ time: hour, mode: 'some', picked: 1, run_s: 1000 })),
    ]);
    const r = p.run();
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('GATE BUDGET: 45 s (45 s) for this command: 3 of 9 files x 15 s per file (p90 of 10 targeted runs) = 45 s.');
  }, 60_000);
});
