// =============================================================
// control.mjs: the runs on other machines, seen and steered from here (plugin `machines`, MACH-RUN-1).
//
//   status(args)            what runs where, who follows it, and when the machine last answered
//   stop([<task id>])       ends the client over there; work it had committed comes home
//   sync([<task id>], o)    follows again each run that nobody follows. Safe at any time: the plugin's timer calls it too
//
// Each prints its own lines and resolves to the exit code. A run is found from run.json in the machine's folder, which launch.mjs
// writes; only runs of this project are touched. Tested in tests/orchestrator/lib/__tests__/machinesRun.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { core, filesOf, followerOf, hasBeat, isOver, plain, readObject, runOn, startFollower } from './launch.mjs';

const MINUTE = 60_000;
const QUIET_CONTACT_MS = 5 * MINUTE;
const TIMES = Object.freeze({ start: 15_000, settle: 20_000, stop: 100_000, again: 5 * MINUTE, half: 10 * MINUTE });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Prints a line. `o.print` and `o.printError`: where it goes instead, for the tests. */
const printer = ({ print = console.log }) => (text) => print(plain(text));

function ago(text) {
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

/** The runs that are on a machine: { machine, dir, on, ours, p, files }. p and files are null without a start file. */
function allRuns({ home = os.homedir(), root = core('projectRoot.js').roots().main } = {}) {
  const base = path.join(home, '.ravenseat', 'machines');
  const here = real(root);
  const names = fs.existsSync(base) ? fs.readdirSync(base).sort() : [];
  return names.flatMap((machine) => {
    const dir = path.join(base, machine);
    const on = runOn(dir);
    if (!on) return [];
    const p = readObject(on.start);
    return [{ machine, dir, on, ours: here !== null && real(on.root) === here, p, files: filesOf(p) }];
  });
}

/** This project's runs, or those of one task. */
const ourRuns = (id, o) => allRuns(o).filter((r) => r.ours && (id === undefined || r.on.task === id));

/** One run in words. */
async function describe({ machine, on, files }, times) {
  const head = `${on.task} on ${machine}`;
  if (!files) return `${head}: it was never started there. Next: ravenseat machines sync ${on.task}`;
  const state = readObject(files.remote);
  const finish = readObject(files.finish);
  const contact = ago(state?.contact_at);
  const last = contact ? `last contact ${contact} ago (${state.contact_at})` : 'no contact yet';
  const sync = `Next: ravenseat machines sync ${on.task}`;
  const why = state?.why ? `: ${state.why}` : '';
  const stop = state?.stop === 'unconfirmed' ? 'the stop is not confirmed, so it may still run there; ' : '';
  if (isOver(state, finish)) return `${head}: ended (${finish.outcome})${why}. ${finish.outcome === 'refused-work' ? 'Its work is left there.' : `It is not removed there yet. ${sync}`}`;
  const pid = await followerOf(files, times);
  if (finish && pid === null) return `${head}: not home, ${stop}${last}${why}. ${sync}`;
  const parts = [`running ${ago(state?.started_at ?? on.at) ?? 'for an unknown time'}`];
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
  for (const r of runs) say(r.ours ? await describe(r, o.times) : `${r.machine} is busy with a task of another project.`);
  return 0;
}

/**
 * Starts a follower when nobody follows the run. Gives followed (one was there), started, ended (it is done already) or failed.
 */
async function ensureFollower(r, o, times) {
  if ((await followerOf(r.files, times)) !== null) return 'followed';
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
    if (runOn(dir)?.run !== on.run || (fs.existsSync(files.finish) && (await followerOf(files, times)) === null)) return;
  }
}

/** Asks the other machine to end the client of a task. Exit 0 only when it has. */
export async function stop(args = [], o = {}) {
  const times = { ...TIMES, ...o.times };
  const say = printer(o);
  const id = args[0];
  const runs = id ? ourRuns(id, o) : [];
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
      const what = state?.stop === 'confirmed' ? 'it is stopped, but its work is not home yet' : 'the stop is not confirmed, so it may still run there';
      say(`${id} on ${r.machine}: ${what}${state?.why ? ` (${state.why})` : ''}. Next: ravenseat machines sync ${id}`);
      code = 1;
    }
  }
  return code;
}

/**
 * Follows again each run that nobody follows, and tries again what is not home.
 * @param {string[]} [args] a task id, or none for all
 * @param {{ quiet?: boolean }} [o] quiet: nothing on stdout, and on stderr only what the owner must know (the plugin's timer)
 */
export async function sync(args = [], { quiet = false, ...o } = {}) {
  const times = { ...TIMES, ...o.times };
  const say = printer(o);
  const tell = (text) => !quiet && say(text);
  const warn = (text) => (quiet ? (o.printError ?? console.error)(`machines: ${plain(text).replace(/\s+/g, ' ')}`) : say(text));
  const runs = ourRuns(args[0], o);
  if (!runs.length) tell(args[0] ? `${args[0]} does not run on another machine.` : 'Nothing runs on another machine.');
  let code = 0;
  for (const r of runs) {
    try {
      if (!r.files) {
        // A launcher that was ended between its two files. Only a follower starts something there, and it needs the start file.
        const at = Date.parse(r.on.at);
        if (Number.isFinite(at) && Date.now() - at < times.half) tell(`${r.on.task} on ${r.machine}: it is just being started.`);
        else {
          fs.rmSync(path.join(r.dir, 'run.json'), { force: true });
          tell(`${r.on.task} was never started on ${r.machine}, so the machine is free again.`);
        }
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
      if (how !== 'followed') await settled(r, times.settle, times);
      const finish = readObject(r.files.finish);
      if (runOn(r.dir)?.run === r.on.run) tell(await describe(r, times));
      else tell(`${r.on.task} on ${r.machine}: ended (${finish?.outcome ?? 'unknown'}), and the machine is free.`);
    } catch (e) {
      warn(`${r.on.task} on ${r.machine} could not be looked at: ${e.message}`);
      code = 1;
    }
  }
  return code;
}
