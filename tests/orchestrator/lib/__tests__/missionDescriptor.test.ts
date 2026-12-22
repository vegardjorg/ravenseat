// =============================================================
// missionDescriptor.test.ts: the client-neutral mission descriptor (lib/logic/missionDescriptor.js).
//
// The descriptor carries what every client needs (task, track label, role, client, branch, base sha, prompt file,
// what the queue expects back, effort) and leaves the optional fields out when they are not known. fillRecord is
// the neutral part of a queue-fill.json entry.
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MT = require('../../../../plugin/scripts/orchestrator/missionText.js');

const task = { id: 'K3', class: 'K', branch: 'queue/K3', migr_block: 120, title: 'not in the descriptor' };

describe('missionDescriptor', () => {
  it('builds the neutral fields from the task and the call', () => {
    const d = MD.missionDescriptor(task, { client: 'claude', promptFile: '/s/prompt-K3.md', baseSha: 'abc' });
    expect(d).toEqual({
      task_id: 'K3',
      track_id: 'K3',
      role: 'track',
      client: 'claude',
      class: 'K',
      branch: 'queue/K3',
      base_sha: 'abc',
      prompt_file: '/s/prompt-K3.md',
      delivery: 'code',
      expects: ['report', 'handover', 'result'],
      effort: 'medium',
      migr_block: 120,
      new: true,
      warning: false,
    });
  });

  it('a resume round has its own track id and branch; the optional fields appear only when given', () => {
    const d = MD.missionDescriptor(
      { id: 'D2', class: 'D+' },
      {
        client: 'claude',
        trackId: 'D2-r2',
        branch: 'queue/D2',
        worktree: '/wt/queue-D2',
        model: 'opus',
        sandbox: 'workspace-write',
        attemptId: 'a1',
        isNew: false,
        warning: true,
      },
    );
    expect(d).toMatchObject({
      task_id: 'D2',
      track_id: 'D2-r2',
      branch: 'queue/D2',
      worktree: '/wt/queue-D2',
      model: 'opus',
      sandbox: 'workspace-write',
      attempt_id: 'a1',
      effort: 'high',
      migr_block: null,
      new: false,
      warning: true,
    });
    const plain = MD.missionDescriptor({ id: 'U1', class: 'U' }, { client: 'claude' });
    for (const k of ['worktree', 'model', 'sandbox', 'attempt_id']) expect(plain).not.toHaveProperty(k);
  });

  it('effortFor: D and D+ high, K and U medium', () => {
    expect(['K', 'U', 'D', 'D+'].map(MD.effortFor)).toEqual(['medium', 'medium', 'high', 'high']);
  });

  it('every descriptor gets its own expects list (the shared one is frozen)', () => {
    const d = MD.missionDescriptor(task, { client: 'claude' });
    expect(d.expects).not.toBe(MD.EXPECTS);
    expect(Object.isFrozen(MD.EXPECTS)).toBe(true);
  });

  // DELIVERY-KIND-1: the descriptor carries the delivery, and the mission's closing checklist says what to hand in.
  it('the descriptor names the delivery: the field, else the class', () => {
    const of = (t: Record<string, unknown>) => MD.missionDescriptor({ id: 'A', ...t }, { client: 'claude' }).delivery;
    expect(of({ class: 'U' })).toBe('report');
    expect(of({ class: 'D' })).toBe('code');
    expect(of({ class: 'D', delivery: 'report' })).toBe('report');
    expect(of({ class: 'U', delivery: 'code-and-report' })).toBe('code-and-report');
  });

  it('the mission text tells the track what to hand in when the task names a delivery', () => {
    const text = (delivery?: string, cls = 'K'): string => MT.missionChecklist({ id: 'A', class: cls, delivery }, { cls, tests: 'run {files}' });
    const handIn = (t: string) => t.split('\n').filter((l) => l.includes('Hand in'));
    expect(handIn(text('code'))).toEqual([expect.stringContaining('Hand in code: commits on your branch')]);
    expect(handIn(text('code-and-report'))).toEqual([expect.stringContaining('Hand in code and a report: commits on your branch and track-result.md')]);
    expect(text('code-and-report')).toContain('Committed with a pathspec');
    const report = text('report');
    expect(handIn(report)).toEqual([expect.stringContaining('Hand in a report: track-result.md, no commit and no merge')]);
    // The lines about commits and tests would say the opposite.
    expect(report).not.toContain('Committed with a pathspec');
    expect(report).not.toContain('targeted tests');
    // A class U task that hands in code gets the test line of a code task.
    expect(text('code', 'U')).toContain('targeted tests');
    // No field: the mission text is as before.
    expect(handIn(text())).toEqual([]);
    expect(text()).toContain('Committed with a pathspec');
  });

  it('handInLine: no delivery field gives no line in any class, an unknown value the line of the class', () => {
    for (const cls of ['K', 'D', 'D+', 'U']) for (const delivery of [undefined, null]) expect(MD.handInLine({ class: cls, delivery }), cls).toBeNull();
    expect(MD.handInLine(null)).toBeNull();
    for (const cls of ['K', 'D', 'D+']) expect(MD.handInLine({ class: cls, delivery: 'garbage' }), cls).toMatch(/^Hand in code: /);
    expect(MD.handInLine({ class: 'U', delivery: 'garbage' })).toMatch(/^Hand in a report: /);
  });

  it('fillRecord: the neutral queue-fill.json fields', () => {
    const d = MD.missionDescriptor(task, { client: 'claude', promptFile: '/s/prompt-K3.md', warning: true });
    expect(MD.fillRecord(d)).toEqual({
      id: 'K3',
      class: 'K',
      prompt: '/s/prompt-K3.md',
      branch: 'queue/K3',
      migr_block: 120,
      new: true,
      warning: true,
    });
  });
});
