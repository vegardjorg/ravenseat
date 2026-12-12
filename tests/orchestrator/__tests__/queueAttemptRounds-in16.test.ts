// =============================================================
// queueAttemptRounds-in16.test.ts: IN-16 (the agent died with the app, a detached worktree at receive) and RES-CAUSE-1,
// split from queueAttemptRounds.test.ts (TEST-SPLIT-1).
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  RESULT,
  SCRIPTS,
  project,
  registerTempCleanup,
  task,
} from './helpers/queueAttemptProject';

registerTempCleanup();

describe('the agent died with the app (IN-16)', () => {
  const OLD = Date.now() - 3 * 3_600_000;
  const OLD_ISO = new Date(OLD).toISOString();
  /** A running attempt whose agent wrote its last row and transcript line three hours ago, in a worktree of its own. */
  function died(p: ReturnType<typeof project>, sign: 'end' | 'cursor' | 'none') {
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.patch('A', (o) => {
      o.attempts![0].reserved = new Date(OLD - 60_000).toISOString();
      o.started = new Date(OLD - 60_000).toISOString();
    });
    const t = p.transcript('agent1', 'A');
    fs.utimesSync(t, OLD / 1000, OLD / 1000);
    const rows = [{ time: OLD_ISO, wave: 'queue', track: 'A', event: 'start', agent_id: 'agent1', agent_type: 'track' }];
    if (sign === 'end') rows.push({ time: new Date(OLD + 60_000).toISOString(), event: 'session', session_id: 'session', trigger: 'end' } as never);
    fs.appendFileSync(p.timeLog, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    if (sign === 'cursor')
      fs.writeFileSync(
        path.join(p.folder, 'orchestrator.json'),
        JSON.stringify({ session: 'new', updated: new Date().toISOString(), event: 'pulse', session_id: 'other', session_id_time: Date.now() - 60_000 }),
      );
    return wt;
  }
  const takeover = (p: ReturnType<typeof project>) =>
    spawnSync(process.execPath, [path.join(SCRIPTS, 'queue-takeover.mjs')], { encoding: 'utf8', env: p.env, cwd: p.folder }).stdout;

  it('pulse-check and takeover say GONE, one line with the command, when its session ended', () => {
    const p = project([task('A')]);
    died(p, 'end');
    const r = p.run(['pulse-check']);
    expect(r.out).toMatch(/^GONE A: attempt a1's agent agent1 has written nothing for .+ and its session ended/m);
    expect(r.out).toContain('Next: ravenseat resume A --reason context');
    // GONE replaces the task's SILENT line.
    expect(r.out).not.toMatch(/^SILENT A:/m);
    expect(takeover(p)).toMatch(/GONE A: .*its session ended.*resume A --reason context/);
    // Read only: the attempt is still running.
    expect(p.find('A').attempts![0].state).not.toBe('ended');
  });

  it('and when a new session took over the queue after the agent went quiet', () => {
    const p = project([task('A')]);
    died(p, 'cursor');
    expect(p.run(['pulse-check']).out).toMatch(/^GONE A: .*a new session took over the queue/m);
  });

  it('still working (a fresh transcript write) or no sign the session is over: no GONE line', () => {
    const p = project([task('A')]);
    died(p, 'end');
    const t = path.join(p.folder, 'transcripts', 'session', 'subagents', 'agent-agent1.jsonl');
    fs.utimesSync(t, new Date(), new Date());
    expect(p.run(['pulse-check']).out).not.toMatch(/GONE/);
    const q = project([task('A')]);
    died(q, 'none');
    expect(q.run(['pulse-check']).out).not.toMatch(/GONE/);
    expect(takeover(q)).not.toMatch(/GONE/);
  });

  /** The identity the WIP commit is made with (the test machine may have none). */
  const identity = (p: ReturnType<typeof project>) =>
    Object.assign(p.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });

  it('resume of a dead attempt with uncommitted work: ends it and saves the work as one WIP commit (pathspec, no ignored file)', () => {
    const p = project([task('A')]);
    identity(p);
    const wt = died(p, 'end');
    const tip = p.g(['rev-parse', 'queue/A']);
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    fs.mkdirSync(path.join(wt, 'src'));
    fs.writeFileSync(path.join(wt, 'src', 'new file.ts'), 'export {};\n');
    fs.appendFileSync(path.join(p.repo, '.git', 'info', 'exclude'), 'ignored.log\n');
    fs.writeFileSync(path.join(wt, 'ignored.log'), 'noise\n');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/A: attempt a1's agent is gone \(its session ended\): ended it/);
    expect(r.out).toMatch(/Saved 2 uncommitted file\(s\) in .+ as one WIP commit on queue\/A/);
    expect(p.g(['rev-parse', 'queue/A~1'])).toBe(tip);
    expect(p.g(['log', '-1', '--format=%s', 'queue/A'])).toMatch(/^wip: A/);
    expect(p.g(['show', '--name-only', '--format=', 'queue/A']).split('\n').sort()).toEqual(['A.txt', 'src/new file.ts']);
    expect(fs.existsSync(path.join(wt, 'ignored.log'))).toBe(true);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.outcome ?? null])).toEqual([
      ['a1', 'ended', 'interrupted'],
      ['a2', 'reserved', null],
    ]);
  });

  it('resume of a dead attempt with nothing uncommitted: ends it, no commit', () => {
    const p = project([task('A')]);
    identity(p);
    died(p, 'cursor');
    const tip = p.g(['rev-parse', 'queue/A']);
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/ended it/);
    expect(r.out).not.toMatch(/Saved \d+ uncommitted/);
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
    expect(p.find('A').attempts![0]).toMatchObject({ state: 'ended', outcome: 'interrupted' });
  });

  it('resume.saveUncommitted false: the dead attempt is ended, the work stays in the worktree with the warning', () => {
    const p = project([task('A')], { resume: { saveUncommitted: false } });
    identity(p);
    const wt = died(p, 'end');
    const tip = p.g(['rev-parse', 'queue/A']);
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
    expect(r.out).toMatch(/uncommitted change\(s\) the old agent left/);
  });

  it('resume of a live attempt is still refused, and nothing is committed', () => {
    const p = project([task('A')]);
    identity(p);
    const wt = died(p, 'end');
    fs.utimesSync(path.join(p.folder, 'transcripts', 'session', 'subagents', 'agent-agent1.jsonl'), new Date(), new Date());
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    const tip = p.g(['rev-parse', 'queue/A']);
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/a1 is running/);
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
  });

  it('no transcript known: says nothing', () => {
    const p = project([task('A')]);
    died(p, 'end');
    fs.rmSync(path.join(p.folder, 'transcripts'), { recursive: true, force: true });
    // The attempt was synced to running already when the row was read with the transcript: keep it running in the file.
    p.patch('A', (o) => {
      Object.assign(o.attempts![0], { state: 'running', session_id: 'agent1', started: OLD_ISO });
    });
    expect(p.run(['pulse-check']).out).not.toMatch(/GONE/);
  });
  it('receive: commits without track-result.md is a missing report, not an unfinished track, and names uncommitted files', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    fs.writeFileSync(path.join(wt, 'left behind.ts'), 'x\n');
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/^REPORT MISSING: A has 1 commit\(s\) on queue\/A; only track-result\.md is missing/m);
    expect(r.out).toMatch(/ask the agent for its report, or write it from the commits \(git log main\.\.queue\/A\)/);
    expect(r.out).toMatch(/not ravenseat resume A --reason context/);
    expect(r.out).toMatch(/^UNCOMMITTED in .*wt-A: left behind\.ts/m);
  });

  it('receive: a PARTIAL report is unfinished (no REPORT MISSING line) and still names uncommitted files', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.report('A', RESULT('A', 'PARTIAL'));
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/REPORT MISSING/);
    expect(r.out).toMatch(/delivered PARTIAL/);
    expect(r.out).toMatch(/next: ravenseat resume A --reason context/);
    expect(r.out).toMatch(/^UNCOMMITTED in .*wt-A: A\.txt/m);
  });

  // FL-9 #4 (IN-16 leftover): PARTIAL given without track-result.md on a branch with commits (the app closed, the
  // orchestrator passed the status) may only lack the report: the advice matches REPORT MISSING, not resume.
  it('receive: PARTIAL without track-result.md on a branch with commits says to get the report, not resume', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const r = p.run(['receive', 'A', '--result', RESULT('A', 'PARTIAL')]);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/delivered PARTIAL/);
    expect(r.out).toMatch(/ask the agent for its report, or write it from the commits \(git log main\.\.queue\/A\)/);
    expect(r.out).not.toMatch(/next: ravenseat resume A --reason context/);
    expect(r.out).toMatch(/ravenseat resume A --reason context only when work is left/);
  });
});

