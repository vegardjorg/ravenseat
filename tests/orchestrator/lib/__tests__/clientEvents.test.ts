// =============================================================
// clientEvents.test.ts: a launched Codex/Antigravity run, level 2 (CLIENT-EVENTS-1).
//
// (1) Life: markLaunched keeps the pid's own start time, the output file and the report file; lib/trackActivity.js
// launchedLife and goneAttempts then call a dead (or reused) pid without a report gone, and never a live one or one that
// delivered. (2) Output: the adapters' readOutput runs a launched run's output file through the client's events.js, and
// trackActivity.outputResult gives receive the SOFT DENIED line and a PARTIAL result, and the token use for the attempt
// (attempt.recordReceive). (3) HN-8b: the time log rows of such a run (trackActivity.launchedRows, appended by
// cli/tracks.mjs). (4) CLIENT-USAGE-1: the same reading from the finish and event file of a run lib/clientRunner.js had,
// written here by the real runner with the process and git played. The event lines are the ones the events.js tests use; no client runs, no process starts.
// =============================================================
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Row = Record<string, unknown>;
/* eslint-disable @typescript-eslint/no-require-imports */
const AT = require('../../../../plugin/scripts/orchestrator/lib/logic/attempt.js');
const TA = require('../../../../plugin/scripts/orchestrator/lib/trackActivity.js');
const CLN = require('../../../../plugin/scripts/orchestrator/lib/clientLaunch.js');
const PI = require('../../../../plugin/scripts/orchestrator/lib/pidIdentity.js');
const CX = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/index.js');
const AG = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/index.js');
const AGE = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/events.js');
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
const CR = require('../../../../plugin/scripts/orchestrator/lib/clientRunner.js');
const CM = require('../../../../plugin/scripts/orchestrator/lib/costMeasures.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const OLD = new Date(NOW - 60 * 60_000).toISOString(); // launched an hour ago, over the 20 min quiet clock
const jsonl = (list: object[]) => list.map((e) => JSON.stringify(e)).join('\n');

// The event lines of the events.js tests (antigravityAdapter.test.ts, clientCodexEvents.test.ts).
const AG_SOFT_DENIED = [
  { type: 'init', conversation_id: 'c-99', cwd: '/repo/w', permission_mode: 'default' },
  { type: 'step_update', conversation_id: 'c-99', soft_denied: true, reason: 'run_command requires user approval' },
  { type: 'result', status: 'ok', result: 'Could not run command' },
];
const AG_CLEAN = [
  { type: 'init', conversation_id: 'c-100', cwd: '/repo/w' },
  { type: 'step_update', usage: { input_tokens: 100, output_tokens: 25, cached_input_tokens: 40 } },
  { type: 'result', status: 'ok', result: 'RESULT status=DONE' },
];
const CX_CLEAN = [
  { type: 'thread.started', thread_id: 't-1' },
  { type: 'turn.started' },
  { type: 'item.completed', item: { type: 'agent_message', text: 'RESULT status=DONE' } },
  { type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 200, output_tokens: 300 } },
];
const CX_FAILED = [
  { type: 'thread.started', thread_id: 't-2' },
  { type: 'turn.started' },
  { type: 'error', message: 'sandbox refused the command' },
  { type: 'turn.failed', error: { message: 'sandbox refused the command' } },
];

// HN-8b: the stream of one real read-only turn of agy 1.6.1 (22 Dec 2026), the tools list and the cwd shortened.
const AG_REAL_ID = '4805d119-383a-4f8b-ab41-87ec3c3d8964';
const AG_REAL_USAGE = { input_tokens: 15237, output_tokens: 108, thinking_tokens: 106, cache_read_tokens: 0, total_tokens: 15345 };
const AG_REAL = [
  { event: 'init', conversation_id: AG_REAL_ID, init: { cwd: '/repo/w', tools: ['view_file'], permission_mode: 'request-review' } },
  { event: 'step_update', step_update: { conversation_id: AG_REAL_ID, step_index: 0, state: 'DONE', step_type: 'user_input' } },
  { event: 'step_update', step_update: { conversation_id: AG_REAL_ID, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'OK\n', usage: AG_REAL_USAGE } },
  { event: 'result', result: { conversation_id: AG_REAL_ID, status: 'SUCCESS', response: 'OK\n', num_turns: 1, usage: AG_REAL_USAGE } },
];
// The same for codex-cli 0.179.0.
const CX_REAL_ID = '01a29e58-c8c0-7762-89d6-138113b29620';
const CX_REAL = [
  { type: 'thread.started', thread_id: CX_REAL_ID },
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'OK', phase: 'final_answer' } },
  { type: 'turn.completed', usage: { input_tokens: 12645, cached_input_tokens: 9728, output_tokens: 5 } },
];

const dirs: string[] = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'client-events-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function task(launched: Row, extra: Row = {}) {
  return {
    id: 'T',
    status: 'running',
    attempts: [{ id: 'a1', client: 'codex', state: 'running', round: 0, reserved: OLD, started: OLD, launched, ...extra }],
  };
}
function gone(tasks: unknown[], o: Row = {}) {
  return TA.goneAttempts({ tasks, rows: [], find: () => null, sessionOf: () => null, now: NOW, quietMin: 20, readBeat: () => null, ...o });
}
const dead = () => false;
const alive = () => true;
/** The real pid-reuse rule (pidIdentity.holderAlive) on a pid that answers, whose own start time is `ownMs`. */
const liveSince = (ownMs: number) => (h: Row) =>
  PI.holderAlive(h, { isAlive: () => true, startTimeOf: () => ownMs, uptime: 10 * 86_400, now: NOW, zombie: null });

