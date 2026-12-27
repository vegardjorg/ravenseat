// =============================================================
// controlsUnit.test.ts: the pure rules behind cases that left __tests__/controlsFlow.test.ts (TEST-TRIM-1).
// The flow keeps three CLI smoke tests; what each removed case asserted is here or in controls.test.ts,
// knownBugGate.test.ts and zeroTests.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const C = require('../../../../plugin/scripts/orchestrator/lib/controls.js');
const KB = require('../../../../plugin/scripts/orchestrator/lib/knownBugGate.js');
const KS = require('../../../../plugin/scripts/orchestrator/lib/kickstart.js');
const ZT = require('../../../../plugin/scripts/orchestrator/lib/zeroTests.js');
/* eslint-enable @typescript-eslint/no-require-imports */

describe('the "no checks" warning at receive (noChecksLine)', () => {
  it('names the empty quick gate, the missing done command and the way out; quiet guidance keeps only the fact', () => {
    const line = C.noChecksLine('A');
    expect(line).toContain('A: NO CHECKS RAN');
    expect(line).toContain('/ravenseat:kickstart');
    expect(C.noChecksLine('A', { quiet: true })).toBe('A: no checks ran.');
  });
});

describe('the way to get checks (addChecks)', () => {
  const lines = (o?: { cli: string }) => [
    C.noChecksLine('A', o),
    C.verificationLine({ status: 'unverified', checks: [] }, o),
    C.verificationLine({ status: 'audited', checks: ['agent review'] }, o),
  ];
  it('names the command first and the slash command for Claude Code, with the CLI as the user runs it', () => {
    for (const line of lines()) expect(line).toContain('. ravenseat kickstart shows the next check to add, one step at a time (in Claude Code: /ravenseat:kickstart).');
    const cli = 'node scripts/orchestrator/queue.mjs';
    for (const line of lines({ cli })) {
      expect(line).toContain(`. ${cli} kickstart shows`);
      expect(line).not.toContain('ravenseat kickstart');
    }
  });
});

describe('gates.testCovers (a GATE line whose place the delivery tests)', () => {
  it('is always on (gates.testCovers retired in SETTINGS-CUT-B); a leftover false changes nothing', () => {
    expect(KB.testCoversOn({})).toBe(true);
    expect(KB.testCoversOn(undefined)).toBe(true);
    expect(KB.testCoversOn({ gates: { testCovers: false } })).toBe(true);
  });
});

describe('the quick gate test count (lr1 fix round 1 #1 and #2, lr2 #1)', () => {
  const ECHO_PKG = JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'echo Tests  5 passed' } });
  it('an echo gate beside a lint gate is a no-op, so its count never feeds tests_seen', () => {
    const lint = `node -e "console.log('lint: 0 problems')"`;
    const noOps = KS.noOpCommands([lint, 'echo Tests  5 passed'], null);
    expect(noOps).toEqual(['echo Tests  5 passed']);
    expect(ZT.runTestsSeen([[lint, null], ['echo Tests  5 passed', 5]], noOps)).toBeNull();
  });
  it('a track that makes its own test script an echo: npm test is a no-op through the script', () => {
    expect(KS.noOpCommands(['npm test'], ECHO_PKG)).toEqual(['npm test']);
  });
  it('npm test -- --run is not a shape noOpCommands knows, so its count feeds tests_seen (the diff rule keeps the light review on)', () => {
    expect(KS.noOpCommands(['npm test -- --run'], ECHO_PKG)).toEqual([]);
    expect(ZT.runTestsSeen([['npm test -- --run', 5]], [])).toBe(5);
  });
});
