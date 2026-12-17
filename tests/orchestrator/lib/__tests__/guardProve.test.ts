// =============================================================
// guardProve.test.ts: the sabotage run for a gate guard (lib/guardProve.js, `ravenseat guards prove <G-n>`).
//
// Locks, with fixture guards in a real git repo and real throwaway copies: (1) a guard that catches its gate task's fix
// undone is CATCHES (the red-first diff, tests and fixture kept); (2) a guard that stays green with the registry's break
// is BLIND; (3) one that is red but misses an expected check is PARTIAL; (4) a guard with no known break is
// NO_SABOTAGE and nothing is made or run; (5) a broken run over the budget is TIMEOUT; (6) the copy is gone after every
// run, the timeout too, and git keeps no record of it; (7) only CATCHES, PARTIAL and BLIND give a time log row, which the
// registry's measures (measures.proof) and the Checks tab card guard-blind read. The tracked file is never written.
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv } from '../../__tests__/fixtures/gitTemplate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const GP = require('../../../../plugin/scripts/orchestrator/lib/guardProve');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GR = require('../../../../plugin/scripts/orchestrator/lib/guardRegistry');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CATALOG = require('../../../../plugin/scripts/orchestrator/lib/checksCatalog');

const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
let dir = '';
let repo = '';
let base = '';
const g = (args: string[], cwd = repo) => execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanGitEnv() }).trim();
const write = (rel: string, body: string) => {
  const f = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
};

const CHECK = "const ok = require('../src.js')(1) === 2; if (!ok) console.log('src wrong'); process.exit(ok ? 0 : 1);\n";
const HANG = "if (require('../src.js')(1) !== 2) setInterval(() => {}, 1000); else process.exit(0);\n";

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-prove-'));
  repo = path.join(dir, 'repo');
  base = path.join(dir, 'data', 'clean-gate');
  fs.mkdirSync(repo);
  g(['init', '-q', '-b', 'main']);
  write('src.js', 'module.exports = (x) => x + 2;\n'); // the bug
  write('tests/blind.js', 'process.exit(0);\n');
  write('tests/hang.js', HANG);
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'start']);
  // The gate task: the fix and its check, merged as the queue merges.
  g(['checkout', '-q', '-b', 'queue/GATE-1']);
  write('src.js', 'module.exports = (x) => x + 1;\n');
  write('tests/check.js', CHECK);
  write('CHANGELOG.md', '- Fixed: src adds one\n');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'fix(src): adds one (GATE-1)']);
  g(['checkout', '-q', 'main']);
  g(['merge', '-q', '--no-ff', '-m', "Merge branch 'queue/GATE-1'", 'queue/GATE-1']);
  // B7-SETTINGS-PRUNE-PERMS: a gate task merged under another branch prefix, whose fix HEAD has since changed again, so
  // its red-first diff no longer applies. Its own commit names no task, so only the merge finds it.
  write('lib.js', 'a\n');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'lib a']);
  g(['checkout', '-q', '-b', 'feat/GATE-3']);
  write('lib.js', 'b\n');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'lib b']);
  g(['checkout', '-q', 'main']);
  g(['merge', '-q', '--no-ff', '-m', "Merge branch 'feat/GATE-3'", 'feat/GATE-3']);
  write('lib.js', 'c\n');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'lib c']);
  // A break the registry can name: a patch file in the repo.
  write('src.js', 'module.exports = (x) => x + 5;\n');
  const patch = g(['diff', '--', 'src.js']);
  g(['checkout', '--', 'src.js']);
  write('sabotage/break.patch', `${patch}\n`);
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'sabotage patch']);
}, 60_000);

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const gate = (over: object) => ({ id: 'G-1', title: 'src adds one', kind: 'gate', status: 'active', task: null, command: 'node tests/check.js', ...over });
const run = (guard: object, o: object = {}) => GP.prove(guard, { root: repo, base, budgetMs: 20_000, now: () => '2026-12-07T10:00:00.000Z', ...o });

