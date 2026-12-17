// =============================================================
// fixPlateau.test.ts: the fix-round plateau (lib/fixPlateau.js).
//
// Why: a fix round costs a whole track session. A round that committed nothing (the branch tip did not move), or one
// that ends in exactly the same failure as the round before, is a sign the track is stuck. Then the owner is asked
// before the next round instead of paying for more of the same until the cap. A round whose agent never ran (its
// attempt has no start and end) is no sign of anything and is skipped (RCV-1).
// =============================================================
import path from 'node:path';
import { describe, expect, it } from 'vitest';

type Round = { round: number; reason: string; mode?: string; tip?: string | null; signature?: string | null };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const FP = require('../../../../plugin/scripts/orchestrator/lib/fixPlateau.js') as {
  failureSignature: (x: {
    doneCheck?: { exit?: number | null; timedOut?: boolean; tail?: string[] } | null;
    gateCheck?: { exit?: number | null; tail?: string[] } | null;
    findingsText?: string | null;
  }) => string | null;
  plateauOf: (
    o: { id: string; resumed?: Round[]; attempts?: object[] },
    now: { tip: string | null; signature: string | null; attempts?: object[] },
  ) => { kind: 'tip' | 'failure'; previous: number; questionId: string } | null;
  plateauQuestionId: (id: string, n: number) => string;
  signatureFiles: (signature: string | null) => string[] | null;
  loadRound: (prev: { tip?: string | null; signature?: string | null }, now: { tip: string | null; signature: string | null }) => boolean;
  plateauQuestion: (
    o: { id: string; title?: string },
    p: { kind: string; previous: number; questionId: string },
  ) => Record<string, { type: string; text: string; recommendation: string; if_yes: string; source: string }>;
  plateauOn: (cfg: Record<string, unknown>) => boolean;
  roundRan: (round: number, attempts: object[], id?: string | null, entry?: object | null) => boolean;
  neverRanRound: (o: object, now: { attempts?: object[] }) => number | null;
  restartHint: (id: string, round: number) => string;
  roundFindingsName: (id: string, round: number) => string;
  legacyFindingsName: (id: string, round: number) => string;
  roundFindingsIn: (dir: string, id: string, round: number, exists: (p: string) => boolean) => string | null;
  pickedFindingsLine: (file: string, mtimeMs: number | null, now: number) => string;
};

describe('failureSignature: the same failure gives the same signature, noise does not count', () => {
  it('ignores durations, timestamps and commit shas, but not the failing names or counts', () => {
    const a = FP.failureSignature({ gateCheck: { exit: 1, tail: ['FAIL lib/x.test.ts > adds', 'Duration 4.21s', 'Start at 21:41:30'] } });
    const b = FP.failureSignature({ gateCheck: { exit: 1, tail: ['FAIL lib/x.test.ts > adds', 'Duration 9.80s', 'Start at 08:02:11'] } });
    expect(a).toBeTruthy();
    expect(a).toBe(b);
    expect(FP.failureSignature({ gateCheck: { exit: 1, tail: ['FAIL lib/y.test.ts > adds'] } })).not.toBe(a);
    expect(
      FP.failureSignature({ gateCheck: { exit: 1, tail: ['at abc1234def (commit 9f8e7d6c5b4a)'] } }),
    ).toBe(FP.failureSignature({ gateCheck: { exit: 1, tail: ['at abc1234def (commit 0123456789ab)'] } }));
    expect(FP.failureSignature({ gateCheck: { exit: 1, tail: ['2 failed'] } })).not.toBe(
      FP.failureSignature({ gateCheck: { exit: 1, tail: ['1 failed'] } }),
    );
  });

  it('keeps the kinds apart and gives null without any failure', () => {
    const tail = ['same text'];
    expect(FP.failureSignature({ doneCheck: { exit: 1, tail } })).not.toBe(FP.failureSignature({ gateCheck: { exit: 1, tail } }));
    expect(FP.failureSignature({ doneCheck: { exit: 1, tail } })).not.toBe(FP.failureSignature({ doneCheck: { exit: 2, tail } }));
    expect(FP.failureSignature({ findingsText: 'HIGH: x' })).toBeTruthy();
    expect(FP.failureSignature({})).toBeNull();
  });
});

