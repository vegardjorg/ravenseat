// =============================================================
// treeRun.js: a shell command with a time budget that ends its WHOLE process tree when the budget runs out, and the
// guard that ends a command's whole tree when the process that started it is gone.
//
// Why (the budget): spawnSync's own `timeout` kills only the process it started. With `shell: true` that is the shell
// (cmd.exe on Windows), so the real command the shell started (node, npm, a test runner) lived on with a dead parent
// until it ended by itself, and a hanging one never did: it held its working folder, its memory and its pipes for days.
// Here a small supervisor (this file run as a script) starts the command itself and, at the budget, ends its tree while
// it is still alive, so the tree can still be found: taskkill /T /F on Windows, SIGKILL to the process group on POSIX.
// The same way gates.mjs ends a gate over its budget (runShell, killTree).
//
// Why (the guard): the budget lives in the process that started the command (a merge, gates.mjs, the wait runner).
// When that process dies without warning (a crash, SIGKILL, taskkill without /T, a closed terminal), nobody ends a
// hanging command any more. On POSIX the command runs in its own process group, so a kill of the parent's group never
// reaches it; on Windows a child outlives a parent that is ended alone, and libuv's job object (kill on close) takes
// only the parent's direct children, never what they started. So every command starts under a guard: this file run as
// `guard`, detached (its own process group on POSIX, outside the parent's job on Windows), with the command in the
// guard's own group. The guard looks every second whether the process it belongs to still lives and ends the whole tree
// once it does not: on POSIX by a changed parent pid (an orphan is taken over by init or a subreaper) or a dead one, on
// Windows (where the parent pid never changes) by a liveness check of the original pid. The caller ends the guard and
// the command together with one killTree on the guard's pid. The guard ignores SIGINT, SIGTERM and SIGHUP: a group
// signal reaches the command itself (lib/waitRunner.js sends SIGTERM first, so gates.mjs can clean up), and the guard
// ends when the command does, with its exit code, or by the same signal on POSIX.
//
// Why (the output): spawnSync returns when its pipes are closed, not when its process ends. A process that has left the
// command's tree (started detached, its parent gone) is not ended with it and keeps the stdout and stderr it inherited.
// So the command gets the supervisor's own pipes and the supervisor passes the output on: only the supervisor holds the
// caller's pipes, and the caller returns at most GRACE_MS after the command (or its tree) has ended, with the output so
// far. A leftover that has left the run's process group is left alone; on POSIX one still in the group is ended when the
// grace runs out. Output that cannot be passed on makes the run a failed one (OUTPUT_LOST).
//
// The script's forms:
//   node treeRun.js <timeoutMs> <command> [<parentPid>]   the budget's supervisor (runBounded). Stays in its caller's
//       process group, so Ctrl-C in the terminal still reaches it and it ends the tree. It also watches its caller.
//   node treeRun.js exec <timeoutMs> <parentPid> <file> [...]   the same for a program without a shell, which gets this
//       process's stdin (spawnTreeSync: the user hooks, lib/doneCheck.js runArgv).
//   node treeRun.js guard <parentPid> shell <command>     the guard for a shell command (gates.mjs runShell, and the
//   node treeRun.js guard <parentPid> exec <file> [...]   supervisor above) or for a program (lib/waitRunner.js);
//       exec-stdin instead of exec: the program reads the guard's stdin.
//
// runBounded(command, o) stays synchronous for its callers (lib/doneCheck.js runDoneWhen and through it the base gate
// and the red-on-base check): it runs the supervisor with spawnSync and gives back what spawnSync gives, plus
// `timedOut`. The supervisor says "timed out" on its own fd 3, so the command's exit code and output are never read
// for it. spawnSync keeps a fallback limit a little above the budget, for a supervisor that cannot end.
//
// Pure except the runs. Tested in lib/__tests__/doneCheck.test.ts (a hanging command leaves no process behind),
// lib/__tests__/processGuard.test.ts (a leftover process holds the output) and
// __tests__/redteam/rt15-hanging-gate.test.ts (a runner killed without warning takes its command along).
// =============================================================
'use strict';

const { spawn: spawnAsync, spawnSync } = require('node:child_process');
const { hiddenWindowsEnv } = require('./hideWindows.cjs');
const fs = require('node:fs');

