// =============================================================
// lib/waitMode.js: one wait mode for long calls (`ravenseat gates`, `ravenseat receive`, `ravenseat merge`).
//
// Why: Claude Code's Bash tool stops a call after 120 s by default (600 s at most). A gate run can take up to about 900 s
// (and wait in the gate queue first), so agents moved these calls to the background, and every completion notification
// cost one more turn with the whole context. A wait over 300 s also misses the 5 minute prompt cache.
//
// What it does: the command runs in a detached runner (lib/waitRunner.js) with its output in files under
// <dataFolder>/runs/. The call shows that output as it comes and blocks for at most 280 s (fixed since SETTINGS-CUT-B;
// QUEUE_WAIT_BLOCK_SEC still changes it; under the cache's 300 s). Done by then: it ends with the command's own output and exit code, as before. Not done: it prints ONE line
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
//     (a person at a terminal waits as before). `--wait <id>` always works. `merge X --wait` and `receive X --wait`, with
//     no run id, start or join the run for X (CLI-FRICTION-2, bareWait).
//   - TOKEN-3: `--until-done` (with `--wait <id>` or on the first call) is the form for Bash `run_in_background`: it
//     waits past blockSec until the run ends and prints its result once (one notification, not a restart every 280 s).
//     It still ends early, never green (exit 75): when the run printed nothing for wait.stallSec (a stall), or on an
//     interrupt; the same command resumes the same run by id (the shown offsets are saved as it goes). The RUNNING line
//     names this form when the client's prompt cache lasts longer than 5 min (wait.cacheTtlSec; default 1 h, 5 min with
//     an API key, a gateway, Bedrock, Vertex or Foundry, where the 280 s cadence stays cheaper than one cold cache write).
//     "Until the run ends or needs a decision" has no decision detection of its own, on purpose: a command that needs a
//     decision (receive or merge asking the owner, a red gate, a refusal) prints it and ENDS its run with its exit code,
//     so the wait ends with it and shows that output. A run that sits waiting on input it never gets prints nothing, so
//     the stall (wait.stallSec, 30 min) ends the wait. Reading the output for "decision" words would guess, and a wrong
//     guess ends a good run's wait early.
//   - RUN-STOP-1: `ravenseat run stop <run-id>` (cli/runStop.mjs, stopRun) ends a run's whole tree (a reused pid never)
//     and writes its done file with exit "stopped", which frees its key. A new `receive <id>` (or `gates` in a track
//     worktree) whose tip moved since a live run of the same call stops that run first (staleRuns, the STOPPED line).
//   - HEAVY-WAIT-SLICES-1: `ravenseat heavy` uses it too, only for a call from a track (a linked worktree): the
//     orchestrator runs heavy in the background from the main tree and needs the result in one go. Every heavy call
//     starts its own run (uncommitted edits do not move HEAD, so no key can say "the same content"); only `--wait <id>`
//     joins one. A call from a track blocks for TRACK_BLOCK_SEC, and its cache TTL is the subagents' (cacheTtlFrom).
//   - PL-FINDING-349: `ravenseat test` from a track waits the same way (OWN_RUNS): it runs heavy below itself. This file
//     reads the folder for it (wanted, testSetup), since ravenseat.mjs asks git only for gates and heavy.
//   - AGY-WAIT-FOREGROUND-1: a host that ends all a command started when the command ends (endsWithCommand) would end the
//     detached run with the RUNNING call. There a call waits until the run is over: no block budget, no RUNNING line
//     and no stall limit (the hard cap ends a hang). A call that is cut off says how to join the run again, exit 75.
//     A builder of another client there keeps the block budget and the RUNNING line (waitsToEnd).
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
const { orNull } = require('./smallHelpers.js');

/** The default block budget: under the 5 minute prompt cache, with room for the call's own start and end. */
const DEFAULT_BLOCK_SEC = 280;
/**
 * HEAVY-WAIT-SLICES-1: the block budget of a call from a track. Claude Code moves a foreground command to the background
 * after 180 s, also with a longer timeout (213 times on 22.12); the track then ended its turn on the notification and its
 * 5 min cache expired. 170 s ends before that, with room for the call's own start and end.
 */
const TRACK_BLOCK_SEC = 170;
/** The highest block budget: the Bash tool's maximum timeout is 600 s. */
const MAX_BLOCK_SEC = 590;
/**
 * The code main returns with RUNNING (EX_TEMPFAIL). Since QUEUE_WAIT_EXIT75 the command itself exits 0 with the RUNNING
 * and Next lines (ravenseat.mjs maps it); 75 reaches the shell only with QUEUE_WAIT_EXIT75=1 or a STALLED wait.
 */
const RUNNING_EXIT = 75;
/** The commands that use the wait mode. */
const COMMANDS = Object.freeze(['gates', 'receive', 'merge', 'heavy', 'test']);
/** Those that wait in steps only from a track, and whose every call starts a run of its own (no key, startOwn). */
const OWN_RUNS = Object.freeze(['heavy', 'test']);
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
/**
 * HEAVY-WAIT-SLICES-1: set by ravenseat.mjs for all that a command it runs starts. A `ravenseat heavy` below one (a done
 * command, a gate) then waits until it is done: its caller reads the exit code as the result, and RUNNING exits 0. Not a
 * QUEUE_* name, so the scrubbed environment of track code (lib/gateEnv.js) keeps it.
 */
const INSIDE_ENV = 'RAVENSEAT_INSIDE';
/** A run whose runner has not written its pid yet counts as starting for this long. */
const STARTING_MS = 30_000;
/**
 * A run older than its hard cap plus this is lost, whatever its pid says: the runner ends it at the cap, so a live pid
 * past that is a reused one (LH-4).
 */
