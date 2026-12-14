// =============================================================
// receiveEndedQuestion.test.ts: TRACK-ENDQ-1, end to end. A track that ends with no commits and only registered owner
// questions leaves running for waiting on the owner (receive), resolving the question frees it for fill, and pulse-check
// names a running task whose attempts all ended with nothing to receive.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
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
    'Q-A1': { type: 'question', text: 'Add .claude/settings.json to the task?', track: 'A', added_at: new Date().toISOString() },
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
