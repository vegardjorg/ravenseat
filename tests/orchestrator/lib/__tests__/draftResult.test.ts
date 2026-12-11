// =============================================================
// draftResult.test.ts: `ravenseat draft-result` (lib/draftResult.js, DRAFT-RESULT-1).
//
// Locks: (1) the gate value comes only from a gate row on exactly the branch tip with a clean tree (precheck for K/U,
// full for D/D+), red when that run was red, and TODO when there is none; (2) vitest/jest test counts are read from a
// log; (3) the skeleton has the provable RESULT fields, the commit list, the changed files, the gate lines and the test
// counts, and leaves status, summary and questions to the track; (4) it never writes status=DONE, whatever it is given.
// =============================================================
import { describe, expect, it } from 'vitest';

const DR = require('../../../../plugin/scripts/orchestrator/lib/draftResult.js');

const TIP = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const row = (o: Record<string, unknown>) => JSON.stringify({ event: 'gate', time: '2026-12-11T10:00:00.000Z', track: 'X-1', branch: 'queue/X-1', ok: true, exit: 0, gates: ['eslint'], failed: [], duration_s: 4, attempt: 1, ...o });

describe('gateRuns and gateFor', () => {
  it('reads only gate rows and skips broken lines', () => {
    const text = [row({ kind: 'precheck', sha: TIP, clean: true }), '{broken', JSON.stringify({ event: 'compact' }), ''].join('\n');
    expect(DR.gateRuns(text)).toHaveLength(1);
  });

  it('takes the newest run of the kind on exactly the tip, for this track', () => {
    const rows = DR.gateRuns(
      [
        row({ kind: 'precheck', sha: OLD, clean: true }),
        row({ kind: 'precheck', sha: TIP, clean: true, ok: false, exit: 1, failed: ['eslint'], time: '2026-12-11T10:01:00.000Z' }),
        row({ kind: 'precheck', sha: TIP, clean: true, time: '2026-12-11T10:02:00.000Z', attempt: 2 }),
        row({ kind: 'precheck', sha: TIP, clean: true, track: 'Y-1', branch: 'queue/Y-1', ok: false, exit: 1, time: '2026-12-11T10:03:00.000Z' }),
      ].join('\n'),
    );
    const r = DR.gateFor(rows, { track: 'X-1', branch: 'queue/X-1', sha: TIP, kind: 'precheck' });
    expect(r.ok).toBe(true);
    expect(r.attempt).toBe(2);
  });

  it('ignores a run with uncommitted changes, one on another commit, and the orchestrator evidence runs', () => {
    const rows = DR.gateRuns(
      [
        row({ kind: 'precheck', sha: TIP, clean: false }),
        row({ kind: 'precheck', sha: OLD, clean: true }),
        row({ kind: 'precheck', sha: TIP, clean: true, evidence: true }),
        row({ kind: 'precheck' }),
      ].join('\n'),
    );
    expect(DR.gateFor(rows, { track: 'X-1', branch: 'queue/X-1', sha: TIP, kind: 'precheck' })).toBeNull();
  });
});

