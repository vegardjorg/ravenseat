// =============================================================
// deltaClass.test.ts: the delta class of a change (lib/deltaClass.js, DP-1).
//
// Locks: only added or modified test files (*.test.*, outside fixture folders) and docs (*.md outside the agent, skill
// and command folders and plugin/scripts) are `delta`; every "always full" case is `full` with a reason: the test
// config, package.json and lockfiles, tsconfig, setup files, scripts/test-env*, a non-test file under __tests__, a
// deleted or renamed test, an added only/skip/todo marker in a test's diff, a fixture named like a test, instructions named
// like docs, a quoted path, and any path the classifier cannot place. readDelta reads the change from git only.
// =============================================================
import { describe, expect, it } from 'vitest';

import * as DC from '../../../../plugin/scripts/orchestrator/lib/deltaClass';

const T = 'tests/orchestrator/lib/__tests__/foo.test.ts';
const ns = (...rows: string[]) => rows.join('\n') + '\n';
/** The same rows as `git diff --raw` gives them: regular files (mode 100644) on both sides. */
const raw = (...rows: string[]) => ns(...rows.map((r) => `:100644 100644 1111111 2222222 ${r}`));
/** A unified diff that adds `lines` to `file`. */
const diffOf = (file: string, lines: string[]) =>
  [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1,0 +1,2 @@', ...lines.map((l) => `+${l}`)].join('\n') + '\n';
/** Built at run time, so this file's own diff never carries the words it tests for. */
const call = (word: string, mod: string) => `${word}${'.'}${mod}('x', () => {});`;

describe('delta: tests and docs only', () => {
  it('added or modified tests and docs are delta, with the lists', () => {
    const c = DC.classify({
      nameStatus: ns(`M\t${T}`, 'A\tscripts/__tests__/bar.test.mjs', 'M\tREADME.md', 'M\tCHANGELOG.md', 'A\tsrc/x.test.tsx'),
      diff: [T, 'scripts/__tests__/bar.test.mjs', 'src/x.test.tsx'].map((f) => diffOf(f, ["it('works', () => {});"])).join(''),
    });
    expect(c.kind).toBe('delta');
    expect(c.reasons).toEqual([]);
    expect(c.tests).toEqual([T, 'scripts/__tests__/bar.test.mjs', 'src/x.test.tsx']);
    expect(c.docs).toEqual(['README.md', 'CHANGELOG.md']);
  });
  it('docs only needs no diff', () => {
    expect(DC.classify({ nameStatus: ns('M\tINSTALL.md', 'A\tARCHITECTURE.md'), diff: null }).kind).toBe('delta');
  });
  it('only a named set of plain docs at the root: any other md file can be text an agent or a project reads (r1 #1)', () => {
    for (const p of ['README.md', 'CHANGELOG.md', 'INSTALL.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md'])
      expect(DC.classify({ nameStatus: ns(`M\t${p}`), diff: null }).kind, p).toBe('delta');
    for (const p of [
      'plugin/docs/mission-template.md', 'docs/mission-template.md', 'docs/queue/catalog/decisions/d1.md', 'docs/queue/x.md',
      '.github/copilot-instructions.md', 'plugin/docs/queue.md', 'plugin/docs/orchestration.md', 'docs/a.md', 'bench/README.md',
      'sub/README.md', 'plans/roadmap.md',
    ]) {
      const c = DC.classify({ nameStatus: ns(`M\t${p}`), diff: null });
      expect(c.kind, p).toBe('full');
      expect(c.reasons.join(';'), p).toMatch(/not one of the plain docs/);
    }
  });
});

describe('always full', () => {
  const full = (line: string, diff: string | null = '') => {
    const c = DC.classify({ nameStatus: ns(line), diff });
    expect(c.kind, line).toBe('full');
    expect(c.reasons.length, line).toBeGreaterThan(0);
    return c.reasons.join('; ');
  };
  it('the test config, package files, lockfiles, tsconfig, setup files and the test environment', () => {
    for (const p of [
      'vitest.config.mjs', 'vitest.config.ts', 'vite.config.js', 'vitest.workspace.ts', 'jest.config.js', 'package.json',
      'sub/package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb',
      'tsconfig.json', 'tsconfig.build.json', 'scripts/test-env.mjs', 'scripts/test-env-extra.mjs', '.npmrc', '.nvmrc',
      'src/vitest.setup.ts', 'src/setupTests.ts', 'src/test-setup.test.ts', 'src/global.setup.test.ts',
    ])
      expect(full(`M\t${p}`), p).toMatch(/config|package|lock|tsconfig|setup|environment|how the tests run/);
  });
  it('the configured setup files', () => {
    const c = DC.classify({ nameStatus: ns('M\tlib/__tests__/yield.test.mjs'), diff: '', setupFiles: ['lib/__tests__/yield.test.mjs'] });
    expect(c.kind).toBe('full');
  });
  it('a helper, fixture or snapshot under __tests__', () => {
    expect(full(`M\ttests/orchestrator/__tests__/redteam/project.ts`)).toMatch(/__tests__/);
    expect(full(`M\ttests/orchestrator/__tests__/yieldBetweenTests.setup.mjs`)).toMatch(/__tests__|setup/);
    expect(full(`M\tlib/__tests__/__snapshots__/foo.test.ts.snap`)).toMatch(/__tests__/);
    expect(full(`A\tlib/__tests__/data/notes.md`)).toMatch(/__tests__/);
  });
  it('a fixture named like a test (the faked class) is not a test', () => {
    expect(full(`A\tlib/__tests__/fixtures/repo.test.ts`)).toMatch(/fixture/);
    expect(full(`M\tlib/__tests__/helpers/run.test.ts`)).toMatch(/fixture/);
    expect(full(`M\tsrc/__mocks__/fs.test.js`)).toMatch(/fixture/);
    expect(full(`M\ttestdata/case.test.ts`)).toMatch(/fixture/);
  });
  it('a deleted, renamed, copied or retyped test, and a deleted doc', () => {
    expect(full(`D\t${T}`)).toMatch(/deleted/);
    expect(full(`R100\t${T}\tlib/__tests__/moved.test.ts`)).toMatch(/renamed/);
    expect(full(`C90\t${T}\tlib/__tests__/copy.test.ts`)).toMatch(/copied/);
    expect(full(`T\t${T}`)).toMatch(/type/);
    expect(full('D\tdocs/a.md')).toMatch(/deleted/);
  });
  it('an added only, skip or todo marker (or the bracket form, skipIf and runIf) in a test diff', () => {
    for (const [w, m] of [['it', 'only'], ['describe', 'only'], ['it', 'skip'], ['test', 'todo'], ['describe', 'skipIf'], ['it', 'runIf'], ['test', 'concurrent.only'], ['it', 'fails'], ['test', 'fails']]) {
      const c = DC.classify({ nameStatus: ns(`M\t${T}`), diff: diffOf(T, ['// fine', call(w, m)]) });
      expect(c.kind, `${w}.${m}`).toBe('full');
      expect(c.reasons.join(';')).toMatch(/only|skip|todo|runIf|fails/);
    }
    const bracket = DC.classify({ nameStatus: ns(`M\t${T}`), diff: diffOf(T, [`it[${"'"}skip${"'"}]('x', () => {});`]) });
    expect(bracket.kind).toBe('full');
    // dp1 r2 #5: vitest's options form, it('x', { fails: true }, fn), with true, !0 or a quoted key (built at run time).
    for (const [k, v] of [['fails', 'true'], ['skip', 'true'], ['only', 'true'], ['todo', 'true'], ['fails', '!0'], ["'skip'", '1'], ['"only"', 'true']]) {
      const line = ['it', "('x', { ", k, ': ', v, ' }, () => {});'].join('');
      const c = DC.classify({ nameStatus: ns(`M\t${T}`), diff: diffOf(T, [line]) });
      expect(c.kind, line).toBe('full');
      expect(c.reasons.join(';')).toMatch(/only|skip|todo|fails/);
    }
    // dp1 r3 #2: a key on its own line of a multi-line object, the shorthand, the context's skip(), a comment first.
    const forms = [
      ['  ', 'fails', ': true,'].join(''),
      ['it', "('x', { ", 'skip', ' }, () => {});'].join(''),
      ['it', "('x', ({ ", 'skip', ' }) => ', 'skip', '());'].join(''),
      ['it', "('x', { /* why */ ", 'fails', ': true }, () => {});'].join(''),
    ];
    for (const line of forms) {
      const c = DC.classify({ nameStatus: ns(`M\t${T}`), diff: diffOf(T, ["it('x', {", line, '}, () => {});']) });
      expect(c.kind, line).toBe('full');
    }
    // A removed skip marker (a test switched back on) is not an added line, and a doc's text is never read for one.
    const removed = `diff --git a/${T} b/${T}\n--- a/${T}\n+++ b/${T}\n@@ -1 +1 @@\n-${call('it', 'skip')}\n+${"it('x', () => {});"}\n`;
    expect(DC.classify({ nameStatus: ns(`M\t${T}`), diff: removed }).kind).toBe('delta');
    expect(DC.classify({ nameStatus: ns('M\tCHANGELOG.md'), diff: diffOf('CHANGELOG.md', [call('it', 'only')]) }).kind).toBe('delta');
  });
  it('an added line that looks like a file header does not move later lines to another file (r1 #2)', () => {
    // The added text "++ b/x" shows as "+++ b/x" in the diff: only the header right after "diff --git" and "---" names a file.
    const c = DC.classify({ nameStatus: ns(`M\t${T}`), diff: diffOf(T, ['++ b/other.test.ts', call('it', 'only')]) });
    expect(c.kind).toBe('full');
    expect(c.reasons.join(';')).toMatch(/only/);
    const lines = DC.addedLines(diffOf(T, ['++ b/other.test.ts', 'x();']));
    expect([...lines.keys()]).toEqual([T]);
    expect(lines.get(T)).toEqual(['++ b/other.test.ts', 'x();']);
  });
  it('a test change whose diff cannot be read', () => {
    expect(full(`M\t${T}`, null)).toMatch(/diff/);
  });
  it('instructions named like docs: agent, skill and command folders, CLAUDE.md, plugin/scripts data', () => {
    for (const p of ['plugin/agents/track.md', 'plugin/skills/queue/SKILL.md', 'plugin/commands/go.md', '.claude/agents/x.md', 'CLAUDE.md', 'sub/AGENTS.md', 'plugin/scripts/orchestrator/review/pack.md', 'Plugin/Scripts/orchestrator/review/pack.md'])
      expect(full(`M\t${p}`), p).toMatch(/instruction|data/);
  });
  it('source, data, workflows, other file kinds, a quoted path, an unknown status and an empty change', () => {
    for (const p of ['plugin/scripts/orchestrator/lib/gateEvidence.js', 'src/x.spec.ts', 'queue.config.json', '.github/workflows/ci.yml', '.gitattributes', 'LICENSE', 'docs/a.txt'])
      expect(full(`M\t${p}`), p).toMatch(/cannot place/);
    expect(full('M\t"docs/\\303\\251.md"')).toMatch(/quoted|cannot place/);
    expect(full(`X\t${T}`)).toMatch(/status/);
    expect(DC.classify({ nameStatus: '', diff: '' })).toMatchObject({ kind: 'full' });
    expect(DC.classify({ nameStatus: null as never, diff: '' })).toMatchObject({ kind: 'full' });
  });
  it('one unsafe path makes the whole change full', () => {
    const c = DC.classify({ nameStatus: ns(`M\t${T}`, 'M\tsrc/app.js', 'M\tREADME.md'), diff: diffOf(T, ['ok();']) });
    expect(c.kind).toBe('full');
    expect(c.reasons).toEqual([expect.stringMatching(/src\/app\.js/)]);
  });
});

describe('failingTestFiles: the failing test files of a red vitest run, only when the output accounts for all (dp1 r1 #8)', () => {
  const esc = String.fromCharCode(27);
  const red = (s: string) => `${esc}[31m${s}${esc}[39m`;
  it('the FAIL lines, once per file, when the summary count matches', () => {
    const out = [
      ' ✓ lib/__tests__/ok.test.ts (3 tests) 20ms',
      ' ❯ lib/__tests__/a.test.ts (4 tests | 2 failed) 12ms',
      red(' FAIL  lib/__tests__/a.test.ts > group > one'),
      ' FAIL  lib/__tests__/a.test.ts > group > two',
      ' FAIL  scripts\\__tests__\\b.test.mjs [ scripts/__tests__/b.test.mjs ]',
      ` Test Files  ${red('2 failed')} | 5 passed (7)`,
      '      Tests  3 failed | 40 passed (43)',
    ].join('\n');
    expect(DC.failingTestFiles(out)).toEqual(['lib/__tests__/a.test.ts', 'scripts/__tests__/b.test.mjs']);
  });
  // The label forms of vitest 3 (formatProjectName): `|name|` without colour, ` name ` on a background in colour.
  const labels = ['unit', '@org/pkg', 'my unit'].flatMap((n) => [`${esc}[30m${esc}[46m ${n} ${esc}[49m${esc}[39m`, `|${n}|`]);
  it.each(labels)('a red run in colour names its failing files with the project label %j', (label) => {
    const out = [
      ` ${esc}[32m✓${esc}[39m ${label} lib/ok.test.ts (3 tests) 20ms`,
      'stdout | lib/ok.test.ts > prints',
      'hello',
      '',
      ` ${red('❯')} ${label} lib/a.test.ts (4 tests | ${red('1 failed')}) 12ms`,
      `${esc}[41m FAIL ${esc}[49m ${label} lib/a.test.ts > group > one`,
      `${esc}[41m FAIL ${esc}[49m ${label} lib/b.test.ts [ lib/b.test.ts ]`,
      ` Test Files  ${red('2 failed')} | 1 passed (3)`,
      '      Tests  1 failed | 6 passed (7)',
    ].join('\n');
    // The file line after the console block ends it, so a.test.ts is confirmed.
    expect(DC.failingTestFiles(out)).toEqual(['lib/a.test.ts', 'lib/b.test.ts']);
    const after = { 'h/p:lib/a.test.ts': { duration: 2, failed: true }, 'h/p:lib/b.test.ts': { duration: 0, failed: true } };
    expect(DC.cacheFailingFiles({ before: {}, after, output: out })).toEqual(['lib/a.test.ts', 'lib/b.test.ts']);
    expect(DC.ranTestFiles(out)).toBeNull();
  });
  it.each(labels)('a green run in colour names the files it ran with the project label %j', (label) => {
    const out = [` ${esc}[32m✓${esc}[39m ${label} lib/a.test.ts (3 tests) 5ms`, ' Test Files  1 passed (1)', '      Tests  3 passed (3)'].join('\n');
    expect(DC.ranTestFiles(out)).toEqual(['lib/a.test.ts']);
    expect(DC.failingTestFiles(out)).toBeNull();
  });
  it("npm's update notice after the summary is an exit line, not output after it (10.12)", () => {
    const out = [
      ' ❯ lib/__tests__/a.test.ts (4 tests | 1 failed) 12ms',
      ' FAIL  lib/__tests__/a.test.ts > group > one',
      ' Test Files  1 failed | 5 passed (6)',
      '      Tests  1 failed | 40 passed (41)',
      '',
      'npm notice',
      'npm notice New major version of npm available! 11.13.0 -> 12.2.3',
      'npm notice To update run: npm install -g npm@12.2.3',
    ].join('\n');
    expect(DC.failingTestFiles(out)).toEqual(['lib/__tests__/a.test.ts']);
    expect(DC.failingTestFiles(`${out}\n some test output`)).toBeNull();
  });
  it('null when it cannot account for every failure: no summary, a count that differs, unhandled errors, no FAIL line', () => {
    const fail = ' FAIL  lib/__tests__/a.test.ts > x';
    expect(DC.failingTestFiles(fail)).toBeNull();
    expect(DC.failingTestFiles(`${fail}\n Test Files  2 failed | 1 passed (3)`)).toBeNull();
    expect(DC.failingTestFiles(`${fail}\n Test Files  1 failed | 1 passed (3)\n Errors  1 error`)).toBeNull();
    expect(DC.failingTestFiles(`${fail}\n Unhandled Rejection\n Test Files  1 failed (1)`)).toBeNull();
    expect(DC.failingTestFiles(' Test Files  1 failed (1)')).toBeNull();
    expect(DC.failingTestFiles('src/x.js:1 SyntaxError (eslint)')).toBeNull();
    expect(DC.failingTestFiles(null as never)).toBeNull();
  });
  it('rf1 SEC-M1: a FAIL line a passing test printed never names a file, a .spec failure is never left out', () => {
    // The shape of a real vitest 3 run (non-TTY): a passing test prints a fake FAIL line for a file that never failed,
    // while the real failure is in a .spec file. Before the fix the printed file filled the count and the real one was
    // left out, so a rerun of the printed file alone turned the run green. The attack line is built here at run time.
    const fake = [' ', 'FAIL', '  ', 'ok', '.test.ts > fake'].join('');
    const real = (lines: string[]) => lines.join('\n');
    const exploit = real([
      ' ✓ ok.test.ts (1 test) 2ms',
      'stdout | ok.test.ts > prints',
      'hello',
      fake,
      '',
      '',
      ' ❯ b.spec.ts (1 test | 1 failed) 9ms',
      '   × fails in a spec 8ms',
      '',
      '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
      '',
      ' FAIL  b.spec.ts > fails in a spec',
      'AssertionError: expected 1 to be 3',
      '',
      ' Test Files  1 failed | 1 passed (2)',
      '      Tests  1 failed | 1 passed (2)',
    ]);
    expect(DC.failingTestFiles(exploit)).toEqual(['b.spec.ts']);
    // The printed line outside a console block (an empty line, then a reporter line, ends a block): the count catches it.
    const escaped = exploit.replace(`hello\n${fake}`, `hello\n\n ❯ ok.test.ts (1 test | 1 failed) 1ms\n${fake}`);
    expect(DC.failingTestFiles(escaped)).toBeNull();
    // A FAIL line no file line confirms (not the suite form): null.
    expect(DC.failingTestFiles(real([fake, ' Test Files  1 failed | 1 passed (2)']))).toBeNull();
    // A file line with failures and no FAIL line for it: null.
    expect(DC.failingTestFiles(real([' ❯ x.test.ts (1 test | 1 failed) 1ms', ' ❯ y.test.ts (1 test | 1 failed) 1ms', ' FAIL  x.test.ts > a', ' Test Files  1 failed (1)']))).toBeNull();
    // The suite form confirms itself: the file failed before any test ran, so vitest prints no file line for it.
    expect(DC.failingTestFiles(real([' FAIL  c.test.ts [ c.test.ts ]', 'Error: boom', ' Test Files  1 failed | 1 passed (2)']))).toEqual(['c.test.ts']);
  });
  const fail1 = ' ❯ lib/__tests__/a.test.ts (2 tests | 1 failed) 3ms\n FAIL  lib/__tests__/a.test.ts > x\n Test Files  1 failed | 2 passed (3)\n      Tests  1 failed | 9 passed (10)';
  it('dp1 r2 #2: null when the vitest summary is not the last block (a later tool printed, or failed, after it)', () => {
    expect(DC.failingTestFiles(`${fail1}\n   Start at  10:00:00\n   Duration  2.1s\n`)).toEqual(['lib/__tests__/a.test.ts']);
    expect(DC.failingTestFiles(`${fail1}\nnpm error Lifecycle script \`test\` failed with error:`)).toEqual(['lib/__tests__/a.test.ts']);
    for (const tail of ['ERROR: Coverage for lines (80%) does not meet global threshold (90%)', 'src/a.ts(3,1): error TS2304: x', '/src/a.js\n  1:1  error  no-undef']) {
      expect(DC.failingTestFiles(`${fail1}\n${tail}`), tail).toBeNull();
    }
    // A type error block of vitest --typecheck before the summary.
    expect(DC.failingTestFiles(`${fail1.replace(' Test Files', ' Type Errors  1 error\n Test Files')}`)).toBeNull();
  });
  it('dp1 r2 #2: bareVitest, a single plain vitest run, also through npm scripts (built strings)', () => {
    const scripts = { test: 'vitest run', 'test:cov': 'vitest run --coverage', chain: ['vitest run', 'tsc'].join(' && '), deep: 'npm run test' };
    for (const c of ['vitest run', 'npx vitest run --maxWorkers=2', 'npm test', 'npm run test', 'npm run deep', 'vitest --run lib']) expect(DC.bareVitest(c, scripts), c).toBe(true);
    const no = [
      ['vitest run', 'tsc'].join(' && '),
      ['vitest run', 'eslint .'].join('; '),
      'vitest run --coverage',
      'vitest run --typecheck',
      'vitest run --reporter=json',
      'vitest',
      'npm run test:cov',
      'npm run chain',
      'npm run missing',
      'node full.mjs',
      'tsc --noEmit',
    ];
    for (const c of no) expect(DC.bareVitest(c, scripts), c).toBe(false);
    // npm also runs pretest and posttest around test.
    expect(DC.bareVitest('npm test', { ...scripts, posttest: 'node check.mjs' })).toBe(false);
    expect(DC.bareVitest('npm test', null)).toBe(false);
  });
  it('dp1 r2 #3: ranTestFiles, the passed test files of a green vitest run, when they account for its count', () => {
    const esc = String.fromCharCode(27);
    const ok = [` ${esc}[32m✓${esc}[39m lib/__tests__/a.test.ts (3 tests) 5ms`, ' √ scripts\\__tests__\\b.test.mjs (2 tests) 9ms', ' Test Files  2 passed (2)', '      Tests  5 passed (5)'];
    expect(DC.ranTestFiles(ok.join('\n'))).toEqual(['lib/__tests__/a.test.ts', 'scripts/__tests__/b.test.mjs']);
    // A count the lines do not reach, a red or skipped file, or no summary: null.
    expect(DC.ranTestFiles([ok[0], ' Test Files  2 passed (2)'].join('\n'))).toBeNull();
    expect(DC.ranTestFiles([ok[0], ' Test Files  1 failed | 1 passed (2)'].join('\n'))).toBeNull();
    expect(DC.ranTestFiles(ok[0])).toBeNull();
    expect(DC.ranTestFiles('      Tests  3 passed (3)')).toBeNull();
  });
  it('dp1 r2 #6: a bail (the flag, the config, or a run cut short) gives no failing files', () => {
    expect(DC.bareVitest('vitest run --bail=1')).toBe(false);
    expect(DC.bareVitest('vitest run --bail 1')).toBe(false);
    expect(DC.configBails(['export default defineConfig({ test: { bail: 1 } });'].join(''))).toBe(true);
    expect(DC.configBails('export default defineConfig({ test: { include: ["a"] } });')).toBe(false);
    expect(DC.failingTestFiles(`${fail1.replace(' Test Files', ' Test run was interrupted\n Test Files')}`)).toBeNull();
  });
  it('dp1 r3 #1: a config, root, dir, project or shard flag is not bare, and the Test Files parts must add up to the total', () => {
    for (const flag of ['--config ci.config.mjs', '-c ci.config.mjs', '--config=ci.config.mjs', '--root sub', '-r sub', '--dir sub', '--project a', '--shard=1/2'])
      expect(DC.bareVitest(['vitest run', flag].join(' ')), flag).toBe(false);
    expect(DC.bareVitest('npm test', { test: ['vitest run', '-c', 'ci.config.mjs'].join(' ') })).toBe(false);
    // The reviewer's repro: bail in a config this module never read, 4 failing files, one printed.
    const cut = [' FAIL  lib/__tests__/a.test.ts > x', ' Test Files  1 failed | 1 passed (5)', '      Tests  1 failed | 3 passed (4)'].join('\n');
    expect(DC.failingTestFiles(cut)).toBeNull();
    const skipped = [' ❯ lib/__tests__/a.test.ts (1 test | 1 failed) 3ms', ' FAIL  lib/__tests__/a.test.ts > x', ' Test Files  1 failed | 1 passed | 1 skipped (3)', '      Tests  1 failed (1)'].join('\n');
    expect(DC.failingTestFiles(skipped)).toEqual(['lib/__tests__/a.test.ts']);
  });
  // RP-1 (FR-52): the shape of this repo's red full run (25c799f): passed files and slow tests whose names hold
  // "interrupted" and "aborted" (vitest lists slow tests by name on a passed file), one failing test file.
  const fullRun = (extra: string[] = []) =>
    [
      '> ravenseat@0.24.0 test',
      '> vitest run',
      '',
      ' RUN  v3.2.4 C:/prosjekter/x',
      '',
      ' ✓ tests/orchestrator/__tests__/redteam/rt07-interrupted.test.ts (2 tests) 65110ms',
      "   ✓ RT-07: interrupted in the middle, the user works on, and the queue finishes it > killed in the gates  32349ms",
      ' ✓ tests/orchestrator/lib/__tests__/undoMerge.test.ts (9 tests) 6001ms',
      '   ✓ ravenseat undo <id>: a conflicting revert is aborted > a later task changed the same lines  5515ms',
      ' ❯ tests/orchestrator/lib/__tests__/queueBlockers.test.ts (5 tests | 1 failed) 4415ms',
      '   × blocker reasons (pure) > the fixed table has exactly the agreed codes 8ms',
      '     → expected [ …(12) ] to deeply equal [ …(13) ]',
      ...extra,
      '',
      '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
      '',
      ' FAIL  tests/orchestrator/lib/__tests__/queueBlockers.test.ts > blocker reasons (pure) > the fixed table has exactly the agreed codes',
      "AssertionError: expected [ 'merge-conflict', 'aborted' ] to deeply equal [ 'merge-conflict' ]",
      '',
      '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯',
      '',
      ' Test Files  1 failed | 2 passed (3)',
      '      Tests  1 failed | 15 passed (16)',
      '   Start at  16:47:12',
      '   Duration  1310.2s (transform 9ms, setup 21ms, collect 221ms, tests 1300s, environment 0ms, prepare 220ms)',
      '',
      'npm notice',
      'npm notice New major version of npm available! 11.13.0 -> 12.2.3',
    ].join('\n');
  const QB = 'tests/orchestrator/lib/__tests__/queueBlockers.test.ts';
  it('RP-1 (FR-52): a test file or slow test NAMED with interrupted or aborted no longer hides the failing files', () => {
    // Before: the words counted anywhere, so every red full run of this repo recorded no failing files.
    expect(DC.failingTestFiles(fullRun())).toEqual([QB]);
    // A test's console output with the words, mid-line in a reporter line, or in an assertion: still known.
    expect(DC.failingTestFiles(fullRun(['', 'stdout | x.test.ts > y', 'the run was interrupted, bail out, aborted', '']))).toEqual([QB]);
  });
  it("RP-1: vitest's own cut-short and outside-a-test failure lines still give no failing files", () => {
    const at = (line: string) => fullRun(['', line]);
    for (const line of [
      '⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯',
      '⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯',
      ' Unhandled Rejection',
      'Vitest caught 1 unhandled error during the test run.',
      ' Type Errors  1 error',
      '⎯⎯⎯⎯ Startup Error ⎯⎯⎯⎯',
      'Cancelling test run. Press CTRL+c again to exit forcefully.',
      ' Test run was interrupted',
      ' CANCELLED  Test run cancelled.',
      'Bail: 1 failure',
    ])
      expect(DC.failingTestFiles(at(line)), line).toBeNull();
    expect(DC.cutShort(fullRun())).toBe(false);
    // The summary's own "Errors  n errors" line (an error outside a test file) is no tail line either.
    expect(DC.failingTestFiles(fullRun().replace('      Tests ', '     Errors  1 error\n      Tests '))).toBeNull();
  });
  it("RP-1 (FR-53): the failing files from vitest's results cache, only entries this run wrote, confirmed by the output", () => {
    const H = 'da39a3ee';
    const k = (p: string) => `${H}/:${p}`;
    const OK = 'tests/orchestrator/lib/__tests__/undoMerge.test.ts';
    const before = { [k(QB)]: { duration: 10, failed: false }, [k(OK)]: { duration: 5, failed: false }, [k('old/stale.test.ts')]: { duration: 3, failed: true } };
    const after = { ...before, [k(QB)]: { duration: 4415.2, failed: true }, [k(OK)]: { duration: 6001.1, failed: false } };
    // A file line swallowed by a console block (no empty line before it), so the output alone cannot confirm QB.
    const swallowed = fullRun().replace(
      ` ❯ ${QB}`,
      ['stdout | plugin/x.test.ts > prints', 'hello', ` ❯ ${QB}`].join('\n'),
    );
    expect(DC.failingTestFiles(swallowed)).toBeNull();
    expect(DC.cacheFailingFiles({ before, after, output: swallowed })).toEqual([QB]);
    // The old failed entry (not written by this run) never counts.
    expect(DC.cacheFailingFiles({ before, after, output: fullRun() })).toEqual([QB]);
    // Another run wrote a failing file at the same time: more files than the output's failed count, so null.
    const other = { ...after, [k('y/other.test.ts')]: { duration: 2, failed: true } };
    expect(DC.cacheFailingFiles({ before, after: other, output: swallowed })).toBeNull();
    // ... or swapped ours for its own (the count matches, but the reporter never marked that file): null.
    const swapped = { ...before, [k(OK)]: { duration: 6001.1, failed: false }, [k('y/other.test.ts')]: { duration: 2, failed: true } };
    expect(DC.cacheFailingFiles({ before, after: swapped, output: swallowed })).toBeNull();
    // Our entry left unchanged (a concurrent writer put the old value back): fewer files than the count, null.
    expect(DC.cacheFailingFiles({ before, after: before, output: swallowed })).toBeNull();
    // No snapshot from before the run, a cut-short run, or a summary that is not last: null.
    expect(DC.cacheFailingFiles({ before: null, after, output: swallowed })).toBeNull();
    expect(DC.cacheFailingFiles({ before, after, output: fullRun(['', ' Unhandled Rejection']) })).toBeNull();
    expect(DC.cacheFailingFiles({ before, after, output: `${fullRun()}\nsrc/a.ts(3,1): error TS2304: x` })).toBeNull();
  });
  it('RP-1 (FR-53): readVitestResults reads every results.json under node_modules/.vite/vitest; none is {}, a broken one null', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-vitest-cache-'));
    try {
      expect(DC.readVitestResults(root)).toEqual({});
      const dir = path.join(root, 'node_modules', '.vite', 'vitest', 'da39a3ee');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ version: '3.2.4', results: [[`:${QB}`, { duration: 1, failed: true }]] }));
      expect(DC.readVitestResults(root)).toEqual({ [`da39a3ee/:${QB}`]: { duration: 1, failed: true } });
      fs.writeFileSync(path.join(dir, 'results.json'), '{ broken');
      expect(DC.readVitestResults(root)).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('RP-1 (FR-23 rest): unknown failing files point to the log instead of naming one file', () => {
    expect(DC.unknownFilesText('C:/s/gates.log')).toBe('Red test files: unknown (the output does not account for every failure), see C:/s/gates.log.');
    expect(DC.unknownFilesText(null)).toMatch(/see the output above\.$/);
  });
  it('dp1 r3 #3: a run that shows skipped or todo tests is never counted as ran', () => {
    const files = ' ✓ lib/__tests__/a.test.ts (3 tests) 5ms\n Test Files  1 passed (1)\n';
    expect(DC.ranTestFiles(`${files}      Tests  3 passed (3)`)).toEqual(['lib/__tests__/a.test.ts']);
    for (const t of ['2 passed | 1 skipped (3)', '2 passed | 1 todo (3)']) expect(DC.ranTestFiles(`${files}      Tests  ${t}`), t).toBeNull();
    const perFile = ' ✓ lib/__tests__/a.test.ts (3 tests | 1 skipped) 5ms\n Test Files  1 passed (1)\n      Tests  3 passed (3)';
    expect(DC.ranTestFiles(perFile)).toBeNull();
  });
});

