// =============================================================
// telemetryIsolation.test.ts: a guard hook's telemetry from a test run never lands in the real queue's time log
// (TELEM-LEAK-1, owner measurement report 17.12: 40 of 82 guard-deny rows since 0.32.0 had track null and fake agent ids).
//
// Locks: (1) under vitest, a guard decision recorded the way the hooks record it (lib/guardLog.js recordHook, recordSlow
// and the plain record of the read and write guards' internal-error path) with no data folder of its own (no QUEUE_ROOT,
// QUEUE_TIME_LOG or QUEUE_FOLDER) writes no row, so nothing reaches <repo>/scripts/.queue; (2) the same call with a log of
// its own does write there (the control, so (1) is no empty pass); (3) after the WIRE line in this task's
// track-result.md: a run outside vitest that names only a data folder (QUEUE_FOLDER, as a track's own hook bench did on
// 17.12) writes no row either, because config().timeLog does not follow QUEUE_FOLDER and would be the real log.
// Unit level: in-process, no child process, process.env is never changed (each call gets its env through o.env). Every
// case first asserts the skip decision (testRunWithoutLog) for its env, so a red run stops before any write.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const GL = require(`${LIB}/guardLog.js`);
const QC = require(`${LIB}/queueConfig.js`);
/* eslint-enable @typescript-eslint/no-require-imports */

// The variables that give a run its own place (lib/projectRoot.js QUEUE_VARIABLES, the ones that move the log or root).
const OWN_PLACE = ['QUEUE_ROOT', 'QUEUE_TIME_LOG', 'QUEUE_FOLDER', 'QUEUE_CONFIG'];
const MARK = `telem-leak-${process.pid}`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-telem-'));
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

/** This test process's environment (VITEST set) without any variable that gives it a place of its own. */
const noPlace = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWN_PLACE.includes(k.toUpperCase())));
// A hook payload in the core's names (what recordHook gets from the push, write and read guards).
const input = (type: string | null, id: string | null) => ({ agent: { type, id } });

describe('a guard hook run inside a test with no data folder (AC1)', () => {
  it('the scene is real: with no data folder, the time log a hook resolves is <root>/scripts/.queue, the real one', () => {
    expect(process.env.VITEST).toBeTruthy();
    // queueConfig.timeLog(): QUEUE_TIME_LOG, else <root>/<timeLog>, and the shipped timeLog is the repo's scripts/.queue.
    expect(QC.STANDARD.timeLog).toBe('scripts/.queue/times.jsonl');
  });

  it('the skip decision: a test run with no data folder of its own is a run that writes no row', () => {
    const env = noPlace();
    expect(env.VITEST).toBeTruthy();
    expect(GL.testRunWithoutLog({}, env)).toBe(true);
  });

  it('recordHook (push, write, read, prompt-shape, owner-first, track-end, secrets) writes no row', () => {
    const env = noPlace();
    expect(GL.testRunWithoutLog({}, env)).toBe(true);
    const cases: [string, string, string, string | null, string | null][] = [
      ['push', 'tracking', 'deny', null, null],
      ['push', 'queue-command', 'deny', 'track', 'a1'],
      ['write', 'owner-record-write', 'deny', 'ravenseat:reviewer-gap', 'a2'],
      ['read', 'private-path', 'deny', 'track', MARK],
      ['prompt-shape', 'command-substitution', 'deny', 'track', MARK],
      ['owner-first', 'push', 'deny', null, null],
      ['track-end', GL.TRACK_END_RULE, 'deny', 'track', MARK],
      ['push', 'push-branch', 'ask', null, null],
      ['secrets', 'env-print', 'log', 'track', MARK],
    ];
    for (const [guard, rule, decision, type, id] of cases)
      expect(GL.recordHook({ guard, rule, decision, input: input(type, id), ms: 12 }, { env }), `${guard} ${rule}`).toBe(false);
  });

  it('the internal-error path (record with no payload) and a slow run over a set threshold write no row', () => {
    const env = noPlace();
    expect(GL.testRunWithoutLog({}, env)).toBe(true);
    expect(GL.record({ guard: 'write', rule: 'internal-error', decision: 'deny', agentType: 'unknown', ms: 3 }, { env })).toBe(false);
    expect(GL.record({ guard: 'read', rule: 'internal-error', decision: 'deny', agentType: 'unknown' }, { env })).toBe(false);
    const slow = { ...env, QUEUE_GUARD_SLOW_MS: '1' };
    expect(GL.testRunWithoutLog({}, slow)).toBe(true);
    expect(GL.recordSlow({ guard: 'push', ms: 9000, input: input('track', MARK) }, { env: slow })).toBe(false);
  });

  it('the default call (no env, as the hooks make it) follows this runner: skipped unless the run has a place of its own', () => {
    // The hooks call record() with no env (process.env). Under this runner process.env has VITEST, so the default call
    // skips exactly when no QUEUE_ROOT or QUEUE_TIME_LOG gives it a log of its own (then that log is the test's, not the repo's).
    const own = Boolean(process.env.QUEUE_ROOT || process.env.QUEUE_TIME_LOG);
    expect(GL.testRunWithoutLog()).toBe(!own);
  });
});

