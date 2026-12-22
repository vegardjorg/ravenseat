// =============================================================
// testWidth.mjs: how many test files a test run takes at once, from how many other test runs are active (TEST-WIDTH-1).
//
// Why: every limit was per run, so five tracks, a receive and a merge could start 34 to 49 test workers on 8 cores. Now a
// top-level run writes a marker in one folder for the machine, counts the live markers, and takes the core count divided
// by that number, rounded up, at most MAX_WIDTH and at least 1. Seven runs on 8 cores get 4, 4, 3, 2, 2, 2 and 2.
//
// It never waits, refuses or holds anything: a run keeps the width it got at its start, and two runs that start at the
// same moment both go on (one may count one too few). When the folder cannot be used, the core count is unknown, or in CI,
// the answer is null: the width the run had without this rule.
//
// A run inside a test run gets its width from WIDTH_ENV, writes no marker and is not counted. A marker is an empty file
// named <pid>-<start in epoch ms>, removed at exit. One whose process is gone is not counted and is removed by the next run.
// A process number given to a new process is told apart by the start time (lib/pidIdentity.js). Windows has no cheap start
// time, so there the run keeps its marker open for itself alone: a marker another process can open has lost its run.
//
// Used by: scripts/test-load.mjs poolFor (vitest.config.mjs, so every vitest run), scripts/test-phases.mjs and
// scripts/test-changed.mjs (the guard tests). Tested in scripts/__tests__/testWidth.test.mjs and testLoad.test.mjs.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

/** A run's width for the runs inside it. vitest.config.mjs must keep it (KEEP_ENV). */
export const WIDTH_ENV = 'RAVENSEAT_TEST_WIDTH';
/** No run takes more than this. */
export const MAX_WIDTH = 4;
const MARKER = /^(\d{1,10})-(\d{1,16})$/;
/** libuv's UV_FS_O_EXLOCK on Windows: nobody else can open the file until this process closes it or ends. */
const WIN_EXCLUSIVE = 0x10000000;

/** The cores vitest counts (os.availableParallelism, as vitest's own percentage does). */
export function coreCount() {
  return os.availableParallelism?.() ?? os.cpus().length;
}

/** The width of a run when `runs` runs are active, itself included; null when the core count is unknown. Pure. */
export function widthFor(runs, cores) {
  if (!(Number.isInteger(cores) && cores >= 1)) return null;
  return Math.max(1, Math.min(MAX_WIDTH, Math.ceil(cores / Math.max(1, runs))));
}

/** The temp folder a gate or heavy run gives its commands (lib/gateTemp.js), inside the machine's own. */
const RUN_TEMP = /^ravenseat-gate-run-\d+-/;

/**
 * The folder of the markers: beside the gate queue's, one per OS user, the same for every worktree. A run started by a gate
 * or `ravenseat heavy` has a temp folder of its own, so the folders of such runs are left first.
 */
export function markerFolder({ tmp = os.tmpdir() } = {}) {
  let base = tmp;
  while (RUN_TEMP.test(path.basename(base))) base = path.dirname(base);
  let user = 'user';
  try {
    user = os.userInfo().username.replace(/[^A-Za-z0-9._-]/g, '_') || user;
  } catch {
    // error-ignored: a user without a name shares the folder 'user'
  }
  return path.join(base, `ravenseat-test-width-${user}`);
}

/** Is the run that wrote the marker still running? */
function runAlive(mark, file) {
  const { holderAlive, osStartMs } = require('../../plugin/scripts/orchestrator/lib/pidIdentity.js');
  // macOS: osStartMs is one short `ps` there.
  if (!holderAlive(mark, process.platform === 'darwin' ? { startTimeOf: osStartMs } : {})) return false;
  if (process.platform !== 'win32') return true;
  try {
    fs.closeSync(fs.openSync(file, 'r'));
    return false;
  } catch (e) {
    return e?.code === 'EBUSY';
  }
}

/** The number of live runs in the folder. Removes the markers of runs that are gone; any other file is ignored. */
export function liveRuns(dir, { alive = runAlive, fsImpl = fs } = {}) {
  let runs = 0;
  for (const name of fsImpl.readdirSync(dir)) {
    const m = MARKER.exec(name);
    if (!m) continue;
    const file = path.join(dir, name);
    if (alive({ pid: Number(m[1]), started: Number(m[2]) }, file)) runs++;
    else {
      try {
        fsImpl.rmSync(file, { force: true });
      } catch {
        // error-ignored: the next run tries again, and it is not counted anyway
      }
    }
  }
  return runs;
}

/**
 * Writes this run's marker, then counts: the width, or null when the core count is unknown or the folder cannot be used.
 * The parameters after `cores` are for the tests.
 */
export function claimWidth({ dir = markerFolder(), cores = coreCount(), started = Math.round(Date.now() - process.uptime() * 1000), alive = runAlive, fsImpl = fs, atExit = (f) => process.once('exit', f) } = {}) {
  if (widthFor(1, cores) === null) return null;
  try {
    fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${process.pid}-${started}`);
    const { O_RDWR, O_CREAT, O_EXCL } = fs.constants;
    const fd = fsImpl.openSync(file, O_RDWR | O_CREAT | O_EXCL | (process.platform === 'win32' ? WIN_EXCLUSIVE : 0), 0o600);
    atExit(() => {
      try {
        fsImpl.closeSync(fd);
        fsImpl.rmSync(file, { force: true });
      } catch {
        // error-ignored: this process ends now, so the next run removes the marker
      }
    });
    return widthFor(liveRuns(dir, { alive, fsImpl }), cores);
  } catch {
    return null; // error-ignored: no shared folder, so the run keeps the width it has without this rule
  }
}

const KNOWN = Symbol.for('ravenseat.testWidth');

/**
 * The width of the test run this process is, or null for the width it has without this rule. The first call in a process
 * takes it from the run around it (WIDTH_ENV) or claims it, and hands it on through the environment; later calls give the
 * same one (vitest loads its config several times). RAVENSEAT_TEST_LOAD=off: null, but the run still counts for the others.
 * An `env` that is not this process's own is only read: no marker. `dir`, `atExit` and `store` (where the width is kept):
 * for the tests.
 */
export function joinTestRun({ env = process.env, cores = coreCount(), dir, atExit, store = env === process.env ? globalThis : null } = {}) {
  if (env.CI) return null;
  let width = store?.[KNOWN];
  if (width === undefined) {
    const given = Number(env[WIDTH_ENV]);
    width = Number.isInteger(given) && given >= 1 && given <= MAX_WIDTH ? given : null;
    if (store) {
      width ??= claimWidth({ dir, cores, atExit });
      store[KNOWN] = width;
    }
  }
  if (store && width !== null) env[WIDTH_ENV] = String(width);
  return String(env.RAVENSEAT_TEST_LOAD ?? '').toLowerCase() === 'off' ? null : width;
}
