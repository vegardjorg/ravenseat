// =============================================================
// ciWatch.test.ts: the pure parts of the CI watch (lib/ciWatch.js), the optional safety net after a batch push.
//
// Locks: (1) the setup is off by default and on only with push.ciWatch "github"; (2) the run list summary: no runs,
// pending while any run is not completed, done with the red runs; (3) the classification: a failed check vs an
// infrastructure failure (cancelled, timed out, startup failure, a job that never got a runner, billing and runner
// messages in the log); (4) the fix task CI-<sha7> (value 10, class K, by "ci watch", the report file named, the log
// never in the mission); (5) the infra question has a strict id and choices; (6) the log tail is capped and redacted.
// The watch loop itself (gh, the queue, the base health) is in __tests__/queueCiWatch.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
type Run = Record<string, unknown>;
const CW = require('../../../../plugin/scripts/orchestrator/lib/ciWatch.js') as {
  ciWatchSetup: (cfg?: object) => { mode: string; enabled: boolean; intervalSec: number; timeoutMin: number };
  summarize: (runs: Run[]) => { phase: string; red: Run[]; total: number };
  classify: (x: { run: Run; log?: string; jobs?: object[] | null }) => { kind: string; reason: string };
  verdictOf: (items: { kind: string }[]) => string;
  taskId: (sha: string) => string;
  questionId: (sha: string) => string;
  fixTask: (x: object) => Record<string, unknown>;
  earlierSame: (x: { rows: object[]; failures: object[]; sha: string }) => string[];
  infraQuestion: (x: object) => { id: string; question: Record<string, unknown> };
  logTail: (text: string, o?: { bytes?: number; lines?: number }) => string[];
  RED_FILE_ERRORS: number;
  redFileName: (sha: string) => string;
  logDigest: (log: string, jobs?: object[] | null) => { jobs: string[]; tests: string[]; errors: { line: string; count: number }[] };
  redFile: (x: object) => string;
};
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as { validate: (t: object, tasks: object[]) => string[] };

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const run = (over: Run = {}): Run => ({
  databaseId: 11,
  name: 'CI',
  workflowName: 'CI',
  status: 'completed',
  conclusion: 'failure',
  url: 'https://github.com/o/r/actions/runs/11',
  attempt: 1,
  ...over,
});

