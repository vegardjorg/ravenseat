// fair-share 1.0.0: a Ravenseat plugin (plugin/docs/queue/plugins.md). One number of tracks for all the projects on this PC.
//
// Each project writes one small file of its own in ~/.ravenseat/fair-share/projects/ and only reads the others'. The split is
// in split.mjs. A fill reads, decides and writes its promise under one lock, so two fills never see the same free track.
// Renewal: the events and the timer count the queue again. The timer alone goes on after a session is closed, so it only
// counts while the project's pulse (`ravenseat wait`) is alive.
// A fault in a fill ends with exit 1: Ravenseat then uses the project's own limit and hooks.log keeps the line.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { DEFAULT_LIMIT, MOST, answerFor, counted, held, isFresh, isLimit, parts, projectOf, promised } from './split.mjs';

const require = createRequire(import.meta.url);
const NAME = 'fair-share';
const LOCK_MS = 3_000; // a fill gives the plugin 10 seconds, and three time-outs pause it
const FILE = /^[0-9a-f]{16}\.json$/;
const FILE_MAX = 8 * 1024;
const PICK = `"pluginDecides": { "slots": "${NAME}" }`;

/** A failure with a text for the user. */
class Fault extends Error {}

/** A module of Ravenseat's own, from the folder of the command line that runs this plugin. */
function core(name) {
  if (!process.env.RAVENSEAT_CLI) throw new Fault('RAVENSEAT_CLI is not set: this script is started by ravenseat');
  return require(path.join(path.dirname(process.env.RAVENSEAT_CLI), 'lib', name));
}

/** The project this runs in, as the core sees it. A test hands in its own. */
function thisProject() {
  const { main } = core('projectRoot.js').roots();
  const config = core('queueConfig.js').config({ root: main });
  const folder = process.env.QUEUE_FOLDER ?? path.join(main, config.dataFolder);
  return {
    root: main,
    name: config.projectName && config.projectName !== 'theProject' ? config.projectName : path.basename(main),
    picked: core('pluginDecide.js').pickOf(config, 'slots') === NAME,
    queue: () => core('hookQueueRead.js').queueOf(folder),
    pulse: (now) => core('ownerWait.js').heartbeatState(folder, now).listening,
  };
}

/** What a queue has: running, the tasks that could start now, and the user's own limit. */
export function countOf(queue, now) {
  const PD = core('pluginDecide.js');
  const { tasks, running } = PD.orderFacts(queue, now);
  const limit = PD.userLimit(queue);
  const stopped = core('logic/guards.js').drainOf(queue) != null || !(limit > 0);
  return { running: running.length, waiting: stopped ? 0 : tasks.filter((t) => t.ready).length, limit: limit > 0 ? Math.floor(limit) : 0 };
}

function countNow(project, now) {
  const queue = project.queue();
  if (!queue) throw new Fault('this project\'s queue could not be read');
  return countOf(queue, now);
}

/** The shared folder. Every write is to this project's own file, or to the one number. */
function openFolder(home, root, lockMs) {
  const dir = path.join(home, '.ravenseat', NAME);
  const projects = path.join(dir, 'projects');
  const limitFile = path.join(dir, 'limit.json');
  const lock = path.join(dir, 'lock');
  const id = path.basename(core('projectsGlance.js').fileFor(dir, root), '.json');
  const read = (file) => {
    if (fs.statSync(file).size > FILE_MAX) return null;
    try {
      return core('stateFile.js').parseJson(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e?.code) throw e; // the disk's answer, not the text's
      return null;
    }
  };
  const write = (file, value) => core('store/fileBackend.js').writeJson(file, value, { mode: 0o600 });
  return {
    id,
    /** @returns {{ list: object[], leftOut: string[] }} leftOut: a line for each file that is not a whole one */
    all() {
      let names;
      try {
        names = fs.readdirSync(projects).filter((n) => FILE.test(n)).sort();
      } catch (e) {
        if (e?.code === 'ENOENT') return { list: [], leftOut: [] };
        throw e;
      }
      const list = [];
      const leftOut = [];
      for (const n of names) {
        const file = path.join(projects, n);
        let p = null;
        try {
          p = projectOf(read(file), path.basename(n, '.json'));
        } catch (e) {
          if (e?.code === 'ENOENT') continue; // removed since the list was read
        }
        if (p) list.push(p);
        else leftOut.push(`${file} cannot be read, so that project is left out until its own Ravenseat writes it again`);
      }
      return { list, leftOut };
    },
    save: ({ id: _, ...p }) => write(path.join(projects, `${id}.json`), { format: 1, ...p }),
    limit() {
      let v;
      try {
        v = read(limitFile);
      } catch (e) {
        if (e?.code === 'ENOENT') return DEFAULT_LIMIT;
        throw e;
      }
      if (!isLimit(v?.limit)) throw new Fault(`${limitFile} cannot be read. Set the number again with: ravenseat ${NAME} limit <n>`);
      return v.limit;
    },
    saveLimit: (limit) => write(limitFile, { limit }),
    locked(work) {
      const L = core('queueLock.js');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const got = L.acquire(lock, { waitMs: lockMs });
      if (!got.ok) throw new Fault('another project is using the shared numbers right now');
      try {
        return work();
      } finally {
        L.release(lock, got.me);
      }
    },
  };
}

