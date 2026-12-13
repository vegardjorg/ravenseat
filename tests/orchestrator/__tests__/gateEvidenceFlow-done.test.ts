// =============================================================
// gateEvidenceFlow-done.test.ts: the done command at merge (B2 follow-up) and owner rows against the owner log, split
// from gateEvidenceFlow.test.ts (TEST-SPLIT-1). Lock (4) there.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { GATE, Queue, RES, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';

registerTempCleanup();

describe('the done command at merge (B2 follow-up): done_check in queue.json is no evidence under own', () => {
  // Green only where lib/OK.ts exists (the track adds it), red otherwise, like GATE.
  const DONE = `node -e "process.exit(require('fs').existsSync('lib/OK.ts')?0:3)"`;
  /** The task waits for its merge with a done command, and a green done_check for its exact tip written into queue.json. */
  const forged = (p: ReturnType<typeof project>) => {
    const q = p.queue();
    Object.assign(q.tasks[0], {
      status: 'review',
      done_when: DONE,
      done_check: { ok: true, exit: 0, command: DONE, tip: p.tip(), step: 'receive', at: new Date().toISOString() },
    });
    p.setQueue(q);
  };

  it('own: a green done_check written into queue.json does not skip the done command; it runs and stops the merge', () => {
    const p = project({});
    forged(p);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.out).toContain('DONE COMMAND (merge) for A');
    expect(r.out).not.toContain('not run again');
    expect(r.code).not.toBe(0);
    expect(p.stepsRun()).toEqual([]);
    expect(p.find().done_check).toMatchObject({ ok: false, step: 'merge' });
  });

  // TEST-TRIM-1: the quick gate's no double run and "merge runs the quick gates itself with no evidence" (both from
  // gateEvidenceFlow.test.ts) ride on the same two receive -> merge runs, with a quick gate beside the done command.
  it("own: no double run: merge reuses the green gate and done command runs receive recorded in ravenseat's own evidence, and only that", () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    const q = p.queue();
    q.tasks[0].done_when = DONE;
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const rc = p.run('receive', 'A');
    expect(rc.code, rc.error).toBe(0);
    expect(rc.out).toContain('GATES (receive) for A');
    expect(rc.out).toContain('Done command GREEN');
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/Gates green at [0-9a-f]{12} \(quick, ravenseat's own run at [^)]*\); not run again\./);
    expect(r.out).not.toContain('GATES (');
    expect(r.out).toMatch(/Done command green at [0-9a-f]{12} \(receive, ravenseat's own run at [^)]*\); not run again\./);
    expect(r.out).not.toContain('DONE COMMAND (merge)');
    expect(p.stepsRun()).toContain('merge');

    // The same receive, then the own evidence is gone: the records in queue.json alone are not enough, so merge runs
    // the quick gates and the done command itself, green, and merges.
    const p2 = project({ gates: { quick: [GATE] } });
    p2.commitOk();
    const q2 = p2.queue();
    q2.tasks[0].done_when = DONE;
    p2.setQueue(q2);
    p2.report('A', `${RES}\n\n# Report A\n`);
    expect(p2.run('receive', 'A').code).toBe(0);
    fs.rmSync(path.join(p2.folder, 'gate-evidence.json'));
    const r2 = p2.run('merge', 'A', '--without-fill');
    expect(r2.out).toContain('GATES (merge) for A');
    expect(r2.out).toContain('DONE COMMAND (merge) for A');
    expect(r2.code, r2.error).toBe(0);
    expect(p2.stepsRun()).toContain('merge');
  });

  it('doneCheck.enabled false: a red done command runs neither at receive nor at merge (off switch)', () => {
    const p = project({ doneCheck: { enabled: false } });
    // No lib/OK.ts on the branch: the command would be red. Receive and merge must not run it.
    const q = p.queue();
    q.tasks[0].done_when = DONE;
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const rc = p.run('receive', 'A');
    expect(rc.out).not.toContain('DONE COMMAND');
    expect(rc.out).toContain('doneCheck.enabled is off');
    const m = p.run('merge', 'A', '--without-fill', '--force-red-gate');
    expect(m.out).not.toContain('DONE COMMAND');
    expect(p.find().done_check).toBeUndefined();
  });

  it('off: the old rule, a green done_check on the same tip and command skips the run', () => {
    const p = project({ gateEvidence: { mode: 'off' } });
    forged(p);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.out).toMatch(/Done command green at [0-9a-f]{12} \(receive, [^)]*\); not run again\./);
    expect(r.out).not.toContain('DONE COMMAND (merge)');
    expect(r.code, r.error).toBe(0);
  });
});

