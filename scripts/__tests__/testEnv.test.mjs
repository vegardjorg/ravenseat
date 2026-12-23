// =============================================================
// testEnv.test.mjs: the environment the vitest config adds for the test run (scripts/test-env.mjs).
//
// Why: the tests start thousands of node and git processes. A compile cache lets the node children reuse compiled code,
// and a few git settings keep git from doing background work. Both are set ONLY through the environment of the test run,
// never in anyone's git config, and never over a value the developer set. These tests pin that.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { removeStaleCaches, staleCaches, startCacheTidy, testEnv } from '../test-env.mjs';

const TMP = path.join('/tmp', 'x');
const NOW = Date.parse('2026-12-22T12:00:00.000Z');

describe('testEnv', () => {
  it('node 22.1 and later: NODE_COMPILE_CACHE in a folder under the temp folder', () => {
    const add = testEnv({}, { nodeVersion: '22.1.0', tmpdir: TMP, now: NOW, uid: null });
    expect(add.NODE_COMPILE_CACHE).toBe(path.join(TMP, 'ravenseat-node-compile-cache-2026-12-22'));
    expect(testEnv({}, { nodeVersion: '24.16.0', tmpdir: TMP, uid: null }).NODE_COMPILE_CACHE).toBeDefined();
  });

  describe('where users share the temp folder (Linux, macOS)', () => {
    const cacheOf = (fsImpl) => testEnv({}, { nodeVersion: '22.5.0', tmpdir: TMP, now: NOW, uid: 1000, fsImpl }).NODE_COMPILE_CACHE;
    const mine = path.join(TMP, 'ravenseat-node-compile-cache-u1000');
    /** A temp folder where the user's cache folder has this state (null: not there yet). */
    const shared = (st) => {
      const made = [];
      return {
        made,
        mkdirSync: (dir, o) => {
          if (st) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
          made.push([dir, o]);
          st = { uid: 1000, mode: 0o40700, isDirectory: () => true };
        },
        lstatSync: () => st,
      };
    };
    const folder = (over = {}) => ({ uid: 1000, mode: 0o40700, isDirectory: () => true, ...over });

    it('the cache is in the user\'s own folder, made for that user only', () => {
      const f = shared(null);
      expect(cacheOf(f)).toBe(path.join(mine, 'ravenseat-node-compile-cache-2026-12-22'));
      expect(f.made).toEqual([[mine, { mode: 0o700 }]]);
      expect(cacheOf(shared(folder()))).toBe(path.join(mine, 'ravenseat-node-compile-cache-2026-12-22'));
    });

    it('a folder of another user, one others can open, a link or one that cannot be read is not used', () => {
      expect(cacheOf(shared(folder({ uid: 1001 })))).toBeUndefined();
      expect(cacheOf(shared(folder({ mode: 0o40770 })))).toBeUndefined();
      expect(cacheOf(shared(folder({ mode: 0o40707 })))).toBeUndefined();
      expect(cacheOf(shared(folder({ isDirectory: () => false })))).toBeUndefined();
      expect(cacheOf({ mkdirSync: () => {}, lstatSync: () => { throw new Error('EACCES'); } })).toBeUndefined();
    });
  });

  it('older node (20, 22.0): no compile cache', () => {
    expect(testEnv({}, { nodeVersion: '20.19.0', tmpdir: TMP }).NODE_COMPILE_CACHE).toBeUndefined();
    expect(testEnv({}, { nodeVersion: '22.0.0', tmpdir: TMP }).NODE_COMPILE_CACHE).toBeUndefined();
  });

  it('a compile cache the developer set (or switched off) is kept', () => {
    expect(testEnv({ NODE_COMPILE_CACHE: '/mine' }, { nodeVersion: '22.5.0', tmpdir: TMP }).NODE_COMPILE_CACHE).toBeUndefined();
    expect(testEnv({ NODE_DISABLE_COMPILE_CACHE: '1' }, { nodeVersion: '22.5.0', tmpdir: TMP }).NODE_COMPILE_CACHE).toBeUndefined();
  });

  it('git settings through GIT_CONFIG_COUNT/KEY/VALUE only: no gc, no maintenance, no signing', () => {
    const add = testEnv({}, { nodeVersion: '22.5.0', tmpdir: TMP });
    expect(add.GIT_CONFIG_COUNT).toBe('3');
    const pairs = Object.fromEntries([0, 1, 2].map((i) => [add[`GIT_CONFIG_KEY_${i}`], add[`GIT_CONFIG_VALUE_${i}`]]));
    expect(pairs).toEqual({ 'gc.auto': '0', 'maintenance.auto': 'false', 'commit.gpgsign': 'false' });
  });

  it('settings the developer already passes through GIT_CONFIG_COUNT are kept; ours come after them', () => {
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.editor', GIT_CONFIG_VALUE_0: 'vi' };
    const add = testEnv(env, { nodeVersion: '22.5.0', tmpdir: TMP });
    expect(add.GIT_CONFIG_COUNT).toBe('4');
    expect(add.GIT_CONFIG_KEY_0).toBeUndefined();
    expect(add.GIT_CONFIG_KEY_1).toBe('gc.auto');
    expect(add.GIT_CONFIG_KEY_3).toBe('commit.gpgsign');
  });

  it('a git key the developer already sets is not set twice', () => {
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'true' };
    const add = testEnv(env, { nodeVersion: '22.5.0', tmpdir: TMP });
    expect(add.GIT_CONFIG_COUNT).toBe('3');
    expect(Object.entries(add).filter(([k, v]) => k.startsWith('GIT_CONFIG_KEY_') && v === 'commit.gpgsign')).toEqual([]);
  });

  it('RAVENSEAT_TEST_ENV=off adds nothing', () => {
    expect(testEnv({ RAVENSEAT_TEST_ENV: 'off' }, { nodeVersion: '22.5.0', tmpdir: TMP })).toEqual({});
  });

  it('never touches the system or global git config (no GIT_CONFIG_NOSYSTEM, no GIT_CONFIG_GLOBAL)', () => {
    const add = testEnv({}, { nodeVersion: '22.5.0', tmpdir: TMP });
    expect(add.GIT_CONFIG_NOSYSTEM).toBeUndefined();
    expect(add.GIT_CONFIG_GLOBAL).toBeUndefined();
  });
});