const clean = (text, max) => core('pluginManifest.js').clean(text).slice(0, max);
const own = (project, folder, before, count, now) => ({ id: folder.id, name: clean(project.name, 80) || 'project', folder: project.root, ...counted(before, count, now) });

/** Counts this project's queue again, so that its file does not grow old. */
function renew(project, folder, { now, err }) {
  const count = countNow(project, now()); // before the lock: a large queue takes a while to read
  const { leftOut } = folder.locked(() => {
    const at = now();
    const all = folder.all();
    folder.save(own(project, folder, all.list.find((p) => p.id === folder.id) ?? null, count, at));
    return all;
  });
  // Its own broken file is whole again now.
  for (const l of leftOut.filter((x) => !x.includes(`${folder.id}.json`))) err(`${NAME}: ${l}`);
}

/** The answer to a fill, and the promise it makes. */
function decide(project, folder, facts, { now, err }) {
  // The limit as the core just told it: it has the last word on what this project may have.
  const count = { ...countNow(project, now()), ...(Number.isInteger(facts.limit) && facts.limit > 0 ? { limit: facts.limit } : {}) };
  return folder.locked(() => {
    const at = now();
    const { list, leftOut } = folder.all();
    const before = list.find((p) => p.id === folder.id) ?? null;
    const others = list.filter((p) => p.id !== folder.id && isFresh(p.time, at));
    // The count is new, so an earlier promise to itself is used up.
    const me = { ...own(project, folder, before, count, at), granted: 0, grantedAt: null };
    const slots = answerFor(me, others, folder.limit());
    folder.save(promised(me, slots, at));
    for (const l of leftOut) err(`${NAME}: ${l}`);
    return { slots };
  });
}

/** `status --json`: every project that has a file here, with its part. */
export function statusOf({ list, leftOut }, id, limit, now) {
  const active = list.filter((p) => isFresh(p.time, now));
  const part = limit === null ? null : parts(active, limit);
  const projects = list.map((p) => ({
    name: clean(p.name, 80),
    folder: clean(p.folder, 400),
    thisProject: p.id === id,
    counts: active.includes(p),
    running: p.running,
    waiting: p.waiting,
    promised: Math.max(0, held(p) - p.running),
    part: part?.get(p.id) ?? null,
    lastSeen: new Date(p.time).toISOString(),
  }));
  return { format: 1, limit, projects: projects.sort((a, b) => Number(b.counts) - Number(a.counts) || a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder)), leftOut };
}

