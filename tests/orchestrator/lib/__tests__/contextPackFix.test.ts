// CTX-MAP-FIX-1: the context map fixes from the external review 13.12, one describe per point (pure logic plus fs on a
// temp folder; no process is started).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const CP = require('../../../../plugin/scripts/orchestrator/lib/contextPack.js') as any;

/** A fake repo: text per path; grep returns the files that contain one of the stems (like git grep -F). */
const repo = (text: Record<string, string>) => ({
  files: Object.keys(text),
  read: (p: string) => (p in text ? text[p] : null),
  grep: (stems: string[]) => Object.keys(text).filter((p) => stems.some((s) => text[p].includes(s))),
});

describe('1: an index file is searched by its folder name', () => {
  it('uses the folder name instead of the word index', () => {
    expect(CP.searchStems(['src/orders/index.ts', 'src/util.js', 'README.md'])).toEqual(['orders', 'util']);
  });

  it('finds an importer of ./orders that never names index', () => {
    const r = repo({
      'src/orders/index.ts': 'export function placeOrder() {}\n',
      'src/app.ts': "import { placeOrder } from './orders';\nplaceOrder();\n",
    });
    const pack = CP.buildPack({ track: 'T', owned: ['src/orders/index.ts'], runner: 'vitest', ...r });
    expect(pack.text).toMatch(/imported by \(1\): src\/app\.ts/);
  });
});

describe('2: tests are also matched by file name, as candidates', () => {
  const text = {
    'src/checkout.js': 'function pay() {}\nmodule.exports = { pay };\n',
    'tests/flow.test.ts': "it('pays', () => {});\n",
  };

  it('asks one tracked-file name lookup when no test imports or names the file, and marks the hit a candidate', () => {
    const asked: string[][] = [];
    const listTests = (stems: string[]) => (asked.push(stems), ['tests/checkout.test.ts', 'tests/other.test.ts']);
    const pack = CP.buildPack({ track: 'T', owned: ['src/checkout.js'], runner: 'vitest', ...repo(text), files: undefined, listTests });
    expect(asked).toEqual([['checkout']]);
    expect(pack.text).toContain('test candidates by file name only (1');
    expect(pack.text).toContain('npx vitest run tests/checkout.test.ts');
    expect(pack.text).not.toContain('tests/other.test.ts');
    const start = CP.readyStartBlock({ facts: pack.facts, read: repo(text).read, runner: 'vitest' }).join('\n');
    expect(start).toContain('Test  tests/checkout.test.ts (name match only: a candidate)');
  });

  it('lists an owned test path first, and needs no lookup then', () => {
    const t2 = { ...text, 'a/checkout.test.ts': "require('../src/checkout.js');\n", 'z/checkout.spec.ts': "require('../src/checkout.js');\n" };
    let asked = 0;
    const pack = CP.buildPack({
      track: 'T',
      owned: ['src/checkout.js', 'z/checkout.spec.ts'],
      runner: 'vitest',
      ...repo(t2),
      listTests: () => (asked++, []),
    });
    expect(asked).toBe(0);
    expect(pack.facts.get('src/checkout.js').tests).toEqual(['z/checkout.spec.ts', 'a/checkout.test.ts']);
  });
});

describe('3: a file that was not read says why', () => {
  it('shows a 3 MiB owned file as large, not new (fileReader on a real file)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-fix-'));
    try {
      fs.mkdirSync(path.join(dir, 'src'));
      fs.writeFileSync(path.join(dir, 'src', 'big.js'), `// ${'x'.repeat(3 * 1024 * 1024)}\n`);
      fs.writeFileSync(path.join(dir, 'src', 'small.js'), 'module.exports = {};\n');
      const fr = CP.fileReader(dir);
      expect(fr.read('src/big.js')).toBeNull();
      expect(fr.status('src/big.js')).toBe('large');
      expect(fr.status('src/small.js')).toBe('ok');
      expect(fr.status('src/none.js')).toBe('missing');
      expect(fr.status('src')).toBe('unreadable');
      const pack = CP.buildPack({ track: 'T', owned: ['src/big.js', 'src/none.js'], read: fr.read, status: fr.status, grep: () => [] });
      const big = pack.text.split('## src/big.js')[1].split('## ')[0];
      expect(big).toContain('large file (over 2 MiB, exists, not read here)');
      expect(big).not.toContain('new file');
      expect(pack.text.split('## src/none.js')[1]).toContain('new file (not in the tree yet)');
      const start = CP.readyStartBlock({ facts: pack.facts, notes: pack.notes, read: fr.read }).join('\n');
      expect(start).toContain('File  src/big.js over 2 MiB, exists, not read');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says unreadable for a file that exists but failed to read', () => {
    const pack = CP.buildPack({ track: 'T', owned: ['src/x.js'], read: () => null, status: () => 'unreadable', grep: () => [] });
    expect(pack.text).toContain('exists but could not be read');
    expect(pack.text).not.toContain('new file');
  });
});

