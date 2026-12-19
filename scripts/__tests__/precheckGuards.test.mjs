// precheckGuards.test.mjs: scripts/precheck-guards.mjs checkFiles on a throw-away repo (PRECHECK-GUARDS-1). No process is started.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkFiles } from '../precheck-guards.mjs';

let repo;
const put = (rel, text) => {
  const f = path.join(repo, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-'));
  put('tests/orchestrator/__tests__/redteam/hermeticEnv.baseline.json', JSON.stringify({ files: { 'lib/__tests__/old.test.ts': 1 } }));
  put('tests/orchestrator/__tests__/redteam/rawQueueSeed.baseline.json', JSON.stringify({ files: { 'tests/orchestrator/lib/__tests__/oldSeed.test.ts': 1 } }));
  put('tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json', JSON.stringify({ files: { 'plugin/scripts/orchestrator/lib/stateFile.js': { count: 1, why: 'x' } } }));
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

const IMPORT = "import { spawnSync } from 'node:child_process';\n";

describe('hermeticEnv on a changed test', () => {
  it('fails a new test that spawns a child with no scrubbed env, with the guard message', () => {
    put('tests/orchestrator/lib/__tests__/new.test.ts', `${IMPORT}spawnSync('git', ['status']);\n`);
    const out = checkFiles(['tests/orchestrator/lib/__tests__/new.test.ts'], repo);
    expect(out[0]).toContain('hermeticEnv: tests/orchestrator/lib/__tests__/new.test.ts');
    expect(out.join('\n')).toContain('no env option: inherits process.env');
    expect(out.join('\n')).toContain('hermetic-env: <reason>');
  });
  it('passes a scrubbed env, a marked pass-through and a file within its baseline', () => {
    put('tests/orchestrator/lib/__tests__/ok.test.ts', `${IMPORT}spawnSync('git', [], { env: hermeticEnv() });\n`);
    put('tests/orchestrator/lib/__tests__/marked.test.ts', `${IMPORT}// hermetic-env: needs the real PATH\nspawnSync('git', []);\n`);
    put('tests/orchestrator/lib/__tests__/old.test.ts', `${IMPORT}spawnSync('git', []);\n`);
    const files = ['ok', 'marked', 'old'].map((n) => `tests/orchestrator/lib/__tests__/${n}.test.ts`);
    expect(checkFiles(files, repo)).toEqual([]);
  });
});

describe('renameGuard on a changed source file', () => {
  it('fails a raw rename and ignores a comment and a test file', () => {
    put('plugin/scripts/x.js', "fs.renameSync(a, b);\n// fs.renameSync(c, d)\n");
    put('plugin/scripts/__tests__/x.test.js', 'fs.renameSync(a, b);\n');
    const out = checkFiles(['plugin/scripts/x.js', 'plugin/scripts/__tests__/x.test.js'], repo);
    expect(out[0]).toContain('renameGuard: plugin/scripts/x.js:1');
    expect(out).toHaveLength(2);
  });
  it('flags a stale allow-list entry', () => {
    put('plugin/scripts/orchestrator/lib/stateFile.js', 'const x = 1;\n');
    expect(checkFiles(['plugin/scripts/orchestrator/lib/stateFile.js'], repo)[0]).toContain('allow list says 1');
  });
});

describe('noRawQueueSeed on a changed test', () => {
  it('fails a new raw queue write and passes one inside its baseline', () => {
    // Built in two pieces so this file is not itself a raw queue write for the ratchet that scans __tests__ folders.
    const raw = `fs.writeFileSync(path.join(dir, 'queue.json'), ${'JSON.stringify'}({ tasks: [] }));\n`;
    put('tests/orchestrator/lib/__tests__/newSeed.test.ts', raw);
    put('tests/orchestrator/lib/__tests__/oldSeed.test.ts', raw);
    expect(checkFiles(['tests/orchestrator/lib/__tests__/newSeed.test.ts'], repo)[0]).toContain('noRawQueueSeed');
    expect(checkFiles(['tests/orchestrator/lib/__tests__/oldSeed.test.ts'], repo)).toEqual([]);
  });
});

describe('containment and fail-closed', () => {
  it('skips a path that leaves the repo (relative or absolute) without reading it', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-out-'));
    try {
      fs.writeFileSync(path.join(outside, 'x.test.js'), `${IMPORT}spawnSync('git', []);\n`);
      fs.mkdirSync(path.join(repo, 'tests', 'orchestrator', '__tests__'), { recursive: true });
      const rel = path.relative(repo, path.join(outside, 'x.test.js'));
      expect(checkFiles([rel, path.join(outside, 'x.test.js')], repo)).toEqual([]);
      // a sibling folder whose name starts with the repo's name is not inside it either
      const sibling = `${repo}-evil`;
      fs.mkdirSync(path.join(sibling, 'tests', 'orchestrator', '__tests__'), { recursive: true });
      fs.writeFileSync(path.join(sibling, 'tests', 'orchestrator', '__tests__', 'y.test.js'), `${IMPORT}spawnSync('git', []);\n`);
      expect(checkFiles([path.relative(repo, path.join(sibling, 'tests', 'orchestrator', '__tests__', 'y.test.js'))], repo)).toEqual([]);
      fs.rmSync(sibling, { recursive: true, force: true });
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
  it('fails closed with a guard message when a data file is missing or corrupt', () => {
    fs.rmSync(path.join(repo, 'tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json'));
    put('tests/orchestrator/__tests__/redteam/rawQueueSeed.baseline.json', '{ not json');
    const out = checkFiles(['plugin/scripts/x.js'], repo);
    expect(out.some((l) => l.startsWith('baseline unreadable: renameAllowed.baseline.json'))).toBe(true);
    expect(out.some((l) => l.startsWith('baseline unreadable: rawQueueSeed.baseline.json'))).toBe(true);
  });
});

describe('what is skipped', () => {
  it('skips deleted files, non-code files and Windows separators resolve', () => {
    put('docs/a.md', 'spawnSync("x")');
    expect(checkFiles(['docs/a.md', 'tests/orchestrator/lib/__tests__/gone.test.ts'], repo)).toEqual([]);
    put('tests/orchestrator/lib/__tests__/win.test.ts', `${IMPORT}spawnSync('git', []);\n`);
    // A backslash path is a path only on Windows (on Linux it is one file name with backslashes in it), so the
    // backslash form is checked there and the git form elsewhere.
    const rel = 'tests/orchestrator/lib/__tests__/win.test.ts';
    const asGiven = process.platform === 'win32' ? rel.replace(/\//g, '\\') : rel;
    expect(checkFiles([asGiven], repo)).toHaveLength(3);
  });
});
