/* e2e-ok: runs push-check.mjs and queue.mjs pulse-check in a temporary repo (the two call sites of lib/pushCheck.js) */
// =============================================================
// proofCadenceFlow.test.ts: the proof note from the real commands (CI-PROOF-CADENCE-1): push-check prints it and has it in
// --json, the pulse shows it as a display line, and neither changes its exit code. The rules: lib/__tests__/proofCadence.test.ts.
// =============================================================
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';
import { project, registerTempCleanup, SCRIPTS } from './helpers/queueAttemptProject';

registerTempCleanup();

it('push-check and the pulse print one PROOF NOTE above the threshold, and exit as without it', () => {
  const setup = (proofNoteCommits: number) => {
    const p = project([], { gates: { full: ['node --version'] }, push: { proofNoteCommits, controlsWarning: false } });
    p.g(['update-ref', 'refs/remotes/origin/main', 'main']);
    for (const n of [1, 2, 3]) p.g(['commit', '-q', '--allow-empty', '-m', `work ${n}`]);
    const pushCheck = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'push-check.mjs'), ...args], { encoding: 'utf8', env: p.env, cwd: p.folder });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    return { ...p, pushCheck };
  };
  const notes = (text: string) => text.split(/\r?\n/).filter((l) => l.startsWith('PROOF NOTE: '));

  const on = setup(2);
  const off = setup(0);
  const check = on.pushCheck();
  expect(notes(check.out), check.error).toEqual([expect.stringContaining('PROOF NOTE: 3 unpushed commits on main')]);
  expect(JSON.parse(on.pushCheck('--json').out).batch.proof_note).toMatchObject({ count: 3, base: null, max: 2 });
  const pulse = on.run(['pulse-check', '--include-owner']);
  expect(notes(pulse.out), pulse.error).toEqual([expect.stringContaining('PROOF NOTE: 3 unpushed commits on main')]);

  const checkOff = off.pushCheck();
  const pulseOff = off.run(['pulse-check', '--include-owner']);
  expect([...notes(checkOff.out), ...notes(pulseOff.out)]).toEqual([]);
  expect([check.code, pulse.code]).toEqual([checkOff.code, pulseOff.code]);
}, 120_000);
