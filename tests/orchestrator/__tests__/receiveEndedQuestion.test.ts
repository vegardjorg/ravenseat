// =============================================================
// receiveEndedQuestion.test.ts: TRACK-ENDQ-1, end to end. A track that ends with no commits and only registered owner
// questions leaves running for waiting on the owner (receive), resolving the question frees it for fill, and pulse-check
// names a running task whose attempts all ended with nothing to receive.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, registerTempCleanup, task } from './helpers/queueAttemptProject';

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
