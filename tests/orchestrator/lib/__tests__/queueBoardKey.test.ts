// =============================================================
// queueBoardKey.test.ts: board.key (BOARD-KEY-1): persistent (default) keeps the key in <dataFolder>/board.key and
// reuses it, session makes a new one on every start, off has none (and a doctor WARN). Unit level: lib/boardKey.js on a
// temp folder, the settings row and the store family; no board process.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const BK = require('../../../../plugin/scripts/orchestrator/lib/boardKey.js');
const SR = require('../../../../plugin/scripts/orchestrator/lib/secretReads.js');
const FAM = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
const BOARD = require('../../../../plugin/scripts/orchestrator/lib/settings/board.js');

const made: string[] = [];
function tempFolder() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'board-key-'));
  made.push(d);
  return d;
}
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('board.key persistent (the default)', () => {
  it('is the default for a missing or unknown value', () => {
    expect(BK.modeOf({})).toBe('persistent');
    expect(BK.modeOf({ board: { key: 'nonsense' } })).toBe('persistent');
    expect(BK.DEFAULT_MODE).toBe('persistent');
  });

  it('stores the key in the data folder and reuses it on the next start', () => {
    const folder = tempFolder();
    const first = BK.boardKey({}, folder);
    expect(first).toMatchObject({ mode: 'persistent', source: 'new' });
    expect(first.key).toMatch(BK.KEY_SHAPE);
    expect(fs.readFileSync(path.join(folder, 'board.key'), 'utf8').trim()).toBe(first.key);
    const second = BK.boardKey({ board: { key: 'persistent' } }, folder);
    expect(second).toEqual({ mode: 'persistent', key: first.key, source: 'stored' });
  });

  it('replaces a stored key without the key shape', () => {
    const folder = tempFolder();
    fs.writeFileSync(path.join(folder, 'board.key'), 'short\n');
    const r = BK.boardKey({}, folder);
    expect(r.source).toBe('new');
    expect(r.key).not.toBe('short');
    expect(BK.readStored(folder)).toBe(r.key);
  });

  it('the replacement of a damaged key file is written for the owner only (mode 0600), as a new key file is', () => {
    const folder = tempFolder();
    const modes: unknown[] = [];
    const fsm = {
      ...fs,
      writeFileSync: (file: string, text: string, o?: { mode?: number }) => {
        modes.push(o?.mode);
        return fs.writeFileSync(file, text, o);
      },
    };
    fs.writeFileSync(path.join(folder, 'board.key'), 'short\n');
    BK.boardKey({}, folder, fsm);
    expect(modes).toEqual([0o600, 0o600]); // the exclusive write that finds the file, then the replacement
    expect(BK.readStored(folder)).toMatch(BK.KEY_SHAPE);
  });

  it('two starts at once end with one key: the second one takes the stored key', () => {
    const folder = tempFolder();
    const kept = BK.storeKey(folder, BK.freshKey());
    expect(BK.storeKey(folder, BK.freshKey())).toBe(kept);
  });

  it('a key file another start creates between the read and the write wins (the race itself)', () => {
    const folder = tempFolder();
    const winner = BK.freshKey();
    const fsm = {
      ...fs,
      writeFileSync: (file: string, text: string, o: object) => {
        fs.writeFileSync(file, `${winner}\n`); // the other start, just before this one's exclusive write
        return fs.writeFileSync(file, text, o);
      },
    };
    expect(BK.boardKey({}, folder, fsm)).toEqual({ mode: 'persistent', key: winner, source: 'stored' });
    expect(BK.readStored(folder)).toBe(winner);
  });

  it('a folder that cannot be written still gives a key for this run', () => {
    const fsm = {
      readFileSync: () => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); },
      mkdirSync: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); },
    };
    const r = BK.boardKey({}, '/nowhere', fsm);
    expect(r.source).toBe('unsaved');
    expect(r.key).toMatch(BK.KEY_SHAPE);
  });

  it('the key file is a store family agents may not write, never shared', () => {
    const f = FAM.family('board-key');
    expect(f.file).toBe(BK.FILE);
    expect(f.file).toMatch(/\.key$/);
    expect(f.trust).toBe('track-denied');
    expect(f.share).toBe('never');
    expect(FAM.classify('board.key', false)?.name).toBe('board-key');
  });
});