describe('gatesValue', () => {
  const runs = (o: Record<string, unknown>) => DR.gateRuns(row({ sha: TIP, clean: true, ...o }));
  it('K: a green precheck on the tip is TARGETED, a red one RED, none TODO', () => {
    expect(DR.gatesValue({ cls: 'K', runs: runs({ kind: 'precheck' }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('TARGETED');
    expect(DR.gatesValue({ cls: 'K', runs: runs({ kind: 'precheck', ok: false, exit: 1 }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('RED');
    expect(DR.gatesValue({ cls: 'U', runs: [], track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('TODO');
  });
  it('D: only a full run on the tip proves OK; a precheck alone is not enough', () => {
    expect(DR.gatesValue({ cls: 'D', runs: runs({ kind: 'full' }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('OK');
    expect(DR.gatesValue({ cls: 'D+', runs: runs({ kind: 'precheck' }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('TODO');
  });
  it('a timed-out precheck is not green', () => {
    expect(DR.gatesValue({ cls: 'K', runs: runs({ kind: 'precheck', ok: false, exit: 3, timed_out: true }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('RED');
  });
});

describe('testCounts', () => {
  it('reads the last vitest summary, through colour codes and CRLF', () => {
    const log = '\u001b[2m Test Files \u001b[22m 1 passed (1)\r\n Tests  3 passed (3)\r\n...\r\n Test Files  2 failed | 5 passed (7)\r\n      Tests  2 failed | 40 passed | 1 skipped (43)\r\n';
    expect(DR.testCounts(log)).toEqual({ files: { passed: 5, failed: 2, skipped: 0, total: 7 }, tests: { passed: 40, failed: 2, skipped: 1, total: 43 } });
  });
  it('reads a jest summary', () => {
    expect(DR.testCounts('Test Suites: 2 passed, 2 total\nTests:       1 failed, 9 passed, 10 total\n').tests).toEqual({ passed: 9, failed: 1, skipped: 0, total: 10 });
  });
  it('null when no runner summary is in the text', () => {
    expect(DR.testCounts('eslint: no problems')).toBeNull();
    expect(DR.testCounts(null)).toBeNull();
  });
});

describe('migrRange', () => {
  it('first-last of the numbered migration files the branch adds, - otherwise', () => {
    const changed = [
      { status: 'A', path: 'db/migrations/0012_b.sql' },
      { status: 'A', path: 'db/migrations/0011_a.sql' },
      { status: 'M', path: 'src/x.js' },
    ];
    expect(DR.migrRange(changed, 'db/migrations')).toBe('0011-0012');
    expect(DR.migrRange(changed, null)).toBe('-');
    expect(DR.migrRange([{ status: 'M', path: 'db/migrations/0001_x.sql' }], 'db/migrations')).toBe('-');
  });
});

describe('buildDraft', () => {
  const base = {
    id: 'X-1',
    branch: 'queue/X-1',
    base: 'main',
    tip: TIP,
    commits: [
      { sha: TIP, subject: 'feat(X-1): the thing' },
      { sha: OLD, subject: 'test(X-1): red first' },
    ],
    changed: [
      { status: 'A', path: 'lib/x.js' },
      { status: 'M', path: 'lib/__tests__/x.test.ts' },
    ],
    gate: { value: 'TARGETED', run: { kind: 'precheck', ok: true, exit: 0, sha: TIP, clean: true, gates: ['eslint', 'related tests (vitest)'], failed: [], duration_s: 12.3, attempt: 2, time: '2026-12-11T10:02:00.000Z' } },
    tests: { source: 'C:/s/X-1/gates.log', counts: { files: { passed: 1, failed: 0, skipped: 0, total: 1 }, tests: { passed: 7, failed: 0, skipped: 0, total: 7 } } },
    migr: '-',
    acceptance: ['It does the thing', 'It never does the other thing'],
  };

  it('the first line is a RESULT line with the provable fields and TODO for the rest', () => {
    const text = DR.buildDraft(base);
    const first = text.split('\n')[0];
    expect(first).toBe('RESULT status=TODO branch=queue/X-1 commits=2 migr=- gates=TARGETED probe=TODO ownerQuestions=TODO edge=TODO');
  });

  it('lists the commits, the changed files, the gate run and the test counts', () => {
    const text = DR.buildDraft(base);
    expect(text).toContain(`- ${TIP.slice(0, 12)} feat(X-1): the thing`);
    expect(text).toContain('- A lib/x.js');
    expect(text).toContain('- M lib/__tests__/x.test.ts');
    expect(text).toMatch(/precheck GREEN on aaaaaaaaaaaa \(clean\), attempt 2, 12\.3 s: eslint, related tests \(vitest\)/);
    expect(text).toContain('Tests: 7 passed, 0 failed, 0 skipped (7 total); files: 1 passed, 0 failed (1 total). From C:/s/X-1/gates.log');
    expect(text).toMatch(/## Owner questions\n/);
    expect(text).toMatch(/## Assumptions\n/);
    expect(text).toContain('1. It does the thing: TODO MET|NOT MET|UNCLEAR');
  });

  it('says what is missing instead of guessing', () => {
    const text = DR.buildDraft({ ...base, gate: { value: 'TODO', run: null }, tests: null, commits: [], changed: [], acceptance: null });
    expect(text.split('\n')[0]).toContain('commits=0');
    expect(text.split('\n')[0]).toContain('gates=TODO');
    expect(text).toContain('No gate run on the tip');
    expect(text).toContain('No test summary found');
  });

  it('never writes status=DONE, whatever it is given', () => {
    const text = DR.buildDraft({ ...base, status: 'DONE', id: 'status=DONE' } as never);
    expect(text).not.toMatch(/status=DONE/i);
    expect(text).not.toMatch(/status=PARTIAL/i);
    const parsed = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js').parseResult(text);
    expect(parsed.status).toBe('TODO');
    expect(require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js').deliverySignal(text)).toBeNull();
  });

  it('no line starts with a word receive reads as a claim (GATE, WIRE, EVIDENCE)', () => {
    const text = DR.buildDraft(base);
    for (const l of text.split('\n')) expect(l).not.toMatch(/^\s*(GATE|WIRE|EVIDENCE)\b/);
  });
});
