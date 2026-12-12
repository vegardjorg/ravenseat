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

describe('importSpecs and resolveSpec', () => {
  it('uses the injected scanner when there is one, else a regex', () => {
    const scan = () => ({ specs: ['./from-scanner.js'], strings: [], computed: [] });
    expect(CP.importSpecs("require('./x.js')", scan)).toEqual(['./from-scanner.js']);
    const text = "import a from './a.js';\nconst b = require('../b');\nexport * from \"./c.mjs\";\nawait import('./d.js');";
    expect(CP.importSpecs(text)).toEqual(['./a.js', '../b', './c.mjs', './d.js']);
  });

  it('resolves relative specifiers with extensions, also from the folders above (the cli/context rule)', () => {
    const files = new Set(['lib/x.js', 'a/lib/y.js', 'a/b/z.ts']);
    const exists = (p: string) => files.has(p);
    expect(CP.resolveSpec('a/b/c.mjs', './z', exists)).toEqual(['a/b/z.ts']);
    expect(CP.resolveSpec('a/b/c.mjs', './lib/y.js', exists)).toEqual(['a/lib/y.js']);
    expect(CP.resolveSpec('a/b/c.mjs', 'node:fs', exists)).toEqual([]);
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
});
