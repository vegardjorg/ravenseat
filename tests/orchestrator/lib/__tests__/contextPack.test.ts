// =============================================================
// contextPack.test.ts: the context pack prepare-track writes for a track (CTX-PACK-1, lib/contextPack.js).
//
// Locks: (1) the export scan finds ESM, CommonJS and TypeScript names with their definition line; (2) the import
// specifiers come from an injected scanner (scripts/test-changed.mjs scanCode) or the plain regex fallback; (3) a pack
// over the owned files lists exports, importers, tests with the exact run command and the last 5 commits; (4) the pack
// is capped and says what it cut; (5) a new owned file and a folder entry get one line each, never a crash; (6) on the
// real repo the pack is written to the track folder and says how long it took.
// Pure except (6), which reads this repo with git and writes to a temp folder.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CP = require('../../../../plugin/scripts/orchestrator/lib/contextPack.js') as any;

describe('exportNames', () => {
  it('finds ESM exports with the definition line', () => {
    const text = [
      "import fs from 'node:fs';",
      'export function alpha() {}',
      'export async function beta() {}',
      'export const GAMMA = 1;',
      'const delta = 2;',
      'export { delta, alpha as aliased };',
      'export default function () {}',
    ].join('\n');
    const names = CP.exportNames(text);
    expect(names).toEqual([
      { name: 'alpha', line: 2 },
      { name: 'beta', line: 3 },
      { name: 'GAMMA', line: 4 },
      { name: 'delta', line: 5 },
      { name: 'aliased', line: 6 },
      { name: 'default', line: 7 },
    ]);
  });

  it('finds CommonJS exports in a module.exports block and exports.x assignments', () => {
    const text = [
      "'use strict';",
      'function one() {}',
      'const TWO = 2;',
      'class Three {}',
      'module.exports = {',
      '  one,',
      '  TWO,',
      '  Three, four: () => 4,',
      '  five() { return { a: 1, b: 2 }; },',
      '};',
      'module.exports.six = 6;',
      'exports.seven = 7;',
    ].join('\n');
    expect(CP.exportNames(text)).toEqual([
      { name: 'one', line: 2 },
      { name: 'TWO', line: 3 },
      { name: 'Three', line: 4 },
      { name: 'four', line: 8 },
      { name: 'five', line: 9 },
      { name: 'six', line: 11 },
      { name: 'seven', line: 12 },
    ]);
  });

  it('finds TypeScript types and interfaces, and a single-line module.exports', () => {
    expect(CP.exportNames('export interface Shape {}\nexport type Id = string;\nexport enum Mode { A }')).toEqual([
      { name: 'Shape', line: 1 },
      { name: 'Id', line: 2 },
      { name: 'Mode', line: 3 },
    ]);
    expect(CP.exportNames('function a(){}\nmodule.exports = { a, b: 1 };')).toEqual([
      { name: 'a', line: 1 },
      { name: 'b', line: 2 },
    ]);
  });
});

/** The paths resolveRanked finds for a specifier, best first. */
const resolved = (...args: any[]): string[] => CP.resolveRanked(...args).map((r: any) => r.path);

describe('importSpecs and resolveRanked', () => {
  it('uses the injected scanner when there is one, else a regex', () => {
    const scan = () => ({ specs: ['./from-scanner.js'], strings: [], computed: [] });
    expect(CP.importSpecs("require('./x.js')", scan)).toEqual(['./from-scanner.js']);
    const text = "import a from './a.js';\nconst b = require('../b');\nexport * from \"./c.mjs\";\nawait import('./d.js');";
    expect(CP.importSpecs(text)).toEqual(['./a.js', '../b', './c.mjs', './d.js']);
  });

  it('resolves relative specifiers with extensions, also from the folders above (the cli/context rule)', () => {
    const files = new Set(['lib/x.js', 'a/lib/y.js', 'a/b/z.ts']);
    const exists = (p: string) => files.has(p);
    expect(resolved('a/b/c.mjs', './z', exists)).toEqual(['a/b/z.ts']);
    expect(resolved('a/b/c.mjs', './lib/y.js', exists)).toEqual(['a/lib/y.js']);
    expect(resolved('a/b/c.mjs', 'node:fs', exists)).toEqual([]);
  });
});