function ago(iso, now) {
  const min = Math.round((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(min)) return 'at an unknown time';
  if (min < 0) return 'in the future: was the clock changed?';
  return min < 120 ? `${min} min ago` : min < 48 * 60 ? `${Math.floor(min / 60)} h ago` : `${Math.floor(min / 1440)} days ago`;
}

function statusLines(s, fault, picked, now) {
  const active = s.projects.filter((p) => p.counts);
  const running = active.reduce((n, p) => n + p.running, 0);
  const out = [s.limit === null ? `Each project uses its own limit: ${fault}` : `Limit for this PC: ${s.limit}. Running now: ${running}.`];
  for (const p of s.projects) {
    const who = `  ${p.name}${p.thisProject ? ' (this project)' : ''}`;
    out.push(p.counts ? `${who}: ${p.running} running${p.promised ? ` and ${p.promised} about to start` : ''}, ${Math.max(0, p.waiting - p.promised)} waiting, part ${p.part ?? 'unknown'}, last seen ${ago(p.lastSeen, now)}` : `${who}: does not count now, last seen ${ago(p.lastSeen, now)}`);
    out.push(`    ${p.folder}`);
  }
  for (const l of s.leftOut) out.push(`Left out: ${l}`);
  if (!s.projects.some((p) => p.thisProject)) out.push('This project has no numbers here yet. They come with its next ravenseat fill.');
  if (!picked) out.push(`This project does not ask for its part. Add ${PICK} to its queue.config.json.`);
  return out;
}

const COMMANDS = {
  status: {
    usage: 'status [--json]',
    options: { json: { type: 'boolean' } },
    words: 0,
    run({ project, folder, options, now, out }) {
      const at = now();
      let limit = null;
      let fault = null;
      try {
        limit = folder.limit();
      } catch (e) {
        fault = e.message;
      }
      const s = statusOf(folder.all(), folder.id, limit, at);
      if (options.json) out(JSON.stringify({ ...s, limitFault: fault, asks: project.picked }));
      else for (const l of statusLines(s, fault, project.picked, at)) out(l);
      return 0;
    },
  },
  limit: {
    usage: `limit <n>, a whole number from 1 to ${MOST}`,
    options: {},
    words: 1,
    run({ folder, words: [text], out, err }) {
      const n = /^\d{1,2}$/.test(text) ? Number(text) : NaN;
      if (!isLimit(n)) {
        err(`Use: ravenseat ${NAME} ${COMMANDS.limit.usage}`);
        return 2;
      }
      folder.locked(() => folder.saveLimit(n));
      out(`The limit for this PC is ${n}. Each project uses it from its next fill, and nothing that runs is stopped.`);
      return 0;
    },
  },
};

/** What the core sends on stdin. */
function payloadOf(input) {
  try {
    return core('stateFile.js').parseJson(input()) ?? {};
  } catch {
    return {}; // error-ignored: a run by hand has no payload
  }
}

/** One event: a fill that asks, or a sign of life. */
function onEvent(event, c, { project, folder }) {
  const payload = payloadOf(c.input);
  if (event === 'decide') {
    if (payload.point === 'slots') c.out(JSON.stringify(decide(project, folder, payload, c)));
    return;
  }
  if (event !== 'events') return;
  if (payload.events?.length || project.pulse(c.now()))
    try {
      renew(project, folder, c);
    } catch (e) {
      // Not a failed batch: those are sent again and in the end pause the plugin, and the timer comes back anyway.
      c.err(`${NAME}: ${e.message}`);
    }
  c.out(JSON.stringify({ cursor: 0 })); // says that the run went well; not used
}

/**
 * @param {string[]} words the command and its arguments; none for an event, the timer too
 * @param {object} [o] a test's own, in place of the real ones
 * @returns {number} the exit code: 1 a fault, 2 wrong use
 */
export function main([command, ...args], o = {}) {
  const { env = process.env, home = os.homedir(), input = () => fs.readFileSync(0, 'utf8'), now = Date.now, out = (l) => console.log(l), err = (l) => console.error(l) } = o;
  const c = { input, now, out, err };
  try {
    let typed = null;
    if (command !== undefined) {
      if (!Object.hasOwn(COMMANDS, command)) {
        err(`${NAME} has no command "${command}". It has: ${Object.keys(COMMANDS).join(', ')}.`);
        return 2;
      }
      try {
        typed = parseArgs({ args, options: COMMANDS[command].options, allowPositionals: true });
      } catch (e) {
        err(`${NAME}: ${e.message.split('\n')[0]}`);
      }
      if (typed?.positionals.length !== COMMANDS[command].words) {
        err(`Use: ravenseat ${NAME} ${COMMANDS[command].usage}`);
        return 2;
      }
    }
    const project = o.project ?? thisProject();
    const folder = openFolder(home, project.root, o.lockMs ?? LOCK_MS);
    if (typed) return COMMANDS[command].run({ project, folder, words: typed.positionals, options: typed.values, ...c });
    onEvent(env.RAVENSEAT_HOOK_EVENT, c, { project, folder });
    return 0;
  } catch (e) {
    err(`${NAME}: ${e.message}`); // the plugin's name first, so that hooks.log keeps the line
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