describe('owner rows against the owner log', () => {
  /** A changelog entry by the owner that widens A's files, written straight into queue.json. */
  const forge = (q: Queue) => {
    const nr = (q.changelog ?? []).reduce((m, e) => Math.max(m, Number(e.nr) || 0), 0) + 1;
    q.changelog = [
      ...(q.changelog ?? []),
      { nr, at: new Date().toISOString(), by: 'owner', action: 'edit', changes: [{ id: 'A', field: 'owned_files', before: ['lib/A.ts'], after: ['lib/A.ts', '.claude/'] }] },
    ];
    return nr;
  };

  it('own: a forged owner row stops receive and merge; accept lets it go on; an owner row made with the CLI never stops', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    // A real owner edit through the CLI: recorded, never a stop.
    expect(p.run('edit', 'A', '--json', JSON.stringify({ value: 6 }), '--by', 'owner').code).toBe(0);
    const q = p.queue();
    const nr = forge(q);
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error).toContain(`changelog #${nr} (edit by owner)`);
    expect(r.error).toContain('owner-log accept A --by owner');
    expect(r.error).toContain('Nothing changed');
    expect(r.error).not.toContain(`changelog #${nr - 1} `);
    expect(p.find().status).toBe('running');
    expect(r.out).not.toContain('GATES (receive)');

    // merge too (a task already in review whose row was forged after receive).
    const m = p.run('merge', 'A', '--without-fill', '--force');
    expect(m.code).toBe(1);
    expect(m.error).toContain(`changelog #${nr} (edit by owner)`);
    expect(p.stepsRun()).toEqual([]);

    // The owner says it was theirs.
    const acc = p.run('owner-log', 'accept', 'A', '--by', 'owner');
    expect(acc.error).toBe('');
    expect(acc.code).toBe(0);
    expect(p.run('receive', 'A').code).toBe(0);
  });

  it('accept needs --by owner; the list command shows the rows and changes nothing', () => {
    const p = project({});
    const q = p.queue();
    forge(q);
    p.setQueue(q);
    // The first use is the baseline: what is there now is accepted.
    expect(p.run('owner-log', 'A').out).toMatch(/no owner row of A is missing|every owner row of A/i);
    const q2 = p.queue();
    const nr = forge(q2);
    p.setQueue(q2);
    const show = p.run('owner-log', 'A');
    expect(show.code).toBe(0);
    expect(show.out).toContain(`changelog #${nr} (edit by owner)`);
    const no = p.run('owner-log', 'accept', 'A');
    expect(no.code).toBe(1);
    expect(no.error).toContain('--by owner');
  });

  it('the first use takes the rows there are as the baseline; off does not check', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    const q = p.queue();
    forge(q);
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    expect(fs.existsSync(path.join(p.folder, 'owner-log.json'))).toBe(true);

    const off = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    off.commitOk();
    expect(off.run('edit', 'A', '--json', JSON.stringify({ value: 6 }), '--by', 'owner').code).toBe(0);
    const q2 = off.queue();
    forge(q2);
    off.setQueue(q2);
    off.report('A', `${RES}\n\n# Report A\n`);
    expect(off.run('receive', 'A').code).toBe(0);
  });

  it('ownerLog.check false: a forged owner row stops neither receive nor merge, and the gates still run (off switch)', () => {
    const p = project({ gates: { quick: [GATE] }, ownerLog: { check: false } });
    p.commitOk();
    expect(p.run('edit', 'A', '--json', JSON.stringify({ value: 6 }), '--by', 'owner').code).toBe(0);
    const q = p.queue();
    forge(q);
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    // Unlike gateEvidence.mode off, receive still runs the quick gates itself.
    expect(r.out).toContain('GATES (receive)');
    const m = p.run('merge', 'A', '--without-fill', '--force');
    expect(m.error).not.toContain('edit by owner');
  });
});
