// =============================================================
// deliveryStateFlow.test.ts: DELIVERY-STATE-1 (LOG-5 of the logic review 13.12) through the real CLI.
//
// Locks the two acceptance criteria end to end: (1) a task delivered with `ravenseat deliver` and never received is not
// merged (merge stops with "receive first" before any merge step); (2) after receive, with no reviewers chosen, it merges
// as before. Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT); never the real queue.
// =============================================================
import { describe, expect, it } from 'vitest';
import { GATE, RES, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';

registerTempCleanup();

describe('DELIVERY-STATE-1: deliver without receive cannot be merged', () => {
  it('deliver, merge stops with "receive first"; receive (no reviewers) then merge goes through', () => {
    const p = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    const q = p.queue();
    Object.assign(q.tasks[0], { status: 'picked', picked_by: 'Kim', picked_at: '2026-01-01T00:00:00.000Z' });
    p.setQueue(q);

    const d = p.run('deliver', 'A');
    expect(d.code, d.out + d.error).toBe(0);
    expect(d.out).toContain('awaiting receive');
    expect(p.find()).toMatchObject({ status: 'review', delivery_state: 'awaiting_receive' });

    const stopped = p.run('merge', 'A', '--without-fill');
    expect(stopped.code).not.toBe(0);
    expect(stopped.out + stopped.error).toContain('never received');
    expect(stopped.out + stopped.error).toContain('Receive first:');
    expect(p.stepsRun()).not.toContain('merge');
    expect(p.find()).toMatchObject({ status: 'review', delivery_state: 'awaiting_receive' });

    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.out + r.error).toBe(0);
    expect(p.find()).toMatchObject({ status: 'review', delivery_state: 'received' });

    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.stepsRun()).toContain('merge');
  });
});