/** How long the supervisor waits for the ended command (or tree) to close its pipes before it ends anyway. */
const GRACE_MS = 5000;
/** spawnSync's own limit over the budget: only reached when the supervisor itself cannot end. */
const FALLBACK_MS = 30_000;
/** Windows: how long what an ended program (a user hook) started may go on, to clean up, before it is ended too. */
const CLEANUP_MS = 10_000;
/** What the supervisor writes on fd 3 when the budget ran out. */
const TIMED_OUT = 'timed-out';
/** What the supervisor writes on fd 3, with the error code, when it could not pass the command's output on. */
const OUTPUT_LOST = 'output-lost';
/** How often a guard (and the supervisor) looks whether the process it belongs to still lives. */
const PARENT_POLL_MS = 1000;

/**
 * HARD-2: the bound on one taskkill. Without it a taskkill that hangs (a busy WMI, a process that will not die) held
 * the process that ends a tree for as long, so the end of a gate or a wait never came.
 */
const TASKKILL_TIMEOUT_MS = 15_000;

/**
 * Ends a process and everything it started (taskkill /T on Windows, the process group on POSIX). A taskkill that does
 * not finish within TASKKILL_TIMEOUT_MS (or cannot start) is given up and the process itself is killed instead.
 * `run`: spawnSync (the tests pass their own).
 */
