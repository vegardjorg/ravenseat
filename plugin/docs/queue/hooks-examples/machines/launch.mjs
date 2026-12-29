// =============================================================
// launch.mjs: sends one task to another machine and follows it there (plugin `machines`, MACH-RUN-1).
//
//   launch()            the launcher (`ravenseat start <id> --machine <name>`): checks, starts the follower, prints one JSON line
//   follow(startFile)   follows one run to its end
//   followAll(startFile)  the follower: `node launch.mjs --follow <start file>`, detached. One process for all runs of this project on
//                       that machine: it takes up each run that is sent while it lives, so fifty tasks are not fifty processes
//
// A machine has a list of its own (worker.mjs): a run that finds no place there waits, and starts there by itself. Here it has
// `waits` in run-remote until the machine says that it has begun. All that wait are asked about with one call.
//
// THE FOLLOWER stands in for the agent. It writes the same run files as Ravenseat's own runner (lib/clientRunner.js runBuilder
// does it, with a transport that talks to worker.mjs), so the queue needs no rule of its own for alive, stop and done. The pid in
// those files is the follower's, on this machine.
//
// ITS OWN FILES, next to the run files:
//   run-remote-<attempt>.json      where it is: position in the stream, last contact, stop, and whether the work is home. `full`:
//                                  why the end cannot be written over there, for as long as the disk is full
//   run-output-<attempt>.jsonl     the client's raw events, when the launch file names no output_file. Its size is the position,
//                                  so a new follower reads this file first and then goes on over there: nothing lost or repeated
//   run-follow-<attempt>-<n>.json  who follows. A new follower makes the next number, and only one can make it
// and in the machine's folder, from the launch until the run is off the machine, run.json, or run-2.json and up when there are more.
// Touching that file asks the follower that lives (follower-<project>.json) to take the run up again.
//
// `home` in run-remote: null (not ended), not-home (try again), home, refused, closed (the attempt was closed here, so nothing is
// brought into its branch) and none (it never started, or is gone over there).
//
// MANY AT ONCE (`list` in the launch file, MACH-MANY-3): the launcher checks all and writes their start files, with `many`. The follower
// sends all that are ready with one push and one call (sendTogether). `later_worktree`: the task has only its branch here, and gets its
// worktree when the work comes home (makeWorktree).
//
// WHAT IS SENT: one commit with its history to one branch, the mission, the client's arguments and the name for the commits. While
// runs wait there, also the newest base branch, each time it has changed (baseSender).
// Tested in tests/orchestrator/lib/__tests__/machinesRun.test.ts.
// =============================================================
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { bringHome, saveReport } from './home.mjs';
import * as ssh from './ssh.mjs';
import { BASE_REF } from './worker.mjs';

const SELF = fileURLToPath(import.meta.url);
const require = createRequire(import.meta.url);

const EVENTS_MAX = 64 * 1024 * 1024;
const LINE_MAX = 4 * 1024 * 1024;
const RUN_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/;
const MINUTE = 60_000;
/** The worker ends a client after 4 hours. This is for one that does not. */
const LATE_MS = 4.5 * 60 * MINUTE;
/** runBuilder's own look for a stop and its time limit are off (the follower has them): the longest time a timer can have. */
const NEVER_MS = 2 ** 31 - 1;
/** After this a follower that seems to live must show a new beat: the computer has slept, or the pid is another program's. */
const BEAT_OLD_MS = 10 * MINUTE;
const TIMES = Object.freeze({ poll: 1000, pause: 1000, pauseMax: MINUTE, stopTry: MINUTE, sendTry: 5 * MINUTE, look: 30_000, beatWait: 35_000, wait: 20_000, pick: 500, gather: 500 });
/** How many runs that ended while they waited here are brought home at the same time. */
const HOME_AT_ONCE = 4;
const HOST_OLD_MS = MINUTE;

