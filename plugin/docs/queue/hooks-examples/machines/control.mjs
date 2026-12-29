// =============================================================
// control.mjs: the runs on other machines, seen and steered from here (plugin `machines`, MACH-RUN-1).
//
//   status(args)            what runs where, who follows it, and when the machine last answered
//   stop([<task id>])       ends the client over there; work it had committed comes home
//   stop([<run id>, '--machine', <name>])   ends that run only. One with no run.json here any more, which `remove` names, leaves its work there
//   limit([<name>, <number>])  how many tasks run at the same time there. The number is kept on that machine, with a copy in its folder here
//   sync([<task id>], o)    follows again each run that nobody follows. Safe at any time: the plugin's timer calls it too
//   sync([<task id>, '--discard'])   removes one run that ended and was left over there, and says first what is thrown away
//
// Each prints its own lines and resolves to the exit code. A run is found from run.json in the machine's folder, which launch.mjs
// writes; only runs of this project are touched. Tested in tests/orchestrator/lib/__tests__/machinesRun.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { core, filesOf, followerOf, git, handOver, hasBeat, isOver, linkOf, noteLimit, plain, readObject, readQueue, release, runsOn, startFollower } from './launch.mjs';

const MINUTE = 60_000;
const QUIET_CONTACT_MS = 5 * MINUTE;
const TIMES = Object.freeze({ start: 15_000, settle: 20_000, stop: 100_000, again: 5 * MINUTE, half: 10 * MINUTE, ask: 2 * MINUTE });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Prints a line. `o.print` and `o.printError`: where it goes instead, for the tests. */
const printer = ({ print = console.log }) => (text) => print(plain(text));

/** How long ago a time was, in words, or null when it is no time. */
export function ago(text) {
  const at = Date.parse(text ?? '');
  if (!Number.isFinite(at)) return null;
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 120) return `${s} s`;
  return s < 7200 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}

const real = (dir) => {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return null; // error-ignored: a project that is gone is not this one
  }
};

const baseOf = (home) => path.join(home, '.ravenseat', 'machines');

/**
 * The runs that are on one machine, each { machine, dir, on, ours, waits, p, files }. p and files are null without a start file.
 * waits: it is on the list there and has not begun.
 */
export function runsAt(machine, { home = os.homedir(), root = core('projectRoot.js').roots().main } = {}) {
  const dir = path.join(baseOf(home), machine);
  const here = real(root);
  return runsOn(dir).map((on) => {
    const p = readObject(on.start);
    const files = filesOf(p);
    return { machine, dir, on, ours: here !== null && real(on.root) === here, waits: Boolean(files && readObject(files.remote)?.waits && !readObject(files.finish)), p, files };
  });
}

/** The runs that are on a machine, each as runAt gives it. */
function allRuns({ home = os.homedir(), root = core('projectRoot.js').roots().main } = {}) {
  const base = baseOf(home);
  const names = fs.existsSync(base) ? fs.readdirSync(base).sort() : [];
  return names.flatMap((machine) => runsAt(machine, { home, root }));
}

/** This project's runs, or those of one task. */
const ourRuns = (id, o) => allRuns(o).filter((r) => r.ours && (id === undefined || r.on.task === id));

/**
 * What a run that ended brought home, in words. The count in the finish file is of new commits on the branch here, so it says
 * something about the other machine's work only when that work is home.
 */
export function cameHome(finish, state, branch) {
  if (!finish || !state?.home) return `it is not known what came home to ${branch}`;
  if (state.home !== 'home') return `nothing came home to ${branch}`;
  const n = finish.commits;
  if (!Number.isInteger(n)) return `the work came home to ${branch}, but its commits could not be counted`;
  return n === 0 ? `no new commits came home to ${branch}` : `${n} commit${n === 1 ? '' : 's'} came home to ${branch}`;
}