describe('plateauOf: compares with the previous fix round', () => {
  // Each round's agent started (PLATEAU-NOAGENT-1: a round counts only with a recorded agent start).
  const rounds = (...r: Round[]) => ({
    id: 'A',
    resumed: r,
    attempts: r.map((x) => ({ round: x.round, state: 'ended', started: '2026-12-09T12:00:00Z', ended: '2026-12-09T12:30:00Z' })),
  });

  it('the tip did not move since the previous fix round started', () => {
    const p = FP.plateauOf(rounds({ round: 1, reason: 'fix', tip: 'aaa', signature: 's1' }), { tip: 'aaa', signature: 's2' });
    expect(p).toEqual({ kind: 'tip', previous: 1, questionId: 'A.plateau1' });
  });

  it('the same failure as before the previous fix round', () => {
    const p = FP.plateauOf(rounds({ round: 1, reason: 'fix', tip: 'aaa', signature: 's1' }), { tip: 'bbb', signature: 's1' });
    expect(p).toEqual({ kind: 'failure', previous: 1, questionId: 'A.plateau1' });
  });

  it('no plateau: progress, the first fix round, context rounds or old rounds without the fields', () => {
    expect(FP.plateauOf(rounds({ round: 1, reason: 'fix', tip: 'aaa', signature: 's1' }), { tip: 'bbb', signature: 's2' })).toBeNull();
    expect(FP.plateauOf(rounds(), { tip: 'aaa', signature: 's1' })).toBeNull();
    expect(FP.plateauOf(rounds({ round: 1, reason: 'context', tip: 'aaa', signature: 's1' }), { tip: 'aaa', signature: 's1' })).toBeNull();
    expect(FP.plateauOf(rounds({ round: 1, reason: 'fix' }), { tip: 'aaa', signature: 's1' })).toBeNull();
    // An unknown signature now never matches.
    expect(FP.plateauOf(rounds({ round: 1, reason: 'fix', tip: 'aaa', signature: null }), { tip: 'bbb', signature: null })).toBeNull();
  });

  it('compares with the LAST fix round, and numbers the question by the fix rounds used', () => {
    const o = rounds(
      { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' },
      { round: 2, reason: 'context', tip: 'bbb', signature: null },
      { round: 3, reason: 'fix', tip: 'ccc', signature: 's3' },
    );
    expect(FP.plateauOf(o, { tip: 'ddd', signature: 's1' })).toBeNull();
    expect(FP.plateauOf(o, { tip: 'ccc', signature: 'x' })).toEqual({ kind: 'tip', previous: 3, questionId: 'A.plateau2' });
  });
});

describe('plateauOf: only rounds whose agent ran (RCV-1, root cause R2 of 09.12)', () => {
  // 09.12 (S8): receive wrote a fix round on a gate that only timed out; no agent ever ran it, so the tip did not move,
  // and the plateau read that as "committed nothing" and asked the owner.
  type Attempt = { round: number; state: string; started?: string; ended?: string; artifacts?: { report: string } };
  const withAttempts = (attempts: Attempt[], ...r: Round[]) => ({ id: 'A', resumed: r, attempts });
  const ran = (round: number): Attempt => ({ round, state: 'ended', started: '2026-12-09T12:00:00Z', ended: '2026-12-09T12:30:00Z' });
  const neverRan = (round: number): Attempt => ({ round, state: 'ended', ended: '2026-12-09T12:30:00Z' });

  it('a round whose attempt never started is no plateau, by tip or by failure', () => {
    const o = withAttempts([ran(0), neverRan(1)], { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' });
    expect(FP.plateauOf(o, { tip: 'aaa', signature: 's1' })).toBeNull();
  });

  it('a round whose attempt is only reserved (never started, never ended) is no plateau either', () => {
    const o = withAttempts([ran(0), { round: 1, state: 'reserved' }], { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' });
    expect(FP.plateauOf(o, { tip: 'aaa', signature: 's1' })).toBeNull();
  });

  it('a round whose agent started and ended still counts', () => {
    const o = withAttempts([ran(0), ran(1)], { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' });
    expect(FP.plateauOf(o, { tip: 'aaa', signature: 's2' })).toEqual({ kind: 'tip', previous: 1, questionId: 'A.plateau1' });
  });

  // PLATEAU-NOAGENT-1 (CLEANUP-1, 13.12): round 1 had no attempt at all and the queue still asked the owner.
  it('a round with no recorded agent start raises no plateau question (acceptance 1)', () => {
    const o = withAttempts([ran(0)], { round: 1, reason: 'fix', mode: 'new', tip: 'aaa', signature: 's1' });
    expect(FP.plateauOf(o, { tip: 'aaa', signature: 's1' })).toBeNull();
    expect(FP.plateauOf({ id: 'A', resumed: [{ round: 1, reason: 'fix', tip: 'aaa', signature: 's1' }] }, { tip: 'aaa', signature: 's1' })).toBeNull();
    expect(FP.neverRanRound(o, {})).toBe(1);
    expect(FP.restartHint('A', 1)).toMatch(/fix round 1 of A has no recorded agent start.*no plateau question/);
  });

  it('a round with an agent start and 0 commits still asks (acceptance 2)', () => {
    const started = { round: 1, state: 'running', started: '2026-12-09T12:00:00Z' };
    const o = withAttempts([ran(0), started], { round: 1, reason: 'fix', mode: 'new', tip: 'aaa', signature: 's1' });
    expect(FP.plateauOf(o, { tip: 'aaa', signature: 's2' })).toEqual({ kind: 'tip', previous: 1, questionId: 'A.plateau1' });
    expect(FP.neverRanRound(o, {})).toBeNull();
  });

  it('a continued round counts when the agent it continued recorded a start, not otherwise', () => {
    const first = { ...ran(0), session_id: 'agent-1' };
    const o = withAttempts([first], { round: 1, reason: 'fix', mode: 'continue', agent: 'agent-1', tip: 'aaa', signature: 's1' } as Round);
    expect(FP.plateauOf(o, { tip: 'aaa', signature: 's2' })?.kind).toBe('tip');
    const other = withAttempts([first], { round: 1, reason: 'fix', mode: 'continue', agent: 'agent-9', tip: 'aaa', signature: 's1' } as Round);
    expect(FP.plateauOf(other, { tip: 'aaa', signature: 's2' })).toBeNull();
  });

  // AUD-B3-6 (FR-137, LOCK-GUARD-1 17.12): round 2 continued round 1's agent two minutes after it had ended, and no
  // agent ran it; the old start still counted it, and the owner was asked "fix round 2 committed nothing".
  it('a continued round whose agent had ended before the round was written did not run', () => {
    const first = { round: 1, state: 'ended', started: '2026-12-17T10:00:17Z', ended: '2026-12-17T10:18:16Z', session_id: 'a47' };
    const r2 = { round: 2, reason: 'fix', mode: 'continue', agent: 'a47', time: '2026-12-17T10:20:06Z', tip: 'aaa', signature: 'gate:1:x' } as Round;
    const o = withAttempts([first], r2);
    expect(FP.plateauOf(o, { tip: 'aaa', signature: 'gate:1:x' })).toBeNull();
    expect(FP.neverRanRound(o, {})).toBe(2);
    // The agent ended after the round was written (it ran the continuation): the round counts.
    const ranOn = withAttempts([{ ...first, ended: '2026-12-17T10:40:00Z' }], r2);
    expect(FP.plateauOf(ranOn, { tip: 'aaa', signature: 'gate:1:x' })?.kind).toBe('tip');
    // Still running (no end yet): counts.
    const running = withAttempts([{ ...first, ended: undefined, state: 'running' }], r2);
    expect(FP.plateauOf(running, { tip: 'aaa', signature: 'gate:1:x' })?.kind).toBe('tip');
  });

  it('skips the never-run round and compares with the last round that ran', () => {
    const o = withAttempts(
      [ran(0), ran(1), neverRan(2)],
      { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' },
      { round: 2, reason: 'fix', tip: 'bbb', signature: 's2' },
    );
    expect(FP.plateauOf(o, { tip: 'bbb', signature: 's9' })).toBeNull();
    expect(FP.plateauOf(o, { tip: 'bbb', signature: 's1' })).toEqual({ kind: 'failure', previous: 1, questionId: 'A.plateau2' });
  });

  it('the attempts can be passed in (the caller derives them from the time log first)', () => {
    const o = withAttempts([ran(0), { round: 1, state: 'reserved' }], { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' });
    expect(FP.plateauOf(o, { tip: 'aaa', signature: 's1', attempts: [ran(0), ran(1)] })?.kind).toBe('tip');
  });

  // Fix round 1 (L2): without time log rows (the hook missing, a row with no label) no attempt gets `started`.
  it('no start row, but receive read the round\'s own report: the round ran and counts', () => {
    const reported = (round: number, report: string) => ({ ...neverRan(round), artifacts: { report } });
    const own = withAttempts([ran(0), reported(1, 'C:\\tmp\\scratch\\A-r1\\track-result.md')], { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' });
    expect(FP.plateauOf(own, { tip: 'aaa', signature: 's2' })?.kind).toBe('tip');
    const slash = withAttempts([ran(0), reported(1, '/tmp/scratch/A-r1/track-result.md')], { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' });
    expect(FP.plateauOf(slash, { tip: 'aaa', signature: 's1' })?.kind).toBe('tip');
    // An older round's report (the never-run round wrote none, so receive read round 0's) or another task's: not proof.
    for (const report of ['/tmp/scratch/A/track-result.md', '/tmp/scratch/A-r2/track-result.md', '/tmp/scratch/B-r1/track-result.md', 'A-r1'])
      expect(FP.plateauOf(withAttempts([ran(0), reported(1, report)], { round: 1, reason: 'fix', tip: 'aaa', signature: 's1' }), { tip: 'aaa', signature: 's1' }), report).toBeNull();
  });

  it('roundRan on its own: a start and an end, or the round\'s own report', () => {
    expect(FP.roundRan(1, [neverRan(1)], 'A')).toBe(false);
    expect(FP.roundRan(1, [ran(1)], 'A')).toBe(true);
    expect(FP.roundRan(1, [{ ...neverRan(1), artifacts: { report: '/s/A-r1/track-result.md' } }], 'A')).toBe(true);
    // Without the task id the report cannot be placed: only a start and an end count.
    expect(FP.roundRan(1, [{ ...neverRan(1), artifacts: { report: '/s/A-r1/track-result.md' } }])).toBe(false);
    // No attempt of the round: no recorded start, so it did not run (PLATEAU-NOAGENT-1).
    expect(FP.roundRan(3, [ran(1)], 'A')).toBe(false);
    // A start without an end (the stop row missed) is a recorded start.
    expect(FP.roundRan(1, [{ round: 1, state: 'running', started: '2026-12-09T12:00:00Z' }], 'A')).toBe(true);
  });
});

// FIXUSER-5 (FR-112): under load one commit failed on one test file, then on another, each passing alone. The round
// committed nothing (nothing was wrong), so the unmoved tip read as stuck and the owner was asked.
describe('plateauOf: a load red is never a plateau (FR-112)', () => {
  const red = (file: string, exit = 1) => ({
    exit,
    tail: [` ❯ ${file} (1 test | 1 failed) 4ms`, ` FAIL  ${file} > adds`, ' Test Files  1 failed | 3 passed (4)'],
  });
  const sig = (file: string) => FP.failureSignature({ gateCheck: red(file) }) as string;
  const ran = { round: 1, state: 'ended', started: '2026-12-09T12:00:00Z', ended: '2026-12-09T12:30:00Z' };
  const task = (signature: string, tip = 'aaa') => ({ id: 'A', resumed: [{ round: 1, reason: 'fix', tip, signature }], attempts: [ran] });

  it('the signature carries the failing test files when the output accounts for them', () => {
    expect(FP.signatureFiles(sig('lib/a.test.ts'))).toEqual(['lib/a.test.ts']);
    expect(FP.signatureFiles(FP.failureSignature({ gateCheck: { exit: 1, tail: ['FAIL lib/x.test.ts > adds'] } }))).toBeNull();
    expect(FP.signatureFiles(null)).toBeNull();
  });

  it('the same commit red on other test files: no plateau, by tip or by failure', () => {
    expect(FP.plateauOf(task(sig('lib/a.test.ts')), { tip: 'aaa', signature: sig('lib/b.test.ts') })).toBeNull();
    expect(FP.loadRound({ tip: 'aaa', signature: sig('lib/a.test.ts') }, { tip: 'aaa', signature: sig('lib/b.test.ts') })).toBe(true);
  });

  it('the same file red twice on the same commit stays a plateau (a code red)', () => {
    expect(FP.plateauOf(task(sig('lib/a.test.ts')), { tip: 'aaa', signature: sig('lib/a.test.ts') })?.kind).toBe('tip');
  });

  it('another commit, or unknown files on one side: the old rules', () => {
    // Another commit with the same failure is still the failure plateau.
    expect(FP.plateauOf(task(sig('lib/a.test.ts')), { tip: 'bbb', signature: sig('lib/a.test.ts') })?.kind).toBe('failure');
    expect(FP.plateauOf(task('gate:1:abc'), { tip: 'aaa', signature: sig('lib/b.test.ts') })?.kind).toBe('tip');
  });
});

describe('the round findings file: one name written, the old one still read (acceptance 3)', () => {
  const dir = '/s';
  const join = (n: string) => path.join(dir, n);
  it('writes findings-<id>-r<N>.md and reads <id>-findings-r<N>.md when only that exists', () => {
    expect(FP.roundFindingsName('A', 2)).toBe('findings-A-r2.md');
    expect(FP.legacyFindingsName('A', 2)).toBe('A-findings-r2.md');
    const both = new Set([join('findings-A-r2.md'), join('A-findings-r2.md')]);
    expect(FP.roundFindingsIn(dir, 'A', 2, (p: string) => both.has(p))).toBe(join('findings-A-r2.md'));
    const old = new Set([join('A-findings-r2.md')]);
    expect(FP.roundFindingsIn(dir, 'A', 2, (p: string) => old.has(p))).toBe(join('A-findings-r2.md'));
    expect(FP.roundFindingsIn(dir, 'A', 2, () => false)).toBeNull();
    expect(FP.roundFindingsIn(dir, 'A', 0, () => true)).toBeNull();
  });

  // KS-S7 light review L1: a file read without --findings-file may be left from an earlier failed attempt, so resume says
  // which file it took and how old it is.
  it('pickedFindingsLine names the chosen file and its age', () => {
    const now = Date.parse('2026-12-16T12:00:00.000Z');
    const line = FP.pickedFindingsLine(join('findings-A-r2.md'), now - 3 * 3600_000 - 5 * 60_000, now);
    expect(line).toContain(join('findings-A-r2.md'));
    expect(line).toMatch(/written 3 h 5 min ago/);
    expect(line).toMatch(/--findings-file/);
    expect(FP.pickedFindingsLine(join('x.md'), now - 20_000, now)).toMatch(/written under a minute ago/);
    expect(FP.pickedFindingsLine(join('x.md'), now - 50 * 3600_000, now)).toMatch(/written 2 d 2 h ago/);
    // An unknown time says so, never a made-up age.
    expect(FP.pickedFindingsLine(join('x.md'), null, now)).toMatch(/age unknown/);
  });
});

describe('the owner question', () => {
  it('says what was seen and how to answer, within the 40-character id rule', () => {
    const q = FP.plateauQuestion({ id: 'A', title: 'Task A' }, { kind: 'tip', previous: 1, questionId: 'A.plateau1' });
    const x = q['A.plateau1'];
    expect(x.type).toBe('question');
    expect(x.text).toMatch(/no new commits/);
    expect(x.recommendation).toBe('Another fix round');
    expect(x.if_yes).toContain('ravenseat resolve A.plateau1 --choice 1 --answer');
    const f = FP.plateauQuestion({ id: 'A' }, { kind: 'failure', previous: 2, questionId: 'A.plateau2' })['A.plateau2'];
    expect(f.text).toMatch(/same failure/);
    expect(FP.plateauQuestionId('X'.repeat(60), 3)).toHaveLength(40);
  });

  it('is on by default and off with fixPlateau: false', () => {
    expect(FP.plateauOn({})).toBe(true);
    expect(FP.plateauOn({ fixPlateau: false })).toBe(false);
  });
});
