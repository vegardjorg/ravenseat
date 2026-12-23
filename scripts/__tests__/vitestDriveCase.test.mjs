// WT-VITEST-1 (13.12): `npx vitest run <files>` from a lower-case drive (c:\...) in a track worktree whose node_modules
// is a junction failed every file with "Vitest failed to find the runner" (reproduced 13.12 in a fresh worktree with a
// junction: lower-case cwd red, upper-case cwd green). vitest.config.mjs gives the working folder the drive letter of
// vitest's real path before vitest starts its pools; a plain node_modules keeps the letter as it is.
// TEST-START-SMALL-1: which test files the config reads at start (exactTestFiles), with the real config in a child process.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('WT-VITEST-1: the config runs from a lower-case drive in a junction worktree', () => {
  it('vitest.config.mjs matches the working folder drive letter to the real path of node_modules/vitest', () => {
    const cfg = fs.readFileSync(path.join(ROOT, 'vitest.config.mjs'), 'utf8');
    expect(cfg).toMatch(/fs\.realpathSync\(path\.join\(cwd, 'node_modules', 'vitest'\)\)/);
    expect(cfg).toMatch(/process\.chdir\(real\[0\] \+ cwd\.slice\(1\)\)/);
  });
});

describe('TEST-START-SMALL-1: a run that names exact test files reads only those', () => {
  const UNIT = 'tests/orchestrator/lib/__tests__/timeLogRows.test.ts';
  const SCRIPT = 'scripts/__tests__/testWidth.test.mjs';
  const RULE = 'eslint-rules/no-sync-io-in-loop.test.mjs';
  const E2E = 'tests/orchestrator/__tests__/gateQueueFlow.test.ts';
  const SEVERAL = 'tests/orchestrator/__tests__/queueBaseGate.test.ts'; // vi.setConfig maxConcurrency
  const RED = 'tests/orchestrator/__tests__/redteam/mergeTipLock.test.ts'; // heavy red team
  const MIXED = [UNIT, SCRIPT, RULE, E2E, SEVERAL, RED];

  const childEnv = () => {
    const env = { ...process.env, RAVENSEAT_TEST_LOAD: 'off', RAVENSEAT_TEST_RUNS: 'off' };
    for (const k of ['CI', 'RAVENSEAT_REDTEAM', 'RAVENSEAT_FULL_E2E', 'RAVENSEAT_TEST_RUN_OUT']) delete env[k];
    return env;
  };

  /** Loads the real config once per command line: the test files it read, and the projects that would run each of `files`. */
  function loads(lines, files) {
    const url = (f) => JSON.stringify(pathToFileURL(path.join(ROOT, f)).href);
    const code = [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `const { globRegExp } = await import(${url('scripts/test-sequencer.mjs')});`,
      'const root = process.cwd();',
      'let reads = new Set();',
      "const note = (f) => { const p = path.relative(root, String(f)).split(path.sep).join('/'); if (/\\.test\\.(ts|mjs)$/.test(p)) reads.add(p); };",
      'for (const o of [fs, fs.promises]) for (const k of ["readFile", "readFileSync"]) { const real = o[k]; if (real) o[k] = function (f, ...a) { note(f); return real.call(this, f, ...a); }; }',
      // {a,b} is the one glob form globRegExp does not know.
      "const hit = (list, f) => (list ?? []).some((g) => g.replace(/(.*)\\{(\\w+),(\\w+)\\}(.*)/, '$1$2$4\\n$1$3$4').split('\\n').some((x) => globRegExp(x).test(f)));",
      'const out = [];',
      `for (const [n, argv] of ${JSON.stringify(lines)}.entries()) {`,
      "  process.argv = [process.argv[0], 'vitest', ...argv];",
      '  reads = new Set();',
      `  const c = (await import(${url('vitest.config.mjs')} + '?n=' + n)).default.test;`,
      `  const pools = Object.fromEntries(${JSON.stringify(files)}.map((f) => [f, c.projects.filter((p) => hit(p.test.include, f) && !hit(p.test.exclude, f)).map((p) => p.test.name)]));`,
      '  out.push({ reads: [...reads].sort(), pools });',
      '}',
      'console.log(JSON.stringify(out));',
    ].join('\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: childEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true, maxBuffer: 1 << 26 });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  }

  it('exact files: only they are read, each in the same pool as with the full read', () => {
    // --root=. gives a full read of the same named files, to compare with.
    const [exact, full, red, redFull] = loads([['run', ...MIXED], ['run', '--root=.', ...MIXED], ['run', RED], ['run', '--root=.', RED]], MIXED);
    expect(exact.reads).toEqual([...MIXED].sort());
    expect(full.reads.length).toBeGreaterThan(500);
    expect(exact.pools).toEqual(full.pools);
    expect(exact.pools).toEqual({ [UNIT]: ['unit'], [SCRIPT]: ['unit'], [RULE]: ['unit'], [E2E]: ['e2e'], [SEVERAL]: ['e2e-concurrent'], [RED]: [] });
    // Named alone, a heavy red-team file runs.
    expect(red.reads).toEqual([RED]);
    expect(red.pools[RED]).toEqual(redFull.pools[RED]);
    expect(red.pools[RED]).toEqual(['e2e']);
  }, 90_000);

  it('other spellings of an exact file count too: ./, an absolute path, backslashes on Windows', () => {
    const spelled = [`./${UNIT}`, path.join(ROOT, SCRIPT), ...(path.sep === '\\' ? [RULE.replaceAll('/', '\\')] : [])];
    const [r] = loads([['run', '--reporter=dot', ...spelled]], []);
    expect(r.reads).toEqual([RULE, SCRIPT, UNIT].slice(path.sep === '\\' ? 0 : 1).sort());
  }, 90_000);

  it('a pattern, a folder, no argument or a missing file: the full read, as before', () => {
    const lines = [['run'], ['run', 'timeLogRows'], ['run', 'tests/orchestrator/lib/__tests__'], ['run', UNIT, 'scripts/__tests__/no-such-file.test.mjs']];
    const all = loads(lines, [UNIT, SEVERAL]);
    expect(all[0].reads.length).toBeGreaterThan(500);
    all.forEach((r, i) => {
      expect(r.reads.length, lines[i].join(' ')).toBe(all[0].reads.length);
      expect(r.pools[UNIT], lines[i].join(' ')).toEqual(['unit']);
    });
  }, 120_000);

  it('a flag that may change what the words mean, another command, or a name inside another path: the full read', () => {
    const inner = `more/${UNIT}`;
    const cases = [
      [['run', UNIT], [UNIT]],
      [['run', '--reporter=dot', UNIT, '--silent'], [UNIT]],
      [['run', UNIT, UNIT], [UNIT]],
      [['run', '--exclude', UNIT], null],
      [['run', UNIT, '-t', 'a name'], null],
      [['run', '--', UNIT], null],
      [['run', UNIT, '--root=.'], null],
      [['run', '--config=other.mjs', UNIT], null],
      [['run', '-r=tests', UNIT], null],
      [['run', '--dir=tests', UNIT], null],
      [['run', UNIT, 'timeLogRows'], null],
      [['watch', UNIT], null],
      [[UNIT], null],
      [['run', '--silent=true'], null],
    ];
    const code = [
      `const { exactTestFiles: f } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'vitest.config.mjs')).href)});`,
      `const got = ${JSON.stringify(cases.map(([argv]) => argv))}.map((argv) => f(argv, ${JSON.stringify([UNIT, SCRIPT])}));`,
      `got.push(f(['run', ${JSON.stringify(UNIT)}], ${JSON.stringify([UNIT, inner])}), f(['run', ${JSON.stringify(UNIT)}], ${JSON.stringify([UNIT])}, { cwd: 'scripts' }));`,
      'console.log(JSON.stringify(got));',
    ].join('\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: childEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1))).toEqual([...cases.map(([, want]) => want), null, null]);
  }, 90_000);

  it('the real vitest: a named file runs in its pool, and a named file that does not exist gives the usual message', () => {
    const bin = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
    const env = childEnv();
    for (const k of Object.keys(env)) if (/^VITEST/.test(k)) delete env[k];
    const run = (file) => {
      const r = spawnSync(process.execPath, [bin, 'run', file], { cwd: ROOT, env: { ...env, NO_COLOR: '1' }, encoding: 'utf8', timeout: 90_000, windowsHide: true });
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const ok = run(SCRIPT);
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toMatch(/\bunit\b.*testWidth\.test\.mjs/);
    expect(ok.out).toMatch(/Test Files\s+1 passed \(1\)/);
    const none = run('scripts/__tests__/no-such-file.test.mjs');
    expect(none.code).toBe(1);
    expect(none.out).toContain('No test files found, exiting with code 1');
    expect(none.out).toContain('filter: scripts/__tests__/no-such-file.test.mjs');
  }, 180_000);
});