/** One run in words. */
async function describe({ machine, on, p, files }, times) {
  const head = `${on.task} on ${machine}`;
  if (!files) return `${head}: its start file cannot be read here, so it is not known whether it runs there. Next: ravenseat machines sync ${on.task}`;
  const state = readObject(files.remote);
  const finish = readObject(files.finish);
  const contact = ago(state?.contact_at);
  const last = contact ? `last contact ${contact} ago (${state.contact_at})` : 'no contact yet';
  const sync = `Next: ravenseat machines sync ${on.task}`;
  const why = state?.why ? `: ${state.why}` : '';
  const stop = state?.stop === 'unconfirmed' && !state.full ? 'the stop is not confirmed, so it may still run there; ' : '';
  if (isOver(state, finish)) return `${head}: ended (${finish.outcome}), ${cameHome(finish, state, p.branch)}${why}.${state.left ? '' : ` It is not removed there yet. ${sync}`}`;
  const pid = await followerOf(files, times);
  // With a full disk over there the client has ended, also while a follower tries again.
  if (state?.full) return `${head}: not home, ${last}: ${state.full}. ${sync}`;
  if (finish && pid === null) return `${head}: not home, ${finish.commits === 0 ? `no new commits on ${p.branch}, ` : ''}${stop}${last}${why}. ${sync}`;
  const unsent = state?.asked === false && !state.started_at;
  const parts = [state?.waits ? 'waits for its turn there' : unsent ? 'not sent yet' : `running ${ago(state?.started_at ?? on.at) ?? 'for an unknown time'}`];
  parts.push(pid === null ? 'NOT followed' : pid > 0 ? `followed by pid ${pid}` : 'followed');
  const seen = Date.parse(state?.contact_at ?? on.at);
  if (Number.isFinite(seen) && Date.now() - seen > QUIET_CONTACT_MS) parts.push('NO CONTACT');
  parts.push(last);
  if (state?.stop === 'asked') parts.push('a stop is asked for');
  return `${head}: ${parts.join(', ')}${stop && `; ${stop.slice(0, -2)}`}.${pid === null ? ` ${sync}` : ''}`;
}

/** Prints what runs on other machines. `o`: another home, project or times, for the tests. */
export async function status(_args = [], o = {}) {
  const say = printer(o);
  const runs = allRuns(o);
  if (!runs.length) say('Nothing runs on another machine.');
  for (const machine of new Set(runs.map((r) => r.machine))) {
    const here = runs.filter((r) => r.machine === machine);
    if (here.some((r) => !r.ours)) say(`${machine} is busy with a task of another project.`);
    const waiting = [];
    for (const r of here.filter((x) => x.ours)) {
      // One line for all that wait, but for one with something to say.
      if (r.waits && (await followerOf(r.files, o.times)) !== null && readObject(r.files.remote).stop === null) waiting.push(r.on.task);
      else say(await describe(r, o.times));
    }
    if (waiting.length) say(`${machine}: ${waiting.length} ${waiting.length === 1 ? 'waits for its' : 'wait for their'} turn there: ${waiting.join(', ')}.`);
  }
  return 0;
}

/**
 * Starts a follower when nobody follows the run. Gives followed (one was there), started, ended (it is done already) or failed.
 */
async function ensureFollower(r, o, times) {
  if ((await followerOf(r.files, { ...times, sure: true })) !== null) return 'followed';
  if (await handOver(r.dir, r.on.run, r.files, times.start)) return 'started';
  const child = (o.startFollower ?? startFollower)(r.on.start, r.on.root);
  const beats = await hasBeat(child, r.files, times.start);
  child.unref();
  if (beats) return 'started';
  // It may have ended at once: another one was first, or only the clean-up was left.
  if (child.exitCode === 0) return (await followerOf(r.files, times)) !== null ? 'followed' : 'ended';
  return 'failed';
}

/** Waits until the follower has done all it can: the machine is free, or it wrote how the run ended and is gone. */
async function settled({ dir, on, files }, limitMs, times) {
  for (const until = Date.now() + limitMs; Date.now() < until; await sleep(200)) {
    if (!runsOn(dir).some((x) => x.run === on.run) || (fs.existsSync(files.finish) && (await followerOf(files, times)) === null)) return;
  }
}

