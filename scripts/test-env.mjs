// =============================================================
// scripts/test-env.mjs: environment the vitest config (vitest.config.mjs) adds for the test run, and only for it.
//
// Why: the suite starts thousands of node and git processes (queue.mjs, gates.mjs, hooks, and the git calls they make);
// on Windows that process cost is most of the run time (plans: test-suite-tid-analyse, TT-6 and TT-11).
//   - NODE_COMPILE_CACHE (node 22.1 and later): every spawned node child reuses the code it compiled before, kept in
//     one folder per day under the temp folder (on Linux and macOS in a folder only this user can open, cacheRoot).
//     Older node ignores the variable, so it is not set there.
//     TEST-TEMP-TIDY-1: node never empties the cache, so a run that uses ours starts a detached child that removes the
//     folders older than yesterday (startCacheTidy). A run keeps the folder it started with past midnight.
//   - git settings, through GIT_CONFIG_COUNT/KEY/VALUE (the environment of this run only, never a config file):
//     gc.auto=0 and maintenance.auto=false (no background housekeeping after the many small commits of the test repos),
//     commit.gpgsign=false (a developer who signs commits does not get a prompt or a failure from a test repo).
//     Not set: GIT_CONFIG_NOSYSTEM (on Windows the system config holds core.fscache=true, which makes git faster, and
//     core.autocrlf; the flows that need a clean config already set it themselves), core.fsmonitor (off unless someone
//     sets it, and the git surface checks read it), core.untrackedCache (measured: no gain).
// A value the developer set wins: an own NODE_COMPILE_CACHE (or NODE_DISABLE_COMPILE_CACHE) is kept, own GIT_CONFIG_*
// entries stay first and a key they already set is not set again. RAVENSEAT_TEST_ENV=off adds nothing.
// A change to this file changes how every test runs: scripts/test-changed.mjs gives FULL for it.
// =============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DAY_MS = 24 * 3_600_000;
const CACHE = 'ravenseat-node-compile-cache';
/** The whole name of a cache folder of ours: with its day, or the one folder used before 22.12 (no day). */
const CACHE_NAME = /^ravenseat-node-compile-cache(?:-(\d{4}-\d{2}-\d{2}))?$/;
/** A folder written to more recently than this may be in use by a run on an older branch or one that began days ago. */
const QUIET_MS = 3_600_000;

/** The cache folder's name for a time. The day is UTC, so runs in different time zones agree. */
const cacheName = (now) => `${CACHE}-${new Date(now).toISOString().slice(0, 10)}`;

/** The git settings, in order: [key, value]. */
const GIT_SETTINGS = [
  ['gc.auto', '0'],
  ['maintenance.auto', 'false'],
  ['commit.gpgsign', 'false'],
];

/** Is this node version at least major.minor? */
function atLeast(version, major, minor) {
  const [a, b] = String(version).replace(/^v/, '').split('.').map(Number);
  return a > major || (a === major && b >= minor);
}

/**
 * The folder the day's cache goes in, or null when there is no safe one. Node runs the code in the cache, so where users
 * share the temp folder (Linux, macOS: `uid` is set) it is a folder of this user's own that no one else can open. On
 * Windows the temp folder is the user's own already.
 */
function cacheRoot(tmpdir, uid, fsImpl) {
  if (uid == null) return tmpdir;
  const dir = path.join(tmpdir, `${CACHE}-u${uid}`);
  try {
    fsImpl.mkdirSync(dir, { mode: 0o700 });
  } catch {
    // error-ignored: there already (the check below), or it cannot be made (then the check fails)
  }
  try {
    const st = fsImpl.lstatSync(dir);
    return st.isDirectory() && st.uid === uid && !(st.mode & 0o077) ? dir : null;
  } catch {
    return null; // error-ignored: a folder that cannot be checked is not used; the run has no cache, only slower
  }
}

/**
 * The variables to add to the test run's environment (nothing is changed in `env`; on Linux and macOS the cache's own
 * folder is made when it is not there).
 * @param {Record<string, string | undefined>} env  the current environment
 * @param {{ nodeVersion?: string, tmpdir?: string, now?: number, uid?: number | null, fsImpl?: object }} [o]  for the
 *   tests: the node version, temp folder, time, user id (null: none, Windows) and file system
 * @returns {Record<string, string>}
 */
