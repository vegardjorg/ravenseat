// =============================================================
// baseReuseFlow.test.ts: BASE-REUSE-1 through the real commands (the rules are in lib/__tests__/baseReuse.test.ts).
//
// Locks: after a real `merge` that reused the tip's green gate, `show` and `pulse-check` give the reuse as the reason and
// start no gate run, and a real `gates --full --evidence` on the merge commit clears the line in both.
// Runs queue.mjs and gates.mjs against a temporary queue and git repo, never the real ones.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ORCH, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';
import { cleanEnv, runNode } from './helpers/runNode';

registerTempCleanup();

const OK = 'node -e "process.exit(0)"';

describe('BASE-REUSE-1: the base after a merge that reused a green gate', () => {
  it('show and pulse-check name the reuse, and a green full gate on the merge commit clears it', () => {
    const p = project({ baseGate: { enabled: true }, gates: { quick: [OK], full: [OK] } });
    // The merge step merges for real and says what merge-track.mjs says when the tip's green run stands for the merge.
    const runner = path.join(p.folder, 'runner.mjs');
    fs.writeFileSync(
      runner,
      fs.readFileSync(runner, 'utf8').replace("return { code: 0, out: '' };", `return { code: 0, out: x.step === 'merge' ? 'REUSED TIP EVIDENCE ${p.tip()} | no file overlaps' : '' };`),
    );
    // The base moved, so the merge commit has a tree the track never tested.
    fs.writeFileSync(path.join(p.repo, 'README.md'), 'start\nbase moved\n');
    p.g(['commit', '-q', '-m', 'base: moved', '--', 'README.md']);
    const q = p.queue();
    q.tasks[0].status = 'review';
    p.setQueue(q);

    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain("the merge reused the tip's green gate");

    const show = p.run('show');
    expect(show.out).toMatch(/BASE develop: unverified at [0-9a-f]{12} \(reused gate\)/);
    expect(show.out + show.error).not.toMatch(/time budget/);
    const pulse = p.run('pulse-check');
    expect(pulse.out, pulse.error).toMatch(/STUCK unverified: .*reused the green gate/);
    expect(pulse.out).not.toMatch(/time budget|FIXED unverified/);

    const env = cleanEnv({ QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo });
    const full = runNode(path.join(ORCH, 'gates.mjs'), ['--full', '--evidence', '--cwd', p.repo], { env, cwd: p.folder });
    expect(full.code, full.out).toBe(0);
    expect(p.run('show').out).toMatch(/BASE develop: GREEN at [0-9a-f]{12} \(checked .* ago, the full gate\)/);
    expect(p.run('pulse-check', '--full').out).not.toContain('STUCK unverified');
  }, 180_000);
});
