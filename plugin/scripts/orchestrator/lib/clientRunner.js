// =============================================================
// clientRunner.js: runs a client program as a BUILDER for one attempt, detached, and says how it ended (HOST-WORK-1).
//
// Why: a Claude Code orchestrator starts its tracks as its own agents and is told when one ends. Another orchestrator
// host cannot, so for it Ravenseat starts a client's own command (the host's own client, or the one the task names) in the
// task's worktree and leaves a finish file that `ravenseat wait` reads. Builders only (role track); reviewers are not started here.
//
// The way in: lib/clientLaunch.js puts client-runner.mjs in as the launcher when the host has no agents of the client (or the
// user names it in tracks.launch / clients.<id>.launch), and lib/trackLauncher.js launchTrack runs it with the start file
// (RAVENSEAT_LAUNCH_FILE). launchRun checks that file, starts the runner detached, waits for its first beat and prints
// { pid, heartbeat_file }. runBuilder is the detached half.
//
// The files, next to the report and never in the queue's data folder (one set per attempt, runFiles):
//   run-start-<attempt>.json    the start file as it was; written once, so an attempt is never run twice
//   run-events-<attempt>.jsonl  one event per line. prompt_sent (we gave the client its prompt) and work_done (the client
//                               said it finished) are separate. Kinds, tool names and numbers only, never message text:
//                               the client's own transcript has that. auto_receive, after the finish file, says whether the
//                               receive step was started, and why not
//   run-beat-<attempt>.json     { pid, beatAt }, every 30 s while the runner lives
//   run-stop-<attempt>.json     a request to stop (client-runner.mjs --stop <start file>), looked for every second
//   run-finish-<attempt>.json   the result record (ravenseat.run.v1), written last. An unknown value is null. error_tail is the
//                               end of the client's last error event and of its stderr when the run is not done, with
//                               secrets taken out (errorTail). It is for a person to read: no line prints it, only the file's path.
//                               commits are this attempt's own; ahead is the branch's commits ahead of the base, as receive counts;
//                               uncommitted (only for a code task without a commit of its own): is there work no commit has
//
// Done is judged here and fails closed (verdict): a clean exit, a success event, a fresh report with RESULT status=DONE,
// and at least one new commit unless the task hands in a report only. Everything else is "not done" with its outcome.
// After a done run client-runner.mjs starts its receive when autonomy.transitions is on (lib/autoReceiveStart.js), but not
// for a run a command stays with: a start file with `command_pid` (AGY-FOREGROUND-1, `ravenseat start <id> --run <attempt>`).
// Such a run stops when that command is gone, and what it left running would end with the command (followRun).
// The finish file wakes the orchestrator; it is not evidence. The builder can write in its own scratch folder, so
// receive, the gates and merge stay the boundary for its work.
//
// The transport (start, events, permission, stop, finish) is the seam for other ways to run a client. jsonLines is the one an
// adapter gets that names none: a command that takes its prompt on stdin and prints JSON lines. clients/acp/transport.js talks
// both ways with an agent. stop ends the process tree the transport itself started, by its pid, and never after that process has
// exited (its pid can be another program's by then).
//
// Where it starts nothing (checkStart): outside the task's own worktree and branch; in a project Ravenseat is copied into
// (scripts/orchestrator); and with settings the builder may have changed (settingsWhy). That last check reads .mcp.json and
// every .claude/ in the worktree, at any depth, but not in node_modules, .git or behind a link. A project's own hook and MCP
// scripts outside .claude are NOT compared, also when the settings run them.
//
// What a client needs: an adapter with `builder` ({ program, script, envPass, settings, nestedSettings, proves, command(payload),
// readEvent(raw, payload) }). readEvent says `guarded` (the session has the track agent or not), `work` (its own turn),
// `finished` and `success`, and may give `failure` (a word of FAILURES), `error` (its own words for what went wrong) and
// `text` (the final message: the report, with its RESULT line first, when the client wrote none). `proves` lists the proofs its stream can give; without
// it `guarded` is demanded (SELF-CORE-1). `place(p, ask)` (optional) puts the client's own files in the worktree before a start and
// gives what the line that the builder was launched says about them; `placed` (path -> exact text) names the files settingsWhy
// lets through there though the main checkout has none (AGY-HOST-SETUP-1). `envDefaults` (optional; a `helper` can have it too): variables
// the client gets when they are not set here (COMPACT-CLIENTS-1). `transport` (optional; a `helper` can have it too): the function
// used in place of jsonLines. What command() gives besides args and input reaches it as `session`. Its readEvent may also give
// `effort` and `changed` (which model or effort the agent went over to during the work: changesText).
//
// A client that cannot commit (its sandbox keeps .git closed) leaves its work in the worktree: after a clean end with no new
// commit commitWork commits the task's own files, so receive finds a commit. The runner never commits after a run that failed.
//
// Used by client-runner.mjs, lib/clientLaunch.js (RUNNER), cli/wait.mjs (builderRuns, builderItems) and lib/trackActivity.js
// (builderRuns, goneReason: the pulse's GONE line); cli/tracks.mjs and queue-takeover.mjs (endedWithoutDelivery).
// Tested in lib/__tests__/clientRunner.test.ts and __tests__/clientRunner.e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const START_SCHEMA = 'ravenseat.launch.v1';
const RUN_SCHEMA = 'ravenseat.run.v1';
/** The launcher and the detached runner: one script. */
const RUNNER = path.join(__dirname, '..', 'client-runner.mjs');
/** The longest a builder runs. A class D+ track takes a few hours at most; a hanging one must end the same day. */
const RUN_LIMIT_MS = 4 * 3_600_000;
const BEAT_MS = 30_000;
/** A dead pid counts only when the last beat is older than this (3 beats). */
const BEAT_STALE_MS = 3 * BEAT_MS;
const POLL_MS = 1000;
/**
 * How long the launcher waits for the runner's first beat; under tracks.launchTimeoutSec's default of 60 s. The runner looks
 * through the whole worktree for settings before it (settingsWhy), which takes seconds in a very large one.
 */
const READY_MS = 30_000;
/** How long the output may stay open after the program has exited, and a stopped program may take to end. */
const CLOSE_GRACE_MS = 5000;
const STOP_WAIT_MS = 20_000;
/** A longer line is dropped; the events file stops growing at its cap (the last events are always written). */
const MAX_LINE = 4 * 1024 * 1024;
const MAX_EVENTS = 20_000;
/**
 * How much of an error text the finish file keeps (its end), and how much is held while the client runs. The second is much
 * larger because secrets are taken out before the cut: a secret the cut had split would no longer be recognised.
 */
const ERROR_CHARS = 1000;
const ERROR_HELD = 64 * 1024;

