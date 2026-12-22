// =============================================================
// gateBudget.test.ts: the dynamic time budget of a quick gate command (lib/gateBudget.js, gates.mjs --dynamic-budget).
//
// Why (GT-1, FR-26/FR-30/FR-31): one fixed 900 s budget fits a targeted run but never a pick of most of the suite or a
// full-suite fallback (p90 about 68 min), so such runs were stopped by time with no failed test. The budget now follows
// the pick and the measured history, between a floor and a ceiling, and a full fallback says so before it starts.
// =============================================================
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const GB = require('../../../../plugin/scripts/orchestrator/lib/gateBudget.js');

/** The environment a child gets: none of the caller's GIT_*, QUEUE_* or RAVENSEAT_* settings, plus `extra` (HE-1). */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

const NOW = Date.parse('2026-12-11T12:00:00Z');
const at = (daysBack: number) => new Date(NOW - daysBack * 86_400_000).toISOString();

/** A fixture test-runs.jsonl: targeted rows (run_s, picked) and full rows (run_s), all inside the 14 days. */
function fixture({ targeted = [] as [number, number][], full = [] as number[], old = 0 } = {}) {
  const rows = [
    ...targeted.map(([run_s, picked], i) => ({ time: at(i % 10), via: 'vitest', mode: 'some', picked, run_s, exit: 0 })),
    ...full.map((run_s, i) => ({ time: at(i % 10), via: 'test:changed', mode: 'full', picked: 640, run_s, exit: 0 })),
    // Outside the window: never counted.
    ...Array.from({ length: old }, () => ({ time: at(30), via: 'vitest', mode: 'some', picked: 1, run_s: 9999, exit: 0 })),
    // A --list row runs nothing: never counted.
    { time: at(1), via: 'test:changed', mode: 'some', picked: 1, run_s: 9999, list: true },
  ];
  return `${rows.map((r) => JSON.stringify(r)).join('\n')}\nnot json\n`;
}

describe('the budget from a fixture test-runs.jsonl and the pick (criterion 1)', () => {
  // 10 targeted rows: 1 to 10 s per file; p90 by nearest rank is 9 s per file.
  const targeted: [number, number][] = Array.from({ length: 10 }, (_, i) => [(i + 1) * 4, 4]);
  const hist = GB.history(GB.parseRuns(fixture({ targeted, old: 20 })), { now: NOW });

  it('reads the p90 seconds per picked file of the targeted runs in the window', () => {
    expect(hist.perFile).toEqual({ sec: 9, n: 10, measured: true });
  });

  it('pick x p90 x load, inside floor and ceiling', () => {
    const b = GB.budgetFor({ pick: { full: false, picked: 200, total: 640 }, hist, floorSec: 900, ceilingSec: 5400, factor: 1 });
    expect(b.sec).toBe(1800);
    expect(b.clamped).toBe(null);
    expect(GB.budgetLine(b, { picked: 200 })).toBe(
      'GATE BUDGET: 1800 s (30 min) for this command: 200 of 640 files x 9 s per file (p90 of 10 targeted runs) = 1800 s.',
    );
    expect(GB.budgetFor({ pick: { full: false, picked: 200, total: 640 }, hist, floorSec: 900, ceilingSec: 5400, factor: 1.5 }).sec).toBe(2700);
  });

  it('clamped to the floor and to the ceiling, and says which', () => {
    const small = GB.budgetFor({ pick: { full: false, picked: 3, total: 640 }, hist, floorSec: 900, ceilingSec: 5400 });
    expect(small).toMatchObject({ sec: 900, raw: 27, clamped: 'floor' });
    expect(small.why).toContain('the floor 900 s');
    const big = GB.budgetFor({ pick: { full: false, picked: 640, total: 640 }, hist, floorSec: 900, ceilingSec: 5400 });
    expect(big).toMatchObject({ sec: 5400, clamped: 'ceiling' });
    expect(big.why).toContain('capped at gates.budgetCeilingSec 5400 s');
    // A ceiling under the floor never lowers the floor.
    expect(GB.budgetFor({ pick: { full: false, picked: 640, total: 640 }, hist, floorSec: 900, ceilingSec: 600 }).sec).toBe(900);
  });

  it('too few rows: the default 77 s per file, said so', () => {
    const few = GB.history(GB.parseRuns(fixture({ targeted: targeted.slice(0, 9) })), { now: NOW });
    expect(few.perFile).toEqual({ sec: 77, n: 9, measured: false });
    const b = GB.budgetFor({ pick: { full: false, picked: 20, total: 640 }, hist: few, floorSec: 900, ceilingSec: 5400 });
    expect(b.sec).toBe(1540);
    expect(b.why).toContain('default: 9 targeted runs, fewer than 10');
  });

  it('the load factor: 1.5 on a busy machine, else 1', () => {
    expect(GB.loadFactor({ freeMemoryPct: 15 })).toBe(1.5);
    expect(GB.loadFactor({ freeMemoryPct: 50, cpuPct: 80 })).toBe(1.5);
    expect(GB.loadFactor({ freeMemoryPct: 50, cpuPct: null })).toBe(1);
    expect(GB.loadFactor(null)).toBe(1);
  });

  it('reads the pick lines scripts/test-changed.mjs prints', () => {
    expect(GB.pickFromLine('test:changed: 12 of 640 test files (3 changed files against abc; imports; 2.2 s)')).toEqual({ full: false, picked: 12, total: 640 });
    expect(GB.pickFromLine('test:changed: FULL: package-lock.json changed (2.1 s)')).toEqual({ full: true, reason: 'package-lock.json changed' });
    expect(GB.pickFromLine(' ✓ lib/__tests__/a.test.ts (3 tests) 12ms')).toBe(null);
    expect(GB.pickFromLine('FULLY green')).toBe(null);
  });
});

