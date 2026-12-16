// =============================================================
// guidance.test.ts: the one switch for advice (lib/guidance.js), and that it never reaches a guard.
// The command and its reach through real processes: __tests__/queueGuidance.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

import { verificationLine, noChecksLine } from '../../../../plugin/scripts/orchestrator/lib/controls';
import { doctorLines, filterDoctor, isQuiet, modeOf } from '../../../../plugin/scripts/orchestrator/lib/guidance';
import { assess } from '../../../../plugin/scripts/orchestrator/lib/pushGuard';
import { helperSetup } from '../../../../plugin/scripts/orchestrator/lib/queueHelpers';
import { STANDARD } from '../../../../plugin/scripts/orchestrator/lib/queueConfig';

describe('guidance', () => {
  it('is guided unless the queue says quiet', () => {
    expect(modeOf({})).toBe('guided');
    expect(modeOf(null)).toBe('guided');
    expect(modeOf({ guidance: 'odd' })).toBe('guided');
    expect(isQuiet({ guidance: 'quiet' })).toBe(true);
  });

  it('ci-cost shows only with --all, in guided too, and is not counted as hidden', () => {
    const rows = [
      { name: 'ci-cost', status: 'INFO' },
      { name: 'ci-cost', status: 'FAIL' },
      { name: 'gates', status: 'WARN' },
    ];
    expect(filterDoctor(rows, false)).toEqual({ rows: rows.slice(1), hidden: 0 });
    expect(filterDoctor(rows, false, { all: true })).toEqual({ rows, hidden: 0 });
    expect(filterDoctor(rows, true, { all: true })).toEqual({ rows, hidden: 0 });
  });

  it('drops advice rows from doctor, never a FAIL and never another check', () => {
    const rows = [
      { name: 'ci', status: 'INFO' },
      { name: 'ci-cost', status: 'INFO' },
      { name: 'gates', status: 'WARN' },
      { name: 'gates', status: 'FAIL' },
      { name: 'lockfile', status: 'WARN' },
      { name: 'secrets', status: 'WARN' },
      { name: 'config', status: 'OK' },
    ];
    const r = filterDoctor(rows, true);
    expect(r.hidden).toBe(3);
    expect(r.rows.map((c) => `${c.name} ${c.status}`)).toEqual(['gates FAIL', 'secrets WARN', 'config OK']);
    expect(filterDoctor(rows, false)).toEqual({ rows: rows.filter((c) => c.name !== 'ci-cost'), hidden: 0 });
  });

  it('quiet hides every INFO row that is no safety row, and the settings advice, never a WARN problem (U4, audit 4.4)', () => {
    const rows = [
      { name: 'temp', status: 'INFO' },
      { name: 'commit-signing', status: 'INFO' },
      { name: 'session rows', status: 'INFO' },
      { name: 'settings', status: 'INFO', advice: true },
      { name: 'settings', status: 'INFO' },
      { name: 'keyscan', status: 'INFO' },
      { name: 'permission-hook', status: 'INFO' },
      { name: 'identity', status: 'WARN' },
      { name: 'worktrees', status: 'WARN' },
      { name: 'machine', status: 'OK' },
      { name: 'temp', status: 'FAIL' },
    ];
    const r = filterDoctor(rows, true);
    expect(r.rows.map((c) => `${c.name} ${c.status}`)).toEqual([
      'settings INFO',
      'keyscan INFO',
      'permission-hook INFO',
      'identity WARN',
      'worktrees WARN',
      'machine OK',
      'temp FAIL',
    ]);
    expect(r.hidden).toBe(4);
    expect(filterDoctor(rows, false).rows).toHaveLength(rows.length);
  });

  it('a row marked onRequest (an opt-in check that is off, without a gap) shows only with --all, and is not counted as hidden', () => {
    const rows = [
      { name: 'gitignore', status: 'INFO', onRequest: true },
      { name: 'allowlist', status: 'INFO' },
      { name: 'config', status: 'OK' },
    ];
    for (const quiet of [false, true]) {
      const r = filterDoctor(rows, quiet);
      expect(r.rows.map((c) => c.name)).toEqual(['allowlist', 'config']);
      expect(r.hidden).toBe(0);
    }
    expect(filterDoctor(rows, false, { all: true }).rows).toHaveLength(3);
  });

  it('keeps the fact and drops the pointer in the merge and receive lines', () => {
    const none = { status: 'unverified', checks: [] } as const;
    expect(verificationLine(none)).toContain('/ravenseat:kickstart');
    expect(verificationLine(none, { quiet: true })).toMatch(/^Not verified/);
    expect(verificationLine(none, { quiet: true })).not.toContain('kickstart');
    expect(verificationLine({ status: 'audited', checks: ['agent review'] }, { quiet: true })).not.toContain('kickstart');
    expect(verificationLine({ status: 'verified', checks: ['quick gates'] }, { quiet: true })).toContain('Verified');
    expect(noChecksLine('A', { quiet: true })).toBe('A: no checks ran.');
  });

  it('is not a command a queue agent may run', () => {
    const answer = assess('node scripts/orchestrator/queue.mjs guidance quiet', { agentType: 'track', baseBranch: 'main' });
    expect(answer?.decision).toBe('deny');
  });

  it('turns the light review and triage off, and a helper\'s own switch wins', () => {
    const quiet = helperSetup(STANDARD, { guidance: 'quiet' });
    expect(quiet['reviewer-light'].enabled).toBe(false);
    expect(quiet.triage.enabled).toBe(false);
    expect(helperSetup(STANDARD, {})['reviewer-light'].enabled).toBe(true);
    const own = helperSetup(STANDARD, { guidance: 'quiet', helpers: { 'reviewer-light': { enabled: true } } });
    expect(own['reviewer-light'].enabled).toBe(true);
  });
});

describe('doctorLines: a fix line only under its own row (IN-2, finding #29)', () => {
  const rows = [
    { status: 'OK', name: 'gates', message: '3 gate command(s) set', fix: 'should not show' },
    { status: 'INFO', name: 'ci', message: 'no CI config found', fix: 'set up CI on your git host' },
    { status: 'WARN', name: 'plugin', message: 'two lines\nin one message', fix: 'turn one off' },
  ];
  it('an OK row never prints a fix, and each fix follows its own row directly', () => {
    const lines = doctorLines(rows);
    expect(lines).toEqual([
      'OK    gates      3 gate command(s) set',
      'INFO  ci         no CI config found',
      `${' '.repeat(17)}fix: set up CI on your git host`,
      'WARN  plugin     two lines in one message',
      `${' '.repeat(17)}fix: turn one off`,
    ]);
    expect(lines.join('\n')).not.toContain('should not show');
  });
});
