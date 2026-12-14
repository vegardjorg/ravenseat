// =============================================================
// lib/waitMode.js: one wait mode for long calls (`ravenseat gates`, `ravenseat receive`, `ravenseat merge`).
//
// Why: Claude Code's Bash tool stops a call after 120 s by default (600 s at most). A gate run can take up to about 900 s
// (and wait in the gate queue first), so agents moved these calls to the background, and every completion notification
// cost one more turn with the whole context. A wait over 300 s also misses the 5 minute prompt cache.
//
// What it does: the command runs in a detached runner (lib/waitRunner.js) with its output in files under
// <dataFolder>/runs/. The call shows that output as it comes and blocks for at most wait.blockSec (default 280, under the
// cache's 300 s). Done by then: it ends with the command's own output and exit code, as before. Not done: it prints ONE line
//   RUNNING: <what> (run <id>), started <time>. Next: <cli> <command> --wait <id> (Bash timeout <ms>)
// and exits 75. The next command waits for the SAME run (it never starts another one), shows only the output the earlier
// calls did not show, and blocks again for at most wait.blockSec. The run goes on while nobody waits.
//   - The same command with the same arguments in the same folder on the same commit is never started twice while one
//     runs: a second call says so and waits for the first run (a pointer file per key, under a lib/queueLock.js lock).
//     For receive and merge the --scratchpad and path words do not count (GL-2, keyArgs).
//   - A hard cap (hardSec, generous over the gate budgets; QUEUE_WAIT_HARD_SEC overrides) ends a run that hangs; the
//     runner reports it red as timed out, as gates.mjs reports a gate over its budget. A run past the cap plus 10 min,
//     or whose runner started before the last boot, is lost (frees its key) even when its pid now belongs to another
//     process (lib/pidIdentity.js).
//   - Off: wait.blockSec 0, QUEUE_WAIT=off (the runner sets it for the command it runs, so nothing nests), or a terminal
//     (a person at a terminal waits as before). `--wait <id>` always works.
// The run files are a relay for what the command printed, not evidence: the queue state and the gate evidence store
// (lib/gateEvidence.js) stay what receive, merge and the push check rely on.
// =============================================================
'use strict';

const fs = require('node:fs');
const { renameWithRetry } = require('./stateFile.js');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { hiddenWindowsEnv } = require('./hideWindows.cjs');
const PI = require('./pidIdentity.js');

/** The default block budget: under the 5 minute prompt cache, with room for the call's own start and end. */
const DEFAULT_BLOCK_SEC = 280;
/** The highest block budget: the Bash tool's maximum timeout is 600 s. */
const MAX_BLOCK_SEC = 590;
/** The exit code of a call that returns with RUNNING (EX_TEMPFAIL): never 0, so `&&` never goes on as if green. */
const RUNNING_EXIT = 75;
/** The commands that use the wait mode. */
const COMMANDS = Object.freeze(['gates', 'receive', 'merge']);
/** How often a waiter looks for new output and the result. */
const POLL_MS = 200;
/**
 * Finished runs older than this are removed when a new run starts. GL-2: 12 h (was 3 days, which left about 1,000 runs
 * and 7,000 files to stat on every start). 12 h is far past the longest run (the hard cap, about 2 h, plus the lost
 * margin) and still covers a night: the morning `--wait <id>` and a read of what the night's runs printed.
 */
const KEEP_MS = 12 * 60 * 60 * 1000;
/** GL-2: the sweep of old runs reads the folder at most this often (a marker file's mtime says when it last did). */
const SWEEP_EVERY_MS = 15 * 60 * 1000;
const SWEEP_MARKER = '.swept';
/**
 * GEMINI-P2-1: the environment variable that gives a wait-mode run's command its own run id. Receive's dedup used to
 * match its runner by process.ppid, which an extra process between them (a shell on Windows, the tree guard) breaks.
 */
const RUN_ENV = 'RAVENSEAT_WAIT_RUN';
/** A run whose runner has not written its pid yet counts as starting for this long. */
const STARTING_MS = 30_000;
/**
 * A run older than its hard cap plus this is lost, whatever its pid says: the runner ends it at the cap, so a live pid
 * past that is a reused one (LH-4).
 */
const LOST_MARGIN_MS = 10 * 60 * 1000;