describe('Antigravity parseUsage on counts that are no counts', () => {
  it('a negative input ends with the count error, with and without a cache count', () => {
    for (const more of [{}, { cache_read_tokens: 0 }, { cache_read_tokens: 5 }, { cached_input_tokens: 0 }])
      expect(() => AGE.parseUsage({ input_tokens: -5, output_tokens: 1, ...more }), JSON.stringify(more)).toThrow('Invalid token count for input');
    expect(() => AGE.parseUsage({ input_tokens: 5, output_tokens: -1, cache_read_tokens: 9 })).toThrow('Invalid token count for output');
  });

  it('missing numbers and a cache count over the input answer as before', () => {
    expect(AGE.parseUsage(null)).toBeNull();
    expect(() => AGE.parseUsage({})).toThrow('Invalid token count for input');
    expect(() => AGE.parseUsage({ input_tokens: 5 })).toThrow('Invalid token count for output');
    expect(AGE.parseUsage({ input_tokens: 5, output_tokens: 1 })).toEqual({ input: 5, output: 1, cached: 0 });
    // agy counts what it read from its cache beside input_tokens, so the whole input is the two together.
    expect(AGE.parseUsage({ input_tokens: 5, output_tokens: 1, cache_read_tokens: 9 })).toEqual({ input: 14, output: 1, cached: 9 });
    expect(AGE.parseUsage({ input_tokens: 9, output_tokens: 1, cache_read_tokens: 5 })).toEqual({ input: 14, output: 1, cached: 5 });
    expect(() => AGE.parseUsage({ input_tokens: 5, output_tokens: 1, cache_read_tokens: -1 })).toThrow('Invalid token count for cached');
  });
});

describe('acceptance 1: a launched track whose pid is dead and that has no track-result.md shows as gone', () => {
  it('dead pid, no report at the recorded report_file: GONE launched-dead by pid', () => {
    const report = path.join(tmp(), 'track-result.md');
    const out = gone([task({ at: OLD, pid: 4242, mode: 'local', report_file: report })], { alive: dead });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'T', attempt: 'a1', sign: 'launched-dead', by: 'pid', pid: 4242 });
  });

  it('a report from before the launch (an earlier round) does not count as delivered: still GONE', () => {
    const report = path.join(tmp(), 'track-result.md');
    fs.writeFileSync(report, 'RESULT status=DONE');
    const before = new Date(NOW - 2 * 60 * 60_000);
    fs.utimesSync(report, before, before);
    expect(gone([task({ at: OLD, pid: 4242, mode: 'local', report_file: report })], { alive: dead })).toHaveLength(1);
  });

  it('dead pid with a report written since the launch: delivered, not gone (also through the attempt artifacts)', () => {
    const report = path.join(tmp(), 'track-result.md');
    fs.writeFileSync(report, 'RESULT status=DONE');
    const since = new Date(NOW - 30 * 60_000);
    fs.utimesSync(report, since, since);
    expect(gone([task({ at: OLD, pid: 4242, mode: 'local', report_file: report })], { alive: dead })).toEqual([]);
    expect(gone([task({ at: OLD, pid: 4242, mode: 'local' }, { artifacts: { report } })], { alive: dead })).toEqual([]);
  });

  it('dead pid whose output file was written within the quiet time: not gone yet', () => {
    const dir = tmp();
    const out = path.join(dir, 'client-output-a1.jsonl');
    fs.writeFileSync(out, jsonl(CX_CLEAN.slice(0, 2)));
    fs.utimesSync(out, new Date(NOW - 60_000), new Date(NOW - 60_000));
    const t = task({ at: OLD, pid: 4242, mode: 'local', output_file: out, report_file: path.join(dir, 'track-result.md') });
    expect(gone([t], { alive: dead })).toEqual([]);
    const old = new Date(NOW - 50 * 60_000);
    fs.utimesSync(out, old, old);
    expect(gone([t], { alive: dead })).toHaveLength(1);
  });
});

describe('acceptance 3: never a live process called gone, never a reused pid kept alive', () => {
  it('a live launched pid (the real rule, started when recorded): not gone', () => {
    const report = path.join(tmp(), 'track-result.md');
    const started = NOW - 61 * 60_000;
    const t = task({ at: OLD, pid: 4242, mode: 'local', pid_started: new Date(started).toISOString(), report_file: report });
    expect(gone([t], { alive: liveSince(started) })).toEqual([]);
    expect(gone([t], { alive })).toEqual([]);
  });

  it('a pid reused by a newer process (it started after the recorded start): GONE, with pid_started or launched.at', () => {
    const report = path.join(tmp(), 'track-result.md');
    const reusedAt = NOW - 10 * 60_000;
    const withStart = task({ at: OLD, pid: 4242, mode: 'local', pid_started: new Date(NOW - 61 * 60_000).toISOString(), report_file: report });
    expect(gone([withStart], { alive: liveSince(reusedAt) })[0]).toMatchObject({ sign: 'launched-dead', by: 'pid' });
    const withoutStart = task({ at: OLD, pid: 4242, mode: 'local', report_file: report });
    expect(gone([withoutStart], { alive: liveSince(reusedAt) })[0]).toMatchObject({ sign: 'launched-dead', by: 'pid' });
  });

  it('the pid-reuse check is given the pid own start time when the launch recorded it, else the launch time', () => {
    const seen: Row[] = [];
    const spy = (h: Row) => (seen.push(h), true);
    const ps = new Date(NOW - 61 * 60_000).toISOString();
    gone([task({ at: OLD, pid: 4242, mode: 'local', pid_started: ps })], { alive: spy });
    gone([task({ at: OLD, pid: 4242, mode: 'local' })], { alive: spy });
    expect(seen).toEqual([{ pid: 4242, started: ps }, { pid: 4242, started: OLD }]);
  });

  it('a pid that cannot be judged is not called dead; a cloud pid is not checked', () => {
    const boom = () => {
      throw new Error('ps failed');
    };
    expect(gone([task({ at: OLD, pid: 4242, mode: 'local' })], { alive: boom })).toEqual([]);
    expect(gone([task({ at: OLD, pid: 4242, mode: 'cloud' })], { alive: dead })).toEqual([]);
  });
});

