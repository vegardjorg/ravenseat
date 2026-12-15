// =============================================================
// gateProposeGreen.test.ts: GATE-PROPOSE-GREEN-1 (FR-90). A GREEN gate summary or a gate timeout written after `GATE`
// is no known bug, so receive (cli/merge/receiveRecord.mjs, through lib/knownBugGate.js parseGate) proposes no gate task
// from it; a GATE line that names a failing finding still gives one. Pure logic, no process.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const KB = require('../../../../plugin/scripts/orchestrator/lib/knownBugGate.js');

// The exact summary GATE-14 was proposed from (PLAN-1's track, 14.12), as the track wrote it after GATE.
const GATE_14 = 'GATE: precheck GREEN (eslint 6 s, ...). Targeted tests GREEN: 3 files, 41 tests.';

describe('no gate proposal from a gate result (GATE-PROPOSE-GREEN-1)', () => {
  it('the GATE-14 GREEN summary is no known bug', () => {
    expect(KB.parseGate(GATE_14)).toBeNull();
    expect(KB.parseGate(`# Result\n\n${GATE_14}\n`)).toBeNull();
    expect(KB.parseGateLine(GATE_14)).toBeNull();
  });

  it('a gate timeout is no known bug', () => {
    // The first is receive's own line (cli/merge/receiveChecks.mjs), as a track reply may quote it.
    for (const line of ["GATE TIMEOUT: A's quick gates stopped at the time budget with no failing test", 'GATE TIMEOUT after 30 min (receive quick gate)','GATE: quick gate TIMED OUT, no failing test', 'GATE NOT COMPLETED (exit 3)'])
      expect(KB.parseGate(line), line).toBeNull();
  });

  it('other green results are none either', () => {
    for (const line of ['GATE: all checks PASSED', 'GATE precheck OK'])
      expect(KB.parseGate(line), line).toBeNull();
  });

  it('a red finding still gives a proposal, old and new form', () => {
    expect(KB.parseGate('GATE a fetch result used without checking the error @ src/api.js:42')).toEqual({
      title: 'a fetch result used without checking the error',
      where: 'src/api.js:42',
    });
    const fresh = KB.parseGate('GATE unchecked-error @ src/api.js:42 | the fetch error is dropped');
    expect(fresh?.class).toBe('unchecked-error');
    expect(fresh?.where).toBe('src/api.js:42');
    expect(KB.parseGate('GATE: precheck RED (eslint no-unused-vars @ src/a.js:3) where GREEN was claimed')?.title).toMatch(/RED/);
  });

  it('plain lower-case words about timeouts or green are still a failure class', () => {
    expect(KB.parseGate('GATE a timeout that hides a red test @ scripts/gates.mjs:10')?.title).toBe('a timeout that hides a red test');
    expect(KB.parseGate('GATE a green run read from a stale cache')?.title).toBe('a green run read from a stale cache');
  });
});