describe('the full fallback uses the full-suite budget (criterion 2)', () => {
  it('p90 of the full runs x 1.25, inside the ceiling', () => {
    const hist = GB.history(GB.parseRuns(fixture({ full: [2400, 2700, 3000, 3300, 3600] })), { now: NOW });
    expect(hist.full).toMatchObject({ sec: 4500, n: 5, measured: true });
    const pick = { full: true, reason: 'package-lock.json changed' };
    const b = GB.budgetFor({ pick, hist, floorSec: 900, ceilingSec: 5400 });
    expect(b).toMatchObject({ sec: 4500, full: true });
    expect(GB.budgetLine(b, pick)).toBe(
      'GATE BUDGET: the pick is the full suite (package-lock.json changed), so this command gets 4500 s (75 min): the full-suite budget: p90 60 min of 5 full runs x 1.25.',
    );
  });

  it('fewer than 5 full runs: the default 75 min', () => {
    const hist = GB.history(GB.parseRuns(fixture({ full: [100] })), { now: NOW });
    const b = GB.budgetFor({ pick: { full: true, reason: 'x' }, hist, floorSec: 900, ceilingSec: 5400 });
    expect(b.sec).toBe(4500);
    expect(b.why).toContain('default 75 min');
  });
});

describe('when the dynamic budget applies, and the cap a caller sizes with', () => {
  const on = GB.setupFrom({});
  it('on by default with a 5400 s ceiling; gates.dynamicBudget false turns it off', () => {
    expect(on).toEqual({ dynamic: true, ceilingSec: 5400 });
    expect(GB.setupFrom({ gates: { dynamicBudget: false, budgetCeilingSec: 3600 } })).toEqual({ dynamic: false, ceilingSec: 3600 });
  });
  it('no --timeout-sec, or --timeout-sec with --dynamic-budget; never the owner\'s gates.timeoutSec or no budget', () => {
    expect(GB.applies({ setup: on, floorSec: 900, source: 'baseGate.timeoutSec', timeoutOption: null })).toBe(true);
    expect(GB.applies({ setup: on, floorSec: 900, source: '--timeout-sec', timeoutOption: '900' })).toBe(false);
    expect(GB.applies({ setup: on, floorSec: 900, source: '--timeout-sec', timeoutOption: '900', dynamicFlag: true })).toBe(true);
    expect(GB.applies({ setup: on, floorSec: 900, source: 'gates.timeoutSec', timeoutOption: null })).toBe(false);
    expect(GB.applies({ setup: on, floorSec: 0, source: 'baseGate.timeoutSec', timeoutOption: null })).toBe(false);
    expect(GB.applies({ setup: GB.setupFrom({ gates: { dynamicBudget: false } }), floorSec: 900, source: 'x', timeoutOption: null })).toBe(false);
  });
  it('ownBudgetOf: gates.timeoutSec, else baseGate.timeoutSec, with the setting it comes from (gates.mjs and a batch plan)', () => {
    expect(GB.ownBudgetOf({ gates: { timeoutSec: 600 }, baseGate: { timeoutSec: 900 } })).toEqual({ sec: 600, source: 'gates.timeoutSec' });
    expect(GB.ownBudgetOf({ gates: { timeoutSec: 0 }, baseGate: { timeoutSec: 900 } })).toEqual({ sec: 0, source: 'gates.timeoutSec' });
    expect(GB.ownBudgetOf({ gates: { timeoutSec: null }, baseGate: { timeoutSec: 900 } })).toEqual({ sec: 900, source: 'baseGate.timeoutSec' });
    expect(GB.ownBudgetOf({})).toEqual({ sec: 0, source: 'baseGate.timeoutSec' });
  });

  it('capSec: the ceiling, never under the floor; the floor when off', () => {
    expect(GB.capSec({}, 900)).toBe(5400);
    expect(GB.capSec({ gates: { budgetCeilingSec: 600 } }, 900)).toBe(900);
    expect(GB.capSec({ gates: { dynamicBudget: false } }, 900)).toBe(900);
  });
});

// ---- gates.mjs end to end: a quick command that prints its pick, under an 8 s floor (a Windows spawn chain on a busy machine can take seconds) ----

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