function killTree(pid, platform = process.platform, run = spawnSync) {
  try {
    if (platform === 'win32') {
      const r = run('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: TASKKILL_TIMEOUT_MS, killSignal: 'SIGKILL' });
      if (r?.error) throw r.error;
    } else process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

/** True while `pid` runs (EPERM: it runs, as another user). */
function alive(pid) {
  return require('./pidIdentity.js').pidAlive(pid); // the one bare pid check (GL-2)
}

/**
 * True while the process this one belongs to (`parentPid`) lives. POSIX: an orphan gets a new parent (init or a
 * subreaper), so a changed ppid says it at once, also before the dead parent is reaped. Windows keeps the original ppid,
 * so there the pid itself is checked. No pid (run by hand): nothing to watch.
 */
function parentAlive(parentPid) {
  if (!(parentPid > 0)) return true;
  return process.ppid === parentPid && alive(parentPid);
}

/** Calls `onGone` once when `parentPid` is gone (looked at every PARENT_POLL_MS). Returns the timer, to clear. */
function watchParent(parentPid, onGone) {
  const t = setInterval(() => {
    if (parentAlive(parentPid)) return;
    clearInterval(t);
    onGone();
  }, PARENT_POLL_MS);
  t.unref();
  return t;
}

/**
 * The spawn arguments that start `command` (a shell command line) under a guard for this process: spawn(process.execPath,
 * guardShellArgs(command), { detached: true, ... }). gates.mjs runShell and the supervisor below.
 */
function guardShellArgs(command, parentPid = process.pid) {
  return [__filename, 'guard', String(parentPid), 'shell', command];
}

/** The spawn arguments that start `node <args...>` under a guard for this process (lib/waitRunner.js). */
function guardExecArgs(args, parentPid = process.pid) {
  return [__filename, 'guard', String(parentPid), 'exec', process.execPath, ...args];
}

/**
 * Runs `command` through the shell in `cwd`, at most `timeoutMs` long, and its whole tree is ended at the budget (and
 * when this process dies: the guard). `spawn` is a spawnSync (lib/gateEnv.js trackCodeSpawn gives one with a scrubbed
 * environment); it is called as spawn(file, args, options). Returns spawnSync's result with `timedOut` (true only when
 * the budget ran out).
 */
function runBounded(command, { cwd, timeoutMs, maxBuffer = 1 << 28, spawn = spawnSync, meta = null }) {
  // meta (lib/processGuard.js metaFor): handed to the supervisor as its fourth argument, which gives it to its guard.
  const extra = meta ? [meta] : [];
  const s = spawn(process.execPath, [__filename, String(Math.max(1, Math.round(timeoutMs))), command, String(process.pid), ...extra], {
    cwd,
    encoding: 'utf8',
    maxBuffer,
    timeout: timeoutMs + FALLBACK_MS,
    killSignal: 'SIGKILL',
    windowsHide: true,
    // no stdin (a command that reads it gets end of file); fd 3 carries only the supervisor's own words (TIMED_OUT,
    // OUTPUT_LOST)
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  });
  return withVerdict(s);
}

/**
 * spawnSync(file, args, options) for a program without a shell, but at `options.timeout` (required) its whole tree is
 * ended, not only the program (and when this process dies: the guard). On Windows the program goes first and the rest at
 * most CLEANUP_MS later, so a process that cleans up after the program can do its work. `options.input` goes to its stdin. Gives back
 * what spawnSync gives, the ETIMEDOUT error included; a program that cannot start is exit 1 with the reason on stderr.
 */
function spawnTreeSync(file, args, options) {
  const timeoutMs = Math.max(1, Math.round(options.timeout));
  const s = withVerdict(
    spawnSync(process.execPath, [__filename, 'exec', String(timeoutMs), String(process.pid), file, ...args], {
      ...options,
      timeout: timeoutMs + 2 * FALLBACK_MS, // room for CLEANUP_MS and two process lists
      killSignal: 'SIGKILL',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'], // fd 3 as in runBounded
    }),
  );
  if (!s.timedOut) return s;
  return { ...s, status: null, error: Object.assign(new Error(`spawnSync ${file} ETIMEDOUT`), { code: 'ETIMEDOUT' }) };
}

/** A supervisor's spawnSync result with what it said on fd 3: `timedOut`, and an error when output was lost. */
function withVerdict(s) {
  const said = String(s?.output?.[3] ?? '');
  const timedOut = said.includes(TIMED_OUT) || s?.error?.code === 'ETIMEDOUT';
  const lost = said.split('\n').find((l) => l.startsWith(OUTPUT_LOST));
  const error = s?.error ?? (lost ? new Error(`the output of the run could not be passed on (${lost.slice(OUTPUT_LOST.length + 1)})`) : undefined);
  return { ...s, timedOut, error: timedOut ? undefined : error };
}

/** Writes a line to fd 2, if it is there. */
function say(text) {
  try {
    fs.writeSync(2, `${text}\n`);
  } catch {
    // error-ignored
  }
}

/** Writes the whole chunk to `fd` (a write can take only a part, or find a full non-blocking pipe). Throws on an error. */
function writeAll(fd, chunk) {
  for (let at = 0; at < chunk.length; ) {
    try {
      at += fs.writeSync(fd, chunk, at);
    } catch (e) {
      if (e.code !== 'EAGAIN') throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); // the reader (spawnSync) empties it
    }
  }
}

/**
 * POSIX: whether the ended run left a process in its own group, asked once, right when its guard has ended. While one is
 * there the system gives the group's number to nobody else. An empty group's number is free at once, so a group found
 * empty is never signalled later: by then it can be another program's. Windows has no group: false.
 */
function leftInGroup(pid, platform = process.platform, kill = (p, signal) => process.kill(p, signal)) {
  if (platform === 'win32') return false;
  try {
    kill(-pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM'; // there, as another user
  }
}

/**
 * POSIX: ends what the ended run left in its own process group (`server & run-tests`), when leftInGroup found something.
 * Only the group, never the single pid (killTree's fallback): the guard is gone, so that pid can be another process.
 */
function endLeftInGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // error-ignored: the group is empty; what holds the output has left it and is not the run's to end
  }
}

/** The machine's processes; empty when they could not be read. Never from a file named in the environment (env: {}). */
function processList() {
  return require('./silentSnapshot.js').listProcesses({ env: {} }).list;
}

/** The pids of everything started by `roots` in a process list, at any depth; the roots themselves are left out. Pure. */
function descendants(list, roots) {
  const seen = new Set(roots);
  const out = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of list) {
      if (seen.has(p.pid) || !seen.has(p.ppid)) continue;
      seen.add(p.pid);
      out.push(p.pid);
      grew = true;
    }
  }
  return out;
}

/**
 * The supervisor: node treeRun.js <timeoutMs> <command> [<parentPid>]. Exits with the command's exit code (1 when it
 * has none). The command runs under a guard for this process, so a supervisor killed with its caller's group (which
 * runs no handler) still takes the command along. `command` as an array (the exec form): a program and its arguments,
 * with this process's stdin.
 */
