#!/usr/bin/env node
// =============================================================
// lib/waitRunner.js: the detached runner of the wait mode (lib/waitMode.js). Never started by hand.
//
// Use: node lib/waitRunner.js <done file> <pid file> <hard cap sec> <lock file or -> <run id> -- <node arguments...>
//
// Runs `node <arguments>` with this process's stdout and stderr (the run's .out and .err files, opened by the call that
// started it) and the environment it got (QUEUE_WAIT=off, so the command never uses the wait mode itself). When the
// command exits it writes the done file ({ exit, endedAt }) through a rename, which frees the run's key. Over the hard cap it
// ends the command's whole process tree, prints a RED line as gates.mjs does for a gate over its budget, and writes
// { exit: 1, timedOut: true }. MERGE-REUSE-1: the cap counts gate time, not time queued for the gate slot: at the cap the
// runner reads the run's wait credit (lib/gateQueue.js creditWait, WAIT_CREDIT_ENV) and waits on while the cap with the
// credit (lib/waitMode.js capSec, at most twice hardSec) is not reached. Proven sleep (lib/sleepGap.js) does not count.
// The environment is never written to a file: tokens stay in memory. The command runs under
// a guard (lib/treeRun.js), so a runner killed without warning (no cap, no done file) takes the command's tree along.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const [doneFile, pidFile, hardText, lockFile, id] = argv.slice(0, sep);
const childArgv = argv.slice(sep + 1);
const hardSec = Number(hardText) || 0;

function writeDone(value) {
  try {
    // A unique tmp name, renameWithRetry, the tmp removed on a failure (GL-3).
    require('./store/fileBackend.js').writeText(doneFile, JSON.stringify({ ...value, endedAt: new Date().toISOString() }), { mkdir: false });
  } catch {
    try {
      fs.writeFileSync(doneFile, JSON.stringify({ ...value, endedAt: new Date().toISOString() }));
    } catch {
      // error-ignored: the waiter then reports the run as ended without a result
    }
  }
  // '-': the key is a pointer under a lib/queueLock.js lock (lib/waitMode.js startOrAttach), which the done file frees by
  // itself. A lock file path (a runner started by an older version): remove it when it is still this run's.
  if (lockFile === '-') return;
  try {
    if (fs.readFileSync(lockFile, 'utf8').trim() === id) fs.rmSync(lockFile, { force: true });
  } catch {
    // error-ignored: a lock of an ended run is taken over by the next call
  }
}

try {
  fs.writeFileSync(pidFile, String(process.pid));
} catch {
  // error-ignored: the waiter counts the run as starting for a while, then as lost
}

const isPosix = process.platform !== 'win32';
// Under a guard (lib/treeRun.js): `node <arguments>` in the guard's own process group, and the whole tree ended when this
// runner dies without warning (SIGKILL, taskkill without /T), since the hard cap dies with it. Detached: its own group on
// POSIX (so the group signals below reach the guard and the command), outside this process's job object on Windows.
const child = spawn(process.execPath, require('./treeRun.js').guardExecArgs(childArgv), {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: process.env,
  windowsHide: true,
  detached: true,
});

let timedOut = false;
let logOverflow = false;
let logOverflowBytes = 0;
let finished = false;
// SSD protection: stop runaway stdout/stderr log loops before they burn tens of gigabytes of SSD TBW.
// Fail-safe env parsing: only explicit "0" disables the cap; empty/invalid/negative values fall back to 256 MiB.
const DEFAULT_MAX_RUN_LOG_BYTES = 256 * 1024 * 1024;
function parseMaxRunLogBytes(raw) {
  if (raw == null) return DEFAULT_MAX_RUN_LOG_BYTES;
  const trimmed = String(raw).trim();
  if (!trimmed) return DEFAULT_MAX_RUN_LOG_BYTES;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MAX_RUN_LOG_BYTES;
  return Math.floor(n);
}
const MAX_RUN_LOG_BYTES = parseMaxRunLogBytes(process.env.QUEUE_MAX_RUN_LOG_BYTES);
const LOG_WATCH_MS = Math.max(50, Number(process.env.QUEUE_LOG_WATCH_MS) || 5000);
function regularFdStat(fd) {
  try {
    const st = fs.fstatSync(fd);
    return st && st.isFile() ? st : null;
  } catch {
    return null;
  }
}
/** Total bytes across stdout (fd 1) and stderr (fd 2), deduplicating when both point to the same regular file (2>&1). */
function combinedLogBytes() {
  const s1 = regularFdStat(1);
  const s2 = regularFdStat(2);
  if (s1 && s2 && s1.ino && s2.ino && s1.dev === s2.dev && s1.ino === s2.ino) return Math.max(s1.size, s2.size);
  return (s1?.size ?? 0) + (s2?.size ?? 0);
}
/** Ends the command's tree: POSIX SIGTERM to the group (gates.mjs then ends its own gate command), SIGKILL after 5 s. */
function endTree() {
  if (isPosix) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
    setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }, 5000).unref();
  } else require('./treeRun.js').killTree(child.pid, 'win32'); // HARD-2: taskkill with a time limit (TASKKILL_TIMEOUT_MS)
}