/** A whole number >= 0 from a config or env value, or null. */
function wholeOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * The setup: { blockSec, hardSec }. blockSec 0 = off. QUEUE_WAIT=off turns it off, QUEUE_WAIT_BLOCK_SEC and
 * QUEUE_WAIT_HARD_SEC override (tests, and a one-off call). The hard cap is at least two hours and four times the
 * largest budget a run can use (gates, base gate, done check): a flaky rerun gets a fresh budget, and receive and merge
 * run several lists. It is a backstop, wide on purpose. MERGE-REUSE-1: a run's waits in the gate queue do not count
 * against it: they are credited on top (capSec, lib/gateQueue.js creditWait).
 */
function setupFrom(cfg = {}, env = process.env) {
  let blockSec = wholeOrNull(cfg?.wait?.blockSec) ?? DEFAULT_BLOCK_SEC;
  const fromEnv = wholeOrNull(env.QUEUE_WAIT_BLOCK_SEC);
  if (fromEnv !== null) blockSec = fromEnv;
  if (/^(off|0|false|no)$/i.test(String(env.QUEUE_WAIT ?? ''))) blockSec = 0;
  blockSec = Math.min(MAX_BLOCK_SEC, blockSec);
  const budgets = [cfg?.gates?.timeoutSec, cfg?.baseGate?.timeoutSec, cfg?.doneCheck?.timeoutSec, 900].map((v) => wholeOrNull(v) ?? 0);
  const hardEnv = wholeOrNull(env.QUEUE_WAIT_HARD_SEC);
  const hardSec = hardEnv && hardEnv > 0 ? hardEnv : Math.max(3600, Math.round(1.5 * Math.max(...budgets)) + 900);
  return { blockSec, hardSec };
}

/** The Bash timeout (ms) to give the call: the budget and 20 s for the start and the end, never over 600000. */
function bashTimeoutMs(blockSec) {
  return Math.min(600_000, (Math.max(0, Number(blockSec) || 0) + 20) * 1000);
}

/** Does this call use the wait mode? `--wait <id>` always does; otherwise not for --health/--help or a terminal. */
function wanted({ command, args = [], isTTY = false, setup }) {
  if (!COMMANDS.includes(command)) return false;
  if (args.includes('--wait')) return true;
  if (args.some((a) => a === '--health' || a === '--help' || a === '-h')) return false;
  if (isTTY) return false;
  return Number(setup?.blockSec) > 0;
}

/** The RUNNING line (one line, the last one the call prints). */
function runningLine({ what, id, startedAt, command, cli, blockSec }) {
  const t = new Date(startedAt);
  const at = Number.isFinite(t.getTime()) ? `${t.toISOString().slice(0, 19).replace('T', ' ')} UTC` : 'at an unknown time';
  return `RUNNING: ${what} (run ${id}), started ${at}. Next: ${cli} ${command} --wait ${id} (Bash timeout ${bashTimeoutMs(blockSec)})`;
}

/** The folder of the run files. */
function runsFolder(dataFolder) {
  return path.join(dataFolder || path.join(os.tmpdir(), 'ravenseat'), 'runs');
}

/** HARD-2: the commands whose run is about a track's branch, so its tip is part of the key. */
const TRACK_COMMANDS = new Set(['receive', 'merge']);

/**
 * HARD-2: the tips of the track branches a receive or merge names (`<branchPrefix><id>` for each positional word that
 * can be a task id), in order; null for a word with no such branch. [] for any other command. Never throws.
 */
