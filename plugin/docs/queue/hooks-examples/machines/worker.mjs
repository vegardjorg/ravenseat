// =============================================================
// worker.mjs: the one file of ours on another machine (plugin `machines`, MACH-WORKER-1).
//
// Main calls it over SSH as `node ~/.ravenseat-worker/<main id>/worker.mjs <verb> [run id]`, with one JSON object on
// stdin. Each answer line is `RVS1 ` and then JSON, since a login shell can print text of its own. The first answer has
// ok: true, or ok: false with a code and why; the exit code is 0 or 1. Node built-ins only, no install, no server, no
// open port, no shell. For macOS and Linux.
//
//   check             versions, the clients found, signed in or not, the system, the PATH, the account's name, signs of a
//                     normal account
//   stats             how loaded it is, and its runs. It writes nothing
//   prepare           { project }: makes the bare repo main pushes to. Gives the full paths `repo` and `runs`
//   start <run>       { project, branch, base, mission, program, args, author: { name, email }, list }: worktree and client. With
//                     list: true the run goes on the list here, and starts when there is a place for it
//   list              { at_once, runs }: how many may run at once, and each run's status. It starts the next one when there is a place
//   limit             { at_once }: sets how many of the list run at once
//   read <run>        { from }: events.jsonl from that byte until the run ends: { at, next, data (base64) }, a line
//                     { next, alive: true } when nothing came for a while, and last { end: true, next, state }
//   state <run>       state.json, after a look at whether the run is still there
//   stop <run>        ends the client and what it started, also in a session of its own, softly and after 10 s hard. One that
//                     waits is taken off the list
//   report <run>      report.md, at most 1 MB
//   clean <run>       removes a run that has ended, with its worktree and its branch
//   uninstall         { known }: removes our folder for this main; refused while a run is going, and (code left, with `runs`)
//                     while there is a run with work in it that is not named in `known`
//
// A run whose client has ended but whose end cannot be written since the disk is full: each verb that looks at it says
// `disk-full`. The end is written at the first look after there is space.
//
// The folder: repos/<project>.git and runs/<run>/ with tree/, mission.md, report.md, events.jsonl, stderr.log,
// state.json, stop (a stop was asked for, and which processes it ends), and for this file only start.json (what to undo, the author, the branches before it) and procs.json (which processes are ours).
// A run that waits has `order.json` too: what to start. limit.json beside runs/ is how many may run at once.
//
// THE LIST: a run that waits is a folder with status `waiting`. The supervisor of a run that has ended starts the next one, so
// the list goes on with nobody connected. Only one process looks at the list at a time (withLock). When the machine restarts, or
// a supervisor is killed, the next call from main starts the list again.
//
// Who lives how long: `start` starts a supervisor in its own session, and the supervisor starts the client in another. So
// neither ends with the SSH connection, and the client's group can be ended without ending the supervisor.
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const LIMIT_MS = 4 * 60 * 60 * 1000;
const GRACE_MS = 10_000;
const PIECE_BYTES = 48 * 1024;
const REPORT_BYTES = 1024 * 1024;
/** How often `read` looks whether the run is still there (a process start each time on macOS), and how long it is silent. */
const LOOK_MS = 5000;
const ALIVE_MS = 15_000;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/;
const AT_ONCE_MAX = 20;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A refusal or failure with a word main can act on. `more` goes into the answer. */
class Refused extends Error {
  constructor(code, why, more = {}) {
    super(why);
    this.code = code;
    this.more = more;
  }
}

/** No space, or the account's quota is used up: from the system or in git's words. */
const isFull = (e) => e.code === 'ENOSPC' || e.code === 'EDQUOT' || /no space left on device|disk quota exceeded/i.test(e.message);

// ---- Files ----------------------------------------------------------------------------------------------------------------