describe('part 1: what the launch records', () => {
  it('launchFacts: the pid start time as ISO; NaN, a throw or a cloud launch give null', () => {
    const payload = { mode: 'local', output_file: '/s/T/client-output-a1.jsonl', report_file: '/s/T/track-result.md' };
    const ms = Date.parse('2026-12-19T11:00:00.000Z');
    expect(CLN.launchFacts(payload, { pid: 7 }, { startTimeOf: () => ms })).toEqual({
      pidStarted: '2026-12-19T11:00:00.000Z',
      outputFile: '/s/T/client-output-a1.jsonl',
      reportFile: '/s/T/track-result.md',
    });
    expect(CLN.launchFacts(payload, { pid: 7 }, { startTimeOf: () => NaN }).pidStarted).toBeNull();
    expect(
      CLN.launchFacts(payload, { pid: 7 }, {
        startTimeOf: () => {
          throw new Error('no /proc');
        },
      }).pidStarted,
    ).toBeNull();
    expect(CLN.launchFacts({ ...payload, mode: 'cloud' }, { pid: 7 }, { startTimeOf: () => ms }).pidStarted).toBeNull();
    expect(CLN.launchFacts({}, { pid: null }, { startTimeOf: () => ms })).toEqual({ pidStarted: null, outputFile: null, reportFile: null });
  });

  it('withOutputFile: Codex and Antigravity get a per-attempt file next to the report; Claude and a launch without a report none', () => {
    const report = path.join('/s', 'T', 'a2', 'track-result.md');
    expect(CLN.withOutputFile({ client: 'codex', report_file: report, attempt_id: 'a2' }).output_file).toBe(
      path.join('/s', 'T', 'a2', 'client-output-a2.jsonl'),
    );
    expect(CLN.withOutputFile({ client: 'antigravity', report_file: report, attempt_id: null }).output_file).toBe(
      path.join('/s', 'T', 'a2', 'client-output.jsonl'),
    );
    expect(CLN.withOutputFile({ client: 'codex', report_file: report, attempt_id: '../x' }).output_file).toBe(
      path.join('/s', 'T', 'a2', 'client-output.jsonl'),
    );
    expect(CLN.withOutputFile({ client: 'claude', report_file: report })).not.toHaveProperty('output_file');
    expect(CLN.withOutputFile({ client: 'codex', report_file: null })).not.toHaveProperty('output_file');
    expect(CLN.withOutputFile({ client: 'no-such-client', report_file: report })).not.toHaveProperty('output_file');
  });

  it('markLaunched keeps the new fields only when given (an old attempt reads as before)', () => {
    const list = [{ id: 'a1', state: 'reserved' }];
    const plain = AT.markLaunched(list, { now: OLD, pid: 9 })[0].launched;
    expect(plain).toEqual({ at: OLD, mode: 'local', role: 'track', pid: 9 });
    const full = AT.markLaunched(list, { now: OLD, pid: 9, pidStarted: OLD, outputFile: '/o.jsonl', reportFile: '/r.md' })[0].launched;
    expect(full).toMatchObject({ pid: 9, pid_started: OLD, output_file: '/o.jsonl', report_file: '/r.md' });
    expect(AT.markLaunched(list, { now: OLD, pidStarted: OLD })[0].launched).not.toHaveProperty('pid_started');
  });
});