/** Codes that come from the connection and not from worker.mjs. */
const LINK_CODES = new Set(['no-link', 'no-program', 'identity-changed', 'sign-in', 'unreachable', 'no-node', 'no-worker', 'no-answer', 'bad-answer', 'stopped']);
/** Those that a new try right now cannot help. disk-full is worker.mjs's: the client has ended, and the plugin's timer tries again. */
const STUCK = new Set(['no-link', 'identity-changed', 'no-worker', 'input', 'disk-full']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Text that may be printed: of the control characters only newline and tab stay. */
export const plain = (text) => String(text ?? '').replace(/[^\P{Cc}\n\t]/gu, '');

/** A report with a note of ours below its RESULT line, which stays as it is. Without such a line the note is at the top. */
const withNote = (report, text) => {
  const line = /^RESULT\s.*$/m.exec(report);
  if (!line) return `Note: ${text}\n\n${report}`;
  const end = line.index + line[0].length;
  return `${report.slice(0, end)}\n\nNote: ${text}${report.slice(end)}`;
};

/** A module of Ravenseat's own, from the folder of the command line that runs this plugin. */
export function core(name) {
  if (!process.env.RAVENSEAT_CLI) throw new Error('RAVENSEAT_CLI is not set: this script is started by ravenseat.');
  return require(path.join(path.dirname(process.env.RAVENSEAT_CLI), 'lib', name));
}
export const readObject = (file) => core('clientRunner.js').readObject(file);
const writeObject = (file, value) => core('store/fileBackend.js').writeJson(file, value);

/** The link to a machine as it is used here, or null: { name, dir, link, run, remote, gitEnv }. The tests give another one. */
export function linkOf(name) {
  const link = ssh.readLink(name);
  return link && { name, dir: link.dir, link, run: (verb, run, input, o) => ssh.run(link, verb, run, input, o), remote: (repo) => `${ssh.ALIAS}:${repo}`, gitEnv: ssh.gitEnv(link) };
}

// ---- The files ----------------------------------------------------------------------------------------------------------------

/** The run files of a start file, with ours. Null when it is no start file of a run on another machine. */
export function filesOf(p) {
  const files = p?.remote && core('clientRunner.js').runFiles(p.report_file, p.attempt_id);
  if (!files) return null;
  const at = (name) => path.join(path.dirname(files.start), name);
  return { ...files, remote: at(`run-remote-${p.attempt_id}.json`), raw: p.output_file ?? at(`run-output-${p.attempt_id}.jsonl`), follow: (n) => at(`run-follow-${p.attempt_id}-${n}.json`) };
}

const runFile = (dir, n = 1) => path.join(dir, n === 1 ? 'run.json' : `run-${n}.json`);
/** The runs that are on a machine, each { file, run, task, start, root, at }. A file that cannot be read is left out. */
export function runsOn(dir) {
  const names = fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(dir).filter((f) => /^run(-\d+)?\.json$/.test(f)) : [];
  const place = (f) => Number(/\d+/.exec(f)?.[0] ?? 1);
  return names.sort((a, b) => place(a) - place(b)).flatMap((f) => {
    const on = readObject(path.join(dir, f));
    return on ? [{ ...on, file: path.join(dir, f) }] : [];
  });
}

export function release(dir, run) {
  for (const on of runsOn(dir)) if (on.run === run) fs.rmSync(on.file, { force: true });
}

/** The start time of each process that turned out to have the pid of a follower that has ended. */
const bornLater = new Map();
/**
 * Has another program the pid of a follower that has ended? Windows gives a pid away again within seconds, and holderAlive cannot see
 * that there. To ask takes about a second on Windows, so only before a follower is trusted, and never in a loop. Not known: false.
 */
function pidReused({ pid, started }) {
  if (pid === process.pid) return false;
  const from = Date.parse(started ?? '');
  if (!Number.isFinite(from)) return false;
  const later = () => bornLater.get(pid) > from + 2000; // a follower notes its start after it was born; the rest is for the clocks
  if (later()) return true;
  bornLater.set(pid, core('pidIdentity.js').osStartMs(pid));
  if (later()) return true;
  bornLater.delete(pid);
  return false;
}

/** The process that follows the runs of a project on a machine: { pid }, or null when none lives. */
const hostFile = (dir, project) => path.join(dir, `follower-${project}.json`);
function hostOf(dir, project) {
  const host = readObject(hostFile(dir, project));
  const at = Date.parse(host?.at ?? '');
  return Number.isFinite(at) && Date.now() - at < HOST_OLD_MS && core('pidIdentity.js').holderAlive(host) ? host : null;
}

/** hostOf for one who trusts the answer: the file of a process that has ended goes, also when another program has its pid now. */
function sureHostOf(dir, project) {
  const host = hostOf(dir, project);
  if (!host || !pidReused(host)) return host;
  if (readObject(hostFile(dir, project))?.pid === host.pid) fs.rmSync(hostFile(dir, project), { force: true });
  return null;
}

/** Asks the follower that lives to take up a run, and waits until it has. False when there is none, or it did not. */
export async function handOver(dir, run, files, limitMs) {
  const project = readObject(files.start)?.remote?.project;
  const on = runsOn(dir).find((x) => x.run === run);
  if (!on || !project || !sureHostOf(dir, project)) return false;
  const now = new Date();
  fs.utimesSync(on.file, now, now);
  for (const until = Date.now() + limitMs; Date.now() < until; await sleep(100)) {
    const { holder } = newest(files);
    const host = hostOf(dir, project);
    if (!host) return false;
    if (holder?.pid === host.pid && !holder.over && readObject(files.beat)?.pid === host.pid) return true;
    if (!runsOn(dir).some((x) => x.run === run)) return true; // taken up, and over already
  }
  return false;
}

/** The newest follower of a run: { n, holder }. n is 0 when there was none; holder is null when its file cannot be read. */
function newest(files) {
  let n = 0;
  while (fs.existsSync(files.follow(n + 1))) n += 1;
  return { n, holder: n ? readObject(files.follow(n)) : null };
}

/** The pid of the follower that lives (-1: it has not said its pid yet), or null. `sure`: also asks whether another program has its pid (pidReused). */
export async function followerOf(files, { beatWait = TIMES.beatWait, sure = false } = {}) {
  const { n, holder } = newest(files);
  if (!n) return null;
  if (!holder) return Date.now() - (fs.statSync(files.follow(n), { throwIfNoEntry: false })?.mtimeMs ?? 0) < 10_000 ? -1 : null;
  if (holder.over) return null; // its process can go on with other runs
  const alive = () => core('pidIdentity.js').holderAlive(holder);
  if (!alive() || (sure && pidReused(holder))) return null;
  const beat = () => readObject(files.beat)?.beatAt ?? holder.started;
  const seen = beat();
  const at = Date.parse(seen);
  if (Number.isFinite(at) && Date.now() - at < BEAT_OLD_MS) return holder.pid;
  await sleep(beatWait); // a follower beats every 30 s
  return beat() !== seen && alive() ? holder.pid : null;
}

/** This process has done all it can for the run, also when it goes on with others: an old beat, so that the end counts at once. */
function leaveFollow(files) {
  const { n, holder } = newest(files);
  if (holder?.pid !== process.pid) return;
  writeObject(files.beat, { pid: process.pid, beatAt: new Date(0).toISOString() });
  writeObject(files.follow(n), { ...holder, over: true });
}

/** Makes this process the follower. False when there is one. */
async function takeFollow(files, times) {
  const { n } = newest(files);
  if ((await followerOf(files, { ...times, sure: true })) !== null) return false;
  try {
    fs.writeFileSync(files.follow(n + 1), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }), { flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

/** The queue here, or null when it cannot be read. */
export function readQueue() {
  const queue = core('hookQueueRead.js').queueOf(core('queueConfig.js').dataFolder());
  return Array.isArray(queue?.tasks) ? queue : null;
}

/** Is the attempt still open in the queue? null when that cannot be read. */
function attemptOpen(p) {
  try {
    const queue = readQueue();
    if (!queue) return null;
    const attempt = core('hookQueueRead.js').taskOf(queue, p.task_id)?.attempts?.find((x) => x.id === p.attempt_id);
    return attempt !== undefined && attempt.state !== 'ended'; // a task that was removed or archived has no open attempt
  } catch {
    return null; // error-ignored: not known, and the caller then brings nothing home
  }
}

// ---- git here -------------------------------------------------------------------------------------------------------------------

/** Runs git in a folder of ours, with no hook, no file monitor and no prompt. Never throws: { code, out, err }. */
export function git(cwd, args, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')));
  const safe = ['-c', `core.hooksPath=${SELF}`, '-c', 'hook.pre-push.enabled=false', '-c', 'core.fsmonitor=false', '-c', 'push.gpgSign=false', '-c', 'push.followTags=false'];
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...safe, ...args], { env: { ...env, ...extra, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }, windowsHide: true, timeout: 30 * MINUTE, maxBuffer: 256 * 1024 * 1024 }, (e, out, err) =>
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, out: out.trim(), err: plain(err).trim().slice(-600) }),
    ).stdin?.end();
  });
}