/** Ends a run by its own id on a machine, when run.json is gone here. Says what it left there, and brings nothing home. */
async function stopThere(run, machine, o, times, say) {
  const link = (o.linkOf ?? linkOf)(machine);
  const r = await askThere(link, machine, 'stop', run, times);
  if (r.code === 'no-run') {
    say(`There is no run ${run} on ${machine}. Next: ravenseat machines remove ${machine}`);
    return 0;
  }
  if (!r.ok) {
    say(`${run} on ${machine}: ${r.code === 'disk-full' ? '' : 'the stop is not confirmed, so it may still run there: '}${r.why}`);
    return 1;
  }
  const root = o.root ?? core('projectRoot.js').roots().main;
  say(`${run} on ${machine}: ended (${r.state.reason}). Left there: ${await whatIsThere(r.state, root)}.`);
  say(`To keep any of it, copy it first from ~/.ravenseat-worker/${link.link.main}/runs/${run} on that machine. This deletes it: ravenseat machines remove ${machine}`);
  return 0;
}

/** Asks the other machine to end the client of a task. Exit 0 only when it has. */
export async function stop(args = [], o = {}) {
  const times = { ...TIMES, ...o.times };
  const say = printer(o);
  let [id] = args;
  let runs;
  if (args.length > 1) {
    const [run, flag, machine] = args.flatMap((a) => (a.startsWith('--machine=') ? ['--machine', a.slice(10)] : [a]));
    if (flag !== '--machine' || !machine || run.startsWith('-')) {
      say('Usage: ravenseat machines stop <task id>, or: ravenseat machines stop <run id> --machine <name>');
      return 1;
    }
    const held = allRuns(o).find((r) => r.machine === machine && r.on.run === run);
    if (!held) return stopThere(run, machine, o, times, say);
    if (!held.ours) {
      say(`${run} on ${machine} is a task of another project. Stop it from there: ravenseat machines stop ${held.on.task}`);
      return 1;
    }
    id = held.on.task; // it is known here, so its work can come home
    runs = [held]; // never another run of the task
  }
  runs ??= id ? ourRuns(id, o) : [];
  if (!runs.length) {
    say(id ? `${id} does not run on another machine. See: ravenseat machines status` : 'Usage: ravenseat machines stop <task id>');
    return 1;
  }
  let code = 0;
  for (const r of runs) {
    if (!r.files) {
      say(await describe(r, times));
      code = 1;
      continue;
    }
    core('clientRunner.js').requestStop(r.on.start); // stays, so a sync repeats a stop that did not get through
    const how = await ensureFollower(r, o, times);
    if (how !== 'failed' && how !== 'ended') await settled(r, times.stop, times);
    const finish = readObject(r.files.finish);
    const state = readObject(r.files.remote);
    if (isOver(state, finish)) say(`${id} on ${r.machine}: ended (${finish.outcome})${state.home === 'home' ? `, ${finish.commits ?? 0} commit(s) came home` : ''}${state.why ? `: ${state.why}` : ''}.`);
    else {
      const what = state?.stop === 'confirmed' || state?.full ? 'it is stopped, but its work is not home yet' : 'the stop is not confirmed, so it may still run there';
      say(`${id} on ${r.machine}: ${what}${state?.why ? ` (${state.why})` : ''}. Next: ravenseat machines sync ${id}`);
      code = 1;
    }
  }
  return code;
}

/** Sets how many tasks run at the same time on a machine. Exit 0 only when the machine has it. */
export async function limit(args = [], o = {}) {
  const say = printer(o);
  const [name, number] = args;
  if (args.length !== 2 || !/^\d{1,2}$/.test(number) || Number(number) < 1 || Number(number) > 20) {
    say('Usage: ravenseat machines limit <name> <number from 1 to 20>');
    return 1;
  }
  const link = (o.linkOf ?? linkOf)(name);
  const r = link ? await link.run('limit', undefined, { at_once: Number(number) }, { limitMs: TIMES.ask }) : { ok: false, why: `there is no machine ${name} on this computer` };
  const old = r.code === 'input' && /^unknown verb/.test(r.why ?? '');
  say(r.ok ? `${name} runs up to ${r.at_once} task(s) at the same time.` : `Not changed: ${old ? `the script on ${name} is older. Next: ravenseat machines add ${name} <user@host>` : r.why}`);
  if (!r.ok) return 1;
  if (!noteLimit(link.dir, r.at_once)) say('It could not be noted here, so ravenseat start with several machines does not count with it. Run the same command again.');
  return 0;
}

/** A launcher makes run.json first and the start file right after it: until this is over, a missing one says nothing. */
const justBegun = (on, times) => Date.now() - Date.parse(on.at) < times.half;

