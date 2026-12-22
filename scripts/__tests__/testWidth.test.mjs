// =============================================================
// testWidth.test.mjs: a test run's width from the other active runs (scripts/lib/testWidth.mjs, TEST-WIDTH-1).
// The real entry (vitest.config.mjs, killed runs) is in testLoad.test.mjs.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claimWidth, joinTestRun, liveRuns, markerFolder, MAX_WIDTH, WIDTH_ENV, widthFor } from '../lib/testWidth.mjs';
import { poolFor } from '../test-load.mjs';

const temps = [];
const exits = [];
afterAll(() => {
  for (const f of exits) f();
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});
function folder() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'test-width-'));
  temps.push(d);
  return d;
}
const CALM = { freeMem: 8e9, totalMem: 16e9 };
const STARTED = Date.now();
const atExit = (f) => exits.push(f);
/** One more run on an 8-core machine: a marker of its own (this process, a start time of its own), really open. */
const run = (dir, n, over = {}) => claimWidth({ dir, cores: 8, started: STARTED + n, atExit, ...over });

describe('the width of a top-level run', () => {
  it('seven runs one after another on 8 cores get 4, 4, 3, 2, 2, 2, 2: 19 workers in all', () => {
    const dir = folder();
    const widths = [1, 2, 3, 4, 5, 6, 7].map((n) => run(dir, n));
    expect(widths).toEqual([4, 4, 3, 2, 2, 2, 2]);
    expect(widths.reduce((a, b) => a + b)).toBe(19);
  });

  it('a run gets at least 1 however many are active, and never more than 4', () => {
    const dir = folder();
    for (let n = 1; n <= 20; n++) run(dir, n);
    expect(run(dir, 21)).toBe(1);
    for (const cores of [1, 2, 8, 64]) for (const runs of [0, 1, 9, 500]) expect(widthFor(runs, cores), `${runs} runs, ${cores} cores`).toBeGreaterThanOrEqual(1);
    expect(widthFor(1, 64)).toBe(MAX_WIDTH);
  });

  it('two runs that start at the same moment both go on: the first may count one too few', () => {
    const dir = folder();
    run(dir, 1);
    run(dir, 2);
    let second;
    // The second run starts while the first one counts.
    const alive = () => ((second ??= run(dir, 4)), true);
    expect(run(dir, 3, { alive })).toBe(3);
    expect(second).toBe(2);
  });

  it('a run that ends takes its marker with it', () => {
    const dir = folder();
    let leave;
    run(dir, 1, { atExit: (f) => (leave = f) });
    expect(fs.readdirSync(dir)).toEqual([`${process.pid}-${STARTED + 1}`]);
    leave();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('every worktree uses the same folder, beside the gate queue, also inside a gate or heavy run with a temp folder of its own', () => {
    const { create } = createRequire(import.meta.url)('../../plugin/scripts/orchestrator/lib/gateTemp.js');
    const tmp = folder();
    const inGate = create({ base: tmp });
    const inHeavyInGate = create({ base: inGate });
    expect(path.dirname(markerFolder({ tmp }))).toBe(tmp);
    expect(path.basename(markerFolder({ tmp }))).toMatch(/^ravenseat-test-width-[\w.-]+$/);
    expect([inGate, inHeavyInGate].map((d) => markerFolder({ tmp: d }))).toEqual([markerFolder({ tmp }), markerFolder({ tmp })]);
  });
});

describe('markers that do not count', () => {
  it('a run whose process is gone, and a process number that now belongs to another process, are not counted and are removed', () => {
    const dir = folder();
    const gone = `999999999-${STARTED}`;
    // This live process started long after that run did (and on Windows it does not hold the marker open).
    const reused = `${process.pid}-${Math.round(STARTED - process.uptime() * 1000 - 600_000)}`;
    for (const f of [gone, reused]) fs.writeFileSync(path.join(dir, f), '');
    expect(liveRuns(dir)).toBe(0);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('a damaged marker is ignored, whatever it is', () => {
    const dir = folder();
    for (const f of ['x', `${process.pid}`, `${process.pid}-`, `-${STARTED}`, `${process.pid}-soon`]) fs.writeFileSync(path.join(dir, f), 'not a marker');
    fs.mkdirSync(path.join(dir, `999999999-${STARTED}`));
    expect(run(dir, 1)).toBe(4);
    expect(run(dir, 2)).toBe(4);
    expect(run(dir, 3)).toBe(3);
  });
});

describe('a run inside a test run', () => {
  it('takes its width from the parent, writes no marker and is not counted', () => {
    const dir = folder();
    run(dir, 1);
    const env = { [WIDTH_ENV]: '2' };
    expect(joinTestRun({ env, dir, cores: 8, store: {}, atExit })).toBe(2);
    expect(fs.readdirSync(dir)).toHaveLength(1);
    expect(run(dir, 2)).toBe(4);
  });

  it('a top-level run hands its width on, and asks only once per process, also when its environment was cleaned', () => {
    const dir = folder();
    for (const n of [1, 2]) run(dir, n);
    const env = {};
    const store = {};
    expect(joinTestRun({ env, dir, cores: 8, store, atExit })).toBe(3);
    expect(env).toEqual({ [WIDTH_ENV]: '3' });
    delete env[WIDTH_ENV];
    expect(joinTestRun({ env, dir, cores: 8, store, atExit })).toBe(3);
    expect(env).toEqual({ [WIDTH_ENV]: '3' });
    expect(fs.readdirSync(dir)).toHaveLength(3);
  });

  it('an unreadable width is no width: the run counts for itself', () => {
    for (const bad of ['', '0', '-1', '2.5', '99', 'wide']) {
      const dir = folder();
      expect(joinTestRun({ env: { [WIDTH_ENV]: bad }, dir, cores: 8, store: {}, atExit }), bad).toBe(4);
      expect(fs.readdirSync(dir), bad).toHaveLength(1);
    }
  });

  it('an environment that is not the process’s own is only read', () => {
    const dir = folder();
    expect(joinTestRun({ env: {}, dir, cores: 8 })).toBe(null);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('the width the run has today', () => {
  const today = poolFor({ argv: [], env: {}, ...CALM, cores: 8, width: null });

  it('a folder that cannot be written or read: the run goes on with it', () => {
    const file = path.join(folder(), 'a-file');
    fs.writeFileSync(file, '');
    const blocked = run(path.join(file, 'markers'), 1);
    const fail = () => {
      throw Object.assign(new Error('no'), { code: 'EACCES' });
    };
    const unread = run(folder(), 1, { fsImpl: { ...fs, readdirSync: fail } });
    expect([blocked, unread]).toEqual([null, null]);
    expect(poolFor({ argv: [], env: {}, ...CALM, cores: 8, width: blocked })).toEqual(today);
    expect(today).toMatchObject({ maxWorkers: '50%', forks: 4, reason: null });
  });

  it('an unknown core count: no marker and no width', () => {
    const dir = folder();
    for (const cores of [0, Number.NaN, undefined]) expect(widthFor(1, cores)).toBe(null);
    expect(run(dir, 1, { cores: 0 })).toBe(null);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('CI has no such rule, and RAVENSEAT_TEST_LOAD=off turns it off for this run while the others still count it', () => {
    const dir = folder();
    expect(joinTestRun({ env: { CI: 'true', [WIDTH_ENV]: '1' }, dir, cores: 8, store: {}, atExit })).toBe(null);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(joinTestRun({ env: { RAVENSEAT_TEST_LOAD: 'off' }, dir, cores: 8, store: {}, atExit })).toBe(null);
    expect(fs.readdirSync(dir)).toHaveLength(1);
  });
});
