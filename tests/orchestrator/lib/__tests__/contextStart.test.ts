// CTX-START-1: the start block under the READY line and the moved-line lookup (pure logic, no process).
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const CP = require('../../../../plugin/scripts/orchestrator/lib/contextPack.js') as any;

describe('resolveMoved', () => {
  const text = ['// head', 'const a = 1;', '', 'export function ownerPending(x) {', '  return x;', '}'].join('\n');

  it('keeps a line that is still right', () => {
    expect(CP.resolveMoved(text, 'ownerPending', 4)).toEqual({ status: 'same', line: 4 });
  });

  it('finds a moved definition by name when it is unique', () => {
    expect(CP.resolveMoved(text, 'ownerPending', 29)).toEqual({ status: 'moved', line: 4 });
  });

  it('shows alternatives instead of a guess when the name is defined twice', () => {
    const two = `${text}\nfunction ownerPending() {}\n`;
    const r = CP.resolveMoved(two, 'ownerPending', 29);
    expect(r.status).toBe('ambiguous');
    expect(r.candidates).toEqual([4, 7]);
  });

  it('says gone when the name is not defined in the file', () => {
    expect(CP.resolveMoved(text, 'missing', 3).status).toBe('gone');
  });
});

describe('parseRefs and missionCodeFiles', () => {
  it('reads file:line name references and skips ones without a name', () => {
    const refs = CP.parseRefs('see lib/a.js:29 `ownerPending` and lib/b.ts:5: x, also lib/c.js:7.');
    expect(refs.map((r: any) => `${r.file}:${r.line}:${r.name}`)).toEqual(['lib/a.js:29:ownerPending', 'lib/b.ts:5:x']);
  });

  it('lists existing code files named in a text, not tests', () => {
    const exists = (p: string) => p !== 'gone.js';
    const got = CP.missionCodeFiles('a/x.js, gone.js, a/x.test.ts and b/y.mjs', exists);
    expect(got).toEqual(['a/x.js', 'b/y.mjs']);
  });
});

describe('prepare-track wiring helpers', () => {
  it('rejects absolute and climbing mission paths', () => {
    const got = CP.missionCodeFiles('../x.js /etc/y.js C:/z.js a/../b.js ok/f.js', () => true);
    expect(got).toEqual(['ok/f.js']);
  });

  it('uses mission files as candidates only when nothing is owned', () => {
    const exists = () => true;
    expect(CP.ownedOrCandidates(['own.js'], 'a/b.js', exists)).toEqual({ owned: ['own.js'], navOnly: false });
    expect(CP.ownedOrCandidates([], 'see a/b.js', exists)).toEqual({ owned: ['a/b.js'], navOnly: true });
    expect(CP.ownedOrCandidates([], 'no files', exists)).toEqual({ owned: [], navOnly: false });
  });

  it('lists only root files that exist in the main tree and not in the worktree', () => {
    const inMain = (p: string) => p !== '.env';
    const inWt = (p: string) => p === 'queue.config.json';
    expect(CP.mainOnlyFiles(inMain, inWt)).toEqual(['plans/']);
    expect(CP.mainOnlyFiles(inMain, () => false)).toEqual(['queue.config.json', 'plans/']);
  });

  it('keeps READY as the first line and the start block below it', () => {
    const out = CP.readyOutput('READY T: branch b', ['Root  a/', 'Map   m']);
    expect(out.split('\n')).toEqual(['READY T: branch b', 'Root  a/', 'Map   m']);
    expect(CP.readyOutput('READY T: x', [])).toBe('READY T: x');
  });
});

describe('readyStartBlock cap', () => {
  it('keeps the first Test and Run lines when later symbols are cut', () => {
    const body = 'export function f1() {}\nexport function f2() {}\nexport function f3() {}\n';
    const files: Record<string, string> = {
      'src/a.js': body,
      'tests/a.test.ts': "it('f1 works', () => {});\n",
    };
    const read = (p: string) => files[p] ?? null;
    const p = CP.buildPack({ track: 'T', owned: ['src/a.js'], read, files: Object.keys(files), grep: () => Object.keys(files), log: () => '' });
    const text = CP.readyStartBlock({ facts: p.facts, read, mission: 'f1 f2 f3', mainOnly: ['q'.repeat(900)], runFiles: 'run {files}', packPath: 'map' }).join('\n');
    expect(text).toMatch(/^Test /m);
    expect(text).toMatch(/^Run /m);
    expect(text).toMatch(/more lines not shown/);
    expect(text.endsWith('Map   map')).toBe(true);
  });
});

describe('readyStartBlock', () => {
  const files: Record<string, string> = {
    'src/a.js': "import { h } from './h.js';\nexport function doIt(x) {\n  return x;\n}\n",
    'src/user.js': "import { doIt } from './a.js';\nconst r = doIt(2);\n",
    'tests/a.test.ts': "import { x } from './helper';\nimport { doIt } from '../src/a.js';\nit('does it', () => {});\n",
  };
  const read = (p: string) => files[p] ?? null;
  const pack = CP.buildPack({
    track: 'T',
    owned: ['src/a.js'],
    read,
    files: Object.keys(files),
    grep: () => Object.keys(files),
    log: () => '',
  });

  it('shows root, definition, a real call, a test with the project command and the map', () => {
    const lines: string[] = CP.readyStartBlock({
      facts: pack.facts,
      read,
      mainOnly: ['queue.config.json', 'plans/'],
      runFiles: 'npx vitest run {files}',
      packPath: '/tmp/map.md',
    });
    const text = lines.join('\n');
    expect(text).toContain('Root  src/');
    expect(text).toContain('queue.config.json, plans/');
    expect(text).toContain('src/a.js 4 lines');
    expect(text).toContain('Def   src/a.js:2  function doIt(x) {');
    expect(text).toContain('Use   src/user.js:2');
    expect(text).toContain('Test  tests/a.test.ts:3  does it');
    expect(text).toContain('Run   npx vitest run tests/a.test.ts  (helper: ./helper)');
    expect(text.endsWith('Map   /tmp/map.md')).toBe(true);
    expect(text.length).toBeLessThan(1100);
  });

  it('shows every symbol the mission names and says so when the cap cuts lines', () => {
    const f2: Record<string, string> = { ...files, 'src/a.js': `${files['src/a.js']}export function other() {}\nexport const third = 1;\n` };
    const r2 = (p: string) => f2[p] ?? null;
    const p2 = CP.buildPack({ track: 'T', owned: ['src/a.js'], read: r2, files: Object.keys(f2), grep: () => Object.keys(f2), log: () => '' });
    const text = CP.readyStartBlock({ facts: p2.facts, read: r2, mission: 'change doIt and other' }).join('\n');
    expect(text).toContain('function doIt');
    expect(text).toContain('function other');
    const cut = CP.readyStartBlock({ facts: p2.facts, read: r2, mission: `doIt other ${'x'.repeat(0)}`, mainOnly: ['a'.repeat(1200)], packPath: 'm' }).join('\n');
    expect(cut).toMatch(/more lines not shown/);
  });

  it('does not guess a runner command when none is known', () => {
    const text = CP.readyStartBlock({ facts: pack.facts, read, runner: null }).join('\n');
    expect(text).toContain('test runner unknown');
  });

  it('reports a moved mission reference by name', () => {
    const text = CP.readyStartBlock({ facts: pack.facts, read, mission: 'bug at src/a.js:29 doIt' }).join('\n');
    expect(text).toContain('Moved src/a.js:29 doIt -> :2');
  });
});
