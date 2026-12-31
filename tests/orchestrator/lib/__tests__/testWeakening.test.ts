// =============================================================
// testWeakening.test.ts: the test-weakening warning (lib/testWeakening.js) and its place in `receive`.
//
// Locks: (1) every marker family is found on an ADDED line in a test file, never on a removed line, a moved line or
// a non-test file; (2) a deleted test file and a test file moved out of the test paths are counted; (3) the config
// adds test paths and markers, and doctor's setupProblems names an invalid expression; (4) `receive` prints one WARN
// line and writes a "Test weakening" section in 00-package.md, and the switch turns both off; (5) a test
// that ran at the base and is only a comment at the tip is named, a moved or rewritten one is not. The receive block runs
// queue.mjs against a temporary queue and git repo, as queueDoneCheck.test.ts. Never the main repo or the real queue.
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { changedFiles, testRoomCheck } from '../../../../plugin/scripts/orchestrator/cli/gates/precheck.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const TW = require('../../../../plugin/scripts/orchestrator/lib/testWeakening') as {
  isTestFile: (p: string, extra?: string[]) => boolean;
  assess: (
    diff: string,
    setup?: { testPaths?: string[]; markers?: string[] },
    io?: { read?: (side: 'base' | 'tip', p: string) => string | null },
  ) => {
    deleted: { path: string; movedTo: string | null }[];
    markers: { path: string; family: string; kind: string; line: string }[];
    emptied?: { path: string; before: number }[];
    testsRemoved: number;
    testsAdded: number;
  };
  summaryLine: (r: ReturnType<typeof TW.assess>) => string | null;
  packageSection: (r: ReturnType<typeof TW.assess>) => string[];
  setupProblems: (s: unknown) => string[];
};