const fakeRepo = () => {
  const text: Record<string, string> = {
    'lib/thing.js': "'use strict';\nfunction make() {}\nmodule.exports = { make };\n",
    'lib/user.js': "const T = require('./thing.js');\n",
    'cli/run.mjs': "import T from '../lib/thing.js';\n",
    'lib/__tests__/thing.test.ts': "const T = require('../thing.js');\n",
    '__tests__/spawn.test.ts': "spawnSync('node', ['lib/thing.js']);\n",
    'lib/other.js': "// thing in a comment only\n",
  };
  return {
    files: Object.keys(text),
    read: (p: string) => (p in text ? text[p] : null),
    grep: () => Object.keys(text),
    log: () =>
      [
        '\u001eaaaa111 2026-12-10 newest change',
        'lib/thing.js',
        '',
        '\u001ebbbb222 2026-12-09 older change',
        'lib/thing.js',
      ].join('\n'),
  };
};

describe('buildPack', () => {
  it('lists exports, importers, tests with the exact command and the commits per owned file', () => {
    const r = fakeRepo();
    const pack = CP.buildPack({ track: 'T-1', owned: ['lib/thing.js'], runner: 'vitest', ...r });
    expect(pack.text).toContain('# Context pack: T-1');
    expect(pack.text).toContain('## lib/thing.js');
    expect(pack.text).toContain('make:2');
    expect(pack.text).toContain('cli/run.mjs');
    expect(pack.text).toContain('lib/user.js');
    expect(pack.text).not.toContain('lib/other.js');
    expect(pack.text).toContain('`npx vitest run __tests__/spawn.test.ts lib/__tests__/thing.test.ts`');
    expect(pack.text).toContain('aaaa111 2026-12-10 newest change');
    expect(pack.text).toContain('bbbb222 2026-12-09 older change');
    expect(pack.cut).toEqual([]);
  });

  it('keeps at most 5 commits per file', () => {
    const r = fakeRepo();
    const rows: string[] = [];
    for (let i = 0; i < 8; i++) rows.push(`\u001ec${i}c${i}c${i} 2026-12-0${i + 1} change ${i}`, 'lib/thing.js', '');
    const pack = CP.buildPack({ track: 'T-1', owned: ['lib/thing.js'], ...r, log: () => rows.join('\n') });
    expect(pack.text).toContain('change 4');
    expect(pack.text).not.toContain('change 5');
  });

  it('gives a new file and a folder one line each', () => {
    const r = fakeRepo();
    const pack = CP.buildPack({ track: 'T-1', owned: ['lib/new.js', 'lib/', 'src/**/*.ts'], ...r });
    expect(pack.text).toContain('## lib/new.js');
    expect(pack.text).toMatch(/new file/);
    expect(pack.text).toMatch(/lib\/: a folder or pattern/);
  });

  it('caps the pack and says what it cut', () => {
    const names = Array.from({ length: 80 }, (_, i) => `export function name${i}() {}`).join('\n');
    const owned = Array.from({ length: 12 }, (_, i) => `lib/f${i}.js`);
    const files = [...owned, ...Array.from({ length: 40 }, (_, i) => `lib/u${i}.js`)];
    const read = (p: string) =>
      owned.includes(p) ? names : `${owned.map((o) => `require('./${o.slice(4)}');`).join('\n')}\n`;
    const pack = CP.buildPack({ track: 'T-2', owned, files, read, grep: () => files, log: () => '', maxChars: 4000 });
    expect(pack.text.length).toBeLessThanOrEqual(4000);
    expect(pack.cut.length).toBeGreaterThan(0);
    expect(pack.text).toMatch(/Cut:/);
    expect(pack.text).toMatch(/more exports not shown|more importers not shown|not shown: /);
  });

  it('defaults to a cap of about 2,500 tokens', () => {
    expect(CP.DEFAULT_MAX_CHARS).toBeLessThanOrEqual(10_000);
  });
});