describe('base1: the {base} placeholder in a gate command', () => {
  const sha = 'a1b2c3d4'.repeat(5);
  const targeted = 'npx vitest run --changed {base} --passWithNoTests';
  it('fillBase: a valid 40-hex base is filled in; no base or a bad one runs the fallback (the targeted part removed)', () => {
    expect(DC.fillBase(targeted, sha)).toEqual({ command: `npx vitest run --changed ${sha} --passWithNoTests`, filled: true });
    expect(DC.fillBase('npx vitest run --changed={base}', sha.toUpperCase()).command).toBe(`npx vitest run --changed=${sha}`);
    for (const bad of [null, undefined, '', 'HEAD~1', sha.slice(1), [sha, 'x'].join(' && '), `${sha}0`, 'g'.repeat(40)])
      expect(DC.fillBase(targeted, bad), String(bad)).toEqual({ command: 'npx vitest run --passWithNoTests', filled: false, fallback: true });
    expect(DC.fillBase('npx vitest run --changed={base}', null).command).toBe('npx vitest run');
    expect(DC.fillBase('npx jest --changedSince {base}', null).command).toBe('npx jest');
    // No placeholder: untouched, whatever the base.
    expect(DC.fillBase('npm test', sha)).toEqual({ command: 'npm test', filled: false });
  });
  it('fillBase: a {base} that does not follow a flag has no fallback and is an error, never a guess', () => {
    for (const c of ['node check.mjs {base}', 'git diff {base}..HEAD', 'vitest run --changed "{base}"']) {
      const r = DC.fillBase(c, null);
      expect(r.command, c).toBeNull();
      expect(r.error, c).toMatch(/\{base\}/);
    }
    // With a valid base it is filled anyway: the gap is only the fallback.
    expect(DC.fillBase('node check.mjs {base}', sha).command).toBe(`node check.mjs ${sha}`);
  });
  it('bareVitest: the targeted form is a plain vitest run (its fallback is), a literal --changed or another {base} flag is not', () => {
    for (const c of [targeted, 'vitest run --changed={base}', 'npx vitest run --changed {base}']) expect(DC.bareVitest(c), c).toBe(true);
    // gates.mjs fills the gate command only, never a package.json script: there {base} would reach vitest as text.
    expect(DC.bareVitest('npm test', { test: 'vitest run --changed {base} --passWithNoTests' })).toBe(false);
    const no = ['vitest run --changed HEAD~1', 'vitest run --changed', 'vitest run --related src/a.ts', 'vitest run --config {base}', 'vitest run {base}', ['vitest run --changed {base}', 'tsc'].join(' && ')];
    for (const c of no) expect(DC.bareVitest(c), c).toBe(false);
  });
});