/** Whole or not at all: a reader, or a full disk, never leaves half a file under the real name. */
function writeWhole(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(temp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    for (let tries = 0; ; tries++) {
      try {
        fs.renameSync(temp, file);
        break;
      } catch (e) {
        // Only on Windows (the tests) does a reader stand in the way, for a moment.
        if (process.platform !== 'win32' || tries >= 100) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw e;
  }
}

/** The JSON in a file, or null when there is no such file. Anything else that is wrong is thrown. */
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  return JSON.parse(text);
}

const remove = (target) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

// ---- Processes ------------------------------------------------------------------------------------------------------------

/** What Linux says about a process, or null when there is none: { ppid, pgid, start }. */
function statOf(pid) {
  let stat;
  try {
    stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ESRCH') return null;
    throw e;
  }
  // The program's name is in parentheses and can hold spaces: count from the last one. Field 3 is the state, 22 the start.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return fields[0] === 'Z' || fields[0] === 'X' ? null : { ppid: Number(fields[1]), pgid: Number(fields[2]), start: fields[19] };
}
const bootId = () => fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();

/** Runs ps with the same words and clock each time. One -o for each column: a `=` can take the rest of its argument as the title. */
function ps(columns, which) {
  const r = spawnSync('ps', [...columns.flatMap((c) => ['-o', `${c}=`]), ...which], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
  if (r.error || (r.status !== 0 && r.stderr.trim())) throw new Error(`ps could not look at the processes: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout;
}

/**
 * When the process with this pid was born, as text that no later process with the same pid can have; null when there is
 * none (one that has ended and waits to be collected counts as none). Throws when it cannot be told.
 */
export function bornOf(pid, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  if (platform === 'linux') {
    const stat = statOf(pid);
    return stat && `${bootId()}:${stat.start}`;
  }
  if (platform === 'win32') {
    // Not a supported worker: enough to start and follow a run in the tests. `stop` refuses, since this proves no birth.
    return signalGroup(pid, 0) ? 'alive' : null;
  }
  const line = ps(['state', 'lstart'], ['-p', String(pid)]).trim();
  if (!line || line.startsWith('Z')) return null;
  return line.replace(/^\S+\s+/, '');
}

const who = (pid) => ({ pid, born: bornOf(pid) });
const isThere = (p) => Boolean(p?.born) && bornOf(p.pid) === p.born;

/** Signals the group `pid` leads. False when nothing in it can be signalled. */
function signalGroup(pid, signal) {
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, signal);
    return true;
  } catch (e) {
    if (e.code === 'ESRCH' || e.code === 'EPERM') return false;
    throw e;
  }
}

/** The lines of ps with pid, ppid, pgid, state and lstart, as processes() gives them. */
export const psProcesses = (text) =>
  text.split('\n').flatMap((line) => {
    const [, pid, ppid, pgid, state, born] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*\S)/.exec(line) ?? [];
    return pid && !state.startsWith('Z') ? [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), born }] : [];
  });

/** The processes here: { pid, ppid, pgid, born }, `born` as bornOf gives it. Each is one read, so its parent and its birth belong together. */
function processes() {
  if (process.platform === 'win32') return [];
  if (process.platform !== 'linux') return psProcesses(ps(['pid', 'ppid', 'pgid', 'state', 'lstart'], ['-A']));
  const boot = bootId();
  return fs.readdirSync('/proc').flatMap((name) => {
    const stat = /^\d+$/.test(name) && statOf(name);
    return stat ? [{ pid: Number(name), ppid: stat.ppid, pgid: stat.pgid, born: `${boot}:${stat.start}` }] : [];
  });
}

/**
 * Those of `all` that come from `roots` ({ pid, born }): the roots that are still there, what they started, and what is in a
 * group with one of these. The client leads a session of its own, and a group is never in two sessions, so such a group has only
 * processes of the run. A root whose pid is another process now gives nothing.
 */
export function familyOf(roots, all) {
  const found = new Set(all.filter((p) => roots.some((r) => r.born && r.pid === p.pid && r.born === p.born)));
  for (let size = -1; size !== found.size; ) {
    size = found.size;
    const pids = new Set([...found].map((p) => p.pid));
    const groups = new Set([...found].map((p) => p.pgid));
    for (const p of all) if (pids.has(p.ppid) || groups.has(p.pgid)) found.add(p);
  }
  return [...found];
}

/**
 * Ends the client's group and the groups of all it has started: asks first, and ends what is left after the grace. The caller has
 * checked that `client` is ours. A process whose parent had ended before we looked cannot be shown to be ours, and is left alone.
 * Gives why the processes could not be looked at, or null; the client's own group is ended then too.
 * @param {{ pid: number, born: string }} client
 * @param {{ also?: object[], before?: (seen: object) => void, list?: Function, signal?: Function }} [o] also: more processes of the
 *   run, known from before. before: called ahead of the first signal with { started, unseen }. list and signal: for the tests
 */
export async function endRun(client, graceMs, { also = [], before = () => {}, list = processes, signal = signalGroup } = {}) {
  const known = new Map([...also, client].map(({ pid, born }) => [pid, { pid, born }]));
  let unseen = null;
  let reused = false; // the client has ended, and its pid is another process now
  const look = () => {
    try {
      const all = list();
      reused = all.some((p) => p.pid === client.pid && p.born !== client.born);
      const family = familyOf([...known.values()], all);
      for (const { pid, born } of family) known.set(pid, { pid, born });
      return family.map((p) => p.pgid).filter((g) => g > 1);
    } catch (e) {
      unseen ??= e.message;
      return [];
    }
  };
  const first = look();
  // Not in the list: its group is asked all the same, since what it started can still live.
  const left = new Set(reused ? first : [client.pid, ...first]);
  before({ started: [...known.values()], unseen });
  for (const g of left) if (!signal(g, 'SIGTERM')) left.delete(g);
  for (const until = Date.now() + graceMs; left.size && Date.now() < until; ) {
    await sleep(100);
    for (const g of left) if (!signal(g, 0)) left.delete(g);
  }
  // Also what one that did not end has started in the meantime.
  const last = look();
  if (reused) left.delete(client.pid);
  for (const g of new Set([...left, ...last])) signal(g, 'SIGKILL');
  return unseen;
}

// ---- git ------------------------------------------------------------------------------------------------------------------

/** The environment without git settings of the caller, and with the author main gave. */
function gitEnv(author) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')));
  if (!author) return env;
  return { ...env, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
}

/** Runs git with hooks and the file monitor off. Gives { status, out, err }; throws when git could not run. */
function runGit(cwd, args, author) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    env: { ...gitEnv(author), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  });
  if (r.error) throw new Error(`git could not run: ${r.error.message}`);
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

/** The same, for a call that must work: its output, or an error with git's own words. */
function mustGit(ctx, cwd, args, author) {
  const r = ctx.git(cwd, args, author);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.err || `exit ${r.status}`).slice(-2000)}`);
  return r.out;
}

/** The commit a ref points to, or null when there is no such ref. */
function tipOf(ctx, cwd, branch) {
  const r = ctx.git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  if (r.status === 0) return r.out;
  if (r.err) throw new Error(`git rev-parse failed: ${r.err.slice(-2000)}`);
  return null;
}

// ---- A run ----------------------------------------------------------------------------------------------------------------

/** What the verbs work with. `over`: another folder, git or time limit, for the tests. */
export function makeContext(over = {}) {
  const self = over.self ?? SELF;
  const root = path.dirname(self);
  // uninstall removes this folder, so nothing works from a place that is not ours.
  if (path.basename(path.dirname(root)) !== '.ravenseat-worker') throw new Refused('place', 'this file must be in ~/.ravenseat-worker/<main id>/');
  return { self, root, home: os.homedir(), env: process.env, git: runGit, write: writeWhole, run: spawnSync, limitMs: LIMIT_MS, graceMs: GRACE_MS, say, ...over };
}

function checkName(value, what) {
  if (typeof value !== 'string' || !NAME.test(value)) throw new Refused('input', `${what} is missing or has characters that are not allowed`);
  return value;
}
const repoOf = (ctx, project) => path.join(ctx.root, 'repos', `${checkName(project, 'project')}.git`);
const runDir = (ctx, run) => path.join(ctx.root, 'runs', checkName(run, 'the run id'));

/**
 * What is in a run's folder now: none, run (with its state), starting, or half (a start that was cut off before the
 * client could begin, or a clean that was).
 */
function lookAt(dir) {
  if (!fs.existsSync(dir)) return { kind: 'none' };
  const state = readJson(path.join(dir, 'state.json'));
  if (state) return { kind: 'run', state };
  const alive = isThere(readJson(path.join(dir, 'start.json'))?.starter) || isThere(readJson(path.join(dir, 'procs.json'))?.supervisor);
  // It may have been written while we looked.
  const now = readJson(path.join(dir, 'state.json'));
  return now ? { kind: 'run', state: now } : { kind: alive ? 'starting' : 'half' };
}

/** All branches of a repo and its newest stash, each as `<commit> <ref>`. */
const refsOf = (ctx, cwd, author) => mustGit(ctx, cwd, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/stash'], author).split('\n').filter(Boolean);

/**
 * Names the commits of this run that its branch does not have, since they do not come home: where a HEAD without a branch is
 * (`clean` deletes those), and on a branch or in a stash that is new or has moved since the start (those stay in the repo).
 * Null when there are none. The repo is shared, so a new branch or stash made by another run at the same time is named too:
 * rather once too often than not at all.
 */
function strayWork(ctx, dir, tree, { branch, refs = [], author }) {
  const others = fs
    .readdirSync(path.dirname(dir), { withFileTypes: true })
    .filter((e) => e.isDirectory() && NAME.test(e.name) && e.name !== path.basename(dir)) // a loose file is no run
    .map(({ name: run }) =>`refs/heads/${readJson(path.join(dir, '..', run, 'start.json'))?.branch}`);
  const places = refsOf(ctx, tree, author)
    .filter((line) => !refs.includes(line))
    .map((line) => line.split(' '))
    .filter(([, ref]) => ref !== `refs/heads/${branch}` && !others.includes(ref))
    .map(([sha, ref]) => [sha, ref === 'refs/stash' ? 'git stash' : ref.slice('refs/heads/'.length)]);
  if (!ctx.git(tree, ['symbolic-ref', '--quiet', 'HEAD']).out) places.push(['HEAD', 'no branch']);
  const found = places.map(([sha, name]) => [name, mustGit(ctx, tree, ['rev-list', '--count', sha, '--not', `refs/heads/${branch}`], author)]).filter(([, count]) => count !== '0');
  return found.length ? `commits that are not on the task's branch: ${found.map(([name, count]) => (name === 'git stash' ? name : `${name} (${count})`)).join(', ')}` : null;
}

/** What the stop noted: null when none was asked for, else { started, unseen }, both missing when it could not note them. */
function stopNote(dir) {
  try {
    return readJson(path.join(dir, 'stop'));
  } catch (e) {
    if (e instanceof SyntaxError) return {}; // empty: asked for, on a full disk
    throw e;
  }
}

/**
 * Writes the end of a run. Work that is not committed is saved as one commit, except after a clean run. Throws when the disk is
 * full, also when it is git that says so: then nothing is written, and the next look at the run tries again.
 */
function finish(ctx, dir, { exit_code = null, signal = null, reason, unseen = stopNote(dir)?.unseen }) {
  const info = readJson(path.join(dir, 'start.json'));
  const { author, branch } = info;
  const state = readJson(path.join(dir, 'state.json'));
  const tree = path.join(dir, 'tree');
  const git = (...args) => mustGit(ctx, tree, args, author);
  let uncommitted = null; // could not be told
  let problem;
  let tip = null;
  try {
    uncommitted = git('status', '--porcelain') !== '';
    if (uncommitted && reason !== 'done') {
      const at = ctx.git(tree, ['symbolic-ref', '--quiet', 'HEAD']).out;
      if (at !== `refs/heads/${branch}`) {
        if (git('rev-parse', 'HEAD') !== tipOf(ctx, tree, branch)) throw new Error('the worktree is not on the branch of the task, so what was not committed is left as it is');
        git('symbolic-ref', 'HEAD', `refs/heads/${branch}`);
      }
      // Nothing of the run is alive, so a lock in its own worktree is left over from a git that was ended.
      fs.rmSync(path.resolve(tree, git('rev-parse', '--git-path', 'index.lock')), { force: true });
      git('add', '-A');
      git('commit', '--no-verify', '-q', '-m', `WIP: ${state.run} (${reason})`);
      uncommitted = git('status', '--porcelain') !== '';
    }
  } catch (e) {
    if (isFull(e)) throw e;
    problem = e.message;
  }
  try {
    tip = tipOf(ctx, tree, branch);
    if (tip) problem ??= strayWork(ctx, dir, tree, info) ?? undefined;
  } catch (e) {
    problem ??= e.message;
  }
  if (unseen) problem = `${problem ? `${problem}; ` : ''}what the client started in a session of its own may still run: ${unseen}`;
  const ended = { ...state, status: 'ended', exit_code, signal, reason, tip, uncommitted, ended_at: new Date().toISOString(), ...(problem && { problem }) };
  ctx.write(path.join(dir, 'state.json'), JSON.stringify(ended));
  return ended;
}

/** One at a time in a run's folder; a lock whose holder is gone is taken over. */
async function withLock(dir, work) {
  const file = path.join(dir, 'end.lock');
  const me = JSON.stringify(who(process.pid));
  for (let halfSeen = 0; ; ) {
    try {
      fs.writeFileSync(file, me, { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') {
        fs.rmSync(file, { force: true }); // on a full disk the file is made, and what is in it is not
        throw e;
      }
    }
    await sleep(100);
    try {
      const holder = readJson(file);
      if (holder && !isThere(holder)) fs.rmSync(file, { force: true });
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      // Half written: whole on the next look, unless its writer died there.
      if (++halfSeen > 50) fs.rmSync(file, { force: true });
    }
  }
  try {
    return await work();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** lookAt, and a run whose supervisor and client are both gone without an end gets one: the machine restarted, it was killed, or the disk was full. */
async function settle(ctx, dir) {
  const seen = lookAt(dir);
  if (seen.kind !== 'run' || seen.state.status !== 'running') return seen; // one that waits has no process, and has not ended
  const procs = readJson(path.join(dir, 'procs.json'));
  if (isThere(procs?.supervisor) || isThere(procs?.client)) return seen;
  try {
    return await withLock(dir, () => {
      const now = lookAt(dir);
      if (now.kind !== 'run' || now.state.status !== 'running') return now;
      return { kind: 'run', state: finish(ctx, dir, { reason: stopNote(dir) ? 'stopped' : 'crashed' }) };
    });
  } catch (e) {
    if (!isFull(e)) throw e;
    throw new Refused('disk-full', `the disk there is full, so the end of ${path.basename(dir)} cannot be written. Its client has ended, and nothing was deleted. Make space on that machine, and its work can come home`);
  }
}

/** The state of a run that must exist. */
async function stateOf(ctx, dir) {
  const seen = await settle(ctx, dir);
  if (seen.kind === 'run') return seen.state;
  if (seen.kind === 'starting') throw new Refused('starting', 'this run is just being started');
  throw new Refused('no-run', 'there is no such run here');
}

/** Removes a run's folder and its worktree, and sets the branch to `branchTo` (null: removes it) if it is still at `branchAt`. */
function dropRun(ctx, dir, { branchAt, branchTo = null } = {}) {
  const info = readJson(path.join(dir, 'start.json'));
  remove(path.join(dir, 'tree'));
  if (info) {
    const repo = repoOf(ctx, info.project);
    mustGit(ctx, repo, ['worktree', 'prune']);
    if (branchAt && branchAt !== branchTo && tipOf(ctx, repo, info.branch) === branchAt) {
      mustGit(ctx, repo, branchTo ? ['update-ref', `refs/heads/${info.branch}`, branchTo, branchAt] : ['update-ref', '-d', `refs/heads/${info.branch}`, branchAt]);
    }
  }
  remove(dir);
}

/** Undoes a start whose client never ran. */
function undoStart(ctx, dir) {
  const info = readJson(path.join(dir, 'start.json'));
  dropRun(ctx, dir, { branchAt: info?.base, branchTo: info?.before ?? null });
}

// ---- The list ---------------------------------------------------------------------------------------------------------------

const runsRoot = (ctx) => path.join(ctx.root, 'runs');
const runNames = (ctx) => (fs.existsSync(runsRoot(ctx)) ? fs.readdirSync(runsRoot(ctx)).filter((n) => NAME.test(n)) : []);
/** Where main puts the start commit: no branch, so the end of another run does not take it for work of its own. */
const sentRef = (run) => `refs/ravenseat/sent/${run}`;

/** How many runs of the list may go at once. */
function atOnce(ctx) {
  const n = readJson(path.join(ctx.root, 'limit.json'))?.at_once;
  return Number.isInteger(n) && n >= 1 && n <= AT_ONCE_MAX ? n : 1;
}

/** Has a process taken this run already? Also one that waits by its state: whoever started its supervisor can have been killed. */
const isTaken = (dir) => {
  const procs = readJson(path.join(dir, 'procs.json'));
  return isThere(procs?.supervisor) || isThere(procs?.client);
};

/** The runs that go now, and those that wait, the first first. A folder that cannot be read counts as one that goes. */
function places(ctx) {
  const going = [];
  const waiting = [];
  for (const run of runNames(ctx)) {
    const dir = runDir(ctx, run);
    try {
      const seen = lookAt(dir);
      if (seen.kind === 'starting') going.push(run);
      if (seen.kind !== 'run' || seen.state.status === 'ended') continue;
      if (isTaken(dir)) going.push(run);
      else if (seen.state.status === 'waiting') waiting.push({ run, dir, state: seen.state });
    } catch {
      going.push(run); // error-ignored: rather one place too few than one client too many
    }
  }
  return { going, waiting: waiting.sort((a, b) => a.state.place - b.state.place) };
}

/** Refuses a branch that has commits here which are not home. */
function checkBranch(ctx, repo, branch, base) {
  const before = tipOf(ctx, repo, branch);
  if (before && ctx.git(repo, ['merge-base', '--is-ancestor', before, base]).status !== 0) {
    throw new Refused('branch', 'the branch here has commits that the start commit does not have: bring them home first');
  }
  return before;
}

/** The worktree and the client of a run whose folder is there. */
async function begin(ctx, run, dir, { branch, base, repo }, order) {
  remove(path.join(dir, 'tree')); // of a start that was cut off
  mustGit(ctx, repo, ['worktree', 'prune']);
  mustGit(ctx, repo, ['worktree', 'add', '-q', '-B', branch, path.join(dir, 'tree'), base]);
  ctx.git(repo, ['update-ref', '-d', sentRef(run)]);
  await startSupervisor(ctx, run, dir, order);
}

/** Starts what waits, for as long as there is a place. One that cannot start gets an end that says why, and the next one is tried. */
async function startNext(ctx) {
  if (!runNames(ctx).length) return;
  await withLock(ctx.root, async () => {
    for (;;) {
      const { going, waiting } = places(ctx);
      if (!waiting.length || going.length >= atOnce(ctx)) return;
      const [{ run, dir, state }] = waiting;
      try {
        const info = readJson(path.join(dir, 'start.json'));
        const repo = repoOf(ctx, info.project);
        const before = checkBranch(ctx, repo, info.branch, info.base);
        // What is in the repo now, not when it was sent: other runs have ended since.
        ctx.write(path.join(dir, 'start.json'), JSON.stringify({ ...info, before, refs: refsOf(ctx, repo, info.author) }));
        await begin(ctx, run, dir, { ...info, repo }, { ...readJson(path.join(dir, 'order.json')), limitMs: ctx.limitMs, graceMs: ctx.graceMs });
      } catch (e) {
        if (isFull(e)) return; // it waits until there is space, and the next look tries again
        ctx.write(path.join(dir, 'state.json'), JSON.stringify({ ...state, status: 'ended', reason: 'failed', tip: state.base, uncommitted: false, not_started: e.message, ended_at: new Date().toISOString() }));
      }
    }
  });
}

/** Each run with its status. A place that is free is filled first. */
async function list(ctx) {
  await startNext(ctx);
  const runs = runNames(ctx).map((run) => {
    try {
      const seen = lookAt(runDir(ctx, run));
      return { run, status: seen.kind === 'run' ? seen.state.status : seen.kind };
    } catch {
      return { run, status: 'unreadable' }; // error-ignored: said as the status
    }
  });
  return { at_once: atOnce(ctx), runs };
}

async function limit(ctx, _run, { at_once }) {
  if (!Number.isInteger(at_once) || at_once < 1 || at_once > AT_ONCE_MAX) throw new Refused('input', `at_once must be a number from 1 to ${AT_ONCE_MAX}`);
  ctx.write(path.join(ctx.root, 'limit.json'), JSON.stringify({ at_once }));
  return list(ctx);
}

/** Takes a run that waits off the list. Null when it does not wait any more. */
function takeOff(ctx, run, dir) {
  return withLock(ctx.root, () => {
    const { state } = lookAt(dir);
    if (state?.status !== 'waiting' || isTaken(dir)) return null;
    ctx.git(repoOf(ctx, readJson(path.join(dir, 'start.json')).project), ['update-ref', '-d', sentRef(run)]);
    remove(dir);
    return { ...state, status: 'ended', reason: 'stopped', tip: state.base, uncommitted: false, not_started: 'it was taken off the list before it began' };
  });
}

// ---- The verbs --------------------------------------------------------------------------------------------------------------

/**
 * Each client's own command that says whether it is signed in, and the variables that sign it in without a saved login. `exit`:
 * exit code 1 is its no, whatever it prints, and a variable needs a setting too: with one, only the no is unsure.
 */
const CLIENTS = {
  claude: { program: 'claude', ask: ['auth', 'status'], keys: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] },
  codex: { program: 'codex', ask: ['login', 'status'], keys: ['OPENAI_API_KEY', 'CODEX_API_KEY'] },
  antigravity: { program: 'agy', ask: ['login', '--status'], keys: ['GEMINI_API_KEY', 'AGY_ADC_AUTH'], exit: true },
};
const SIGNED_OUT = /not (?:logged|signed) in|"loggedIn"\s*:\s*false/i;

/** Only names, version numbers, the PATH and yes, no or unknown: never what a file or a client says. */
function check(ctx) {
  const ask = (program, args) => ctx.run(program, args, { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: ctx.env });
  const versionOf = (r) => (!r.error && r.status === 0 && /\d{1,5}(?:\.\d{1,5}){1,3}/.exec(r.stdout)?.[0]) || null;
  const signedIn = ({ program, ask: args, keys, exit }) => {
    const key = keys.some((k) => ctx.env[k]);
    if (key && !exit) return 'unknown';
    const r = ask(program, args);
    if (exit) return r.error || ![0, 1].includes(r.status) || (key && r.status === 1) ? 'unknown' : r.status === 0 ? 'yes' : 'no';
    if (SIGNED_OUT.test(`${r.stdout ?? ''}\n${r.stderr ?? ''}`)) return 'no';
    return !r.error && r.status === 0 ? 'yes' : 'unknown';
  };
  const clients = {};
  for (const [id, c] of Object.entries(CLIENTS)) {
    const r = ask(c.program, ['--version']);
    clients[id] = r.error?.code === 'ENOENT' ? { found: 'no' } : { found: 'yes', version: versionOf(r), signed_in: signedIn(c) };
  }
  const has = (look) => {
    try {
      return look() ? 'yes' : 'no';
    } catch (e) {
      return e.code === 'ENOENT' ? 'no' : 'unknown';
    }
  };
  const gh = ctx.env.GH_CONFIG_DIR || path.join(ctx.env.XDG_CONFIG_HOME || path.join(ctx.home, '.config'), 'gh');
  return {
    list: true, // this file has a list; one from before says nothing
    git: versionOf(ask('git', ['--version'])),
    node: process.versions.node,
    clients,
    account: os.userInfo().username,
    platform: process.platform, // which help line fits
    path: ctx.env.PATH ?? '', // where we looked for a client that was not found
    signs: {
      ssh_keys: has(() => fs.readdirSync(path.join(ctx.home, '.ssh')).some((f) => f.startsWith('id_') || f.endsWith('.pub'))),
      github_login: has(() => fs.statSync(path.join(gh, 'hosts.yml')).size > 0),
    },
  };
}

/** One run for `stats`: { run, status, started_at, commits }. It is only looked at: unlike `state`, no end is written here. */
function glance(ctx, run) {
  const dir = path.join(ctx.root, 'runs', run);
  let seen;
  try {
    seen = lookAt(dir);
    if (seen.kind !== 'run') return { run, status: seen.kind };
    const { status, started_at } = seen.state;
    if (status !== 'running') return { run, status, started_at };
    const procs = readJson(path.join(dir, 'procs.json'));
    if (!isThere(procs?.supervisor) && !isThere(procs?.client)) return { run, status: 'gone', started_at };
  } catch {
    return { run, status: 'unreadable' }; // error-ignored: said as the status, and the other runs are still told
  }
  let commits = null; // could not be counted
  try {
    const { base, branch } = readJson(path.join(dir, 'start.json'));
    const count = Number(mustGit(ctx, path.join(dir, 'tree'), ['rev-list', '--count', `${base}..refs/heads/${branch}`]));
    if (Number.isSafeInteger(count)) commits = count;
  } catch {
    // error-ignored: it stays null, and the run is still told
  }
  return { run, status: 'running', started_at: seen.state.started_at, commits };
}

/** Load, cores, memory and disk in bytes, and the runs. Only numbers, names and times. */
function stats(ctx) {
  const runs = path.join(ctx.root, 'runs');
  let disk = null; // could not be told
  try {
    const d = fs.statfsSync(ctx.root);
    disk = { free: d.bavail * d.bsize, total: d.blocks * d.bsize };
  } catch {
    // error-ignored: it stays null
  }
  return {
    platform: process.platform, // what "free" means for the memory
    load: os.loadavg()[0],
    cores: os.cpus().length,
    memory: { free: os.freemem(), total: os.totalmem() },
    disk,
    runs: (fs.existsSync(runs) ? fs.readdirSync(runs) : []).filter((n) => NAME.test(n)).map((run) => glance(ctx, run)),
  };
}

function prepare(ctx, _run, { project }) {
  const repo = repoOf(ctx, project);
  const runs = path.join(ctx.root, 'runs');
  fs.chmodSync(ctx.root, 0o700);
  fs.mkdirSync(runs, { recursive: true });
  fs.mkdirSync(path.dirname(repo), { recursive: true });
  mustGit(ctx, ctx.root, ['init', '--bare', '-q', '--template=', repo]);
  return { repo, runs };
}

function checkStart(input) {
  const text = (v) => typeof v === 'string' && v !== '' && !v.includes('\0');
  const { branch, base, mission, program, args, author } = input;
  if (!text(branch) || branch.startsWith('-')) throw new Refused('input', 'branch is missing or not allowed');
  if (typeof base !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) throw new Refused('input', 'base must be a full commit id');
  if (!text(mission)) throw new Refused('input', 'mission is missing');
  if (!text(program) || program.startsWith('-')) throw new Refused('input', 'program is missing or not allowed');
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string' && !a.includes('\0'))) throw new Refused('input', 'args must be a list of texts');
  if (![author?.name, author?.email].every((v) => text(v) && !/[<>\r\n]/.test(v))) throw new Refused('input', 'author needs a name and an email');
}

export async function start(ctx, run, input) {
  const dir = runDir(ctx, run);
  const repo = repoOf(ctx, input.project);
  checkStart(input);
  const { project, branch, base, mission, program, args, author } = input;
  const exists = () => new Refused('exists', 'this run was started before, so nothing was started now');

  const seen = lookAt(dir);
  if (seen.kind === 'half') undoStart(ctx, dir);
  else if (seen.kind !== 'none') throw exists();

  if (!fs.existsSync(repo)) throw new Refused('not-prepared', 'the repo of this project is not here: run prepare first');
  mustGit(ctx, repo, ['check-ref-format', '--branch', branch]);
  if (ctx.git(repo, ['cat-file', '-e', `${base}^{commit}`]).status !== 0) throw new Refused('no-commit', 'the start commit is not here: push it first');
  const before = checkBranch(ctx, repo, branch, base);
  const order = { program, args };

  // The folder appears under its real name with start.json in it, so two starts at once cannot both have it, and one that
  // is cut off can be told from one that is going.
  const fresh = path.join(ctx.root, 'runs', `.new-${run}-${process.pid}`);
  try {
    fs.mkdirSync(fresh, { recursive: true });
    ctx.write(path.join(fresh, 'start.json'), JSON.stringify({ project, branch, base, before, refs: refsOf(ctx, repo, author), author, starter: who(process.pid) }));
    if (input.list) {
      ctx.write(path.join(fresh, 'mission.md'), mission);
      ctx.write(path.join(fresh, 'order.json'), JSON.stringify(order));
      const place = Math.max(0, ...places(ctx).waiting.map((x) => x.state.place)) + 1;
      ctx.write(
        path.join(fresh, 'state.json'),
        JSON.stringify({ v: 1, run, status: 'waiting', place, exit_code: null, signal: null, reason: null, tip: null, base, uncommitted: null, started_at: null, ended_at: null }),
      );
    }
    fs.renameSync(fresh, dir);
  } catch (e) {
    remove(fresh);
    throw fs.existsSync(dir) ? exists() : e;
  }
  if (input.list) {
    await startNext(ctx);
    return { state: await stateOf(ctx, dir) };
  }
  try {
    ctx.write(path.join(dir, 'mission.md'), mission);
    await begin(ctx, run, dir, { branch, base, repo }, { ...order, limitMs: ctx.limitMs, graceMs: ctx.graceMs });
  } catch (e) {
    try {
      undoStart(ctx, dir);
    } catch (e2) {
      e.message += ` (and the half run could not be removed: ${e2.message})`;
    }
    throw e;
  }
  return { state: await stateOf(ctx, dir) };
}

/** Starts this file again as the supervisor. Resolves when the client runs; when it does not, the supervisor has ended. */
async function startSupervisor(ctx, run, dir, order) {
  const log = fs.openSync(path.join(dir, 'stderr.log'), 'a', 0o600);
  let child;
  try {
    child = spawn(process.execPath, [ctx.self, '_supervise', run], { cwd: ctx.root, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', log, 'ipc'], env: ctx.env });
  } finally {
    fs.closeSync(log);
  }
  let answer = null;
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    // Both: an answer sent just before the end can come after 'exit', but never after 'disconnect'.
    Promise.all(['exit', 'disconnect'].map((name) => new Promise((r) => child.once(name, r)))).then(resolve);
    child.once('message', (m) => {
      answer = m;
      if (m.ok) resolve();
    });
  });
  done.catch(() => {}); // error-ignored: awaited below, also when writing procs.json throws first
  try {
    if (child.pid) ctx.write(path.join(dir, 'procs.json'), JSON.stringify({ supervisor: who(child.pid) }));
  } catch (e) {
    child.disconnect(); // without its order it ends
    await done;
    throw e;
  }
  if (child.pid) child.send(order, () => {}); // error-ignored: when it is gone, 'exit' says so
  await done;
  if (!answer?.ok) throw new Error(answer?.why ?? 'the supervisor ended before the client was started');
  child.disconnect();
  child.unref();
}

/** The process that stays with the client: starts it, ends it at the time limit, and writes how it ended. */
async function supervise(ctx, run) {
  const order = await new Promise((resolve) => {
    process.once('message', resolve);
    process.once('disconnect', () => resolve(null));
  });
  if (!order) return;
  const answer = (m) => new Promise((resolve) => (process.connected ? process.send(m, () => resolve()) : resolve())); // main may be gone: the run goes on
  const dir = runDir(ctx, run);
  const { base, author } = readJson(path.join(dir, 'start.json'));
  const { supervisor } = readJson(path.join(dir, 'procs.json'));
  let client;
  let known;
  let ended;
  try {
    ctx.write(
      path.join(dir, 'state.json'),
      JSON.stringify({ v: 1, run, status: 'running', exit_code: null, signal: null, reason: null, tip: null, base, uncommitted: null, started_at: new Date().toISOString(), ended_at: null }),
    );
    const files = [fs.openSync(path.join(dir, 'mission.md'), 'r'), fs.openSync(path.join(dir, 'events.jsonl'), 'a', 0o600), fs.openSync(path.join(dir, 'stderr.log'), 'a', 0o600)];
    // A leader of its own session: endRun counts on it.
    client = spawn(order.program, order.args, { cwd: path.join(dir, 'tree'), detached: true, windowsHide: true, stdio: files, env: gitEnv(author) });
    ended = new Promise((resolve) => client.once('exit', (exit_code, signal) => resolve({ exit_code, signal })));
    await new Promise((resolve, reject) => {
      client.once('spawn', resolve);
      client.on('error', reject);
    });
    files.forEach((fd) => fs.closeSync(fd));
    known = who(client.pid);
    ctx.write(path.join(dir, 'procs.json'), JSON.stringify({ supervisor, client: known }));
  } catch (e) {
    if (client?.pid) signalGroup(client.pid, 'SIGKILL');
    await answer({ ok: false, why: `the client did not start: ${e.message}` });
    process.exit(1);
  }
  await answer({ ok: true });

  const stopFile = path.join(dir, 'stop');
  let late = false;
  let ending = null; // the end we made here; it gives what endRun gives
  const timer = setTimeout(() => {
    late = true;
    ending ??= endRun(known, order.graceMs).catch((e) => e.message);
  }, order.limitMs);
  if (fs.existsSync(stopFile)) ending ??= endRun(known, order.graceMs).catch((e) => e.message); // it was asked for before the client was known
  const end = await ended;
  clearTimeout(timer);
  const unseen = await ending;
  const stop = stopNote(dir);
  // What the client left running could still write in the worktree: its own group, and what the stop is ending right now.
  if (process.platform !== 'win32') await endRun(known, order.graceMs, { also: stop?.started });
  finish(ctx, dir, { ...end, reason: late ? 'timeout' : stop ? 'stopped' : end.exit_code === 0 ? 'done' : 'failed', unseen: unseen ?? stop?.unseen });
  await startNext(ctx);
}

async function read(ctx, run, { from = 0 }) {
  const dir = runDir(ctx, run);
  if (!Number.isSafeInteger(from) || from < 0) throw new Refused('input', 'from must be a position in bytes');
  let state = await stateOf(ctx, dir);
  if (state.status === 'waiting') throw new Refused('waiting', 'this run waits for its turn');
  if (state.not_started) return { end: true, next: from, state };
  const fd = fs.openSync(path.join(dir, 'events.jsonl'), 'r');
  try {
    if (from > fs.fstatSync(fd).size) throw new Refused('position', 'the stream is shorter than that position');
    const piece = Buffer.alloc(PIECE_BYTES);
    let at = from;
    let looked = Date.now();
    let said = 0;
    for (;;) {
      // The state is read before the stream: when it says ended, nothing is written after what is read now.
      if (Date.now() - looked >= LOOK_MS) {
        state = await stateOf(ctx, dir);
        looked = Date.now();
      } else state = readJson(path.join(dir, 'state.json')) ?? state;
      for (let n; (n = fs.readSync(fd, piece, 0, PIECE_BYTES, at)) > 0; at += n) {
        await ctx.say({ ok: true, at, next: at + n, data: piece.toString('base64', 0, n) });
        said = Date.now();
      }
      if (state.status === 'ended') return { end: true, next: at, state };
      // Also how we notice that the connection is closed: the write fails.
      if (Date.now() - said >= ALIVE_MS) {
        await ctx.say({ ok: true, next: at, alive: true });
        said = Date.now();
      }
      await sleep(250);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export async function stop(ctx, run) {
  const dir = runDir(ctx, run);
  let state = await stateOf(ctx, dir);
  if (state.status === 'waiting') {
    const off = await takeOff(ctx, run, dir);
    if (off) return { stopped: true, state: off };
    state = await stateOf(ctx, dir);
  }
  if (process.platform === 'win32') throw new Refused('platform', 'stop needs a process group, which Windows does not have');
  if (state.status === 'ended') return { stopped: false, state };
  // The supervisor reads it when the client has ended, and waits for the same processes.
  const note = (seen) => {
    for (const text of [JSON.stringify(seen), '']) {
      try {
        return ctx.write(path.join(dir, 'stop'), text);
      } catch (e) {
        console.error(`the stop could not be noted: ${e.message}`); // a full disk must not keep the client alive; an empty file may still fit
      }
    }
  };
  const client = readJson(path.join(dir, 'procs.json'))?.client;
  const ours = isThere(client);
  if (ours) await endRun(client, ctx.graceMs, { before: note });
  else note({});
  for (const until = Date.now() + 60_000; ; await sleep(200)) {
    state = await stateOf(ctx, dir);
    if (state.status === 'ended') return { stopped: ours || state.reason === 'stopped', state };
    if (Date.now() > until) throw new Refused('not-confirmed', 'the end of the run is not written yet: ask for its state again');
  }
}

function report(ctx, run) {
  const file = path.join(runDir(ctx, run), 'report.md');
  let info;
  try {
    info = fs.lstatSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return { found: false };
    throw e;
  }
  if (!info.isFile()) throw new Refused('report', 'report.md is not an ordinary file'); // a link could point at any file
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const bytes = Buffer.alloc(Math.min(info.size, REPORT_BYTES));
    const n = fs.readSync(fd, bytes, 0, bytes.length, 0);
    return { found: true, text: bytes.toString('utf8', 0, n), cut: info.size > REPORT_BYTES };
  } finally {
    fs.closeSync(fd);
  }
}

async function clean(ctx, run) {
  const dir = runDir(ctx, run);
  const seen = await settle(ctx, dir);
  if (seen.kind === 'none') return { removed: false };
  if (seen.kind === 'half') undoStart(ctx, dir);
  else if (seen.kind === 'run' && seen.state.status === 'ended') dropRun(ctx, dir, { branchAt: seen.state.tip });
  else throw new Refused('running', 'this run is still going: stop it first');
  return { removed: true };
}

async function uninstall(ctx, _run, { known = [] } = {}) {
  const runs = path.join(ctx.root, 'runs');
  const left = [];
  for (const run of fs.existsSync(runs) ? fs.readdirSync(runs).filter((n) => NAME.test(n)) : []) {
    const seen = await settle(ctx, path.join(runs, run));
    if (seen.kind === 'starting' || ['running', 'waiting'].includes(seen.state?.status)) throw new Refused('running', `${run} is still going: stop it first`);
    const { state } = seen;
    if (state && (state.tip !== state.base || state.uncommitted !== false || state.problem)) left.push({ run, state });
  }
  if (!left.every(({ run }) => known.includes(run))) throw new Refused('left', 'there are runs here with work in them', { runs: left });
  remove(ctx.root);
  try {
    fs.rmdirSync(path.dirname(ctx.root));
  } catch {
    // error-ignored: another main has its folder there too
  }
  return { removed: true };
}

export const VERBS = { check, stats, prepare, start, list, limit, read, state: async (ctx, run) => ({ state: await stateOf(ctx, runDir(ctx, run)) }), stop, report, clean, uninstall };

// ---- The entry ---------------------------------------------------------------------------------------------------------------

function say(answer) {
  return new Promise((resolve) => process.stdout.write(`RVS1 ${JSON.stringify(answer)}\n`, () => resolve()));
}

async function main([verb, run]) {
  process.stdout.on('error', () => process.exit(0)); // the connection is closed: nobody listens, and the run goes on
  try {
    const ctx = makeContext();
    if (verb === '_supervise') return await supervise(ctx, run);
    if (!Object.hasOwn(VERBS, verb ?? '')) throw new Refused('input', `unknown verb; the verbs are ${Object.keys(VERBS).join(', ')}`);
    let text = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) text += chunk;
    let input;
    try {
      input = JSON.parse(text.trim() || '{}');
    } catch {
      throw new Refused('input', 'stdin is not JSON'); // the parser's own words would repeat a part of it
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Refused('input', 'stdin must be one JSON object');
    await say({ ok: true, ...(await VERBS[verb](ctx, run, input)) });
  } catch (e) {
    process.exitCode = 1;
    if (verb === '_supervise') console.error(e.message);
    else await say({ ok: false, ...e.more, code: e instanceof Refused ? e.code : 'failed', why: e.message });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) await main(process.argv.slice(2));
