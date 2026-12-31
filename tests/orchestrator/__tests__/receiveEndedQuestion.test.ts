// =============================================================
// receiveEndedQuestion.test.ts: TRACK-ENDQ-1, end to end. A track that ends with no commits and only registered owner
// questions leaves running for waiting on the owner (receive), resolving the question frees it for fill, and pulse-check
// names a running task whose attempts all ended with nothing to receive.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, registerTempCleanup, RESULT, task } from './helpers/queueAttemptProject';

registerTempCleanup();

const asks = (id: string, qid: string) =>
  [
    `RESULT status=PARTIAL branch=queue/${id} commits=0 migr=- gates=- probe=- ownerQuestions=1 edge=-`,
    '',
    '## Owner questions',
    '',
    `- ${qid}: the mission needs .claude/settings.json, which the task does not own. Add it? Recommended: yes.`,
  ].join('\n');

/** A running task with an empty branch and one question its track registered (what `ravenseat question` leaves). */
function endedWithQuestion() {
  const p = project([task('A')]);
  p.run(['start', 'A']);
  if (!p.g(['branch', '--list', 'queue/A'])) p.g(['branch', 'queue/A']);
  const q = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  q.question = {
    'Q-A1': {
      type: 'question',
      text: 'Add .claude/settings.json to the task?',
      track: 'A',
      choices: ['Add it', 'Leave it out'],
      added_at: new Date().toISOString(),
    },
  };
  const a = q.tasks.find((x: { id: string }) => x.id === 'A');
  a.attempts = [{ id: 'a1', client: 'claude', role: 'track', round: 1, state: 'ended', ended: new Date().toISOString(), outcome: 'stopped' }];
  fs.writeFileSync(p.file, JSON.stringify(q));
  p.report('A', asks('A', 'Q-A1'));
  return p;
}