describe('the control: a test with a log of its own still gets its rows', () => {
  it('an explicit log: one row there, with the fields the counts read, and none of it under the repo', () => {
    const env = noPlace();
    const log = path.join(temp, 'own.jsonl');
    expect(GL.testRunWithoutLog({ log }, env)).toBe(false);
    expect(GL.recordHook({ guard: 'push', rule: 'queue-command', decision: 'deny', input: input('track', MARK), ms: 5 }, { log, cfg: {}, env })).toBe(true);
    const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toEqual([expect.objectContaining({ event: 'guard-deny', guard: 'push', rule: 'queue-command', agent_id: MARK, ms: 5, track: null })]);
  });

  it('QUEUE_TIME_LOG or QUEUE_ROOT given: the run has a place of its own, so it is not skipped', () => {
    const env = noPlace();
    expect(GL.testRunWithoutLog({}, { ...env, QUEUE_TIME_LOG: path.join(temp, 't.jsonl') })).toBe(false);
    expect(GL.testRunWithoutLog({}, { ...env, QUEUE_ROOT: temp })).toBe(false);
  });
});

// TELEM-LEAK-1 WIRE (lib/guardLog.js testRunWithoutLog): a run that names only a data folder (QUEUE_FOLDER) is a sandbox
// too. Runs once the line is in; until then these cases are skipped, and the AC1 cases above stand alone.
const wired = GL.testRunWithoutLog({}, { QUEUE_FOLDER: temp }) === true;

describe.runIf(wired)('outside vitest, a run that names only a data folder (the 17.12 hook bench)', () => {
  it('writes no row: config().timeLog does not follow QUEUE_FOLDER, so the row would land in the real log', () => {
    const env = { QUEUE_FOLDER: path.join(temp, 'bench-queue') };
    expect(GL.testRunWithoutLog({}, env)).toBe(true);
    expect(GL.recordHook({ guard: 'push', rule: 'tracking', decision: 'deny', input: input(null, null) }, { env })).toBe(false);
    expect(GL.recordHook({ guard: 'write', rule: 'owner-record-write', decision: 'deny', input: input('ravenseat:reviewer-gap', 'a2') }, { env })).toBe(false);
  });

  it('a real hook run (no QUEUE_* at all) and a run with its own log or root still write', () => {
    expect(GL.testRunWithoutLog({}, {})).toBe(false);
    expect(GL.testRunWithoutLog({}, { QUEUE_FOLDER: temp, QUEUE_TIME_LOG: path.join(temp, 't.jsonl') })).toBe(false);
    expect(GL.testRunWithoutLog({}, { QUEUE_FOLDER: temp, QUEUE_ROOT: temp })).toBe(false);
    expect(GL.testRunWithoutLog({ log: path.join(temp, 'o.jsonl') }, { QUEUE_FOLDER: temp })).toBe(false);
  });
});
