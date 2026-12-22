// =============================================================
// antigravityUndo.test.ts: where undo keeps the installed folder while it puts the old one back
// (lib/clients/antigravity/packageBuild.js undoInstall, moveFolder). The rest of the package is in antigravityPackage.test.ts.
//
// Locks: the folder goes aside in the backup folder, never beside the target (a host could load it as a second plugin);
// a folder from an earlier undo stops it with nothing changed; an install whose folder is gone can be undone; a move to
// another drive is a copy. Temp folders only: no process.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const PB = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/packageBuild.js');

const ID = '2026-12-18T12-00-00-000Z';
let tmp = '';
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-undo-')));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** An install record with `files` in the target now, and `previous` in the backup (null: there was no folder before). */
function installed(files: string[], previous: string | null) {
  const project = path.join(tmp, 'project');
  const plugins = path.join(project, '.agents', 'plugins');
  const target = path.join(plugins, 'ravenseat');
  const backupRoot = path.join(tmp, 'backups');
  const backup = path.join(backupRoot, ID);
  fs.mkdirSync(plugins, { recursive: true });
  for (const f of files) write(path.join(target, f), 'new');
  if (previous) write(path.join(backup, 'previous', previous), 'old');
  write(path.join(backup, 'install.json'), JSON.stringify({ target, pluginName: 'ravenseat', hadPrevious: previous !== null, files, undone: false }));
  const bases = PB.installBases({ projectRoot: project, home: path.join(tmp, 'home') });
  const undo = (io: { cp?: unknown; rename?: unknown; rm?: unknown } = {}) => PB.undoInstall({ backupRoot, id: ID, bases, apply: true, ...io });
  return { plugins, target, backup, undo };
}

describe('undoInstall', () => {
  it('while the old folder is copied back, the plugins folder holds no second copy of the plugin', () => {
    const x = installed(['plugin.json'], 'old.txt');
    let beside: string[] = [];
    x.undo({
      cp: (...a: Parameters<typeof fs.cpSync>) => {
        beside = fs.readdirSync(x.plugins);
        return fs.cpSync(...a);
      },
    });
    expect(beside).toEqual([]);
    expect(fs.readdirSync(x.plugins)).toEqual(['ravenseat']);
    expect(fs.readdirSync(x.target)).toEqual(['old.txt']);
    expect(fs.readdirSync(x.backup).sort()).toEqual(['install.json', 'previous']);
  });

  it('a folder from an earlier undo is in the way: refused, and the installed folder is untouched', () => {
    const x = installed(['plugin.json'], 'old.txt');
    write(path.join(x.backup, 'undo-aside', 'keep.txt'), 'keep');
    expect(() => x.undo()).toThrow(/A folder from an earlier undo is in the way/);
    expect(fs.readdirSync(x.target)).toEqual(['plugin.json']);
    expect(fs.existsSync(path.join(x.backup, 'undo-aside', 'keep.txt'))).toBe(true);
  });

  it('with the target gone there is nothing to move aside, and the old folder still comes back', () => {
    const x = installed([], 'old.txt');
    expect(fs.existsSync(x.target)).toBe(false);
    expect(x.undo()).toMatchObject({ applied: true, restores: true });
    expect(fs.readdirSync(x.target)).toEqual(['old.txt']);
  });
});

describe('moveFolder', () => {
  const refuse = (code: string) => () => {
    throw Object.assign(new Error('refused'), { code });
  };

  it('to another drive (EXDEV) it copies and removes the source', () => {
    write(path.join(tmp, 'a', 'sub', 'f.txt'), 'x');
    PB.moveFolder(path.join(tmp, 'a'), path.join(tmp, 'b'), refuse('EXDEV'));
    expect(fs.existsSync(path.join(tmp, 'a'))).toBe(false);
    expect(fs.readFileSync(path.join(tmp, 'b', 'sub', 'f.txt'), 'utf8')).toBe('x');
  });

  it('any other error is thrown, and nothing is copied or removed', () => {
    write(path.join(tmp, 'a', 'f.txt'), 'x');
    expect(() => PB.moveFolder(path.join(tmp, 'a'), path.join(tmp, 'b'), refuse('EBUSY'))).toThrow('refused');
    expect(fs.readdirSync(tmp)).toEqual(['a']);
  });

  it('a copy that fails partway (disk full) leaves the source whole and no half copy', () => {
    write(path.join(tmp, 'a', 'f.txt'), 'x');
    write(path.join(tmp, 'a', 'g.txt'), 'y');
    const half = (_from: string, to: string) => {
      write(path.join(to, 'f.txt'), 'only ha');
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    };
    expect(() => PB.moveFolder(path.join(tmp, 'a'), path.join(tmp, 'b'), refuse('EXDEV'), fs.rmSync, half)).toThrow(/^disk full$/);
    expect(fs.readdirSync(tmp)).toEqual(['a']);
    expect(['f.txt', 'g.txt'].map((f) => fs.readFileSync(path.join(tmp, 'a', f), 'utf8'))).toEqual(['x', 'y']);
  });

  it('a copy already at the destination is refused and stays as it was', () => {
    write(path.join(tmp, 'a', 'f.txt'), 'x');
    write(path.join(tmp, 'b', 'f.txt'), 'kept');
    expect(() => PB.moveFolder(path.join(tmp, 'a'), path.join(tmp, 'b'), refuse('EXDEV'))).toThrow();
    expect(fs.readFileSync(path.join(tmp, 'b', 'f.txt'), 'utf8')).toBe('kept');
    expect(fs.readFileSync(path.join(tmp, 'a', 'f.txt'), 'utf8')).toBe('x');
  });
});

