// =============================================================
// queueGateEvidence-merge.test.ts: ravenseat merge respects what ravenseat receive found (a red gate on the tip stops
// the merge), split from queueGateEvidence.test.ts (TEST-SPLIT-1).
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { RES, project, registerTempCleanup } from './helpers/queueGateEvidenceProject';

registerTempCleanup();

describe('ravenseat merge respects what ravenseat receive found', () => {
  // Green on the base branch and on a fixed track; red only on a track that has A.ts without OK.ts, so the base gate says nothing here.
  const TRACK_RED = `node -e "const f=require('fs').existsSync;process.exit(f('lib/A.ts')&&!f('lib/OK.ts')?1:0)"`;
  const merged = (p: ReturnType<typeof project>) => p.g(['branch', '--contains', 'queue/A', '--list', 'develop']) !== '';

  it('red at receive: merge stops, nothing is merged, also when receive and merge are run in a row', () => {
    const p = project({ gates: { quick: [TRACK_RED] } });
    p.g(['config', 'user.name', 'Queue Owner']);
    p.g(['config', 'user.email', 'owner@company.no']);
    p.report('A', `${RES}\n`);
    expect(p.run('receive', 'A').code).toBe(1);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(1);
    expect(r.error).toContain('The quick gates were red on this exact commit');
    expect(r.error).toContain('--force-red-gate');
    expect(merged(p)).toBe(false);
  });

  it('a commit after the red result: merge checks the new commit itself (gateEvidence.mode own, owner decision B2)', () => {
    const p = project({ gates: { quick: [TRACK_RED] } });
    p.g(['config', 'user.name', 'Queue Owner']);
    p.g(['config', 'user.email', 'owner@company.no']);
    p.report('A', `${RES}\n`);
    expect(p.run('receive', 'A').code).toBe(1);
    // The fix round's resume detached the old worktree (WT-FREE-B); the new agent's prepare-track --continue re-attaches it.
    p.g(['switch', '-q', 'queue/A'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'OK.ts'), 'export const ok = 1;\n');
    p.g(['add', '--', 'lib/OK.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'fix'], p.worktree);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.out).toContain('GATES (merge) for A');
    expect(r.error).not.toContain('The quick gates were red');
    expect(merged(p)).toBe(true);
  });

  it('gateEvidence.mode off: a commit after the red result needs a new receive, and then the merge goes on', () => {
    // gates=- : under off a track's gates=OK would be taken as given, so receive runs them only without that claim.
    const RES_NO = RES.replace('gates=OK', 'gates=-');
    const p = project({ gates: { quick: [TRACK_RED] }, gateEvidence: { mode: 'off' } });
    p.g(['config', 'user.name', 'Queue Owner']);
    p.g(['config', 'user.email', 'owner@company.no']);
    p.report('A', `${RES_NO}\n`);
    expect(p.run('receive', 'A').code).toBe(1);
    // The fix round's resume detached the old worktree (WT-FREE-B); the new agent's prepare-track --continue re-attaches it.
    p.g(['switch', '-q', 'queue/A'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'OK.ts'), 'export const ok = 1;\n');
    p.g(['add', '--', 'lib/OK.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'fix'], p.worktree);
    const stopped = p.run('merge', 'A', '--without-fill');
    expect(stopped.code).toBe(1);
    expect(stopped.error).toContain('have not been checked');
    expect(merged(p)).toBe(false);
    p.report('A-r1', `${RES_NO}\n`);
    expect(p.run('receive', 'A').code).toBe(0);
    expect(p.find().gate_check).toMatchObject({ ok: true });
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.error).not.toContain('The quick gates were red');
    expect(merged(p)).toBe(true);
  });

  it('--force-red-gate passes the stop and is logged', () => {
    const p = project({ gates: { quick: [TRACK_RED] } });
    p.g(['config', 'user.name', 'Queue Owner']);
    p.g(['config', 'user.email', 'owner@company.no']);
    p.report('A', `${RES}\n`);
    expect(p.run('receive', 'A').code).toBe(1);
    const r = p.run('merge', 'A', '--without-fill', '--force-red-gate');
    expect(r.out).toContain('WARNING: --force-red-gate');
    expect(fs.readFileSync(p.timeLog, 'utf8')).toContain('gate-red-overridden');
    expect(merged(p)).toBe(true);
  });

  it('a project that removed its quick gates is not stopped by an old red result', () => {
    const p = project({ gates: { quick: [TRACK_RED] } });
    p.g(['config', 'user.name', 'Queue Owner']);
    p.g(['config', 'user.email', 'owner@company.no']);
    p.report('A', `${RES}\n`);
    expect(p.run('receive', 'A').code).toBe(1);
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3 }));
    expect(p.run('receive', 'A').code).toBe(0);
    expect(p.find()).not.toHaveProperty('gate_check');
  });
});