describe('TEST-TEMP-TIDY-1: the compile cache folders of earlier days are removed', () => {
  const OLD = 'ravenseat-node-compile-cache';
  const made = [];
  afterAll(() => {
    for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  /** A temp folder with these cache folders in it, each with one entry, last written `quietHours` before NOW. */
  const temp = (names, quietHours = 5) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-cache-tidy-'));
    made.push(dir);
    const at = (NOW - quietHours * 3_600_000) / 1000;
    for (const n of names) {
      const sub = path.join(dir, n, 'v24');
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, 'entry'), 'x');
      for (const p of [sub, path.dirname(sub)]) fs.utimesSync(p, at, at);
    }
    return dir;
  };
  const left = (dir) => fs.readdirSync(dir).sort();
  const day = (d) => `${OLD}-2026-12-${d}`;

  it('criterion 1: older than yesterday and the old folder without a day go; today and yesterday stay', () => {
    const tmpdir = temp([OLD, day('19'), day('20'), day('21'), day('22'), day('23')]);
    removeStaleCaches({ tmpdir, now: NOW, inUse: path.join(tmpdir, day('22')) });
    expect(left(tmpdir)).toEqual([day('21'), day('22'), day('23')]);
  });

  it('criterion 2: a folder that cannot be removed is left, the others still go, and nothing is thrown', () => {
    const tmpdir = temp([day('18'), day('19')]);
    const rmSync = (p, o) => {
      if (p.endsWith(day('18'))) throw Object.assign(new Error('in use'), { code: 'EBUSY' });
      fs.rmSync(p, o);
    };
    removeStaleCaches({ tmpdir, now: NOW, inUse: '', fsImpl: { ...fs, rmSync } });
    expect(left(tmpdir)).toEqual([day('18')]);
    expect(staleCaches({ tmpdir: path.join(tmpdir, 'none'), now: NOW })).toEqual([]);
  });

  it('criterion 3: a similar name, a file, a link and what it points to stay', () => {
    const near = [`${OLD}-mine`, `${OLD}-2026-12-01-copy`, `my-${OLD}`, `${OLD}2`, 'node-compile-cache'];
    const tmpdir = temp(near);
    const outside = temp([day('01')]);
    fs.symlinkSync(path.join(outside, day('01')), path.join(tmpdir, day('02')), 'junction');
    fs.writeFileSync(path.join(tmpdir, day('03')), 'a file');
    removeStaleCaches({ tmpdir, now: NOW, inUse: '' });
    expect(left(tmpdir)).toEqual([...near, day('02'), day('03')].sort());
    expect(fs.existsSync(path.join(outside, day('01'), 'v24', 'entry'))).toBe(true);
  });

  it('a folder in use stays: the run\'s own, however old, and one written to within the hour', () => {
    const tmpdir = temp([OLD, day('10')]);
    expect(staleCaches({ tmpdir, now: NOW, inUse: path.join(tmpdir, OLD) })).toEqual([path.join(tmpdir, day('10'))]);
    expect(staleCaches({ tmpdir: temp([OLD, day('10')], 0.5), now: NOW, inUse: '' })).toEqual([]);
  });

  it('a cache still written to stays though its own folder is old: node writes the entries in the version folder in it', () => {
    const MIN = 60_000;
    const set = (p, ms) => fs.utimesSync(p, ms / 1000, ms / 1000);
    const tmpdir = temp([OLD]); // the folder and v24 are 5 hours old
    const cache = path.join(tmpdir, OLD);
    expect(staleCaches({ tmpdir, now: NOW, inUse: '' })).toEqual([cache]);
    set(path.join(cache, 'v24'), NOW - 10 * MIN);
    expect(staleCaches({ tmpdir, now: NOW, inUse: '' })).toEqual([]);

    // A real new entry, 10 minutes ago: it moves the time of v24 only, never of the cache folder.
    const now = Date.now() + 10 * MIN;
    for (const p of [path.join(cache, 'v24'), cache]) set(p, now - 300 * MIN);
    expect(staleCaches({ tmpdir, now, inUse: '' })).toEqual([cache]);
    fs.writeFileSync(path.join(cache, 'v24', 'new entry'), 'x');
    expect(now - fs.statSync(cache).mtimeMs).toBeGreaterThan(299 * MIN);
    expect(staleCaches({ tmpdir, now, inUse: '' })).toEqual([]);
  });

  it('two runs that start together use the same folder, and neither removes it', () => {
    const tmpdir = temp([day('22')]);
    const cache = () => testEnv({}, { nodeVersion: '22.5.0', tmpdir, now: NOW, uid: null }).NODE_COMPILE_CACHE;
    expect(cache()).toBe(cache());
    for (const inUse of [cache(), cache()]) removeStaleCaches({ tmpdir, now: NOW, inUse });
    expect(left(tmpdir)).toEqual([day('22')]);
  });

  it('the date changes during a run: it keeps its folder, also when the config is loaded again', () => {
    const o = { nodeVersion: '22.5.0', tmpdir: TMP, uid: null };
    const env = testEnv({}, { ...o, now: NOW });
    const later = testEnv(env, { ...o, now: NOW + 24 * 3_600_000 });
    expect(later.NODE_COMPILE_CACHE).toBeUndefined();
    expect({ ...env, ...later }.NODE_COMPILE_CACHE).toBe(path.join(TMP, day('22')));
  });

  it('the child is detached and unref\'d; a start that fails, an own cache or nothing to remove never stops the run', () => {
    const tmpdir = temp([day('10')]);
    const added = { NODE_COMPILE_CACHE: path.join(tmpdir, day('22')) };
    const seen = [];
    const child = { on: (name) => seen.push(name), unref: () => seen.push('unref') };
    const start = (a, spawnImpl, dir = tmpdir) => startCacheTidy(a, { env: {}, tmpdir: dir, now: NOW, spawnImpl });
    expect(start(added, (_cmd, _args, options) => { seen.push(options); return child; })).toBe(true);
    expect(seen).toEqual([{ cwd: tmpdir, env: added, detached: true, stdio: 'ignore', windowsHide: true }, 'error', 'unref']);
    expect(start(added, () => { throw new Error('EAGAIN'); })).toBe(false);
    const never = () => { throw new Error('started'); };
    expect(start({}, never)).toBe(false);
    expect(start(added, never, temp([day('21')]))).toBe(false);
    expect(left(tmpdir)).toEqual([day('10')]);
  });

  it('without a tmpdir the folder the run\'s own cache is in is tidied, not the shared temp folder (cicd-RV133)', () => {
    const own = temp([day('10')]);
    const added = { NODE_COMPILE_CACHE: path.join(own, day('22')) };
    const seen = [];
    const start = (a) => startCacheTidy(a, { env: {}, now: NOW, spawnImpl: (_cmd, args, o) => { seen.push([args.at(-1), o.cwd]); return { on() {}, unref() {} }; } });
    expect(start(added)).toBe(true);
    expect(seen).toEqual([[own, own]]);
    expect(start({ NODE_COMPILE_CACHE: path.join(temp([day('21')]), day('22')) })).toBe(false);
  });
});
