// =============================================================
// autonomyFix.test.ts: lib/autonomy.js transition #4 (GATE-AUTO-FIXPREP, PL-AUTONOMY-1 step 6).
//
// Locks: (1) a red that is also red on base gives no action (TOKEN-5, WIRE-MAIN-1); (2) unknown failing files give no
// action; (3) a red proven the track's own (the failing files green on the current base tip in gate evidence) gives one
// fix round 1 and a NOOP the second time; (4) round 2 or later, a moved tip, more than one red command, a missing
// prepared file or no base proof: a skip; (5) the switch off gives nothing.
// Pure logic only: no process is started and no file is written.
// =============================================================
import { describe, expect, it } from 'vitest';

const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js');
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');

const TIP = 'abc123'.padEnd(40, 'a');
const BASE = 'def456'.padEnd(40, 'b');
const TEST_CMD = 'node scripts/test-changed.mjs --gate';
const cfg = { gates: { quick: ['npm run lint', TEST_CMD], full: ['npm run lint', 'node scripts/test-phases.mjs'] } };
const setup = GE.setupHash(cfg.gates);
const FILE = 'tests/a.test.ts';

const quickRed = (o: Record<string, unknown> = {}) => ({
  id: 'q1', writer: 'orchestrator', sha: TIP, setup_hash: setup, kind: 'quick', ok: false, exit: 1, clean: true,
  gates: cfg.gates.quick, failed: [TEST_CMD], ...o,
});
const fullOnBase = (o: Record<string, unknown> = {}) => ({
  id: 'f1', writer: 'orchestrator', sha: BASE, setup_hash: setup, kind: 'full', ok: true, exit: 0, clean: true,
  gates: cfg.gates.full, failed: [], ...o,
});
const task = (o: Record<string, unknown> = {}) => ({
  id: 'T-1',
  status: 'review',
  branch: 'queue/T-1',
  blocks: [{ code: 'gate-red', from: '2026-12-15T10:00:00.000Z' }],
  result: { status: 'DONE', ownerQuestions: 0 },
  gate_check: { ok: false, kind: 'quick', tip: TIP, evidence_id: 'q1', file: 'gates-T-1.md' },
  resumed: [{ round: 1, reason: 'fix', mode: 'new', from: ['done_when'] }],
  attempts: [{ round: 1, state: 'reserved' }],
  ...o,
});
const red = (o: Record<string, unknown> = {}) => ({ id: 'T-1', tip: TIP, base: BASE, failing: [FILE], entry: quickRed(), prepared: 'C:/s/prompt-T-1-r1.md', ...o });
const facts = (o: Record<string, unknown> = {}) => ({ mode: 'safe', reds: [red()], memory: [], entries: [quickRed(), fullOnBase()], cfg, baseHealth: null, ...o });
const one = (t: object, f: object) => AU.decideFix({ tasks: [t] }, f)[0];

describe('the switch', () => {
  it('off (or unknown) gives no action at all', () => {
    expect(AU.decideFix({ tasks: [task()] }, facts({ mode: 'off' }))).toEqual([]);
    expect(AU.decideFix({ tasks: [task()] }, facts({ mode: 'yes' }))).toEqual([]);
  });
});