describe('a track that ends with 0 commits and only owner questions (TRACK-ENDQ-1)', () => {
  it('receive moves the task to waiting on the owner, never running, and decide lists it', () => {
    const p = endedWithQuestion();
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('now waits on you');
    expect(r.error).toContain('resolve Q-A1');
    const a = p.find('A') as { status: string; waiting_on?: string[]; blocks?: { code: string; to?: string }[] };
    expect(a.status).toBe('waiting');
    expect(a.waiting_on).toEqual(['Q-A1']);
    expect(a.blocks?.find((b) => !b.to)?.code).toBe('track-question');
    const decide = JSON.parse(p.run(['decide', '--json']).out);
    expect(JSON.stringify(decide.items)).toContain('Q-A1');
    // show: not active, and held from a new start by the open question.
    const show = p.run(['show']).out;
    expect(show).toContain('ACTIVE (0)');
    expect(show).toContain('STARTABLE NOW (0)');
    expect(show).toContain('Owner questions that unlock the most: Q-A1 (1)');
  });

  it('resolving the question closes the block, so the task can start again with the answer', () => {
    const p = endedWithQuestion();
    p.run(['receive', 'A']);
    const res = p.run(['resolve', 'Q-A1', '--answer', 'Yes, add it.', '--by', 'owner']);
    expect(res.code).toBe(0);
    const a = p.find('A') as { status: string; blocks?: { code: string; to?: string }[] };
    expect(a.status).toBe('waiting');
    expect((a.blocks ?? []).some((b) => !b.to)).toBe(false);
    expect(p.run(['show']).out).toContain('STARTABLE NOW (1');
    // fill really starts the new round, with the answer in the mission.
    const fill = p.run(['fill', '--ids', 'A']);
    expect(fill.code, fill.error).toBe(0);
    expect(p.find('A').status).toBe('running');
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-A.md'), 'utf8')).toContain('Yes, add it.');
  });

  it('a --choice answer frees the task the same way', () => {
    const p = endedWithQuestion();
    p.run(['receive', 'A']);
    const res = p.run(['resolve', 'Q-A1', '--choice', '1', '--by', 'owner']);
    expect(res.code, res.error).toBe(0);
    expect((p.find('A').blocks as { to?: string }[] | undefined ?? []).some((b) => !b.to)).toBe(false);
    const fill = p.run(['fill', '--ids', 'A']);
    expect(fill.code, fill.error).toBe(0);
    expect(p.find('A').status).toBe('running');
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-A.md'), 'utf8')).toContain('Add it');
  });

  it('a question the owner answered before receive ran: the block closes and the task goes back to the queue (M1)', () => {
    const p = endedWithQuestion();
    // The 14.12 order: the card was open, the owner answered, and only then did anyone receive the task.
    const q = JSON.parse(fs.readFileSync(p.file, 'utf8'));
    q.tasks.find((x: { id: string }) => x.id === 'A').blocks = [
      { code: 'track-question', from: new Date().toISOString(), registered: ['Q-A1'], unfilled: 0 },
    ];
    q.resolved = ['Q-A1'];
    q.resolutions = { 'Q-A1': { time: new Date().toISOString(), answer: 'Yes, add it.', by: 'owner', logged: false } };
    fs.writeFileSync(p.file, JSON.stringify(q));
    const pulse = p.run(['pulse-check']);
    expect(pulse.out).toContain('ENDED A:');
    expect(pulse.out).toContain('The owner has answered its question(s) (Q-A1)');
    const r = p.run(['receive', 'A']);
    expect(r.error).toContain('back in the queue (status waiting)');
    const a = p.find('A') as { status: string; waiting_on?: string[]; blocks?: { to?: string }[] };
    expect(a.status).toBe('waiting');
    expect(a.waiting_on ?? []).toEqual([]);
    expect((a.blocks ?? []).some((b) => !b.to)).toBe(false);
    expect(p.run(['show']).out).toContain('STARTABLE NOW (1');
    expect(p.run(['pulse-check']).out).not.toContain('ENDED A');
  });

  it('an answered question from an earlier round does not stand in for a new free-text question (fix round 2, M1)', () => {
    const p = endedWithQuestion();
    // Round 1 asked Q-A1 and the owner answered it; round 2 (attempt a2, started after both) asks in free text only.
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const r2 = new Date(Date.now() - 600_000).toISOString();
    const q = JSON.parse(fs.readFileSync(p.file, 'utf8'));
    q.question['Q-A1'].added_at = old;
    q.resolved = ['Q-A1'];
    q.resolutions = { 'Q-A1': { time: old, answer: 'Yes, add it.', by: 'owner', logged: true } };
    const a = q.tasks.find((x: { id: string }) => x.id === 'A');
    a.attempts = [
      { id: 'a1', client: 'claude', role: 'track', round: 0, state: 'ended', reserved: old, ended: old, outcome: 'stopped' },
      { id: 'a2', client: 'claude', role: 'track', round: 1, state: 'ended', reserved: r2, ended: r2, outcome: 'stopped' },
    ];
    fs.writeFileSync(p.file, JSON.stringify(q));
    p.report(
      'A',
      [
        'RESULT status=PARTIAL branch=queue/A commits=0 migr=- gates=- probe=- ownerQuestions=1 edge=-',
        '',
        '## Owner questions',
        '',
        '- Should the hook also cover PowerShell? Recommended: yes.',
      ].join('\n'),
    );
    const r = p.run(['receive', 'A']);
    expect(r.error).toContain('Nothing to receive');
    expect(r.error).not.toContain('back in the queue');
    const t = p.find('A') as { status: string; blocks?: { code: string; to?: string; registered?: string[]; unfilled?: number }[] };
    expect(t.status).toBe('running');
    const open = (t.blocks ?? []).find((b) => !b.to);
    expect(open?.code).toBe('track-question');
    expect(open?.registered).toEqual([]);
    expect(open?.unfilled).toBe(1);
    expect(JSON.stringify(JSON.parse(p.run(['decide', '--json']).out).items)).toContain('PowerShell');
    expect(p.run(['pulse-check']).out).not.toContain('The owner has answered');
  });

  it('a still-open question from an earlier round that the report lists: the task waits on it, and the answer closes the block (ASK-ONCE-1)', () => {
    const p = endedWithQuestion();
    const q = JSON.parse(fs.readFileSync(p.file, 'utf8'));
    q.question['Q-A1'].added_at = new Date(Date.now() - 3_600_000).toISOString();
    const reserved = new Date(Date.now() - 600_000).toISOString();
    q.tasks.find((x: { id: string }) => x.id === 'A').attempts = [
      { id: 'a2', client: 'claude', role: 'track', round: 1, state: 'ended', reserved, ended: reserved, outcome: 'stopped' },
    ];
    fs.writeFileSync(p.file, JSON.stringify(q));
    const r = p.run(['receive', 'A']);
    expect(r.error).toContain('now waits on you');
    expect(r.out).not.toContain('as free text');
    expect(p.find('A')).toMatchObject({ status: 'waiting', waiting_on: ['Q-A1'] });
    expect(p.run(['resolve', 'Q-A1', '--choice', '1', '--by', 'owner']).code).toBe(0);
    expect((p.find('A').blocks as { to?: string }[]).some((b) => !b.to)).toBe(false);
  });

  // AUD-B6-5 (verify-A 1.4): the pulse saves report_seen = the report's mtime when it lists a delivery, so receive must
  // not read report_seen as "dealt with".
  const reportSeen = (p: ReturnType<typeof endedWithQuestion>, fields: string[]) => {
    const mtime = fs.statSync(path.join(p.scratch, 'A', 'track-result.md')).mtimeMs;
    p.patch('A', (o) => {
      for (const f of fields) o[f] = mtime;
    });
  };

  it('with report_seen equal to the report time (the pulse saw it), the question still opens (AUD-B6-5)', () => {
    const p = endedWithQuestion();
    reportSeen(p, ['report_seen']);
    const r = p.run(['receive', 'A']);
    expect(r.error).toContain('now waits on you');
    expect(r.error).toContain('resolve Q-A1');
    const a = p.find('A') as { status: string; waiting_on?: string[] };
    expect(a.status).toBe('waiting');
    expect(a.waiting_on).toEqual(['Q-A1']);
  });

  it('an explicit --result is used when the pulse saw the report, and also when receive took it in already (AUD-B6-5)', () => {
    const explicit = 'RESULT status=PARTIAL branch=queue/A commits=0 migr=- gates=TARGETED probe=- ownerQuestions=1 edge=-';
    for (const fields of [['report_seen'], ['report_seen', 'report_received']]) {
      const p = endedWithQuestion();
      reportSeen(p, fields);
      const r = p.run(['receive', 'A', '--result', explicit]);
      expect(r.out, fields.join(',')).toContain(`The track says: ${explicit}`);
      expect((p.find('A') as { result?: { gates?: string } }).result?.gates, fields.join(',')).toBe('TARGETED');
    }
  });

  it('an explicit --result on a stale report never takes the question text from an unchecked stale reply (AUD-B6-5 L1)', () => {
    const p = endedWithQuestion();
    // The track's last answer as ravenseat finds it (transcript and time log row), with its own question section.
    const session = path.join(p.folder, 'transcripts', 'session1', 'subagents');
    fs.mkdirSync(session, { recursive: true });
    const time = new Date().toISOString();
    const text = ['Done for now.', '', '## Owner questions', '', '- Stale question about PowerShell from an old reply?'].join('\n');
    fs.writeFileSync(
      path.join(session, 'agent-trackA1.jsonl'),
      JSON.stringify({ type: 'assistant', timestamp: time, message: { id: 's1', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } } }) + '\n',
    );
    fs.appendFileSync(
      p.timeLog,
      JSON.stringify({ time, wave: 'queue', track: 'A', event: 'done', agent_id: 'trackA1', agent_type: 'track', tokens: { input: 1, output: 1 } }) + '\n',
    );
    reportSeen(p, ['report_seen', 'report_received']);
    const explicit = 'RESULT status=PARTIAL branch=queue/A commits=0 migr=- gates=- probe=- ownerQuestions=1 edge=-';
    const r = p.run(['receive', 'A', '--result', explicit]);
    expect(r.out).toContain(`The track says: ${explicit}`);
    expect(`${r.out}\n${r.error}`).not.toContain('Stale question');
    expect(JSON.stringify(p.find('A'))).not.toContain('Stale question');
  });

  it('pulse-check names the running task with ended attempts and nothing to receive, with the command to move it', () => {
    const p = endedWithQuestion();
    // The block receive would open, as a receive before this change left it (status still running).
    const q = JSON.parse(fs.readFileSync(p.file, 'utf8'));
    const a = q.tasks.find((x: { id: string }) => x.id === 'A');
    a.blocks = [{ code: 'track-question', from: new Date().toISOString(), registered: ['Q-A1'], unfilled: 0 }];
    fs.writeFileSync(p.file, JSON.stringify(q));
    const r = p.run(['pulse-check']);
    expect(r.out).toMatch(/ENDED A: running, but every attempt has ended \(stopped\)/);
    expect(r.out).toContain('receive A (moves it to waiting on you)');
    // The ENDED line replaces the RECEIVE line: receive alone would refuse the task.
    expect(r.out).not.toContain('RECEIVE A:');
    // receive then does what the line says.
    p.run(['receive', 'A']);
    expect(p.find('A').status).toBe('waiting');
    expect(p.run(['pulse-check']).out).not.toContain('ENDED A');
  });
});

