// =============================================================
// queueAttempt-records.test.ts: what receive says and records on the attempt, and ravenseat attempt list and close,
// split from queueAttempt.test.ts (TEST-SPLIT-1).
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  Attempt,
  RESULT,
  project,
  registerTempCleanup,
  startPayload,
  task,
} from './helpers/queueAttemptProject';

registerTempCleanup();

describe('ravenseat receive: the merge line', () => {
  it('names --scratchpad only when merge would not find the folder itself', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.report('A', RESULT('A'));
    expect(p.run(['receive', 'A']).out).not.toContain('merge A --scratchpad');
    p.patch('A', (o) => {
      delete o.scratchpad;
    });
    const scratch = p.env.QUEUE_SCRATCHPAD as string;
    delete p.env.QUEUE_SCRATCHPAD;
    const r = p.run(['receive', 'A', '--scratchpad', scratch]);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('merge A --scratchpad');
  });
});

describe('ravenseat receive without commits', () => {
  it('refuses, leaves the task as it was and names the next steps; --force still makes the package', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    if (!p.g(['branch', '--list', 'queue/A'])) p.g(['branch', 'queue/A']);
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('Nothing to receive');
    expect(r.error).toContain('A stays running');
    expect(r.error).toContain('git worktree list');
    expect(r.error).toContain('resume A --reason context');
    expect(r.error).toContain('set A cancelled');
    expect(r.error).not.toContain('already merged?');
    expect(p.find('A').status).toBe('running');
    expect(p.run(['receive', 'A', '--force']).error).not.toContain('Nothing to receive');
  });
});

describe('ravenseat attempt', () => {
  it('list: --json, and a task without attempts or an unknown task', () => {
    const p = project([task('A'), task('B')]);
    p.run(['start', 'A']);
    const j = JSON.parse(p.run(['attempt', 'list', 'A', '--json']).out);
    expect(j.id).toBe('A');
    expect(j.attempts[0]).toMatchObject({ id: 'a1', state: 'reserved', shown_state: 'reserved' });
    expect(p.run(['attempt', 'list', 'B']).out).toMatch(/no attempts/);
    expect(p.run(['attempt', 'list', 'Z']).code).toBe(1);
    expect(p.run(['attempt']).code).toBe(1);
    expect(p.run(['attempt', 'nope', 'A']).code).toBe(1);
  });

  it('list never moves queue.changed when nothing changed (the board\'s --expect-changed stays valid)', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    const before = fs.readFileSync(p.file, 'utf8');
    p.run(['attempt', 'list', 'A']);
    expect(fs.readFileSync(p.file, 'utf8')).toBe(before);
  });

  it('close: needs a known outcome and an open attempt, and is logged for undo', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    expect(p.run(['attempt', 'close', 'A']).code).toBe(1);
    expect(p.run(['attempt', 'close', 'A', '--outcome', 'nope']).error).toMatch(/--outcome/);
    expect(p.find('A').attempts![0].state).toBe('reserved');
    const r = p.run(['attempt', 'close', 'A', '--outcome', 'abandoned', '--by', 'owner']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/undo/);
    expect(p.run(['attempt', 'close', 'A', '--outcome', 'abandoned']).error).toMatch(/no open attempt/);
    expect(p.queue().changelog).toBeDefined();
  });

  it('close is refused from inside a track worktree, whatever --by says', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    const r = p.run(['attempt', 'close', 'A', '--outcome', 'abandoned', '--by', 'owner'], wt);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/track worktree/);
    expect(p.find('A').attempts![0].state).toBe('reserved');
  });
});

describe('receive records on the attempt', () => {
  const GREEN = { gates: { quick: ['node -e "process.exit(0)"'] } };

  it('delivered sha, outcome, end and the evidence id of gate_check', () => {
    const p = project([task('A')], GREEN);
    p.run(['start', 'A']);
    const tip = p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    const t = p.transcript('agent1', 'A');
    p.hook('SubagentStart', startPayload('agent1', t));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error + r.out).toBe(0);
    const o = p.find('A');
    const evidenceId = (o.gate_check as { evidence_id: string }).evidence_id;
    expect(evidenceId).toBeTruthy();
    expect(o.attempts).toHaveLength(1);
    expect(o.attempts![0]).toMatchObject({
      state: 'ended',
      session_id: 'agent1',
      delivered_sha: tip,
      outcome: 'delivered',
      evidence: [evidenceId],
    });
    expect(o.attempts![0].started).toBeTruthy();
    expect(o.attempts![0].ended).toBeTruthy();
    expect(o.attempts![0].artifacts).toMatchObject({ report: path.join(p.scratch, 'A', 'track-result.md') });
    expect(r.out).not.toMatch(/attempt/i);
  });

  it('a red gate closes the attempt as gate-red, and the fix round receive starts gets its own', () => {
    const p = project([task('A')], { gates: { quick: ['node -e "process.exit(3)"'] } });
    p.run(['start', 'A']);
    const tip = p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/RESUME A-r1/);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.outcome ?? null, x.round, x.delivered_sha ?? null])).toEqual([
      ['a1', 'ended', 'gate-red', 0, tip],
      ['a2', 'reserved', null, 1, null],
    ]);
  });

  it('a red done command closes it as done-red', () => {
    const p = project([task('A', { done_when: 'node -e "process.exit(4)"' })], GREEN);
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    expect(p.run(['receive', 'A']).code).toBe(1);
    const list = p.find('A').attempts as Attempt[];
    expect(list[0]).toMatchObject({ state: 'ended', outcome: 'done-red' });
    expect(list[0].evidence).toHaveLength(1);
    expect(list[1]).toMatchObject({ state: 'reserved', round: 1 });
  });

  it('a PARTIAL track: outcome partial, no gate run, so no evidence', () => {
    const p = project([task('A')], GREEN);
    p.run(['start', 'A']);
    const tip = p.branch('A');
    p.report('A', RESULT('A', 'PARTIAL'));
    expect(p.run(['receive', 'A']).code).toBe(0);
    const x = p.find('A').attempts![0];
    expect(x).toMatchObject({ state: 'ended', outcome: 'partial', delivered_sha: tip });
    expect(x).not.toHaveProperty('evidence');
  });

  it('the Claude flow with the mtime fallback: the report where the mission says is read as before', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.report('A', RESULT('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain(RESULT('A'));
    expect(p.find('A').result).toMatchObject({ status: 'DONE' });
  });
});
