// =============================================================
// ownedGlobs.test.ts: globs in owned_files become exact paths at add and edit (OWN-3, cli/add.mjs).
//
// Locks: (1) a glob that matches tracked files is stored as the exact paths, with one NOTE line per glob; (2) a glob
// that matches nothing is refused with the owner's fixed text; (3) exact paths and folder/ entries are unchanged;
// (4) the tracked files come from git ls-files in the repo (a temp repo here).
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { expandList, expandOwnedGlobs, MAX_MATCHES, newPathsThatExist, NO_MATCH, trackedFiles } from '../../cli/add.mjs';

const TRACKED = [
  'plugin/scripts/orchestrator/lib/clientCodex.js',
  'plugin/scripts/orchestrator/lib/__tests__/clientCodexArgs.test.ts',
  'plugin/scripts/orchestrator/lib/__tests__/clientCodexRun.test.ts',
  'plugin/scripts/orchestrator/lib/__tests__/other.test.ts',
  'docs/a.md',
];

describe('expandOwnedGlobs', () => {
  it('stores a glob that matches tracked files as the exact paths, and says so in one line', () => {
    const t = { id: 'X-1', owned_files: ['plugin/scripts/orchestrator/lib/__tests__/clientCodex*.test.ts'] };
    const r = expandOwnedGlobs([t], { tracked: TRACKED });
    expect(r.errors).toEqual([]);
    expect(t.owned_files).toEqual([
      'plugin/scripts/orchestrator/lib/__tests__/clientCodexArgs.test.ts',
      'plugin/scripts/orchestrator/lib/__tests__/clientCodexRun.test.ts',
    ]);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatch(/^X-1: owned_files glob ".*clientCodex\*\.test\.ts" stored as 2 exact paths: /);
    expect(r.notes[0]).not.toContain('\n');
  });

  it('matches a pattern without a slash by file name, and ** across folders (the scopeNotes rules)', () => {
    expect(expandList(['clientCodex*.test.ts'], TRACKED).list).toHaveLength(2);
    expect(expandList(['plugin/**/clientCodex.js'], TRACKED).list).toEqual(['plugin/scripts/orchestrator/lib/clientCodex.js']);
  });

  it('refuses a glob that matches nothing with the fixed message, and leaves the task as it was', () => {
    const t = { id: 'X-2', owned_files: ['docs/a.md', 'src/new*.js'] };
    const r = expandOwnedGlobs([t], { tracked: TRACKED });
    expect(r.errors).toEqual([`X-2: owned_files "src/new*.js": ${NO_MATCH}`]);
    expect(NO_MATCH).toBe('glob matched 0 existing files; list new files by exact path.');
    expect(t.owned_files).toEqual(['docs/a.md', 'src/new*.js']);
    expect(r.notes).toEqual([]);
  });

  it('keeps exact paths and folder/ entries unchanged, in order, and does not list files for them', () => {
    const list = ['src/brand-new.js', 'docs/', 'docs/a.md'];
    const t = { id: 'X-3', owned_files: [...list] };
    const r = expandOwnedGlobs([t], { tracked: null }); // null: git would have failed, but no glob means no git call
    expect(r).toEqual({ errors: [], notes: [] });
    expect(t.owned_files).toEqual(list);
  });

  it('keeps the entries around an expanded glob in place and drops duplicates', () => {
    const r = expandList(['docs/a.md', 'docs/*.md', 'plugin/scripts/orchestrator/lib/clientCodex.js'], TRACKED);
    expect(r.list).toEqual(['docs/a.md', 'plugin/scripts/orchestrator/lib/clientCodex.js']);
  });

  it('uses the edit label when the field has no id, and refuses when git cannot list the files', () => {
    const field = { owned_files: ['docs/*.md'] };
    expect(expandOwnedGlobs([field], { tracked: TRACKED, label: 'E-1' }).notes[0]).toMatch(/^E-1: /);
    const r = expandOwnedGlobs([{ id: 'E-2', owned_files: ['docs/*.md'] }], { tracked: null });
    expect(r.errors[0]).toMatch(/^E-2: .*exact path/);
  });

  it('refuses a glob over the match cap', () => {
    const many = Array.from({ length: MAX_MATCHES + 1 }, (_, i) => `gen/f${i}.js`);
    expect(expandList(['gen/*.js'], many).errors[0]).toMatch(/over 200/);
  });

  it('leaves a field without owned_files, or a non-list, to validate', () => {
    const field = { owned_files: 'x/*.js' };
    expect(expandOwnedGlobs([field, { id: 'Y' }], { tracked: TRACKED })).toEqual({ errors: [], notes: [] });
    expect(field.owned_files).toBe('x/*.js');
  });
});

describe('newPathsThatExist (NEW-EXISTS-1)', () => {
  const tracked = ['lib/timeLogArchive.js', 'lib/x.js'];
  it('refuses a path marked (new) that is tracked, in owned_files, title or mission', () => {
    expect(newPathsThatExist([{ id: 'T1', owned_files: ['lib/timeLogArchive.js (new)'] }], { tracked })[0]).toMatch(/T1: lib\/timeLogArchive.js is marked \(new\) but already exists/);
    expect(newPathsThatExist([{ id: 'T2', mission: 'Add lib/x.js (new) with the rotation.' }], { tracked })).toHaveLength(1);
  });
  it('passes a really new path, an unmarked existing one, and refuses nothing when git cannot list', () => {
    expect(newPathsThatExist([{ id: 'T3', owned_files: ['lib/fresh.js (new)', 'lib/x.js'] }], { tracked })).toEqual([]);
    expect(newPathsThatExist([{ id: 'T4', owned_files: ['lib/x.js (new)'] }], { tracked: null })).toEqual([]);
  });
});

describe('trackedFiles', () => {
  it('lists the tracked files of a repo with forward slashes, and not the untracked ones', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own3-'));
    try {
      const env = { ...process.env };
      for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
      const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
      git('init', '-q');
      fs.mkdirSync(path.join(dir, 'src'));
      fs.writeFileSync(path.join(dir, 'src', 'one.test.ts'), '');
      fs.writeFileSync(path.join(dir, 'src', 'two.test.ts'), '');
      git('add', 'src/one.test.ts');
      const tracked = trackedFiles(dir);
      expect(tracked).toEqual(['src/one.test.ts']);
      const t = { id: 'G-1', owned_files: ['src/*.test.ts'] };
      expect(expandOwnedGlobs([t], { root: dir }).errors).toEqual([]);
      expect(t.owned_files).toEqual(['src/one.test.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
