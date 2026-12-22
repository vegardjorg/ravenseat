// =============================================================
// baseHealthPathRows.test.ts: { cmd, paths } gate rows in the base gate (lib/baseHealth.js baseGateSetup, skipEvidence;
// AUDIT-1812D-FLOW-1 part f). A row in gates.quick was left out of the base gate without a word. Pure: no process.
// =============================================================
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const BH = require('../../../../plugin/scripts/orchestrator/lib/baseHealth.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const E2E = { cmd: 'npm run e2e', paths: ['web/'] };

describe('baseGateSetup with path rows', () => {
  it('keeps a { cmd, paths } row as a command, and gives the rows too', () => {
    const s = BH.baseGateSetup({ gates: { quick: [' npm test ', E2E, '', null, { paths: ['x'] }] } });
    expect(s.commands).toEqual(['npm test', 'npm run e2e']);
    expect(s.rows).toEqual([{ cmd: 'npm test', paths: null }, E2E]);
    expect(s.sameAsQuick).toBe(true);
    expect(BH.baseGateSetup({ gates: { quick: [E2E] } }).enabled).toBe(true);
  });

  it('is not the quick gates when the base gate always runs a command the quick gates may skip', () => {
    expect(BH.baseGateSetup({ gates: { quick: [E2E] }, baseGate: { commands: [E2E.cmd] } }).sameAsQuick).toBe(false);
  });
});

describe('skipEvidence with path rows', () => {
  const tip = 'b'.repeat(40);
  const run = { kind: 'quick', sha: tip, ok: true, clean: true, gates: ['npm test'], path_skipped: ['npm run e2e'], time: 't' };
  const skip = (changed: string[] | null | undefined, commands: unknown[] = ['npm test', E2E]) =>
    BH.skipEvidence({ newTip: tip, trackTip: tip, treeOf: () => null, rows: [run], commands, changed }).skip;

  it('a row skipped for its paths counts only when the changed files are known and none is under them', () => {
    expect(skip(['docs/a.md'])).toBe(true);
    expect(skip(['docs/a.md', 'web/app.ts'])).toBe(false);
    for (const unknown of [null, undefined, []]) expect(skip(unknown)).toBe(false);
    expect(skip(['docs/a.md'], ['npm test', E2E.cmd])).toBe(false);
  });

  // The merge steps need git and a lock, so the call site is pinned in its source.
  it('the merge passes the rows and the files changed since the merge base, and no base on a resume', () => {
    const s = readFileSync(join(__dirname, '../../../../plugin/scripts/orchestrator/cli/merge/mergeSteps.mjs'), 'utf8');
    expect(s).toContain('...trackEvidenceQuery({ rows: BASE_SETUP.rows }, trackTip, { base: resume ? null : separator })');
  });
});