function trackTipsOf({ command, args, cwd }) {
  if (!TRACK_COMMANDS.has(command)) return [];
  let prefix = 'queue/';
  try {
    const p = require('./queueConfig.js').config()?.branchPrefix;
    if (typeof p === 'string') prefix = p;
  } catch {
    // error-ignored: no config to read, the default prefix
  }
  return (args ?? [])
    .filter((w) => typeof w === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(w))
    .map((id) => {
      const r = spawnSync('git', ['-C', cwd, 'rev-parse', '--verify', '-q', `refs/heads/${prefix}${id}^{commit}`], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
      return r.status === 0 ? r.stdout.trim() || null : null;
    });
}

/**
 * GL-2b: the flags of receive and merge whose value is only where the caller keeps its files, not what the run does
 * (cli/merge/receive.mjs receiveIntake, cli/merge/mergeChecks.mjs, cli/merge.mjs merge --batch). --done-cwd is a path
 * too but changes where the checks run, so it stays in the key.
 */
const PLACE_FLAGS = new Set(['--scratchpad']);

/**
 * GL-2: the arguments of a receive or merge as the key sees them: without --scratchpad and its value, so `receive A`
 * (the stuck sweep) and `receive A --scratchpad C:\...` (the orchestrator) are one run. Before, the two got two keys,
 * two runs started, and the second waited in the receive gate queue on the first (12.12, HOOK-READ-1 and OQ-LINE-REC).
 * GL-2b: only the values of PLACE_FLAGS go; every other argument stays, a slash in it or not (GL-2 dropped every word
 * with a slash, so two calls that differed only there shared one run). Other commands: the arguments as they are.
 */
function keyArgs(command, args) {
  const list = Array.isArray(args) ? args : [];
  if (!TRACK_COMMANDS.has(command)) return list;
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const a = String(list[i]);
    if (PLACE_FLAGS.has(a)) {
      if (list[i + 1] != null && !String(list[i + 1]).startsWith('--')) i++;
      continue;
    }
    if ([...PLACE_FLAGS].some((f) => a.startsWith(`${f}=`))) continue;
    out.push(list[i]);
  }
  return out;
}

/**
 * The key of a run: the same command, arguments, folder and commit is the same run. HARD-2: for receive and merge the
 * tips of the named track branches count too, so a second `receive <id>` after the track committed again starts a run
 * on the new tip instead of attaching to the run on the old one (the main HEAD alone did not move). `trackTips`: the
 * tips when the caller has them (the tests: [] or a list); otherwise read with git (trackTipsOf). GL-2: receive and
 * merge key on keyArgs (the task id and the flags that change the run, never the scratchpad).
 */