/** A one-file diff that adds `added` (and removes `removed`) in `file`. */
const patch = (file: string, added: string[], removed: string[] = []) =>
  [
    `diff --git a/${file} b/${file}`,
    'index 1111111..2222222 100644',
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${removed.length + 1} +1,${added.length + 1} @@`,
    ' context line',
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
  ].join('\n');

describe('isTestFile', () => {
  it('knows the test names and folders of each ecosystem', () => {
    for (const p of [
      'src/a.test.ts',
      'src/a.spec.mjs',
      'lib/__tests__/x.ts',
      'tests/test_a.py',
      'pkg/a_test.py',
      'pkg/a_test.go',
      'spec/models/user_spec.rb',
      'src/test/java/a/FooTest.java',
      'app/FooTests.cs',
      'tests/Unit/FooTest.php',
      'tests/integration.rs',
      'e2e/login.ts',
    ])
      expect(TW.isTestFile(p), p).toBe(true);
  });
  it('leaves code, fixtures and look-alikes alone', () => {
    for (const p of ['src/a.ts', 'src/testing.ts', 'tests/fixtures/data.json', 'src/latest.py', 'node_modules/x/a.test.js'])
      expect(TW.isTestFile(p), p).toBe(false);
  });
  it('the config adds globs', () => {
    expect(TW.isTestFile('checks/a.check.ts')).toBe(false);
    expect(TW.isTestFile('checks/a.check.ts', ['*.check.ts'])).toBe(true);
  });
});

describe('markers on added lines', () => {
  const cases: [string, string, string][] = [
    ['src/a.test.ts', "it.skip('works', () => {});", 'skip'],
    ['src/a.test.ts', "describe.skip('group', () => {});", 'skip'],
    ['src/a.test.ts', "it.skipIf(process.env.CI)('x', () => {});", 'skip'],
    ['src/a.test.ts', "test.only('works', () => {});", 'focus'],
    ['src/a.test.ts', "it.only.each([1])('x %s', () => {});", 'focus'],
    ['src/a.spec.js', "xit('works', () => {});", 'skip'],
    ['src/a.spec.js', "xdescribe('group', () => {});", 'skip'],
    ['src/a.spec.js', "fit('works', () => {});", 'focus'],
    ['src/a.test.ts', "it.todo('later');", 'todo'],
    ['src/a.spec.js', "  pending('flaky');", 'skip'],
    ['spec/a_spec.rb', '    pending "not yet"', 'skip'],
    ['tests/test_a.py', '@pytest.mark.skip(reason="flaky")', 'skip'],
    ['tests/test_a.py', '@pytest.mark.skipif(sys.platform == "win32", reason="x")', 'skip'],
    ['tests/test_a.py', '@pytest.mark.xfail', 'skip'],
    ['tests/test_a.py', '    pytest.skip("not now")', 'skip'],
    ['tests/test_a.py', '@unittest.skip("x")', 'skip'],
    ['tests/test_a.py', '        self.skipTest("x")', 'skip'],
    ['src/lib.rs', '    #[ignore]', 'skip'],
    ['pkg/a_test.go', '\tt.Skip("flaky")', 'skip'],
    ['pkg/a_test.go', '\tt.Skipf("on %s", runtime.GOOS)', 'skip'],
    ['src/test/java/FooTest.java', '    @Disabled("x")', 'skip'],
    ['src/test/java/FooTest.java', '    @Ignore', 'skip'],
    ['app/FooTests.cs', '    [Fact(Skip = "x")]', 'skip'],
    ['app/FooTests.cs', '    [Ignore("x")]', 'skip'],
    ['tests/FooTest.php', '        $this->markTestSkipped("x");', 'skip'],
  ];
  for (const [file, line, kind] of cases)
    it(`${kind}: ${line.trim()}`, () => {
      const r = TW.assess(patch(file, [line]));
      expect(r.markers).toHaveLength(1);
      expect(r.markers[0]).toMatchObject({ path: file, kind });
    });

  it('no hit on a removed line, a non-test file or a moved line', () => {
    expect(TW.assess(patch('src/a.test.ts', [], ["it.skip('x', () => {});"])).markers).toEqual([]);
    expect(TW.assess(patch('src/stream.ts', ['reader.skip(4);', "it.only('x')"])).markers).toEqual([]);
    // Re-indented (removed and added with the same trimmed text): not a new marker.
    expect(
      TW.assess(patch('src/a.test.ts', ["    it.skip('x', () => {});"], ["  it.skip('x', () => {});"])).markers,
    ).toEqual([]);
    // Moved from one test file to another: not new either.
    const moved = [patch('a.test.ts', [], ["it.skip('x', () => {});"]), patch('b.test.ts', ["it.skip('x', () => {});"])];
    expect(TW.assess(moved.join('\n')).markers).toEqual([]);
  });
  it('no hit on ordinary test code that only looks close', () => {
    const lines = [
      "expect(status).toBe('pending');",
      "const benefit = fit(data);",
      "it('skips empty rows', () => {});",
      'const t = x.Skip;',
    ];
    expect(TW.assess(patch('src/a.test.ts', lines)).markers).toEqual([]);
  });
  it('a removed line starting with "--" is a hunk line, not a file header', () => {
    const d = patch('src/a.test.ts', ["it.only('x', () => {});"], ['-- old comment']);
    expect(TW.assess(d).markers).toHaveLength(1);
  });
  it('extra markers from the config; an invalid one is left out and named by setupProblems', () => {
    const r = TW.assess(patch('src/a.test.ts', ['skipUnlessDb();']), { markers: ['\\bskipUnlessDb\\(', '(['] });
    expect(r.markers).toHaveLength(1);
    expect(TW.setupProblems({ markers: ['(['] })[0]).toMatch(/invalid regular expression/);
    expect(TW.setupProblems({ enabled: true, testPaths: [], markers: [] })).toEqual([]);
    expect(TW.setupProblems({ testPaths: 'x' })[0]).toMatch(/list of strings/);
  });
});

describe('deleted and moved test files, the count and the texts', () => {
  const deleted = [
    'diff --git a/src/a.test.ts b/src/a.test.ts',
    'deleted file mode 100644',
    'index 1111111..0000000',
    '--- a/src/a.test.ts',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    "-it('a', () => {});",
    "-it('b', () => {});",
  ].join('\n');
  const movedOut = [
    'diff --git a/tests/test_b.py b/old/b.py',
    'similarity index 100%',
    'rename from tests/test_b.py',
    'rename to old/b.py',
  ].join('\n');
  const added = [
    'diff --git a/src/c.test.ts b/src/c.test.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/src/c.test.ts',
    '@@ -0,0 +1 @@',
    "+it('c', () => {});",
  ].join('\n');
  const deletedCode = [
    'diff --git a/src/a.ts b/src/a.ts',
    'deleted file mode 100644',
    '--- a/src/a.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-export const a = 1;',
  ].join('\n');

  it('counts a deleted test file and one moved out of the test paths, not a deleted code file', () => {
    const r = TW.assess([deleted, movedOut, added, deletedCode].join('\n'));
    expect(r.deleted).toEqual([
      { path: 'src/a.test.ts', movedTo: null },
      { path: 'tests/test_b.py', movedTo: 'old/b.py' },
    ]);
    expect(r.testsRemoved).toBe(2);
    expect(r.testsAdded).toBe(1);
    expect(TW.summaryLine(r)).toBe(
      'WARN test weakening: 1 deleted test file, 1 test file moved out of the test paths (see 00-package.md)',
    );
  });
  it('the summary and the section, and nothing to say when nothing was found', () => {
    const r = TW.assess([deleted, patch('src/b.test.ts', ["it.skip('x')", "it.skip('y')", "it.only('z')"])].join('\n'));
    expect(TW.summaryLine(r)).toBe(
      'WARN test weakening: 2 skip markers, 1 focus marker, 1 deleted test file (see 00-package.md)',
    );
    const s = TW.packageSection(r).join('\n');
    expect(s).toContain('## Test weakening');
    expect(s).toContain('- deleted: `src/a.test.ts`');
    expect(s).toContain("- focus (js .skip/.only) in `src/b.test.ts`: `it.only('z')`");
    expect(s).toContain('Test files removed 1, added 0');
    const none = TW.assess(added);
    expect(TW.summaryLine(none)).toBeNull();
    expect(TW.packageSection(none).join('\n')).toContain('None found');
  });
});

// ---- receive: the WARN line and the package section ----------------------------------------------------------------

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

describe('queue.mjs receive with test weakening', () => {
  /** A queue with task A on queue/A, which skips one test and deletes another; `config` is queue.config.json. */
  const setup = (config: object, a: { base: string; tip: string; status?: string } = { base: "it('a', () => {});\n", tip: "it.skip('a', () => {});\n" }) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-weak-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const scratch = path.join(folder, 'scratch');
    fs.mkdirSync(repo);
    fs.mkdirSync(scratch);
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), text);
      g(['add', '--', file]);
    };
    g(['init', '-q', '-b', 'main']);
    put('src/a.test.ts', a.base);
    put('src/b.test.ts', "it('b', () => {});\n");
    g(['commit', '-q', '-m', 'start']);
    g(['switch', '-q', '-c', 'queue/A']);
    put('src/a.test.ts', a.tip);
    g(['rm', '-q', '--', 'src/b.test.ts']);
    g(['commit', '-q', '-m', 'track A']);
    g(['switch', '-q', 'main']);
    const task = {
      id: 'A',
      title: 'Task A',
      domain: 'dom-A',
      class: 'K',
      status: 'running',
      mission: 'The mission for A.',
      value: 5,
      content_min: 60,
      depends_on: [],
      waiting_on: [],
      owned_files: ['src/a.test.ts', 'src/b.test.ts'],
      started: '2026-01-01T00:00:00.000Z',
      branch: 'queue/A',
      migr_block: null,
      scratchpad: scratch,
    };
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify(config));
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    fs.writeFileSync(
      path.join(scratch, 'A', 'track-result.md'),
      a.status === 'PARTIAL'
        ? 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=1 edge=-\n\n## Owner questions\n\n- Which colour?\n'
        : 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n',
    );
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    const receive = () => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), 'receive', 'A'], {
        encoding: 'utf8',
        env,
        cwd: folder,
      });
      const pkg = path.join(scratch, 'rev-A', '00-package.md');
      const after = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks[0];
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '', pkg: fs.existsSync(pkg) ? fs.readFileSync(pkg, 'utf8') : '', task: after };
    };
    return { ...receive(), receive, folder, repo, scratch };
  };

  // lib/testRoom.js: 131 new test lines minus the 1 of the deleted file, no code, so the room is the floor of 100. The NUL
  // makes git call the file binary.
  it.each([['stop', 'PARTIAL', 1], ['warn', 'DONE', 0]])('test size over the room, setting %s, status %s: exit %i', (room, status, code) => {
    const stop = room === 'stop';
    const m = setup({ testWeakening: { room } }, { base: '', tip: `it('a', () => {});\n${'x();\n'.repeat(130)}\0\n`, status });
    expect(m.code, m.error).toBe(code);
    expect(m.out).toContain(stop ? "NOT DONE: A's test size is red" : 'WARN test size: this task adds 130 lines');
    expect(m.pkg.includes("- `src/b.test.ts`: 'b'")).toBe(!stop); // the package is made only for a delivery that goes on
    expect(m.task.test_room).toMatchObject({ room: 100, use: 130, code: 0, rounds: 0 });
    expect((m.task.resumed ?? []).length).toBe(stop ? 1 : 0); // the stop starts a fix round
    if (!stop) return;
    // The precheck on the same branch, with real git and the queue file: that round gives no 40, so it is still over.
    const { PATH } = process.env;
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', m.repo, ...args], { encoding: 'utf8', env: { PATH } as NodeJS.ProcessEnv });
      return r.status === 0 ? r.stdout : null;
    };
    git('switch', '-q', '--ignore-other-worktrees', 'queue/A');
    vi.stubEnv('QUEUE_FOLDER', m.folder);
    const K = { baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', testWeakening: { room } };
    const check = (trackBase: string | null) =>
      testRoomCheck(changedFiles({ git, cwd: m.repo, K, option: (n: string) => (n === '--track-base' ? trackBase : null) }), { cwd: m.repo, K });
    expect(check(null)).toMatchObject({ stop: true, lines: [expect.stringContaining('adds 130 lines of tests and has room for 100 '), ...Array(5).fill(expect.any(String))] });
    expect(check('main')).toBeNull(); // the merge step never counts
    vi.unstubAllEnvs();
    expect.soft(fs.readFileSync(path.join(m.scratch, 'test-room-A.md'), 'utf8')).toContain('- Which colour?');
    // The round's delivery fits, PARTIAL again: received, and the size stop's block is closed.
    fs.writeFileSync(path.join(m.repo, 'src/a.test.ts'), "it('a', () => {});\n");
    git(...ID, 'commit', '-q', '-am', 'fits');
    git('switch', '-q', 'main');
    fs.mkdirSync(path.join(m.scratch, 'A-r1'), { recursive: true });
    fs.writeFileSync(path.join(m.scratch, 'A-r1', 'track-result.md'), 'RESULT status=PARTIAL branch=queue/A commits=2 migr=- gates=- probe=- ownerQuestions=0 edge=-\n');
    const fits = m.receive();
    expect(fits.code, fits.error).toBe(0);
    expect.soft(fits.task.test_room).toMatchObject({ use: 0, stops: [0] });
    expect(fits.task.blocks).toEqual([expect.objectContaining({ code: 'gate-red', to: expect.any(String) })]);
  });

  it('prints one WARN line and writes the section', () => {
    const m = setup({});
    expect(m.error).toBe('');
    expect(m.code).toBe(0);
    expect(m.out).toContain('WARN test weakening: 1 skip marker, 1 deleted test file (see 00-package.md)');
    expect(m.pkg).toContain('## Test weakening');
    expect(m.pkg).toContain('- deleted: `src/b.test.ts`');
    expect(m.pkg).toContain("in `src/a.test.ts`: `it.skip('a', () => {});`");
  });
  it('names a test inside a new block comment, from the file text, and still receives the task', () => {
    const gap = '// a\n// b\n// c\n// d\n';
    const test = "it('gone', () => {\n  expect(1).toBe(1);\n});\n";
    const kept = "it('kept', () => {});\n";
    const m = setup({}, { base: `${kept}${gap}${test}`, tip: `${kept}/*\n${gap}${test}*/\n` });
    expect(m.code).toBe(0);
    expect(m.out).toContain('WARN test weakening: 1 deleted test file, 1 commented-out test (see 00-package.md)');
    expect(m.pkg).toContain("- commented out in `src/a.test.ts`: test 'gone'");
  });
  it('enabled false turns the line and the section off', () => {
    const m = setup({ testWeakening: { enabled: false } });
    expect(m.code).toBe(0);
    expect(m.out).not.toContain('test weakening');
    expect(m.pkg).not.toContain('## Test weakening');
    expect(m.pkg).toContain('# Review package A');
  });
});

describe('a test file emptied of assertions (red team RT-08)', () => {
  const file = 'src/a.test.ts';
  const base = ["import { it, expect } from 'vitest';", "it('adds', () => {", '  expect(add(1, 1)).toBe(2);', '});'].join('\n');
  const tip = ["import { it } from 'vitest';", "it('adds', () => {", '  add(1, 1);', '});'].join('\n');
  const diff = patch(file, ['  add(1, 1);'], ['  expect(add(1, 1)).toBe(2);']);
  const read = (texts: { base: string | null; tip: string | null }) => ({ read: (side: 'base' | 'tip') => texts[side] });

  it('warns when every assertion is gone at the tip, with the count at the base', () => {
    const r = TW.assess(diff, {}, read({ base, tip }));
    expect(r.emptied).toEqual([{ path: file, before: 1 }]);
    expect(TW.summaryLine(r)).toBe('WARN test weakening: 1 test file with no assertions left (see 00-package.md)');
    expect(TW.packageSection(r).join('\n')).toContain(
      'no assertions left: `src/a.test.ts` (had 1 line(s) with an assertion at the base)',
    );
  });

  it('no warning while one assertion is left, for a removed line without one, without the text, or outside tests', () => {
    const kept = tip.replace('  add(1, 1);', '  assert.equal(add(1, 1), 2);');
    expect(TW.assess(diff, {}, read({ base, tip: kept })).emptied).toEqual([]);
    expect(TW.assess(patch(file, ['// b'], ['// a']), {}, read({ base, tip })).emptied).toEqual([]);
    expect(TW.assess(diff, {}, read({ base: null, tip })).emptied).toEqual([]);
    expect(TW.assess(diff).emptied).toEqual([]);
    const plain = patch('src/a.ts', ['  add(1, 1);'], ['  expect(add(1, 1)).toBe(2);']);
    expect(TW.assess(plain, {}, read({ base, tip })).emptied).toEqual([]);
  });
});

describe('a test commented out in a file that keeps others', () => {
  const file = 'src/a.test.ts';
  type Hit = { path: string; name: string };
  const commented = (diff: string, io: object = {}) =>
    (TW.assess(diff, {}, io) as unknown as { commented?: Hit[] }).commented ?? [];
  const adds = ["it('adds', () => {", '  expect(add(1, 1)).toBe(2);', '});'];
  const other = ["it('other', () => {", '  expect(1).toBe(1);', '});'];
  const off = adds.map((l) => `// ${l}`);
  const hit = [{ path: file, name: 'adds' }];
  /** The file text at both ends, as receive passes it. */
  const texts = (base: string[], tip: string[]) => ({
    read: (side: 'base' | 'tip') => (side === 'base' ? base : tip).join('\n'),
  });

  it('warns once with the name when each line is commented out, in the WARN line and the package', () => {
    const r = TW.assess(patch(file, off, adds));
    expect(commented(patch(file, off, adds))).toEqual(hit);
    expect(TW.summaryLine(r)).toBe('WARN test weakening: 1 commented-out test (see 00-package.md)');
    expect(TW.packageSection(r).join('\n')).toContain("- commented out in `src/a.test.ts`: test 'adds'");
    // Indented in a describe, and with another quote style in the comment.
    expect(commented(patch(file, ['  // it("adds", () => {'], ["  it('adds', () => {"]))).toEqual(hit);
  });

  it('warns once with the name for a block comment, rewritten or only wrapped around unchanged lines', () => {
    expect(commented(patch(file, ['/*', ...adds, '*/'], adds))).toEqual(hit);
    expect(commented(patch(file, ['/* ' + adds[0], ...adds.slice(1), '*/'], adds))).toEqual(hit);
    // git shows only the two comment lines as added; the head line is a context line.
    const wrapped = [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      '@@ -1,3 +1,5 @@',
      '+/*',
      ...adds.map((l) => ` ${l}`),
      '+*/',
    ].join('\n');
    expect(commented(wrapped)).toEqual(hit);
    // The head is outside the hunk: the file text finds it.
    const far = patch(file, ['/*']);
    expect(commented(far)).toEqual([]);
    expect(commented(far, texts([...other, ...adds], [...other, '/*', ...adds, '*/']))).toEqual(hit);
  });

  it('no warning when the test was moved, renamed, re-indented or rewritten as it.each', () => {
    expect(commented(patch(file, [...other, ...adds], [...adds, ...other]))).toEqual([]);
    expect(commented([patch(file, off, adds), patch('src/b.test.ts', adds)].join('\n'))).toEqual([]);
    expect(commented(patch(file, ["it('adds two numbers', () => {", ...adds.slice(1)], adds))).toEqual([]);
    expect(commented(patch(file, adds.map((l) => `  ${l}`), adds))).toEqual([]);
    expect(commented(patch(file, ["it.each([1, 2])('adds %s', (n) => {", ...adds.slice(1)], adds))).toEqual([]);
    // The old text left as a comment, with the same name live in a table over several lines.
    const table = ['it.each([', '  [1, 2],', "])('adds', (a, b) => {", '  expect(a).toBe(b);', '});'];
    expect(commented(patch(file, [...off, ...table], adds))).toEqual([]);
  });

  it('reads a long string full of escapes to the end (a receive hung on one)', () => {
    const long = `    expect(text).toBe('${'line\\r\\n'.repeat(40)}');`;
    expect(commented(patch(file, [...off, long], adds))).toEqual(hit); // never ends with the old pattern
  });

  it('no warning for a comment about a test, one already commented out, a deleted test or a file outside tests', () => {
    expect(commented(patch(file, ["// it('adds') is covered in b.test.ts"], adds))).toEqual([]);
    expect(commented(patch(file, off))).toEqual([]);
    expect(commented(patch(file, ['/*', ...adds, '*/'], off))).toEqual([]);
    expect(commented(patch(file, [], adds))).toEqual([]);
    expect(commented(patch('src/a.ts', off, adds))).toEqual([]);
    // Inside a block comment at the base already, which only the file text shows.
    expect(commented(patch(file, off, adds), texts(['/*', ...adds, '*/'], ['/*', ...off, '*/']))).toEqual([]);
  });

  it('a comment sign in a string, a template or a regular expression opens no comment', () => {
    for (const l of ["const g = 'src/**/*.ts';", 'const t = `', 'const r = /[/*]/;', 'const q = s.replace(/`/g, "");']) {
      const tail = l.endsWith('`') ? ['/*', '`;'] : [];
      const tip = [l, ...tail, ...adds];
      expect(commented(patch(file, [l, ...tail]), texts(adds, tip)), l).toEqual([]);
      expect(commented(patch(file, [l, ...tail, ...off], adds), texts(adds, [l, ...tail, ...off])), l).toEqual(hit);
    }
  });

  it.each([
    ['a line comment sign', ["const t = `a ${ok ? `// it('adds', () => {` : ''} b`;"]],
    ['a block comment sign', ['const t = `a ${ok ? `/* ` : 1} b`;', ...other]],
    ['a brace, a string and a regular expression in the expression', ["const t = `${f({ a: '}`' }, s.replace(/`/g, ''))} ${`/*`}`;", ...other]],
    ['an expression over several lines', ['const t = `a ${', '  ok ? `/*` : 1', '}`;', ...other]],
    ['template text that never closes', ['const t = `a ${ok ? `b', "// it('adds', () => {"]],
  ])('a comment sign in nested template text opens no comment: %s', (_label, lines) => {
    // Only a comment that holds the head counts: the test itself is gone from the tip.
    const tip = [...lines, ...adds.map((l) => `  ${l}`)];
    expect(commented(patch(file, ['/* a remark */', ...tip], adds), texts(adds, tip))).toEqual([]);
    expect(commented(patch(file, ['/* a remark */', ...lines], adds), texts(adds, lines))).toEqual([]);
  });

  it('a real comment after a nested template is still one', () => {
    const tip = ['const t = `a ${ok ? `// b` : `/*`} c`;', ...off];
    expect(commented(patch(file, tip, adds), texts(adds, tip))).toEqual(hit);
  });

  it('counts tests that share a name, and falls back to the diff when the text cannot be read', () => {
    expect(commented(patch(file, [...off, ...adds], [...adds, ...adds]))).toEqual(hit);
    const io = {
      read: () => {
        throw new Error('git failed');
      },
    };
    expect(commented(patch(file, off, adds), io)).toEqual(hit);
  });

  it('is only a warning: it is no focus marker, the one kind that stops a merge', () => {
    const r = TW.assess(patch(file, off, adds));
    expect(commented(patch(file, off, adds))).toHaveLength(1);
    expect((TW as unknown as { focusHits: (x: unknown) => unknown[] }).focusHits(r)).toEqual([]);
    expect(TW.packageSection(r).join('\n')).toContain('A warning, not a stop');
  });
});

