// =============================================================
// receiveClaims.test.ts: the track's claims against the time log (RA-1) and the hard limits of a fix round (LN-2),
// lib/receiveClaims.js.
//
// Locks: (1) gates=OK with no green quick/full gate row on the tip (sha, or time after the tip commit when the row has
// no sha) is one warning, and a green row on the tip clears it; (2) probe=red->green with no red gate row in the log is
// one warning; (3) a commit that adds or changes a test with no gate row after it is one warning; (4) rows of other
// tracks, rows from evidence runs (the orchestrator's own) and rows from before the round do not count; (5) a fix round
// over the line limit, outside the owned files, on a protected path, or without green gates gives one line each; (6)
// the settings switch each part off; (7) the package section is empty without warnings.
// =============================================================
import { describe, expect, it } from 'vitest';

const RC = require('../../../../plugin/scripts/orchestrator/lib/receiveClaims.js');

const TIP = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const gate = (extra: Record<string, unknown>) => ({ event: 'gate', track: 'T1', branch: 'queue/T1', kind: 'quick', ok: true, ...extra });
const base = {
  id: 'T1',
  branch: 'queue/T1',
  tip: TIP,
  commits: [{ sha: TIP, time: '2026-12-02T10:00:00Z', files: ['src/a.js'] }],
  from: '2026-12-02T09:00:00Z',
};

describe('claimWarnings (RA-1)', () => {
  it('gates=OK with no gate run on the tip is one warning', () => {
    const w = RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [] });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/gates=OK/);
  });
  it('a green quick gate row on the tip clears it', () => {
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [gate({ sha: TIP, time: '2026-12-02T10:05:00Z' })] })).toEqual([]);
  });
  it('a row without sha counts when it is after the tip commit', () => {
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [gate({ time: '2026-12-02T10:05:00Z' })] })).toEqual([]);
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [gate({ time: '2026-12-02T09:55:00Z' })] })).toHaveLength(1);
  });
  it('a green row on an older sha, a red row, a precheck, another track and an evidence run do not count', () => {
    const rows = [
      gate({ sha: OLD, time: '2026-12-02T10:05:00Z' }),
      gate({ sha: TIP, ok: false, time: '2026-12-02T10:05:00Z' }),
      gate({ sha: TIP, kind: 'precheck', time: '2026-12-02T10:05:00Z' }),
      gate({ sha: TIP, track: 'T2', branch: 'queue/T2', time: '2026-12-02T10:05:00Z' }),
      gate({ sha: TIP, evidence: true, time: '2026-12-02T10:05:00Z' }),
    ];
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows })).toHaveLength(1);
  });
  it('probe red then green with no logged red run is one warning; a red row before the round does not count', () => {
    const result = { probe: 'red→green(4/4)' };
    const green = gate({ sha: TIP, time: '2026-12-02T10:05:00Z' });
    expect(RC.claimWarnings({ ...base, result, rows: [green] })).toEqual([expect.stringMatching(/red then green/)]);
    const early = gate({ ok: false, time: '2026-12-02T08:00:00Z' });
    expect(RC.claimWarnings({ ...base, result, rows: [green, early] })).toHaveLength(1);
    const red = gate({ kind: 'precheck', ok: false, time: '2026-12-02T09:30:00Z' });
    expect(RC.claimWarnings({ ...base, result, rows: [green, red] })).toEqual([]);
  });
  it('tests added with no gate run after them is one warning', () => {
    const commits = [
      { sha: TIP, time: '2026-12-02T10:00:00Z', files: ['src/a.js'] },
      { sha: OLD, time: '2026-12-02T09:30:00Z', files: ['src/__tests__/a.test.ts'] },
    ];
    const before = gate({ time: '2026-12-02T09:20:00Z', ok: false });
    expect(RC.claimWarnings({ ...base, commits, result: null, rows: [before] })).toEqual([expect.stringMatching(/tests/)]);
    const after = gate({ time: '2026-12-02T09:40:00Z', ok: false });
    expect(RC.claimWarnings({ ...base, commits, result: null, rows: [after] })).toEqual([]);
  });
  it('gates run, then a test commit: one line for the one cause', () => {
    const commits = [{ sha: TIP, time: '2026-12-02T10:00:00Z', files: ['src/__tests__/a.test.ts'] }];
    const w = RC.claimWarnings({ ...base, commits, result: { gates: 'OK' }, rows: [gate({ sha: OLD, time: '2026-12-02T09:50:00Z' })] });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/gates=OK/);
    expect(w[0]).toMatch(/tests/);
  });
  it('a PARTIAL delivery and the setting off give nothing', () => {
    expect(RC.claimWarnings({ ...base, result: { status: 'PARTIAL', gates: 'OK' }, rows: [] })).toEqual([]);
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [], config: { receiveChecks: { claims: false } } })).toEqual([]);
  });
});

