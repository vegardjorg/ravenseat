// GATE-RPC-1 and LOG-FULL-1 (owner 13.12): a full run whose tests all passed and whose only errors are Vitest's worker
// RPC timeouts runs the main suite once more instead of going red; any other cause stays red as before; a red phase
// prints its KIND line (lib/outputTrim.js kindLine) before the verdict, and the verdict stays just before the summary.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { infraRed, phaseCounts, phaseEndLines, phaseKind, phaseOutput, runPhases, takePhaseEnv, unhandledHold } from '../test-phases.mjs';

const require = createRequire(import.meta.url);

const RPC = { message: '[vitest-worker]: Timeout calling "onTaskUpdate"', type: 'Unhandled Rejection' };

/** A fake phase runner: per phase a list of results, one per call; and the calls. */
function runner(results) {
  const calls = [];
  return {
    calls,
    async runPhase(name, o) {
      calls.push({ name, ...o });
      const list = results[name];
      return list.length > 1 ? list.shift() : list[0];
    },
  };
}
const green = { exit: 0, sec: 1, counts: { modules: 2, tests: 10, failed: 0, unhandled: 0, failedFiles: 0, rpc: 0 } };
const rpcOnly = { exit: 1, sec: 1, counts: { modules: 570, tests: 9550, failed: 0, unhandled: 1, failedFiles: 0, rpc: 1, unhandledFiles: [] } };

describe('GATE-RPC-1: red only on Vitest RPC timeouts is infra', () => {
  it('A1: 0 failed tests + only RPC timeouts: the main suite runs once more, and a green rerun is green with an INFRA note (red first)', async () => {
    const r = runner({ consistency: [green], main: [rpcOnly, green] });
    const rows = [];
    const said = [];
    const code = await runPhases({ runPhase: r.runPhase, log: (x) => rows.push(x), say: (l) => said.push(l) });
    expect(code).toBe(0);
    expect(r.calls.map((c) => c.name)).toEqual(['consistency', 'main', 'main']);
    expect(r.calls[1].infraRerun).toBe(true);
    expect(r.calls[2].infraRerun).toBe(false);
    expect(r.calls[2].infraNote).toMatch(/^INFRA vitest-rpc/);
    expect(said.join('\n')).toMatch(/INFRA: the main suite was red only on 1 Vitest worker RPC timeout/);
    expect(rows.at(-1)).toMatchObject({ phase: 'main', exit: 0, infra_rerun: true });
  });

  it('A1: the rerun runs once only: red again is red', async () => {
    const r = runner({ consistency: [green], main: [rpcOnly, rpcOnly] });
    expect(await runPhases({ runPhase: r.runPhase, say: () => {} })).toBe(1);
    expect(r.calls.filter((c) => c.name === 'main')).toHaveLength(2);
  });

  it('A2: 0 failed tests + another unhandled error stays red, no rerun', async () => {
    const other = { exit: 1, sec: 1, counts: { failed: 0, unhandled: 2, failedFiles: 0, rpc: 1, unhandledFiles: ['tests/x.test.ts'] } };
    const r = runner({ consistency: [green], main: [other] });
    expect(await runPhases({ runPhase: r.runPhase, say: () => {} })).toBe(1);
    expect(r.calls.map((c) => c.name)).toEqual(['consistency', 'main']);
    expect(phaseKind(other.counts)).toMatchObject({ unhandled: 1, unhandledFiles: ['tests/x.test.ts'], rpc: 1, infra: false });
  });

  it('A3: a real failing test is red as today (no rerun); unknown counts and a failed file are never infra', async () => {
    const failed = { exit: 1, sec: 1, counts: { failed: 1, unhandled: 1, failedFiles: 0, rpc: 1 } };
    const r = runner({ consistency: [green], main: [failed] });
    expect(await runPhases({ runPhase: r.runPhase, say: () => {} })).toBe(1);
    expect(r.calls).toHaveLength(2);
    expect(infraRed({ exit: 1, sec: 1, counts: {} })).toBe(false);
    expect(infraRed({ exit: 1, sec: 1, counts: { ...rpcOnly.counts, failedFiles: 1 } })).toBe(false);
    expect(infraRed({ exit: 1, sec: 1, counts: { ...rpcOnly.counts, timeout: 1 } })).toBe(false);
    expect(infraRed(rpcOnly)).toBe(true);
    expect(infraRed({ ...rpcOnly, exit: 0 })).toBe(false);
  });
});

describe('phaseCounts: RPC timeouts, unhandled files and time limits from vitest state', () => {
  it('counts the RPC timeouts apart, names the other errors test files, and counts timed-out tests', () => {
    const root = process.platform === 'win32' ? 'C:\\repo' : '/repo';
    const file = process.platform === 'win32' ? 'C:\\repo\\tests\\a.test.ts' : '/repo/tests/a.test.ts';
    const state = {
      getUnhandledErrors: () => [RPC, { message: 'boom', VITEST_TEST_PATH: file }, { message: '[vitest-worker]: Timeout calling "onUnhandledError" with "x"' }],
      getFiles: () => [
        { type: 'suite', result: { state: 'fail' }, tasks: [{ type: 'test', result: { state: 'fail', errors: [{ message: 'Test timed out in 60000ms.' }] } }, { type: 'test', result: { state: 'pass' } }] },
      ],
    };
    const c = phaseCounts(state, 1, root);
    expect(c).toMatchObject({ unhandled: 3, rpc: 1, unhandledFiles: ['tests/a.test.ts'], timeout: 1, failedFiles: 0 });
  });
});