// CTX-START-BUDGET-1: the READY start block shares its 15-line / 1,100-character budget across the owned files.
describe('readyStartBlock budget across owned files', () => {
  const names = ['alpha', 'bravo', 'charlie'];
  const text: Record<string, string> = {};
  for (const n of names) {
    text[`src/${n}.js`] = [0, 1, 2].map((i) => `export function ${n}Handler${i}(input, options) {}`).join('\n');
    text[`src/use-${n}.js`] = `import { x } from './${n}.js';\n${[0, 1, 2].map((i) => `const r${i} = ${n}Handler${i}(1, {});`).join('\n')}\n`;
    text[`tests/${n}.test.ts`] = `import { y } from '../src/${n}.js';\nit('${n}Handler0 works', () => {});\n`;
  }
  const read = (p: string) => text[p] ?? null;
  const mission = names.flatMap((n) => [0, 1, 2].map((i) => `${n}Handler${i}`)).join(' ');
  const packFor = (owned: string[]) =>
    CP.buildPack({ track: 'T', owned, read, files: Object.keys(text), grep: () => Object.keys(text), log: () => '' });

  it('keeps the File and Def lines of files 2 and 3 inside the same cap', () => {
    const owned = names.map((n) => `src/${n}.js`);
    const lines: string[] = CP.readyStartBlock({ facts: packFor(owned).facts, read, mission, runFiles: 'run {files}', packPath: 'map' });
    const joined = lines.join('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(joined.length).toBeLessThanOrEqual(1100);
    for (const n of names) {
      expect(joined).toMatch(new RegExp(`^File  src/${n}\\.js `, 'm'));
      expect(joined).toContain(`Def   src/${n}.js:1  function ${n}Handler0(input, options) {}`);
    }
    expect(joined).toMatch(/more lines not shown/);
    expect(lines[lines.length - 1]).toBe('Map   map');
    // Each file's lines stay together, in the owned order.
    const at = names.map((n) => lines.findIndex((l) => l.startsWith(`File  src/${n}.js`)));
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('gives a one-file task the same block as before', () => {
    const lines: string[] = CP.readyStartBlock({ facts: packFor(['src/alpha.js']).facts, read, mission, mainOnly: ['q'.repeat(600)], runFiles: 'run {files}', packPath: 'map' });
    expect(lines).toEqual(ONE_FILE_BEFORE);
  });
});

// The block the old (single-pass) cut gave for this one-file case, recorded before the change.
const ONE_FILE_BEFORE: string[] = [
  'Root  src/ (all paths relative to the worktree root)',
  `Main tree only (missing here, read by absolute path): ${'q'.repeat(600)}`,
  'File  src/alpha.js 3 lines',
  'Def   src/alpha.js:1  function alphaHandler0(input, options) {}',
  'Use   src/use-alpha.js:2  const r0 = alphaHandler0(1, {});',
  'Def   src/alpha.js:2  function alphaHandler1(input, options) {}',
  'Test  tests/alpha.test.ts:2  alphaHandler0 works',
  'Run   run tests/alpha.test.ts',
  '+3 more lines not shown (cap; the map has the rest)',
  'Map   map',
];

// AUD-B1-2: start points the pack missed (outside audit 12a-12d, 12g).
describe('AUD-B1-2 missed start points', () => {
  it('12a: reads a mission stored as a path, keeps inline text as it is', () => {
    const read = (m: string) => (m === 'scripts/.queue/mission/X-1.md' ? 'Fix `alphaHandler0` in src/alpha.js' : null);
    expect(CP.missionBody('scripts/.queue/mission/X-1.md', read)).toBe('Fix `alphaHandler0` in src/alpha.js');
    expect(CP.missionBody('a short inline mission', read)).toBe('a short inline mission');
    expect(CP.missionBody('line one\nline two', () => 'never')).toBe('line one\nline two');
    expect(CP.missionBody(undefined, read)).toBeNull();
  });

  it('12b: checks the Moved references of every owned file, not only the first, in a long block', () => {
    const text: Record<string, string> = {};
    const names = ['alpha', 'bravo', 'charlie'];
    for (const n of names) {
      text[`src/${n}.js`] = [0, 1, 2].map((i) => `export function ${n}Handler${i}(input, options) {}`).join('\n');
      text[`src/use-${n}.js`] = `import { x } from './${n}.js';\nconst r = ${n}Handler0(1, {});\n`;
      text[`tests/${n}.test.ts`] = `import { y } from '../src/${n}.js';\nit('${n}Handler0 works', () => {});\n`;
    }
    const read = (p: string) => text[p] ?? null;
    const owned = names.map((n) => `src/${n}.js`);
    const facts = CP.buildPack({ track: 'T', owned, read, files: Object.keys(text), grep: () => Object.keys(text), log: () => '' }).facts;
    const mission = names.map((n) => `src/${n}.js:9 ${n}Handler2`).join('\n');
    const lines: string[] = CP.readyStartBlock({ facts, read, mission, runFiles: 'run {files}', packPath: 'map' });
    const moved = lines.filter((l) => l.startsWith('Moved'));
    expect(moved).toContain('Moved src/alpha.js:9 alphaHandler2 -> :3');
    expect(moved).toContain('Moved src/bravo.js:9 bravoHandler2 -> :3');
  });

  it('12c: a default-only module still gets its Test and Run lines', () => {
    const text: Record<string, string> = {
      'scripts/tool.mjs': 'export default function main() {}\n',
      'scripts/tool.test.ts': "import main from './tool.mjs';\nit('tool runs', () => {});\n",
    };
    const read = (p: string) => text[p] ?? null;
    const facts = CP.buildPack({ track: 'T', owned: ['scripts/tool.mjs'], read, files: Object.keys(text), grep: () => Object.keys(text), log: () => '' }).facts;
    const lines: string[] = CP.readyStartBlock({ facts, read, mission: '', runFiles: 'run {files}', packPath: 'map' });
    expect(lines).toContain('Test  scripts/tool.test.ts:2  tool runs');
    expect(lines).toContain('Run   run scripts/tool.test.ts');
  });

  it('12d: a quoted findings path with spaces is read whole', () => {
    const seen: string[] = [];
    const read = (p: string) => {
      seen.push(p);
      return p === 'C:/Users/A B/scratch/findings.md' ? 'src/a.js:3 alpha' : null;
    };
    const text = CP.roundRefText('The findings to fix: "C:/Users/A B/scratch/findings.md"\n', read);
    expect(seen).toEqual(['C:/Users/A B/scratch/findings.md']);
    expect(text).toContain('src/a.js:3 alpha');
    CP.roundRefText('The findings to fix: C:/plain/f.md.\n', (p: string) => (seen.push(p), null));
    expect(seen[1]).toBe('C:/plain/f.md');
  });

  it('12g: a multi-line export list gives its names, and a .js import finds the .ts source', () => {
    expect(CP.exportNames('const a = 1;\nexport {\n  a,\n  b as c, // note\n};')).toEqual([
      { name: 'a', line: 1 },
      { name: 'c', line: 4 },
    ]);
    const files = new Set(['src/z.ts', 'src/y.mts', 'src/w.tsx']);
    const exists = (p: string) => files.has(p);
    expect(resolved('src/a.ts', './z.js', exists)).toEqual(['src/z.ts']);
    expect(resolved('src/a.ts', './y.mjs', exists)).toEqual(['src/y.mts']);
    expect(resolved('src/a.ts', './w.js', exists)).toEqual(['src/w.tsx']);
  });
});

describe('writeContextPack on this repo', () => {
  it('writes context-pack.md in the track folder and records the time', async () => {
    const root = path.resolve(__dirname, '..', '..', '..', '..');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-pack-'));
    try {
      const r = await CP.writeContextPack({
        root,
        track: 'CTX-TEST',
        owned: ['plugin/scripts/orchestrator/lib/fixRound.js'],
        folder,
        // The 900 ms default is the prepare-track budget; inside a loaded gate run git grep alone can take longer, and
        // the pack then (rightly) cuts the importers, which is not what this test checks (red at receive, 12.12).
        timeLimitMs: 30_000,
      });
      expect(r.error).toBeUndefined();
      const text = fs.readFileSync(path.join(folder, 'context-pack.md'), 'utf8');
      expect(text).toContain('## plugin/scripts/orchestrator/lib/fixRound.js');
      expect(text).toContain('fixRoundSetup:');
      expect(text).toContain('fixRound.test.ts');
      expect(typeof r.ms).toBe('number');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('CONTEXTPACK-CALLERS-1: buildPack emits signatures, [owned]/[reads]/[UNOWNED!] callers, test helpers, and readyStartBlock notes extra callers', () => {
    const text: Record<string, string> = {
      'src/calc.js': "'use strict';\nexport function computeTotal(items, tax) { return items.length + tax; }\n",
      'src/ownedCaller.js': "import { computeTotal } from './calc.js';\nexport const a = computeTotal([1], 0.25);\n",
      'src/readCaller.js': "import { computeTotal } from './calc.js';\nexport const b = computeTotal([2], 0.1);\n",
      'src/otherCaller.js': "import { computeTotal } from './calc.js';\nexport const c = computeTotal([3], 0.2);\n",
      'tests/calc.test.ts': "import { seed } from './helpers/seed';\nimport { computeTotal } from '../src/calc.js';\nit('computeTotal works', () => {});\n",
    };
    const read = (p: string) => text[p] ?? null;
    const pack = CP.buildPack({
      track: 'T-CALL',
      owned: ['src/calc.js', 'src/ownedCaller.js'],
      reads: ['src/readCaller.js'],
      mission: 'Update computeTotal to support rounding.',
      runner: 'vitest',
      files: Object.keys(text),
      read,
      grep: () => Object.keys(text),
    });
    expect(pack.text).toContain('- signatures:');
    expect(pack.text).toContain('computeTotal:2  function computeTotal(items, tax)');
    expect(pack.text).toContain('- callers (3):');
    expect(pack.text).toContain('[owned] src/ownedCaller.js:2');
    expect(pack.text).toContain('[reads] src/readCaller.js:2');
    expect(pack.text).toContain('[UNOWNED!] src/otherCaller.js:2');
    expect(pack.text).toContain('- test helpers: ./helpers/seed');
    const start = CP.readyStartBlock({ facts: pack.facts, read, mission: 'Update computeTotal', runFiles: 'run {files}', packPath: 'map' });
    expect(start.length).toBeLessThanOrEqual(15);
    expect(start.join('\n').length).toBeLessThanOrEqual(1100);
    expect(start.join('\n')).toContain('(+2 more in context-pack.md)');
  });
});

describe('detectRunner outside Node: the pytest line setup finds', () => {
  const runnerIn = (files: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-runner-'));
    try {
      for (const [f, t] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        fs.writeFileSync(path.join(dir, f), t);
      }
      return CP.detectRunner(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  it('pytest from pyproject.toml, through uv with its lockfile, or from the tests folder as setup reads it', () => {
    expect(runnerIn({ 'pyproject.toml': '[tool.pytest.ini_options]\n' })).toBe('pytest');
    expect(runnerIn({ 'pyproject.toml': '[tool.pytest.ini_options]\n', 'uv.lock': '' })).toBe('uv run pytest');
    expect(runnerIn({ 'pyproject.toml': '', 'tests/test_a.py': '' })).toBe('pytest');
    expect(runnerIn({ 'package.json': '{"devDependencies":{"vitest":"3"}}', 'pyproject.toml': '[tool.pytest]\n' })).toBe('vitest');
    expect(runnerIn({ 'README.md': '' })).toBeNull();
  });
  it('the map names the pytest command for a Python test, and never for a JavaScript one', () => {
    const text: Record<string, string> = {
      'src/calc.py': 'def total(x):\n    return x\n',
      'tests/test_calc.py': 'from src.calc import total\n\ndef test_total():\n    assert total(1) == 1\n',
      'web/a.test.js': "import './a.js';\n",
    };
    const pack = CP.buildPack({
      track: 'T-PY', owned: ['src/calc.py', 'tests/test_calc.py', 'web/a.test.js'], runner: 'pytest',
      files: Object.keys(text), read: (p: string) => text[p] ?? null, grep: () => Object.keys(text),
    });
    expect(pack.text).toContain('`pytest tests/test_calc.py`');
    expect(pack.text).toContain('web/a.test.js (test runner unknown');
  });
});

// LESS-CTXPACK-1: both forms share one body; these pin the answers of the sync form and what still differs.
describe('writeContextPackSync and what it shares with writeContextPack', () => {
  const root = path.resolve(__dirname, '..', '..', '..', '..');
  const FILE = 'plugin/scripts/orchestrator/lib/fixRound.js';
  const base = { root, track: 'CTX-TEST', owned: [FILE], history: false, timeLimitMs: 30_000 };
  const inTemp = async (run: (dir: string) => unknown) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-pack-sync-'));
    try {
      await run(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const packIn = (folder: string) => path.join(folder, 'context-pack.md');
  const TIME = / \(made in \d+ ms: grep \d+ ms, scan \d+ ms, test names \d+ ms\)$/m;

  it('writes the same map as the async form, and only the async form returns start and phases', () =>
    inTemp(async (dir) => {
      const a = await CP.writeContextPack({ ...base, folder: path.join(dir, 'a') });
      // The sync form cleans the owned list: a backslash path and a repeat give one section.
      const s = CP.writeContextPackSync({ ...base, owned: [FILE, FILE.replace(/\//g, '\\')], folder: path.join(dir, 's') });
      expect(Object.keys(s).sort()).toEqual(['cut', 'file', 'ms']);
      expect(s.file).toBe(packIn(path.join(dir, 's')));
      expect(Object.keys(a).sort()).toEqual(['cut', 'file', 'ms', 'phases', 'start']);
      expect(a.start.join('\n')).toContain(FILE);
      const text = fs.readFileSync(s.file, 'utf8');
      expect(text).toMatch(TIME);
      expect(text).toContain('fixRoundSetup:');
      expect(text).toContain('fixRound.test.ts');
      expect(text.replace(TIME, '')).toBe(fs.readFileSync(a.file, 'utf8').replace(TIME, ''));
    }), 60_000);

  it('skipExisting leaves a file that is there as it is', () =>
    inTemp((dir) => {
      fs.writeFileSync(packIn(dir), 'old');
      expect(CP.writeContextPackSync({ ...base, folder: dir, skipExisting: true })).toEqual({ file: packIn(dir), ms: 0, cut: [] });
      expect(fs.readFileSync(packIn(dir), 'utf8')).toBe('old');
      CP.writeContextPackSync({ ...base, folder: dir });
      expect(fs.readFileSync(packIn(dir), 'utf8')).toContain(`## ${FILE}`);
    }), 60_000);

  it('answers { ms: 0, cut: [] } and writes nothing when no file is owned', () =>
    inTemp((dir) => {
      const folder = path.join(dir, 'track');
      for (const owned of [undefined, [], ['']])
        expect(CP.writeContextPackSync({ ...base, owned, folder })).toEqual({ ms: 0, cut: [] });
      expect(fs.existsSync(folder)).toBe(false);
    }));

  it('both forms return an error, never throw, when the folder cannot be written', () =>
    inTemp(async (dir) => {
      const blocker = path.join(dir, 'a-file');
      fs.writeFileSync(blocker, 'x');
      const folder = path.join(blocker, 'track');
      for (const r of [CP.writeContextPackSync({ ...base, folder }), await CP.writeContextPack({ ...base, folder })]) {
        expect(Object.keys(r).sort()).toEqual(['cut', 'error', 'ms']);
        expect(r.cut).toEqual([]);
        expect(r.error).toMatch(/ENOTDIR|ENOENT|EEXIST/);
      }
    }), 60_000);
});