// HF2-PULSE (B1b), folded in from pulseNotDelivered.test.ts (E2E-RATCHET-1). A running track whose track-result.md is
// not a delivery (a heading first, status=BLOCKED) got no RECEIVE line, while the report alone turned its SILENT warning
// off and the ENDED line skipped it for its commits, so it held its slot and files with no line at all. Now the report
// is named, with the next step, and it still never counts as a delivery. Pure rules (lib/logic/monitor.js) and
// pulse-check end to end.
describe('HF2-PULSE B1b: a report that is not a delivery', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const M = require('../../../plugin/scripts/orchestrator/lib/logic/monitor.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const NOW = Date.parse('2026-12-16T10:00:00.000Z');
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const running = { id: 'A', status: 'running', branch: 'queue/A', started: ago(60) };
  const report = (text: string | undefined, min = 5) => ({ path: '/s/A/track-result.md', mtimeMs: NOW - min * 60_000, text });

  describe('reportSinceStart and reportNotDelivery (pure)', () => {
    it('a DONE report since the start ends the watch and is no "not a delivery"', () => {
      const r = report(RESULT('A'));
      expect(M.reportSinceStart(running, r)).toBe(true);
      expect(M.reportNotDelivery(running, r)).toBeNull();
    });

    it('a heading first or status=BLOCKED does not end the watch and is named', () => {
      const heading = report(`# Track result\n\n${RESULT('A')}`);
      expect(M.reportSinceStart(running, heading)).toBe(false);
      expect(M.reportNotDelivery(running, heading)).toEqual({ path: '/s/A/track-result.md', first: '# Track result', status: 'DONE' });
      const blocked = report(RESULT('A', 'BLOCKED'));
      expect(M.reportSinceStart(running, blocked)).toBe(false);
      expect(M.reportNotDelivery(running, blocked)?.status).toBe('BLOCKED');
    });

    it('a report from before the start, or one without text, is judged as before', () => {
      expect(M.reportNotDelivery(running, report('# draft', 90))).toBeNull();
      expect(M.reportSinceStart(running, report(undefined))).toBe(true);
      expect(M.reportNotDelivery(running, report(undefined))).toBeNull();
    });

    it('NO AGENT still counts any report since the start as an agent that ran', () => {
      const hits = M.noAgentTracks({ tasks: [running] }, { worktreeBranches: new Set(), reportOf: () => report('# draft'), now: NOW });
      expect(hits).toEqual([]);
    });
  });

  describe('pulse-check names a running track with commits and a report that is not a delivery', () => {
    it('ENDED with the report and the next step, and no RECEIVE line', () => {
      const p = project([task('A')]);
      p.run(['start', 'A']);
      p.branch('A');
      p.patch('A', (o) => {
        o.attempts = [{ id: 'a1', client: 'claude', role: 'track', round: 0, state: 'ended', ended: new Date().toISOString(), outcome: 'stopped' }];
      });
      p.report('A', RESULT('A', 'BLOCKED'));
      const out = p.run(['pulse-check']).out;
      expect(out).toMatch(/ENDED A: running, but every attempt has ended \(stopped\) and its track-result\.md is not a delivery/);
      expect(out).toContain('status=BLOCKED');
      expect(out).toContain('receive A (it reads the report as written)');
      expect(out).not.toContain('RECEIVE A:');
    });

    it('a DONE report gets its RECEIVE line and no ENDED line', () => {
      const p = project([task('A')]);
      p.run(['start', 'A']);
      p.branch('A');
      p.patch('A', (o) => {
        o.attempts = [{ id: 'a1', client: 'claude', role: 'track', round: 0, state: 'ended', ended: new Date().toISOString(), outcome: 'stopped' }];
      });
      p.report('A', RESULT('A'));
      const out = p.run(['pulse-check']).out;
      expect(out).toContain('RECEIVE A:');
      expect(out).not.toContain('ENDED A');
    });
  });
});