describe('readDelta: the change from git, never from a report', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  it('asks git for the name-status and the test files diff, without textconv or an external diff', () => {
    const calls: string[][] = [];
    const git = (args: string[]) => {
      calls.push(args);
      if (args.includes('--raw')) return raw(`M\t${T}`, 'M\tREADME.md');
      return diffOf(T, ['ok();']);
    };
    const c = DC.readDelta({ git, base: A, tip: B });
    expect(c.kind).toBe('delta');
    expect(calls[0]).toEqual(expect.arrayContaining(['diff', '--raw', A, B]));
    expect(calls.find((c) => c.includes('-U0'))).toEqual(expect.arrayContaining(['--no-ext-diff', '--no-textconv', A, B, '--', T]));
  });
  it('pins what user config could change: prefixes, relative paths, path quoting and pathspec magic (r1 #3)', () => {
    const calls: string[][] = [];
    const git = (args: string[]) => {
      calls.push(args);
      if (args.includes('--raw')) return raw(`M\t${T}`);
      return diffOf(T, ['ok();']);
    };
    expect(DC.readDelta({ git, base: A, tip: B }).kind).toBe('delta');
    for (const c of calls.filter((x) => x.includes('diff'))) {
      expect(c.slice(0, 3), c.join(' ')).toEqual(['-c', 'core.quotepath=off', '--literal-pathspecs']);
      expect(c, c.join(' ')).toEqual(expect.arrayContaining(['--no-relative']));
    }
    expect(calls.find((c) => c.includes('-U0'))).toEqual(expect.arrayContaining(['--src-prefix=a/', '--dst-prefix=b/']));
  });
  it('full when a changed test has no header in the diff (a prefix or path git printed otherwise)', () => {
    const other = 'lib/__tests__/other.test.ts';
    const git = (args: string[]) => (args.includes('--raw') ? raw(`M\t${T}`, `M\t${other}`) : diffOf(other, ['ok();']));
    const c = DC.readDelta({ git, base: A, tip: B });
    expect(c.kind).toBe('full');
    expect(c.reasons.join(';')).toMatch(/foo\.test\.ts.*not in the diff/);
  });
  it('full when git cannot answer or the refs are not full shas', () => {
    expect(DC.readDelta({ git: () => null, base: A, tip: B }).kind).toBe('full');
    expect(DC.readDelta({ git: () => ns(`M\t${T}`), base: 'HEAD~1', tip: B }).kind).toBe('full');
    expect(DC.readDelta({ git: (a: string[]) => (a.includes('--raw') ? raw(`M\t${T}`) : null), base: A, tip: B }).kind).toBe('full');
  });
  it("a test file must be one the test config's include runs, read from the config at the tip (r1 #4)", () => {
    const config = [
      "import { defineConfig } from 'vitest/config';",
      'export default defineConfig({',
      '  test: {',
      "    include: ['lib/**/__tests__/**/*.test.{ts,mjs}', 'scripts/__tests__/*.test.ts'],",
      "    setupFiles: ['lib/__tests__/yield.mjs'],",
      '  },',
      '});',
    ].join('\n');
    const shown: string[] = [];
    const gitFor = (rows: string[], cfgText: string | null = config) => (a: string[]) => {
      if (a.includes('show')) {
        shown.push(a[a.length - 1]);
        return a[a.length - 1] === `${B}:vitest.config.mjs` ? cfgText : null;
      }
      if (a.includes('--raw')) return raw(...rows.map((p) => `M\t${p}`));
      return rows.map((p) => diffOf(p, ['ok();'])).join('');
    };
    const ok = DC.readDelta({ git: gitFor(['lib/x/__tests__/a.test.ts', 'lib/__tests__/deep/b.test.mjs', 'scripts/__tests__/c.test.ts']), base: A, tip: B });
    expect(ok.kind).toBe('delta');
    expect(shown).toContain(`${B}:vitest.config.mjs`);
    for (const p of ['lib/x/__tests__/a.test.js', 'src/a.test.ts', 'lib/x/a.test.ts', 'scripts/__tests__/sub/c.test.ts']) {
      const c = DC.readDelta({ git: gitFor([p]), base: A, tip: B });
      expect(c.kind, p).toBe('full');
      expect(c.reasons.join(';'), p).toMatch(/include/);
    }
    // An include the reader cannot follow (not a list of plain strings) makes every test full.
    const odd = config.replace(/include: \[[^\]]*\]/, 'include: INCLUDE');
    expect(DC.readDelta({ git: gitFor(['lib/x/__tests__/a.test.ts'], odd), base: A, tip: B }).reasons.join(';')).toMatch(/include/);
    // AUD-B1-5 (8a): a projects config (several includes, some a variable) reads the literal lists; a test none of them
    // runs stays unknown (full), and a coverage block beside them keeps the whole include unreadable.
    const projects = [
      'const UNIT = files();',
      'export default defineConfig({ test: { projects: [',
      "  { test: { name: 'main', include: ['lib/**/__tests__/**/*.test.{ts,mjs}', 'scripts/__tests__/*.test.ts'], exclude: [...UNIT] } },",
      "  { test: { name: 'unit', include: UNIT } },",
      ' ] } });',
    ].join('\n');
    expect(DC.readDelta({ git: gitFor(['lib/x/__tests__/a.test.ts', 'scripts/__tests__/c.test.ts'], projects), base: A, tip: B }).kind).toBe('delta');
    const miss = DC.readDelta({ git: gitFor(['src/a.test.ts'], projects), base: A, tip: B });
    expect(miss.kind).toBe('full');
    expect(miss.reasons.join(';')).toMatch(/unknown whether this test runs/);
    expect(DC.testConfig("include: A, include: B").include).toBe(DC.UNREADABLE);
    // Our own vitest config: a tests-only change under tests/orchestrator is read as run (was UNREADABLE, so full).
    const ours = DC.testConfig(require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../../vitest.config.mjs'), 'utf8')).include;
    expect(Array.isArray(ours) && ours.some((re: RegExp) => re.test('tests/orchestrator/lib/__tests__/gateClass.test.ts'))).toBe(true);
    expect(ours[DC.PARTIAL]).toBe(true);
    expect(DC.testConfig(`${projects}\n coverage: { include: ['src/**'] }`).include).toBe(DC.UNREADABLE);
    // FINDINGS-PARSE-1: an include under any other block (optimizeDeps, deps.optimizer, browser) is no test list: closed.
    for (const extra of ["optimizeDeps: { include: ['src/**'] }", "deps: { optimizer: { web: { include: ['x'] } } }", "browser: { include: ['src/**'] }"]) {
      const two = `export default defineConfig({ ${extra}, test: { include: ['tests/**/*.test.ts'] } });`;
      expect(DC.testConfig(two).include, extra).toBe(DC.UNREADABLE);
    }
    expect(DC.testConfig("export default defineConfig({ test: { projects: [{ test: { include: ['a/*.test.ts'] } }, { test: { include: ['b/*.test.ts'] } }] } });").include).toHaveLength(2);
    // No config at the tip: the name rule alone, as before.
    expect(DC.readDelta({ git: gitFor(['src/a.test.ts'], null), base: A, tip: B }).kind).toBe('delta');
    expect(DC.globRe('a/**/*.test.{ts,mjs}').test('a/b/c/d.test.mjs')).toBe(true);
    expect(DC.globRe('a/**/*.test.{ts,mjs}').test('a/d.test.ts')).toBe(true);
    expect(DC.globRe('a/**/*.test.{ts,mjs}').test('ab/d.test.ts')).toBe(false);
  });
  it('a symlink or a submodule named like a test or a doc is full; so is a row without file modes (r1 L4)', () => {
    const gitRows = (rows: string) => (a: string[]) => (a.includes('--raw') ? rows : diffOf(T, ['ok();']));
    for (const [mode, word] of [['120000', 'symlink'], ['160000', 'submodule']]) {
      const c = DC.readDelta({ git: gitRows(ns(`:000000 ${mode} 0000000 2222222 A\t${T}`)), base: A, tip: B });
      expect(c.kind, mode).toBe('full');
      expect(c.reasons.join(';'), mode).toMatch(new RegExp(word));
      expect(DC.readDelta({ git: gitRows(ns(`:100644 ${mode} 1111111 2222222 M\tREADME.md`)), base: A, tip: B }).kind, mode).toBe('full');
    }
    // An executable test is still a regular file.
    expect(DC.readDelta({ git: gitRows(ns(`:100644 100755 1111111 2222222 M\t${T}`)), base: A, tip: B }).kind).toBe('delta');
    // readDelta asks for --raw: a plain name-status row (no modes) is not believed.
    expect(DC.readDelta({ git: gitRows(ns(`M\t${T}`)), base: A, tip: B }).reasons.join(';')).toMatch(/mode/);
  });
});
