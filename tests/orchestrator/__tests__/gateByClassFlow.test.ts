// =============================================================
// gateByClassFlow.test.ts: gates.byClass at receive and merge (GL-6, lib/gateClass.js via cli/merge/evidence.mjs
// trackGates).
//
// Locks: (1) a K track runs the K list at receive, and merge matches the evidence against that same list, so the green
// receive is not run again at merge; (2) a K track whose git diff touches a protected path (CLAUDE.md, on the floor)
// runs the D+ list, and the GATES line names the rule. Runs queue.mjs against the temporary queue and git repo of
// helpers/queueGateEvidenceProject.ts (task A is class K). The gates are tiny `node -e` scripts.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { RES, project, registerTempCleanup } from './helpers/queueGateEvidenceProject';

registerTempCleanup();

const QUICK = `node -e "process.exit('quick-list'?0:1)"`;
const K_LIST = `node -e "process.exit('k-list'?0:1)"`;
const D_PLUS = `node -e "process.exit('dplus-list'?0:1)"`;
const byClass = { K: [K_LIST], 'D+': [D_PLUS] };

describe('gates.byClass at receive and merge', () => {
  it('a K track received green on its K list is merged without a gate rerun', () => {
    const p = project({ gates: { quick: [QUICK], byClass } });
    p.g(['config', 'user.name', 'Queue Owner']);
    p.g(['config', 'user.email', 'owner@company.no']);
    p.report('A', `${RES}\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toContain(`GATES (receive) for A`);
    expect(r.out).toContain(K_LIST);
    expect(r.out).toContain('class K: gates.byClass.K');
    expect(r.out).not.toContain('quick-list');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.out).not.toContain('GATES (merge)');
    expect(m.out).toMatch(/Gates green at [0-9a-f]{12} \(quick, ravenseat's own run/);
    expect(p.g(['branch', '--contains', 'queue/A', '--list', 'develop'])).not.toBe('');
  });

  it('a K track touching a protected path runs the D+ list, and says why', () => {
    const p = project({ gates: { quick: [QUICK], byClass } });
    fs.writeFileSync(path.join(p.worktree, 'CLAUDE.md'), '# rules\n');
    p.g(['add', '--', 'CLAUDE.md'], p.worktree);
    p.g(['commit', '-q', '-m', 'docs: rules'], p.worktree);
    p.report('A', `${RES}\n`);
    const r = p.run('receive', 'A');
    expect(r.out).toContain(D_PLUS);
    expect(r.out).toContain('class K raised to D+ by protected path CLAUDE.md');
    expect(r.out).not.toContain('k-list');
  });

  // FINDINGS-PARSE-1 r1 (review M1): trackGates passes the project's migrations.folder to gatesForTask, so a file under
  // that folder raises a K track to D+ at receive; the same file without the setting is not a migration.
  const sqlTrack = (extra: Record<string, unknown>) => {
    const p = project({ gates: { quick: [QUICK], byClass }, ...extra });
    fs.mkdirSync(path.join(p.worktree, 'sql', 'up'), { recursive: true });
    fs.writeFileSync(path.join(p.worktree, 'sql', 'up', '1_a.sql'), 'select 1;\n');
    p.g(['add', '--', 'sql/up/1_a.sql'], p.worktree);
    p.g(['commit', '-q', '-m', 'sql: one step'], p.worktree);
    p.report('A', `${RES}\n`);
    return p.run('receive', 'A');
  };

  it('a file under the project-defined migrations.folder raises a K track to the D+ list', () => {
    const r = sqlTrack({ migrations: { folder: 'sql/up' } });
    expect(r.out, r.error).toContain(D_PLUS);
    expect(r.out).toContain('migration file sql/up/1_a.sql');
    expect(r.out).not.toContain('k-list');
  });

  it('the same file without migrations.folder stays on the K list', () => {
    const r = sqlTrack({});
    expect(r.out, r.error).toContain(K_LIST);
    expect(r.out).not.toContain('dplus-list');
  });
});