async function mustGit(cwd, ...args) {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args[0]} did not work: ${r.err || 'no reason given'}`);
  return r.out;
}

/** The branch's tip, or null. runBuilder asks for it and does not wait for a promise. */
function tipOf(dir, branch) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--verify', `refs/heads/${branch}`], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null; // error-ignored: the record then has no tip
  }
}

/** Why this commit cannot be sent, or null. */
async function notSendable(cwd, sha) {
  const tree = await mustGit(cwd, 'ls-tree', '-r', sha);
  if (/^160000 /m.test(tree)) return 'the project has git submodules, and those are not sent to another machine. Start it without --machine.';
  const lfs = await git(cwd, ['grep', '-l', '-E', 'filter=lfs', sha, '--', ':(glob)**/.gitattributes']);
  if (lfs.code === 1) return null;
  return lfs.code === 0 ? 'the project uses Git LFS, and those files are not sent to another machine. Start it without --machine.' : `git could not look for Git LFS: ${lfs.err}`;
}

/** Where git works for a task here: its worktree, or the project until the worktree is made. */
const gitDir = (p) => (p.later_worktree && !fs.existsSync(p.worktree) ? p.root : p.worktree);

let making = Promise.resolve();
/** Makes the worktree of a task that was sent without one, one at a time. Gives why it did not work, or null. `r`: save and state of the run. */
function makeWorktree(p, { state, save }) {
  const made = making.then(async () => {
    if (!p.later_worktree) return null;
    const failed = (why) => `the worktree of ${p.task_id} could not be made here: ${why || 'git gave no reason'}`;
    const there = fs.existsSync(p.worktree);
    if (there) {
      // In a folder that is no worktree of its own, git would work in the project's main checkout.
      try {
        await checkTree(p, (f) => fs.realpathSync.native(f));
      } catch (e) {
        return failed(`${p.worktree} is in the way: ${e.message}`);
      }
      if (!state.making) return null;
    }
    save({ making: true }); // cut off here, the next try fills the folder: nobody has worked in it yet
    const r = there ? await git(p.worktree, ['reset', '--hard', '--quiet', p.branch]) : await git(p.root, ['worktree', 'add', '--quiet', p.worktree, p.branch]);
    if (r.code === 0 || !there) save({ making: false }); // after a failed add, a folder that comes there is not ours to reset
    return r.code === 0 ? null : failed(r.err);
  });
  making = made.catch(() => {}); // error-ignored: the caller gets it, and the next one goes on
  return made;
}

/** Sends commits with their history to refs in the repo over there, each `+<commit>:<ref>`, in one push. Gives why it did not work, or null. */
async function push(p, link, repo, refs) {
  const r = await git(gitDir(p), ['push', '--quiet', '--no-verify', '--no-follow-tags', '--recurse-submodules=no', '--', link.remote(repo), ...refs], link.gitEnv);
  return r.code === 0 ? null : `the commits could not be sent to ${p.machine}: ${r.err || 'git gave no reason'}`;
}

/** How many commits the branch has that none of these has, or null. runBuilder does not wait for a promise. */
function countNew(dir, branch, without) {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-list', '--count', `refs/heads/${branch}`, ...without.map((x) => `^${x}`), '--'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return /^\d+$/.test(out) ? Number(out) : null;
  } catch {
    return null; // error-ignored: not counted, and the run is then not done
  }
}

// ---- The client over there -------------------------------------------------------------------------------------------------------

/** Stands for the run's folder on the worker in the client's arguments; the transport puts the path in. */
const RUN_DIR = '@RUN-DIR@';

/**
 * The client's command for the worker: full access, and no path of this machine. Model and effort are taken from the arguments
 * the client's own adapter makes for a builder here.
 */
function commandThere(base, p) {
  const own = base.builder.command(p).args;
  const pair = (flag) => (own.includes(flag) ? own.slice(own.indexOf(flag), own.indexOf(flag) + 2) : []);
  if (base.id === 'claude') return ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions', ...pair('--effort'), ...pair('--model')];
  if (base.id === 'codex') {
    const effort = own.find((x) => x.startsWith('model_reasoning_effort='));
    return ['codex', 'exec', '--json', '--sandbox', 'danger-full-access', '-c', 'approval_policy=never', ...(effort ? ['-c', effort] : []), ...pair('--model'), '-'];
  }
  if (base.id === 'antigravity')
    return ['agy', '--dangerously-skip-permissions', '--add-dir', RUN_DIR, '--output-format', 'stream-json', ...pair('--model'), '-p', `Read the whole file ${RUN_DIR}/mission.md first. It is your task: do what it says, in this folder.`];
  throw new Error(`${base.id} cannot be started on another machine.`);
}

/**
 * The adapter for runBuilder: the client's own reader without the proof of guards, since none run over there. `onFinal` gets the
 * client's final message, or null when it did not end well.
 */
function adapterFor(p, onFinal) {
  const base = core('clients/index.js').clientFor(p.client);
  return {
    id: base.id,
    builder: {
      proves: [],
      command: () => ({ args: commandThere(base, p), input: fs.readFileSync(p.prompt_file, 'utf8') }),
      readEvent(raw) {
        try {
          const { guarded: _guarded, ...e } = base.builder.readEvent(raw, p);
          if (e.finished) onFinal(e.success === true && typeof e.text === 'string' ? e.text : null);
          return e;
        } catch {
          return { log: { kind: 'unreadable' } }; // error-ignored: a run without an end that can be read is not done
        }
      },
    },
  };
}

/** Splits the raw stream into its JSON lines. Call it with `end` after the last piece. */
function lineReader(onEvent) {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  let tooLong = false;
  const line = (text) => {
    let raw = null;
    try {
      raw = JSON.parse(text);
    } catch {
      // error-ignored: a line that is not JSON is no event
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) onEvent(raw);
  };
  return (bytes, end = false) => {
    const parts = (rest + (end ? decoder.end() : decoder.write(bytes))).split('\n');
    rest = end ? '' : parts.pop();
    for (const l of parts) {
      if (!tooLong) line(l);
      tooLong = false;
    }
    if (rest.length > LINE_MAX) [rest, tooLong] = ['', true];
  };
}

// ---- The follower ---------------------------------------------------------------------------------------------------------------

/** The list of a machine, asked once for all runs that wait on it. */
const lists = new Map();
function listOf(link, maxAgeMs) {
  const old = lists.get(link.dir);
  if (old && Date.now() - old.at < maxAgeMs) return old.answer;
  const answer = link.run('list', undefined, {}, { limitMs: 2 * MINUTE });
  lists.set(link.dir, { at: Date.now(), answer });
  return answer;
}

/** The newest base branch that came through to a machine, by its folder. */
const baseThere = new Map();
/** Runs that are ready to be sent, by the machine's folder: { items, timer, busy }. */
const ready = new Map();

/** Sends a run together with all others that are ready within `wait`. Resolves to the worker's answer for this one. */
function sendTogether(link, item, wait) {
  return new Promise((resolve, reject) => {
    const s = ready.get(link.dir) ?? { items: [], timer: null, busy: false };
    ready.set(link.dir, s);
    s.items.push({ ...item, resolve, reject });
    const go = async () => {
      if (s.busy) return void (s.timer = setTimeout(go, wait));
      s.busy = true;
      const items = s.items.splice(0);
      try {
        await sendAll(link, items);
      } catch (e) {
        for (const i of items) i.reject(e); // those that have their answer keep it
      } finally {
        s.busy = false;
      }
    };
    clearTimeout(s.timer);
    s.timer = setTimeout(go, wait);
  });
}

/**
 * One push and one call for all the items, each { p, call, order, resolve, reject }. `order()` marks the run as asked for and gives what
 * the worker needs, or throws when it is not wanted any more. Only the newest base branch is pushed, and a branch of a task only
 * when it has commits of its own.
 */
async function sendAll(link, items) {
  const [{ p, call }] = items;
  const all = (r) => items.forEach((i) => i.resolve(r));
  const there = await call('prepare', { project: p.remote.project });
  if (!there.ok) return all(there);
  if (![there.repo, there.runs].every((v) => typeof v === 'string' && v !== '' && !/^-|\p{Cc}/u.test(v))) throw new Error(`${p.machine} gave no usable folder`);
  const base = tipOf(gitDir(p), p.base_branch); // for one task too: the machine can have one from before main was taken back here
  const usable = base !== null && (await notSendable(gitDir(p), base)) === null;
  const inBase = new Map();
  const refs = [];
  for (const { p: x } of items) {
    const { sent, run } = x.remote;
    if (!inBase.has(sent)) inBase.set(sent, usable && (await git(gitDir(p), ['merge-base', '--is-ancestor', sent, base])).code === 0);
    if (!inBase.get(sent)) refs.push(`+${sent}:refs/ravenseat/sent/${run}`);
  }
  if ([...inBase.values()].includes(true)) refs.unshift(`+${base}:${BASE_REF}`);
  const failed = await push(p, link, there.repo, refs);
  if (failed && !p.many) throw new Error(failed);
  if (failed) return all({ ok: false, code: 'unreachable', why: failed }); // tried again: nothing is asked for yet
  if (refs[0].endsWith(`:${BASE_REF}`)) baseThere.set(link.dir, base);
  const asked = [];
  for (const i of items) {
    try {
      asked.push({ i, order: i.order(there) });
    } catch (e) {
      i.reject(e);
    }
  }
  if (!asked.length) return;
  const oneByOne = async () => {
    for (const { i, order } of asked) i.resolve(await i.call('start', order));
  };
  if (!p.many) return oneByOne();
  const r = await link.run('list', undefined, { add: asked.map(({ i, order }) => ({ ...order, run: i.p.remote.run })) });
  // Some can be there also when it says that it failed: the next look at the list tells.
  if (!r.ok) return asked.forEach(({ i }) => i.resolve(LINK_CODES.has(r.code) ? r : { ...r, code: 'no-answer' }));
  if (!r.added) return oneByOne(); // the script there is from before a list could be sent
  for (const { i } of asked) {
    const { run } = i.p.remote;
    const status = r.runs.find((x) => x.run === run)?.status;
    const said = r.added[run] ?? { ok: false, code: 'no-answer', why: `${p.machine} did not say whether it has the task` };
    if (!said.ok) i.resolve(said);
    else i.resolve(status === 'waiting' ? { ok: true, state: { status } } : await i.call('state'));
  }
}

/** A few places for many: take() resolves when there is one, and give() frees it. */
let homeFree = HOME_AT_ONCE;
const homeQueue = [];
const take = () => (homeFree > 0 ? void homeFree-- : new Promise((resolve) => homeQueue.push(resolve)));
const give = () => (homeQueue.length ? homeQueue.shift()() : void homeFree++);

/** One run from here: its state, and the transport runBuilder uses. */
function remoteRun(p, files, link, { times, isOpen, eventsMax }) {
  const { run, sent, project, author } = p.remote;
  const state = { v: 1, run, machine: p.machine, position: 0, contact_at: null, started_at: null, asked: false, waits: false, repo: null, stop: null, home: null, outcome: null, why: null, tip: null, left: false, full: null, ...readObject(files.remote) };
  const note = (text) => core('clientRunner.js').appendEvent(files.events, 'note', { text });
  let savedAt = 0;
  const save = (more = {}) => {
    Object.assign(state, more);
    savedAt = Date.now();
    writeObject(files.remote, state);
  };
  const contact = () => {
    state.contact_at = new Date().toISOString();
    if (Date.now() - savedAt < 2000) return;
    try {
      save();
    } catch {
      /* error-ignored: the next contact saves it; the position itself is the size of the raw file */
    }
  };
  /** One verb over there. An answer from the worker, a refusal too, is a contact. */
  const call = async (verb, input = {}, o = {}) => {
    const r = await link.run(verb, verb === 'prepare' ? undefined : run, input, o);
    if (r.ok || !LINK_CODES.has(r.code)) contact();
    if (r.code === 'disk-full') save({ full: r.why });
    else if (r.ok && state.full) save({ full: null });
    return r;
  };

  let position = 0;
  let ended = null; // how the client ended, as the worker says it
  let lost = null; // why the work is not home
  let wanted = null; // why the client is to end: stopped, timed-out, closed
  let toldAt = 0; // when a stop or a closed attempt took the place of the time limit
  let confirmed = null; // its state after a stop
  let asking = false;
  let over = false; // it wrote more events than we take
  let result = null;
  let final = null; // the client's final message, after a success
  let ring = () => {};
  let reading = new AbortController();
  /** A pause that ends when something has happened. */
  const nap = (ms) =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      ring = () => {
        clearTimeout(t);
        resolve();
      };
    });
  const lose = (why) => {
    lost ??= why;
    reading.abort();
    ring();
  };

  // -- The stream
  /** One answer of `read`: only what goes on from our position is taken. */
  const keep = (a, feed) => {
    if (typeof a.data !== 'string' || a.at !== position || over || lost) return;
    const bytes = Buffer.from(a.data, 'base64');
    if (position + bytes.length > eventsMax) {
      over = true;
      want('stopped');
      reading.abort();
      return;
    }
    try {
      fs.appendFileSync(files.raw, bytes);
    } catch (e) {
      lose(`its events could not be saved on this computer (${e.code})`);
      return;
    }
    position += bytes.length;
    state.position = position;
    feed(bytes);
  };
  let hasPlace = false;
  /** Waits until the machine has begun with the run. Gives null then, and else how it ended without that. */
  const turn = async () => {
    for (; state.waits && !lost; await nap(times.wait)) {
      if (confirmed && (confirmed.gone || confirmed.not_started)) return { ...confirmed, waited: true };
      const r = await listOf(link, times.wait * 0.8);
      if (STUCK.has(r.code)) lose(r.why);
      if (!r.ok) continue;
      contact();
      const there = r.runs.find((x) => x.run === run);
      if (there?.status === 'waiting') continue;
      if (!there) {
        // The answer can be from before a stop, or before the run was sent: asked for this run alone.
        const now = await call('state');
        if (now.code === 'no-run') return { ...confirmed, gone: true, waited: true };
        continue;
      }
      if (there.status === 'ended') {
        await take(); // many can have ended while this computer was off
        hasPlace = true;
      }
      save({ waits: false, started_at: new Date().toISOString() });
    }
    return null;
  };
  /** Reads until the worker says that the run has ended, over as many connections as it takes. */
  const stream = async (feed) => {
    const never = await turn();
    if (never) return never;
    for (let pause = times.pause; !lost; ) {
      if (over) {
        if (confirmed) return confirmed;
        await nap(times.poll);
        continue;
      }
      let heard = false;
      reading = new AbortController();
      const onAnswer = (a) => {
        heard = true;
        contact();
        keep(a, feed);
      };
      const r = await call('read', { from: position }, { signal: reading.signal, onAnswer });
      if (lost || over) continue;
      if (r.ok && r.end && r.next === position) return r.state;
      if (r.code === 'no-run') return { gone: true };
      if (r.code === 'position') lose('its stream over there is shorter than what was read before');
      else if (STUCK.has(r.code)) lose(r.why);
      if (lost) return null;
      if (heard) pause = times.pause;
      await nap(pause);
      pause = Math.min(pause * 2, times.pauseMax);
    }
    return null;
  };

  // -- The stop
  function want(why) {
    wanted ??= why;
    if (asking || confirmed || lost || !state.asked) return; // not asked for yet: `send` looks at `wanted` before it starts it
    asking = true;
    askStop().catch((e) => lose(`the stop failed here: ${e.message}`));
  }
  async function askStop() {
    save({ stop: 'asked' });
    for (const since = Date.now(); !lost; await sleep(Math.min(times.pause * 2, 5000))) {
      const there = () => Boolean(state.started_at) || state.waits;
      const ran = there();
      const r = await call('stop', {}, { limitMs: 2 * MINUTE });
      if (r.code === 'no-run' && !ran && there()) continue; // the client started while this was asked
      if (r.ok || r.code === 'no-run') {
        confirmed = r.ok ? r.state : { gone: true };
        save({ stop: 'confirmed' });
        ring();
        return;
      }
      if (r.code === 'disk-full') {
        save({ stop: 'confirmed' }); // the client has ended; only its end is not written
        return lose(r.why);
      }
      // At the time limit it is asked for as long as it takes: the machine can be away, and its own limit ends the client. A stop
      // or a closed attempt ends that wait too (`look`), for a machine that is gone for good.
      if (STUCK.has(r.code) || (wanted !== 'timed-out' && Date.now() - Math.max(since, toldAt) >= times.stopTry)) {
        save({ stop: 'unconfirmed' });
        lose(`the stop is not confirmed: ${r.why}`);
      }
    }
  }
  let lookedAt = Date.now();
  /** Every second: is there a reason to end it? */
  const look = () => {
    const late = wanted === 'timed-out' && !confirmed; // the machine has not answered since the time limit
    if (wanted && !late) return want(wanted);
    const told = (why) => {
      if (late) {
        wanted = why;
        toldAt = Date.now();
      }
      want(why);
    };
    if (fs.existsSync(files.stop)) return told('stopped');
    const began = Date.parse(state.started_at ?? '');
    if (late || (Number.isFinite(began) && Date.now() - began > LATE_MS)) want('timed-out');
    if (Date.now() - lookedAt < times.look) return undefined;
    lookedAt = Date.now();
    return isOpen(p) === false ? told('closed') : undefined;
  };

  // -- The start
  const notWanted = () => {
    if (wanted) throw new Error('it was stopped before it was started');
    const open = isOpen(p); // asked now: `look` asks only now and then
    if (open === null) throw new Error('the queue could not be read, so it is not known whether the attempt is still open, and nothing was started');
    if (open) return;
    wanted = 'closed';
    throw new Error('the attempt was closed here before it was started');
  };
  /** Makes the repo there, sends the commits and starts the client. Gives the worker's answer; throws when nothing can start. */
  const begin = async (args, mission) => {
    const order = (there) => {
      notWanted();
      const dir = `${there.runs}/${run}`;
      save({ repo: there.repo, asked: true });
      return { project, branch: p.branch, base: sent, mission, author, list: true, program: 'env', args: [`RVS_REPORT_FILE=${dir}/report.md`, ...args.map((a) => a.replaceAll(RUN_DIR, dir))] };
    };
    const r = p.many ? await sendTogether(link, { p, call, order }, times.gather) : await new Promise((resolve, reject) => sendAll(link, [{ p, call, order, resolve, reject }]).catch(reject));
    if (r.ok) contact();
    const why = r.ok ? r.state?.not_started : r.why;
    if (!why || LINK_CODES.has(r.code) || r.code === 'exists' || r.code === 'disk-full') return r; // disk-full: it ran, and has ended already
    if (r.ok) await call('clean'); // it was tried there, and nothing began
    save({ asked: false });
    throw new Error(`${p.machine} did not start it: ${why}`);
  };
  let triedAt = 0;
  /** Is the run there? For one of many all share one answer, but never one from before our last try. */
  const lookThere = async () => {
    if (!p.many) return call('state');
    const r = await listOf(link, Math.min(times.wait, Date.now() - triedAt));
    if (!r.ok) return r;
    contact();
    const there = r.runs.find((x) => x.run === run);
    if (!there) return { ok: false, code: 'no-run', why: 'there is no such run there' };
    return there.status === 'waiting' ? { ok: true, state: { status: 'waiting' } } : call('state');
  };
  /** Starts the client over there once. Resolves when it runs, or when nobody can say (`lost`); throws when it certainly does not. */
  const send = async (args, mission) => {
    const since = Date.now();
    if (state.waits) return undefined; // it is on the list there, and `stream` asks for all that wait at once
    const started = ({ state: there }) => {
      const waits = there?.status === 'waiting';
      save({ asked: true, waits, started_at: waits ? null : (state.started_at ?? new Date().toISOString()) });
      if (!confirmed?.gone) return;
      // A stop got there before the start and found no run. The next look asks again.
      confirmed = null;
      asking = false;
      save({ stop: null });
    };
    for (let pause = times.pause; !lost; pause = Math.min(pause * 2, times.pauseMax)) {
      // Asked first each time: an answer to `start` that was lost, or a follower that was killed, may have left it running.
      let r = await lookThere();
      if (r.ok) return started(r);
      if (r.code === 'no-run') {
        if (state.started_at) return undefined; // it ran there and is gone: never started again, and `read` says so
        notWanted();
        r = await begin(args, mission);
        if (r.ok) return started(r);
      }
      triedAt = Date.now();
      const stuck = STUCK.has(r.code);
      if (!state.asked && (stuck || !LINK_CODES.has(r.code) || Date.now() - since > times.sendTry)) throw new Error(r.why);
      if (stuck) return lose(r.why);
      await nap(pause);
    }
    return undefined;
  };

  // -- The end
  /** The commit the client began from: a newer base branch than what was sent, when the run waited for its turn (worker.mjs). */
  const beganAt = () => (/^[0-9a-f]{40,64}$/.test(ended?.base ?? '') ? ended.base : sent);
  const tries =async (work) => {
    for (let i = 1; ; i++) {
      const r = await work();
      if (r.ok || i === 3 || r.outcome === 'refused-work' || STUCK.has(r.code)) return r;
      await sleep(times.pause * i);
    }
  };
  const mustStay = () => ended.uncommitted !== false || Boolean(ended.problem);
  /** What is left over there and why, on one line: also the note in the saved report, which is what receive reads. */
  const leftWords = () => {
    const files = ended.uncommitted !== false;
    const what = ended.uncommitted ? 'files that were not committed are' : files ? 'files that may not be committed are' : ended.problem ? 'the run is' : 'its work is';
    const problem = ended.problem ? `${plain(ended.problem).replace(/\s+/g, ' ')}; ` : '';
    return `${problem}${what} left on ${p.machine} (to throw ${files ? 'them' : 'it'} away: ravenseat machines sync ${p.task_id} --discard)`;
  };
  /** The final message when runBuilder will save it as the report (publishReport), or null. */
  const finalReport = () => (ended.reason === 'done' && final?.split(/\r?\n/).some((l) => core('logic/results.js').parseResult(l)?.status) ? final : null);
  const notHome = (why) => ({ home: 'not-home', outcome: 'not-home', why });
  const comeHome = async () => {
    if (ended.tip === null && !ended.problem) return { home: 'refused', outcome: 'refused-work', why: `the branch ${p.branch} is gone on ${p.machine}` };
    // Read first and saved last, so a report never lies here for work that was refused.
    const report = await tries(() => call('report'));
    if (!report.ok) return notHome(`its report could not be read: ${report.why}`);
    const open = isOpen(p);
    if (open === null) return notHome('the queue could not be read, so it is not known whether the attempt is still open');
    if (!open) return { home: 'closed', outcome: 'stopped', why: 'the attempt was closed here in the meantime, so nothing was brought into its branch' };
    const noTree = await makeWorktree(p, { state, save });
    if (noTree) return notHome(noTree);
    const r = await tries(() => bringHome({ worktree: p.worktree, branch: p.branch, sentSha: sent, remoteUrl: link.remote(state.repo), remoteBranch: p.branch, runId: run, gitEnv: link.gitEnv }));
    if (!r.ok) return { home: r.outcome === 'refused-work' ? 'refused' : 'not-home', outcome: r.outcome, why: r.why };
    if (r.note) note(r.note);
    // Without a report file runBuilder saves the final message. It knows no note, so with one it is saved here.
    const text = report.found && report.text ? String(report.text) : mustStay() ? finalReport() : null;
    if (text) {
      const saved = await saveReport(Buffer.from(mustStay() ? withNote(text, leftWords()) : text), p.report_file);
      if (!saved.ok) return notHome(saved.why);
      if (report.cut || saved.note) note('the report was over 1 MB, so only the first part of it is saved');
    }
    const late = ended.reason === 'timeout' || (ended.reason === 'stopped' && wanted === 'timed-out');
    return { home: 'home', outcome: late ? 'timed-out' : null, why: over ? `it wrote more than ${Math.round(eventsMax / 1024 / 1024)} MB of events, so it was stopped` : null }; // `leave` adds the problem
  };
  /** Marks a run that must stay over there, since something in it is not here, and says so in `why`. */
  const leave = (how) => {
    if (how.home === 'not-home') return how; // tried again
    if (!mustStay() && (how.home === 'home' || (how.home === 'closed' && ended.tip === beganAt()))) return how;
    const text = leftWords();
    return { ...how, left: true, why: how.why ? `${how.why}; ${text}` : text };
  };
  const settle = async (feed) => {
    let how;
    try {
      ended = await stream(feed);
      feed(null, true);
      if (lost) how = notHome(lost);
      else if (ended.not_started || (ended.waited && wanted)) {
        if (ended.not_started) await call('clean'); // there is none when a stop took it off the list
        const off = Boolean(wanted) || ended.reason === 'stopped';
        how = { home: 'none', outcome: off ? 'stopped' : 'failed-start', why: off ? `it was taken off the list on ${p.machine} before it began` : `${p.machine} did not start it: ${plain(ended.not_started)}` };
      } else if (ended.gone) how = { home: 'none', outcome: 'crashed', why: `the run is not on ${p.machine} any more` };
      else how = leave(await comeHome());
    } catch (e) {
      how = notHome(e.message);
    } finally {
      if (hasPlace) give();
      hasPlace = false;
    }
    save({ ...how, tip: ended?.tip ?? null });
    const home = how.home === 'home';
    return { code: home ? ended.exit_code : null, signal: home ? ended.signal : null, stopped: how.outcome === 'stopped' || (home && !how.outcome && ended.reason === 'stopped') };
  };

  let stopRunner = () => {};
  const transport = ({ args, onEvent }) => ({
    async start({ input }) {
      const feed = lineReader(onEvent);
      if (fs.existsSync(files.raw)) {
        for await (const piece of fs.createReadStream(files.raw)) {
          position += piece.length;
          feed(piece);
        }
      } else fs.writeFileSync(files.raw, '');
      state.position = position;
      try {
        await send(args, input);
      } catch (e) {
        save({ home: 'none', outcome: wanted ? 'stopped' : null, why: e.message });
        throw e;
      }
      result = settle(feed);
      return process.pid;
    },
    permission: () => ({ allow: false, why: 'nobody can be asked on another machine' }),
    stop() {}, // the follower stops the client itself, and first brings home what it had committed
    errorText: () => state.why ?? '',
    async finish() {
      const r = await result;
      if (r.stopped) stopRunner();
      return r;
    },
  });
  return { state, save, call, note, transport, look, beganAt, ended: () => ended, onFinal: (text) => (final = text), onStop: (stop) => (stopRunner = stop) };
}

/**
 * After the end: takes the run off the worker when nothing there is needed any more, and gives the machine free. A clean that
 * fails is a note, and is tried again at the next sync or launch.
 */
async function tidy(p, link, r) {
  const { state } = r;
  if (state.home === 'not-home') return;
  if (state.left) r.note(`the run ${p.remote.run} is not removed: ${state.why}`);
  else if (state.home !== 'none') {
    const done = await r.call('clean');
    if (!done.ok) return r.note(`the run could not be removed on ${p.machine}: ${done.why}`);
  }
  release(link.dir, p.remote.run);
}

/** Has this run ended here for good, so that only the clean-up can be left? */
export const isOver = (state, finish) => Boolean(finish) && ['home', 'refused', 'closed', 'none'].includes(state?.home);

/**
 * Follows one run to its end and brings it home. Safe to call at any time: with a follower that lives it does nothing, and after
 * one that was killed, or whose work is not home, it goes on with the same run.
 * @param {string} startFile run-start-<attempt>.json
 * @param {{ linkOf?: Function, isOpen?: Function, times?: object, eventsMax?: number }} [o] for the tests
 * @returns {Promise<{ followed: true } | { record: object }>} followed: another process does it
 */
export async function follow(startFile, o = {}) {
  const times = { ...TIMES, ...o.times };
  const p = readObject(startFile);
  const files = filesOf(p);
  if (!files || path.resolve(files.start) !== path.resolve(startFile)) throw new Error('not a start file of a run on another machine');
  const link = (o.linkOf ?? linkOf)(p.machine);
  if (!link) throw new Error(`there is no machine ${p.machine} on this computer`);
  if (!(await takeFollow(files, times))) return { followed: true };
  try {
    return await followRun(p, files, link, times, o);
  } finally {
    leaveFollow(files);
  }
}

async function followRun(p, files, link, times, o) {
  const CR = core('clientRunner.js');
  const r = remoteRun(p, files, link, { times, isOpen: o.isOpen ?? attemptOpen, eventsMax: o.eventsMax ?? EVENTS_MAX });
  const { state } = r;
  /** runBuilder does not know the ends of a run on another machine, so its record gets the right one here. */
  const complete = (record) => {
    if (!state.outcome || record.outcome === state.outcome) return record;
    const out = { ...record, done: false, outcome: state.outcome, detail: CR.OUTCOMES[state.outcome] };
    writeObject(files.finish, out);
    return out;
  };
  const before = readObject(files.finish);
  if (isOver(state, before)) {
    const record = complete(before); // the follower before this one was killed after the work was home, or could not clean
    await tidy(p, link, r);
    return { record };
  }
  const last = { home: state.home, why: state.why };
  r.save({ home: null, outcome: null, why: null, left: false });
  fs.rmSync(files.finish, { force: true });
  fs.rmSync(files.events, { force: true }); // written again from the raw events, so none is there twice

  const watch = setInterval(r.look, times.poll);
  let first = true;
  let record;
  try {
    record = await CR.runBuilder(p, {
      adapter: adapterFor(p, r.onFinal),
      program: { command: 'env', pre: [] },
      transport: r.transport,
      onStop: r.onStop,
      pollMs: NEVER_MS, // it waits 20 s for an end after a stop, and the way home can take longer
      limitMs: NEVER_MS,
      // Its first question is where the branch was at the start. After a follower that was killed the branch may have moved.
      tipOf(_dir, branch) {
        const start = first;
        first = false;
        return start ? p.remote.sent : tipOf(gitDir(p), branch);
      },
      // From the start: also without what came with a newer base branch, which may have been rewritten here since.
      newCommits: ({ branch, before: from, base }) => (from && base ? countNew(gitDir(p), branch, [from, base, ...(from === p.remote.sent ? [r.beganAt()] : [])]) : null),
      commitWork: () => 0,
      uncommitted: () => r.ended()?.uncommitted ?? null,
    });
  } finally {
    clearInterval(watch);
  }
  record = complete(record);
  if (state.home === 'not-home' && last.home === 'not-home' && last.why === state.why && before?.finished_at) {
    // Nothing new: with the same time the queue does not wake anybody for it again.
    record = { ...record, finished_at: before.finished_at };
    writeObject(files.finish, record);
  }
  await tidy(p, link, r);
  return { record };
}

/**
 * Keeps the newest base branch on a machine for as long as runs wait there, so that they start from it (worker.mjs BASE_REF).
 * Gives a function to call often: it looks every `times.wait`, and sends only what is new. What goes wrong is one line in the log
 * of a run that waits, and is tried again at the next look; until then the runs start from the last one that came through.
 * @param {(run: string) => boolean} follows does this process follow the run?
 */
function baseSender(link, times, follows) {
  let lookedAt = 0;
  let busy = false;
  let said = null;
  const send = async () => {
    for (const on of runsOn(link.dir)) {
      const p = follows(on.run) ? readObject(on.start) : null;
      const files = filesOf(p);
      const state = files && readObject(files.remote);
      if (!state?.waits || !state.repo) continue;
      const tip = tipOf(gitDir(p), p.base_branch);
      if (tip && tip === baseThere.get(link.dir)) return;
      let why = tip ? null : `there is no branch ${p.base_branch} here`;
      try {
        why ??= (await notSendable(gitDir(p), tip)) ?? (await push(p, link, state.repo, [`+${tip}:${BASE_REF}`]));
      } catch (e) {
        why = e.message;
      }
      if (!why) baseThere.set(link.dir, tip);
      else if (why !== said) core('clientRunner.js').appendEvent(files.events, 'note', { text: `the newest ${p.base_branch} is not on ${p.machine} yet, so what waits there starts from an older one: ${why}` });
      said = why;
      return;
    }
  };
  return () => {
    if (busy || Date.now() - lookedAt < times.wait) return;
    lookedAt = Date.now();
    busy = true;
    send()
      .catch(() => {}) // error-ignored: a file that could not be read or written now is tried again at the next look
      .finally(() => (busy = false));
  };
}

/**
 * Follows a run, and each other run of the same project on the same machine that nobody follows. A run this process has followed
 * to an end is taken up again only when somebody asks (handOver). Ends when nothing is left to follow.
 * @returns {Promise<void>} throws what the first run threw
 */
export async function followAll(startFile, o = {}) {
  const times = { ...TIMES, ...o.times };
  const first = readObject(startFile);
  const link = filesOf(first) && (o.linkOf ?? linkOf)(first.machine);
  if (!link) return void (await follow(startFile, o)); // says why not
  const mine = hostFile(link.dir, first.remote.project);
  const active = new Set();
  const seen = new Map(); // run -> when its file was last touched, as we took it up
  let failed = null;
  const go = (run, start) => {
    active.add(run);
    follow(start, o)
      .catch((e) => {
        if (start === startFile) failed = e;
      })
      .finally(() => active.delete(run));
  };
  const stamp = (on) => fs.statSync(on.file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  /**
   * One more run that nobody has taken up, one at a time: many connections at once would be refused over there. Those of a list that are
   * not sent yet are taken all at once, since they share theirs.
   */
  const pick = () => {
    let took = false;
    for (const on of runsOn(link.dir)) {
      if (active.has(on.run) || on.root !== first.root || seen.get(on.run) >= stamp(on)) continue;
      const p = readObject(on.start);
      if (!p) continue; // the launcher writes it right after the file we saw
      seen.set(on.run, stamp(on));
      if (p.remote?.project !== first.remote.project) continue;
      const unsent = p.many && !readObject(filesOf(p)?.remote)?.asked;
      go(on.run, on.start);
      if (!unsent) return true;
      took = true;
    }
    return took;
  };
  const sendBase = baseSender(link, times, (run) => active.has(run));
  const own = runsOn(link.dir).find((x) => x.run === first.remote.run);
  if (own) seen.set(own.run, stamp(own));
  sureHostOf(link.dir, first.remote.project); // once: a dead one with a pid in use would keep the other runs from us
  go(first.remote.run, startFile);
  try {
    for (let saidAt = 0; ; await sleep(times.pick)) {
      const other = hostOf(link.dir, first.remote.project);
      if (!other || other.pid === process.pid) {
        if (Date.now() - saidAt > HOST_OLD_MS / 4) {
          writeObject(mine, { pid: process.pid, started: new Date(Date.now() - process.uptime() * 1000).toISOString(), at: new Date().toISOString() });
          saidAt = Date.now();
        }
        sendBase();
        if (pick() || active.size) continue;
        fs.rmSync(mine, { force: true });
        if (!pick()) break; // one that was sent just before the file went
        saidAt = 0;
      } else if (!active.size) break; // another process does this
    }
  } finally {
    if (readObject(mine)?.pid === process.pid) fs.rmSync(mine, { force: true });
  }
  if (failed) throw failed;
}

/** The follower's variables: without those that would make its commands count as the plugin's. */
export const followerEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => !k.toUpperCase().startsWith('RAVENSEAT_PLUGIN')));

/** Starts a follower for a start file, detached. */
export function startFollower(startFile, root) {
  const child = spawn(process.execPath, [SELF, '--follow', startFile], core('hideWindows.cjs').hiddenStart({ cwd: root, detached: true, stdio: 'ignore', env: followerEnv() }));
  child.on('error', () => {}); // error-ignored: without a pid or a beat the caller says that it did not start
  return child;
}

/** Waits for the follower's own beat. False when it ended first or the time is up. */
export async function hasBeat(child, files, limitMs) {
  for (const until = Date.now() + limitMs; ; await sleep(100)) {
    if (readObject(files.beat)?.pid === child.pid) return true;
    if (child.exitCode !== null || child.signalCode !== null || !child.pid || Date.now() > until) return false;
  }
}

/** Ends a follower that did not come up, and all it started. One that has exited is left alone: its number can be another program's. */
function endFollower(child, kill = core('treeRun.js').killTree) {
  if (child.pid && child.exitCode === null && child.signalCode === null) kill(child.pid);
}

/** How long the launcher waits for the machine to have the task, so that "sent" is true when it says so. */
const SENT_MS = 30_000;

// ---- The launcher ----------------------------------------------------------------------------------------------------------------

/** How long the queue lets the launcher run. */
function launcherLimit() {
  try {
    return core('trackLauncher.js').launchConfig(core('queueConfig.js').config()).timeoutSec * 1000;
  } catch {
    return MINUTE; // error-ignored: the queue's own default
  }
}

/** What the test task proved on this machine (setup.mjs readyOf), or null. */
async function readyOf({ link }) {
  if (!fs.existsSync(path.join(path.dirname(SELF), 'setup.mjs'))) return null;
  return (await import(new URL('./setup.mjs', import.meta.url).href)).readyOf(link);
}

/** Is the worktree the task's own, and on its branch? Throws why not. */
async function checkTree(p, real) {
  if (real(await mustGit(p.worktree, 'rev-parse', '--show-toplevel')) !== real(p.worktree) || real(p.worktree) === real(p.root)) throw new Error('the worktree of the task is not one of its own');
  const detached = core('clientRunner.js').takeBranch(p);
  if (detached) throw new Error(detached);
  if ((await mustGit(p.worktree, 'symbolic-ref', '--short', 'HEAD')) !== p.branch) throw new Error(`the worktree is not on ${p.branch}`);
}

/** The checks that need no connection. Gives what the start file adds; throws why the task cannot be sent. `known`: answers that many tasks share. */
async function checkHere(p, known = new Map()) {
  const once = (key, ask) => known.get(key) ?? known.set(key, ask()).get(key);
  const later = p?.later_worktree === true && !fs.existsSync(p.worktree); // only its branch is here
  const CR = core('clientRunner.js');
  if (p?.schema !== 'ravenseat.launch.v1' || p.role !== 'track' || p.mode !== 'local') throw new Error('this is no launch file for a track');
  if (!p.machine) throw new Error('the plugin machines only starts a task that names a machine: ravenseat start <id> --machine <name>');
  const run = `${p.task_id}-${p.attempt_id}`;
  if (!RUN_ID.test(run)) throw new Error(`the task id ${plain(p.task_id)} is too long or has characters that cannot be used on another machine`);
  if (!CR.runFiles(p.report_file, p.attempt_id)) throw new Error('the launch file has no usable report path');
  for (const k of ['root', ...(later ? [] : ['worktree']), 'prompt_file']) if (!path.isAbsolute(String(p[k])) || !fs.existsSync(p[k])) throw new Error(`the launch file has no usable ${k}`);
  const real = (f) => fs.realpathSync.native(f);
  if (!later) await checkTree(p, real);
  const sent = later ? tipOf(p.root, p.branch) : await mustGit(p.worktree, 'rev-parse', '--verify', 'HEAD^{commit}');
  if (!sent) throw new Error(`there is no branch ${plain(p.branch)} here`);
  const why = await once(sent, () => notSendable(gitDir(p), sent));
  if (why) throw new Error(why);
  const setting = (key) => once(key, async () => (await git(gitDir(p), ['config', '--get', key])).out.replace(/[<>\p{Cc}]/gu, '').trim());
  const author = { name: await setting('user.name'), email: await setting('user.email') };
  if (!author.name || !author.email) throw new Error('git has no user.name and user.email here, and the commits over there are made with them');
  const root = real(p.root);
  const project = `${path.basename(root).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40) || 'project'}-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
  return { run, sent, project, author };
}