/**
 * A quick gate command: prints `line`, then waits 1.5 s and notes whether the gate log already holds the GATE BUDGET
 * line (so it was said before the "tests"), then waits until 10 s and exits 0. It starts after gates.mjs, so it always
 * ends past the 8 s floor (SLEEPS-1: was 14 s).
 */
const PICKER =
  "const fs = require('fs'); console.log(process.argv[2]);" +
  "setTimeout(() => { let t = ''; try { t = fs.readFileSync(process.argv[3], 'utf8'); } catch {} fs.writeFileSync(process.argv[4], /GATE BUDGET/.test(t) ? 'announced' : 'not yet'); }, 1500);" +
  'setTimeout(() => process.exit(0), 10000);';

function gateProject(line: string, gates: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-budget-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  for (const d of [repo, data]) fs.mkdirSync(d);
  const g = (...a: string[]) => execFileSync('git', ['-C', repo, ...ID, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}) }).trim();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'pick.cjs'), PICKER);
  g('add', '--', 'pick.cjs');
  g('commit', '-q', '-m', 'start');
  const log = path.join(folder, 'gates.log');
  const seen = path.join(folder, 'seen.txt');
  // Measured now: 10 targeted rows at 15 s per file, 5 full rows of 40 s (x 1.25 = 50 s): wide margins over the 10 s command on a busy machine.
  const now = Date.now();
  const rows = [
    ...Array.from({ length: 10 }, () => ({ time: new Date(now - 3600_000).toISOString(), mode: 'some', picked: 1, source: 'gates.mjs', run_s: 15 })),
    ...Array.from({ length: 5 }, () => ({ time: new Date(now - 3600_000).toISOString(), mode: 'full', picked: 9, source: 'gates.mjs', run_s: 40 })),
  ];
  fs.writeFileSync(path.join(data, 'gate-budget-runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));
  const configFile = path.join(folder, 'queue.config.json');
  const quick = [`node pick.cjs ${JSON.stringify(line)} ${JSON.stringify(log)} ${JSON.stringify(seen)}`];
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', gates: { quick, budgetCeilingSec: 60, ...gates } }));
  const env = cleanEnv({
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    QUEUE_GATE_QUEUE: 'off',
    QUEUE_LOAD: 'free=50',
  });
  const run = (...extra: string[]) => {
    const r = spawnSync(process.execPath, [GATES, '--quick', '--cwd', repo, '--log', log, '--timeout-sec', '8', ...extra], {
      env,
      encoding: 'utf8',
    });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}`, seen: fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : null };
  };
  // The same run without blocking, so two runs that both wait out the floor can share the wait.
  const runAsync = (...extra: string[]) =>
    new Promise<{ code: number | null; all: string }>((resolve) => {
      const child = spawn(process.execPath, [GATES, '--quick', '--cwd', repo, '--log', log, '--timeout-sec', '8', ...extra], { env });
      let all = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d: string) => (all += d));
      child.stderr.on('data', (d: string) => (all += d));
      child.on('error', (e) => (all += `\n${e.message}`));
      child.on('close', (code) => resolve({ code, all }));
    });
  return { run, runAsync };
}

describe('gates.mjs --dynamic-budget', () => {
  it('a FULL pick is announced before the tests and gets the full-suite budget (criterion 2)', () => {
    const p = gateProject('test:changed: FULL: package-lock.json changed (0.1 s)');
    const r = p.run('--dynamic-budget');
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('GATE BUDGET: the pick is the full suite (package-lock.json changed), so this command gets 50 s (50 s): the full-suite budget: p90 40 s of 5 full runs x 1.25.');
    expect(r.seen).toBe('announced');
  }, 60_000);

  it('a pick of n files gets n x the p90 seconds per file (criterion 1)', () => {
    const p = gateProject('test:changed: 3 of 9 test files (1 changed files against abc; imports; 0.1 s)');
    const r = p.run('--dynamic-budget');
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('GATE BUDGET: 45 s (45 s) for this command: 3 of 9 files x 15 s per file (p90 of 10 targeted runs) = 45 s.');
  }, 60_000);

  it('without --dynamic-budget beside --timeout-sec, or with gates.dynamicBudget false: the fixed budget stops it', async () => {
    const p = gateProject('test:changed: FULL: package-lock.json changed (0.1 s)');
    const off = gateProject('test:changed: FULL: package-lock.json changed (0.1 s)', { dynamicBudget: false });
    // Both wait out the 8 s floor; side by side in their own folders, so the file waits it once (SLEEPS-1).
    const [r, rOff] = await Promise.all([p.runAsync(), off.runAsync('--dynamic-budget')]);
    expect(r.code, r.all).not.toBe(0);
    expect(r.all).not.toContain('GATE BUDGET');
    expect(r.all).toMatch(/TIMEOUT/);
    expect(rOff.code, rOff.all).not.toBe(0);
    expect(rOff.all).not.toContain('GATE BUDGET');
  }, 60_000);
});