describe('acceptance 2: a soft denial in the output gives a denial line and a PARTIAL delivery', () => {
  function launchedTask(client: string, text: string | null) {
    const dir = tmp();
    const out = path.join(dir, 'client-output-a1.jsonl');
    if (text != null) fs.writeFileSync(out, text);
    return { id: 'T', status: 'running', attempts: [{ id: 'a1', client, state: 'running', launched: { at: OLD, pid: 5, output_file: out } }] };
  }
  const DONE = { line: 'RESULT status=DONE branch=queue/T', status: 'DONE', branch: 'queue/T', extra: {} };

  it('Antigravity soft-denied stream: a SOFT DENIED line, and the DONE result turns PARTIAL', () => {
    const lines: string[] = [];
    const r = TA.outputResult(launchedTask('antigravity', jsonl(AG_SOFT_DENIED)), DONE, { log: (l: string) => lines.push(l), ravenseat: 'rs' });
    expect(lines[0]).toMatch(/^SOFT DENIED T: the launched antigravity run \(attempt a1\) had a tool refused while it went on \("run_command requires user approval"\)\. The delivery counts as PARTIAL\./);
    expect(r).toMatchObject({ status: 'PARTIAL', downgraded_from: 'DONE', branch: 'queue/T', client_output: { client: 'antigravity', state: 'blocked' } });
    expect(r.client_output.denials).toEqual(['run_command requires user approval']);
    // Fix round 1 (review L1): the printed line says PARTIAL, the track's DONE line is kept beside it.
    expect(r.line).toBe('RESULT status=PARTIAL (client output)');
    expect(r.track_line).toBe(DONE.line);
  });

  it('no RESULT line at all: a PARTIAL result is made, so the delivery is still not taken as done', () => {
    const r = TA.outputResult(launchedTask('antigravity', jsonl(AG_SOFT_DENIED)), null, { log: () => {} });
    expect(r).toMatchObject({ status: 'PARTIAL', line: 'RESULT status=PARTIAL (client output)', client_output: { state: 'blocked' } });
    expect(r).not.toHaveProperty('downgraded_from');
    expect(r).not.toHaveProperty('track_line');
  });

  it('asked twice in one receive with freshly parsed results (the --force no-commit route): lines print once, both PARTIAL', () => {
    const t = launchedTask('antigravity', jsonl(AG_SOFT_DENIED));
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    const first = TA.outputResult(t, { ...DONE }, { log });
    const second = TA.outputResult(t, { ...DONE }, { log });
    expect(lines.filter((l) => l.startsWith('SOFT DENIED'))).toHaveLength(1);
    expect(first.status).toBe('PARTIAL');
    expect(second.status).toBe('PARTIAL');
  });

  it('an output file that grew between two asks in one process is read again, never answered from the old reading', () => {
    const t = launchedTask('codex', jsonl(CX_CLEAN));
    const file = (t as unknown as { attempts: { launched: { output_file: string } }[] }).attempts.at(-1)!.launched.output_file;
    expect(TA.outputResult(t, { ...DONE }, { log: () => {} }).status).toBe('DONE');
    fs.writeFileSync(file, jsonl(CX_FAILED));
    expect(TA.outputResult(t, { ...DONE }, { log: () => {} }).status).toBe('PARTIAL');
  });

  it('the launcher env names the output file (RAVENSEAT_OUTPUT_FILE), empty without one', () => {
    const TL = require('../../../../plugin/scripts/orchestrator/lib/trackLauncher.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const cfg = { tracks: { launch: ['node', 'x.js'] } };
    expect(TL.buildLaunchEnv({ output_file: '/s/T/client-output-a1.jsonl' }, '/s/launch-T.json', cfg, { from: {} }).RAVENSEAT_OUTPUT_FILE).toBe('/s/T/client-output-a1.jsonl');
    expect(TL.buildLaunchEnv({}, '/s/launch-T.json', cfg, { from: {} }).RAVENSEAT_OUTPUT_FILE).toBe('');
  });

  it('Codex stream that failed while the process may exit 0: a CLIENT FAILED line and PARTIAL', () => {
    const lines: string[] = [];
    const r = TA.outputResult(launchedTask('codex', jsonl(CX_FAILED)), DONE, { log: (l: string) => lines.push(l) });
    expect(lines[0]).toMatch(/^CLIENT FAILED T: the launched codex run \(attempt a1\)'s own event stream says it failed \("sandbox refused the command"\)/);
    expect(r.status).toBe('PARTIAL');
  });

  it('a clean stream: the result keeps its status, the usage goes on it and on the attempt at receive', () => {
    const lines: string[] = [];
    const r = TA.outputResult(launchedTask('codex', jsonl(CX_CLEAN)), DONE, { log: (l: string) => lines.push(l) });
    expect(r.status).toBe('DONE');
    expect(r.client_usage).toEqual({ input: 1200, output: 300, cached: 200, source: 'client-events' });
    expect(lines).toEqual(['USAGE T: codex reported 1200 input (200 cached) and 300 output tokens.']);
    const rec = AT.recordReceive([{ id: 'a1', state: 'running' }], { outcome: 'delivered', now: OLD, usage: r.client_usage });
    expect(rec[0].usage).toEqual({ input: 1200, output: 300, cached: 200, source: 'client-events' });
    expect(AT.recordReceive([{ id: 'a1', state: 'running' }], { outcome: 'delivered', now: OLD })[0]).not.toHaveProperty('usage');
    const ag = TA.outputResult(launchedTask('antigravity', jsonl(AG_CLEAN)), DONE, { log: () => {} });
    expect(ag).toMatchObject({ status: 'DONE', client_usage: { input: 100, output: 25, cached: 40 } });
  });

  it('read once: a result that already carries client_output is returned as it is, with no second line', () => {
    const t = launchedTask('antigravity', jsonl(AG_SOFT_DENIED));
    const first = TA.outputResult(t, DONE, { log: () => {} });
    const lines: string[] = [];
    expect(TA.outputResult(t, first, { log: (l: string) => lines.push(l) })).toBe(first);
    expect(lines).toEqual([]);
  });

  it('no output file, no launch, or Claude: the result as it was and no line', () => {
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    expect(TA.outputResult(launchedTask('codex', null), DONE, { log })).toBe(DONE);
    expect(TA.outputResult({ id: 'T', attempts: [{ id: 'a1', client: 'codex' }] }, DONE, { log })).toBe(DONE);
    expect(TA.outputResult(launchedTask('claude', jsonl(CX_FAILED)), DONE, { log })).toBe(DONE);
    expect(lines).toEqual([]);
  });

  it('an output file that cannot be read is named, never read as clean or empty', () => {
    const lines: string[] = [];
    const t = launchedTask('codex', jsonl(CX_CLEAN));
    const r = TA.outputResult(t, DONE, { log: (l: string) => lines.push(l), sizeOf: () => TA.MAX_OUTPUT_BYTES + 1 });
    expect(r).toBe(DONE);
    expect(lines[0]).toMatch(/^NOTE T: the launched codex run \(attempt a1\) has an output file that could not be read \(.*over the .* byte limit\)/);
    const eperm = Object.assign(new Error('denied'), { code: 'EPERM' });
    const r2 = TA.launchedOutput(t.attempts[0], {
      sizeOf: () => {
        throw eperm;
      },
    });
    expect(r2).toMatchObject({ client: 'codex', unread: 'EPERM' });
  });

  it('a bad line is skipped and counted; a soft denial after it is still found', () => {
    const text = ['{"type":"init"}', 'not json', JSON.stringify(AG_SOFT_DENIED[1]), JSON.stringify(AG_SOFT_DENIED[2])].join('\n');
    const r = AG.readOutput(text, { attemptId: 'a1' });
    expect(r).toMatchObject({ state: 'blocked', bad: 1, lines: 4 });
    expect(r.denials).toHaveLength(1);
    const lines = AT.outputLines('T', { ...r, attempt: 'a1', file: '/o.jsonl' }, 'rs');
    expect(lines.some((l: string) => /^NOTE T: 1 line\(s\) of the launched antigravity run/.test(l))).toBe(true);
  });

  describe('CLIENT-EVENTS-RESUME-1: an error is open until the result', () => {
    const [init, step, result] = AG_CLEAN;
    const err = (message: string) => ({ type: 'error', message });
    const feed = (list: object[]) => list.reduce((s, e) => AGE.reduce(s, AGE.parse(JSON.stringify(e))), AGE.initial('a1'));

    it('acceptance 1: one or two errors and then a result give a finished run with that result, and nothing throws', () => {
      for (const errors of [[err('stream lost')], [err('stream lost'), err('again')]]) {
        const s = feed([init, ...errors, step, result]);
        expect(s).toMatchObject({ state: 'completed', message: 'RESULT status=DONE', error: 'stream lost', usage: { input: 100, output: 25, cached: 40 } });
        expect(AGE.finished(s)).toBe(true);
        expect(AGE.finish(s, { exitCode: 0 }).state).toBe('completed');
      }
      expect(feed([err('early'), ...AG_CLEAN]).state).toBe('completed');
    });

    it('acceptance 3: an error with no result after it stays failed with its text, never finished', () => {
      for (const rest of [[], [step], [{ type: 'new_kind' }]]) {
        const s = feed([init, err('stream lost'), ...rest]);
        expect(s).toMatchObject({ state: 'failed', error: 'stream lost' });
        expect(AGE.finished(s)).toBe(false);
        expect(AGE.finish(s, { exitCode: 0 })).toMatchObject({ state: 'failed', error: 'stream lost' });
      }
    });

    it('acceptance 4: after an error and a result, no event changes the outcome', () => {
      for (const end of [result, { type: 'result', status: 'error' }, { type: 'result', status: 'blocked' }]) {
        const s = feed([init, err('stream lost'), end]);
        for (const late of [err('late'), ...AG_CLEAN, { type: 'new_kind' }]) expect(() => AGE.reduce(s, late)).toThrow(/terminal/);
      }
    });

    it('a failed result without its own text keeps the error text; a refusal named by an error event still blocks', () => {
      expect(feed([init, err('stream lost'), { type: 'result', status: 'error' }])).toMatchObject({ state: 'failed', failedBy: 'result', error: 'stream lost' });
      for (const e of [err('run_command requires user approval'), { type: 'error', error: { message: 'run_command requires user approval' } }])
        expect(feed([init, e, result])).toMatchObject({ state: 'blocked', softDenied: ['run_command requires user approval'] });
    });

    it('a refusal named by an error with no result after it: blocked at exit 0, and never finished', () => {
      const s = feed([init, err('run_command requires user approval')]);
      expect(s).toMatchObject({ state: 'failed', softDenied: ['run_command requires user approval'] });
      expect(AGE.finished(s)).toBe(false);
      expect(AGE.finish(s, { exitCode: 0 })).toMatchObject({ state: 'blocked', error: 'run_command requires user approval' });
      expect(AGE.finish(s, { exitCode: 1 }).state).toBe('failed');
    });

    it('a malformed event after the error is skipped and counted; the result after it still counts', () => {
      const bad = { type: 'step_update', usage: { input_tokens: 1, output_tokens: -1 } };
      expect(() => feed([init, err('stream lost'), bad])).toThrow(/token count/);
      expect(AG.readOutput(`${jsonl([init, err('stream lost'), bad])}\nnot json\n${jsonl([result])}`)).toMatchObject({ state: 'completed', bad: 2, failure: null });
    });

    it('receive: a recovered run of either client keeps DONE; one that ends on the error is PARTIAL with the error text', () => {
      for (const [client, clean] of [['antigravity', AG_CLEAN], ['codex', CX_CLEAN]] as const) {
        const cut = [...clean.slice(0, 2), err('stream lost')];
        const read = (stream: object[], lines: string[] = []) => ({ r: TA.outputResult(launchedTask(client, jsonl(stream)), DONE, { log: (l: string) => lines.push(l) }), lines });
        expect(read([...cut, ...clean.slice(2)]).r).toMatchObject({ status: 'DONE', client_output: { state: 'completed', failure: null } });
        const ended = read(cut);
        expect(ended.r.status).toBe('PARTIAL');
        expect(ended.lines[0]).toMatch(/^CLIENT FAILED T: .*"stream lost"/);
      }
    });
  });

  it('an unfinished stream is a note, not PARTIAL (the file may still be flushing)', () => {
    const lines: string[] = [];
    const r = TA.outputResult(launchedTask('codex', jsonl(CX_CLEAN.slice(0, 3))), DONE, { log: (l: string) => lines.push(l) });
    expect(r.status).toBe('DONE');
    expect(lines).toEqual(["NOTE T: the launched codex run (attempt a1)'s event stream has no end event yet (state running); it may still be writing."]);
  });

  describe('CLIENT-AUDIT-FIX-1: a delivery the client output made PARTIAL', () => {
    const usage = { input_tokens: 90, output_tokens: 10, cached_input_tokens: 30 };
    const denied = () =>
      TA.outputResult(launchedTask('antigravity', jsonl([AG_SOFT_DENIED[0], { type: 'step_update', usage }, ...AG_SOFT_DENIED.slice(1)])), { ...DONE }, { log: () => {} });

    it('with no commits: the attempt is closed as partial with its token use, so a new round can be reserved', () => {
      const attempts = launchedTask('antigravity', null).attempts;
      const next = AT.endLaunchedPartial(attempts, { attemptId: 'a1', result: denied(), now: OLD, report: '/r.md', reportMs: NOW });
      expect(next[0]).toMatchObject({ state: 'ended', outcome: 'partial', ended: OLD, artifacts: { report: '/r.md' }, usage: { input: 90, output: 10, cached: 30, source: 'client-events' } });
      expect(AT.startBlock(attempts)).not.toBeNull();
      expect(AT.startBlock(next)).toBeNull();
      const r = AT.reserve(next, { client: 'antigravity', round: 1, now: OLD, capabilities: {}, taskId: 'T' });
      expect(r).toMatchObject({ created: true, attempt: { id: 'a2' } });
    });

    it('no close: a run that was not launched, another attempt, an ended one, or no RESULT read', () => {
      const attempts = launchedTask('codex', null).attempts;
      const o = { attemptId: 'a1', result: DONE, now: OLD, reportMs: NOW };
      const plain = [{ id: 'a1', client: 'claude', state: 'running' }];
      const over = [{ ...attempts[0], state: 'ended', outcome: 'interrupted' }];
      expect(AT.endLaunchedPartial(plain, o)).toBe(plain);
      expect(AT.endLaunchedPartial(over, o)).toBe(over);
      expect(AT.endLaunchedPartial(attempts, { ...o, attemptId: 'a2' })).toBe(attempts);
      expect(AT.endLaunchedPartial(attempts, { ...o, result: null })).toBe(attempts);
      expect(AT.endLaunchedPartial(undefined, o)).toBeUndefined();
    });

    // Review round 1, M1: a1 asked the owner and ended, fill launched a2, and receive runs before a2 has reported.
    it('an early receive does not close a2 on the report a1 left; a report from a2\'s launch on does', () => {
      const at = Date.parse(OLD);
      const a1 = { id: 'a1', client: 'codex', state: 'ended', outcome: 'partial' };
      const attempts = [a1, { ...launchedTask('codex', null).attempts[0], id: 'a2' }];
      const o = { attemptId: 'a2', result: { ...DONE, status: 'PARTIAL' }, now: OLD, report: '/s/T/track-result.md' };
      expect(AT.endLaunchedPartial(attempts, { ...o, reportMs: at - 1 })).toBe(attempts);
      expect(AT.endLaunchedPartial(attempts, { ...o, reportMs: null })).toBe(attempts);
      expect(AT.endLaunchedPartial(attempts, { ...o, reportMs: at })[1]).toMatchObject({ id: 'a2', state: 'ended', outcome: 'partial' });
    });

    // Review round 1, L1: such a report keeps goneAgent quiet, so receive has to name the way out.
    it('a launched run\'s own report without a RESULT line: receive names the attempt close command', () => {
      const attempts = launchedTask('codex', null).attempts;
      const o = { attemptId: 'a1', result: null, reportMs: NOW, ravenseat: 'rs' };
      expect(AT.launchedNoResultLine('T', attempts, o)).toContain('rs attempt close T --outcome interrupted');
      expect(AT.launchedNoResultLine('T', attempts, { ...o, result: DONE })).toBeNull();
      expect(AT.launchedNoResultLine('T', attempts, { ...o, reportMs: Date.parse(OLD) - 1 })).toBeNull();
      expect(AT.launchedNoResultLine('T', [{ id: 'a1', client: 'claude', state: 'running' }], o)).toBeNull();
    });

    it('with green gates: a soft-denied or failed PARTIAL stays PARTIAL; one with a clean stream is still upgraded', () => {
      const SW = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js'); // eslint-disable-line @typescript-eslint/no-require-imports
      const said = { line: 'RESULT status=PARTIAL gates=-', status: 'PARTIAL', gates: '-', extra: {} };
      const tip = 'a'.repeat(40);
      const verdict = (client: string, stream: object[]) => {
        const result = TA.outputResult(launchedTask(client, jsonl(stream)), said, { log: () => {} });
        const p = SW.partialGatesReceive({ result, reportText: `${said.line}\nThe gates never ran.`, gi: { commits: 1 }, tip });
        return { run: p.run, status: p.after({ status: 'green', record: { ok: true, tip } }).result.status };
      };
      expect(verdict('antigravity', AG_SOFT_DENIED)).toEqual({ run: false, status: 'PARTIAL' });
      expect(verdict('codex', CX_FAILED)).toEqual({ run: false, status: 'PARTIAL' });
      expect(verdict('codex', CX_CLEAN)).toEqual({ run: true, status: 'DONE' });
    });

    it('cost: costStatistics keeps the recorded token use of an unmeasured task (null without one)', () => {
      const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js'); // eslint-disable-line @typescript-eslint/no-require-imports
      const base = { class: 'U', client: 'codex', status: 'done', started: OLD, done: OLD };
      const recorded = { input: 1200, output: 300, cached: 200, source: 'client-events' };
      const s = R.costStatistics({ tasks: [{ ...base, id: 'A', attempts: [{ id: 'a1', usage: recorded }] }, { ...base, id: 'B' }] });
      const byId = Object.fromEntries(s.notMeasured.map((x: { id: string; usage: unknown }) => [x.id, x.usage]));
      expect(byId).toEqual({ A: { input: 1200, output: 300, cached: 200, attempts: 1 }, B: null });
    });
  });

  it('the real agy 1.6.1 envelope reads as a clean run with its token use (HN-8b)', () => {
    const r = AG.readOutput(jsonl(AG_REAL), { attemptId: 'a1' });
    expect(r).toMatchObject({ state: 'completed', bad: 0, lines: 4, denials: [], failure: null, usage: { input: 15237, output: 108, cached: 0 } });
    const more = structuredClone(AG_REAL) as { result?: { usage: Row } }[];
    more[3].result!.usage.cache_read_tokens = 20000;
    expect(AG.readOutput(jsonl(more)).usage).toEqual({ input: 35237, output: 108, cached: 20000 });
  });

  it('the adapters in the registry expose readOutput; the Claude adapter does not', () => {
    expect(typeof CL.clientFor('codex').readOutput).toBe('function');
    expect(typeof CL.clientFor('antigravity').readOutput).toBe('function');
    expect(CL.clientFor('claude').readOutput).toBeUndefined();
    expect(CX.readOutput(jsonl(CX_CLEAN)).usage).toEqual({ input: 1200, output: 300, cached: 200 });
  });
});

describe('CLIENT-USAGE-1: receive reads the finish and event file of a run our own runner started', () => {
  const DONE = { line: 'RESULT status=DONE branch=queue/T', status: 'DONE', branch: 'queue/T', extra: {} };
  const AG_DENIED = [...AG_CLEAN.slice(0, 2), { type: 'result', status: 'ok', result: 'RESULT status=DONE', denied_actions: [{ action: 'command', display_name: 'Bash' }] }];

  /** One run through the real runner and the real client adapter: only the process and git are played. */
  async function ran(client: string, stream: object[], id = 'a1') {
    const dir = tmp();
    const report = path.join(dir, 'track-result.md');
    const files = CR.runFiles(report, id);
    const payload = {
      mode: 'local', role: 'track', task_id: 'T', track_id: 'T', attempt_id: id, client, class: 'K', delivery: 'code', model: null, effort: 'medium',
      branch: 'queue/T', base_branch: 'main', root: dir, worktree: dir, prompt_file: path.join(dir, 'prompt-T.md'), report_file: report, scratchpad: dir,
    };
    const transport = ({ onEvent }: { onEvent: (e: object) => void }) => ({
      start: async () => (fs.writeFileSync(report, `${DONE.line}\n`), 4711),
      finish: async () => (stream.forEach(onEvent), { code: 0, signal: null }),
      stop: () => {},
      permission: () => ({ allow: false }),
    });
    fs.writeFileSync(payload.prompt_file, 'the mission'); // Codex gets its text on stdin
    const { outcome } = await CR.runBuilder(payload, {
      adapter: CL.clientFor(client), program: { command: 'fake', pre: [] }, transport,
      tipOf: () => 'a'.repeat(40), newCommits: () => 1, commitWork: () => 0, uncommitted: () => false,
    });
    expect(outcome).toBe(stream === AG_DENIED ? 'denied-tool' : 'done');
    // As the task has it: output_file is named at the launch, but only a launch program of the user writes that file.
    const launched = { at: OLD, pid: 5, heartbeat_file: files.beat, report_file: report, output_file: path.join(dir, `client-output-${id}.jsonl`) };
    return { t: task(launched, { id, client }), files };
  }
  function receive(t: unknown, o: Row = {}) {
    const lines: string[] = [];
    return { r: TA.outputResult(t, { ...DONE }, { log: (l: string) => lines.push(l), ravenseat: 'rs', ...o }), lines };
  }
  const change = (file: string, more: object) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...more }));

  it.each([
    ['codex', CX_CLEAN, { input: 1200, output: 300, cached: 200 }],
    ['antigravity', AG_CLEAN, { input: 100, output: 25, cached: 40 }],
  ] as const)('acceptance 1: the token use of a %s builder goes on its attempt', async (client, stream, usage) => {
    const { t } = await ran(client, [...stream]);
    const { r, lines } = receive(t);
    expect(r).toMatchObject({ status: 'DONE', client_usage: { ...usage, source: 'client-events' } });
    expect(lines).toEqual([`USAGE T: ${client} reported ${usage.input} input (${usage.cached} cached) and ${usage.output} output tokens.`]);
    const attempts = AT.recordReceive(t.attempts, { outcome: 'delivered', now: OLD, usage: r.client_usage });
    expect(CM.recordedUsage({ attempts })).toEqual({ ...usage, attempts: 1 });
  });

  it('acceptance 2: a denied tool in the finish file is a SOFT DENIED line and PARTIAL, as for an own launch program', async () => {
    const { t, files } = await ran('antigravity', AG_DENIED);
    const { r, lines } = receive(t);
    expect(lines[0]).toBe(
      'SOFT DENIED T: the launched antigravity run (attempt a1) had a tool refused while it went on ("Denied in headless mode: command (Bash)"). ' +
        `The delivery counts as PARTIAL. Read its output ${files.finish} before rs resume T.`,
    );
    expect(r).toMatchObject({ status: 'PARTIAL', downgraded_from: 'DONE', client_usage: { input: 100 } });
    const own = AG.readOutput(jsonl(AG_DENIED), { attemptId: 'a1' });
    expect(r.client_output.denials).toEqual(own.denials);
  });

  it('acceptance 2: a refusal only the event file names counts too, also when the finish file is gone or says something else', async () => {
    const { t, files } = await ran('antigravity', AG_DENIED);
    change(files.finish, { outcome: 'timed-out', error_tail: null });
    expect(receive(t).r).toMatchObject({ status: 'PARTIAL', client_output: { denials: [CR.FAILURES['denied-tool']] } });
    fs.rmSync(files.finish);
    expect(receive(t).r.status).toBe('PARTIAL');
  });

  it('no line prints the other words of the error text (it can hold what the client wrote on stderr)', async () => {
    const { t, files } = await ran('antigravity', AG_DENIED);
    change(files.finish, { error_tail: 'PRIVATE WORDS\nmore of them' });
    const { r, lines } = receive(t);
    expect(r.status).toBe('PARTIAL');
    expect(lines.join('\n')).not.toContain('PRIVATE WORDS');
  });

  it('acceptance 3: a run with no usage in its file still says that no token use was reported', async () => {
    const { t } = await ran('codex', [...CX_CLEAN.slice(0, 3), { type: 'turn.completed' }]);
    const { r, lines } = receive(t);
    expect(r.status).toBe('DONE');
    expect(r).not.toHaveProperty('client_usage');
    expect(lines).toEqual([]);
    const attempts = AT.recordReceive(t.attempts, { outcome: 'delivered', now: OLD, usage: r.client_usage });
    expect(CM.notMeasuredText('codex', CM.recordedUsage({ attempts }))).toBe('not measured (client codex reports no token use)');
  });

  it('a missing finish file: no usage, no line, and receive goes on with the result as it was', async () => {
    const { t, files } = await ran('codex', CX_CLEAN);
    fs.rmSync(files.finish);
    expect(receive(t)).toEqual({ r: DONE, lines: [] });
  });

  it('a broken or too large finish file: no usage, receive goes on, and a NOTE says it was not read', async () => {
    const { t, files } = await ran('codex', CX_CLEAN);
    const note = /^NOTE T: the launched codex run \(attempt a1\) has an output file that could not be read \(/;
    const big = receive(t, { sizeOf: (f: string) => fs.statSync(f).size + TA.MAX_OUTPUT_BYTES });
    expect(big.r).toEqual(DONE);
    expect(big.lines[0]).toMatch(note);
    for (const text of ['{"usage":', 'null', '[]']) {
      fs.writeFileSync(files.finish, text);
      const { r, lines } = receive(t);
      expect(r).toEqual(DONE);
      expect(lines, text).toHaveLength(1);
      expect(lines[0]).toMatch(note);
    }
  });

  it('the finish file of an earlier attempt or another task is not used', async () => {
    const { t, files } = await ran('codex', CX_CLEAN);
    // a2 reports in the same folder: a1's file lies there under its own name.
    const next = { ...t, attempts: [t.attempts[0], { ...t.attempts[0], id: 'a2', launched: { ...t.attempts[0].launched, heartbeat_file: CR.runFiles(files.finish, 'a2').beat } }] };
    expect(receive(next)).toEqual({ r: DONE, lines: [] });
    for (const other of [{ attempt_id: 'a0' }, { task_id: 'U' }, { schema: 'other' }]) {
      const mine = await ran('codex', CX_CLEAN);
      change(mine.files.finish, other);
      const { r, lines } = receive(mine.t);
      expect(r).toEqual(DONE);
      expect(lines[0]).toContain('not the finish file of this attempt');
    }
  });

  it('a launch program of the user (another heartbeat file) and a Claude builder are read as before', async () => {
    const { t, files } = await ran('codex', CX_CLEAN);
    const own = { ...t.attempts[0], launched: { ...t.attempts[0].launched, heartbeat_file: `${files.beat}.own` } };
    expect(receive({ ...t, attempts: [own] })).toEqual({ r: DONE, lines: [] });
    expect(receive({ ...t, attempts: [{ ...t.attempts[0], client: 'claude' }] })).toEqual({ r: DONE, lines: [] });
  });
});