/** Asks a machine about a run that this computer may have no files of: the worker's answer, or { why }. */
async function askThere(link, machine, verb, run, times) {
  return link ? link.run(verb, run, {}, { limitMs: times.ask }) : { ok: false, code: 'no-link', why: `there is no machine ${machine} on this computer` };
}

/** The places worker.mjs names (strayWork) when that is the whole problem, such as `side (2)` and `git stash`; else none. */
const strayPlaces = (problem) => /^commits that are not on the task's branch: ([^;]+)$/.exec(problem ?? '')?.[1].split(', ') ?? [];

/**
 * What a run that ended has over there, in words. `state` comes from the other machine. `clean`: only the run goes (--discard), so
 * its other branches and its stash stay in the repo there.
 */
export async function whatIsThere(state, root, { clean = false } = {}) {
  const parts = [];
  if (state.uncommitted) parts.push('files that were not committed');
  else if (state.uncommitted !== false) parts.push('files that may not be committed');
  const stray = strayPlaces(state.problem);
  const stays = stray.filter((place) => clean && !place.startsWith('no branch ('));
  const goes = stray.filter((place) => !stays.includes(place));
  if (goes.length) parts.push(`commits that are not on the task's branch: ${goes.join(', ')}`);
  // With another problem the branch does not tell which commits were made there.
  if ((!state.problem || stray.length) && state.tip !== state.base) {
    const known = /^[0-9a-f]{40,64}$/.test(state.tip ?? '');
    const here = known && (await git(root, ['for-each-ref', '--count=1', '--contains', state.tip, 'refs/heads']));
    parts.push(here && here.code === 0 && here.out ? 'its commits (they are here too)' : 'its commits (NOT on a branch here)');
  }
  if (stays.length) return `${[...parts, 'its report'].join(', ')} and its log. NOT thrown away, it stays in the project's repo there: ${stays.join(', ')}`;
  const problem = state.problem && !stray.length ? `. The run ended with a problem (${state.problem}), so there may be commits there that are NOT here` : '';
  return `${[...parts, 'its report'].join(', ')} and its log${problem}`;
}

/** Removes one run of a task that ended and was left on the other machine. Resolves to the exit code. */
async function discard(id, o, times, say) {
  if (!id) {
    say('Usage: ravenseat machines sync <task id> --discard');
    return 1;
  }
  const root = o.root ?? core('projectRoot.js').roots().main;
  const queue = (o.readQueue ?? readQueue)();
  // A machine is free when a run is left on it, so those are known from the attempts in the queue.
  const sent = (queue?.tasks.find((t) => t.id === id)?.attempts ?? []).filter((x) => x.launched?.machine).map((x) => ({ machine: x.launched.machine, run: `${id}-${x.id}` }));
  const held = ourRuns(id, o).map((r) => ({ machine: r.machine, run: r.on.run, held: r }));
  const all = [...held, ...sent.filter((s) => !held.some((h) => h.machine === s.machine && h.run === s.run))];
  let code = 0;
  let removed = false;
  let said = false;
  const no = (text) => {
    say(text);
    said = true;
    code = 1;
  };
  for (const { machine, run, held: r } of all) {
    const name = `${run} on ${machine}`;
    if (r && !r.files && justBegun(r.on, times)) {
      no(`${name}: it is just being started, so nothing is thrown away.`);
      continue;
    }
    if (r?.files && (!isOver(readObject(r.files.remote), readObject(r.files.finish)) || (await followerOf(r.files, times)) !== null)) {
      no(`${name} is not home yet, so nothing is thrown away. Next: ravenseat machines sync ${id}`);
      continue;
    }
    const link = (o.linkOf ?? linkOf)(machine);
    const seen = await askThere(link, machine, 'state', run, times);
    if (seen.code === 'no-run') {
      if (r) release(r.dir, run);
    } else if (!seen.ok) no(`${name} could not be looked at: ${seen.why}`);
    else if (seen.state?.status !== 'ended') no(`${name} still runs there, so nothing is thrown away.`);
    // Run names are made of task and attempt, so another project can have the same one there.
    else if (!/^[0-9a-f]{40,64}$/.test(seen.state.base ?? '') || (await git(root, ['cat-file', '-e', `${seen.state.base}^{commit}`])).code !== 0) no(`${name} began at a commit that is not here, so it may be of another project, and nothing is thrown away.`);
    else if (removed) say(`${name} is left too. Next: ravenseat machines sync ${id} --discard`);
    else {
      say(`${name}, ended ${seen.state.ended_at}: throwing away ${await whatIsThere(seen.state, root, { clean: true })}.`);
      const done = await askThere(link, machine, 'clean', run, times); // refuses a run that is still going
      if (done.ok) {
        if (r) release(r.dir, run);
        removed = true;
        say(`${run} is removed from ${machine}.`);
      } else no(`${name} could not be removed: ${done.why}`);
    }
  }
  if (!queue) no('The queue could not be read, so it is not known what else is left there.');
  else if (!removed && !said) say(`Nothing of ${id} is left on another machine.`);
  return code;
}