describe('ciWatch (pure)', () => {
  it('the setup: off by default, github turns it on, anything else is off', () => {
    expect(CW.ciWatchSetup({}).enabled).toBe(false);
    expect(CW.ciWatchSetup({ push: { ciWatch: 'off' } }).mode).toBe('off');
    const on = CW.ciWatchSetup({ push: { ciWatch: 'github', ciWatchIntervalSec: 30, ciWatchTimeoutMin: 20 } });
    expect(on).toMatchObject({ mode: 'github', enabled: true, intervalSec: 30, timeoutMin: 20 });
    expect(CW.ciWatchSetup({ push: { ciWatch: 'gitlab' } }).enabled).toBe(false);
    expect(CW.ciWatchSetup({ push: { ciWatch: 'github', ciWatchIntervalSec: -1 } }).intervalSec).toBe(60);
  });

  it('summarizes the run list: none, pending while one runs, done with the red runs', () => {
    expect(CW.summarize([]).phase).toBe('none');
    expect(CW.summarize([run({ status: 'in_progress', conclusion: '' }), run({ conclusion: 'success' })]).phase).toBe('pending');
    const green = CW.summarize([run({ conclusion: 'success' }), run({ conclusion: 'skipped', databaseId: 12 })]);
    expect(green).toMatchObject({ phase: 'done', red: [], total: 2 });
    const red = CW.summarize([run({ conclusion: 'success' }), run({ databaseId: 12 })]);
    expect(red.phase).toBe('done');
    expect(red.red.map((r) => r.databaseId)).toEqual([12]);
  });

  it('classifies a failed check against an infrastructure failure', () => {
    const check = CW.classify({ run: run(), log: 'test\tRun tests\tFAIL src/a.test.ts\nexpected 1 to be 2', jobs: [{ conclusion: 'failure', steps: [{ conclusion: 'failure' }] }] });
    expect(check.kind).toBe('check');
    expect(CW.classify({ run: run({ conclusion: 'cancelled' }) })).toMatchObject({ kind: 'infra', reason: 'cancelled' });
    expect(CW.classify({ run: run({ conclusion: 'timed_out' }) })).toMatchObject({ kind: 'infra', reason: 'timeout' });
    expect(CW.classify({ run: run({ conclusion: 'startup_failure' }) })).toMatchObject({ kind: 'infra', reason: 'runner' });
    expect(
      CW.classify({ run: run(), log: '', jobs: [{ conclusion: 'failure', steps: [] }] }),
    ).toMatchObject({ kind: 'infra', reason: 'runner' });
    expect(
      CW.classify({ run: run(), log: 'The job was not started because recent account payments have failed or your spending limit needs to be increased.' }),
    ).toMatchObject({ kind: 'infra', reason: 'billing' });
    expect(
      CW.classify({ run: run(), log: 'build\tx\tThe runner has received a shutdown signal.' }),
    ).toMatchObject({ kind: 'infra', reason: 'runner' });
    expect(CW.verdictOf([{ kind: 'infra' }, { kind: 'check' }])).toBe('check');
    expect(CW.verdictOf([{ kind: 'infra' }])).toBe('infra');
  });

  it.each([
    ['a vitest file under src/billing', 'test\tRun tests\t2026-12-15T10:00:00.1234567Z  FAIL  src/billing/total.test.ts > adds'],
    ['a coloured FAIL line, and a passing test with the word cancelled', 'test\tRun tests\t^[[41m FAIL ^[[49m src/a.test.ts > adds\ntest\tRun tests\t ✓ an order that was cancelled'],
    ['an app message about a time-out', 'test\tRun tests\t FAIL  src/a.test.ts\ntest\tRun tests\tSession has timed out'],
    ['pytest', 'test\tRun tests\tFAILED tests/test_billing.py::test_total - assert 1 == 2'],
    ['go test', 'test\tRun tests\t--- FAIL: TestBilling (0.00s)'],
    ['node --test', 'test\tRun tests\t✖ the account is locked after three tries (1.2ms)'],
    ['tap', 'test\tRun tests\tnot ok 3 - the billing total'],
  ])('a failed test is a check, whatever words the log holds: %s', (_, log) => {
    expect(CW.classify({ run: run(), log })).toMatchObject({ kind: 'check' });
    // A conclusion that is infrastructure by itself still decides.
    expect(CW.classify({ run: run({ conclusion: 'cancelled' }), log })).toMatchObject({ kind: 'infra', reason: 'cancelled' });
  });

  it('the same words with no failed test are still infrastructure', () => {
    for (const [log, reason] of [
      ['The job was not started because your account is locked due to a billing issue.', 'billing'],
      ['test\tRun tests\t ✓ src/a.test.ts (3 tests)\ntest\tRun tests\tThe operation was canceled.', 'cancelled'],
      ['test\tRun tests\tThe job has exceeded the maximum execution time of 6h0m0s', 'timeout'],
      ['test\tRun tests\tnot ok 3 - later # TODO\ntest\tRun tests\tThe runner has received a shutdown signal.', 'runner'],
    ])
      expect(CW.classify({ run: run(), log }), log).toMatchObject({ kind: 'infra', reason });
  });

  it('the fix task: CI-<sha7>, value 10, by ci watch, the report file named and no log text', () => {
    expect(CW.taskId(SHA)).toBe('CI-abcdef1');
    const t = CW.fixTask({ sha: SHA, branch: 'develop', runs: [run()], reportFile: '/q/ci-abcdef1.md', project: 'app' });
    expect(t).toMatchObject({ id: 'CI-abcdef1', class: 'K', value: 10, added_by: 'ci watch', project: 'app' });
    expect(String(t.mission)).toContain('/q/ci-abcdef1.md');
    expect(String(t.mission)).toContain(SHA);
    expect(String(t.mission)).not.toContain('expected 1');
    expect(L.validate(t, [])).toEqual([]);
  });

  it('the fix task names the earlier commits with the same failure, and the green gates only when recorded (INSP-REMOVE-1)', () => {
    const f = (name: string, excerpt = '') => ({ name, excerpt });
    const row = (sha: string, ...failures: object[]) => ({ event: 'ciWatch', time: '2026-12-01T10:00:00Z', sha, verdict: 'check', failures });
    const step = f('ci: CI / test / Run tests', 'FAIL src/a.test.ts');
    const pass = f('ci: CI / test / Run tests', '✓ a passing test');
    const rollup = f('ci: CI / ci-ok / Check', 'a job failed');
    const rows = [row('1111111aaaa', step), row('2222222bbbb', step, pass), row('2222222bbbb', step), row('3333333cccc', pass, rollup), row(SHA, step)];
    const earlier = (failures: object[]) => CW.earlierSame({ rows, failures, sha: SHA });
    expect(earlier([step])).toEqual(['2222222bbbb', '1111111aaaa']);
    for (const none of [[pass], [rollup], [f('ci: CI')], [f('ci: CI / test / Run tests', 'FAIL src/b.test.ts')], []]) expect(earlier(none)).toEqual([]);
    const mission = (o: object) => String(CW.fixTask({ sha: SHA, branch: 'develop', runs: [run()], reportFile: '/q/r.md', ...o }).mission);
    expect(mission({ earlier: earlier([step]) })).toContain('failed the same way in 2 earlier commits (2222222, 1111111). Fix the cause, and add or move a check so it is red locally before the push.');
    expect(mission({ earlier: ['1111111aaaa'] })).toContain('in 1 earlier commit (1111111)');
    expect(mission({})).not.toMatch(/failed the same way|local gates were green/);
    expect(mission({ gatesGreen: true })).toContain('The local gates were green on that commit');
  });

  it('the fix task says what the red stops: the push by default, merge too only with push.ciRedBlocksMerge', () => {
    const mission = (o: object) => String(CW.fixTask({ sha: SHA, branch: 'develop', runs: [run()], reportFile: '/q/r.md', ...o }).mission);
    expect(mission({})).toContain('The next push of develop stops until this task is merged or CI is green again; ravenseat merge goes on.');
    expect(mission({})).not.toContain('refuses every other track');
    expect(mission({ blocksMerge: true })).toContain('ravenseat merge refuses every other track until this task is merged');
  });

  it('the infra question: a strict id, a recommendation and choices', () => {
    expect(CW.questionId(SHA)).toBe('ci-abcdef1-infra');
    const q = CW.infraQuestion({ sha: SHA, branch: 'develop', items: [{ run: run({ conclusion: 'cancelled' }), kind: 'infra', reason: 'cancelled' }], reportFile: '/q/r.md' });
    expect(q.id).toBe('ci-abcdef1-infra');
    expect(q.question).toMatchObject({ type: 'question', source: 'ci watch' });
    expect((q.question.choices as string[]).length).toBeGreaterThanOrEqual(2);
    expect(String(q.question.text)).toContain('Nothing was frozen');
  });

  it('the log tail: the last lines only, capped in size, secrets redacted', () => {
    const long = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    const tail = CW.logTail(`${long}\ntoken ghp_${'a'.repeat(40)}\nthe end`, { bytes: 2000, lines: 20 });
    expect(tail.length).toBeLessThanOrEqual(20);
    expect(tail.at(-1)).toBe('the end');
    expect(tail.join('\n')).toContain('[REDACTED');
    expect(tail.join('\n')).not.toContain('ghp_aaaa');
  });

  // GATE-AUTO-CIFILE: the compact failure file of a red watch.
  const STAMP = '2026-12-15T10:00:00.1234567Z';
  const failedLog = [
    `test\tRun tests\t${STAMP}  FAIL  tests/a.test.ts > suite > adds numbers`,
    `test\tRun tests\t${STAMP} AssertionError: expected 1 to be 2`,
    `test\tRun tests\t${STAMP}  FAIL  tests/b.test.ts > reads the file`,
    `test\tRun tests\t${STAMP} Error: ENOENT: no such file x.json`,
    `test\tRun tests\t${STAMP} TypeError: token ghp_${'b'.repeat(40)} is not a function`,
    ...Array.from({ length: 40 }, (_, i) => `test\tRun tests\t${STAMP} Error: distinct failure ${i}`),
  ].join('\n');

  it('a failed log gives the job, the failed test names and the unique error lines', () => {
    const d = CW.logDigest(failedLog);
    expect(d.jobs).toEqual(['test']);
    expect(d.tests).toEqual(['tests/a.test.ts > suite > adds numbers', 'tests/b.test.ts > reads the file']);
    expect(d.errors.map((e) => e.line)).toContain('AssertionError: expected 1 to be 2');
    expect(d.errors.every((e) => !e.line.includes(STAMP))).toBe(true);
    // No log prefix: the failed jobs from gh run view --json jobs name the job.
    expect(CW.logDigest('Error: boom', [{ name: 'lint', conclusion: 'failure' }, { name: 'ok', conclusion: 'success' }]).jobs).toEqual(['lint']);
  });

  it.each([['the two characters ^[, as gh run view --log-failed writes them', '^['], ['the escape character', '\u001b']])(
    'CI-RED-NAMES-1: a coloured log gives the failed test names (%s)',
    (_, esc) => {
      // A FAIL line as vitest wrote it in colour (a red run of 29.12), with the prefix gh puts before it.
      const line = `test (3)\tRun tests\t${STAMP} ^[[41m^[[1m FAIL ^[[22m^[[49m ^[[30m^[[42m unit ^[[49m^[[39m tests/orchestrator/lib/__tests__/planReview.test.ts^[[2m > ^[[22mthe defaults^[[2m > ^[[22madvisory for D+`;
      const name = 'unit tests/orchestrator/lib/__tests__/planReview.test.ts > the defaults > advisory for D+';
      const digest = CW.logDigest(line.replaceAll('^[[', `${esc}[`));
      expect(digest).toMatchObject({ jobs: ['test (3)'], tests: [name] });
      const text = CW.redFile({ sha: SHA, branch: 'main', verdict: 'check', items: [{ run: run(), kind: 'check', reason: 'a check failed', digest }] });
      expect(text).toContain('Failed tests (1)');
      expect(text).toContain(name);
    },
  );

  it('a coloured log with no failed test names none', () => {
    const digest = CW.logDigest(`lint\tRun lint\t${STAMP} ^[[31mError: boom^[[39m`);
    expect(digest.tests).toEqual([]);
    expect(CW.redFile({ sha: SHA, branch: 'main', verdict: 'check', items: [{ run: run(), kind: 'check', reason: 'a check failed', digest }] })).toContain('Failed tests (0): none named in the log');
  });

  it('the failure file: ci-red-<sha7>.md with the job, the tests, at most 20 error lines, the gh command, redacted', () => {
    expect(CW.redFileName(SHA)).toBe('ci-red-abcdef1.md');
    const text = CW.redFile({ sha: SHA, branch: 'main', verdict: 'check', items: [{ run: run(), kind: 'check', reason: 'a check failed', digest: CW.logDigest(failedLog) }] });
    expect(text).toContain(SHA);
    expect(text).toContain('- Job: test');
    expect(text).toContain('tests/a.test.ts > suite > adds numbers');
    expect(text).toContain('gh run view 11 --log-failed');
    expect(text).toContain('AssertionError: expected 1 to be 2');
    const errorLines = text.split('\n').filter((l) => /^ {2}\S/.test(l) && /Error/.test(l));
    expect(errorLines.length).toBe(CW.RED_FILE_ERRORS);
    expect(text).not.toContain('ghp_bbbb');
    expect(text).toContain('[REDACTED');
    expect(text).not.toContain('distinct failure 39');
    expect(text.length).toBeLessThan(4000);
  });

  it('a green run has no red items, so the watch writes no failure file (the CLI writes it only after summary.red)', () => {
    const green = CW.summarize([run({ conclusion: 'success' })]);
    expect(green.red).toEqual([]);
  });
});

