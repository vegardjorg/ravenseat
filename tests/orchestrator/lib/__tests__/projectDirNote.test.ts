// PROJ-DIR-1: when RAVENSEAT_PROJECT_DIR names another git repo than the project in use, one line says which is used.
// Pure folders with a .git (no git process); the same line through the real entry is in __tests__/linkedStart.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { projectDirNote } from '../../../../plugin/scripts/orchestrator/lib/projectRoot';

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-dirnote-')));
const used = path.join(base, 'used');
const other = path.join(base, 'other');
const worktree = path.join(base, 'used-worktree');
const plain = path.join(base, 'plain');

beforeAll(() => {
  for (const d of [path.join(used, 'sub'), path.join(used, '.git', 'worktrees', 'w'), path.join(other, '.git'), path.join(other, 'sub'), worktree, plain]) fs.mkdirSync(d, { recursive: true });
  // As git writes a linked worktree: a .git file, and a commondir file in the folder it names.
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(used, '.git', 'worktrees', 'w')}\n`);
  fs.writeFileSync(path.join(used, '.git', 'worktrees', 'w', 'commondir'), '../..\n');
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const note = (dir: string | undefined, more: Record<string, string> = {}) => projectDirNote({ env: { RAVENSEAT_PROJECT_DIR: dir, ...more }, used });

describe('PROJ-DIR-1: projectDirNote', () => {
  it('names the project used and the one that is not, in one line', () => {
    for (const dir of [other, path.join(other, 'sub')]) {
      expect(note(dir)).toBe(`NOTE: ravenseat works on ${used}, not on ${other}, which RAVENSEAT_PROJECT_DIR names. For that project, run the command in its folder.`);
    }
  });

  it('says nothing without the variable, for a blank value, or for the same repo', () => {
    for (const dir of [undefined, '', '  ', used, path.join(used, 'sub')]) expect(note(dir)).toBeNull();
  });

  it('says nothing for a worktree of the same repo, in either direction', () => {
    expect(note(worktree)).toBeNull();
    expect(projectDirNote({ env: { RAVENSEAT_PROJECT_DIR: used }, used: worktree })).toBeNull();
  });

  it('says nothing for a folder that does not exist, also one inside another repo, or one outside git', () => {
    for (const dir of [path.join(base, 'gone'), path.join(other, 'gone'), plain]) expect(note(dir)).toBeNull();
  });

  it('CLAUDE_PROJECT_DIR never gives a line', () => {
    expect(note(undefined, { CLAUDE_PROJECT_DIR: other })).toBeNull();
  });
});
