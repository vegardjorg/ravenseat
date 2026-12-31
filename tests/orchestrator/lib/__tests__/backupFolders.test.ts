// =============================================================
// backupFolders.test.ts: the git-ignored folders the owner chooses for the backup (lib/backupFolders.js): what can be chosen,
// what never goes in whatever is ticked, the count, and a change seen without reading a file.
//
// No process is started: git's answer is passed in. A whole backup with real git is in __tests__/backupFlow.test.ts, and the
// way back in __tests__/backupRestore.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const BF = require('../../../../plugin/scripts/orchestrator/lib/backupFolders.js');
const B = require('../../../../plugin/scripts/orchestrator/lib/backup.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const made: string[] = [];
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const BINARY = Buffer.from([0x89, 0x50, 0, 1, 2, 3]);

/** A project with these files, and git's answer: the paths it ignores (a folder ends with a slash). */
function place(files: Record<string, string | Buffer>, ignored: string[]) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bk-folders-')));
  made.push(root);
  const put = (rel: string, text: string | Buffer = 'text\n') => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  const folder = path.join(root, 'scripts', '.queue');
  fs.mkdirSync(folder, { recursive: true });
  const asked: string[][] = [];
  const at = async (args: string[], o: Any) => {
    asked.push(args);
    expect(o.ms).toBeGreaterThan(0);
    return { code: 0, stdout: ignored.map((p) => `${p}\0`).join(''), stderr: '' };
  };
  const o = { at, root, folder, cfg: {} as Any, configFile: path.join(root, 'scripts', 'queue.config.json') };
  const take = async (folders: unknown, more: object = {}) => {
    const r = await BF.take({ ...o, choice: { on: true, folders }, ...more });
    return { ...r, names: r.files.map((f: Any) => f.to.replace(/^project\//, '')).sort() };
  };
  const rows = (folders: unknown = undefined, more: object = {}): Promise<Any[]> => BF.rows({ ...o, choice: { on: true, folders }, ...more });
  return { root, folder, put, take, rows, asked, o };
}
const NOTES = [{ path: 'notes', all: false }];

describe('acceptance 2: nothing is chosen from the start', () => {
  it('a choice without the list, or none at all, takes nothing and does not even ask git', async () => {
    const p = place({ 'notes/a.md': 'a' }, ['notes/']);
    for (const choice of [null, { on: true }, { on: true, folders: [] }]) expect(await BF.take({ ...p.o, choice })).toMatchObject({ files: [], folders: [], leftOut: [], unread: [] });
    expect(p.asked).toEqual([]);
    expect((await p.rows()).map((r) => [r.path, r.chosen])).toEqual([['notes', false]]);
  });

  it('a list that was edited by hand is read with care: what is no path in the project is named, and the rest still counts', async () => {
    const p = place({ 'notes/a.md': 'a' }, ['notes/']);
    const r = await p.take([{ path: '../elsewhere' }, { path: 'C:/other', all: true }, 7, null, { path: '.git/hooks' }, { path: './notes/', all: 'yes' }, { path: 'notes', all: true }]);
    expect(r.names).toEqual(['notes/a.md']);
    // Only a real true is the second tick, and the first of two counts.
    expect(r.folders).toEqual([{ path: 'notes', all: false }]);
    expect(r.leftOut.map((x: Any) => x.why)).toEqual(Array(5).fill('it is no path in the project'));
    expect((await p.take('notes')).leftOut[0].why).toMatch(/cannot be read/);
  });
});

describe('what can be chosen', () => {
  it('one call to git; a folder ignored inside a tracked one is its own entry, and what lies in an ignored one is not', async () => {
    const p = place({ 'docs/briefs/x.md': 'x', 'plans/p.md': 'p', 'plans/sub/q.md': 'q', 'todo.txt': 't', 'src/deep.log': 'l' }, ['docs/briefs/', 'plans/', 'plans/p.md', 'plans/sub/', 'todo.txt', 'src/deep.log']);
    expect((await p.rows()).map((r) => r.path)).toEqual(['docs/briefs', 'plans', 'todo.txt']);
    expect(p.asked).toHaveLength(1);
  });

  it('what can be made again, the data folder, private paths and keys are shown with the reason', async () => {
    const p = place(
      { 'node_modules/x/i.js': '', 'web/dist/a.js': '', '.eslintcache/a': '', 'tagged/CACHEDIR.TAG': '', 'linked/a': '', 'secret/a.md': '', '.env': 'A=1', 'scripts/.queue/queue.json': '{}', 'other/.git/HEAD': '', 'notes/a.md': '' },
      ['node_modules/', 'web/dist/', '.eslintcache/', 'tagged/', 'linked/', 'secret/', '.env', 'scripts/.queue/', 'other/', 'notes/'],
    );
    const rows = await p.rows([], { cfg: { privatePaths: ['Secret'], sharedLinks: ['linked'] } });
    expect(Object.fromEntries(rows.map((r) => [r.path, r.why]))).toEqual({
      node_modules: 'can be made again', 'web/dist': 'can be made again', '.eslintcache': 'can be made again', tagged: 'can be made again', linked: 'can be made again',
      secret: 'a private path', '.env': 'a key file', 'scripts/.queue': expect.stringContaining('data folder'), other: 'another git repo', notes: null,
    });
    expect(rows[0].path).toBe('notes');
  });

  it('the size of each tick is known before it is saved: text files, and the others', async () => {
    const p = place({ 'notes/a.md': 'x'.repeat(100), 'notes/b.txt': 'y'.repeat(50), 'notes/c.png': BINARY, 'notes/.env': 'A=1' }, ['notes/']);
    const [r] = await p.rows();
    expect(r).toMatchObject({ text: { files: 2, bytes: 150, words: '2 text files, 0.1 MB' }, other: { files: 1, bytes: 6 }, more: false, inside: [{ path: 'notes/.env', why: 'a key file' }] });
  });

  it('failure path: a very large folder is counted up to the limit and says more than', async () => {
    const p = place({}, ['many/']);
    fs.mkdirSync(path.join(p.root, 'many'));
    for (let i = 0; i <= BF.COUNT_MAX; i++) fs.writeFileSync(path.join(p.root, 'many', `f${i}`), '');
    const [r] = await p.rows();
    expect(r.more).toBe(true);
    expect(r.text.words).toContain(`more than ${BF.COUNT_MAX} text files`);
    expect(r.other.words).toBe('other files not counted');
  });

  it('failure path: with the count for the whole list used up, a later folder says not counted, never more than 0', async () => {
    const p = place({ 'big/a': '', 'big/b': '', 'later/c.md': '', 'none/.env': '' }, ['big/', 'later/', 'none/']);
    const rows = await p.rows([], { countMax: 2 });
    expect(rows.map((r) => [r.path, r.more, r.text.words, r.other.words])).toEqual([
      ['big', false, '2 text files, 0.1 MB', '0 other files'],
      ['later', true, 'text files not counted', 'other files not counted'],
      ['none', false, '0 text files', '0 other files'],
    ]);
  });

  it('failure path: git that is missing or too slow is an error, never an empty list', async () => {
    const p = place({ 'notes/a.md': '' }, []);
    const gone = async () => ({ code: 128, stdout: '', stderr: 'spawn git ENOENT' });
    const slow = async () => ({ code: 128, stdout: '', stderr: '', timedOut: true });
    await expect(p.take(NOTES, { at: gone })).rejects.toThrow(/git could not say which folders it ignores: .*ENOENT/);
    await expect(p.take(NOTES, { at: slow })).rejects.toThrow(/took too long/);
    await expect(p.rows([], { at: slow })).rejects.toBeInstanceOf(B.BackupError);
  });
});

describe('acceptance 3: what never goes in, whatever is ticked', () => {
  it('a key file, a private path, a link, another git repo and a temporary file stay out of a folder ticked twice', async () => {
    const p = place(
      { 'notes/a.md': 'a', 'notes/deep/b.md': 'b', 'notes/.env': 'A=1', 'notes/deep/server.pem': 'x', 'notes/Private/c.md': 'c', 'notes/repo/.git/HEAD': '', 'notes/repo/d.md': 'd', 'notes/x.tmp': '', 'notes/node_modules/e.md': '', 'outside/f.md': 'f' },
      ['notes/'],
    );
    fs.symlinkSync(path.join(p.root, 'outside'), path.join(p.root, 'notes', 'link'), 'junction');
    const r = await p.take([{ path: 'notes', all: true }], { cfg: { privatePaths: ['notes/private/'] } });
    expect(r.names).toEqual(['notes/a.md', 'notes/deep/b.md']);
  });

  it('a build, dist or vendor folder inside a ticked one is the owner\'s own and goes in; node_modules and caches stay out', async () => {
    const p = place(
      { 'plans/build/a.md': '', 'plans/vendor/deep/dist/b.md': '', 'plans/linked/c.md': '', 'plans/deep/node_modules/x/build/d.md': '', 'plans/.my-cache/e.md': '', 'plans/build/tagged/CACHEDIR.TAG': '', 'build/f.md': '' },
      ['plans/', 'build/'],
    );
    const mine = ['plans/build/a.md', 'plans/linked/c.md', 'plans/vendor/deep/dist/b.md'];
    const cfg = { sharedLinks: ['plans/linked'] };
    expect((await p.take([{ path: 'plans' }, { path: 'build' }], { cfg })).names).toEqual(mine);
    const [row] = await p.rows([], { cfg });
    expect([row.text.files, row.inside.map((x: Any) => x.path).sort()]).toEqual([3, ['plans/.my-cache', 'plans/build/tagged', 'plans/deep/node_modules']]);
    // Once git tracks a part of it, git names what is left one by one: it is still inside the folder that was ticked.
    const at = async () => ({ code: 0, stdout: 'plans/build/\0plans/deep/node_modules/\0', stderr: '' });
    expect((await p.take([{ path: 'plans' }], { at })).names).toEqual(['plans/build/a.md']);
  });

  it('an entry that is itself private, a key or a link is not taken though backup.json names it, and is said', async () => {
    const p = place({ 'secret/a.md': '', 'keys.pem': '', 'outside/f.md': '' }, ['secret/', 'keys.pem', 'link/']);
    fs.symlinkSync(path.join(p.root, 'outside'), path.join(p.root, 'link'), 'junction');
    const r = await p.take([{ path: 'secret' }, { path: 'keys.pem', all: true }, { path: 'link', all: true }], { cfg: { privatePaths: ['secret'] } });
    expect(r.files).toEqual([]);
    expect(r.leftOut).toEqual([{ file: 'project/secret', why: 'a private path' }, { file: 'project/keys.pem', why: 'a key file' }, { file: 'project/link', why: 'a link to another place' }]);
  });

  it('a folder that is gone, or that git no longer ignores, is named and passed over; one git tracks a part of gives the rest', async () => {
    const p = place({ 'open/a.md': '', 'part/tracked.md': '', 'part/new.md': '', 'notes/a.md': '' }, ['part/new.md', 'notes/']);
    const r = await p.take([{ path: 'gone' }, { path: 'open' }, { path: 'part' }, ...NOTES]);
    expect(r.names).toEqual(['notes/a.md', 'part/new.md']);
    expect(r.leftOut).toEqual([{ file: 'project/gone', why: 'it is not there any more' }, { file: 'project/open', why: 'git does not ignore it any more' }]);
  });
});

describe('failure path: what happens while it is read', () => {
  const code = (c: string) => Object.assign(new Error(c), { code: c });
  /** Reads folders as usual, but the first look into `notes/deep` fails with this code. */
  const failing = (c: string) => {
    let n = 0;
    return (f: () => unknown) => {
      n += 1;
      if (n === 2) throw code(c);
      return f();
    };
  };

  it('a folder deleted meanwhile is passed over; one another program holds is named and its last copy may stay', async () => {
    const p = place({ 'notes/a.md': '', 'notes/deep/b.md': '' }, ['notes/']);
    const gone = await p.take(NOTES, { read: failing('ENOENT') });
    expect([gone.names, gone.leftOut, gone.unread]).toEqual([['notes/a.md'], [], []]);
    const held = await p.take(NOTES, { read: failing('EBUSY'), cfg: { privatePaths: ['notes/deep/mine'] } });
    expect(held.names).toEqual(['notes/a.md']);
    expect(held.leftOut).toEqual([{ file: 'project/notes/deep', why: 'could not be read (EBUSY)' }]);
    expect(held.unread).toEqual(['project/notes/deep']);
    expect(['project/notes/deep/b.md', 'project/notes/deep/mine/c.md', 'project/notes/deep/.env', 'data/queue.json'].map(held.mayKeep)).toEqual([true, false, false, false]);
  });

  it('odd characters are kept, and another case is the same folder where the file system folds it', async () => {
    const p = place({ 'Nøtter og æ/å b.md': '' }, ['Nøtter og æ/']);
    expect((await p.take([{ path: 'Nøtter og æ' }])).names).toEqual(['Nøtter og æ/å b.md']);
    if (BF.form('A') === 'a') expect((await p.take([{ path: 'nøtter OG æ' }])).names).toEqual(['Nøtter og æ/å b.md']);
  });
});

describe('a change in a chosen folder', () => {
  it('is seen by times alone, a deleted file too, and only for a chosen folder', () => {
    const p = place({ 'notes/deep/a.md': 'a', 'other/b.md': 'b' }, []);
    const old = new Date('2026-01-01T00:00:00.000Z');
    for (const f of ['notes/deep/a.md', 'notes/deep', 'notes', 'other/b.md', 'other']) fs.utimesSync(path.join(p.root, f), old, old);
    const newer = (f: string) => fs.statSync(f).mtimeMs > old.getTime() + 1000;
    const changed = (folders: unknown) => BF.changed({ ...p.o, choice: { on: true, folders } }, newer);
    expect(changed(NOTES)).toBe(false);
    p.put('other/b.md', 'new');
    expect([changed(NOTES), changed(undefined), changed([{ path: 'other' }])]).toEqual([false, false, true]);
    fs.rmSync(path.join(p.root, 'notes', 'deep', 'a.md'));
    expect(changed(NOTES)).toBe(true);
  });
});

describe('the list in backup.json', () => {
  it('a tick replaces the row of the same folder, and taking it away leaves the others', () => {
    const one = BF.withFolder({ folders: [{ path: 'a', all: false }, { path: 'b', all: true }] }, 'a', true);
    expect(one).toEqual([{ path: 'b', all: true }, { path: 'a', all: true }]);
    expect(BF.withFolder({ folders: one }, 'b', null)).toEqual([{ path: 'a', all: true }]);
  });
});