// CLW-2 (LOG-8, build plan B5.4): a class U task whose round left only track-result.md (a read-only hand run: no
// commits) is received without --force: status review, no gate, and a closing line that says set done instead of merge.
// A code task with no commits still stops as before. The rule and its lines are unit tested in
// lib/__tests__/receiveReportDelivery.test.ts; these are the two smoke tests of the CLI path.
describe('CLW-2: receive takes a class U report with no commits', () => {
  const findings = `RESULT status=DONE branch=queue/A commits=0 migr=- gates=- probe=- ownerQuestions=0 edge=-\n\n## Findings\n\n- The layout is fine.`;
  /** A running task with a branch at the base (no commits), this round's report, and a quick gate that would be red. */
  const delivered = (cls: string) => {
    const p = project([task('A', { class: cls, owned_files: [] })], { gates: { quick: ['node -e "process.exit(1)"'] } });
    p.run(['start', 'A']);
    if (!p.g(['branch', '--list', 'queue/A'])) p.g(['branch', 'queue/A']);
    p.report('A', findings);
    return p;
  };

  it('a class U report: review without --force, no gate run, and set done instead of merge', () => {
    const p = delivered('U');
    // The track counts wrong: receive records its own count, and merge below goes by that one.
    p.report('A', findings.replace('commits=0', 'commits=2'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.find('A')).toMatchObject({ received_commits: 0, result: { commits: 2 } });
    expect(r.out).toContain('Report delivery: A is class U');
    expect(r.out).toContain('No quick gate for A');
    expect(r.out).toMatch(/^REPORT DELIVERY: A delivered a report and no commits/m);
    expect(r.out).not.toMatch(/^Merge \(/m);
    // The red quick gate never ran.
    expect(r.out).not.toMatch(/Gates RED/);
    const a = p.find('A') as { status: string; result?: { status?: string }; gate_check?: unknown };
    expect(a.status).toBe('review');
    expect(a.result?.status).toBe('DONE');
    expect(a.gate_check).toBeUndefined();
    // CLW-2B: merge (also --resume and --dry) says the same and leaves the task in review.
    for (const flags of [[], ['--resume'], ['--dry']]) {
      const m = p.run(['merge', 'A', '--without-fill', ...flags]);
      expect(m.out + m.error, flags.join(' ')).toContain('REPORT DELIVERY: A delivered a report and no commits');
      expect(m.out + m.error, flags.join(' ')).toMatch(/Next: .*set A done/);
      expect(m.out + m.error, flags.join(' ')).not.toMatch(/already merged/);
      expect(p.find('A').status, flags.join(' ')).toBe('review');
    }
  });

  it('the pulse names the report route for a class U track that ended with no commits', () => {
    const p = delivered('U');
    fs.rmSync(path.join(p.scratch, 'A', 'track-result.md'));
    p.patch('A', (o) => {
      o.attempts = [{ id: 'a1', client: 'claude', role: 'track', round: 0, state: 'ended', ended: new Date().toISOString(), outcome: 'stopped' }];
    });
    const out = p.run(['pulse-check']).out;
    expect(out).toContain('so receive takes only a finished report (class U: track-result.md with RESULT status=DONE)');
    expect(out).not.toContain('so receive refuses it');
  });

  it.each([
    ['a PARTIAL report', 'RESULT status=PARTIAL branch=queue/A commits=0 migr=- gates=- probe=- ownerQuestions=0 edge=-', 'status=PARTIAL: unfinished'],
    ['a report with no RESULT line', '# Findings\n\n- The layout is fine.', 'has no RESULT line, so it is no finished delivery'],
  ])('%s is not taken when the track reply says DONE (fix round 1, M1)', (_name, report, why) => {
    const p = delivered('U');
    p.report('A', report);
    // The track's last answer as ravenseat finds it (transcript and time log row), claiming DONE.
    const session = path.join(p.folder, 'transcripts', 'session1', 'subagents');
    fs.mkdirSync(session, { recursive: true });
    const time = new Date().toISOString();
    const text = 'RESULT status=DONE branch=queue/A commits=0 migr=- gates=- probe=- ownerQuestions=0 edge=-';
    fs.writeFileSync(
      path.join(session, 'agent-trackA1.jsonl'),
      JSON.stringify({ type: 'assistant', timestamp: time, message: { id: 's1', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } } }) + '\n',
    );
    fs.appendFileSync(
      p.timeLog,
      JSON.stringify({ time, wave: 'queue', track: 'A', event: 'done', agent_id: 'trackA1', agent_type: 'track', tokens: { input: 1, output: 1 } }) + '\n',
    );
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('NO REPORT DELIVERY: A is class U');
    expect(r.out).toContain(why);
    expect(r.out).not.toContain('Report delivery: A');
    // The reply was read (it is the track's word on the old path), but it did not decide the report route.
    expect(r.out).toMatch(/The track says: RESULT status=DONE|A's reply says status=DONE/);
    expect(r.error).toContain('Nothing to receive');
    expect(p.find('A').status).toBe('running');
  });

  it('a code task with no commits still stops with Nothing to receive', () => {
    const p = delivered('K');
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('Nothing to receive');
    expect(r.out).not.toContain('NO REPORT DELIVERY');
    expect(p.find('A').status).toBe('running');
  });
});

// SMALL-PACK-2212 (reviewer-tests M1): every red receive records its own commit count, so merge never reads the count of
// an earlier round. The red done command is pinned in queueDoneCheck.test.ts; these are the other two red paths.
describe('a red receive replaces the commit count of an earlier round', () => {
  /** A running task with one commit, a count left by an earlier round, and a DONE report. */
  const stale = (config: Record<string, unknown>, report: string) => {
    const p = project([task('A')], config);
    p.run(['start', 'A']);
    p.branch('A');
    p.patch('A', (o) => {
      o.received_commits = 7;
    });
    p.report('A', report);
    return p;
  };
  const openNote = (p: ReturnType<typeof stale>) =>
    (p.find('A').blocks as { code: string; to?: string; note?: string }[]).find((b) => !b.to && b.code === 'gate-red')?.note;

  it('red quick gates; a claim the disk refuses to read gives one NOTE and no stop (reviewer-security L1)', () => {
    const p = stale({ gates: { quick: ['node -e "process.exit(1)"'] } }, RESULT('A'));
    // A folder where the claim file belongs: it is there, and no read of it succeeds, on every system. The test project
    // sets no projectName, so the config's default names the claim (as receiveChecks.test.ts).
    const claim = path.join(p.folder, 'receive-claims', 'theProject--A.json');
    fs.mkdirSync(claim, { recursive: true });
    const r = p.run(['receive', 'A']);
    expect(openNote(p), r.error + r.out).toContain('quick gates red at receive');
    expect(p.find('A')).toMatchObject({ status: 'review', received_commits: 1 });
    const notes = r.out.split('\n').filter((l) => l.startsWith('NOTE') && l.includes(claim));
    expect(notes, r.out).toHaveLength(1);
    expect(fs.existsSync(claim)).toBe(true);
  });

  it('owner questions that are not registered', () => {
    const p = stale({}, `${RESULT('A').replace('ownerQuestions=0', 'ownerQuestions=1')}\n\n## Owner questions\n\n- Should it also cover PowerShell?`);
    const r = p.run(['receive', 'A']);
    expect(openNote(p), r.error + r.out).toContain('owner questions not registered at receive');
    expect(p.find('A')).toMatchObject({ status: 'review', received_commits: 1 });
  });
});

// DELIVERY-KIND-1: the same through the real CLI for the task's delivery field. The rules are unit tested in
// lib/__tests__/receiveReportDelivery.test.ts and taskFields.test.ts.
describe('DELIVERY-KIND-1: the delivery field through the CLI', () => {
  const started = (delivery: string, cls = 'K') => {
    const p = project([task('A', { class: cls, delivery, owned_files: ['a.txt'] })]);
    p.run(['start', 'A']);
    if (!p.g(['branch', '--list', 'queue/A'])) p.g(['branch', 'queue/A']);
    return p;
  };
  /** One commit on queue/A without a checkout. */
  const commit = (p: ReturnType<typeof started>) => {
    const sha = p.g(['commit-tree', 'queue/A^{tree}', '-p', 'queue/A', '-m', 'work']).trim();
    p.g(['update-ref', 'refs/heads/queue/A', sha]);
    return sha;
  };
  const result = 'RESULT status=DONE branch=queue/A commits=0 migr=- gates=- probe=- ownerQuestions=0 edge=-';

  it('add and edit refuse an unknown value with the three names, and edit sets a known one', () => {
    const p = project([task('A')]);
    const names = 'unknown delivery "review" (known: code, report, code-and-report)';
    const add = p.run(['add', '--json', JSON.stringify({ id: 'B', title: 'B', domain: 'd', class: 'K', mission: 'm', delivery: 'review' })]);
    expect(add.code).not.toBe(0);
    expect(add.out + add.error).toContain(names);
    const bad = p.run(['edit', 'A', '--json', '{"delivery":"review"}']);
    expect(bad.code).not.toBe(0);
    expect(bad.out + bad.error).toContain(names);
    const good = p.run(['edit', 'A', '--json', '{"delivery":"report"}']);
    expect(good.code, good.error).toBe(0);
    expect(p.find('A').delivery).toBe('report');
  });

  it('a class K report task is received without commits, and ends without a merge', () => {
    const p = started('report');
    p.patch('A', (o) => {
      o.attempts = [{ id: 'a1', client: 'claude', role: 'track', round: 0, state: 'ended', ended: new Date().toISOString(), outcome: 'stopped' }];
    });
    expect(p.run(['pulse-check']).out).toContain('so receive takes only a finished report (delivery report: track-result.md with RESULT status=DONE)');
    p.report('A', `${result}\n\n## Findings\n\n- Fine.`);
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toContain('Report delivery: A has delivery report');
    expect(r.out).not.toContain('class U');
    expect(r.out).toMatch(/^REPORT DELIVERY: A delivered a report and no commits/m);
    expect(r.out).not.toMatch(/^Merge \(/m);
    expect(p.find('A').status).toBe('review');
  });

  it('the pulse says receive refuses a class U task that hands in code and has no commits', () => {
    const p = started('code', 'U');
    p.patch('A', (o) => {
      o.attempts = [{ id: 'a1', client: 'claude', role: 'track', round: 0, state: 'ended', ended: new Date().toISOString(), outcome: 'stopped' }];
    });
    const out = p.run(['pulse-check']).out;
    expect(out).toContain('ENDED A:');
    expect(out).toContain('so receive refuses it');
    expect(out).not.toContain('takes only a finished report');
  });

  it('a report task with commits says so and keeps them', () => {
    const p = started('report');
    const sha = commit(p);
    p.report('A', result.replace('commits=0', 'commits=1'));
    const r = p.run(['receive', 'A']);
    expect(r.out).toContain('REPORT TASK WITH COMMITS: A');
    expect(p.g(['rev-parse', 'queue/A']).trim()).toBe(sha);
    expect(p.find('A')).toMatchObject({ status: 'review', received_commits: 1 });
  });

  it('code-and-report with commits and no report is PARTIAL', () => {
    const p = started('code-and-report');
    commit(p);
    const r = p.run(['receive', 'A', '--result', result.replace('commits=0', 'commits=1')]);
    expect(r.out).toContain('REPORT MISSING: A');
    expect(r.out).toContain('A delivered PARTIAL');
    expect((p.find('A') as { result?: { status?: string } }).result?.status).toBe('PARTIAL');
  });
});