const LOST_MARGIN_MS = 10 * 60 * 1000;
/** TOKEN-3: the flag of the backgrounded wait (waits until the run ends). Never passed on to the command itself. */
const UNTIL_DONE = '--until-done';
/** TOKEN-3: a backgrounded wait ends (exit 75, STALLED) when the run printed nothing for this long. 0 = never. */
const DEFAULT_STALL_SEC = 1800;
/** TOKEN-3: the signals that end a backgrounded wait not done (the run goes on; the same command resumes it). */
const SIGNALS = Object.freeze(['SIGINT', 'SIGTERM', 'SIGHUP']);
/** TOKEN-3: the prompt cache TTL of a subscription session (1 h) and of the others (5 min, SHORT_CACHE_ENV). */
const LONG_CACHE_TTL_SEC = 3600;
const SHORT_CACHE_TTL_SEC = 300;
/** Claude Code's variables for a client that does not run on a plan's sign-in. */
const SHORT_CACHE_ENV = Object.freeze(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']);

/** Does the address lead to Anthropic itself? One that cannot be read does not. */
function isAnthropicUrl(value) {
  const text = String(value).trim();
  try {
    const { hostname } = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return /(?:^|\.)anthropic\.com\.?$/i.test(hostname);
  } catch {
    return false;
  }
}
/** RUN-STOP-1: the exit a stopped run's done file holds (stopRun), shown as such by `status --runs` and the RUN line. */
const STOPPED = 'stopped';
/** RUN-STOP-1: how long stopRun waits for the stopped runner's pid to be gone. */
const STOP_GONE_MS = 5000;

/** Why nothing detached is started on such a host (endsWithCommand), for the pulse's and the automatic receive's lines. */
const NOT_DETACHED = 'this host ends a run when the command that started it ends';

/**
 * AGY-WAIT-FOREGROUND-1: does the orchestrator's host end all a command started when the command ends, a detached process
 * too (its adapter's runsEndWithCommand)? No answer reads as no: the wait mode then works as on every other host.
 * @param {string|null} [dataFolder] where the host is recorded (default: this project's data folder)
 */
function endsWithCommand(dataFolder = null) {
  try {
    return require('./hostSession.js').hostClient(dataFolder ? { folder: dataFolder } : undefined)?.runsEndWithCommand === true;
  } catch {
    return false; // error-ignored: an adapter that cannot be loaded says nothing about its host
  }
}

/**
 * Does this call wait until its run is over? On such a host, yes, except a call from a builder of a client that leaves its
 * runs alone: that builder's own tool has a time limit, so it keeps the block budget and the RUNNING line. The builder is
 * known by its task: RAVENSEAT_TASK_ID (a launched one), else the branch of the linked worktree the call stands in (one
 * started by hand). No task, or one that cannot be read: the call waits, since a RUNNING line could name a dead run.
 * @param {{ dataFolder?: string|null, cwd?: string|null, env?: object }} o
 * @param {{ queueOf?: (folder: string) => any }} [io] queueOf: the queue's read, for a test
 */
function waitsToEnd({ dataFolder = null, cwd = null, env = process.env } = {}, { queueOf = require('./hookQueueRead.js').queueOf } = {}) {
  if (!endsWithCommand(dataFolder)) return false;
  try {
    const { gitTree, samePath } = require('./projectRoot.js');
    const tree = cwd ? gitTree(cwd) : null;
    const linked = tree !== null && !(tree.main && samePath(tree.top, tree.main));
    const queue = queueOf(dataFolder ?? require('./queueConfig.js').dataFolder());
    const task = require('./compactRestore.js').trackTaskFor(queue, { branch: linked ? require('./gitHead.js').headBranch(tree.top, env) : null, env });
    const client = require('./logic/attempt.js').current(task)?.client ?? require('./taskFields.js').clientOf(task);
    return !client || require('./clients/index.js').clientFor(client).runsEndWithCommand === true;
  } catch {
    return true; // error-ignored: not known to be another client's builder, so the call waits
  }
}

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
 * `mainTree`: for a call from a track, its project's main tree (mainTreeOf): the shorter budget and the subagents' TTL.
 */
function setupFrom(cfg = {}, env = process.env, { mainTree = null, readSettings } = {}) {
  // SETTINGS-CUT-B: wait.blockSec is retired; the env hatches below stay.
  let blockSec = mainTree ? TRACK_BLOCK_SEC : DEFAULT_BLOCK_SEC;
  const fromEnv = wholeOrNull(env.QUEUE_WAIT_BLOCK_SEC);
  if (fromEnv !== null) blockSec = fromEnv;
  if (/^(off|0|false|no)$/i.test(String(env.QUEUE_WAIT ?? ''))) blockSec = 0;
  blockSec = Math.min(MAX_BLOCK_SEC, blockSec);
  const budgets = [cfg?.gates?.timeoutSec, cfg?.baseGate?.timeoutSec, cfg?.doneCheck?.timeoutSec, 900].map((v) => wholeOrNull(v) ?? 0);
  const hardEnv = wholeOrNull(env.QUEUE_WAIT_HARD_SEC);
  const hardSec = hardEnv && hardEnv > 0 ? hardEnv : Math.max(3600, Math.round(1.5 * Math.max(...budgets)) + 900);
  const stallSec = wholeOrNull(env.QUEUE_WAIT_STALL_SEC) ?? wholeOrNull(cfg?.wait?.stallSec) ?? DEFAULT_STALL_SEC;
  return { blockSec, hardSec, stallSec, cacheTtlSec: cacheTtlFrom(cfg, env, { mainTree, readSettings }) };
}

/**
 * TOKEN-3: the prompt cache TTL (s) the session gets. A setting wins (QUEUE_CACHE_TTL_SEC, then wait.cacheTtlSec: the
 * only way to say "subscription in overage" or "Console sign-in", which no environment shows). Otherwise 5 min when the
 * client bills through an API key, a token, a gateway, Bedrock, Vertex or Foundry (SHORT_CACHE_ENV, ANTHROPIC_BASE_URL;
 * their values are never printed), else 1 h (a subscription writes 1 h: 1,154 of 1,154 rounds
 * measured 10.12, CACHE-TTL-AGENT). HEAVY-WAIT-SLICES-1: a call from a track (`mainTree`) runs in a subagent, whose
 * cache is 5 min when Claude Code's subagentPromptCacheTtl is 5m; settings that cannot be read change nothing. The
 * settings are read from the main tree: .claude/settings.json is often not in git, so a worktree lacks it.
 */
function cacheTtlFrom(cfg = {}, env = process.env, { mainTree = null, readSettings = (root, e) => require('./settingsAdvise.js').readClaudeSettings(root, e) } = {}) {
  const set = wholeOrNull(env.QUEUE_CACHE_TTL_SEC) ?? wholeOrNull(cfg?.wait?.cacheTtlSec);
  if (set !== null && set > 0) return set;
  const on = (v) => v != null && String(v).trim() !== '' && !/^(0|false|no|off)$/i.test(String(v).trim());
  if (SHORT_CACHE_ENV.some((name) => on(env[name])) || (on(env.ANTHROPIC_BASE_URL) && !isAnthropicUrl(env.ANTHROPIC_BASE_URL))) return SHORT_CACHE_TTL_SEC;
  if (mainTree) {
    try {
      if (String(readSettings(mainTree, env)?.values?.subagentPromptCacheTtl ?? '').trim().toLowerCase() === '5m') return SHORT_CACHE_TTL_SEC;
    } catch {
      // error-ignored: settings that cannot be read leave the default below
    }
  }
  return LONG_CACHE_TTL_SEC;
}

/**
 * TOKEN-3: does a backgrounded wait until the end pay off? Only when the cache outlives 5 min: with a 5 min cache one
 * long wait costs a cold write of the whole context (about 12 warm rounds), so the 280 s cadence stays. Pure.
 */
function backgroundPays(setup) {
  const ttl = Number(setup?.cacheTtlSec);
  return (Number.isFinite(ttl) && ttl > 0 ? ttl : LONG_CACHE_TTL_SEC) > SHORT_CACHE_TTL_SEC;
}

/** The Bash timeout (ms) to give the call: the budget and 20 s for the start and the end, never over 600000. */
function bashTimeoutMs(blockSec) {
  return Math.min(600_000, (Math.max(0, Number(blockSec) || 0) + 20) * 1000);
}

/** The words that are the call's own: those before `--` (after it they belong to the command heavy runs). */
function ownWords(args = []) {
  const at = args.indexOf('--');
  return at < 0 ? args : args.slice(0, at);
}

/** Is this process below another ravenseat command, a wait-mode run or a gate run (INSIDE_ENV)? */
function insideRun(env = process.env) {
  return [INSIDE_ENV, RUN_ENV, require('./gateQueue.js').PARENT_ENV].some((k) => Boolean(env?.[k]));
}

/**
 * Does this call use the wait mode? `--wait <id>` always does; otherwise not for --health/--help or a terminal, and
 * heavy only from a track (`track`), not inside another run, and with a command to run; test the same, with the track
 * read from `cwd`.
 */
function wanted({ command, args: all = [], isTTY = false, setup, track = false, inside = false, cwd = process.cwd() }) {
  if (!COMMANDS.includes(command)) return false;
  const args = ownWords(all);
  // TOKEN-3: --until-done always waits too (the flag is stripped before the command runs, so it never reaches it).
  if (args.includes('--wait') || args.includes(UNTIL_DONE)) return true;
  if (args.some((a) => a === '--health' || a === '--help' || a === '-h')) return false;
  if (isTTY) return false;
  if (command === 'heavy' && (!track || inside || args.length === all.length)) return false;
  if (!(Number(setup?.blockSec) > 0)) return false;
  return command !== 'test' || (!inside && args.length > 0 && (track || linkedWorktree(cwd)));
}

/**
 * PL-FINDING-349: the setup of a `test` call from a track: the track's step and the subagents' cache TTL. ravenseat.mjs
 * gives it the main session's. Any other call keeps the one it has.
 */
function testSetup({ command, cwd, setup }, env = process.env) {
  const mainTree = command === 'test' ? mainTreeOf(cwd) : null;
  if (!mainTree) return setup;
  let cfg = {};
  try {
    cfg = require('./queueConfig.js').config();
  } catch {
    // error-ignored: no config to read, the defaults
  }
  return setupFrom(cfg, env, { mainTree });
}

/**
 * The RUNNING line (one line, the last one the call prints). TOKEN-3: with `background` (backgroundPays) it first names
 * the backgrounded form, `--wait <id> --until-done` with Bash run_in_background (one notification when the run ends);
 * the foreground `Next:` command stays last and unchanged, so every reader of the line still finds it.
 */
function runningLine({ what, id, startedAt, command, cli, blockSec, background = false }) {
  const t = new Date(startedAt);
  const at = Number.isFinite(t.getTime()) ? `${t.toISOString().slice(0, 19).replace('T', ' ')} UTC` : 'at an unknown time';
  const bg = background
    ? ` In the background: ${cli} ${command} --wait ${id} ${UNTIL_DONE} (Bash run_in_background, no timeout; one notification when the run ends).`
    : '';
  return `RUNNING: ${what} (run ${id}), started ${at}.${bg} Next: ${cli} ${command} --wait ${id} (Bash timeout ${bashTimeoutMs(blockSec)})`;
}

/** TOKEN-3: the STALLED line of a backgrounded wait whose run printed nothing for stallSec (then the RUNNING line). */
function stalledLine({ what, id, stallSec }) {
  const min = Math.max(1, Math.round((Number(stallSec) || 0) / 60));
  return `STALLED: ${what} (run ${id}) printed nothing for ${min} min; it may queue for a gate slot or hang (the hard cap ends a hang). Not green.`;
}

/** The last line of a call cut off on a host where endsWithCommand: the run may have ended with it, or can be joined. */
function cutOffLine({ what, id, command, cli }) {
  return `CUT OFF: ${what} (run ${id}) has no result yet. Not green. Next: ${cli} ${command} --wait ${id} (joins the run; if it ended with this call, that says so, and then run the first command again)`;
}

/**
 * The folder of the run files. Without a data folder: the temp folder, per user on POSIX (`ravenseat.<uid>`), since
 * /tmp is shared there and stopRun and staleRuns act on what the run files say (KS-S26, review security#2 L3). A dot,
 * not a hyphen: the test temp sweep (TSTL-7) takes hyphenated product-prefix names and must never take this live folder.
 */
function runsFolder(dataFolder, { uid = typeof process.getuid === 'function' ? process.getuid() : null } = {}) {
  if (dataFolder) return path.join(dataFolder, 'runs');
  return path.join(os.tmpdir(), Number.isInteger(uid) ? `ravenseat.${uid}` : 'ravenseat', 'runs');
}

/**
 * POSIX: is the run's meta file owned by this user? A file another user planted in a shared folder is never acted on
 * (no stop, no stale stop). True on Windows (no uid) and when the file cannot be read (runState decides then).
 */
function ownRunFile(file, { uid = typeof process.getuid === 'function' ? process.getuid() : null, stat = fs.statSync } = {}) {
  if (!Number.isInteger(uid)) return true;
  try {
    return stat(file).uid === uid;
  } catch {
    return true;
  }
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
 * a green gate). The credit counts up to one more hardSec: a gate run's wait has its own end (gateQueue.maxWaitMin) but a
 * heavy run's has none, and this keeps the cap a cap even for a run that writes a wrong credit. Pure.
 */
function capSec(hardSec, credit) {
  const hard = Number(hardSec) || 0;
  const c = Number(credit);
  return hard + (Number.isFinite(c) && c > 0 ? Math.min(c, hard) : 0);
}

/** The ms left before a run started at startMs reaches its cap (capSec), slept time not counted; 0 or less: it is over. Pure. */
function capLeftMs({ startMs, hardSec, creditSec, sleptMs = 0, now = Date.now() }) {
  return startMs + capSec(hardSec, creditSec) * 1000 + sleptMs - now;
}

/** A timer this late stood still (lib/sleepGap.js BEAT_GAP_MS): the machine may have slept, and its log can lag the wake. */
const LATE_MS = 5 * 60_000;
/** After a late timer: how long the wake's record may take before the time counts as time awake. */
const WAKE_GRACE_MS = 90_000;

/**
 * How long the machine is proven to have slept in from..to, in ms (lib/sleepGap.js), for the runs folder `folder`. `look`:
 * the system's record is read first, since nobody else may have done so right after a wake. Nothing readable: 0, so all of
 * the time counts.
 */
function sleptMs(folder, from, to, { look = true } = {}) {
  const data = path.dirname(folder);
  try {
    if (look) require('./stuckPiggyback.js').noteSleep({ folder: data, cfg: require('./queueConfig.js').config(), say: false });
  } catch {
    // error-ignored: no new look, the stretches already proven still count
  }
  try {
    return require('./sleepGap.js').sleptIn(require('./stuckSweep.js').readMemory(data), from, to);
  } catch {
    return 0; // error-ignored: no record to read, so nothing is taken off
  }
}

const readJson = (file) => orNull(() => JSON.parse(fs.readFileSync(file, 'utf8'))); // node-safety-ok: a file with a BOM reads as null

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
 * gone or reused, lib/pidIdentity.js holderAlive, or the run is past its hard cap plus LOST_MARGIN_MS). The time the
 * machine is proven to have slept (`slept`, sleptMs) is added to meta.hardSec of a run past its cap. `pastCap`: lost by the
 * cap alone, its pid answers.
 */