describe('phaseEndLines: the KIND line and the held summary', () => {
  const feed = () => {
    const f = phaseOutput();
    f.line(' Test Files  570 passed (570)');
    f.line('     Errors  1 error');
    return f;
  };

  it('a red phase: the KIND line, then the verdict, then the summary last', () => {
    const lines = phaseEndLines('main', { exit: 1, sec: 2, counts: { failed: 1, unhandled: 0, failedFiles: 0, rpc: 0 } }, { filter: feed() });
    expect(lines[0]).toBe('test-phases: KIND tests-failed 1 | timeout 0 | unhandled 0 () | vitest-rpc 0 | infra no');
    expect(lines[1]).toMatch(/^test-phases: RED in the main suite/);
    expect(lines.at(-1)).toMatch(/Errors/);
  });

  it('an RPC-only red that runs again: KIND infra yes, the verdict says infra, and the summary is held back (one summary per run)', () => {
    const lines = phaseEndLines('main', rpcOnly, { filter: feed(), infraRerun: true });
    expect(lines).toEqual(['test-phases: KIND tests-failed 0 | timeout 0 | unhandled 0 () | vitest-rpc 1 | infra yes', expect.stringMatching(/red only on Vitest worker RPC timeouts .*infra, not a test result/)]);
  });

  it('the green rerun carries the INFRA note in its verdict; no KIND line on green', () => {
    const lines = phaseEndLines('main', green, { filter: feed(), infraNote: 'INFRA vitest-rpc: the rerun after 1 Vitest worker RPC timeout(s)' });
    expect(lines[0]).toMatch(/main suite green .*\[INFRA vitest-rpc: the rerun/);
    expect(lines.some((l) => l.includes('KIND'))).toBe(false);
  });
});

describe('P0-1: the phase child reads its cause file name before vitest loads the config', () => {
  it('takePhaseEnv takes the live log and the cause file names out of the environment', () => {
    const env = { RAVENSEAT_TEST_LIVE_LOG: 'live.log', RAVENSEAT_TEST_PHASE_OUT: 'cause.json', OTHER: 'x' };
    expect(takePhaseEnv(env)).toEqual({ liveFile: 'live.log', causeOut: 'cause.json' });
    expect(env).toEqual({ OTHER: 'x' });
    expect(takePhaseEnv({})).toEqual({ liveFile: null, causeOut: null });
  });
  it('phase() takes them before startVitest (vitest.config.mjs deletes RAVENSEAT_* outside its allow-list in this process)', () => {
    const src = fs.readFileSync(new URL('../test-phases.mjs', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('async function phase('), src.indexOf('function freeMemoryPct'));
    const at = body.indexOf("startVitest('test'");
    expect(at).toBeGreaterThan(0);
    expect(body.indexOf('takePhaseEnv(')).toBeGreaterThan(0);
    expect(body.indexOf('takePhaseEnv(')).toBeLessThan(at);
    expect(body.slice(at)).not.toMatch(/process\.env\.RAVENSEAT_TEST_(PHASE_OUT|LIVE_LOG)/);
  });
});

describe('P1-6: the first main run held back by an infra rerun leaves no unhandled lines for the rerun output', () => {
  const firstStderr = [
    'GATE PARTIAL: 61 heavy E2E files run in CI; RAVENSEAT_FULL_E2E=1 includes them locally',
    '⎯⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯⎯',
    '',
    'Vitest caught 1 unhandled error during the test run.',
    'This might cause false positive tests. Resolve unhandled errors to make sure your tests are not affected.',
    '',
    '⎯⎯⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯⎯⎯',
    'Error: [vitest-worker]: Timeout calling "onTaskUpdate"',
    ' ❯ Object.onTimeoutError node_modules/vitest/dist/chunks/rpc.js:53:10',
    '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯',
  ];
  const rerun = [
    ' ❯ tests/a.test.ts (2 tests | 1 failed) 20ms',
    ' FAIL  tests/a.test.ts > x > y',
    'AssertionError: expected 1 to be 2',
    ' Test Files  1 failed | 569 passed (570)',
    '      Tests  1 failed | 9549 passed (9550)',
  ];
  const pass = (again) => {
    const h = unhandledHold();
    const out = firstStderr.flatMap((l) => h.line(l));
    return { now: out, end: h.end(again) };
  };

  it('lines before the section pass at once; the section is held', () => {
    const { now } = pass(true);
    expect(now).toEqual([firstStderr[0]]);
  });

  it('an infra rerun: the held section becomes one note, so the rerun red names its failing file (red first)', () => {
    const DC = require('../../plugin/scripts/orchestrator/lib/deltaClass.js');
    const OT = require('../../plugin/scripts/orchestrator/lib/outputTrim.js');
    const { now, end } = pass(true);
    expect(end).toHaveLength(1);
    expect(end[0]).toMatch(/^test-phases: .*first main run.*left out/);
    const output = [...now, ...end, ...rerun].join('\n');
    expect(DC.failingTestFiles(output)).toEqual(['tests/a.test.ts']);
    expect(OT.kindOf(output)).toMatchObject({ testsFailed: 1, unhandled: 0, rpc: 0, infra: false });
    // Before: the first run's section went through as it was, and the red file list was lost.
    expect(DC.failingTestFiles([...firstStderr, ...rerun].join('\n'))).toBeNull();
  });

  it('a red that is not infra: the held section comes back as it was', () => {
    const { now, end } = pass(false);
    expect([...now, ...end]).toEqual(firstStderr);
  });
});