describe('board.key session', () => {
  it('makes a new key on every start and writes no file', () => {
    const folder = tempFolder();
    const cfg = { board: { key: 'session' } };
    const a = BK.boardKey(cfg, folder);
    const b = BK.boardKey(cfg, folder);
    expect(a.source).toBe('session');
    expect(a.key).toMatch(BK.KEY_SHAPE);
    expect(b.key).not.toBe(a.key);
    expect(fs.existsSync(path.join(folder, 'board.key'))).toBe(false);
  });
});

describe('board.key off', () => {
  it('has no key, writes no file, and lets a call without a key through', () => {
    const folder = tempFolder();
    const r = BK.boardKey({ board: { key: 'off' } }, folder);
    expect(r).toEqual({ mode: 'off', key: null, source: 'off' });
    expect(fs.existsSync(path.join(folder, 'board.key'))).toBe(false);
    expect(BK.keyMatches(null, undefined)).toBe(true);
  });

  it('gives one doctor WARN about local processes acting as the owner; the other modes none', () => {
    const rows = BK.doctorRows({ board: { key: 'off' } });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('WARN');
    expect(rows[0].message).toMatch(/local process/);
    expect(rows[0].message).toMatch(/owner/);
    expect(BK.doctorRows({})).toEqual([]);
    expect(BK.doctorRows({ board: { key: 'session' } })).toEqual([]);
  });
});

describe('a switch away from persistent', () => {
  it.each(['session', 'off'])('%s deletes the stored key, so persistent later starts with a new one', (key) => {
    const folder = tempFolder();
    const old = BK.boardKey({}, folder).key;
    const dropped = BK.boardKey({ board: { key } }, folder);
    expect(fs.existsSync(BK.keyPath(folder))).toBe(false);
    // The start says so once; the line never holds the key. The next start has nothing to delete, so it says nothing.
    const line = BK.droppedLine(dropped);
    expect(line).toContain(`board.key is ${key}: the stored board key was deleted.`);
    expect(line.includes(old), 'the line shows the key').toBe(false);
    expect(BK.droppedLine(BK.boardKey({ board: { key } }, folder))).toBe(null);
    const again = BK.boardKey({}, folder);
    expect(again.source).toBe('new');
    expect(again.key === old, 'the old key came back').toBe(false);
  });

  it('a key file that cannot be deleted does not stop the board', () => {
    const fsm = { rmSync: () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); } };
    expect(BK.boardKey({ board: { key: 'off' } }, '/nowhere', fsm)).toEqual({ mode: 'off', key: null, source: 'off' });
  });
});

describe('the read guards know the stored key file (lib/secretReads.js)', () => {
  const win = process.platform === 'win32';
  it('by its path in the data folder, and no other key file', () => {
    const folder = tempFolder();
    expect(BK.keyPath(folder)).toBe(path.join(folder, 'board.key'));
    expect(SR.isBoardKey(BK.keyPath(folder), folder)).toBe(true);
    expect(SR.isBoardKey(path.join(folder, 'other.key'), folder)).toBe(false);
    expect(SR.isBoardKey(path.join(folder, 'sub', 'board.key'), folder)).toBe(false);
    expect(SR.isBoardKey('', folder)).toBe(false);
    expect(SR.isBoardKey(BK.keyPath(folder), null)).toBe(false);
  });

  it('by the file itself: a hard link under another name is the same key, a copy of another file is not', () => {
    const folder = tempFolder();
    BK.boardKey({}, folder);
    const link = path.join(folder, 'notes.txt');
    fs.linkSync(BK.keyPath(folder), link);
    fs.writeFileSync(path.join(folder, 'plain.txt'), 'x');
    expect(SR.isBoardKey(link, folder)).toBe(true);
    expect(SR.grepReadsBoardKey({ path: link, folder })).toBe(true);
    expect(SR.isBoardKey(path.join(folder, 'plain.txt'), folder)).toBe(false);
  });

  it('a Windows path in another form is read as its drive path; other paths stay as written', () => {
    const drive = (p: string) => SR.driveForm(p, { platform: 'win32' });
    expect(drive('//localhost/C$/q/board.key')).toBe('C:/q/board.key');
    expect(drive('\\\\127.0.0.1\\c$\\q')).toBe('c:/q');
    expect(drive('\\\\?\\C:\\q\\board.key')).toBe('C:\\q\\board.key');
    expect(drive('\\\\?\\UNC\\localhost\\C$\\q')).toBe('C:/q');
    expect(drive('\\\\server\\share\\q')).toBe('\\\\server\\share\\q');
    expect(drive('C:\\q')).toBe('C:\\q');
    expect(SR.driveForm('//localhost/C$/q', { platform: 'linux' })).toBe('//localhost/C$/q');
  });

  it.runIf(win)('a share path to the key is refused in Read, Grep and a shell line', () => {
    const folder = tempFolder();
    // No key file there, so nothing on the share is found: the names alone decide.
    const share = `//localhost/${folder[0]}$/${folder.slice(3).replace(/\\/g, '/')}`;
    expect(SR.isBoardKey(`${share}/board.key`, folder)).toBe(true);
    expect(SR.grepReadsBoardKey({ path: share, folder })).toBe(true);
    expect(SR.grepReadsBoardKey({ path: share, glob: '*.md', folder })).toBe(false);
    expect(SR.shellReadsBoardKey(`cat '${share}/board.key'`, { folder, cwd: folder })).toBe(true);
    expect(SR.isBoardKey(`${share}/queue.json`, folder)).toBe(false);
  });

  it('the refusal names the way that needs no key', () => {
    expect(SR.boardKeyReason()).toContain('ravenseat board open');
  });
});