describe('fixRoundWarnings (LN-2)', () => {
  const task = { id: 'T1', owned_files: ['src/'], resumed: [{ reason: 'fix', round: 1 }] };
  const ok = { task, gates: 'green', changes: [{ status: 'M', paths: ['src/a.js'] }], lines: 40, protectedPaths: ['.claude/'] };
  it('a small fix inside its files with green gates gives nothing', () => {
    expect(RC.fixRoundWarnings(ok)).toEqual([]);
  });
  it('no quick gates configured (off) gives no gate line', () => {
    expect(RC.fixRoundWarnings({ ...ok, gates: 'off' })).toEqual([]);
  });
  it('not a fix round gives nothing', () => {
    expect(RC.fixRoundWarnings({ ...ok, task: { ...task, resumed: [{ reason: 'context' }] }, lines: 900 })).toEqual([]);
  });
  it('each breach is one line', () => {
    const w = RC.fixRoundWarnings({
      ...ok,
      gates: 'red',
      lines: 250,
      changes: [{ status: 'M', paths: ['lib/b.js'] }, { status: 'M', paths: ['.claude/settings.json'] }],
    });
    expect(w).toHaveLength(4);
    expect(w.join('\n')).toMatch(/250 changed lines/);
    expect(w.join('\n')).toMatch(/lib\/b\.js/);
    expect(w.join('\n')).toMatch(/\.claude\/settings\.json/);
    expect(w.join('\n')).toMatch(/gates/);
  });
  it('RCV-1: a gate that only timed out or was deferred proved nothing either: the gate line names the state', () => {
    expect(RC.fixRoundWarnings({ ...ok, gates: 'timeout' })).toEqual([expect.stringMatching(/not green at receive \(timeout\)/)]);
    expect(RC.fixRoundWarnings({ ...ok, gates: 'deferred' })).toEqual([expect.stringMatching(/not green at receive \(deferred\)/)]);
  });
  it('with no clean delta only the gate part runs, and one NOTE says why', () => {
    const big = { ...ok, gates: 'red', lines: 900, changes: [{ status: 'M', paths: ['lib/b.js'] }], noDelta: 'the base was merged' };
    const w = RC.fixRoundWarnings(big);
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/^WARN fix round \(T1\): the gates/);
    expect(w[1]).toMatch(/^NOTE fix round \(T1\): .*the base was merged/);
  });
  it('the line limit is fixed at 200 (fixRoundMaxLines retired), and the switch turns it all off', () => {
    expect(RC.fixRoundWarnings({ ...ok, lines: 250, config: { receiveChecks: { fixRoundMaxLines: 300 } } })).toHaveLength(1);
    expect(RC.fixRoundWarnings({ ...ok, gates: 'off', config: { receiveChecks: { fixRoundLimits: false } } })).toEqual([]);
  });
});

describe('packageSection', () => {
  it('is empty without warnings and a section with them', () => {
    expect(RC.packageSection([])).toEqual([]);
    const s = RC.packageSection(['WARN one']);
    expect(s.join('\n')).toMatch(/## Claims and fix round limits/);
    expect(s).toContain('- WARN one');
  });
});