describe('HN-8b: a launched run gets its start, done and session end rows from its output file', () => {
  const LAST = NOW - 5 * 60_000; // the output file's last write
  function launched(client: string, stream: object[], x: Row = {}) {
    const out = path.join(tmp(), 'client-output-a1.jsonl');
    fs.writeFileSync(out, jsonl(stream));
    fs.utimesSync(out, new Date(LAST), new Date(LAST));
    return task({ at: OLD, pid: 4242, mode: 'local', output_file: out }, { client, ...x });
  }
  const keys = (rows: Row[]) => rows.map((r) => [r.event, r.agent_id ?? r.session_id, r.client]);
  const derive = (t: { attempts: unknown[] }, rows: Row[]) => AT.deriveRunning(t.attempts, rows, { taskId: 'T' }).attempts[0];

  // The real entry (cli/tracks.mjs attemptRows and findGone) on a time log file of its own.
  const KEYS = ['QUEUE_FOLDER', 'QUEUE_TIME_LOG'];
  const saved = KEYS.map((k) => [k, process.env[k]] as const);
  let home = '';
  let log = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let K: any;
  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'hn8b-'));
    log = path.join(home, 'times.jsonl');
    Object.assign(process.env, { QUEUE_FOLDER: home, QUEUE_TIME_LOG: log });
    K = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
  });
  afterAll(() => {
    for (const [k, v] of saved)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const logged = (): Row[] =>
    fs
      .readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));

  for (const [client, stream, id] of [
    ['codex', CX_REAL, CX_REAL_ID],
    ['antigravity', AG_REAL, AG_REAL_ID],
  ] as const) {
    it(`acceptance 1 and 2: a launched ${client} track gets session_id = the id in its stream, from the time log`, () => {
      fs.writeFileSync(log, '');
      const t = launched(client, stream.slice(0, 2));
      K.attemptRows([t]);
      expect(keys(logged())).toEqual([['start', id, client]]);
      expect(derive(t, logged())).toMatchObject({ state: 'running', session_id: id, started: OLD });
    });

    it(`acceptance 3: the ${client} start, done and session end rows each carry the client; a second reading adds none`, () => {
      fs.writeFileSync(log, '');
      const t = launched(client, stream);
      const rows = K.attemptRows([t]);
      expect(keys(logged())).toEqual([['start', id, client], ['done', id, client], ['session', id, client]]);
      expect(logged()[2]).toMatchObject({ trigger: 'end', orchestrator: false });
      expect(derive(t, rows)).toMatchObject({ state: 'ended', outcome: 'stopped', session_id: id, ended: new Date(LAST).toISOString() });
      K.attemptRows([t]);
      expect(logged()).toHaveLength(3);
    });
  }

  it('the pulse way in (findGone with rows it read) appends them too', () => {
    fs.writeFileSync(log, '');
    K.findGone({ limits: { silentMin: 20 }, tasks: [launched('codex', CX_REAL)] }, undefined, []);
    expect(keys(logged()).map((k) => k[0])).toEqual(['start', 'done', 'session']);
  });

  it('BUILDER-CRASH-1: the pulse facts name a builder of clientRunner that crashed a moment ago', () => {
    fs.writeFileSync(log, '');
    const report = path.join(tmp(), 'track-result.md');
    const files = require('../../../../plugin/scripts/orchestrator/lib/clientRunner.js').runFiles(report, 'a1');
    const now = new Date().toISOString();
    const t = task({ at: now, pid: 2 ** 30, mode: 'local', heartbeat_file: files.beat, report_file: report }, { client: 'claude', reserved: now, started: now });
    const facts = () => K.findGone({ limits: { silentMin: 20 }, tasks: [t] }, undefined, []);
    fs.writeFileSync(files.beat, JSON.stringify({ pid: 2 ** 30, beatAt: now }));
    expect(facts()).toEqual([]);
    fs.writeFileSync(files.finish, JSON.stringify({ schema: 'ravenseat.run.v1', task_id: 'T', attempt_id: 'a1', done: false, outcome: 'crashed', exit_code: 1, commits: 0 }));
    expect(facts()).toMatchObject([{ id: 'T', attempt: 'a1', sign: 'builder-ended' }]);
  });

  it('a bare error is no end (Codex reconnects): only a start row; turn.failed or a failed agy result is one', () => {
    const events = (client: string, stream: object[]) => TA.launchedRows([launched(client, stream)], []).map((r: Row) => r.event);
    expect(events('codex', CX_FAILED.slice(0, 3))).toEqual(['start']);
    expect(events('codex', CX_FAILED)).toEqual(['start', 'done', 'session']);
    expect(events('antigravity', [AG_REAL[0], { event: 'error', error: { message: 'x' } }])).toEqual(['start']);
    expect(events('antigravity', [AG_REAL[0], { event: 'result', result: { status: 'ERROR' } }])).toEqual(['start', 'done', 'session']);
  });

  it('a fix round that continues the same thread gets rows of its own, under its own label', () => {
    const first = TA.launchedRows([launched('codex', CX_REAL)], []);
    const round = launched('codex', CX_REAL, { id: 'a2', round: 1 });
    expect(TA.launchedRows([round], first).map((r: Row) => [r.event, r.track ?? null])).toEqual([['start', 'T-r1'], ['done', 'T-r1'], ['session', null]]);
  });

  it('no id yet, no file, an unreadable file, an ended attempt or a Claude one: no rows and no throw', () => {
    const none = (t: unknown, o: Row = {}) => expect(TA.launchedRows([t], [], o)).toEqual([]);
    none(launched('codex', []));
    none(task({ at: OLD, output_file: path.join(tmp(), 'nope.jsonl') }));
    none(launched('codex', CX_REAL), {
      readText: () => {
        throw new Error('EPERM');
      },
    });
    none(launched('codex', CX_REAL, { state: 'ended' }));
    none(launched('claude', CX_REAL));
    none(task({ at: OLD, pid: 1 }));
  });
});