function runKey({ command, args, cwd, sha, trackTips }) {
  const folder = process.platform === 'win32' ? path.resolve(cwd).toLowerCase() : path.resolve(cwd);
  const keyed = keyArgs(command, args);
  const tips = trackTips ?? trackTipsOf({ command, args: keyed, cwd });
  // Commands without a track branch keep the key they always had.
  const parts = tips.length ? [command, keyed, folder, sha ?? null, tips] : [command, keyed, folder, sha ?? null];
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

const files = (folder, id) => ({
  meta: path.join(folder, `${id}.json`),
  out: path.join(folder, `${id}.out`),
  err: path.join(folder, `${id}.err`),
  done: path.join(folder, `${id}.done.json`),
  pid: path.join(folder, `${id}.pid`),
  shown: path.join(folder, `${id}.shown.json`),
  wait: path.join(folder, `${id}.wait`),
});

/** MERGE-REUSE-1: the file a run's gate-queue waits are credited to (lib/gateQueue.js creditWait, WAIT_CREDIT_ENV). */
const creditFileOf = (folder, id) => files(folder, id).wait;

/**
 * MERGE-REUSE-1 (owner 13.12): a run's hard cap in seconds: hardSec plus the time it waited in the gate queue
 * (creditSec), so the cap counts gate time, not time queued for the slot (BATCH-S19's merge was ended at 6300 s after
 * a green gate). The credit counts up to one more hardSec: every wait has its own end (gateQueue.maxWaitMin), and this
 * keeps the cap a cap even for a run that writes a wrong credit. Pure.
 */
function capSec(hardSec, credit) {
  const hard = Number(hardSec) || 0;
  const c = Number(credit);
  return hard + (Number.isFinite(c) && c > 0 ? Math.min(c, hard) : 0);
}

/** The ms left before a run started at startMs reaches its cap (capSec); 0 or less: it is over. Pure. */
function capLeftMs({ startMs, hardSec, creditSec, now = Date.now() }) {
  return startMs + capSec(hardSec, creditSec) * 1000 - now;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Writes JSON through a temporary file and a rename, so a reader never sees half of it. */
function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  try {
    renameWithRetry(tmp, file);
  } catch {
    fs.writeFileSync(file, JSON.stringify(value)); // Windows: a reader holding the file blocks the rename
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * A run's state: { missing } | { done, exit } | { running } | { lost } (the runner is gone without a result: its pid is
 * gone or reused, lib/pidIdentity.js holderAlive, or the run is past its hard cap plus LOST_MARGIN_MS).
 */
function runState(folder, id, { now = Date.now() } = {}) {
  const f = files(folder, id);
  const planted = readJson(f.meta);
  if (!planted) return { missing: true };
  // MERGE-REUSE-1: the cap with the gate-queue wait credited (capSec), so every reader of meta.hardSec (the lost check
  // below, lib/logic/guards.js runHang) counts gate time, as lib/waitRunner.js does.
  const hard = Number(planted.hardSec);
  const meta = hard > 0 && fs.existsSync(f.wait) ? { ...planted, hardSec: capSec(hard, require('./gateQueue.js').creditSec(f.wait)) } : planted;
  const done = readJson(f.done);
  if (done) return { meta, done: true, exit: Number.isInteger(done.exit) ? done.exit : 1, timedOut: done.timedOut === true };
  const pid = Number(readText(f.pid));
  if (pid) {
    if (fs.existsSync(f.done)) return { meta, running: true }; // written just now: the next read has it
    // Past its hard cap and a margin the runner has ended it (waitRunner.js), whatever a reused pid says (LH-4).
    const started = Date.parse(meta.startedAt);
    const hardSec = Number(meta.hardSec);
    if (Number.isFinite(started) && hardSec > 0 && now - started > hardSec * 1000 + LOST_MARGIN_MS) return { meta, lost: true };
    return PI.holderAlive({ pid, started: meta.startedAt }) ? { meta, running: true } : { meta, lost: true };
  }
  return now - Date.parse(meta.startedAt) < STARTING_MS ? { meta, running: true } : { meta, lost: true };
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * Removes finished (or lost) runs older than KEEP_MS. Housekeeping: errors are ignored. GL-2: at most once per
 * SWEEP_EVERY_MS (the marker's mtime), so a start does not read and stat the whole folder each time. True when it swept.
 */
function sweep(folder, { now = Date.now() } = {}) {
  const marker = path.join(folder, SWEEP_MARKER);
  try {
    if (now - fs.statSync(marker).mtimeMs < SWEEP_EVERY_MS) return false;
  } catch {
    // no marker yet: sweep now
  }
  try {
    fs.writeFileSync(marker, '');
    fs.utimesSync(marker, now / 1000, now / 1000);
  } catch {
    // error-ignored: housekeeping; the next start sweeps again
  }
  let names = [];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return false;
  }
  for (const n of names) {
    const m = /^([a-z]+-[a-z0-9]+)\.json$/.exec(n);
    if (!m) continue;
    try {
      if (now - fs.statSync(path.join(folder, n)).mtimeMs < KEEP_MS) continue;
      const s = runState(folder, m[1], { now });
      if (s.running) continue;
      for (const file of Object.values(files(folder, m[1]))) fs.rmSync(file, { force: true });
    } catch {
      // error-ignored: housekeeping
    }
  }
  return true;
}

/**
 * Starts the command in a detached runner, or finds the run already going for the same key.
 * @returns {{ id: string, attached: boolean, meta: object }}
 */
function startOrAttach({ folder, command, args, key, what, childArgv, cwd, hardSec, env = process.env, now = Date.now }) {
  fs.mkdirSync(folder, { recursive: true });
  // THE KEY (LAGRING step 6: one lock implementation): the pointer file key-<key>.run holds the id of the key's last
  // run, and is read and written only under a short lib/queueLock.js lock (key-<key>.lockState). A pointer to a run
  // that is over means the key is free. Nothing removes a pointer, so a fresh one is never lost to a slow remover (the
  // read-then-remove race of the old key-<key>.lock file).
  const QL = require('./queueLock.js');
  const pointer = path.join(folder, `key-${key}.run`);
  const lockDir = path.join(folder, `key-${key}.lockState`);
  const got = QL.acquire(lockDir, { waitMs: 5_000 });
  if (!got.ok) throw new Error('the run lock could not be taken');
  try {
    // A key-<key>.lock from an older version: its run still counts while it runs.
    const legacy = path.join(folder, `key-${key}.lock`);
    for (const held of [readText(pointer), readText(legacy)]) {
      if (!held) continue;
      const s = runState(folder, held);
      if (s.running) return { id: held, attached: true, meta: s.meta };
    }
    fs.rmSync(legacy, { force: true }); // over, or never there: the pointer takes its place
    const id = `${command}-${now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    fs.writeFileSync(pointer, id);
    return startRun({ folder, command, args, key, what, childArgv, cwd, hardSec, env, now, id });
  } finally {
    QL.release(lockDir, got.me);
  }
}

/** Starts the detached runner for a new run (startOrAttach holds the key's lock while this runs). */
function startRun({ folder, command, args, key, what, childArgv, cwd, hardSec, env, now, id }) {
  sweep(folder);
  const f = files(folder, id);
  const meta = { id, command, args, what, cwd, key, startedAt: new Date(now()).toISOString(), hardSec };
  writeJson(f.meta, meta);
  const out = fs.openSync(f.out, 'a');
  const err = fs.openSync(f.err, 'a');
  try {
    // The runner gets '-' where an old version passed the lock file: it has no key file to free (waitRunner.js).
    const runner = spawn(process.execPath, [path.join(__dirname, 'waitRunner.js'), f.done, f.pid, String(hardSec), '-', id, '--', ...childArgv], {
      cwd,
      detached: true, // its own process group (POSIX) / no console (Windows): it outlives this call
      windowsHide: true,
      stdio: ['ignore', out, err],
      // The command it runs never uses the wait mode itself. Hidden windows passed on to everything below it (lib/hideWindows.cjs: windowsHide here does not reach what the run starts).
      // RUN_ENV: the command knows its own run by id (receive leaves it out of the live runs it names; GEMINI-P2-1).
      // WAIT_CREDIT_ENV (MERGE-REUSE-1): the gate queue credits its waits to this run, so the runner's cap counts gate time.
      env: hiddenWindowsEnv({ ...env, QUEUE_WAIT: 'off', [RUN_ENV]: id, [require('./gateQueue.js').WAIT_CREDIT_ENV]: f.wait }),
    });
    runner.unref();
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
  }
  return { id, attached: false, meta };
}

/** Writes the bytes of `file` from `offset` to `stream`; returns the new offset. */
async function pump(file, offset, stream) {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    return offset;
  }
  if (size <= offset) return offset;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - offset);
    const n = fs.readSync(fd, buf, 0, buf.length, offset);
    if (n > 0) await new Promise((resolve) => stream.write(buf.subarray(0, n), () => resolve()));
    return offset + n;
  } finally {
    fs.closeSync(fd);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Shows the run's output from where the earlier calls stopped (or from the start) and waits for at most blockSec.
 * @returns {Promise<{ done: true, exit: number } | { done: false }>}
 */
async function waitFor({ folder, id, blockSec, fromStart = false, stdout = process.stdout, stderr = process.stderr }) {
  const f = files(folder, id);
  const shown = fromStart ? null : readJson(f.shown);
  let at = { out: Number(shown?.out) || 0, err: Number(shown?.err) || 0 };
  const save = () => {
    try {
      const before = readJson(f.shown) ?? {};
      writeJson(f.shown, { out: Math.max(at.out, Number(before.out) || 0), err: Math.max(at.err, Number(before.err) || 0) });
    } catch {
      // error-ignored: the next call shows a part again, nothing is lost
    }
  };
  // Asked again after everything was shown: show the whole output once more (the caller lost it).
  const s0 = runState(folder, id);
  if (s0.done && !fromStart) {
    const size = (p) => {
      try {
        return fs.statSync(p).size;
      } catch {
        return 0;
      }
    };
    if (at.out >= size(f.out) && at.err >= size(f.err)) at = { out: 0, err: 0 };
  }
  const deadline = Date.now() + blockSec * 1000;
  for (;;) {
    at.out = await pump(f.out, at.out, stdout);
    at.err = await pump(f.err, at.err, stderr);
    const s = runState(folder, id);
    if (s.done) {
      at.out = await pump(f.out, at.out, stdout);
      at.err = await pump(f.err, at.err, stderr);
      save();
      return { done: true, exit: s.exit };
    }
    if (s.lost) {
      save();
      const line = `RED: the run ${id} ended without a result (its process is gone, for example after a restart). Run the command again.\n`;
      await new Promise((resolve) => stderr.write(line, () => resolve()));
      return { done: true, exit: 1 };
    }
    if (Date.now() >= deadline) {
      save();
      return { done: false };
    }
    await sleep(Math.min(POLL_MS, Math.max(10, deadline - Date.now())));
  }
}

/** The HEAD commit of a folder, or null. */
function headOf(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

/** The value after a flag, or null. */
function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
}

/**
 * The runner's environment with the process guard's meta (lib/processGuard.js, roadmap 0s): the run's guard registers
 * itself in the data folder; a wait run is never lowered in priority (its gate commands are, by gates.mjs). No data
 * folder or any error: the environment as it is.
 */
function guardEnv(o) {
  try {
    if (!o.dataFolder) return process.env;
    const PG = require('./processGuard.js');
    const cfg = require('./queueConfig.js').config();
    const meta = PG.metaFor(cfg, {
      folder: o.dataFolder,
      kind: 'wait',
      track: process.env[PG.TRACK_ENV] || null,
      // MERGE-REUSE-1: the longest the runner lets it go, its gate-queue wait credited in full (capSec).
      maxMs: o.setup.hardSec > 0 ? capSec(o.setup.hardSec, o.setup.hardSec) * 1000 : null,
      command: `ravenseat ${o.command}`,
    });
    return PG.withMeta(process.env, meta);
  } catch {
    return process.env; // error-ignored: the guard shows, it never stops a run
  }
}

/**
 * The whole call: `--wait <id>`, or start (or attach) and wait. Returns the exit code.
 * @param {{ command: string, args: string[], childArgv: string[], setup: { blockSec: number, hardSec: number },
 *   cwd: string, dataFolder: string|null, cli: string }} o
 */
async function main(o) {
  const folder = runsFolder(o.dataFolder);
  const blockSec = o.setup.blockSec > 0 ? o.setup.blockSec : DEFAULT_BLOCK_SEC;
  const say = (line) => new Promise((resolve) => process.stdout.write(`${line}\n`, () => resolve()));
  const what = `${o.cli} ${o.command}${o.args.length ? ` ${o.args.join(' ')}` : ''}`;
  if (o.args.includes('--wait')) {
    const id = option(o.args, '--wait');
    const s = id && /^[a-z]+-[a-z0-9]+$/.test(id) ? runState(folder, id) : { missing: true };
    if (s.missing) {
      process.stderr.write(`ravenseat: no run ${id ?? '(none given)'} in ${folder}. Use the id the RUNNING line printed.\n`);
      return 2;
    }
    if (s.meta.command !== o.command) {
      process.stderr.write(`ravenseat: run ${id} is a ${s.meta.command} run: wait for it with ${o.cli} ${s.meta.command} --wait ${id}.\n`);
      return 2;
    }
    const r = await waitFor({ folder, id, blockSec });
    if (r.done) return r.exit;
    await say(runningLine({ what: s.meta.what, id, startedAt: s.meta.startedAt, command: o.command, cli: o.cli, blockSec }));
    return RUNNING_EXIT;
  }
  const runCwd = o.command === 'gates' && option(o.args, '--cwd') ? path.resolve(o.cwd, option(o.args, '--cwd')) : o.cwd;
  const key = runKey({ command: o.command, args: o.args, cwd: runCwd, sha: headOf(runCwd) });
  const run = startOrAttach({ folder, command: o.command, args: o.args, key, what, childArgv: o.childArgv, cwd: o.cwd, hardSec: o.setup.hardSec, env: guardEnv(o) });
  if (run.attached)
    await say(
      `ALREADY RUNNING: the same ${run.meta.what} is already running on this commit (run ${run.id}, started ` +
        `${String(run.meta.startedAt).slice(11, 19)} UTC); this call waits for it instead of starting a second one.`,
    );
  const r = await waitFor({ folder, id: run.id, blockSec, fromStart: true });
  if (r.done) return r.exit;
  await say(runningLine({ what: run.meta.what, id: run.id, startedAt: run.meta.startedAt, command: o.command, cli: o.cli, blockSec }));
  return RUNNING_EXIT;
}

module.exports = {
  DEFAULT_BLOCK_SEC,
  MAX_BLOCK_SEC,
  RUNNING_EXIT,
  RUN_ENV,
  creditFileOf,
  capSec,
  capLeftMs,
  COMMANDS,
  setupFrom,
  bashTimeoutMs,
  wanted,
  runningLine,
  runsFolder,
  KEEP_MS,
  SWEEP_EVERY_MS,
  keyArgs,
  runKey,
  runState,
  sweep,
  startOrAttach,
  waitFor,
  main,
};