// EX-S23 (BATCH-S35 reviewer-security L2): the install folder on another drive than the backup, with a file in it locked.
describe('undoInstall across drives', () => {
  const otherDrive = () => {
    throw Object.assign(new Error('other drive'), { code: 'EXDEV' });
  };
  /** Removes one file of `folder`, then fails as on a locked file, the first time; every other remove is real. */
  const lockedOnce = (folder: string, first: string) => {
    let locked = true;
    return (p: string, o: fs.RmOptions) => {
      if (p !== folder || !locked) return fs.rmSync(p, o);
      locked = false;
      fs.rmSync(path.join(folder, first));
      throw Object.assign(new Error('file is locked'), { code: 'EBUSY' });
    };
  };

  it('a locked file while the installed folder goes aside: the folder is whole again, and a retry works', () => {
    const x = installed(['a.txt', 'plugin.json'], 'old.txt');
    expect(() => x.undo({ rename: otherDrive, rm: lockedOnce(x.target, 'a.txt') })).toThrow(/could not be moved aside.*file is locked/);
    expect(fs.readdirSync(x.target).sort()).toEqual(['a.txt', 'plugin.json']);
    expect(fs.readdirSync(x.backup).sort()).toEqual(['install.json', 'previous']);
    expect(x.undo({ rename: otherDrive })).toMatchObject({ applied: true });
    expect(fs.readdirSync(x.target)).toEqual(['old.txt']);
  });

  it('when the cleanup of a failed move fails too, the error says the undo stopped halfway and what to do', () => {
    const x = installed(['a.txt', 'plugin.json'], 'old.txt');
    const rm = () => {
      throw Object.assign(new Error('file is locked'), { code: 'EBUSY' });
    };
    let said = '';
    try {
      x.undo({ rename: otherDrive, rm });
    } catch (e) {
      said = (e as Error).message;
    }
    expect(said).toMatch(/^The undo stopped halfway: file is locked/);
    expect(said).not.toContain('nothing was undone');
    expect(said).toContain(`copy what is missing back from ${path.join(x.backup, 'undo-aside')}, then delete that folder`);
  });

  it('when the installed folder cannot be put back, the error says where it is', () => {
    const x = installed(['plugin.json'], 'old.txt');
    const cp = () => {
      throw new Error('disk full');
    };
    let moves = 0;
    const rename = (from: string, to: string) => {
      if (++moves > 1) throw Object.assign(new Error('file is locked'), { code: 'EBUSY' });
      fs.renameSync(from, to);
    };
    const aside = path.join(x.backup, 'undo-aside');
    expect(() => x.undo({ cp, rename })).toThrow(`The undo failed (disk full) and the installed folder could not be put back: file is locked. It is in ${aside}`);
    expect(fs.readdirSync(aside)).toEqual(['plugin.json']);
  });

  it('a failed copy of the backup, then a locked file in the aside copy: the installed folder is still put back whole', () => {
    const x = installed(['a.txt', 'plugin.json'], 'old.txt');
    const cp = () => {
      throw new Error('disk full');
    };
    const rm = lockedOnce(path.join(x.backup, 'undo-aside'), 'a.txt');
    expect(() => x.undo({ cp, rename: otherDrive, rm })).toThrow(/installed folder was put back: disk full/);
    expect(fs.readdirSync(x.target).sort()).toEqual(['a.txt', 'plugin.json']);
  });
});