describe('a red that is also red on base, or unknown failing files: no action', () => {
  it('the full gate on the base tip failed the same file: red on base too', () => {
    const a = one(task(), facts({ entries: [quickRed(), fullOnBase({ ok: false, exit: 1, failed: ['node scripts/test-phases.mjs'], failing_files: [FILE] })] }));
    expect(a.kind).toBe('skip');
    expect(a.reason).toMatch(/red on base too/);
  });
  it('base-health.json records the base tip red', () => {
    const a = one(task(), facts({ baseHealth: { tip: BASE, status: 'red' } }));
    expect(a.kind).toBe('skip');
    expect(a.reason).toMatch(/base-health/);
  });
  it('a red full gate on base that names other files is still no proof', () => {
    const a = one(task(), facts({ entries: [quickRed(), fullOnBase({ ok: false, exit: 1, failed: ['x'], failing_files: ['tests/other.test.ts'] })] }));
    expect(a.kind).toBe('skip');
    expect(a.reason).toMatch(/not proven green/);
  });
  it('no gate evidence on the base tip', () => {
    const a = one(task(), facts({ entries: [quickRed()] }));
    expect(a.kind).toBe('skip');
    expect(a.reason).toMatch(/no trusted gate evidence/);
  });
  it('a green full run on an older base commit proves nothing for the current one', () => {
    const a = one(task(), facts({ entries: [quickRed(), fullOnBase({ sha: '9'.repeat(40) })] }));
    expect(a.kind).toBe('skip');
  });
  it('a legacy or other-setup full entry on base is not trusted', () => {
    const legacy = fullOnBase();
    delete (legacy as Record<string, unknown>).writer;
    delete (legacy as Record<string, unknown>).setup_hash;
    expect(one(task(), facts({ entries: [quickRed(), legacy] })).kind).toBe('skip');
    expect(one(task(), facts({ entries: [quickRed(), fullOnBase({ setup_hash: 'other' })] })).kind).toBe('skip');
  });
  it('unknown failing files (null or empty) give no action', () => {
    expect(one(task(), facts({ reds: [red({ failing: null })] })).reason).toMatch(/not known/);
    expect(one(task(), facts({ reds: [red({ failing: [] })] })).reason).toMatch(/not known/);
  });
  it('more than MAX_FIX_FILES failing files give no action', () => {
    const many = ['a', 'b', 'c', 'd'].map((x) => `tests/${x}.test.ts`);
    expect(one(task(), facts({ reds: [red({ failing: many })] })).kind).toBe('skip');
  });
  it('a red lint beside the red tests (two red commands) gives no action', () => {
    const a = one(task(), facts({ reds: [red({ entry: quickRed({ failed: ['npm run lint', TEST_CMD] }) })] }));
    expect(a.kind).toBe('skip');
    expect(a.reason).toMatch(/2 gate commands/);
  });
});

describe('a proven track-only red: one prepared round 1, then a NOOP', () => {
  it('a green full run on the base tip proves the files green: fix round 1', () => {
    const a = one(task(), facts());
    expect(a).toMatchObject({ kind: 'fix', taskId: 'T-1', headSha: TIP, key: `fix:T-1:${TIP}`, round: 1, files: [FILE], prepared: 'C:/s/prompt-T-1-r1.md', base: BASE });
    expect(a.proof).toMatch(/full gate GREEN/);
  });
  it('the same key a second time is a NOOP', () => {
    const a = one(task(), facts());
    const entry = AU.entryFor(a, { now: 0, base: BASE });
    expect(entry.kind).toBe('auto-fix-prep');
    const b = one(task(), facts({ memory: [entry] }));
    expect(b).toMatchObject({ kind: 'noop', taskId: 'T-1', key: a.key });
  });
  it('a green delta run on the base tip that ran the files is proof too', () => {
    const delta = { id: 'd1', writer: 'orchestrator', sha: BASE, setup_hash: setup, kind: 'delta', ok: true, exit: 0, clean: true, clean_after: true, base: '1'.repeat(40), gates: cfg.gates.quick, failed: [], ran_files: [FILE, 'tests/b.test.ts'] };
    const a = one(task(), facts({ entries: [quickRed(), delta] }));
    expect(a.kind).toBe('fix');
    expect(a.proof).toMatch(/delta GREEN/);
    expect(one(task(), facts({ entries: [quickRed(), { ...delta, ran_files: ['tests/b.test.ts'] }] })).kind).toBe('skip');
  });
});