export function testEnv(env, { nodeVersion = process.versions.node, tmpdir = os.tmpdir(), now = Date.now(), uid = process.getuid?.() ?? null, fsImpl = fs } = {}) {
  if (String(env.RAVENSEAT_TEST_ENV ?? '').toLowerCase() === 'off') return {};
  const add = {};
  if (atLeast(nodeVersion, 22, 1) && !env.NODE_COMPILE_CACHE && !env.NODE_DISABLE_COMPILE_CACHE) {
    const root = cacheRoot(tmpdir, uid, fsImpl);
    if (root) add.NODE_COMPILE_CACHE = path.join(root, cacheName(now));
  }
  const own = Math.max(0, Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10) || 0);
  const ownKeys = new Set();
  for (let i = 0; i < own; i++) if (env[`GIT_CONFIG_KEY_${i}`]) ownKeys.add(String(env[`GIT_CONFIG_KEY_${i}`]).toLowerCase());
  let n = own;
  for (const [key, value] of GIT_SETTINGS) {
    if (ownKeys.has(key.toLowerCase())) continue;
    add[`GIT_CONFIG_KEY_${n}`] = key;
    add[`GIT_CONFIG_VALUE_${n}`] = value;
    n++;
  }
  if (n > own) add.GIT_CONFIG_COUNT = String(n);
  return add;
}

/** The newest change time of the folder and of what is directly in it (node keeps the entries in one subfolder per version). */
function lastChange(dir, fsImpl) {
  const times = fsImpl.readdirSync(dir).map((n) => fsImpl.lstatSync(path.join(dir, n)).mtimeMs);
  return Math.max(fsImpl.lstatSync(dir).mtimeMs, ...times);
}

/**
 * The cache folders directly in `tmpdir` that can go: the whole name is ours, the day is before yesterday (or there is
 * none), it is a real folder and no link, not `inUse`, and quiet for an hour. One that cannot be read stays.
 * @returns {string[]} full paths
 */
export function staleCaches({ tmpdir = os.tmpdir(), now = Date.now(), inUse = process.env.NODE_COMPILE_CACHE, fsImpl = fs } = {}) {
  const yesterday = new Date(now - DAY_MS).toISOString().slice(0, 10);
  let names;
  try {
    names = fsImpl.readdirSync(tmpdir);
  } catch {
    return []; // error-ignored: no temp folder to read, nothing to tidy
  }
  return names
    .filter((name) => {
      const m = CACHE_NAME.exec(name);
      return m && (!m[1] || m[1] < yesterday);
    })
    .map((name) => path.join(tmpdir, name))
    .filter((dir) => {
      if (inUse && path.resolve(inUse) === path.resolve(dir)) return false;
      try {
        return fsImpl.lstatSync(dir).isDirectory() && now - lastChange(dir, fsImpl) > QUIET_MS;
      } catch {
        return false; // error-ignored: gone (another run took it) or not readable: left for the next run
      }
    });
}

/** Removes staleCaches, one by one; one that cannot be removed is left for the next run. Runs in the child below. */
export function removeStaleCaches(o = {}) {
  const { fsImpl = fs } = o;
  for (const dir of staleCaches(o)) {
    try {
      fsImpl.rmSync(dir, { recursive: true, force: true });
    } catch {
      // error-ignored: in use or access denied: left for the next run
    }
  }
}

// Not a script of its own to start: vitest.config.mjs imports no runnable script (PHASE-RECURSE-1).
const CHILD = 'import(process.argv[1]).then((m) => m.removeStaleCaches({ tmpdir: process.argv[2] }))';

/**
 * Starts the removal in a detached child when there is something to remove (a cache of 180 000 files takes minutes), so
 * the test run never waits for it. `added` is what testEnv gave: without a cache folder of ours in it (the developer has
 * an own one, or an outer run set it) nothing is started. The folder tidied is the one the cache is in (cacheRoot). Never
 * throws. Returns true when a child was started.
 */
export function startCacheTidy(added, { env = process.env, tmpdir = path.dirname(added.NODE_COMPILE_CACHE ?? '.'), now = Date.now(), spawnImpl = spawn } = {}) {
  const inUse = added.NODE_COMPILE_CACHE;
  if (!inUse || !staleCaches({ tmpdir, now, inUse }).length) return false;
  try {
    // cwd: on Windows a running child holds its working folder, which must not be the worktree.
    const child = spawnImpl(process.execPath, ['-e', CHILD, import.meta.url, tmpdir], {
      cwd: tmpdir, env: { ...env, NODE_COMPILE_CACHE: inUse }, detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.on('error', () => {}); // error-ignored: the next run tries again
    child.unref();
    return true;
  } catch {
    return false; // error-ignored: no child, the next run tries again
  }
}
