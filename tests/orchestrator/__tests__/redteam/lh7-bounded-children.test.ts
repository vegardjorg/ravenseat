// =============================================================
// redteam/lh7-bounded-children.test.ts: LH-7 and LH-16 in plans/lock-hang-audit-2026-12-07.md: "a step that hangs
// never holds my merge, or my terminal, forever".
//
// Why: merge ran each step's child (merge-track, the migration push, the gates, set done, fill) with no timeout while it
// held the merge lock, so a migration push that asked for a password held the merge (and the queue) until someone
// noticed. `ravenseat machine --measure` ran gates.mjs in the main checkout with no budget at all, so one hanging test
// held the gate slot and the terminal for hours. Now every step has a cap (cli/merge/evidence.mjs Bounded children), a
// step stopped at it leaves the merge state for --resume, and the measuring runs get baseGate.timeoutSec x 2.
//
// The hanging command is a small script that ends by itself after FIXTURE_CAP_MS (red, so it never reads as a pass).
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE_CAP_MS, pidStillAlive, project, task, tmp } from './project';
import { merge } from './merge';

/** A command that hangs (up to FIXTURE_CAP_MS). It writes its pid to pidFile at start. */
function hanging() {
  const dir = tmp('lh7-hang-');
  const file = path.join(dir, 'hang.cjs');
  const pidFile = path.join(dir, 'pid');
  // The fixture writes its own pid: the leak check is process.kill(pid, 0), not a PowerShell process list.
  fs.writeFileSync(file, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\nsetTimeout(() => process.exit(1), ${FIXTURE_CAP_MS});\n`);
  return { command: `node "${file}"`, pidFile };
}

describe('LH-7: a migration push that hangs stops at its cap and leaves a resumable merge', () => {
  it('stops in bounded time, keeps the merge state, and --resume finishes once the push works', async () => {
    const push = hanging();
    const file = 'db/migrations/1_a.sql';
    const p = project({
      // A database task is reviewed before merge; that gate is not what this test is about.
      config: { migrations: { folder: 'db/migrations', pushCommand: push.command, pushTimeoutSec: 3 }, review: { requireFindings: false } },
      tasks: [task('A', { class: 'D', migr_tens: 1, owned_files: [file] }), task('B')],
    });
    p.cloudDelivers('A', file);
    expect(p.run('cloud', 'collect').out).toMatch(/Gates GREEN/);

    const m = merge(p, 'A');
    expect(m.ms, `the merge must end at the push cap, not hang:\n${m.out}`).toBeLessThan(60_000);
    expect(m.code, m.out).not.toBe(0);
    expect(m.out).toMatch(/STEP TIMEOUT: the step migr-push ran longer than its cap \(3 s\)/);
    expect(m.out).toMatch(/--resume/);
    expect(p.taskOf('A')?.status).not.toBe('done');
    const state = JSON.parse(fs.readFileSync(path.join(p.folder, 'merge-state-A.json'), 'utf8'));
    expect(state.stopped?.step, 'the merge state is kept for --resume').toBe('migr-push');
    // The whole tree of the push is ended (lib/treeRun.js runBounded), not only the shell.
    expect(fs.existsSync(push.pidFile), 'the push fixture ran').toBe(true);
    expect(await pidStillAlive(push.pidFile), 'the hanging push outlived its cap').toBe(false);

    // The cause is fixed: the push works now. --resume runs what is left.
    const cfg = JSON.parse(fs.readFileSync(p.configFile, 'utf8'));
    cfg.migrations.pushCommand = 'node -e "process.exit(0)"';
    fs.writeFileSync(p.configFile, JSON.stringify(cfg));
    const r = p.run('merge', 'A', '--resume', '--scratchpad', path.join(p.folder, 'collect', 'A'));
    expect(r.code, r.out).toBe(0);
    expect(p.taskOf('A')?.status).toBe('done');
  }, 240_000);
});

describe('LH-16: machine --measure gives its gate runs a time budget', () => {
  it('a full check that hangs ends at baseGate.timeoutSec x 2, not after hours', async () => {
    const gate = hanging();
    const p = project({ config: { gates: { quick: [], full: [gate.command] }, baseGate: { enabled: false, timeoutSec: 2 } } });
    const m = p.run('machine', '--measure');
    expect(m.ms, `machine --measure must end within the budget:\n${m.out}`).toBeLessThan(60_000);
    expect(m.code).not.toBe(0);
    expect(fs.existsSync(gate.pidFile), 'the gate fixture ran').toBe(true);
    expect(await pidStillAlive(gate.pidFile), 'the hanging gate outlived the budget').toBe(false);
  }, 240_000);
});