/** An id that may go into a file name. */
const isPlainId = (v) => typeof v === 'string' && v.length <= 80 && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(v);
const isAbsolute = (v) => typeof v === 'string' && path.isAbsolute(v);
const str = (v) => (typeof v === 'string' && v ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The run's files next to `reportFile`, or null when the report path or the attempt id cannot be used. */
function runFiles(reportFile, attemptId) {
  if (!isAbsolute(reportFile) || !isPlainId(attemptId)) return null;
  const at = (name, ext) => path.join(path.dirname(reportFile), `run-${name}-${attemptId}.${ext}`);
  return { start: at('start', 'json'), events: at('events', 'jsonl'), beat: at('beat', 'json'), stop: at('stop', 'json'), finish: at('finish', 'json') };
}

/** Reads a JSON object; null when it is missing, broken or not an object. */
function readObject(file) {
  try {
    const v = require('./stateFile.js').parseJson(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null; // error-ignored: the callers treat a missing and a broken file as "not there"
  }
}

const writeObject = (file, value) => require('./store/fileBackend.js').writeJson(file, value);

// ---- git: the worktree and the commits ---------------------------------------------------------------------------------

/** One git call in `cwd`: its trimmed output, or null when it failed. */
function git(cwd, args, input) {
  const r = require('node:child_process').spawnSync('git', ['-C', cwd, ...args], { input, encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 256 * 1024 * 1024 }); // a whole file list fits
  return r.status === 0 && !r.error ? String(r.stdout).trim() : null;
}

const topOf = (dir) => git(dir, ['rev-parse', '--show-toplevel']);
const branchOf = (dir) => git(dir, ['symbolic-ref', '--short', 'HEAD']);
const refOf = (branch) => `refs/heads/${branch}`;
const tipOf = (dir, branch) => git(dir, ['rev-parse', '--verify', refOf(branch)]);

/** How many commits the branch has that neither its start tip nor the base branch has; null when git cannot say. */
function newCommits({ worktree, branch, before, base }) {
  if (!before || !str(base)) return null;
  const out = git(worktree, ['rev-list', '--count', refOf(branch), `^${before}`, `^${base}`, '--']);
  return out !== null && /^\d+$/.test(out) ? Number(out) : null;
}

/** The same folder, whatever the spelling (links, short names, case on Windows). */
function sameDir(a, b) {
  const real = (p) => {
    let r = path.resolve(p);
    try {
      r = fs.realpathSync.native(r);
    } catch {
      /* error-ignored: a folder that is not there is compared as written */
    }
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return real(a) === real(b);
}

/** The folder under .claude that holds the worktrees themselves: no settings are read from it. */
const NOT_SETTINGS = '.claude/worktrees';

/** Folders the search for nested settings does not go into (names as they are on disk; another spelling is searched). */
const NOT_SEARCHED = new Set(['node_modules', '.git']);

/**
 * The settings folders (or files) with one of these names (lower case) anywhere in `root`: relative paths. Read from the
 * disk, not from git: `git ls-files` leaves out what lies in a submodule or in a folder with its own .git, and on Windows it
 * follows a folder link (tried with git, 2026-12-24). Here no link is followed, so settings that can only be reached
 * through a link to another folder are not seen. Throws when a folder cannot be read.
 */
function nestedIn(root, names, d, rel = '', out = []) {
  for (const e of d.readdir(path.join(root, rel), { withFileTypes: true })) {
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (names.includes(e.name.toLowerCase())) out.push(at);
    else if (e.isDirectory() && !NOT_SEARCHED.has(e.name)) nestedIn(root, names, d, at, out);
  }
  return out;
}

/** The name of every file (or link) at or under `rel` in `root`, with forward slashes. Reads no file. */
function namesUnder(root, rel, d, out = []) {
  const s = d.lstat(path.join(root, rel), { throwIfNoEntry: false });
  if (!s || rel === NOT_SETTINGS) return out;
  if (s.isDirectory()) for (const name of d.readdir(path.join(root, rel))) namesUnder(root, `${rel}/${name}`, d, out);
  else out.push(rel);
  return out;
}

/**
 * One file: { bytes, text, exec }, null for a link or anything else that is no file, undefined when it is not there. On
 * Windows `text` has the line endings git would store, and there is no mode to compare; elsewhere a changed line ending or a
 * lost executable bit can stop a hook from running, so both count.
 */
function fileAt(root, rel, d) {
  const full = path.join(root, rel);
  const s = d.lstat(full, { throwIfNoEntry: false });
  if (!s) return undefined;
  if (!s.isFile()) return null;
  const win = d.platform === 'win32';
  const bytes = d.readFile(full);
  const text = win ? Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') : bytes;
  return { bytes, text, exec: win ? null : (s.mode & 0o100) !== 0 };
}

/**
 * The files the base branch has: relative path -> { mode, id }; null when git cannot say; a text when the name fits both a
 * local and a remote branch (`origin/x`), since a builder could make the local one. The full ref name and no replaced
 * objects: a tag named as the base branch, or a git replace, is something a builder could make too.
 */
function baseFiles(p, ask) {
  if (!str(p.base_branch)) return null;
  const refs = [refOf(p.base_branch), `refs/remotes/${p.base_branch}`];
  // git also lists refs/heads/x/y for refs/heads/x, so the names are compared here.
  const rows = (ask(p.root, ['for-each-ref', '--format=%(objectname) %(refname)', ...refs]) ?? '').split('\n').map((l) => l.trim().split(' '));
  const tips = rows.filter(([, ref]) => refs.includes(ref));
  if (tips.length > 1) return 'both a local and a remote branch have the name of the base branch, so it is not clear which one the settings must be as on. Rename or delete the local one, or set baseBranch to another name';
  const out = tips.length ? ask(p.root, ['--no-replace-objects', 'ls-tree', '-r', '-z', '--full-tree', tips[0][0]]) : null;
  if (typeof out !== 'string') return null;
  const files = new Map();
  for (const row of out.split('\0').filter(Boolean)) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t([^]+)$/.exec(row);
    if (!m) return null;
    files.set(m[3], { mode: m[1], id: m[2] });
  }
  return files;
}

/** Is the file on disk the one git has as `blob`? By the object id, so git need not be asked once per file. */
function isBlob(file, blob) {
  if (!blob || !/^100(?:644|755)$/.test(blob.mode)) return false;
  if (file.exec !== null && file.exec !== (blob.mode === '100755')) return false;
  const idOf = (b) => require('node:crypto').createHash(blob.id.length === 64 ? 'sha256' : 'sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
  return idOf(file.bytes) === blob.id || idOf(file.text) === blob.id;
}

/**
 * The task's own files, from the queue in the main checkout: never from the start file, which lies where a builder can
 * write. None when the queue cannot be read. A settings file gets in there only as the merge guard's protected paths do.
 */
function ownedFiles(p) {
  try {
    const Q = require('./hookQueueRead.js');
    return Q.taskOf(Q.queueOf(require('./queueConfig.js').dataFolder()), p.task_id)?.owned_files ?? [];
  } catch {
    return []; // error-ignored: with no owned files the stricter rule holds
  }
}

/**
 * Why the client's project settings in the worktree cannot be trusted, or null. The client loads them from the folder it
 * starts in, and an earlier builder could write there (its own hooks, permission rules or MCP servers). The owner's rule
 * (2026-12-24): each file on disk, also an untracked or ignored one, is the same as in the main checkout or as on the base
 * branch, unless the task owns it. A file that is missing in the worktree follows the same rule: one the base branch does
 * not have either (the main checkout's ignored settings.local.json) stops nothing, a deleted one does. A link never passes.
 * A file in the main checkout is read only when the worktree has it too, so a locked one that only lies there stops nothing.
 * Not compared: what the settings point to outside these places, such as a project's own hook and MCP scripts; settings in
 * node_modules, behind a folder link (nestedIn) or in the worktree's own .claude/worktrees (NOT_SETTINGS: a client reads
 * those only when it works in a folder there); and, when git cannot read the base branch, a nested settings folder that
 * is gone from the worktree.
 * @param {object} p the start file
 * @param {{ settings?: string[], nestedSettings?: string[], placed?: Record<string, string> }} builder the adapter's: paths from
 *   the top folder, names (lower case) the client also loads settings from in any folder below it, and the files Ravenseat
 *   itself places there (path -> its exact text)
 */
function settingsWhy(p, { settings = [], nestedSettings = [], placed = {} }, deps = {}) {
  const d = { git, ownedFiles, lstat: fs.lstatSync, readdir: fs.readdirSync, readFile: fs.readFileSync, platform: process.platform, ...deps };
  const base = (deps.baseFiles ?? baseFiles)(p, d.git);
  if (typeof base === 'string') return base;

  /** The settings place a path lies in, or null: `.claude` for .claude/a.json, `src/.claude` for src/.claude/a.json. */
  const placeOf = (file) => {
    const top = settings.find((s) => file === s || file.startsWith(`${s}/`));
    if (top) return top;
    const parts = file.split('/');
    const at = parts.findIndex((x) => nestedSettings.includes(x.toLowerCase()));
    return at < 0 ? null : parts.slice(0, at + 1).join('/');
  };
  const places = new Map(settings.map((s) => [s, []])); // place -> the files the base branch has there
  try {
    for (const place of nestedIn(p.worktree, nestedSettings, d)) places.set(place, []);
  } catch {
    return 'a folder in the worktree could not be read, so it is not known which settings the client would load'; // error-ignored: said as the reason
  }
  for (const file of base?.keys() ?? []) {
    const place = file.startsWith(`${NOT_SETTINGS}/`) ? null : placeOf(file);
    if (!place) continue;
    if (!places.has(place)) places.set(place, []);
    places.get(place).push(file);
  }

  /** May this file be as it is in the worktree? */
  const passes = (file) => {
    const mine = fileAt(p.worktree, file, d);
    if (mine === null) return false;
    if (!mine) {
      if (!d.lstat(path.join(p.root, file), { throwIfNoEntry: false }) || (base && !base.has(file))) return true;
    } else {
      if (base && isBlob(mine, base.get(file))) return true;
      if (Object.hasOwn(placed, file) && mine.bytes.equals(Buffer.from(placed[file]))) return true;
      const theirs = fileAt(p.root, file, d);
      if (theirs && mine.exec === theirs.exec && mine.text.equals(theirs.text)) return true;
    }
    // Only an entry that names the settings themselves is an approval, not one for the folder around them.
    return require('./ownedFilesAdd.js').covered(file, d.ownedFiles(p).filter(placeOf));
  };
  // A builder can choose a file name, so only a plain one is printed.
  const plain = (name) => /^[\w./-]{1,120}$/.test(name);
  for (const [place, inBase] of places) {
    const where = plain(place) ? place : 'a nested settings folder';
    try {
      const file = [...new Set([...namesUnder(p.worktree, place, d), ...(base ? inBase : namesUnder(p.root, place, d))])].find((f) => !passes(f));
      if (file !== undefined)
        return `${plain(file) ? file : `a file in ${where}`} is not the same in the worktree as in the main checkout or on the base branch, and the client would load its settings from the worktree. Look at the difference. If the base branch has changed since the task started, merge the base branch into the branch of the task; otherwise make them the same (a task may change a settings file it owns, but not make it a link)`;
    } catch {
      return `${where} in the worktree could not be compared with the main checkout`; // error-ignored: said as the reason
    }
  }
  return null;
}

/** The first checks of a start file: what it names, and that the worktree is one, and not the main checkout. */
function checkPlace(p, deps = {}) {
  const d = { topOf, exists: fs.existsSync, ...deps };
  if (p?.schema !== START_SCHEMA) return `the start file is not ${START_SCHEMA}`;
  if (p.role !== 'track') return 'only builders (role track) are started here';
  if (p.mode !== 'local') return 'only a local launch is run here';
  if (!isPlainId(p.task_id) || !isPlainId(p.track_id)) return 'the start file names no usable task';
  if (!runFiles(p.report_file, p.attempt_id)) return 'the start file needs an attempt id and an absolute report path';
  if (!isAbsolute(p.prompt_file) || !d.exists(p.prompt_file)) return 'the prompt file is missing';
  if (!isAbsolute(p.worktree) || !isAbsolute(p.root) || !str(p.branch)) return 'the start file needs a worktree, a root and a branch';
  if (sameDir(p.worktree, p.root)) return 'the worktree is the main checkout';
  const top = d.topOf(p.worktree);
  if (!top || !sameDir(top, p.worktree)) return 'the worktree is not a git worktree of its own';
  // There the guards are scripts in the project, which the worktree has its own copy of. Refused for now (the owner, 2026-12-24).
  if ([p.root, p.worktree].some((dir) => fs.existsSync(path.join(dir, 'scripts', 'orchestrator', 'ravenseat.mjs'))))
    return 'Ravenseat is copied into this project (scripts/orchestrator), and a builder is not started there yet: its guards would run from the worktree, where a builder can change them. Use the Ravenseat plugin instead';
  return null;
}

/** Every hook event the git calls with NO_HOOKS can start: a switch, add, commit, status or diff. */
const HOOK_EVENTS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-checkout', 'post-index-change', 'reference-transaction', 'pre-auto-gc'];
/**
 * For the git calls here that change a worktree, its index or its branch: no hook and no file monitor may run, since a relative
 * core.hooksPath (husky) is a folder the builder can write. The hooks folder is this file: nothing can lie under a file. A hook named
 * in git's settings (hook.<name>.command, newer git) is not in that folder, so its event is turned off too.
 */
const NO_HOOKS = [`core.hooksPath=${__filename}`, ...HOOK_EVENTS.map((e) => `hook.${e}.enabled=false`), 'core.fsmonitor=false'].flatMap((s) => ['-c', s]);

/**
 * Puts a detached worktree back on the task's branch, after checkPlace. `ravenseat resume` detaches the old worktree
 * before it launches the next round there (cli/run.mjs, lib/logic/resume.js freeHolderDecision). Only when the branch has
 * every commit of the detached HEAD, so none is left behind; git itself refuses when files would be overwritten or
 * another worktree has the branch. A worktree on any branch is left as it is: checkStart judges it.
 * @returns {string|null} why it cannot be used, or null
 */
function takeBranch(p, deps = {}) {
  const d = { branchOf, git, ...deps };
  if (d.branchOf(p.worktree) !== null) return null;
  if (d.git(p.worktree, ['rev-list', '--count', 'HEAD', `^${refOf(p.branch)}`, '--']) !== '0') return `the worktree is detached, and ${p.branch} does not have all its commits`;
  return d.git(p.worktree, [...NO_HOOKS, 'switch', '--no-guess', p.branch]) === null ? `the detached worktree could not be switched to ${p.branch}` : null;
}

/**
 * Commits what the client left uncommitted in the task's own files, on the task's branch. Every other changed file stays as it
 * is, and receive names it. The names go in on stdin, as they are (no pattern): a long list does not fit on a command line.
 * @returns {number|null} how many files were committed (0: none to commit, no commit made); null when git did not do it
 */
function commitWork(p, deps = {}) {
  const d = { branchOf, git, ownedFiles, ...deps };
  if (d.branchOf(p.worktree) !== p.branch) return null;
  const owned = d.ownedFiles(p);
  if (!owned.length) return 0;
  const changed = d.git(p.worktree, [...NO_HOOKS, 'diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', 'HEAD', '--']);
  const added = d.git(p.worktree, [...NO_HOOKS, 'ls-files', '--others', '--exclude-standard', '-z']);
  if (changed === null || added === null) return null;
  const mine = (list) => list.split('\0').filter((f) => f && require('./ownedFilesAdd.js').covered(f, owned));
  const fresh = mine(added);
  const all = [...new Set([...mine(changed), ...fresh])];
  if (!all.length) return 0;
  const run = (args, files) => d.git(p.worktree, [...NO_HOOKS, '--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], files.join('\0'));
  if (fresh.length && run(['add'], fresh) === null) return null;
  return run(['commit', '--quiet', '--only', '-m', `${p.task_id}: the builder's work, committed by Ravenseat`], all) === null ? null : all.length;
}

/**
 * Has the worktree changes that no commit has? What `ravenseat resume` would save (cli/run.mjs saveUncommitted), so new files
 * count too, and files the task does not own.
 * @returns {boolean|null} null when git cannot say
 */
function uncommitted(p, deps = {}) {
  const out = (deps.git ?? git)(p.worktree, [...NO_HOOKS, 'status', '--porcelain=v1', '-z', '--untracked-files=all']);
  return out === null ? null : out !== '';
}

/**
 * Why this start file cannot be run, or null. The client may change files, so it runs only in the task's own worktree, on
 * the task's branch, with settings it may trust (settingsWhy), and never in the main checkout.
 * @param {object} p the start file (lib/trackLauncher.js buildLaunchPayload)
 */
function checkStart(p, deps = {}) {
  const why = checkPlace(p, deps);
  if (why) return why;
  if ((deps.branchOf ?? branchOf)(p.worktree) !== p.branch) return `the worktree is not on ${p.branch}`;
  return settingsWhy(p, require('./clients/index.js').clientFor(p.client).builder ?? {}, deps);
}

// ---- The transport for a command that prints JSON lines ----------------------------------------------------------------

/** A line as a JSON object, or null for anything else. */
function jsonRow(text) {
  try {
    const raw = JSON.parse(text);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  } catch {
    return null; // error-ignored: a line that is not JSON is no event; a run without a success event is not done
  }
}

/**
 * One program and its output as lines: what jsonLines and clients/acp/transport.js share. `start(opened)` gives the pid, and
 * `opened` its stdin, as soon as it runs. `onLong` gets the first characters of a line that was dropped for its length.
 * @param {{ command: string, args: string[], cwd: string, env?: object, onLine: (text: string) => void, onLong?: (head: string) => void,
 *   spawn?: Function, killTree?: (pid: number) => void, platform?: string }} o
 */
function lineProcess({ command, args, cwd, env = process.env, onLine, onLong = () => {}, spawn = require('node:child_process').spawn, killTree = require('./treeRun.js').killTree, platform = process.platform }) {
  let child = null;
  let exited = false;
  let resolveEnd;
  const ended = new Promise((r) => (resolveEnd = r));

  const { StringDecoder } = require('node:string_decoder');
  const decoder = new StringDecoder('utf8');
  const errDecoder = new StringDecoder('utf8');
  let errText = '';
  let rest = '';
  let tooLong = false;
  const feed = (text) => {
    const parts = (rest + text).split('\n');
    rest = parts.pop();
    for (const p of parts) {
      if (!tooLong) onLine(p);
      tooLong = false;
    }
    if (rest.length > MAX_LINE) {
      if (!tooLong) onLong(rest.slice(0, 4000));
      rest = '';
      tooLong = true;
    }
  };

  return {
    start(opened) {
      return new Promise((resolve, reject) => {
        // Its own process group on POSIX, so stop reaches what it started; on Windows the tree is found by the pid.
        child = spawn(command, args, { cwd, env, shell: false, windowsHide: true, detached: platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
        child.on('error', (e) => {
          reject(e); // no effect once it has started
        });
        child.on('exit', (code, signal) => {
          exited = true;
          const end = () => resolveEnd({ code, signal });
          // A process it left behind can hold the output open: read on until it closes, but not for ever.
          setTimeout(end, CLOSE_GRACE_MS).unref?.();
          child.on('close', () => {
            feed(decoder.end());
            if (rest && !tooLong) onLine(rest);
            rest = '';
            end();
          });
        });
        child.stdout.on('data', (chunk) => feed(decoder.write(chunk)));
        child.stdout.on('error', () => {}); // error-ignored: the exit code and the missing success event say it
        child.stderr.on('data', (chunk) => (errText = (errText + errDecoder.write(chunk)).slice(-ERROR_HELD)));
        child.stderr.on('error', () => {}); // error-ignored: as above
        child.stdin.on('error', () => {}); // error-ignored: a program that ends before it reads; its exit code says it
        child.on('spawn', () => {
          opened(child.stdin);
          resolve(child.pid);
        });
      });
    },
    stop() {
      if (child?.pid > 0 && !exited) killTree(child.pid);
    },
    errorText: () => errText,
    finish: () => ended,
  };
}

/**
 * @param {{ command: string, args: string[], cwd: string, env?: object, onEvent: (raw: object) => void, spawn?: Function,
 *   killTree?: (pid: number) => void, platform?: string }} o
 * @returns {{ start: (x: { input: string }) => Promise<number>, permission: Function, stop: () => void,
 *   errorText: () => string, finish: () => Promise<{ code: number|null, signal: string|null }> }} errorText: the end of its
 *   stderr as it was written, so it can hold anything: only errorTail may store it
 */
function jsonLines({ onEvent, ...o }) {
  const run = lineProcess({
    ...o,
    onLine(text) {
      const raw = jsonRow(text);
      if (raw) onEvent(raw);
    },
  });
  return {
    ...run,
    start: ({ input }) => run.start((stdin) => stdin.end(input)),
    /** A command has nobody to ask while it runs, so the answer is always no. */
    permission: () => ({ allow: false, why: 'a command run has nobody to ask' }),
  };
}

/**
 * The end of each text a failed client left, for the finish file: without colour codes (they can split a secret), with
 * secrets taken out as `ravenseat ask` does it, then cut. Null for no text, and when the redaction fails: never the raw text.
 * @param {(string|null|undefined)[]} texts
 * @returns {string|null}
 */
function errorTail(texts) {
  try {
    const { redact } = require('./askBundle.js');
    const { stripVTControlCharacters } = require('node:util');
    const end = (t) => redact(stripVTControlCharacters(String(t ?? '').slice(-ERROR_HELD))).text.trim().slice(-ERROR_CHARS).trim();
    return texts.map(end).filter(Boolean).join('\n') || null;
  } catch {
    return null; // error-ignored: a text that could not be redacted is not kept
  }
}

/** A model or effort as an agent names one: a single word. Anything else could be a sentence meant for whoever reads the line. */
const VALUE_NAME = /^[A-Za-z0-9][\w.:/@+[\]-]{0,79}$/;
const CHANGES_SAID = 3;

/**
 * What the `changed` of a finish or state file says, for a wake line, or null for no change: which model or effort the agent
 * went over to while it worked (clients/acp/transport.js). The names are the agent's own, so one that is no plain name, or
 * looks like a secret, is left out of the line and `file` is named.
 * @param {any} list { what: 'model'|'effort', from: string|null, to: string|null }[]
 * @param {string} file the file it was read from
 */
function changesText(list, file) {
  let hidden = false;
  const name = (v) => {
    if (v == null) return 'an unknown one';
    try {
      if (typeof v === 'string' && VALUE_NAME.test(v) && require('./askBundle.js').redact(v).text === v) return v;
    } catch {
      /* error-ignored: a name that could not be checked for a secret is not printed */
    }
    hidden = true;
    return 'a name only the file has';
  };
  const parts = ['model', 'effort'].flatMap((what) => {
    const rows = [list].flat().filter((c) => c?.what === what);
    if (!rows.length) return [];
    const more = rows.length - CHANGES_SAID;
    return [`its ${what} from ${name(rows[0].from)} to ${rows.slice(0, CHANGES_SAID).map((c) => name(c.to)).join(' to ')}${more > 0 ? ` and ${more} more` : ''}`];
  });
  return parts.length ? `the agent changed ${parts.join(' and ')} during the work${hidden ? `, see changed in ${file}` : ''}` : null;
}

// ---- One run -------------------------------------------------------------------------------------------------------------

/** The reasons a client may give itself for a run that failed (`failure`), in our own words. Any other word is not used. */
const FAILURES = Object.freeze({
  'not-signed-in': 'the client is not signed in (if it signs in through an environment variable, name that variable in tracks.launchEnvPass)',
  quota: 'the client has no quota left',
  'no-model': 'the client does not have the model it was given',
  'no-final-message': 'the client ended without a final message',
  'denied-tool': 'the client was denied a tool it asked for, so its work may not be whole',
  unfinished: 'the client did not finish its work, and its error text says why',
});
const failureOf = (e) => (e.success !== true && Object.hasOwn(FAILURES, String(e.failure)) ? e.failure : null);

/** What each outcome means, in our own words: the only text of a finish file that is ever printed (builderItems). */
const OUTCOMES = Object.freeze({
  done: 'finished with a report and its commits',
  stopped: 'it was stopped',
  'timed-out': 'it ran out of time and was stopped',
  'failed-start': 'the client program did not start',
  'no-guards': "the client did not show that it had loaded Ravenseat's track agent, so its guards could be off, and it was stopped",
  crashed: 'the client program crashed',
  ...FAILURES,
  'client-error': 'the client did not say that it succeeded (if it signs in through an environment variable, name that variable in tracks.launchEnvPass)',
  'no-report': 'it left no report with a RESULT line',
  partial: 'its report does not say DONE',
  unchecked: 'its commits could not be counted',
  'no-commit': 'it ended without a commit',
  'runner-error': 'the runner itself failed',
  'runner-gone': 'its runner died without a finish file, so look whether the client still runs',
  unreadable: 'its finish file cannot be used',
  // MACH-COUNT-1: a run on another machine, whose follower writes these files.
  'not-home': 'its work is still on the other machine',
  'refused-work': 'what came back from the other machine was refused',
});

/**
 * How the run ended: the first thing that went wrong, else done.
 * @param {{ ended: string|null, startError: boolean, code: number|null, success: boolean, failure?: string|null, reportStatus: string|null,
 *   needsCommit: boolean, commits: number|null }} f `ended`: why the runner ended it (stopped, timed-out, no-guards ...)
 * @returns {string} a key of OUTCOMES
 */
function verdict(f) {
  if (f.startError) return 'failed-start';
  if (f.ended) return f.ended;
  if (f.failure) return f.failure;
  if (f.code !== 0) return 'crashed';
  if (!f.success) return 'client-error';
  if (!f.reportStatus) return 'no-report';
  if (f.reportStatus !== 'DONE') return 'partial';
  if (f.needsCommit && f.commits === null) return 'unchecked';
  if (f.needsCommit && f.commits === 0) return 'no-commit';
  return 'done';
}

const stampOf = (file) => {
  const s = fs.statSync(file, { throwIfNoEntry: false });
  return s?.isFile() ? `${s.mtimeMs} ${s.size}` : null;
};

/** The status in the report's RESULT line, or null for no report, one from before this run, or one without the line. */
function reportStatus(file, before) {
  const now = stampOf(file);
  if (!now || now === before) return null;
  return require('./logic/results.js').parseResult(fs.readFileSync(file, 'utf8'))?.status ?? null;
}

/**
 * The report `text` as the pulse takes it: the first RESULT line with a status on top (deliverySignal reads no other line; a
 * heading that only says RESULT is none), the other text below it. The text itself when the line is first already; null when
 * there is none.
 */
function resultFirst(text) {
  const { parseResult } = require('./logic/results.js');
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => parseResult(l)?.status);
  if (at < 0) return null;
  const rest = [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n').trim();
  return lines.slice(0, at).some((l) => l.trim()) ? `${parseResult(lines[at]).line}\n\n${rest}` : text;
}

/**
 * Leaves the client's final message as the report, when it wrote none in this run and the message has a RESULT line. A
 * report it did write stays, but its RESULT line is moved to the top as well. Written at most once, after the commit: a
 * later change of the file reads as a new delivery.
 */
function publishReport(file, before, text) {
  const now = stampOf(file);
  const own = now && now !== before ? fs.readFileSync(file, 'utf8') : null;
  const report = resultFirst(own ?? str(text) ?? '');
  if (report !== null && report !== own) require('./store/fileBackend.js').writeText(file, `${report.trim()}\n`);
}

/** One line in a run's events file. Never throws. */
function appendEvent(file, type, more = {}) {
  try {
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), type, ...more })}\n`);
  } catch {
    /* error-ignored: the events are for reading later; the finish file is what counts */
  }
}

/**
 * Runs the builder of one start file to its end and writes the finish file. Never throws for what the client does.
 * The transport is the one given (tests, another machine), else the adapter's own (`builder.transport`), else jsonLines.
 * @param {object} p the start file, checked (checkStart)
 * @param {{ adapter: object, program: { command: string, pre: string[] }|null, transport?: Function, limitMs?: number,
 *   pollMs?: number, tipOf?: Function, newCommits?: Function, commitWork?: Function, uncommitted?: Function, onStop?: (stop: () => void) => void,
 *   onQuota?: (run: { client: string, text: string|null, machine?: string|null }) => Promise<string|null> }} o onQuota: saves the
 *   queue's pause when the client had no quota left, and gives its end (lib/usageLimit.js pauseAfterRun; runStarted hands it in)
 * @returns {Promise<object>} the result record
 */
async function runBuilder(p, { adapter, program, transport = adapter.builder.transport ?? jsonLines, limitMs = RUN_LIMIT_MS, pollMs = POLL_MS, onStop = () => {}, onQuota = async () => null, ...deps }) {
  const d = { tipOf, newCommits, commitWork, uncommitted, ...deps };
  const proves = adapter.builder.proves ?? ['guarded'];
  const files = runFiles(p.report_file, p.attempt_id);
  fs.mkdirSync(path.dirname(p.report_file), { recursive: true });
  const startedAt = new Date().toISOString();
  let logged = 0;
  const log = (type, more = {}, always = true) => {
    logged += 1;
    if (!always && logged > MAX_EVENTS) return;
    appendEvent(files.events, type, more);
  };
  const beat = () => {
    try {
      writeObject(files.beat, { pid: process.pid, beatAt: new Date().toISOString() });
    } catch {
      /* error-ignored: the next beat tries again; the finish file does not depend on it */
    }
  };

  const seen = { client: null, model: null, effort: null, changed: null, session: null, cost: null, usage: null, denials: null, success: false, failure: null, error: null, text: null, shown: false };
  let ended = null;
  let startError = false;
  let runnerError = false;
  let code = null;
  let signal = null;
  let line = null;
  let prompt = {};
  let before = null;
  let reportBefore = null;
  let giveUp = () => {};
  const timers = [];
  const end = (why) => {
    if (ended) return;
    ended = why;
    log('stop_sent', { why });
    line?.stop();
    timers.push(setTimeout(() => giveUp({ code: null, signal: null }), STOP_WAIT_MS));
  };
  const onEvent = (raw) => {
    let e;
    try {
      e = adapter.builder.readEvent(raw, p);
    } catch {
      end('runner-error'); // error-ignored: said as the outcome; a client that cannot be followed is stopped
      return;
    }
    log('client_event', e.log, false);
    if (e.prompted) log('prompt_sent', prompt);
    for (const k of ['model', 'effort', 'changed', 'session', 'cost', 'usage', 'denials', 'error']) if (e[k] != null) seen[k] = e[k];
    if (e.effort === null) seen.effort = null; // it went over to a model with no choice of effort
    if (e.permission) log('permission', line.permission(e.permission));
    // Fails closed: the session must have given its client's proofs before its first own turn, and before any success.
    if (proves.every((x) => e[x] === true)) seen.shown = true;
    if (e.guarded === false || (!seen.shown && (e.work || e.success === true))) end('no-guards');
    if (e.finished) {
      Object.assign(seen, { success: e.success === true, failure: failureOf(e), text: str(e.text) });
      if (seen.success) {
        seen.error = null; // it got over what it said before (a lost connection), so that is not why a run is not done
        log('work_done');
      }
    }
  };

  beat();
  timers.push(setInterval(beat, BEAT_MS));
  try {
    before = d.tipOf(p.worktree, p.branch);
    reportBefore = stampOf(p.report_file);
    log('run_started', { pid: process.pid });
    if (!program) throw Object.assign(new Error('not installed'), { startError: true });
    const { args, input, ...session } = adapter.builder.command(p);
    prompt = { prompt_file: p.prompt_file, bytes: Buffer.byteLength(input) };
    line = transport({ command: program.command, args: [...program.pre, ...args], cwd: p.worktree, env: { ...adapter.builder.envDefaults, ...process.env }, onEvent, session });
    try {
      const pid = await line.start({ input });
      if (line.promptLater) log('client_started', { pid });
      else log('prompt_sent', { pid, ...prompt });
    } catch (e) {
      throw Object.assign(new Error(String(e?.message ?? 'start')), { startError: true });
    }
    onStop(() => end('stopped'));
    timers.push(setTimeout(() => end('timed-out'), limitMs));
    timers.push(setInterval(() => (fs.existsSync(files.stop) || commandGone(p.command_pid)) && end('stopped'), pollMs));
    ({ code, signal } = await Promise.race([line.finish(), new Promise((r) => (giveUp = r))]));
  } catch (e) {
    if (e?.startError) startError = true;
    else {
      runnerError = true;
      line?.stop({ now: true }); // a runner that cannot follow its client leaves none behind, and it ends right after this
    }
    seen.error ??= str(e?.message);
    log('error', { what: e?.startError ? 'start' : 'runner', code: str(e?.code) });
  } finally {
    for (const t of timers) clearTimeout(t); // clears intervals too
  }

  let outcome = 'runner-error';
  let status = null;
  let commits = null;
  let ahead = null;
  let left = null;
  try {
    const count = (from = before) => num(d.newCommits({ worktree: p.worktree, branch: p.branch, before: from, base: p.base_branch }));
    const needsCommit = require('./taskFields.js').deliveryOf({ class: p.class, delivery: p.delivery }) !== 'report';
    const clean = !startError && !runnerError && !ended && code === 0 && seen.success;
    commits = startError ? null : count();
    if (clean && needsCommit && commits === 0) {
      const files = d.commitWork(p);
      log('work_committed', { files }); // null: git did not do it, and the run ends without a commit
      if (files) commits = count();
    }
    ahead = startError ? null : count(p.base_branch); // from the base, not from this attempt's start tip
    if (needsCommit && commits === 0) left = d.uncommitted(p);
    if (clean) publishReport(p.report_file, reportBefore, seen.text);
    status = reportStatus(p.report_file, reportBefore);
    if (!runnerError) outcome = verdict({ ended, startError, code, success: seen.success, failure: seen.failure, reportStatus: status, needsCommit, commits });
  } catch (e) {
    outcome = 'runner-error'; // error-ignored: said as the outcome, and never done
    seen.error = str(e?.message) ?? seen.error; // such as a report that could not be written
  }
  // Before the finish file: whoever reads that the run is over finds the pause on.
  const limitUntil = outcome === 'quota' ? await onQuota({ client: adapter.id, text: seen.error ?? line?.errorText?.() ?? null, machine: p.machine ?? null }) : null;
  const record = {
    schema: RUN_SCHEMA,
    task_id: p.task_id,
    track_id: p.track_id,
    attempt_id: p.attempt_id,
    role: p.role,
    done: outcome === 'done',
    outcome,
    detail: OUTCOMES[outcome],
    error_tail: outcome === 'done' ? null : errorTail([seen.error, line?.errorText?.()]),
    ...(limitUntil ? { limit_until: limitUntil } : {}),
    exit_code: code,
    signal,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    pid: process.pid,
    client: adapter.id,
    provider: null, // which service answered is not in the output
    model: seen.model,
    ...(adapter.builder.transport ? { effort: seen.effort } : {}), // only such a client says which effort it used
    ...(seen.changed ? { changed: seen.changed } : {}),
    cost_usd: seen.cost,
    cost_includes_subagents: null, // not said by the client
    usage: seen.usage,
    denials: seen.denials,
    session_id: seen.session,
    branch: p.branch,
    head: startError ? before : d.tipOf(p.worktree, p.branch),
    commits,
    ahead,
    uncommitted: left,
    report_file: p.report_file,
    report_status: status,
    events_file: files.events,
  };
  log('run_finished', { done: record.done, outcome });
  writeObject(files.finish, record);
  return record;
}

// ---- The launcher and the stop request (client-runner.mjs) ----------------------------------------------------------------

/** The client program and its adapter for a start file. `program` is null when it is not on PATH. */
function programFor(p, env = process.env) {
  const adapter = require('./clients/index.js').clientFor(p.client);
  if (!adapter.builder) throw new Error(`${adapter.id} cannot be started as a builder here`);
  return { adapter, program: require('./advReview.js').findProgram(adapter.builder.program, { script: adapter.builder.script, env }) };
}

/**
 * The launcher: checks the start file, starts the runner detached and waits for its first beat.
 * @param {string} launchFile RAVENSEAT_LAUNCH_FILE
 * @returns {Promise<{ pid: number, heartbeat_file: string, note: string }>} what trackLauncher.js reads. Throws why not.
 */
async function launchRun(launchFile) {
  const p = readObject(launchFile);
  if (!p) throw new Error('no start file to read (RAVENSEAT_LAUNCH_FILE)');
  const place = checkPlace(p);
  if (place) throw new Error(place);
  const { adapter, program } = programFor(p);
  if (!program) throw new Error(adapter.notFound?.() ?? `${adapter.id} is not installed (no ${adapter.builder.program} to start on PATH)`);
  const detached = takeBranch(p);
  if (detached) throw new Error(detached);
  const note = placeFiles(p, adapter); // before checkStart, which judges what it placed too
  const why = checkStart(p);
  if (why) throw new Error(why);
  const files = runFiles(p.report_file, p.attempt_id);
  fs.mkdirSync(path.dirname(files.start), { recursive: true });
  try {
    fs.writeFileSync(files.start, `${JSON.stringify(p, null, 2)}\n`, { flag: 'wx' });
  } catch (e) {
    throw new Error(e?.code === 'EEXIST' ? `attempt ${p.attempt_id} was started before` : `the start file could not be copied (${e?.code})`);
  }
  // The root as its folder, not the worktree: a runner must not hold a folder the queue removes.
  const child = require('node:child_process').spawn(
    process.execPath,
    [RUNNER, '--run', files.start],
    require('./hideWindows.cjs').hiddenStart({ cwd: p.root, detached: true, stdio: 'ignore' }),
  );
  let gone = false;
  child.on('error', () => (gone = true));
  child.on('exit', () => (gone = true));
  const ready = () => fs.existsSync(files.beat) || fs.existsSync(files.finish);
  for (const until = Date.now() + READY_MS; !ready() && !gone && Date.now() < until; ) await new Promise((r) => setTimeout(r, 100));
  if (!ready()) {
    if (child.pid > 0 && !gone) require('./treeRun.js').killTree(child.pid);
    throw new Error('the runner did not start');
  }
  child.unref();
  return { pid: child.pid, heartbeat_file: files.beat, note };
}

/**
 * Lets the client's adapter put its own files in the worktree before a start (`builder.place`), and gives what the line that says
 * a builder was launched adds: the client, and what the adapter wants said there. It never stops a start.
 */
function placeFiles(p, adapter, deps = {}) {
  const ask = (args) => (deps.git ?? git)(p.worktree, [...NO_HOOKS, ...args]);
  let said = null;
  try {
    said = adapter.builder.place?.(p, ask);
  } catch {
    /* error-ignored: the adapter says itself what it could not place; checkStart judges what is in the worktree */
  }
  return [`builder ${adapter.id}`, str(said)].filter(Boolean).join('; ');
}

/** The detached half: runs the start file `launchRun` left and writes its finish file. */
async function runStarted(startFile, o = {}) {
  const p = readObject(startFile);
  const files = p && runFiles(p.report_file, p.attempt_id);
  if (!files || !sameDir(files.start, startFile)) throw new Error('not a run-start file of this runner');
  const why = checkStart(p);
  if (why) throw new Error(why);
  return runBuilder(p, { ...programFor(p), onQuota: require('./usageLimit.js').pauseAfterRun, ...o });
}

/** Has the command that stays with this run (`command_pid`) ended before it? Never for a run without one. */
const commandGone = (pid, isAlive = require('./pidIdentity.js').holderAlive) => Number.isInteger(pid) && pid > 0 && !isAlive({ pid });

/**
 * AGY-FOREGROUND-1: stays until a run has ended, for a command that must not end before it (`ravenseat start <id> --run`).
 * The run itself is the same detached runner. When this command is asked to stop, or whoever started it is gone (a killed
 * `ravenseat` leaves the process it started), the run is asked to stop, and its end is still waited for.
 * @param {{ live: () => boolean, stop: () => void, onStop?: (ask: () => void) => void, parent?: number, parentNow?: () => number,
 *   isAlive?: Function, pollMs?: number }} o live: does the run still go; stop: asks it to stop
 */
async function followRun({ live, stop, onStop = stopSignals, parent = process.ppid, parentNow = () => process.ppid, isAlive, pollMs = POLL_MS }) {
  let asked = false;
  const ask = () => {
    if (asked) return;
    try {
      stop();
      asked = true;
    } catch {
      /* error-ignored: asked again at the next look */
    }
  };
  onStop(ask);
  while (live()) {
    if (parentNow() !== parent || commandGone(parent, isAlive)) ask();
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** Calls `stop` when this process is told to end. */
const stopSignals = (stop) => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
};

/** Asks the runner of a start file to stop. Only that runner reads the request, and it ends only its own client. */
function requestStop(startFile) {
  const p = readObject(startFile);
  const files = p && runFiles(p.report_file, p.attempt_id);
  if (!files || !sameDir(files.start, startFile)) throw new Error('not a run-start file of this runner');
  writeObject(files.stop, { at: new Date().toISOString() });
}

// ---- What `ravenseat wait` reads ------------------------------------------------------------------------------------------

/** The finish file of this attempt: { done, outcome, ... }. One that does not fit the attempt is never done. */
function readFinish(file, taskId, attemptId) {
  const r = readObject(file);
  const fits =
    r?.schema === RUN_SCHEMA && r.task_id === taskId && r.attempt_id === attemptId && Object.hasOwn(OUTCOMES, String(r.outcome)) && r.done === (r.outcome === 'done');
  if (!fits) return { done: false, outcome: 'unreadable', code: null, commits: null, at: stampOf(file) };
  const changed = changesText(r.changed, file);
  return {
    ...(changed ? { changed } : {}),
    done: r.done, outcome: r.outcome, code: Number.isInteger(r.exit_code) ? r.exit_code : null, commits: num(r.commits), at: str(r.finished_at),
    ahead: num(r.ahead), uncommitted: r.uncommitted === true, wrote: str(r.report_status) !== null, says: str(r.error_tail) !== null, // only that there is a text, never the text
    ...(r.outcome === 'quota' && str(r.limit_until) ? { limitUntil: r.limit_until } : {}), // judged as a time only (usageLimit.js waitsUntil)
  };
}

/**
 * Did this run leave a report the pulse has a RECEIVE line for? The pulse's own rule (logic/resume.js deliverySignal: the
 * FIRST line is RESULT status=DONE or PARTIAL), so a run never gets neither line. `wrote`: the finish file says the report
 * is this run's; otherwise it must be written since the launch. `asks`: it has owner questions, as receive reads them.
 * @returns {{ reported: boolean, asks: boolean }}
 */
function leftReport(l, wrote = false) {
  const none = { reported: false, asks: false };
  try {
    const at = Date.parse(l.at ?? '');
    if (!wrote && Number.isFinite(at) && fs.statSync(l.report_file).mtimeMs < at) return none;
    const text = fs.readFileSync(l.report_file, 'utf8');
    if (require('./logic/resume.js').deliverySignal(text) === null) return none;
    const R = require('./logic/results.js');
    return { reported: true, asks: R.trackQuestion({ result: R.parseResult(text) }) !== null };
  } catch {
    return none; // error-ignored: no report that can be read is no delivery
  }
}

/**
 * The open attempts this runner has, from the queue (read only). An attempt is one of ours when its heartbeat file is the
 * runner's own name next to its report; a user's own launcher is left alone. The one rule for "has this builder ended", for
 * `wait` and for the pulse (goneReason). A fresh beat wins over a pid that is not seen: a sandbox can hide the process list.
 * A machine that slept beat nothing, so the proven sleep is taken off the beat's age before a run is called dead.
 * @param {{ tasks?: object[] }} queue
 * @param {{ now?: number, isAlive?: Function, sleeps?: () => object[] }} [o] sleeps: the proven stretches (sleepGap.js)
 * @returns {{ id: string, attempt: string, state: 'live'|'finished'|'dead', done: boolean, outcome: string|null,
 *   fresh?: boolean, reported?: boolean, asks?: boolean, readsOnly?: boolean }[]} fresh: a live run with a fresh beat; reported:
 *   an ended one left a report that is a delivery, asks: with owner questions (leftReport); readsOnly: the task hands in a report only;
 *   goneOff (every run): limits.silentMin is 0, so resume calls no attempt gone; machine: the other machine it runs on (awaitsSync)
 */
function builderRuns(queue, { now = Date.now(), isAlive = require('./pidIdentity.js').holderAlive, sleeps = require('./sleepGap.js').provenSleeps } = {}) {
  const out = [];
  const readsOnly = (t) => require('./taskFields.js').deliveryOf(t) === 'report';
  const goneOff = require('./logic/monitor.js').silentMinFor(queue) === 0;
  for (const t of queue?.tasks ?? [])
    for (const x of t?.attempts ?? []) {
      const l = x?.state === 'running' ? x.launched : null;
      const files = l?.heartbeat_file ? runFiles(l.report_file, x.id) : null;
      if (!files || path.resolve(l.heartbeat_file) !== files.beat) continue;
      const run = { id: t.id, attempt: x.id, file: files.finish, goneOff, ...(l.machine ? { machine: l.machine } : {}) };
      const alive = () => isAlive({ pid: l.pid, started: l.pid_started ?? l.at ?? null });
      const at = Date.parse(readObject(files.beat)?.beatAt ?? l.at ?? '');
      const fresh = Number.isFinite(at) && Math.abs(now - at) <= BEAT_STALE_MS; // a beat that lies ahead is not fresh either
      if (fs.existsSync(files.finish)) {
        // The runner exits right after it wrote the file. Until then the run has not ended: the line for a run that is not
        // done says to close the attempt. The beat ends with the run, so a live pid with an old beat is another program's
        // (Windows and macOS cannot tell, pidIdentity.js), and the finish file counts.
        if (fresh && alive()) out.push({ ...run, state: 'live', fresh, done: false, outcome: null });
        else {
          const end = readFinish(files.finish, t.id, x.id);
          out.push({ ...run, state: 'finished', ...end, ...leftReport(l, end.wrote), readsOnly: readsOnly(t) });
        }
        continue;
      }
      const slept = () => at < now && now - at - require('./sleepGap.js').overlapMs(sleeps(), at, now) <= BEAT_STALE_MS;
      if (fresh || alive()) out.push({ ...run, state: 'live', fresh, done: false, outcome: null });
      else if (slept()) out.push({ ...run, state: 'live', fresh: true, done: false, outcome: null });
      else out.push({ ...run, state: 'dead', done: false, outcome: 'runner-gone', code: null, commits: null, ahead: null, at: str(l.at), ...leftReport(l), readsOnly: readsOnly(t) });
    }
  return out;
}

/** How an ended run ended, in our own words, with the file its error text is in. */
function endText(r, now = Date.now()) {
  const UL = require('./usageLimit.js');
  const limit = UL.waitsUntil(r.limitUntil, now);
  const more = [
    limit === null ? null : `the usage limit resets ${UL.whenText({ until: limit })}, and no new round starts before that`,
    r.outcome === 'crashed' && r.code !== null ? `exit code ${r.code}` : null,
    r.commits > 0 ? `${r.commits} new commit${r.commits === 1 ? '' : 's'}` : null,
    r.uncommitted ? 'uncommitted work in its worktree' : null,
    r.changed ?? null,
    r.says ? `its error text: error_tail in ${r.file}` : null,
  ].filter(Boolean);
  return `${OUTCOMES[r.outcome]}${more.length ? ` (${more.join(', ')})` : ''}`;
}

/**
 * MACH-COUNT-1: may this ended run's work still be on another machine: its follower is gone, or could not bring it home?
 * Then only `machines sync` goes on. A report that lies here already waits for the sync too, which ends the run.
 */
const awaitsSync = (r) => Boolean(r.machine) && (r.outcome === 'runner-gone' || r.outcome === 'not-home');

/**
 * Is what this ended run left for receive? Only a report the pulse has its RECEIVE line for, and then not a code task's
 * failed run whose branch has no commit ahead of the base: receive has nothing to take there. The branch counts, not this
 * attempt: a resumed builder can find its work committed already. A report-only task's delivery is the report itself, and
 * receive puts a report's owner questions to the owner, also without a commit. An unknown count goes to receive too.
 * Not a run that made no commit and left uncommitted work (`uncommitted`) on a branch with earlier rounds' commits: receive
 * would send those to review without the fix. When git could not say what was left, it goes to receive.
 */
const forReceive = (r) => !awaitsSync(r) && r.reported && (r.done || r.outcome === 'partial' || r.readsOnly || (r.ahead === 0 ? r.asks : !r.uncommitted));

/** Why this run (of builderRuns) is gone, or null: it lives, or what it left is for receive. */
function goneReason(r) {
  return !r || r.state === 'live' || forReceive(r) ? null : endText(r);
}

/**
 * Did this task's builder end so that its report is no delivery: gone (goneReason), with a finish file that names
 * uncommitted work, or with work that may still be on another machine (awaitsSync)? The one rule for what receive is offered: cli/tracks.mjs findDeliveries (the pulse, wait, the sweep,
 * the automatic receive) and queue-takeover.mjs. A run that cannot be read or found says nothing, so its report counts:
 * after the temp folder is cleared, the copy kept in the data folder is the delivery. An attempt closed by hand is not read.
 * Never with the GONE check off (limits.silentMin 0): no GONE line comes then, so a hidden report would leave no line at all.
 * @param {object} task
 * @param {object} [o] as in builderRuns, and `limits`: the queue's limits
 */
function endedWithoutDelivery(task, { limits, ...o } = {}) {
  try {
    return builderRuns({ tasks: [task], limits }, o).some((r) => r.state !== 'live' && !r.goneOff && (r.uncommitted || awaitsSync(r)) && goneReason(r) !== null);
  } catch {
    return false; // error-ignored: the report is then judged alone
  }
}

/**
 * The wake lines for the runs that have ended, each with its next command and the key that says it once. A run that ended
 * at the usage limit is said twice: when it ended, with the time to wait for, and after the reset (its key changes then).
 * @returns {{ id: string, key: string, line: string }[]}
 */
function builderItems(runs, { cli, scratch = null, now = Date.now() }) {
  const UL = require('./usageLimit.js');
  return runs
    .filter((r) => r.state !== 'live')
    .map((r) => {
      // A report that does not say DONE goes through receive too: it reads what is left and prints the way on. So does a
      // failed run that left a delivery (the pulse says RECEIVE for it as well).
      // Any other end is for resume alone, as in the GONE line: it ends the attempt of a builder that is gone, and saves the
      // uncommitted work and frees the worktree only then, never after a close. With the GONE check off (limits.silentMin 0)
      // resume refuses the running attempt, so there it is closed first.
      const at = scratch ? ` --scratchpad ${scratch}` : '';
      const resume = `${cli} resume ${r.id} --reason context${at}`;
      const again = r.goneOff
        ? `commit what is left in its worktree, then ${cli} attempt close ${r.id} --outcome interrupted, then ${resume}`
        : `${resume} (it ends the attempt, saves uncommitted work as one WIP commit and goes on)`;
      const receives = r.done || r.outcome === 'partial' || forReceive(r); // starts nothing, so it waits for no reset
      const next = awaitsSync(r) ? require('./logic/attempt.js').syncStep(r.id, cli) : receives ? `${cli} receive ${r.id}${at}` : UL.afterReset(again, r.limitUntil, now);
      const reset = r.limitUntil && !receives && UL.waitsUntil(r.limitUntil, now) === null;
      return {
        id: r.id,
        key: `builder ${r.id} ${r.attempt} ${r.outcome} ${r.at ?? ''}${reset ? ' reset' : ''}`,
        line: `BUILDER ${r.done ? 'DONE' : 'NOT DONE'} ${r.id}: ${endText(r, now)}. Next: ${next}`,
      };
    });
}

module.exports = {
  RUNNER,
  RUN_LIMIT_MS,
  OUTCOMES,
  appendEvent,
  FAILURES,
  failureOf,
  runFiles,
  settingsWhy,
  takeBranch,
  commitWork,
  uncommitted,
  checkStart,
  readObject,
  jsonRow,
  lineProcess,
  jsonLines,
  errorTail,
  changesText,
  verdict,
  runBuilder,
  launchRun,
  placeFiles,
  runStarted,
  commandGone,
  followRun,
  stopSignals,
  requestStop,
  builderRuns,
  endText,
  awaitsSync,
  goneReason,
  endedWithoutDelivery,
  builderItems,
};