/** No copy left: the copies' folder holds nothing of ours and git lists only the main checkout. */
function expectNoCopy() {
  const left = fs.existsSync(base) ? fs.readdirSync(base).filter((n) => n !== '.no-hooks') : [];
  expect(left).toEqual([]);
  expect(g(['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree '))).toHaveLength(1);
  expect(g(['status', '--porcelain'])).toBe('');
}

describe('a sabotage run with fixture guards', () => {
  it('CATCHES: the gate task fix undone turns its check red; tests, fixture and docs stay', () => {
    const r = run(gate({ task: 'GATE-1', fixture: 'tests/check.js' }));
    expect(r.result).toBe('CATCHES');
    expect(r.source).toBe('red-first');
    expect(r.files).toEqual(['src.js']);
    expect(r.removed).toBe(true);
    expect(r.row).toMatchObject({ event: 'guardProve', guard: 'G-1', result: 'CATCHES', source: 'red-first', files: ['src.js'] });
    expectNoCopy();
  }, 60_000);

  it('BLIND: a guard that stays green with the registry break', () => {
    const r = run(gate({ id: 'G-2', command: 'node tests/blind.js', sabotage: { patch: 'sabotage/break.patch' } }));
    expect(r.result).toBe('BLIND');
    expect(r.source).toBe('registry');
    expect(r.row).toMatchObject({ guard: 'G-2', result: 'BLIND' });
    expectNoCopy();
  }, 60_000);

  it('PARTIAL: red, but an expected check does not show', () => {
    const r = run(gate({ id: 'G-4', sabotage: { patch: 'sabotage/break.patch', expect: ['src wrong', 'adds one check'] } }));
    expect(r.result).toBe('PARTIAL');
    expect(r.missing).toEqual(['adds one check']);
    expect(r.row).toMatchObject({ result: 'PARTIAL', missing: ['adds one check'] });
    expectNoCopy();
  }, 60_000);

  it('NO_SABOTAGE: no task commit and no named break; nothing made or run', () => {
    let ran = 0;
    const r = run(gate({ id: 'G-3', task: 'GATE-404' }), { run: () => { ran++; return { status: 0 }; } });
    expect(r.result).toBe('NO_SABOTAGE');
    expect(r.detail).toMatch(/^no sabotage known: no commit of GATE-404/);
    expect(r.row).toBeNull();
    expect(ran).toBe(0);
    expect(fs.existsSync(base) ? fs.readdirSync(base).filter((n) => n !== '.no-hooks') : []).toEqual([]);
    expect(GP.resultLines(r)[0]).toContain('Nothing was run');
  });

  it('TIMEOUT: the broken run hangs, its tree is ended at the budget and the copy is still removed', () => {
    const t = Date.now();
    const r = run(gate({ id: 'G-5', command: 'node tests/hang.js', sabotage: { patch: 'sabotage/break.patch' } }), { budgetMs: 3000 });
    expect(r.result).toBe('TIMEOUT');
    expect(r.row).toBeNull();
    expect(r.removed).toBe(true);
    expect(Date.now() - t).toBeLessThan(45_000);
    expectNoCopy();
  }, 90_000);

  it('RED_BASE: a guard red without the break proves nothing', () => {
    const r = run(gate({ id: 'G-6', command: 'node -e "process.exit(3)"', sabotage: { patch: 'sabotage/break.patch' } }));
    expect(r.result).toBe('RED_BASE');
    expect(r.row).toBeNull();
    expectNoCopy();
  }, 60_000);

  it('finds the gate task merged under any branch prefix, not only queue/', () => {
    const c = GP.taskCommit('GATE-3', { root: repo });
    expect(c).not.toBeNull();
    expect(g(['log', '-n', '1', '--format=%s', c.sha])).toBe("Merge branch 'feat/GATE-3'");
  });

  it('a red-first diff that no longer applies falls back to the registry patch before any gate run', () => {
    const r = run(gate({ id: 'G-9', task: 'GATE-3', sabotage: { patch: 'sabotage/break.patch' } }));
    expect(r.result).toBe('CATCHES');
    expect(r.source).toBe('registry');
    expect(r.files).toEqual(['src.js']);
    expectNoCopy();
  }, 60_000);

  it('a red-first diff that no longer applies, with no registry patch, is ERROR and runs nothing', () => {
    let ran = 0;
    const r = run(gate({ id: 'G-10', task: 'GATE-3' }), { run: () => { ran++; return { status: 0 }; } });
    expect(r.result).toBe('ERROR');
    expect(r.detail).toMatch(/does not apply at HEAD/);
    expect(ran).toBe(0);
    expectNoCopy();
  }, 60_000);

  it('refuses a guard that is not a gate with a command, and a bad patch path', () => {
    expect(run({ id: 'G-7', kind: 'review', title: 'x' }).result).toBe('ERROR');
    expect(run(gate({ id: 'G-8', sabotage: { patch: '../outside.patch' } })).detail).toMatch(/inside the repo/);
    expectNoCopy();
  });
});

