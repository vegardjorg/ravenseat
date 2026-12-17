// =============================================================
// doctorSummary.test.ts: the closing block of `ravenseat doctor` (lib/doctorSummary.js, B7-UPGRADE-SIMPLIFY): only the
// FAIL and WARN rows, FAIL first, each with exactly one next command.
//
// Why: doctor prints 40 or more rows and a fix often names several commands in prose; the owner had to read them all.
// Pure functions, no process.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DS = require('../../../../plugin/scripts/orchestrator/lib/doctorSummary.js');

describe('summaryLines', () => {
  const checks = [
    { status: 'OK', name: 'node', message: 'v22', fix: null },
    { status: 'WARN', name: 'statusLine', message: 'the status line names an old plugin folder', fix: 'run ravenseat setup --upgrade, then restart Claude Code' },
    { status: 'INFO', name: 'plugin', message: 'ravenseat 0.31.0', fix: 'ravenseat update' },
    { status: 'FAIL', name: 'secrets', message: 'a key is tracked by git', fix: 'change the key, then `git rm --cached .env` and commit' },
    { status: 'WARN', name: 'gates', message: 'gates.full is empty', fix: 'set it with ravenseat settings set gates.full "npm test"; or run ravenseat checks' },
  ];

  it('acceptance 4: lists only FAIL and WARN rows, FAIL first, each with one command', () => {
    const lines = DS.summaryLines(checks);
    expect(lines[0]).toBe('');
    expect(lines[1]).toBe('Next steps (3, FAIL and WARN only, one command each):');
    const rows = lines.slice(2);
    expect(rows).toEqual([
      '  FAIL secrets: a key is tracked by git -> git rm --cached .env',
      '  WARN statusLine: the status line names an old plugin folder -> ravenseat setup --upgrade',
      '  WARN gates: gates.full is empty -> ravenseat settings set gates.full "npm test"',
    ]);
    // No OK or INFO row, and exactly one arrow (one command) per row.
    for (const r of rows) {
      expect(r).toMatch(/^ {2}(FAIL|WARN) /);
      expect(r.split(' -> ')).toHaveLength(2);
    }
    expect(lines.join('\n')).not.toMatch(/node|plugin:/);
  });

  it('is empty when nothing is FAIL or WARN, and says a repeated row once', () => {
    expect(DS.summaryLines(checks.filter((c) => c.status === 'OK' || c.status === 'INFO'))).toEqual([]);
    expect(DS.summaryLines([])).toEqual([]);
    expect(DS.summaryLines(null)).toEqual([]);
    const twice = [checks[1], checks[1]];
    expect(DS.summaryLines(twice)).toHaveLength(3);
  });

  it('shortens a long message and names the cli it was given', () => {
    const long = { status: 'WARN', name: 'x', message: 'word '.repeat(40), fix: '' };
    const [, , row] = DS.summaryLines([long], { cli: 'rs' });
    expect(row).toMatch(/^ {2}WARN x: (word ){15}.*\.\.\. -> rs doctor --json \(the x row in full\)$/);
    expect(row.split(' -> ')[0].length).toBeLessThanOrEqual(2 + 'WARN x: '.length + 80);
  });
});

describe('nextCommand', () => {
  const cases: [string, string][] = [
    ['ravenseat setup --upgrade, then restart Claude Code', 'ravenseat setup --upgrade'],
    ['Run `ravenseat doctor --fix` (it only adds lines)', 'ravenseat doctor --fix'],
    ['claude plugin update ravenseat@ravenseat --scope user; then /reload-plugins', 'claude plugin update ravenseat@ravenseat --scope user'],
    ['open a new terminal, or /reload-plugins', '/reload-plugins'],
    ['node "C:/a b/ravenseat.mjs" setup --settings (a vendored copy)', 'node "C:/a b/ravenseat.mjs" setup --settings'],
    ['make sure git is on PATH, then git init', 'git init'],
    ['ravenseat limit maxConcurrent 3 to match the machine', 'ravenseat limit maxConcurrent 3'],
    ['Install Node 20 or newer', 'Install Node 20'],
  ];
  for (const [fix, want] of cases) it(`"${fix}" -> "${want}"`, () => expect(DS.nextCommand(fix)).toBe(want));

  it('a prose fix without a command gives its first clause; no fix points at the row', () => {
    expect(DS.nextCommand('Change the key at the provider. Then remove it from git history.')).toBe('Change the key at the provider');
    expect(DS.nextCommand(null, { name: 'secrets' })).toBe('ravenseat doctor --json (the secrets row in full)');
  });

  it('a vendored cli (a node command line) counts as a command', () => {
    const cli = 'node scripts/orchestrator/ravenseat.mjs';
    expect(DS.nextCommand(`run ${cli} setup --upgrade, then restart`, { cli })).toBe(`${cli} setup --upgrade`);
  });
});
