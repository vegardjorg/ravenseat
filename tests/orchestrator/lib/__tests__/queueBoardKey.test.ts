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

  it('two starts at once end with one key: the second one takes the stored key', () => {
    const folder = tempFolder();
    const kept = BK.storeKey(folder, BK.freshKey());
    expect(BK.storeKey(folder, BK.freshKey())).toBe(kept);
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
      sessionStorage: { getItem: () => stored },
      document: { documentElement: { dataset: { boardKey } } },
      KEY: 'k',
    });
  it('with board.key off it needs no link; else it uses the stored key, or none (the banner)', () => {
    expect(getKey('off', null)).toBe('off');
    expect(getKey(undefined, 'abc')).toBe('abc');
    expect(getKey(undefined, null)).toBe(null);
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
