// =============================================================
// quarantine.test.ts: the flaky-test quarantine (lib/quarantine.js, gates.quarantine 'off' by default or 'report').
//
// Why: main's full gate went red on load alone (FR-24, FR-54, FR-55). A known flaky test may be quarantined by the owner
// with a reason and an expiry; a red only in such tests is reported, not blocking, and anything else stays red.
// Acceptance (FLAKY-Q): only quarantined fails = green with a note; one real failure = red; expired entry = red;
// setting off = today's behaviour.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const require = createRequire(import.meta.url);
const Q = require('../../../../plugin/scripts/orchestrator/lib/quarantine.js');

const DAY = '2026-12-11';
const FLAKY = 'tests/orchestrator/__tests__/slow.test.ts';
const REAL = 'tests/orchestrator/lib/__tests__/real.test.ts';
const entry = (over: Record<string, unknown> = {}) => ({ test: FLAKY, reason: 'wall-clock under load (FR-54)', added_by: 'owner', expires: '2026-12-31', ...over });
const CMD = 'npx vitest run';

// A plain vitest red: failing tests only, nothing else in the output.
const TESTS_RED = [' FAIL  slow.test.ts > waits', ' Test Files  1 failed | 11 passed (12)', '      Tests  1 failed | 299 passed (300)'].join('\n');

function run(files: Record<string, string[] | null>, opts: Record<string, unknown> = {}) {
  return Q.decide({
    mode: 'report',
    failed: Object.keys(files),
    filesOf: (c: string) => files[c],
    outputOf: () => TESTS_RED,
    entries: [entry()],
    day: DAY,
    ...opts,
  });
}

const RPC_OUT = [
  ' ✓ a.test.ts (3 tests) 20ms',
  '⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯',
  'Error: [vitest-worker]: Timeout calling "onTaskUpdate" with "[]"',
  ' Test Files  12 passed (12)',
  '      Tests  300 passed (300)',
  '     Errors  1 error',
].join('\n');

describe('the setting', () => {
  it('is off by default and for any value but report', () => {
    expect(Q.setup({}).mode).toBe('off');
    expect(Q.setup({ gates: {} }).mode).toBe('off');
    expect(Q.setup({ gates: { quarantine: true } }).mode).toBe('off');
    expect(Q.setup({ gates: { quarantine: 'report' } }).mode).toBe('report');
  });

  it('off: today\'s behaviour, a red only in a quarantined test stays red, with no lines', () => {
    const r = Q.decide({ mode: 'off', failed: [CMD], filesOf: () => [FLAKY], entries: [entry()], day: DAY });
    expect(r.green).toBe(false);
    expect(r.lines).toEqual([]);
    expect(r.files).toEqual([]);
  });

  it('off through applyToRun does not even read the list', () => {
    const r = Q.applyToRun({ config: { gates: {} }, folder: '/does/not/exist', failed: [CMD], filesOf: () => [FLAKY] });
    expect(r.green).toBe(false);
    expect(r.lines).toEqual([]);
  });
});