function supervise(timeoutMs, command, parentPid, meta = null) {
  const program = Array.isArray(command);
  // the module only when there is a meta (passed or in the env to strip), so a run without one starts as before
  const PG = meta || process.env.RAVENSEAT_GUARD_META ? require('./processGuard.js') : null;
  const guardArgs = program ? [__filename, 'guard', String(process.pid), 'exec-stdin', ...command] : guardShellArgs(command);
  const child = spawnAsync(process.execPath, guardArgs, {
    detached: true, // the guard: its own process group (POSIX), outside this process's job (Windows)
    // This process's own pipes for the output, never 'inherit': see "Why (the output)" at the top.
    stdio: [program ? 'inherit' : 'ignore', 'pipe', 'pipe'],
    windowsHide: true,
    // hidden windows passed on to the command (lib/hideWindows.cjs: windowsHide here does not reach what the run starts),
    // and the process guard's meta for the guard (lib/processGuard.js), when the caller gave one
    env: hiddenWindowsEnv(PG ? PG.withMeta(PG.childEnv(process.env), meta) : process.env),
  });
  let ended = false;
  let exited = false; // the guard is gone: its pid is never killed again (it can belong to another process by now)
  let left = false; // the guard is gone and something of the run is still in its group (leftInGroup)
  let lost = false; // some output did not reach the caller: the run is never green
  let holding = false; // the program is ended and what it started gets its moment to clean up (endProgramFirst)
  const end = (code) => {
    if (ended || holding) return;
    ended = true;
    process.exit(lost ? 1 : code);
  };
  const endAfterGrace = (code) => {
    // setImmediate: what already lies in the pipes is read once more, also when this process got no CPU for a while.
    setTimeout(
      () =>
        setImmediate(() => {
          if (left) endLeftInGroup(child.pid);
          end(code);
        }),
      GRACE_MS,
    );
  };
  const endTree = () => {
    if (!exited) killTree(child.pid);
    // A process outside the tree can keep the pipes open: the supervisor still ends.
    endAfterGrace(1);
  };
  const tell = (text) => {
    try {
      fs.writeSync(3, text);
    } catch {
      // error-ignored: no fd 3 (run by hand); the exit code still says the run failed
    }
  };
  const outputLost = (e) => {
    if (lost) return;
    lost = true;
    tell(`${OUTPUT_LOST} ${e?.code || e?.message || 'unknown'}\n`);
    endTree();
  };
  for (const [fd, stream] of [[1, child.stdout], [2, child.stderr]]) {
    stream.on('error', outputLost);
    stream.on('data', (chunk) => {
      if (lost) return;
      try {
        writeAll(fd, chunk);
      } catch (e) {
        outputLost(e);
      }
    });
  }
  // Windows, a program (the exec form): the program alone first, and what it started after CLEANUP_MS at the latest. A
  // hook can have a detached process of its own that cleans up when the hook is gone (docs/queue/hooks-examples): it is
  // outside the program's group on POSIX, but taskkill /T would take it along with its work half done.
  const endProgramFirst = () => {
    const before = processList();
    const programs = before.filter((p) => p.ppid === child.pid);
    if (exited || !programs.length) return endTree(); // the list could not be read: the whole tree at once
    holding = true;
    const known = descendants(before, [child.pid]);
    for (const p of programs) {
      try {
        process.kill(p.pid, 'SIGKILL');
      } catch {
        // error-ignored: already gone
      }
    }
    const until = Date.now() + CLEANUP_MS;
    const look = setInterval(() => {
      const living = known.filter((pid) => alive(pid));
      if (living.length && Date.now() < until) return;
      clearInterval(look);
      if (living.length) {
        // Read again: what the living ones started since, and a pid that went to another program is left alone.
        const now = processList();
        const other = (pid) => now.some((p) => p.pid === pid && p.cmd !== before.find((b) => b.pid === pid)?.cmd);
        const ours = known.filter((pid) => !other(pid));
        const pids = now.length ? [...ours.filter((pid) => living.includes(pid)), ...descendants(now, ours)] : living;
        for (const pid of pids) if (alive(pid)) killTree(pid);
      }
      if (!exited) killTree(child.pid);
      holding = false;
      end(1);
    }, 100);
  };
  const timer = setTimeout(() => {
    tell(`${TIMED_OUT}\n`);
    if (program && process.platform === 'win32') endProgramFirst();
    else endTree();
  }, timeoutMs);
  // The caller died alone (its group lives on, and so does this supervisor): nobody waits for the command any more.
  const watch = watchParent(parentPid, endTree);
  // Ended from outside (spawnSync's fallback limit sends SIGKILL, which runs nothing; these do): take the tree along.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    try {
      process.on(sig, () => {
        if (!exited) killTree(child.pid);
        else if (left) endLeftInGroup(child.pid); // during the grace
        holding = false;
        end(1);
      });
    } catch {
      // a signal this platform does not have
    }
  }
  child.on('error', (e) => {
    say(e.message);
    clearTimeout(timer);
    end(1);
  });
  const codeOf = (code) => (Number.isInteger(code) ? code : 1);
  child.on('exit', (code) => {
    exited = true;
    left = leftInGroup(child.pid);
    clearTimeout(timer);
    clearInterval(watch);
    endAfterGrace(codeOf(code)); // only reached when a leftover process holds the output; else 'close' comes at once
  });
  child.on('close', (code) => end(codeOf(code)));
}

