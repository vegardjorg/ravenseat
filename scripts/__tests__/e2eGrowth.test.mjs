// =============================================================
// e2eGrowth.test.mjs: the slow E2E growth check (scripts/e2e-growth.mjs). Pure parts, and run() with an injected git,
// reader and log: no process starts, no real repo or log is read.
// =============================================================
import { describe, expect, it } from 'vitest';
import { addedLines, addedTests, growthHits, hitLine, isTestFile, latestTimes, okReason, parseArgs, run, THRESHOLD_SEC } from '../e2e-growth.mjs';

const SLOW = 'tests/orchestrator/__tests__/mergeOnce.test.ts';
const FAST = 'tests/orchestrator/__tests__/quick.test.ts';

/** A -U0 diff that adds `lines` (new-file numbers from `start`) to `file`. */
function diffAdding(file, start, lines) {
  return [
    `diff --git a/${file} b/${file}`,
    `index 111..222 100644`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${start - 1},0 +${start},${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
  ].join('\n');
}

/** run() with a fake git that answers the diff and the head file text; times from one log row. */
function fakeRun(argv, { diff, files, rows, slow = null, gitThrows = false }) {
  const calls = [];
  const deps = {
    git: (args) => {
      calls.push(args);
      if (gitThrows) throw new Error('fatal: bad revision');
      if (args.includes('diff')) return diff;
      if (args[0] === 'show') {
        const f = args[1].slice(args[1].indexOf(':') + 1);
        if (!(f in files)) throw new Error('missing');
        return files[f];
      }
      throw new Error(`unexpected git ${args.join(' ')}`);
    },
    readText: () => (slow ? JSON.stringify(slow) : null),
    rows: () => rows,
    mainTree: () => '/repo',
  };
  return { ...run(argv, deps), calls };
}

describe('addedLines', () => {
  it('maps the added lines of each file to their new-file numbers, across hunks and context lines', () => {
    const diff = [
      'diff --git a/x.test.ts b/x.test.ts',
      '--- a/x.test.ts',
      '+++ b/x.test.ts',
      '@@ -3,2 +3,3 @@',
      ' keep',
      '-old',
      '+new1',
      '+new2',
      '@@ -20 +21,0 @@',
      '-gone',
      '@@ -30,0 +31,1 @@',
      '+late',
      '\\ No newline at end of file',
      'diff --git a/y.ts b/y.ts',
      '--- /dev/null',
      '+++ b/y.ts',
      '@@ -0,0 +1 @@',
      '+one',
    ].join('\r\n');
    const m = addedLines(diff);
    expect([...m.get('x.test.ts')]).toEqual([4, 5, 31]);
    expect([...m.get('y.ts')]).toEqual([1]);
  });

  it('reads the next file header when a hunk ends before its counts run out', () => {
    const diff = [
      'diff --git a/x.test.ts b/x.test.ts',
      '--- a/x.test.ts',
      '+++ b/x.test.ts',
      '@@ -1,5 +1,5 @@',
      '+one',
      'diff --git a/y.ts b/y.ts',
      '--- a/y.ts',
      '+++ b/y.ts',
      '@@ -6,0 +7 @@',
      '+seven',
    ].join('\n');
    const m = addedLines(diff);
    expect([...m.keys()]).toEqual(['x.test.ts', 'y.ts']);
    expect([...m.get('x.test.ts')]).toEqual([1]);
    expect([...m.get('y.ts')]).toEqual([7]);
  });

  it('gives an empty map for an empty or missing diff, and skips a deleted file', () => {
    expect(addedLines('').size).toBe(0);
    expect(addedLines(undefined).size).toBe(0);
    expect(addedLines('diff --git a/z b/z\n--- a/z\n+++ /dev/null\n@@ -1 +0,0 @@\n-x').size).toBe(0);
  });

  it("reads an added '++ x' line ('+++ x' in the diff) and a removed '-- x' line as hunk lines, never as file headers", () => {
    const diff = [
      'diff --git a/x.test.ts b/x.test.ts',
      '--- a/x.test.ts',
      '+++ b/x.test.ts',
      '@@ -4,1 +4,3 @@',
      '--- old',
      '+++ counter',
      "+it('after', () => {});",
      '+one more',
      '@@ -10,0 +12 @@',
      '+late',
    ].join('\n');
    const m = addedLines(diff);
    expect([...m.keys()]).toEqual(['x.test.ts']);
    expect([...m.get('x.test.ts')]).toEqual([4, 5, 6, 12]);
  });

  it('reads the next file after a hunk ends even with no diff --git line between', () => {
    const diff = ['--- a/p.ts', '+++ b/p.ts', '@@ -1 +1 @@', '-a', '+b', '--- a/q.ts', '+++ b/q.ts', '@@ -0,0 +1,2 @@', '+c', '+d'].join('\n');
    const m = addedLines(diff);
    expect([...m.get('p.ts')]).toEqual([1]);
    expect([...m.get('q.ts')]).toEqual([1, 2]);
  });
});

describe('okReason and addedTests', () => {
  it('reads the e2e-ok reason on the nearest non-blank line above, and null without one or with an empty reason', () => {
    const lines = ['// e2e-ok: needs a real merge', '', "it('a', () => {});", '// e2e-ok:', "it('b', () => {});", '// other', "it('c', () => {});"];
    expect(okReason(lines, 2)).toBe('needs a real merge');
    expect(okReason(lines, 4)).toBeNull();
    expect(okReason(lines, 6)).toBeNull();
    expect(okReason(lines, 0)).toBeNull();
  });

  it('finds added it( and test( starts with modifiers, and ignores added lines inside a test', () => {
    const text = [
      "describe('x', () => {",
      "  it('first', async () => {", // 2
      '    expect(1).toBe(1);', // 3
      '  });',
      "  test.each([1, 2])('each %s', () => {});", // 5
      '  it.concurrent("conc", () => {});', // 6
      '  item(3);', // 7
      '  it(`tmpl ${x}`, () => {});', // 8
      '});',
    ].join('\n');
    const t = addedTests(text, new Set([2, 3, 5, 6, 7, 8]));
    expect(t.map((x) => [x.line, x.name])).toEqual([
      [2, 'first'],
      [5, 'each %s'],
      [6, 'conc'],
      [8, 'tmpl ${x}'],
    ]);
  });

  it('skips it( lines inside a template string or a block comment', () => {
    const text = [
      'const code = `', // 1
      "it('in a template', () => {});", // 2
      '`;', // 3
      '/*', // 4
      "  it('in a comment', () => {});", // 5
      '*/', // 6
      "it('real', () => {});", // 7
    ].join('\n');
    expect(addedTests(text, new Set([2, 5, 7])).map((x) => [x.line, x.name])).toEqual([[7, 'real']]);
  });
});

describe('isTestFile and latestTimes', () => {
  it('knows test files by name', () => {
    expect(isTestFile('a/b.test.ts')).toBe(true);
    expect(isTestFile('a/b.spec.mjs')).toBe(true);
    expect(isTestFile('a/b.ts')).toBe(false);
    expect(isTestFile(null)).toBe(false);
  });

  it('takes the newest row that has the file, and the slow list only for files no row has', () => {
    const rows = [
      { time: '2026-12-18T10:00:00Z', files: { [SLOW]: 120 } },
      { time: '2026-12-10T10:00:00Z', files: { [SLOW]: 594, [FAST]: 200 } },
      { time: '2026-12-17T10:00:00Z', files: { [FAST]: 30 } },
      null,
      { time: 'x' },
    ];
    const t = latestTimes(rows, { files: [{ file: SLOW, medianSec: 999 }, { file: 'other.test.ts', medianSec: 150 }] });
    expect(t.get(SLOW)).toBe(120);
    expect(t.get(FAST)).toBe(30);
    expect(t.get('other.test.ts')).toBe(150);
  });

  it('a row from an overloaded run counts only for a file with no calm row and no median', () => {
    const rows = [
      { time: '2026-12-17T10:00:00Z', files: { [FAST]: 30 } },
      { time: '2026-12-18T10:00:00Z', overloaded: true, files: { [FAST]: 190, [SLOW]: 900, 'only.test.ts': 70 } },
    ];
    const t = latestTimes(rows, { files: [{ file: SLOW, medianSec: 594 }] });
    expect(t.get(FAST)).toBe(30);
    expect(t.get(SLOW)).toBe(594);
    expect(t.get('only.test.ts')).toBe(70);
  });

  it('takes no time from null, an empty string or a boolean (Number() makes them 0)', () => {
    const rows = [{ time: '2026-12-18T00:00:00Z', files: { [SLOW]: null, [FAST]: '', 'b.test.ts': false, 'c.test.ts': '120' } }];
    const t = latestTimes(rows, { files: [{ file: SLOW, medianSec: 594 }, { file: 'd.test.ts', medianSec: null }] });
    expect(t.get(SLOW)).toBe(594);
    expect(t.has(FAST)).toBe(false);
    expect(t.has('b.test.ts')).toBe(false);
    expect(t.get('c.test.ts')).toBe(120);
    expect(t.has('d.test.ts')).toBe(false);
  });
});

describe('growthHits (acceptance 1 and 2)', () => {
  const text = ["describe('m', () => {", "  it('old', () => {});", "  it('new edge case', () => {});", '});'].join('\n');
  const added = new Map([[SLOW, new Set([3])]]);

  it('gives one hit naming file and test for an added it() in a file over 100 s without an e2e-ok comment', () => {
    const hits = growthHits(added, new Map([[SLOW, 594]]), () => text);
    expect(hits).toEqual([{ file: SLOW, line: 3, name: 'new edge case', sec: 594 }]);
    const line = hitLine(hits[0]);
    expect(line).toContain(`${SLOW}:3`);
    expect(line).toContain('"new edge case"');
    expect(line.startsWith('E2E-GROWTH: ')).toBe(true);
  });

  it('gives no hit with an e2e-ok reason above the test', () => {
    const ok = ["describe('m', () => {", "  it('old', () => {});", '  // e2e-ok: the rule lives in the real merge', "  it('new edge case', () => {});", '});'].join('\n');
    expect(growthHits(new Map([[SLOW, new Set([3, 4])]]), new Map([[SLOW, 594]]), () => ok)).toEqual([]);
  });

  it('gives no hit in a file at or under 100 s, a file with no time, or a non-test file', () => {
    expect(growthHits(added, new Map([[SLOW, THRESHOLD_SEC]]), () => text)).toEqual([]);
    expect(growthHits(added, new Map([[SLOW, 40]]), () => text)).toEqual([]);
    expect(growthHits(added, new Map(), () => text)).toEqual([]);
    expect(growthHits(new Map([['src/x.ts', new Set([3])]]), new Map([['src/x.ts', 500]]), () => text)).toEqual([]);
  });

  it('skips a file it cannot read at the head', () => {
    expect(growthHits(added, new Map([[SLOW, 594]]), () => null)).toEqual([]);
  });
});

describe('parseArgs', () => {
  it('reads base, head (default HEAD), root and --json', () => {
    expect(parseArgs(['--base', 'main', '--json'])).toEqual({ base: 'main', head: 'HEAD', root: null, json: true });
    expect(parseArgs(['--base', '--json'])).toMatchObject({ base: null, json: true });
  });
});

describe('run (acceptance 1, 2 and 3)', () => {
  const head = ["describe('m', () => {", "  it('added', () => {});", '});'].join('\n');
  const rows = [{ time: '2026-12-18T00:00:00Z', files: { [SLOW]: 594, [FAST]: 12 } }];

  it('prints one line per hit in a slow file and none for the same test in a fast file', () => {
    const diff = [diffAdding(SLOW, 2, ["  it('added', () => {});"]), diffAdding(FAST, 2, ["  it('added', () => {});"])].join('\n');
    const r = fakeRun(['--base', 'main', '--head', 'abc123'], { diff, files: { [SLOW]: head, [FAST]: head }, rows });
    expect(r.code).toBe(0);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toContain(`${SLOW}:2`);
    expect(r.calls[0]).toContain('main...abc123');
    expect(r.calls[0].slice(0, 2)).toEqual(['-c', 'core.quotepath=off']);
    // The user's own diff tool or textconv filter never changes the text the check reads.
    expect(r.calls[0]).toEqual(expect.arrayContaining(['--no-ext-diff', '--no-textconv']));
    expect(r.calls[1]).toEqual(['show', `abc123:${SLOW}`, '--no-textconv']);
  });

  it('refuses a ref that starts with a dash (it would read as a git option)', () => {
    const r = fakeRun(['--base', '-oops', '--head', 'abc'], { diff: '', files: {}, rows });
    expect(r.calls).toHaveLength(0);
    expect(r.out[0]).toContain('skipped');
  });

  it('uses the slow list when the log has no time for the file', () => {
    const r = fakeRun(['--base', 'main'], { diff: diffAdding(SLOW, 2, ["  it('added', () => {});"]), files: { [SLOW]: head }, rows: [], slow: { files: [{ file: SLOW, medianSec: 415 }] } });
    expect(r.out).toHaveLength(1);
  });

  it('--json gives the hits as one JSON line', () => {
    const r = fakeRun(['--base', 'main', '--json'], { diff: diffAdding(SLOW, 2, ["  it('added', () => {});"]), files: { [SLOW]: head }, rows });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0])).toEqual({ thresholdSec: 100, hits: [{ file: SLOW, line: 2, name: 'added', sec: 594 }], skipped: null });
  });

  it('never gives another exit code: no base, a bad ref, a git failure or a throwing log all end with code 0', () => {
    for (const r of [
      fakeRun([], { diff: '', files: {}, rows }),
      fakeRun(['--base', 'main;rm'], { diff: '', files: {}, rows }),
      fakeRun(['--base', 'main'], { diff: '', files: {}, rows, gitThrows: true }),
      fakeRun(['--base', 'main', '--json'], { diff: '', files: {}, rows, gitThrows: true }),
    ]) {
      expect(r.code).toBe(0);
      expect(r.out).toHaveLength(1);
      expect(r.out[0].startsWith('E2E-GROWTH: ')).toBe(false);
    }
    const throwing = run(['--base', 'main'], { git: () => '', readText: () => null, rows: () => { throw new Error('log broke'); }, mainTree: () => '/r' });
    expect(throwing).toEqual({ code: 0, out: ['E2E-GROWTH skipped: log broke'] });
  });
});