describe('CIPROOF-PREPUSH-1: the watch accepts a green batch/ run of the same sha', () => {
  const X = CW as unknown as { preferBatchGreen: (newest: Run[], all: Run[]) => Run[]; WATCH_FIELDS: string; RUN_FIELDS: string };
  const batch = (over: Run = {}) => run({ databaseId: 5, event: 'push', headBranch: 'batch/2026-12-16-1', conclusion: 'success', ...over });
  const main = (over: Run = {}) => run({ databaseId: 9, event: 'push', headBranch: 'main', status: 'in_progress', conclusion: '', ...over });
  it('a main run not done yet is replaced by the green batch/ push run of the same workflow, so the watch is done', () => {
    const all = [batch(), main()];
    const out = X.preferBatchGreen([main()], all);
    expect(out).toEqual([batch()]);
    expect(CW.summarize(out)).toMatchObject({ phase: 'done', red: [] });
    expect(X.WATCH_FIELDS).toBe(`${X.RUN_FIELDS},headBranch`);
  });
  it('never hides a red or cancelled run, and only a green push run on a batch/ branch of the same workflow counts', () => {
    const red = main({ status: 'completed', conclusion: 'failure' });
    expect(X.preferBatchGreen([red], [batch(), red])).toEqual([red]);
    const cancelled = main({ status: 'completed', conclusion: 'cancelled' });
    expect(X.preferBatchGreen([cancelled], [batch(), cancelled])).toEqual([cancelled]);
    for (const other of [batch({ conclusion: 'failure' }), batch({ status: 'in_progress', conclusion: '' }), batch({ event: 'pull_request' }), batch({ headBranch: 'feature' }), batch({ workflowName: 'Lint', name: 'Lint' })])
      expect(X.preferBatchGreen([main()], [other, main()])).toEqual([main()]);
  });
  it('AUD-B2-1 (7d): an older green batch/ run never stands in for a newer failed or running batch/ run of the same sha', () => {
    const older = batch({ databaseId: 1 });
    for (const newer of [batch({ databaseId: 2, conclusion: 'failure' }), batch({ databaseId: 2, status: 'in_progress', conclusion: '' })])
      expect(X.preferBatchGreen([main()], [older, newer, main()])).toEqual([main()]);
    // the newest batch/ run green: it counts, whatever older ones did
    const newest = batch({ databaseId: 3 });
    expect(X.preferBatchGreen([main()], [older, batch({ databaseId: 2, conclusion: 'failure' }), newest, main()])).toEqual([newest]);
  });
});