/** Ends this process the way its command ended: with its exit code, or (POSIX) by the same signal. */
function endLike(code, signal) {
  if (Number.isInteger(code)) process.exit(code);
  if (signal && process.platform !== 'win32') {
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeAllListeners(sig);
    try {
      process.kill(process.pid, signal);
    } catch {
      // error-ignored: the exit below
    }
    // A signal that does not end a process by default still ends this one.
    setTimeout(() => process.exit(1), 1000).unref();
    return;
  }
  process.exit(1);
}

/**
 * The guard: node treeRun.js guard <parentPid> shell <command> | exec <file> [args...]. Runs the command in this
 * process's own group (it is started detached), and ends the whole group once `parentPid` is gone.
 */
function guard(parentPid, how, rest) {
  const posix = process.platform !== 'win32';
  const shell = how === 'shell';
  // The process guard (lib/processGuard.js, 0s): the caller's meta says whether to lower this run's priority (before the
  // command starts, so it and its children inherit it) and where to register this guard while it runs. No meta: exactly
  // as before (not even the module is loaded, since this start is on every gate command's path).
  const PG = process.env.RAVENSEAT_GUARD_META ? require('./processGuard.js') : null;
  const meta = PG ? PG.readMeta(process.env) : null;
  if (meta?.lower) PG.lowerSelf();
  const registered = meta ? PG.register(meta, { pid: process.pid, parentPid }) : null;
  const child = spawnAsync(rest[0], shell ? [] : rest.slice(1), {
    shell,
    stdio: [how === 'exec-stdin' ? 'inherit' : 'ignore', 'inherit', 'inherit'],
    windowsHide: true,
    ...(PG ? { env: PG.childEnv(process.env) } : {}), // the track tag (RAVENSEAT_TRACK) stays, the meta goes
  });
  let ended = false;
  const end = (code, signal = null) => {
    if (ended) return;
    ended = true;
    if (registered) PG.unregister(registered);
    endLike(code, signal);
  };
  const watch = watchParent(parentPid, () => {
    // POSIX: the group is the guard's own (it was started detached) and holds the command's tree; Windows: /T from the
    // command. Either way this guard ends too.
    killTree(posix ? process.pid : child.pid);
    setTimeout(() => end(1), GRACE_MS).unref();
  });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    try {
      process.on(sig, () => {
        // ignored: the group signal reached the command too, and the guard ends when the command does
      });
    } catch {
      // a signal this platform does not have
    }
  }
  child.on('error', (e) => {
    say(e.message);
    clearInterval(watch);
    end(1);
  });
  child.on('exit', (code, signal) => {
    clearInterval(watch);
    end(Number.isInteger(code) ? code : null, signal);
  });
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv[0] === 'guard') guard(Number(argv[1]), argv[2], argv.slice(3));
  else if (argv[0] === 'exec') supervise(Number(argv[1]), argv.slice(3), Number(argv[2]));
  else supervise(Number(argv[0]), argv[1], Number(argv[2]), argv[3] || null);
}

module.exports = { FALLBACK_MS, GRACE_MS, PARENT_POLL_MS, TASKKILL_TIMEOUT_MS, TIMED_OUT, alive, guardExecArgs, guardShellArgs, killTree, leftInGroup, parentAlive, runBounded, spawnTreeSync };