/**
 * Follows again each run that nobody follows, and tries again what is not home. Nothing over there is thrown away without --discard.
 * @param {string[]} [args] a task id, or none for all; with a task id also --discard
 * @param {{ quiet?: boolean }} [o] quiet: nothing on stdout, and on stderr only what the owner must know (the plugin's timer)
 */
export async function sync(args = [], { quiet = false, ...o } = {}) {
  const times = { ...TIMES, ...o.times };
  const say = printer(o);
  const tell = (text) => !quiet && say(text);
  const warn = (text) => (quiet ? (o.printError ?? console.error)(`machines: ${plain(text).replace(/\s+/g, ' ')}`) : say(text));
  const [id] = args.filter((x) => x !== '--discard');
  if (args.includes('--discard')) return discard(id, o, times, say);
  const runs = ourRuns(id, o);
  if (!runs.length) tell(id ? `${id} does not run on another machine.` : 'Nothing runs on another machine.');
  let code = 0;
  const settleBy = Date.now() + times.settle; // for all of them together
  for (const r of runs) {
    try {
      if (!r.files) {
        // A launcher that was ended between its two files, or a start file that was lost while the run goes on. The machine knows.
        const name = `${r.on.task} on ${r.machine}`;
        if (justBegun(r.on, times)) {
          tell(`${name}: it is just being started.`);
          continue;
        }
        const seen = await askThere((o.linkOf ?? linkOf)(r.machine), r.machine, 'state', r.on.run, times);
        if (seen.code === 'no-run') {
          release(r.dir, r.on.run);
          tell(`${name}: there is no such run there, so the machine is free again.`);
          continue;
        }
        const lost = `${name}: its start file cannot be read here, so it cannot be followed`;
        if (!seen.ok) warn(`${lost}, and it is not known whether it runs there: ${seen.why}. Next: ravenseat machines sync ${r.on.task}`);
        else if (seen.state?.status === 'ended') warn(`${lost}. It has ended and is left there (to throw it away: ravenseat machines sync ${r.on.task} --discard)`);
        else warn(`${lost}, and it still runs there, for 4 hours at most.`);
        code = 1;
        continue;
      }
      const before = readObject(r.files.finish);
      const tried = fs.statSync(r.files.remote, { throwIfNoEntry: false })?.mtimeMs ?? 0;
      if (quiet && before && Date.now() - tried < times.again) continue;
      const how = await ensureFollower(r, o, times);
      if (how === 'failed') {
        warn(`${r.on.task} on ${r.machine}: its follower did not start. Next: ravenseat machines sync ${r.on.task}`);
        code = 1;
        continue;
      }
      if (quiet) continue; // the end of the run wakes the queue by itself
      if (how !== 'followed' && !readObject(r.files.remote)?.waits) await settled(r, Math.max(0, settleBy - Date.now()), times);
      const finish = readObject(r.files.finish);
      const state = readObject(r.files.remote);
      const ready = finish?.done === true && state?.home === 'home' ? ` The task is ready for review. Next: ravenseat receive ${r.on.task}` : '';
      if (runsOn(r.dir).some((x) => x.run === r.on.run)) tell(`${await describe(r, times)}${ready}`);
      else tell(`${r.on.task} on ${r.machine}: ended (${finish?.outcome ?? 'unknown'}), ${cameHome(finish, state, r.p.branch)}, and the machine is free${state?.why ? `: ${state.why}` : ''}.${ready}`);
    } catch (e) {
      warn(`${r.on.task} on ${r.machine} could not be looked at: ${e.message}`);
      code = 1;
    }
  }
  return code;
}
