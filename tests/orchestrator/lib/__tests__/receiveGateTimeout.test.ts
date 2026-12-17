// =============================================================
// receiveGateTimeout.test.ts: which receive gate run is no real red (RCV-1, cli/merge/receiveChecks.mjs waitGaveUp), and
// the pick line receive's wide probe reads (scripts/test-changed.mjs).
//
// Why: moved from redteam/fixPlateau-cli.test.ts (REDTEAM-SLIM-1), which ran each case as a whole project. A gate run
// that never ran a gate command (its wait for a gate queue slot or the evidence lock ran out: gates.mjs NOT COMPLETED,
// exit 3, no evidence) is neither green nor red, so receive writes no fix round for it. A run that lost its slot AFTER a
// failed test stays red. The receive end to end of a time-out is redteam/rt15-hanging-gate.test.ts.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const load = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs');

const NOT_COMPLETED = 'NOT COMPLETED: the wait for a gate queue slot ran out after 2 s; nothing ran.';

describe('waitGaveUp: a gate run that did not complete is no red (RCV-1 fix round 1, M3)', () => {
  it('exit 3, a NOT COMPLETED line and no evidence: the reason, so receive records a time-out and no fix round', async () => {
    const RC = await load();
    const why = RC.waitGaveUp({ record: { exit: 3 }, log: `GATES quick\n${NOT_COMPLETED}\n` });
    expect(why).toMatch(/the run did not complete/);
  });

  it('a run that lost its slot after a failed test (a FAIL line in the log) stays red', async () => {
    const RC = await load();
    const log = ` FAIL  lib/A.test.ts > adds two numbers\nNOT COMPLETED: this run lost its gate queue slot.\n`;
    expect(RC.waitGaveUp({ record: { exit: 3 }, log })).toBeNull();
  });

  it('any other run is no wait that gave up: an evidence entry, another exit, or no NOT COMPLETED line', async () => {
    const RC = await load();
    expect(RC.waitGaveUp({ record: { exit: 3, evidence_id: 'e1' }, log: NOT_COMPLETED })).toBeNull();
    expect(RC.waitGaveUp({ record: { exit: 1 }, log: NOT_COMPLETED })).toBeNull();
    expect(RC.waitGaveUp({ record: { exit: 3 }, log: 'all green' })).toBeNull();
    expect(RC.waitGaveUp(null)).toBeNull();
  });
});

// The probe's pick line is scripts/test-changed.mjs's own (this repository's, next to these tests): a change to its
// wording must show here.
const testChanged = path.resolve(__dirname, '..', '..', '..', '..', 'scripts', 'test-changed.mjs');
describe('the wide probe reads the pick line scripts/test-changed.mjs prints', () => {
  it('the FULL line and the "<n> of <total> test files" line', () => {
    const src = fs.readFileSync(testChanged, 'utf8');
    expect(src).toContain('console.log(`test:changed: ${pick.tests.length} of ${pick.total} test files (');
    expect(src).toContain('console.log(`test:changed: FULL: ${pick.reason}');
    // TC-CONFIG-1 put the old texts (`before`) into the call, cicd-RV7 the explicit gate flag, PERF-SMALL-1 (1bcd63aa1)
    // moved the call into graphRun (maxShare and gate computed there); the pick line above is unchanged.
    expect(src).toMatch(/selectTests\(\{ changed, files, (before: beforeTexts\(ref, changed\), )?maxShare: gate \? 1 : FULL_SHARE(, gate: !!gate)?(, cache)? \}\)|selectTests\(\{ changed, files, before: before\(\), maxShare, gate, cache \}\)/);
  });
});