const T0 = Date.now();
/** The run's wait credit in seconds (MERGE-REUSE-1); no credit file in the environment: 0. */
const creditNow = () => require('./gateQueue.js').creditSec(process.env[require('./gateQueue.js').WAIT_CREDIT_ENV]);
let creditAtEnd = 0;
let cap = null;
let wokeAt = 0;
function armCap(ms) {
  const due = Date.now() + ms;
  cap = setTimeout(() => {
    const WM = require('./waitMode.js');
    const now = Date.now();
    if (now - due > WM.LATE_MS) wokeAt = now;
    // MERGE-REUSE-1: the time the run queued for the gate slot moves the cap on (lib/waitMode.js capSec, bounded), and so
    // does the time the machine is proven to have slept (not read before the cap without it is reached).
    const credit = creditNow();
    const over = { startMs: T0, hardSec, creditSec: credit, now };
    const left = WM.capLeftMs(over) > 0 ? WM.capLeftMs(over) : WM.capLeftMs({ ...over, sleptMs: WM.sleptMs(path.dirname(doneFile), T0, now) });
    if (left > 0) return armCap(left);
    // This timer stood still: the system can log the wake a moment later, so look again before the run is ended.
    if (now - wokeAt < WM.WAKE_GRACE_MS) return armCap(WM.WAKE_GRACE_MS / 3);
    creditAtEnd = credit;
    timedOut = true;
    endTree();
    // A process outside the tree can keep running: the run still ends here.
    setTimeout(() => done(null), 10_000).unref();
  }, ms);
}
if (hardSec > 0) armCap(hardSec * 1000);
let logWatch = null;
if (MAX_RUN_LOG_BYTES > 0) {
  logWatch = setInterval(() => {
    if (finished || timedOut || logOverflow) return;
    const total = combinedLogBytes();
    if (total > MAX_RUN_LOG_BYTES) {
      logOverflow = true;
      logOverflowBytes = total;
      endTree();
      setTimeout(() => done(null), 10_000).unref();
    }
  }, LOG_WATCH_MS);
  logWatch.unref();
}

function done(code) {
  if (finished) return;
  finished = true;
  if (cap) clearTimeout(cap);
  if (logWatch) clearInterval(logWatch);
  if (logOverflow) {
    const mb = Math.round((MAX_RUN_LOG_BYTES / (1024 * 1024)) * 10) / 10;
    try {
      fs.writeSync(
        1,
        `\nRED: the run stopped because its log output exceeded ${mb} MB (${logOverflowBytes} bytes; SSD protection, QUEUE_MAX_RUN_LOG_BYTES); its processes were ended.\n`,
      );
    } catch {
      // error-ignored: the done file below still records logOverflow
    }
    writeDone({ exit: 1, logOverflow: true, logBytes: logOverflowBytes });
  } else if (timedOut) {
    const queued = creditAtEnd > 0 ? ` plus ${Math.round(Math.min(creditAtEnd, hardSec))} s it waited in the gate queue` : '';
    try {
      fs.writeSync(1, `\nRED: the run stopped after the time budget of ${hardSec} s${queued} (the wait mode's hard cap); its processes were ended.\n`);
    } catch {
      // error-ignored: the done file below still says timed out
    }
    writeDone({ exit: 1, timedOut: true });
  } else writeDone({ exit: Number.isInteger(code) ? code : 1 });
  process.exit(0);
}

child.on('error', (e) => {
  try {
    fs.writeSync(2, `ravenseat: the run could not start: ${e.message}\n`);
  } catch {
    // error-ignored
  }
  done(1);
});
child.on('exit', (code) => done(code));
