// =============================================================
// redteam/receiveGateBudget-cli.test.ts: the quick gate receive runs gets QUEUE_GATE_BASE, the track's fork point (GT-1
// item 4).
//
// Why (FR-26, FR-31): `scripts/test-changed.mjs --gate` compares the branch against QUEUE_GATE_BASE. A receive run that
// gave it none fell back to the whole suite ("no gate base (QUEUE_GATE_BASE)"), about 55 min against a 900 s budget. The
// quick gate receive starts in the track's worktree must see the fork point, so the diff is the branch's own change.
// The merge step passes --track-base itself (cli/merge/mergeSteps.mjs; __tests__/gateBaseEnvFlow.test.ts).
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, tmp } from './project';

describe('receive gives its quick gate the gate base', () => {
  it('QUEUE_GATE_BASE is the fork point of the track branch, so the diff to compare is the branch\'s own change', () => {
    const dir = tmp('gt1-base-');
    const seen = path.join(dir, 'base');
    const gate = path.join(dir, 'gate.cjs');
    fs.writeFileSync(gate, "require('fs').writeFileSync(process.argv[2], String(process.env.QUEUE_GATE_BASE || 'unset'));\n");
    const p = project({ gates: [`node "${gate}" "${seen}"`], tasks: [task('A')] });
    p.localDelivers('A');
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    const base = fs.readFileSync(seen, 'utf8');
    expect(base).toBe(p.g(['rev-parse', 'main']));
    // What test-changed --gate then compares: exactly the track's commit.
    expect(p.g(['diff', '--name-only', `${base}...queue/A`])).toBe('lib/A.ts');
  }, 240_000);
});
