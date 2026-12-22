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
  const undo = (cp?: typeof fs.cpSync) => PB.undoInstall({ backupRoot, id: ID, bases, apply: true, ...(cp ? { cp } : {}) });
  return { plugins, target, backup, undo };
}

describe('undoInstall', () => {
  it('while the old folder is copied back, the plugins folder holds no second copy of the plugin', () => {
    const x = installed(['plugin.json'], 'old.txt');
    let beside: string[] = [];
    x.undo(((...a: Parameters<typeof fs.cpSync>) => {
      beside = fs.readdirSync(x.plugins);
      return fs.cpSync(...a);
    }) as typeof fs.cpSync);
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
});