/** Keeps here how many the machine runs at once, as it said it itself. lib/machineShare.js weighs by it. False when it could not be written. */
export function noteLimit(dir, atOnce) {
  try {
    writeObject(path.join(dir, 'limit.json'), { at_once: atOnce });
    return true;
  } catch {
    return false; // error-ignored: tasks are shared out by the number from before, and the machine keeps its own
  }
}

/** The start of a message that says that nothing was sent and why this machine is no use now. lib/machineShare.js reads it. */
const noTask = (machine) => `${machine} takes no task now: `;
const noClient = (machine, client) => `${machine} takes no ${client} task now: `;
const CHECK_KEPT_MS = 5 * MINUTE;

/**
 * Does the machine answer, and has it what the task needs? Throws why not. Resolves to: has its script a list? The clients there are
 * asked at most once in five minutes, since that takes seconds and many tasks can be sent after each other.
 */
async function checkThere(p, link, ready, limitMs) {
  const add = `Next: ravenseat machines add ${p.machine} <user@host>`;
  const kept = path.join(link.dir, 'checked-clients.json');
  if (!ready) throw new Error(`${noTask(p.machine)}${p.machine} is not ready: no test task has come home from it. ${add}`);
  if (!ready.clients?.includes(p.client)) throw new Error(`${noClient(p.machine, p.client)}${p.client} is not tested on ${p.machine}: sign in there, then add the machine again. ${add}`);
  const last = readObject(kept);
  const age = Date.now() - Date.parse(last?.at ?? '');
  if (age >= 0 && age < CHECK_KEPT_MS && last.clients?.includes(p.client)) {
    const there = await link.run('list', undefined, {}, { limitMs });
    if (!there.ok) throw new Error(noTask(p.machine) + there.why);
    noteLimit(link.dir, there.at_once);
    return true;
  }
  const r = await link.run('check', undefined, {}, { limitMs });
  if (!r.ok) throw new Error(noTask(p.machine) + r.why);
  if (!r.git) throw new Error(`${noTask(p.machine)}git was not found on ${p.machine}`);
  const client = r.clients?.[p.client];
  if (client?.found !== 'yes') throw new Error(`${noClient(p.machine, p.client)}${p.client} was not found on ${p.machine}`);
  if (client.signed_in === 'no') throw new Error(`${noClient(p.machine, p.client)}${p.client} is not signed in on ${p.machine}. Sign in there, as the same user, and start the task again.`);
  if (!r.list) return false;
  const usable = Object.keys(r.clients).filter((id) => r.clients[id]?.found === 'yes' && r.clients[id].signed_in !== 'no');
  writeObject(kept, { at: new Date().toISOString(), clients: usable });
  return true;
}