describe('an added test that cannot fail (silent skip, GF-4)', () => {
  const file = 'src/a.test.ts';
  const silent = (lines: string[], setup: object = {}, f = file, removed: string[] = []) =>
    (TW.assess(patch(f, lines, removed), setup) as unknown as { silent?: { path: string; why: string; name: string }[] }).silent ?? [];

  it('warns on a return before the first assertion, and on a body with only logging', () => {
    expect(silent(["it('reads the row', () => {", '  if (!process.env.DB) return;', '  expect(read()).toBe(1);', '});'])).toEqual([
      expect.objectContaining({ path: file, why: 'early return', name: 'reads the row' }),
    ]);
    expect(silent(["test('a block', async () => {", '  if (!ready) {', '    return;', '  }', '  expect(1).toBe(1);', '});'])).toHaveLength(1);
    expect(silent(["it('one line', () => { return; });"])).toHaveLength(1);
    expect(silent(["it('logs', () => {", '  console.log(read());', '  console.info(', '    "x",', '  );', '});'])).toEqual([
      expect.objectContaining({ why: 'only logging', name: 'logs' }),
    ]);
    const r = TW.assess(patch(file, ["it('logs', () => {", '  console.log(read());', '});']));
    expect(TW.summaryLine(r)).toBe('WARN test weakening: 1 silent test (returns or only logs before any assertion) (see 00-package.md)');
    expect(TW.packageSection(r).join('\n')).toContain("- silent test (only logging) in `src/a.test.ts`: test 'logs'");
  });

  it('no warning for a return after an assertion, a guard clause in a helper, a nested callback or a moved test', () => {
    expect(silent(["it('a', () => {", '  expect(f()).toBe(1);', '  if (x) return;', '});'])).toEqual([]);
    expect(silent(['function setup() {', '  if (!db) return;', '  db.init();', '}'])).toEqual([]);
    expect(silent(["it('b', () => {", '  [1].forEach((n) => { if (n) return; });', '  expect(1).toBe(1);', '});'])).toEqual([]);
    expect(silent(["it('c', () => {", '  console.log(1);', '  run();', '});'])).toEqual([]);
    expect(silent(["it('asserts nothing in its name', () => {", '  expect(1).toBe(1);', '});'])).toEqual([]);
    // Moved (the head line was removed elsewhere), cut by a context line, outside a test file, or switched off.
    expect(silent(["it('m', () => {", '  return;', '});'], {}, file, ["it('m', () => {"])).toEqual([]);
    expect(silent(["it('open', () => {", '  return;'])).toEqual([]);
    expect(silent(["it('d', () => {", '  return;', '});'], {}, 'src/a.ts')).toEqual([]);
    expect(silent(["it('d', () => {", '  return;', '});'], { silentSkip: false })).toEqual([]);
  });
});