describe('receive: a worktree detached at the branch tip (IN-16)', () => {
  const GREEN = { gates: { quick: ['node -e "process.exit(0)"'] } };

  it('no worktree has the branch, one is detached at exactly its tip: receive uses it and says so in one line', () => {
    const p = project([task('A')], GREEN);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.g(['checkout', '-q', '--detach'], wt);
    p.report('A', RESULT('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error + r.out).toBe(0);
    const told = r.out.split(/\r?\n/).filter((l) => /whose HEAD is detached at its tip/.test(l));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^No worktree has queue\/A checked out; using .*wt-A/);
    expect(p.find('A').gate_check).toMatchObject({ ok: true });
  });

  it('detached at another commit: that worktree is not used; receive adds one for the branch (FR-29)', () => {
    const p = project([task('A')], GREEN);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.g(['checkout', '-q', '--detach', 'main'], wt);
    p.report('A', RESULT('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toMatch(/No worktree held queue\/A/);
    expect(r.out).not.toMatch(/whose HEAD is detached/);
  });
});

// RES-CAUSE-1: every extra round records its cause, the findings' severity counts, and the round before it gets its
// agent and cost (lib/roundCause.js). reason=context alone said nothing: 14 of 15 such rounds were ownership stops.
describe('RES-CAUSE-1: the cause of every extra round', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RC = require('../../../plugin/scripts/orchestrator/lib/roundCause.js') as {
    CAUSES: string[];
    severityCounts: (t: string | null) => { H: number; M: number; L: number } | null;
    inferCause: (x: Record<string, unknown>) => { cause: string; why: string };
    roundCost: (x: Record<string, unknown>) => { agent: string; usd: number } | null;
    causeSummary: (tasks: object[]) => { cause: string; rounds: number; tasks: number; usd: number; unpriced: number; H: number; M: number; L: number }[];
    causeLines: (s: object[]) => string[];
  };
  const running = () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    return p;
  };

  it('counts the severities of a findings file in its usual forms', () => {
    const text = ['# Findings', 'H1 a.js:1: bad', '- M1 b.js:2: x', '**M2** c.js:3', '[L] d', 'HIGH: e', 'Merge notes are not findings', 'Mostly fine'].join('\n');
    expect(RC.severityCounts(text)).toEqual({ H: 2, M: 2, L: 1 });
    expect(RC.severityCounts('')).toBeNull();
  });

  it('a fix round: HIGH before MEDIUM before a red check; a time-out is gate-infra', () => {
    expect(RC.inferCause({ reason: 'fix', severity: { H: 1, M: 3, L: 0 } }).cause).toBe('review-H');
    expect(RC.inferCause({ reason: 'fix', severity: { H: 0, M: 1, L: 2 } }).cause).toBe('review-M');
    expect(RC.inferCause({ reason: 'fix', doneCheck: { exit: 1, tail: ['expected 2 got 3'] } }).cause).toBe('gate-red');
    expect(RC.inferCause({ reason: 'fix', doneCheck: { exit: null, timedOut: true, tail: [] } }).cause).toBe('gate-infra');
    expect(RC.inferCause({ reason: 'fix', gateCheck: { exit: 1, tail: ['Error: spawn npx ENOENT'] } }).cause).toBe('gate-infra');
    expect(RC.inferCause({ reason: 'fix' }).cause).toBe('unclear');
  });

  it('a continuation is context only when a compaction or a turn limit ended the track', () => {
    expect(RC.inferCause({ reason: 'context', handoverText: 'Context cap reached at about 300k; remaining: tests' }).cause).toBe('context');
    expect(RC.inferCause({ reason: 'context', reportText: 'PARTIAL: needs lib/x.js, not owned; please --add-files it' }).cause).toBe('ownership');
    expect(RC.inferCause({ reason: 'context', reportText: 'RESULT status=PARTIAL', answer: 'Call it halv2' }).cause).toBe('unclear');
    expect(RC.inferCause({ reason: 'context', reportText: 'RESULT status=PARTIAL' }).cause).toBe('unclear');
  });

  it('the cost of a continued round is its agent since the round began; a new-agent round is the round agents in full', () => {
    const cost: Record<string, [string, number][]> = {
      ag1: [['2026-12-10T10:00:00Z', 2], ['2026-12-10T12:00:00Z', 5]],
      ag2: [['2026-12-10T12:00:00Z', 1.5]],
      ag3: [['2026-12-10T12:00:00Z', 0.25]],
    };
    const costBefore = (_rows: object[], agent: string, time: string) => {
      const seen = (cost[agent] ?? []).filter(([t]) => Date.parse(t) <= Date.parse(time));
      return seen.length ? seen[seen.length - 1][1] : null;
    };
    const now = '2026-12-10T13:00:00Z';
    expect(RC.roundCost({ entry: { round: 1, mode: 'continue', agent: 'ag1', time: '2026-12-10T11:00:00Z' }, taskId: 'A', rows: [], now, costBefore })).toEqual({ agent: 'ag1', usd: 3 });
    const rows = [{ track: 'A-r2', agent_id: 'ag2' }, { track: 'A-r2', agent_id: 'ag3' }, { track: 'A', agent_id: 'ag1' }];
    expect(RC.roundCost({ entry: { round: 2, mode: 'new' }, taskId: 'A', rows, now, costBefore })).toEqual({ agent: 'ag2,ag3', usd: 1.75 });
    expect(RC.roundCost({ entry: { round: 3 }, taskId: 'A', rows, now, costBefore })).toBeNull();
  });

  it('the summary counts rounds, tasks, cost and severities by cause; old entries are unrecorded', () => {
    const s = RC.causeSummary([
      { id: 'A', resumed: [{ round: 1, cause: 'review-H', severity: { H: 1, M: 2, L: 0 }, usd: 1.2 }, { round: 2, cause: 'ownership' }] },
      { id: 'B', resumed: [{ round: 1, cause: 'review-H', severity: { H: 2, M: 0, L: 1 }, usd: 0.8 }, { round: 2, reason: 'context' }] },
    ]);
    expect(s.map((x) => x.cause)).toEqual(['review-H', 'ownership', 'unrecorded']);
    expect(s[0]).toMatchObject({ rounds: 2, tasks: 2, usd: 2, unpriced: 0, H: 3, M: 2, L: 1 });
    expect(s[1]).toMatchObject({ rounds: 1, unpriced: 1 });
    expect(RC.causeLines(s)[1]).toContain('review-H');
    expect(RC.causeLines([])).toEqual(['Extra rounds by cause: none recorded.']);
  });

  it('resume --reason context after an ownership PARTIAL records cause ownership and says it is not a context stop', () => {
    const p = running();
    p.report('A', 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=0 edge=-\n\nNeeds lib/x.js, which the track does not own (--add-files).');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').resumed[0]).toMatchObject({ reason: 'context', cause: 'ownership' });
    expect(r.out).toContain('Round cause: ownership');
    expect(r.out).toContain('Not a context stop');
  });

  it('resume --reason fix with findings records review-H and the severity counts', () => {
    const p = running();
    const f = path.join(p.scratch, 'findings-in.md');
    fs.mkdirSync(p.scratch, { recursive: true });
    fs.writeFileSync(f, 'H1 a.js:1: the check is missing\nM1 b.js:2: no test\nL1 c.js:3: a typo\n');
    const r = p.run(['resume', 'A', '--reason', 'fix', '--findings-file', f, '--from', 'reviewer']);
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.find('A').resumed.at(-1)).toMatchObject({ reason: 'fix', cause: 'review-H', severity: { H: 1, M: 1, L: 1 } });
  });

  it('--cause sets the cause, and an unknown cause stops before any round is made', () => {
    const p = running();
    const bad = p.run(['resume', 'A', '--reason', 'context', '--cause', 'tired']);
    expect(bad.code).not.toBe(0);
    expect(bad.out + bad.error).toContain('--cause takes one of');
    expect(p.find('A').resumed).toBeUndefined();
    const ok = p.run(['resume', 'A', '--reason', 'context', '--cause', 'context']);
    expect(ok.code, ok.error).toBe(0);
    expect(p.find('A').resumed[0].cause).toBe('context');
    expect(ok.out).not.toContain('Not a context stop');
  });

  it('a red quick gate at receive gives a gate-red fix round', () => {
    const p = project([task('A')], { gates: { quick: ['node -e "process.exit(3)"'] } });
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    p.run(['receive', 'A']);
    p.run(['resume', 'A', '--reason', 'fix']);
    expect(p.find('A').resumed.at(-1).cause).toBe('gate-red');
  });
});