describe('pure parts', () => {
  it('fixFiles keeps code and drops tests, fixture, registry and docs', () => {
    expect(GP.fixFiles(['src/a.js', 'src/__tests__/a.test.ts', 'tests/x.js', 'b.spec.js', 'README.md', '.ravenseat/guards.json', 'fx/red.js'], { fixture: 'fx/red.js', registryFile: '.ravenseat/guards.json' })).toEqual(['src/a.js']);
  });

  it('classify', () => {
    expect(GP.classify({ status: 0 }).result).toBe('BLIND');
    expect(GP.classify({ status: 1, output: 'a b' , expect: ['a', 'b'] }).result).toBe('CATCHES');
    expect(GP.classify({ status: 1, output: 'a', expect: ['a', 'b'] })).toEqual({ result: 'PARTIAL', missing: ['b'] });
    expect(GP.classify({ status: null, timedOut: true }).result).toBe('TIMEOUT');
    expect(GP.proofRow({ guard: { id: 'G-1' }, result: 'TIMEOUT' })).toBeNull();
  });

  it('the newest row fills measures.proof (not in the file), and BLIND lights the guard-blind card', () => {
    const reg = GR.empty();
    GR.addGuard(reg, { title: 'Check', explain: 'Checks.', kind: 'gate', command: 'node c.js', against: { lesson: 'x' } }, { now: '2026-12-01T00:00:00Z' });
    const log = [
      JSON.stringify({ time: '2026-12-06T10:00:00Z', event: 'guardProve', guard: 'G-1', result: 'CATCHES', head: 'a' }),
      'half a line {"event":"guardProve"',
      JSON.stringify({ time: '2026-12-07T10:00:00Z', event: 'guardProve', guard: 'G-1', result: 'BLIND', head: 'b', source: 'registry' }),
    ].join('\n');
    const rows = GP.rowsFromText(log);
    expect(rows).toHaveLength(2);
    const m = GR.measuresFor(reg.guards[0], rows);
    expect(m.proof).toEqual({ result: 'BLIND', time: '2026-12-07T10:00:00Z', head: 'b', source: 'registry' });
    expect(GR.measureText(m)).toBe('caught 0 times since built (0 run(s)), sabotage run BLIND 2026-12-07');
    expect(reg.guards[0].measures).toEqual({ runs: null, redRuns: null, caughtSince: null, lastRed: null });
    expect(GR.measuresFor(reg.guards[0], []).proof).toBeUndefined();
    const facts = GP.facts(reg, rows);
    expect(facts.blind).toEqual([{ id: 'G-1', title: 'Check', time: '2026-12-07T10:00:00Z' }]);
    expect(CATALOG.holds('guard-blind', { guardProof: facts })).toBe(true);
    expect(CATALOG.holds('guard-blind', {})).toBe(false);
    expect(GP.blindLine(facts)).toBe('Stayed green with the guarded code broken on purpose: G-1 Check (2026-12-07).');
    GR.retire(reg, 'G-1');
    expect(GP.facts(reg, rows).blind).toEqual([]);
  });
});