function runState(folder, id, { now = Date.now(), alive = PI.holderAlive, slept = sleptMs } = {}) {
  const f = files(folder, id);
  const planted = readJson(f.meta);
  if (!planted) return { missing: true };
  // MERGE-REUSE-1: the cap with the gate-queue wait credited (capSec), so every reader of meta.hardSec (the lost check
  // below, lib/logic/guards.js runHang) counts gate time, as lib/waitRunner.js does.
  const hard = Number(planted.hardSec);
  let meta = hard > 0 && fs.existsSync(f.wait) ? { ...planted, hardSec: capSec(hard, require('./gateQueue.js').creditSec(f.wait)) } : planted;
  const done = readJson(f.done);
  const started = Date.parse(meta.startedAt);
  const dated = Number.isFinite(started);
  const capped = meta;
  /** Past the cap by more than `margin` ms, with the proven sleep taken off. Read only past the cap: this runs at every poll. */
  const over = (margin, look) => {
    const past = (m) => dated && Number(m.hardSec) > 0 && now - started > m.hardSec * 1000 + margin;
    if (!past(meta)) return false;
    meta = { ...capped, hardSec: Number(capped.hardSec) + slept(folder, started, now, { look }) / 1000 };
    return past(meta);
  };
  if (!done) over(0, false);
  // RUN-STOP-1: a run stopped by `ravenseat run stop` (or by a receive on a moved tip) has exit "stopped" and a reason.
  if (done && done.exit === STOPPED) return { meta, done: true, exit: STOPPED, stopped: true, reason: done.reason ?? null, timedOut: false };
  if (done) return { meta, done: true, exit: Number.isInteger(done.exit) ? done.exit : 1, timedOut: done.timedOut === true };
  const pid = Number(readText(f.pid));
  if (pid) {
    if (fs.existsSync(f.done)) return { meta, running: true }; // written just now: the next read has it
    // Past its hard cap and a margin the runner has ended it (waitRunner.js), whatever a reused pid says (LH-4).
    // Right after a wake nobody may have noted the sleep yet, so a pid that answers gets one look at the system's record.
    const live = alive({ pid, started: meta.startedAt });
    if (over(LOST_MARGIN_MS, live)) return live ? { meta, lost: true, pastCap: true } : { meta, lost: true };
    if (live) return { meta, running: true };
    // AUD-B2-2 (3): the runner may have written its result and ended while alive() looked: the next read has it.
    return fs.existsSync(f.done) ? { meta, running: true } : { meta, lost: true };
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

// ---- RUN-STOP-1: stop a run by its id (`ravenseat run stop <run-id>`, cli/runStop.mjs) --------------------------------

/** The run ids in a runs folder (from their meta files), sorted. [] when there is no folder. */
function runIds(folder) {
  try {
    return fs
      .readdirSync(folder)
      .map((n) => /^([a-z]+-[a-z0-9]+)\.json$/.exec(n)?.[1])
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

/** The running runs of a folder: [{ id, what, meta }], oldest first. `alive` as in runState (tests pass their own). */
function liveRuns(folder, { now = Date.now(), alive = PI.holderAlive } = {}) {
  const out = [];
  for (const id of runIds(folder)) {
    const s = runState(folder, id, { now, alive });
    if (s.running) out.push({ id, what: s.meta?.what ?? id, meta: s.meta });
  }
  return out.sort((x, y) => String(x.meta?.startedAt ?? '').localeCompare(String(y.meta?.startedAt ?? '')));
}

/** The pids below `rootPid` in a process list [{ pid, ppid }] (children, their children, ...). Pure. */
function descendantsOf(rootPid, list) {
  const kids = new Map();
  for (const p of list ?? []) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  const out = [];
  const seen = new Set([rootPid]);
  const todo = [rootPid];
  while (todo.length) {
    for (const c of kids.get(todo.shift()) ?? []) {
      if (seen.has(c)) continue;
      seen.add(c);
      out.push(c);
      todo.push(c);
    }
  }
  return out;
}

/** POSIX: every process as { pid, ppid } (ps, read only). [] when ps cannot run. */
function psList() {
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (r.status !== 0) return [];
  return String(r.stdout ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter(([pid, ppid]) => pid > 0 && Number.isInteger(ppid))
    .map(([pid, ppid]) => ({ pid, ppid }));
}

/**
 * Ends a runner and its whole process tree. Windows: taskkill /T /F /PID (lib/treeRun.js killTree, with its time limit).
 * POSIX: the runner and the guard below it each lead their own process group (both are started detached), so the tree
 * is read first (ps) and every pid in it, and its group, gets SIGKILL. Only this tree, never a process by name.
 * `stillOurs()` (stopRun passes the pid identity check) is asked last, after the ps read and right before the first
 * signal or taskkill, so the gap in which a freed pid could be handed to another process is as short as it can be made
 * without a process handle (KS-S26, review security#2 L2). False from it: nothing is signalled, and false is returned.
 */
function killRunTree(pid, { platform = process.platform, killTree = require('./treeRun.js').killTree, list = psList, signal = (p, s) => process.kill(p, s), stillOurs = null } = {}) {
  const ours = () => typeof stillOurs !== 'function' || stillOurs() === true;
  if (platform === 'win32') {
    if (!ours()) return false;
    killTree(pid, 'win32');
    return true;
  }
  const tree = [pid, ...descendantsOf(pid, list())];
  if (!ours()) return false;
  for (const p of tree) {
    for (const target of [-p, p]) {
      try {
        signal(target, 'SIGKILL');
      } catch {
        // already gone, or not a group leader
      }
    }
  }
  return true;
}

/**
 * Whose is a run's pid now? 'gone', 'reused' (it started later than the run), 'unsure' (a start time cannot be read) or
 * 'ours'.
 */
function whoHas(holder, { alive, startTimeOf }) {
  if (!alive(holder)) return 'gone';
  const began = Date.parse(holder.started);
  const own = startTimeOf(holder.pid);
  // It can have ended while its start time was read.
  if (!Number.isFinite(began) || !Number.isFinite(own)) return alive(holder) ? 'unsure' : 'gone';
  return own > began + PI.BOOT_SLACK_MS ? 'reused' : 'ours';
}

const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));

/**
 * Stops a run: ends the runner's whole tree (killRunTree) when lib/pidIdentity.js says the recorded pid is still that
 * runner, then writes its done file { exit: "stopped", reason }, which frees the run's key (a new call with the same key
 * starts at once) and lets every `--wait` on it return with the STOPPED line. The gate slot and the evidence lock the
 * run's processes held are freed by their own pid rule (lib/gateQueue.js staleReason: "the process is gone") once the
 * tree is gone. A reused pid is never killed: the run is lost, and only its done file is written.
 * `alive` reads a start time on Linux only, so right before the kill the pid's own start time is asked too (`startTimeOf`,
 * a spawned call on Windows and macOS, as merge --batch-stop does). One that cannot be read stops nothing: `unsure`.
 * @returns {{ unknown: true } | { already: 'finished'|'stopped'|'lost', exit?: unknown } | { starting: true }
 *   | { stopped: true, pid: number, meta: object } | { survived: true, unsure?: true, pid: number, meta: object }}
 */
function stopRun({ folder, id, reason = null, now = Date.now(), alive = PI.holderAlive, startTimeOf = PI.osStartMs, kill = killRunTree, goneMs = STOP_GONE_MS, uid = typeof process.getuid === 'function' ? process.getuid() : null }) {
  if (!/^[a-z]+-[a-z0-9]+$/.test(String(id ?? ''))) return { unknown: true };
  const s = runState(folder, id, { now, alive });
  if (s.missing) return { unknown: true };
  // POSIX: a run file another user owns is never acted on (security#2 L3); it reads as no such run.
  if (!ownRunFile(files(folder, id).meta, { uid })) return { unknown: true };
  if (s.done) return { already: s.stopped ? 'stopped' : 'finished', exit: s.exit, meta: s.meta };
  if (s.lost) return { already: 'lost', meta: s.meta };
  const f = files(folder, id);
  const pid = Number(readText(f.pid));
  if (!pid) return { starting: true, meta: s.meta };
  const holder = { pid, started: s.meta.startedAt };
  // Asked once more right before the kill: a pid handed to another process is never killed.
  if (!alive(holder)) return { already: 'lost', meta: s.meta };
  // And once more inside the kill, after its process list read and before the first signal (security#2 L2).
  let who = null; // the last answer: 'ours', 'gone', 'reused' or 'unsure'
  const stillOurs = () => (who = whoHas(holder, { alive, startTimeOf })) === 'ours';
  if (kill(pid, { stillOurs }) === false) {
    if (who === 'unsure') return { survived: true, unsure: true, pid, meta: s.meta };
    if (who !== 'reused') return { already: 'lost', meta: s.meta };
    if (readJson(f.done)) return { already: 'finished', exit: runState(folder, id, { now, alive }).exit, meta: s.meta };
    // runState reads a living pid as the runner where it knows no start time, so the done file says that the run is over.
    writeJson(f.done, { exit: STOPPED, reason: 'its process was gone; its pid belongs to another program', endedAt: new Date().toISOString() });
    return { already: 'lost', meta: s.meta };
  }
  const until = Date.now() + Math.max(0, goneMs);
  while (alive(holder) && Date.now() < until) pauseSync(50);
  // The runner wrote its own result just before the kill: that result stays.
  if (readJson(f.done)) return { already: 'finished', exit: runState(folder, id, { now, alive }).exit, meta: s.meta };
  // AUD-B2-2 (8b): the runner outlived the kill: no done file (the run is not shown stopped and its key stays held while
  // its tree may still run); the caller says so.
  if (alive(holder)) return { survived: true, pid, meta: s.meta };
  writeJson(f.done, { exit: STOPPED, reason: reason ? String(reason) : null, stoppedPid: pid, endedAt: new Date().toISOString() });
  return { stopped: true, pid, meta: s.meta };
}

/**
 * RUN-STOP-1: the live runs a new `receive` or `gates` call supersedes: the same command, the same arguments (keyArgs)
 * from the same folder, whose recorded tip (receive: the track tips; gates in a track worktree: the HEAD it gates)
 * differs from the one this call gates. A run from before RUN-STOP-1 (no recorded tip) is never superseded. A tip the
 * call could not read (null) supersedes nothing. [{ id, meta, old, now }] (old and now as text, for the line).
 */
function staleRuns({ folder, command, args, keyCwd, tips = [], sha = null, linked = false, now = Date.now(), alive = PI.holderAlive }) {
  if (command !== 'receive' && command !== 'gates') return [];
  const want = JSON.stringify(keyArgs(command, args));
  const sameFolder = (a, b) => {
    if (!a || !b) return false;
    const n = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    return n(a) === n(b);
  };
  const tipText = (list) => (list ?? []).map((t) => (t ? String(t).slice(0, 12) : '?')).join(',');
  const out = [];
  for (const r of liveRuns(folder, { now, alive })) {
    const m = r.meta ?? {};
    if (!ownRunFile(files(folder, r.id).meta)) continue; // another user's run file is never stopped (security#2 L3)
    if (m.command !== command || JSON.stringify(keyArgs(command, m.args)) !== want || !sameFolder(m.keyCwd, keyCwd)) continue;
    if (command === 'receive') {
      if (!Array.isArray(m.tips) || !m.tips.length || !tips.length || tips.some((t) => !t)) continue;
      if (JSON.stringify(m.tips) === JSON.stringify(tips)) continue;
      out.push({ id: r.id, meta: m, old: tipText(m.tips), now: tipText(tips) });
    } else {
      if (!linked || !m.linked || !m.sha || !sha || m.sha === sha) continue;
      out.push({ id: r.id, meta: m, old: tipText([m.sha]), now: tipText([sha]) });
    }
  }
  return out;
}

/** The STOPPED line of a superseded run (staleRuns, then stopRun). */
function staleLine(x) {
  return `STOPPED stale run ${x.id} (gated ${x.old}, tip is now ${x.now})`;
}

/**
 * general-RV2 (review AUD-B2-2 security#1 L1): the line a stopRun result `{ survived }` gets (the runner outlived the
 * kill: no done file, its key stays held), or null for every other result. The callers print it, so a survivor is said.
 * `unsure`: nothing was sent to that pid, and the line never asks anyone to end it, since it can be another program's.
 */
function survivedLine(r, id) {
  if (!r?.survived) return null;
  if (r.unsure) return `NOT STOPPED: run ${id}: the start time of pid ${r.pid} could not be read, so it is not sure that it still is the run. Nothing was ended; its key stays held. Run the stop again.`;
  return `NOT STOPPED: run ${id} (pid ${r.pid}) outlived the stop; its key stays held until it ends. Stop pid ${r.pid} yourself if it hangs.`;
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
function startOrAttach({ folder, command, args, key, what, childArgv, cwd, hardSec, env = process.env, now = Date.now, extra = {} }) {
  fs.mkdirSync(folder, { recursive: true });
  // THE KEY (LAGRING step 6: one lock implementation): the pointer file key-<key>.run holds the id of the key's last
  // run, and is read and written only under a short lib/queueLock.js lock (key-<key>.lockState). A pointer to a run
  // that is over means the key is free. Only cli/cleanupSweep.mjs (run-keys) removes a pointer, and only one older than
  // KEEP_MS whose run is over, checked again under this same key lock, so a fresh one is never lost to a slow remover
  // (the read-then-remove race of the old key-<key>.lock file).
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
    return startRun({ folder, command, args, key, what, childArgv, cwd, hardSec, env, now, id, extra });
  } finally {
    QL.release(lockDir, got.me);
  }
}

/** How much of a heavy command is recorded and shown. */
const SHOWN_CHARS = 120;

/** A heavy command for holder.json, the run files and the RUNNING line: environment assignments masked (they can hold a token), cut to SHOWN_CHARS. */
function shownCommand(command) {
  const masked = String(command)
    .replace(/(^|\s)(\$env:)?([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g, '$1$2$3=…')
    .replace(/\s+/g, ' ')
    .trim();
  return masked.length > SHOWN_CHARS ? `${masked.slice(0, SHOWN_CHARS)}…` : masked;
}

/**
 * HEAVY-WAIT-SLICES-1: starts a run of its own, with no key: no later call finds it but `--wait <id>`. Throws when it could
 * not start (the runs folder cannot be written); nothing runs then and no half-made run file is left.
 */
function startOwn({ folder, command, now = Date.now, ...o }) {
  const id = `${command}-${now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  try {
    fs.mkdirSync(folder, { recursive: true });
    return startRun({ ...o, folder, command, key: null, now, id });
  } catch (e) {
    for (const file of Object.values(files(folder, id))) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // error-ignored: housekeeping (the sweep of old runs takes it)
      }
    }
    throw e;
  }
}

/** Starts the detached runner for a new run (startOrAttach holds the key's lock while this runs). */
function startRun({ folder, command, args, key, what, childArgv, cwd, hardSec, env, now, id, extra = {} }) {
  sweep(folder);
  const f = files(folder, id);
  // RUN-STOP-1: `extra` records what the run gates (keyCwd, sha, tips, linked), so a later call on a moved tip can find
  // it as superseded (staleRuns).
  const meta = { ...extra, id, command, args, what, cwd, key, startedAt: new Date(now()).toISOString(), hardSec };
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
    // FIX-DETACHED-ERROR-1: a failed start (ENOENT) is no uncaught throw; the run ends red with the reason in its err file.
    runner.on('error', (e) => {
      try {
        fs.appendFileSync(f.err, `ravenseat: the run could not start: ${e.message}\n`);
        writeJson(f.done, { exit: 1, endedAt: new Date().toISOString() });
      } catch {
        // error-ignored: the waiter then counts the run as lost (no pid file)
      }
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
 * TOKEN-3: `untilDone` waits past blockSec until the run ends, saving the shown offsets as output comes (a restarted
 * wait resumes there); it ends early only when the run printed nothing for `stallSec` (> 0) or `signal.aborted` is set.
 * Time the machine is proven to have slept is no silence (`slept`, sleptMs; a test passes its own).
 * @returns {Promise<{ done: true, exit: number } | { done: false, stalled?: true, interrupted?: true }>}
 */
async function waitFor({ folder, id, blockSec, fromStart = false, stdout = process.stdout, stderr = process.stderr, untilDone = false, stallSec = 0, signal = null, slept = sleptMs }) {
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
  const deadline = untilDone ? Infinity : Date.now() + blockSec * 1000;
  const stallMs = untilDone && Number(stallSec) > 0 ? Number(stallSec) * 1000 : Infinity;
  let lastProgress = Date.now();
  let sleptOff = 0;
  let lastLook = Date.now();
  let wokeAt = 0;
  for (;;) {
    if (Date.now() - lastLook > LATE_MS) wokeAt = Date.now();
    lastLook = Date.now();
    const before = at.out + at.err;
    at.out = await pump(f.out, at.out, stdout);
    at.err = await pump(f.err, at.err, stderr);
    if (at.out + at.err !== before) {
      lastProgress = Date.now();
      sleptOff = 0;
      if (untilDone) save(); // a long wait that is stopped resumes from here, not from the last exit
    }
    const s = runState(folder, id);
    if (s.done) {
      at.out = await pump(f.out, at.out, stdout);
      at.err = await pump(f.err, at.err, stderr);
      save();
      if (s.stopped) {
        // RUN-STOP-1: never green, and the reason in one line (the waiter returns at once, not at the cap).
        const line = `STOPPED: the run ${id} was stopped${s.reason ? ` (${s.reason})` : ''}; it gave no result. Not green.\n`;
        await new Promise((resolve) => stderr.write(line, () => resolve()));
        return { done: true, exit: 1, stopped: true };
      }
      return { done: true, exit: s.exit };
    }
    // Just awake, and the system can log the wake a moment later: the cap alone does not make the run lost yet.
    if (s.lost && !(s.pastCap && Date.now() - wokeAt < WAKE_GRACE_MS)) {
      save();
      const line = `RED: the run ${id} ended without a result (its process is gone, for example after a restart). Run the command again.\n`;
      await new Promise((resolve) => stderr.write(line, () => resolve()));
      return { done: true, exit: 1 };
    }
    if (signal?.aborted) {
      save();
      return { done: false, interrupted: true };
    }
    if (Date.now() - wokeAt >= WAKE_GRACE_MS && Date.now() - lastProgress - sleptOff >= stallMs) {
      sleptOff = slept(folder, lastProgress, Date.now());
      if (Date.now() - lastProgress - sleptOff >= stallMs) {
        save();
        return { done: false, stalled: true };
      }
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

/** The main tree of the linked git worktree (a track's) `dir` is in, or null: in the main tree itself, or no answer from git. */
function mainTreeOf(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--git-dir', '--git-common-dir'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  if (r.status !== 0) return null;
  const [gitDir, common] = String(r.stdout ?? '').split(/\r?\n/).map((l) => l.trim());
  if (!gitDir || !common || path.resolve(dir, gitDir) === path.resolve(dir, common)) return null;
  return path.dirname(path.resolve(dir, common));
}

/** True when `dir` is in a linked git worktree (a track's), not the main tree. */
const linkedWorktree = (dir) => mainTreeOf(dir) !== null;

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
 *   cwd: string, dataFolder: string|null, cli: string, stdout?: object, stderr?: object, signals?: object }} o
 *   status: an object that gets running: true when the call ended with the RUNNING line (a heavy command's own exit code
 *   can be 75 too). Null instead of a code: a heavy run could not start here, so the caller runs it in the foreground.
 *   env: where waitsToEnd reads the builder's task id (default process.env; a test passes its own).
 *   signals: where SIGNALS are listened for (default process; an EventEmitter in a test).
 */
/** CLI-FRICTION-2: the flags of receive and merge that take a value (cli/merge/mergeFlags.mjs, usage/receive.txt): never a task id. */
const VALUE_FLAGS = new Set(['--scratchpad', '--done-cwd', '--result', '--by', '--session', '--max', '--skip', '--owner-said']);

/**
 * CLI-FRICTION-2: `merge X --wait` and `receive X --wait` (the form the pulse and the batch texts print): one --wait with
 * no value, beside a task id. It means the same as the command without it. Any other --wait names a run to look up. Pure.
 */
function bareWait(command, args) {
  if (!TRACK_COMMANDS.has(command)) return false;
  const at = args.indexOf('--wait');
  if (at < 0 || at !== args.lastIndexOf('--wait')) return false;
  if (args[at + 1] !== undefined && !args[at + 1].startsWith('--')) return false;
  return args.some((a, i) => /^[A-Za-z0-9]/.test(a) && !VALUE_FLAGS.has(args[i - 1]));
}

/**
 * TOKEN-3: --until-done is the wait's own flag: it is taken out of the arguments (so out of the run key and the RUNNING
 * line) and out of the command the runner starts. So is a --wait without a value (bareWait). Pure.
 * @returns {{ untilDone: boolean, args: string[], childArgv: string[] }}
 */
function waitArgs({ command = null, args = [], childArgv = [] } = {}) {
  const bare = bareWait(command, ownWords(args));
  // Only before `--`: after it the word belongs to the command heavy runs.
  const strip = (list) => {
    const own = ownWords(list);
    return [...own.filter((a) => a !== UNTIL_DONE && !(bare && a === '--wait')), ...list.slice(own.length)];
  };
  return { untilDone: ownWords(args).includes(UNTIL_DONE), args: strip(args), childArgv: strip(childArgv ?? []) };
}

async function main(input) {
  const { untilDone: asked, args, childArgv } = waitArgs(input);
  const stays = waitsToEnd(input);
  const untilDone = asked || stays;
  const o = { ...input, args, childArgv, setup: testSetup(input) };
  // A heavy command goes into the run files and the RUNNING line masked and short, as into the slot's holder.json.
  if (o.command === 'heavy' && args.includes('--')) o.args = [...ownWords(args), '--', shownCommand(args.slice(args.indexOf('--') + 1).join(' '))];
  if (o.command === 'test' && !args.includes('--wait')) o.args = [shownCommand(args.join(' '))];
  const folder = runsFolder(o.dataFolder);
  const blockSec = o.setup.blockSec > 0 ? o.setup.blockSec : DEFAULT_BLOCK_SEC;
  const background = backgroundPays(o.setup);
  // The streams (process.stdout and process.stderr; a test passes its own).
  const stdout = o.stdout ?? process.stdout;
  const stderr = o.stderr ?? process.stderr;
  const say = (line) => new Promise((resolve) => stdout.write(`${line}\n`, () => resolve()));
  const what = `${o.cli} ${o.command}${o.args.length ? ` ${o.args.join(' ')}` : ''}`;
  // An interrupt ends a long wait with the RUNNING line (the run goes on; the same command resumes it), never green.
  const signal = { aborted: false };
  const onSignal = () => {
    signal.aborted = true;
  };
  // The signal source: the process (a test passes its own emitter, so no real signal reaches the test runner).
  const signals = o.signals ?? process;
  if (untilDone) for (const sig of SIGNALS) signals.on(sig, onSignal);
  try {
    return await mainWait({ o, folder, blockSec, background, say, what, untilDone, stays, signal, stdout, stderr });
  } finally {
    if (untilDone) for (const sig of SIGNALS) signals.removeListener(sig, onSignal);
  }
}

/** main's body once the flags are read: the exit code of the run, or RUNNING_EXIT with the RUNNING line. */
async function mainWait({ o, folder, blockSec, background, say, what, untilDone, stays = false, signal, stdout, stderr }) {
  // stays: a wait that ended on a stall would end the run with it, so only the runner's hard cap ends a hang.
  const stallSec = stays ? 0 : Number(o.setup.stallSec) >= 0 ? Number(o.setup.stallSec) : DEFAULT_STALL_SEC;
  const waitOpts = { blockSec, untilDone, stallSec, signal, stdout, stderr };
  const notDone = async (r, meta, id) => {
    if (stays) {
      await say(cutOffLine({ what: meta.what, id, command: o.command, cli: o.cli }));
      return RUNNING_EXIT; // without status.running: the shell gets 75, never the 0 of a RUNNING line
    }
    if (r.stalled) await say(stalledLine({ what: meta.what, id, stallSec }));
    await say(runningLine({ what: meta.what, id, startedAt: meta.startedAt, command: o.command, cli: o.cli, blockSec, background }));
    if (o.status) o.status.running = true;
    if (OWN_RUNS.includes(o.command)) {
      // heavy prints only when its command ends: a followed run is not a quiet one (lib/pulseRuns.js runFacts reads this).
      try {
        fs.utimesSync(files(folder, id).meta, new Date(), new Date());
      } catch {
        // error-ignored: the pulse may then name the run as quiet
      }
    }
    return RUNNING_EXIT;
  };
  if (ownWords(o.args).includes('--wait')) {
    const id = option(ownWords(o.args), '--wait');
    const s = id && /^[a-z]+-[a-z0-9]+$/.test(id) ? runState(folder, id) : { missing: true };
    if (s.missing) {
      // A heavy call cut off before its RUNNING line never gave its id: name this folder's live ones.
      const live = OWN_RUNS.includes(o.command) ? liveRuns(folder).filter((x) => x.meta.command === o.command && x.meta.keyCwd === o.cwd).map((x) => x.id) : [];
      const has = live.length ? ` Running from this folder: ${live.join(', ')}.` : '';
      stderr.write(`ravenseat: no run ${id ?? '(none given)'} in ${folder}. Use the id the RUNNING line printed.${has}\n`);
      return 2;
    }
    if (s.meta.command !== o.command) {
      process.stderr.write(`ravenseat: run ${id} is a ${s.meta.command} run: wait for it with ${o.cli} ${s.meta.command} --wait ${id}.\n`);
      return 2;
    }
    const r = await waitFor({ folder, id, ...waitOpts });
    if (r.done) return r.exit;
    return notDone(r, s.meta, id);
  }
  if (OWN_RUNS.includes(o.command)) {
    let own;
    try {
      own = startOwn({ folder, command: o.command, args: o.args, what, childArgv: o.childArgv, cwd: o.cwd, hardSec: o.setup.hardSec, env: guardEnv(o), extra: { keyCwd: o.cwd, linked: true } });
    } catch (e) {
      stderr.write(`ravenseat ${o.command}: the run could not start in ${folder} (${e.code ?? e.message}), so it runs in the foreground until it is done.\n`);
      return null;
    }
    const r = await waitFor({ folder, id: own.id, fromStart: true, ...waitOpts });
    return r.done ? r.exit : notDone(r, own.meta, own.id);
  }
  const runCwd = o.command === 'gates' && option(o.args, '--cwd') ? path.resolve(o.cwd, option(o.args, '--cwd')) : o.cwd;
  const sha = headOf(runCwd);
  // The track tips read once: for the key (as runKey would read them) and for the run's meta (RUN-STOP-1).
  const tips = TRACK_COMMANDS.has(o.command) ? trackTipsOf({ command: o.command, args: keyArgs(o.command, o.args), cwd: runCwd }) : [];
  const key = runKey({ command: o.command, args: o.args, cwd: runCwd, sha, trackTips: tips });
  const linked = o.command === 'gates' ? linkedWorktree(runCwd) : false;
  const extra = { keyCwd: runCwd, sha, tips, linked };
  // RUN-STOP-1: a live receive (or a gates run in a track worktree) on a tip that has moved since is stopped first.
  for (const x of staleRuns({ folder, command: o.command, args: o.args, keyCwd: runCwd, tips, sha, linked })) {
    const r = stopRun({ folder, id: x.id, reason: `superseded: tip is now ${x.now}` });
    if (r.stopped) await say(staleLine(x));
    else if (r.survived) await say(survivedLine(r, x.id));
  }
  const run = startOrAttach({ folder, command: o.command, args: o.args, key, what, childArgv: o.childArgv, cwd: o.cwd, hardSec: o.setup.hardSec, env: guardEnv(o), extra });
  if (run.attached)
    await say(
      `ALREADY RUNNING: the same ${run.meta.what} is already running on this commit (run ${run.id}, started ` +
        `${String(run.meta.startedAt).slice(11, 19)} UTC); this call waits for it instead of starting a second one.`,
    );
  const r = await waitFor({ folder, id: run.id, fromStart: true, ...waitOpts });
  if (r.done) return r.exit;
  return notDone(r, run.meta, run.id);
}

/**
 * AUD-B2-2 (9b): one heartbeat of a background waiter that holds a lock (cli/wait.mjs). It writes only while `held()`
 * still says the lock is its own (asked twice, so one failed read is not a loss); false means another waiter took the
 * lock over (after a sleep past the stale limit) and this one must stop, so two waiters never wake the session. A failed
 * write is not a loss. Never throws.
 * @param {{ held: () => boolean, write: () => void }} x
 * @returns {boolean}
 */
function lockedBeat({ held, write }) {
  const ours = () => {
    try {
      return held() === true;
    } catch {
      return false;
    }
  };
  if (!ours() && !ours()) return false;
  try {
    write();
  } catch {
    /* the reader then says the answers are picked up later; waiting goes on */
  }
  return true;
}

module.exports = {
  NOT_DETACHED,
  endsWithCommand,
  waitsToEnd,
  lockedBeat,
  DEFAULT_BLOCK_SEC,
  TRACK_BLOCK_SEC,
  MAX_BLOCK_SEC,
  RUNNING_EXIT,
  RUN_ENV,
  INSIDE_ENV,
  insideRun,
  mainTreeOf,
  shownCommand,
  UNTIL_DONE,
  DEFAULT_STALL_SEC,
  SIGNALS,
  waitArgs,
  cacheTtlFrom,
  backgroundPays,
  stalledLine,
  creditFileOf,
  capSec,
  capLeftMs,
  sleptMs,
  LATE_MS,
  WAKE_GRACE_MS,
  COMMANDS,
  setupFrom,
  bashTimeoutMs,
  wanted,
  testSetup,
  runningLine,
  runsFolder,
  ownRunFile,
  KEEP_MS,
  SWEEP_EVERY_MS,
  keyArgs,
  runKey,
  runState,
  STOPPED,
  runIds,
  liveRuns,
  descendantsOf,
  killRunTree,
  stopRun,
  staleRuns,
  staleLine,
  survivedLine,
  sweep,
  startOrAttach,
  waitFor,
  main,
};
