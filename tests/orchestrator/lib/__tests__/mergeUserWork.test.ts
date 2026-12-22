// =============================================================
// mergeUserWork.test.ts: the one path match the solo staged merge and merge --batch share (LOG-11, BATCH-USERWORK-1).
//
// Why: merge --batch matched dirty paths exactly, so a wholly untracked folder ("?? src/new/", git status names it once)
// hid an incoming file in it, and the fast-forward failed after the gate; the solo merge matched every file under such
// a folder, so two different files in one folder were a false conflict.
// Locks: lib/mergeUserWork.js conflictingLocalPaths: an exact clash (after one normalisation: forward slashes, lower
// case), a clash behind a folder entry only when the incoming file is really there, no clash for another file in the
// same folder, each path once, and `exists` asked only for incoming paths under a dirty folder. Pure: no process, no disk.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const UW = require('../../../../plugin/scripts/orchestrator/lib/mergeUserWork.js');

describe('statusEntries (MERGE-GIT-ONCE-1: one git status gives the staged and the uncommitted files)', () => {
  it('staged is a change in the index, unmerged files too; a rename counts once, by its new name', () => {
    const text = ['M  in index.ts', ' M in tree.ts', 'MM both.ts', 'R  new.ts', 'old.ts', ' A intent.ts', 'UU clash.ts', 'D  gone.ts', '?? new folder/x.ts', ''].join('\0');
    const e = UW.statusEntries(text) as { path: string; staged: boolean; untracked: boolean }[];
    expect(e.filter((x) => x.staged).map((x) => x.path)).toEqual(['in index.ts', 'both.ts', 'new.ts', 'clash.ts', 'gone.ts']);
    expect(e.filter((x) => !x.staged).map((x) => x.path)).toEqual(['in tree.ts', 'intent.ts', 'new folder/x.ts']);
    expect(e.filter((x) => x.untracked).map((x) => x.path)).toEqual(['new folder/x.ts']);
    expect(UW.statusEntries('')).toEqual([]);
  });

  it('a rename in the working tree (git add -N on a moved file) has an old name too, and nothing of it is staged', () => {
    const text = [' R moved.ts', 'before.ts', 'RM staged and edited.ts', 'first.ts', ' C copy.ts', 'source.ts', ' M last.ts', ''].join('\0');
    expect(UW.statusEntries(text)).toEqual([
      { path: 'moved.ts', untracked: false, staged: false },
      { path: 'staged and edited.ts', untracked: false, staged: true },
      { path: 'copy.ts', untracked: false, staged: false },
      { path: 'last.ts', untracked: false, staged: false },
    ]);
  });
});

describe('conflictingLocalPaths (LOG-11)', () => {
  it('an exact clash, in either slash or case spelling, keeps the incoming spelling and the untracked mark', () => {
    const hits = UW.conflictingLocalPaths({
      dirty: [{ path: 'Lib\\A.ts', untracked: false }, { path: 'docs/new.md', untracked: true }],
      incoming: ['lib/a.ts', 'docs/new.md', 'other.ts'],
      exists: () => true,
      platform: 'win32',
    });
    expect(hits).toEqual([
      { path: 'lib/a.ts', untracked: false },
      { path: 'docs/new.md', untracked: true },
    ]);
  });

  it('a clash hidden behind a wholly untracked folder entry counts when the incoming file is really there', () => {
    const asked: string[] = [];
    const hits = UW.conflictingLocalPaths({
      dirty: ['src/new/'],
      incoming: ['src/new/x.ts', 'src/old.ts'],
      exists: (p: string) => (asked.push(p), p === 'src/new/x.ts'),
    });
    expect(hits).toEqual([{ path: 'src/new/x.ts', untracked: true }]);
    // Bounded: only the incoming path under the dirty folder is looked up.
    expect(asked).toEqual(['src/new/x.ts']);
  });

  it('two different files in one untracked folder are no conflict', () => {
    const hits = UW.conflictingLocalPaths({ dirty: ['src/new/'], incoming: ['src/new/y.ts'], exists: () => false });
    expect(hits).toEqual([]);
  });

  it('each incoming path once, and plain strings as dirty entries', () => {
    const hits = UW.conflictingLocalPaths({ dirty: ['a.txt', 'a.txt'], incoming: ['a.txt', 'A.txt'], platform: 'darwin' });
    expect(hits).toEqual([{ path: 'a.txt', untracked: false }]);
  });

  it('nothing dirty or nothing incoming gives nothing', () => {
    expect(UW.conflictingLocalPaths({ dirty: [], incoming: ['a'] })).toEqual([]);
    expect(UW.conflictingLocalPaths({ dirty: ['a'], incoming: [] })).toEqual([]);
    expect(UW.normPath('A\\B/c.TS', 'win32')).toBe('a/b/c.ts');
  });

  it('H12: case folds only on case-insensitive file systems (win32, darwin); on Linux two spellings are two files', () => {
    const args = { dirty: ['Lib/A.ts', 'src/New/'], incoming: ['lib/a.ts', 'src/new/x.ts'], exists: () => true };
    expect(UW.conflictingLocalPaths({ ...args, platform: 'linux' })).toEqual([]);
    expect(UW.conflictingLocalPaths({ ...args, platform: 'win32' }).map((h: { path: string }) => h.path)).toEqual(['lib/a.ts', 'src/new/x.ts']);
    expect(UW.conflictingLocalPaths({ ...args, platform: 'darwin' }).map((h: { path: string }) => h.path)).toEqual(['lib/a.ts', 'src/new/x.ts']);
    // The same spelling still clashes on Linux, with slashes normalised.
    expect(UW.conflictingLocalPaths({ dirty: ['Lib\\A.ts'], incoming: ['Lib/A.ts'], platform: 'linux' })).toEqual([{ path: 'Lib/A.ts', untracked: false }]);
    expect(UW.normPath('A\\B/c.TS', 'linux')).toBe('A/B/c.TS');
  });
});