describe('commandSection: the red command\'s own output in the receive log', () => {
  const DCL = require('../../../../plugin/scripts/orchestrator/lib/deltaClass.js');
  const vitestRed = [
    ` ❯ ${FILE} (2 tests | 1 failed) 3ms`,
    ` FAIL  ${FILE} > x`,
    ' Test Files  1 failed | 2 passed (3)',
    '      Tests  1 failed | 9 passed (10)',
  ].join('\n');
  const log = [
    'gates --quick --evidence',
    'in C:/w',
    '',
    '===== npm run lint (exit 0, 5 s) =====',
    'lint ok',
    '',
    `===== ${TEST_CMD} (exit 1, 20 s) =====`,
    'first run output',
    '',
    `===== ${TEST_CMD} (rerun, exit 1, 9 s) =====`,
    vitestRed,
    '',
    `===== red gate digest: ${TEST_CMD} (lib/outputTrim.js; the full output is above in this log) =====`,
    ' FAIL  tests/other.test.ts > y',
  ].join('\n');
  it('takes the last section of the command, up to the next header (never the digest or another command)', () => {
    const s = AU.commandSection(log, TEST_CMD);
    expect(s).toContain(`FAIL  ${FILE}`);
    expect(s).not.toContain('first run output');
    expect(s).not.toContain('tests/other.test.ts');
    expect(AU.commandSection(log, 'npm run lint')).toBe('lint ok\n');
    expect(AU.commandSection(log, 'npm test')).toBeNull();
    expect(AU.commandSection(null, TEST_CMD)).toBeNull();
  });
  it('the section read by failingTestFiles gives the files decideFix acts on', () => {
    const failing = DCL.failingTestFiles(AU.commandSection(log, TEST_CMD));
    expect(failing).toEqual([FILE]);
    expect(one(task(), facts({ reds: [red({ failing })] })).kind).toBe('fix');
  });
});

describe('round 1 only, and only the red as it is now', () => {
  it('round 2 or later is always the orchestrator\'s', () => {
    const t = task({ resumed: [{ round: 1, reason: 'fix', from: ['done_when'] }, { round: 2, reason: 'fix', from: ['done_when'] }] });
    expect(one(t, facts()).reason).toMatch(/only fix round 1/);
  });
  it('a round 1 a reviewer caused (not receive) is not sent', () => {
    expect(one(task({ resumed: [{ round: 1, reason: 'fix', from: ['reviewer'] }] }), facts()).kind).toBe('skip');
  });
  it('a round 1 that has started already is not sent', () => {
    expect(one(task({ attempts: [{ round: 1, state: 'running' }] }), facts()).reason).toMatch(/started already/);
  });
  it('a branch that moved after the red receive', () => {
    expect(one(task(), facts({ reds: [red({ tip: 'f'.repeat(40) })] })).reason).toMatch(/moved/);
  });
  it('no prepared round file, no evidence entry, a tampered or timed-out run', () => {
    expect(one(task(), facts({ reds: [red({ prepared: null })] })).reason).toMatch(/prepared/);
    expect(one(task(), facts({ reds: [red({ entry: null })] })).reason).toMatch(/evidence entry/);
    expect(one(task(), facts({ reds: [red({ entry: quickRed({ tampered: true }) })] })).kind).toBe('skip');
    expect(one(task({ gate_check: { ok: false, kind: 'quick', tip: TIP, timed_out: true } }), facts()).kind).toBe('skip');
  });
  it('cicd-RV31: a red entry not written by the gate runner, of another setup, legacy, or for another commit', () => {
    expect(one(task(), facts({ reds: [red({ entry: quickRed({ writer: 'someone' }) })] })).reason).toMatch(/not trusted/);
    expect(one(task(), facts({ reds: [red({ entry: quickRed({ setup_hash: 'other' }) })] })).reason).toMatch(/not trusted/);
    const legacy = quickRed();
    delete (legacy as Record<string, unknown>).writer;
    expect(one(task(), facts({ reds: [red({ entry: legacy })] })).reason).toMatch(/not trusted/);
    expect(one(task(), facts({ reds: [red({ entry: quickRed({ sha: BASE }) })] })).reason).toMatch(/another commit/);
    // The clean case still sends the round.
    expect(one(task(), facts()).kind).toBe('fix');
  });
  it('PARTIAL, owner questions, no gate-red block or not in review', () => {
    expect(one(task({ delivered_partial: true }), facts()).kind).toBe('skip');
    expect(one(task({ result: { status: 'DONE', ownerQuestions: 1 } }), facts()).kind).toBe('skip');
    expect(one(task({ blocks: [] }), facts()).kind).toBe('skip');
    expect(one(task({ status: 'running' }), facts()).kind).toBe('skip');
  });
});