describe('the page (board/api.js getKey)', () => {
  // The client is a classic script, so its one function is taken from the source and run with stand-ins.
  const source = fs.readFileSync(
    path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/board/api.js'),
    'utf8',
  );
  const body = /function getKey\(\) \{[\s\S]*?\n\}/.exec(source)?.[0];
  const getKey = (boardKey: string | undefined, stored: string | null) =>
    vm.runInNewContext(`${body}\ngetKey();`, {
      location: { hash: '' },
      sessionStorage: { getItem: () => stored, setItem: () => {} },
      document: { documentElement: { dataset: { boardKey } } },
      KEY: 'k',
    });
  it('with board.key off it needs no link; else it uses the stored key, or none (the banner)', () => {
    expect(getKey('off', null)).toBe('off');
    expect(getKey(undefined, 'abc')).toBe('abc');
    expect(getKey(undefined, null)).toBe(null);
  });

  // REVIEW-SMALL-PACK-1 (H2): a fresh tab has nothing in sessionStorage; board/start.js calls getKey before plans.js runs.
  const plans = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/plans/plans.js'), 'utf8');
  const get = /async function get\([\s\S]*?\n {2}\}/.exec(plans)?.[0];
  async function plansFetches(boardKey: string | undefined, setItem?: () => void) {
    const kept = new Map<string, string>();
    const calls: { url: string; key: string }[] = [];
    const key = vm.runInNewContext(`${body}\n${get}\nconst k = getKey(); get().then(() => k);`, {
      location: { hash: '' },
      sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: setItem ?? ((k: string, v: string) => kept.set(k, v)) },
      document: { documentElement: { dataset: { boardKey } } },
      KEY: 'queue-board-key',
      s: {},
      isPlans: () => false,
      fetch: async (url: string, o: { headers: Record<string, string> }) => {
        calls.push({ url, key: o.headers['X-Queue-Key'] });
        return { ok: true, json: async () => ({ unchanged: true }) };
      },
    });
    return { key: await key, calls };
  }
  it('with board.key off the plans tab loads in a fresh browser tab; with a key and no link it still waits for one', async () => {
    expect(await plansFetches('off')).toEqual({ key: 'off', calls: [{ url: '/api/plans', key: 'off' }] });
    expect(await plansFetches(undefined)).toEqual({ key: null, calls: [] });
  });
  it('a browser that blocks storage still gets the key for the queue view', async () => {
    expect((await plansFetches('off', () => { throw new Error('blocked'); })).key).toBe('off');
  });
});

describe('the key check', () => {
  it('takes only the exact key when there is one', () => {
    const key = BK.freshKey();
    expect(BK.keyMatches(key, key)).toBe(true);
    expect(BK.keyMatches(key, '')).toBe(false);
    expect(BK.keyMatches(key, undefined)).toBe(false);
    expect(BK.keyMatches(key, `${key}x`)).toBe(false);
    expect(BK.keyMatches(key, BK.freshKey())).toBe(false);
  });
});

describe('the settings row', () => {
  const row = BOARD.ROWS.find((r: { key: string }) => r.key === 'board.key');
  it('lists the three modes and weakens only with off', () => {
    expect(row.choices).toEqual(['persistent', 'session', 'off']);
    expect(row.weakens('off', 'persistent')).toBe(true);
    expect(row.weakens('session', 'persistent')).toBe(false);
    expect(row.weakens('persistent', 'persistent')).toBe(false);
  });
});