describe('4: an unknown runner prints no guessed vitest command', () => {
  const r = repo({
    'lib/a.js': 'function a() {}\nmodule.exports = { a };\n',
    'lib/a.test.js': "require('./a.js');\n",
  });

  it('shows only the test files when the runner is unknown', () => {
    expect(CP.runCommand(['x.test.ts'], null)).toBeNull();
    const pack = CP.buildPack({ track: 'T', owned: ['lib/a.js', 'lib/a.test.js'], runner: null, ...r });
    expect(pack.text).not.toContain('vitest');
    expect(pack.text).toContain('lib/a.test.js (test runner unknown');
  });

  it('uses the project confirmed command (tests.runFiles) before any runner', () => {
    expect(CP.runCommand(['x.test.ts'], 'vitest', 'ravenseat test {files}')).toBe('ravenseat test x.test.ts');
    const pack = CP.buildPack({ track: 'T', owned: ['lib/a.js'], runner: null, runFiles: 'npm test -- {files}', ...r });
    expect(pack.text).toContain('`npm test -- lib/a.test.js`');
  });
});

describe('5: plain relative resolution ranks before a parent-folder match', () => {
  it('ranks the file next to the importer first and marks the folders above', () => {
    const files = new Set(['a/b/x.js', 'a/x.js', 'x.js']);
    const got = CP.resolveRanked('a/b/c.js', './x.js', (p: string) => files.has(p));
    expect(got).toEqual([
      { path: 'a/b/x.js', parent: false },
      { path: 'a/x.js', parent: true },
      { path: 'x.js', parent: true },
    ]);
  });

  it('does not count a parent match when the plain one resolves, and marks a parent-only importer a candidate', () => {
    const r = repo({
      'lib/x.js': 'module.exports = {};\n',
      'lib/sub/x.js': 'module.exports = {};\n',
      'lib/sub/near.js': "require('./x.js');\n",
      'lib/far/use.js': "require('./x.js');\n",
    });
    const pack = CP.buildPack({ track: 'T', owned: ['lib/x.js'], ...r });
    const line = pack.text.split('\n').find((l: string) => l.startsWith('- imported by'));
    expect(line).toContain('lib/far/use.js (candidate: via a parent folder)');
    expect(line).not.toContain('lib/sub/near.js');
  });
});

describe('6: a search cut by the time limit says partly searched', () => {
  const r = repo({ 'lib/a.js': 'function a() {}\nmodule.exports = { a };\n', 'lib/b.js': "require('./a.js');\n" });

  it('tells a cut search apart from no tests found', () => {
    const cutPack = CP.buildPack({ track: 'T', owned: ['lib/a.js'], ...r, now: () => 10, stopAt: 5 });
    expect(cutPack.text).toContain('tests: partly searched (the time limit stopped the search)');
    expect(cutPack.text).toContain('none found so far (partly searched');
    const start = CP.readyStartBlock({ facts: cutPack.facts, read: r.read }).join('\n');
    expect(start).toContain('Test  partly searched');
    const full = CP.buildPack({ track: 'T', owned: ['lib/a.js'], ...r });
    expect(full.text).toContain('tests: none found (direct imports, name mentions and file names)');
    expect(full.text).not.toContain('partly searched');
  });

  it('says partly searched when the name lookup had no time left', () => {
    const pack = CP.buildPack({ track: 'T', owned: ['lib/a.js'], ...r, listTests: () => null });
    expect(pack.text).toContain('tests: partly searched');
  });
});

describe('7: definitions and hits before history, at most one commit', () => {
  it('runs history only for a fix round or a regression', () => {
    expect(CP.historyWanted('X-r2', '')).toBe(true);
    expect(CP.historyWanted('X', 'a regression since 0.28')).toBe(true);
    expect(CP.historyWanted('X', 'Context map fixes')).toBe(false);
  });

  it('shows no commits without a log, and one with maxCommits 1, read after the test search', () => {
    const order: string[] = [];
    const r = repo({ 'lib/a.js': 'function a() {}\nmodule.exports = { a };\n' });
    const none = CP.buildPack({ track: 'T', owned: ['lib/a.js'], ...r });
    expect(none.text).not.toContain('last commits');
    expect(none.text).not.toContain('git log');
    const log = () => (order.push('log'), ['\u001eaaa 2026-12-10 newest', 'lib/a.js', '', '\u001ebbb 2026-12-09 older', 'lib/a.js'].join('\n'));
    const listTests = () => (order.push('names'), []);
    const one = CP.buildPack({ track: 'T', owned: ['lib/a.js'], ...r, log, listTests, maxCommits: 1 });
    expect(order).toEqual(['names', 'log']);
    expect(one.text).toContain('aaa 2026-12-10 newest');
    expect(one.text).not.toContain('bbb');
  });

  it('collects declaration lines in one pass, and exportNames keeps its lines', () => {
    const lines = ['const x = 1;', 'export function f() {}', 'class K {}', 'function f() {}'];
    expect([...CP.declLines(lines)]).toEqual([['x', 1], ['f', 2], ['K', 3]]);
    expect(CP.exportNames('function a() {}\nclass B {}\nmodule.exports = { a, B };\n')).toEqual([
      { name: 'a', line: 1 },
      { name: 'B', line: 2 },
    ]);
  });
});