/** Tries again to clean the runs that are over. */
async function cleanUp(link, o) {
  for (const other of runsOn(link.dir)) {
    const files = filesOf(readObject(other.start));
    // Over, but not cleaned: that is tried again now.
    if (files && isOver(readObject(files.remote), readObject(files.finish))) await follow(other.start, o);
  }
}

/** Notes the run on the machine. Throws when another run has it and the script there has no list to put this one on. */
function claim(p, link, run, startFile, hasList) {
  const [busy] = runsOn(link.dir);
  if (busy && !hasList) throw new Error(`${noTask(p.machine)}${p.machine} still has ${plain(busy.run)}, and the script there is too old for more than one task. Next: ravenseat machines add ${p.machine} <user@host>`);
  for (let n = 1; ; n++) {
    try {
      fs.writeFileSync(runFile(link.dir, n), `${JSON.stringify({ v: 1, run, task: p.task_id, start: startFile, root: p.root, at: new Date().toISOString() })}\n`, { flag: 'wx' });
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

/** Waits until the machine has the run. Gives what to add to the note; throws when it certainly does not go there. */
async function isSent(files, limitMs) {
  for (const until = Date.now() + limitMs; Date.now() < until; await sleep(100)) {
    const state = readObject(files.remote);
    if (state?.waits) return ', waits for its turn there';
    if (state?.started_at) return '';
    if (state?.home === 'none') throw new Error(state.why ?? 'it was not started there');
  }
  return ', NOT SENT YET: this computer goes on trying, so leave it on';
}

/**
 * The launcher's work: { pid, heartbeat_file, note }, or it throws why nothing was started. When the follower does not answer in
 * time it is ended, and the machine is asked to stop the run, before the task goes back to waiting.
 */
export async function launchFile(file, o = {}) {
  const limitMs = o.limitMs ?? launcherLimit();
  const until = Date.now() + limitMs * 0.7; // the rest is for the stop
  const p = readObject(file);
  const remote = await checkHere(p);
  const start = { ...p, remote };
  const files = filesOf(start);
  const again = `attempt ${p.attempt_id} was started before`;
  if (fs.existsSync(files.start)) throw new Error(again);
  const link = (o.linkOf ?? linkOf)(p.machine);
  if (!link) throw new Error(`there is no machine named ${p.machine}. Next: ravenseat machines add ${p.machine} <user@host>`);
  const hasList = await checkThere(p, link, await (o.readyOf ?? readyOf)(link), Math.max(1000, (until - Date.now()) * 0.8));
  await cleanUp(link, o);
  claim(p, link, remote.run, files.start, hasList);
  try {
    fs.mkdirSync(path.dirname(files.start), { recursive: true });
    fs.writeFileSync(files.start, `${JSON.stringify(start, null, 2)}\n`, { flag: 'wx' });
  } catch (e) {
    release(link.dir, remote.run);
    throw new Error(e.code === 'EEXIST' ? again : `the start file could not be written (${e.code})`);
  }
  const answer = async (pid) => ({ pid, heartbeat_file: files.beat, note: `on ${p.machine}${await isSent(files, Math.min(o.sentMs ?? SENT_MS, Math.max(0, until - Date.now())))}` });
  if (await handOver(link.dir, remote.run, files, limitMs / 6)) return answer(readObject(files.beat)?.pid ?? process.pid);
  const child = (o.startFollower ?? startFollower)(files.start, p.root);
  if (await hasBeat(child, files, Math.max(limitMs / 12, until - Date.now()))) {
    child.unref();
    return answer(child.pid);
  }
  endFollower(child, o.kill);
  // run.json stays: the next sync sees that the attempt is closed, and makes sure that nothing runs there.
  const r = await link.run('stop', remote.run, {}, { limitMs: Math.max(1000, limitMs * 0.15) });
  throw new Error(
    r.ok || r.code === 'no-run'
      ? `the follower did not start, and nothing runs on ${p.machine}. Next: ravenseat machines sync`
      : `the follower did not start, and ${p.machine} could not be asked to stop the run, so it may still go there. Next: ravenseat machines sync`,
  );
}

/** Runs `work` for each, a few at a time. */
async function eachOf(list, work, width = 6) {
  const left = [...list];
  await Promise.all(Array.from({ length: width }, async () => {
    while (left.length) await work(left.shift());
  }));
}

/**
 * The launcher's work for a list (`list` in the launch file: the launch files of tasks for one machine). Resolves to an answer for each
 * task: { pid, heartbeat_file, note }, or { error }: this one was not sent. One that was given before, and may not have got there, is
 * taken up again as the same run, so the machine never has it twice.
 */
export async function launchList(list, o = {}) {
  const until = Date.now() + (list.limit_ms ?? o.limitMs ?? launcherLimit()) * 0.8;
  const answers = {};
  const fail = (t, e) => void (answers[t.p.task_id] = { error: plain(e.message) });
  const tasks = list.list.map((file) => ({ p: readObject(file) })).filter((t) => t.p);
  const open = () => tasks.filter((t) => !answers[t.p.task_id]);
  const known = new Map();
  await eachOf(tasks, async (t) => {
    try {
      const files = filesOf({ ...t.p, remote: {} });
      const before = files && readObject(files.start);
      t.again = Boolean(before?.remote);
      t.start = t.again ? before : { ...t.p, many: true, remote: await checkHere(t.p, known) };
      t.files = filesOf(t.start);
    } catch (e) {
      fail(t, e);
    }
  });
  if (!open().length) return answers;
  const link = (o.linkOf ?? linkOf)(list.machine);
  if (!link) throw new Error(`there is no machine named ${list.machine}. Next: ravenseat machines add ${list.machine} <user@host>`);
  const proved = await (o.readyOf ?? readyOf)(link);
  let hasList = true;
  for (const client of new Set(open().map((t) => t.p.client))) {
    const its = open().filter((t) => t.p.client === client);
    try {
      hasList = await checkThere(its[0].p, link, proved, Math.max(1000, (until - Date.now()) * 0.6));
    } catch (e) {
      const none = e.message.startsWith(noTask(list.machine)); // for no client: it is not asked again for the next one
      (none ? open() : its).forEach((t) => fail(t, e));
      if (none) break;
    }
  }
  if (open().length) await cleanUp(link, o);
  for (const t of open()) {
    const { run } = t.start.remote;
    let made = false;
    try {
      if (!t.again) {
        fs.mkdirSync(path.dirname(t.files.start), { recursive: true });
        fs.writeFileSync(t.files.start, `${JSON.stringify(t.start, null, 2)}\n`, { flag: 'wx' }); // refuses when another command was first
        made = true;
      }
      const on = runsOn(link.dir).find((x) => x.run === run);
      if (!on) claim(t.p, link, run, t.files.start, hasList);
      else if ((await followerOf(t.files)) === null) fs.utimesSync(on.file, new Date(), new Date()); // asks the follower that lives
    } catch (e) {
      if (made) fs.rmSync(t.files.start, { force: true });
      fail(t, e);
    }
  }
  const [first] = open();
  if (!first) return answers;
  let pid = sureHostOf(link.dir, first.start.remote.project)?.pid;
  if (!pid) {
    const child = (o.startFollower ?? startFollower)(first.files.start, first.p.root);
    if (await hasBeat(child, first.files, Math.max(5000, (until - Date.now()) / 2))) child.unref();
    else endFollower(child, o.kill);
    pid = child.pid;
  }
  await Promise.all(open().map(async (t) => {
    try {
      // Without a follower it says NOT SENT YET, which is true: the timer, or the same command again, goes on with the same run.
      const how = await isSent(t.files, Math.min(o.sentMs ?? Infinity, Math.max(0, until - Date.now())));
      answers[t.p.task_id] = { pid, heartbeat_file: t.files.beat, note: `on ${list.machine}${how}` };
    } catch (e) {
      fail(t, e);
    }
  }));
  return answers;
}

/** The plugin's answer to the point `launch`: one JSON line, or one line that says why not. Resolves to the exit code. */
export async function launch() {
  try {
    const file = process.env.RAVENSEAT_LAUNCH_FILE;
    const list = readObject(file);
    if (Array.isArray(list?.list)) writeObject(list.answers, await launchList(list));
    else console.log(JSON.stringify(await launchFile(file)));
    return 0;
  } catch (e) {
    console.error(plain(e.message));
    return 1;
  }
}

if (process.argv[2] === '--follow' && process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF))
  followAll(process.argv[3]).then(
    () => process.exit(0),
    () => process.exit(1), // error-ignored: nobody reads its output; without a finish file the queue says that it is gone
  );
