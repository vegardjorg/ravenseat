// =============================================================
// gateEvidenceFlow.test.ts: owner decision B2 through the real CLI. receive and merge run the gates themselves and
// confirm the owner rows a task relies on against the owner log; gateEvidence.mode external and off change that.
//
// Locks: (1) own: merge does not believe a green gate_check written into queue.json; the trusted evidence on the tip
// decides, and a red one stops the merge before any step; (2) own: merge runs the quick gates itself when there is no
// evidence for the tip, and runs nothing when receive already did on the same tip and setup (no double run); (3) off:
// a track that says gates=OK is taken at its word at receive and merge; without that claim receive still runs them;
// (4) own: an owner row in queue.json that no ravenseat write recorded (a forged answer or edit) stops receive and merge,
// nothing changed; `ravenseat owner-log accept <id> --by owner` lets it go on; off does not check; the first use takes
// the rows there are as the baseline; (5) external: `gates.mjs --full` in the main checkout counts a green CI run of the
// listed checks on exactly the same commit as the full gate and runs nothing, runs locally otherwise, and says so when
// the list is empty; own never asks GitHub.
// Runs queue.mjs and gates.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT), an injected merge runner
// (QUEUE_MERGE_RUNNING) and a fake gh (QUEUE_CI_GH). Never the main repo, the real queue or GitHub.
//
// Split by theme (TEST-SPLIT-1): (1) to (3) here; the done command at merge and (4) in gateEvidenceFlow-done; (5), the
// evidence lock and runNode in -lock. The project harness is helpers/gateEvidenceFlowProject.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { GATE, RES, RES_NO_GATES, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';

registerTempCleanup();

describe('gateEvidence.mode own (the default)', () => {
  it('merge does not believe a green gate_check written into queue.json', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').code).toBe(1); // red: a fix round
    // The forgery: the record receive wrote, turned green by hand, and the blocker closed.
    const q = p.queue();
    q.tasks[0].gate_check = { ok: true, kind: 'quick', tip: p.tip(), at: new Date().toISOString(), ran: true };
    q.tasks[0].blocks = [];
    p.setQueue(q);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(1);
    expect(r.error).toContain('The quick gates were red on this exact commit');
    expect(p.stepsRun()).toEqual([]);
  });

  it('merge runs the quick gates itself when there is no evidence for the tip', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').code).toBe(0);
    // The evidence store is gone (or never had this tip): the record in queue.json is not enough.
    fs.rmSync(path.join(p.folder, 'gate-evidence.json'));
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.error).toBe('');
    expect(r.out).toContain('GATES (merge) for A');
    expect(r.code).toBe(0);
    expect(p.stepsRun()).toContain('merge');
  });

  it('no double run: merge reuses the evidence receive recorded on the same tip and setup', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').out).toContain('GATES (receive) for A');
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Gates green at [0-9a-f]{12} \(quick, ravenseat's own run at [^)]*\); not run again\./);
    expect(r.out).not.toContain('GATES (');
    expect(p.stepsRun()).toContain('merge');
  });

  it('a red quick gate found at merge stops it before any step, with the record in the queue', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').code).toBe(1);
    fs.rmSync(path.join(p.folder, 'gate-evidence.json'));
    const q = p.queue();
    delete q.tasks[0].gate_check;
    q.tasks[0].blocks = [];
    p.setQueue(q);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.out).toContain('GATES (merge) for A');
    expect(r.code).toBe(1);
    expect(r.error).toContain('STOP: A is not merged');
    expect(p.stepsRun()).toEqual([]);
    expect(p.find().gate_check).toMatchObject({ ok: false, tip: p.tip() });
  });
});

describe('gateEvidence.mode own and the base gate', () => {
  it('a red base stops the merge first (exit 9); the track\'s own gate run waits until the base is settled', () => {
    // GATE is red on the base branch (no lib/OK.ts there), so the base gate's check before the merge is red.
    const p = project({ gates: { quick: [GATE] }, baseGate: { enabled: true } });
    p.commitOk();
    const q = p.queue();
    q.tasks[0].status = 'review';
    p.setQueue(q);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(9);
    expect(r.out).toContain('BASE RED');
    expect(r.out).not.toContain('GATES (merge)');
    expect(p.stepsRun()).toEqual([]);
  });
});

describe('gateEvidence.mode off', () => {
  it('the track\'s gates=OK is taken at its word at receive and merge; without the claim receive runs them', () => {
    const p = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('GATES (receive)');
    expect(r.out).toContain('gateEvidence.mode off');
    expect(p.find()).toMatchObject({ status: 'review', gate_check: { ok: true, ran: false, source: 'track', tip: p.tip() } });
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).toBe(0);
    expect(m.out).not.toContain('GATES (');
    expect(p.stepsRun()).toContain('merge');

    const p2 = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    p2.report('A', `${RES_NO_GATES}\n\n# Report A\n`);
    const r2 = p2.run('receive', 'A');
    expect(r2.out).toContain('GATES (receive) for A');
    expect(r2.code).toBe(1);
  });
});
