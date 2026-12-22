// e2eFiles.test.mjs: the E2E file count ratchet (E2E-RATCHET-1, scripts/lib/e2eFiles.mjs and the e2eFiles check in
// scripts/precheck-guards.mjs) on a throw-away repo. No process is started.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkFiles, readAhead } from '../precheck-guards.mjs';
import { BASELINE_REL, E2E_INCLUDE, checkE2eFiles, e2eRatchet, isE2eFile, listE2eFiles } from '../lib/e2eFiles.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let repo;
const put = (rel, text) => {
  const f = path.join(repo, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const baseline = (data) => put(BASELINE_REL, typeof data === 'string' ? data : JSON.stringify(data));

// Built from pieces so this file itself shows no pool sign (scripts/test-pools.mjs reads text, strings included).
const SPAWN = `import { ${'spawn'}Sync } from 'node:${'child'}_process';\n${'spawn'}Sync('node', []);\n`;
const PURE = "import { it } from 'vitest';\nit('x', () => {});\n";

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-ratchet-'));
  put('tests/orchestrator/__tests__/a.test.ts', PURE); // E2E by folder, whatever its text
  put('tests/orchestrator/lib/__tests__/b.test.ts', SPAWN); // E2E by test-pools.mjs (a pool sign)
  put('tests/orchestrator/lib/__tests__/pure.test.ts', PURE); // unit pool: not counted
  put('scripts/__tests__/pure.test.mjs', PURE); // unit pool: not counted
  put('tests/orchestrator/__tests__/helpers/notATest.ts', SPAWN); // not a test file
  baseline({ max: 2, reasons: [] });
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the count: the vitest e2e include list minus the unit pool (test-pools.mjs)', () => {
  it('counts the E2E files and leaves unit files and helpers out', () => {
    expect(listE2eFiles(repo)).toEqual(['tests/orchestrator/__tests__/a.test.ts', 'tests/orchestrator/lib/__tests__/b.test.ts']);
  });

  it('uses isUnitFile for the pool split: one pool sign moves a lib test into the count', () => {
    expect(isE2eFile('tests/orchestrator/lib/__tests__/x.test.ts', PURE)).toBe(false);
    expect(isE2eFile('tests/orchestrator/lib/__tests__/x.test.ts', SPAWN)).toBe(true);
    expect(isE2eFile('tests/orchestrator/lib/__tests__/sub/x.test.ts', PURE)).toBe(true); // not a unit folder file
    expect(isE2eFile('plugin/x.test.ts', SPAWN)).toBe(false); // outside the include list
  });

  it('E2E_INCLUDE is the e2e include list in vitest.config.mjs word for word', () => {
    const config = fs.readFileSync(path.join(REPO, 'vitest.config.mjs'), 'utf8');
    const m = config.match(/\binclude\s*:\s*\[([^\]]*)\]/);
    expect([...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => x[1] ?? x[2])).toEqual(E2E_INCLUDE);
  });
});

describe('the three outcomes', () => {
  it('equal is OK', () => {
    expect(checkE2eFiles(repo)).toEqual([]);
    expect(e2eRatchet({ files: ['a', 'b'], max: 2 })).toEqual([]);
  });

  it('over max is a problem that names the new file and the fix', () => {
    put('tests/orchestrator/__tests__/c.test.ts', PURE);
    const out = checkE2eFiles(repo, ['tests/orchestrator/__tests__/c.test.ts', 'scripts/x.mjs']);
    expect(out[0]).toBe('e2eFiles: 3 E2E test file(s), baseline max 2 (1 over)');
    expect(out).toContain('  new or changed E2E file: tests/orchestrator/__tests__/c.test.ts');
    expect(out.join('\n')).not.toContain('scripts/x.mjs');
    expect(out.at(-1)).toContain('raise max in e2eFiles.baseline.json with a reason');
  });

  it('under max says to lower max, so a deletion is locked in', () => {
    fs.rmSync(path.join(repo, 'tests/orchestrator/lib/__tests__/b.test.ts'));
    expect(checkE2eFiles(repo)).toEqual([`e2eFiles: 1 E2E test file(s), baseline max 2: lower max to 1 in ${BASELINE_REL}, so the drop is locked in`]);
  });
});