describe('decide (report)', () => {
  it('only quarantined fails: green with a note naming the file, owner, expiry and reason', () => {
    const r = run({ [CMD]: [FLAKY] });
    expect(r.green).toBe(true);
    expect(r.files).toEqual([FLAKY]);
    expect(r.lines.join('\n')).toMatch(/QUARANTINE: the only red test file is quarantined: .*slow\.test\.ts \(owner owner, expires 2026-12-31: wall-clock/);
    expect(r.lines.join('\n')).toMatch(/does not prove those tests pass/);
  });

  it('one real failure beside a quarantined one: red, and the lines say which is not quarantined', () => {
    const r = run({ [CMD]: [FLAKY, REAL] });
    expect(r.green).toBe(false);
    expect(r.files).toEqual([]);
    expect(r.lines.join('\n')).toMatch(/real\.test\.ts is not; the run stays red/);
  });

  it('a real failure in another command keeps the whole run red (all or nothing)', () => {
    expect(run({ [CMD]: [FLAKY], 'npm run lint': null }).green).toBe(false);
  });

  it('review M2: a command red for a non-test reason is never cleared, even when all its red files are quarantined', () => {
    const coverage = `${TESTS_RED}\nERROR: Coverage for lines (80%) does not meet global threshold (90%)`;
    const unhandled = `${TESTS_RED.replace(' Test Files', 'TypeError: x is not a function\n Test Files')}\n     Errors  1 error`;
    const lintAfter = `${TESTS_RED}\nError: 3 problems (3 errors, 0 warnings)`;
    for (const out of [coverage, unhandled, lintAfter, 'eslint: 3 errors', null]) {
      const r = run({ [CMD]: [FLAKY] }, { outputOf: () => out });
      expect(r.green, String(out)).toBe(false);
      expect(r.lines.join('\n')).toMatch(/is red for more than its failing test files/);
    }
    expect(Q.testsOnlyRed(TESTS_RED)).toBe(true);
    expect(Q.otherFailure(TESTS_RED)).toBe(false);
  });

  it('an expired entry counts as not quarantined: red, and named', () => {
    const r = run({ [CMD]: [FLAKY] }, { entries: [entry({ expires: '2026-12-10' })] });
    expect(r.green).toBe(false);
    expect(r.expired.map((e: { test: string }) => e.test)).toEqual([FLAKY]);
    expect(r.lines.join('\n')).toMatch(/expired on 2026-12-10/);
  });

  it('an entry is valid through its expiry day', () => {
    expect(run({ [CMD]: [FLAKY] }, { entries: [entry({ expires: DAY })] }).green).toBe(true);
  });

  it('unknown failing files, a time-out or a stopped run never turn green', () => {
    expect(run({ [CMD]: null }).green).toBe(false);
    expect(run({ [CMD]: [] }).green).toBe(false);
    expect(run({ [CMD]: [FLAKY] }, { notEligible: () => true }).green).toBe(false);
    expect(run({ [CMD]: [FLAKY] }, { timedOut: true }).green).toBe(false);
  });

  it('matches a test id written with backslashes or a leading ./', () => {
    expect(run({ [CMD]: [FLAKY] }, { entries: [entry({ test: `./${FLAKY.replace(/\//g, '\\')}` })] }).green).toBe(true);
  });

  it('an entry missing a field is ignored and named; the red stands', () => {
    const { entries, invalid } = Q.parse({ entries: [{ test: FLAKY, reason: 'x', expires: '2026-12-31' }, entry({ expires: '2026-02-30' })] });
    expect(entries).toEqual([]);
    expect(invalid.map((i: { why: string }) => i.why)).toEqual(['missing added_by', 'expires "2026-02-30" is not a YYYY-MM-DD date']);
    const r = run({ [CMD]: [FLAKY] }, { entries, invalid });
    expect(r.green).toBe(false);
    expect(r.lines.filter((l: string) => l.includes('ignored'))).toHaveLength(2);
  });
});

describe('the load note (vitest worker RPC timeouts, no failing test)', () => {
  it('recognises an RPC-timeout-only run and not a run with a failing test', () => {
    expect(Q.rpcTimeoutOnly(RPC_OUT)).toBe(true);
    expect(Q.rpcTimeoutOnly(RPC_OUT.replace('300 passed (300)', '1 failed | 299 passed (300)'))).toBe(false);
    expect(Q.rpcTimeoutOnly(`${RPC_OUT}\n FAIL  a.test.ts > x`)).toBe(false);
    expect(Q.rpcTimeoutOnly(' Test Files  1 failed (1)\n      Tests  1 failed (1)')).toBe(false);
  });

  it('report: such a command is a load note, not a test failure', () => {
    const r = run({ [CMD]: [] }, { outputOf: () => RPC_OUT });
    expect(r.green).toBe(true);
    expect(r.loadNotes).toEqual([CMD]);
    expect(r.lines.join('\n')).toMatch(/LOAD NOTE: .*RPC timeouts/);
  });

  it('review M1: a real unhandled error or a coverage failure beside an RPC timeout is not a load note', () => {
    const extra = RPC_OUT.replace('Errors  1 error', 'Errors  2 errors').replace(
      'Error: [vitest-worker]',
      'TypeError: Cannot read properties of undefined\nError: [vitest-worker]',
    );
    expect(Q.rpcTimeoutOnly(extra)).toBe(false);
    expect(Q.rpcTimeoutOnly(RPC_OUT.replace('Errors  1 error', 'Errors  2 errors'))).toBe(false);
    expect(Q.rpcTimeoutOnly(`${RPC_OUT}\nERROR: Coverage for lines (80%) does not meet global threshold (90%)`)).toBe(false);
    expect(run({ [CMD]: [] }, { outputOf: () => extra }).green).toBe(false);
  });

  it('off: an RPC timeout stays red', () => {
    expect(Q.decide({ mode: 'off', failed: [CMD], filesOf: () => [], outputOf: () => RPC_OUT }).green).toBe(false);
  });
});

describe('the list file and pulse', () => {
  let dir = '';
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = '';
  });
  const folderWith = (content: string | null) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quarantine-'));
    if (content != null) fs.writeFileSync(path.join(dir, Q.FILE_NAME), content);
    return dir;
  };
  const NOW = Date.parse(`${DAY}T12:00:00Z`);

  it('applyToRun reads <folder>/quarantine.json (plain array too) and goes green only on its entries', () => {
    const folder = folderWith(JSON.stringify([entry()]));
    const r = Q.applyToRun({ config: { gates: { quarantine: 'report' } }, folder, now: NOW, failed: [CMD], filesOf: () => [FLAKY], outputOf: () => TESTS_RED });
    expect(r.green).toBe(true);
  });

  it('a missing or broken file is no quarantine: the red stands', () => {
    const cfg = { gates: { quarantine: 'report' } };
    expect(Q.applyToRun({ config: cfg, folder: folderWith(null), now: NOW, failed: [CMD], filesOf: () => [FLAKY] }).green).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
    const broken = Q.applyToRun({ config: cfg, folder: folderWith('{ nope'), now: NOW, failed: [CMD], filesOf: () => [FLAKY] });
    expect(broken.green).toBe(false);
    expect(broken.lines.join('\n')).toMatch(/not valid JSON/);
  });

  it('pulse names an expired entry, only while the setting is on', () => {
    const folder = folderWith(JSON.stringify({ entries: [entry({ expires: '2026-12-01' }), entry({ test: REAL })] }));
    const items = Q.pulseItems({ config: { gates: { quarantine: 'report' } }, folder, now: NOW });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatch(/^QUARANTINE 1 expired \(.*slow\.test\.ts, 2026-12-01\)/);
    expect(Q.pulseItems({ config: { gates: {} }, folder, now: NOW })).toEqual([]);
  });
});