describe('the baseline file', () => {
  it('a missing or broken baseline is a guard message, never a throw', () => {
    fs.rmSync(path.join(repo, BASELINE_REL));
    expect(checkE2eFiles(repo)[0]).toMatch(/^baseline unreadable: e2eFiles\.baseline\.json: /);
    baseline('{ not json');
    expect(checkE2eFiles(repo)[0]).toMatch(/^baseline unreadable: e2eFiles\.baseline\.json: /);
    baseline({ max: '2', reasons: [] });
    expect(checkE2eFiles(repo)[0]).toContain('"max" must be a whole number');
  });

  it('a raised max needs a file and a reason per entry', () => {
    put('tests/orchestrator/__tests__/c.test.ts', PURE);
    baseline({ max: 3, reasons: [{ file: 'tests/orchestrator/__tests__/c.test.ts' }] });
    expect(checkE2eFiles(repo)[0]).toContain('reasons[0] needs a "file" and a "reason"');
    baseline({ max: 3, reasons: [{ file: 'tests/orchestrator/__tests__/c.test.ts', reason: 'a new CLI command has no E2E file yet' }] });
    expect(checkE2eFiles(repo)).toEqual([]);
  });

  it('cicd-RV4: a reason must name an existing E2E file, once', () => {
    put('tests/orchestrator/__tests__/c.test.ts', PURE);
    const c = 'tests/orchestrator/__tests__/c.test.ts';
    baseline({ max: 3, reasons: [{ file: 'tests/orchestrator/__tests__/madeUp.test.ts', reason: 'x' }] });
    expect(checkE2eFiles(repo)).toEqual([
      `e2eFiles: reasons[0] names tests/orchestrator/__tests__/madeUp.test.ts, which is not an E2E test file: remove the entry from ${BASELINE_REL}, or fix its path`,
    ]);
    baseline({ max: 3, reasons: [{ file: 'tests/orchestrator/lib/__tests__/pure.test.ts', reason: 'a unit file is not counted' }] });
    expect(checkE2eFiles(repo)[0]).toContain('reasons[0] names tests/orchestrator/lib/__tests__/pure.test.ts, which is not an E2E test file');
    baseline({ max: 3, reasons: [{ file: c, reason: 'x' }, { file: `./${c}`, reason: 'y' }] });
    expect(checkE2eFiles(repo)).toEqual([`e2eFiles: reasons[1] names ${c} a second time: one entry per file`]);
  });
});

describe('an unreadable test file (cicd-RV4)', () => {
  it('listE2eFiles throws an Error naming the file; checkE2eFiles turns it into a guard message', () => {
    const read = (f, enc) => {
      if (String(f).replace(/\\/g, '/').endsWith('lib/__tests__/b.test.ts')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return fs.readFileSync(f, enc);
    };
    expect(() => listE2eFiles(repo, { read })).toThrow('cannot read tests/orchestrator/lib/__tests__/b.test.ts: EACCES');
    expect(checkE2eFiles(repo, [], { read })).toEqual(['e2eFiles: cannot read tests/orchestrator/lib/__tests__/b.test.ts: EACCES']);
  });
});

describe('the read ahead of the guards (PRECHECK-COLD-READ-1)', () => {
  const GUARD_FILES = [
    'plugin/CLAUDE.queue.md',
    'plugin/docs/a.md',
    'plugin/scripts/orchestrator/cli/x.mjs',
    'plugin/scripts/orchestrator/lib/y.js',
    'plugin/scripts/orchestrator/usage/x.txt',
    'plugin/skills/queue/SKILL.md',
    'scripts/__tests__/pure.test.mjs',
    'tests/orchestrator/__tests__/a.test.ts',
    'tests/orchestrator/lib/__tests__/b.test.ts',
    'tests/orchestrator/lib/__tests__/pure.test.ts',
  ];
  const relOf = (f) => path.relative(repo, f).split(path.sep).join('/');
  beforeEach(() => {
    for (const f of GUARD_FILES.filter((x) => x.startsWith('plugin/'))) put(f, 'x');
    put('plugin/scripts/orchestrator/node_modules/dep/index.js', 'x');
  });

  it('reads every test file and every plugin file the guards scan once, several at a time and never more than four', async () => {
    const seen = [];
    let open = 0;
    let most = 0;
    await readAhead(repo, {
      read: async (f) => {
        seen.push(relOf(f));
        most = Math.max(most, ++open);
        await new Promise((r) => setImmediate(r));
        open--;
      },
    });
    expect(seen.sort()).toEqual(GUARD_FILES);
    expect(most).toBe(4);
  });

  it('a file or folder it cannot read is left to the check that needs it: no throw, the others are read', async () => {
    fs.rmSync(path.join(repo, 'plugin/docs'), { recursive: true });
    const seen = [];
    await readAhead(repo, {
      read: async (f) => {
        seen.push(relOf(f));
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
    });
    expect(seen.sort()).toEqual(GUARD_FILES.filter((f) => f !== 'plugin/docs/a.md'));
  });

  it('the command reads ahead before its first check', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts/precheck-guards.mjs'), 'utf8');
    const main = src.slice(src.indexOf('if (isMain)'));
    expect(main.indexOf('await readAhead()')).toBeGreaterThan(0);
    expect(main.indexOf('await readAhead()')).toBeLessThan(main.indexOf('...checkFiles('));
  });
});

describe('in precheck-guards checkFiles', () => {
  it('runs with e2e on (the command) and stays off for a single-file caller', () => {
    put('tests/orchestrator/__tests__/c.test.ts', PURE);
    expect(checkFiles(['tests/orchestrator/__tests__/c.test.ts'], repo, { e2e: true }).join('\n')).toContain(
      'new or changed E2E file: tests/orchestrator/__tests__/c.test.ts',
    );
    expect(checkFiles(['tests/orchestrator/__tests__/c.test.ts'], repo).filter((p) => p.startsWith('e2eFiles'))).toEqual([]);
  });

  it('the live repo is at its baseline', () => {
    expect(checkE2eFiles(REPO)).toEqual([]);
  });
});
