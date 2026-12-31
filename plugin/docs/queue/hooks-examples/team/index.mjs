// team 1.0.0: a Ravenseat plugin (plugin/docs/queue/plugins.md). One small list of tasks for a team, with who is responsible.
//
// The commands, the events and the timer. The list itself, and all that is sent or fetched, is in share.mjs, the checks are in
// check.mjs, and the shared folders in folders.mjs. Each person keeps their own queue and their own yes: nothing here starts or approves a task.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { allow, awaySince, beforeMerge, forMe, isOld, look, order, overlaps, start } from './check.mjs';
import { openFolders } from './folders.mjs';
import { Fault, assignTo, core, drop, isEnded, isName, isStarted, linkOr, openShare, when } from './share.mjs';

const COMMAND_MS = 30_000;
/** The timer's run is ended after 120 s (timeoutSec): the folders get what the list left of this. */
const LOOK_MS = 105_000;
const NOTHING = { stops: {}, late: {}, lines: {}, lost: {}, seen: {}, ids: {} };

/**
 * The queue's word for a status as the team's, or null: then the shared task stays as it is (a task that waits again, say).
 * A task is delivered when the others can fetch it: its pull request is merged, or its commit is on the shared main.
 */
export function sharedStatus({ status, pr, parked, merge_commit }, onMain = () => false) {
  if (status === 'done') return pr?.state === 'merged' || !merge_commit || onMain(merge_commit) ? 'delivered' : null;
  if (status === 'cancelled') return 'dropped';
  if (core('logic/ranking.js').parkedNow({ parked })) return 'open';
  if (status === 'running' || status === 'picked') return 'working';
  if (status === 'review') return pr?.state === 'open' ? 'pr' : 'review';
  return null;
}

/** What the team may know of a task in the queue, field by field. `local` is for the checks here, and no field of the record. */
export const factsOf = (t, onMain) => ({
  status: sharedStatus(t, onMain),
  branch: t.branch ?? null,
  files: t.owned_files ?? null,
  db: t.owner_db ?? null,
  shared: t.shared_patch ?? null,
  link: linkOr(t.pr?.url),
  local: { title: t.title, description: t.description, done: t.status === 'done', parked: core('logic/ranking.js').parkedNow(t), block: core('logic/base.js').openBlockOf(t) },
});

/** What the checks may ask and do on this computer. The queue is read from its file, so that a look over many tasks is one read. */
function context(share, { now, ...given }) {
  const { main } = core('projectRoot.js').roots();
  const cfg = () => core('queueConfig.js').config({ root: main });
  const folder = () => process.env.QUEUE_FOLDER ?? path.join(main, cfg().dataFolder);
  const queue = () => core('hookQueueRead.js').queueOf(folder());
  // No network, and no answer is a no: the claim then stays.
  const onMain = (sha) => spawnSync('git', ['-C', main, 'merge-base', '--is-ancestor', sha, `refs/remotes/${cfg().remote || 'origin'}/${cfg().baseBranch || 'main'}`], { windowsHide: true, timeout: COMMAND_MS }).status === 0;
  return {
    share,
    now,
    hotspots: () => core('hotspots.js').hotspotsOf(cfg()),
    tasks: () => queue()?.tasks ?? [],
    /** null when the queue does not know the task or cannot be read, so nothing is sent on a guess. */
    ask(id) {
      const t = core('hookQueueRead.js').taskOf(queue(), id) ?? core('queueArchive.js').lookup(folder(), id);
      return t ? factsOf(t, onMain) : null;
    },
    /** Has the user given this plugin the power "queue"? */
    may() {
      const UH = core('userHooks.js');
      const { hooks } = cfg();
      const own = [...Object.values(UH.readHooks({ hooks }).hooks).flat().filter((e) => e.plugin === 'team'), ...UH.readWatchers({ hooks }).watchers.filter((w) => w.name === 'team')];
      return own.some((e) => core('userHookPowers.js').hasPower(e.may, 'queue'));
    },
    run(args) {
      const r = spawnSync(process.execPath, [process.env.RAVENSEAT_CLI, ...args], { cwd: main, encoding: 'utf8', windowsHide: true, timeout: COMMAND_MS });
      return { ok: r.status === 0, text: `${r.stderr || r.stdout || r.error?.code || 'no answer'}`.replace(/\s+/g, ' ').trim().slice(0, 300) };
    },
    folders: () => openFolders({ share, folder: folder(), cfg: cfg(), configFile: core('queueConfig.js').configFile(main), now }),
    /** Why this is no place for the owner's own choice: a hook, a helper run, a task or its worktree. Or null. */
    blocked: () => core('backup.js').blockedHere(),
    inWorktree: () => core('clients/trust.cjs').inWorktree(path.join(core('clients/trust.cjs').realPath(process.cwd()) ?? process.cwd(), 'x')),
    ...Object.fromEntries(Object.entries(given).filter(([, v]) => v)),
  };
}

/** `team status --json`: the last fetched list as the page and the checks read it. memory: what the checks remember here. */
export function statusOf({ me, joined, lastExchange, lastFault, people, tasks }, now = Date.now(), memory = NOTHING, hotspots = []) {
  const rows = people.map((p) => ({ name: p.name, updatedAt: p.updatedAt, old: isOld(p, memory.seen[p.name], now), state: p.state }));
  const away = (name) => isOld(people.find((p) => p.name === name), memory.seen[name], now);
  const waits = tasks.filter((t) => t.state === 'ok' && !isEnded(t) && me !== null && t.waitsFor?.name === me).map((t) => ({ id: t.id, title: t.title, name: t.startedBy ?? t.responsible, since: t.waitsFor.since }));
  return {
    format: 1,
    me,
    joined,
    lastExchange,
    lastFault,
    people: rows,
    // Old goes by the person's sign of life, not the task's own time: a long task that goes well has nothing new to say.
    tasks: tasks.map((t) => ({ ...t, mine: me !== null && (t.startedBy ?? t.responsible) === me, old: t.state === 'ok' && isStarted(t) && away(t.startedBy) })),
    overlaps: overlaps(tasks, me, memory, hotspots),
    // Two who start at once can leave more than one record of a task: the user is told of it once.
    waitingOnMe: waits.filter((w, i) => waits.findIndex((x) => x.name === w.name && x.title === w.title) === i),
  };
}

/** What became of a task I had started, in words, or that it is off the list. */
function nowOf(t, me) {
  if (!t || t.status === 'dropped') return 'it was taken off the list';
  if (t.startedBy) return `${t.startedBy} has ${t.status === 'delivered' ? 'delivered' : 'started'} it`;
  return `${t.responsible === null ? 'nobody is' : t.responsible === me ? 'you are' : `${t.responsible} is`} responsible for it`;
}

/**
 * The lines of `team status` about the tasks in my own queue. given: what the team gave me and my queue has not taken in.
 * unsent: the ids of those that are done here only.
 */
function ownLines(s, memory, given, unsent) {
  const out = s.overlaps.map((o) => {
    const what = [...o.files, ...o.db].join(', ');
    const theirs = `${o.with.name === s.me ? 'you, on another computer,' : o.with.name} with "${o.with.title}"${what ? ` (${what})` : ''}`;
    if (!memory.stops[o.localId]) return `${o.localId} changes the same as ${theirs}.`;
    return o.freeAgain ? `${o.localId} is free again. Let it start with: ravenseat unblock ${o.localId}` : `${o.localId} was stopped by ${theirs}. To start it anyway: ravenseat team allow ${o.localId}`;
  });
  for (const [localId, id] of Object.entries(memory.lost)) out.push(`${localId} is not yours on the team's list any more: ${nowOf(s.tasks.find((t) => t.id === id), s.me)}. To go on with it, and tell the team: ravenseat team allow ${localId}`);
  for (const id of unsent) out.push(`${id} is done here, but it is not on the shared main (not pushed yet, or the push was turned down), so its files stay taken for the others. ravenseat push-check says what is in the way.`);
  for (const [id, text] of Object.entries({ ...memory.lines, ...memory.late })) out.push(`${id}: ${text}`);
  for (const t of given) out.push(`For you from the team: "${t.title}". Take it into your queue as a proposal with: ravenseat team allow ${t.id}`);
  return [...new Set(out)];
}

/** How long ago, in words: 5 minutes, 3 hours. */
function ageOf(iso, now) {
  const minutes = Math.max(0, Math.round((now - new Date(iso)) / 60_000));
  const [n, unit] = minutes < 90 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.round(minutes / 60), 'hour'] : [Math.round(minutes / 1440), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/**
 * `team status` as text: the open tasks by who is responsible, nobody first. here: the tasks started on this computer. fault: why
 * the newest list could not be fetched, or null.
 */
function statusLines(s, { here, now, own, seen, fault }) {
  if (!s.joined) return ['You have not joined a team in this project. Start with: ravenseat team join <repo url> --name <your name>'];
  const out = [`You are ${s.me}. Last exchange: ${s.lastExchange ? when(s.lastExchange, now) : 'none yet'}.`];
  if (fault) out.push(`This is the saved list, ${s.lastExchange ? `${ageOf(s.lastExchange, now)} old` : 'of unknown age'}: ${fault}`);
  const strange = { newer: 'needs a newer Ravenseat', unreadable: 'unreadable' };
  out.push(`The team: ${s.people.map((p) => p.name + (strange[p.state] ? ` (${strange[p.state]})` : p.old ? ` (last seen ${when(seen[p.name].at, now)})` : '')).join(', ')}`);
  for (const w of s.waitingOnMe) out.push(`${w.name} waits for you with "${w.title}"${w.since ? ` since ${when(w.since, now)}` : ''}.`);
  out.push(...own);
  const open = s.tasks.filter((t) => t.state !== 'ok' || !isEnded(t));
  for (const who of [null, ...new Set(open.map((t) => t.responsible).filter(Boolean).sort())]) {
    const rows = open.filter((t) => t.responsible === who);
    if (rows.length) out.push('', `${who ?? 'Nobody'}:`);
    for (const t of rows) {
      const place = t.startedBy === s.me && isStarted(t) ? (here[t.id] ? `, ${t.localId} in this queue` : ', on another computer of yours') : '';
      const state = strange[t.state] ?? `${t.status}${isStarted(t) && t.since ? ` since ${when(t.since, now)}` : ''}${place}${t.old ? ', no sign of life for a day' : ''}`;
      out.push(`  ${t.id}  ${t.title || '(no title)'} (${state})${t.link ? ` ${t.link}` : ''}`);
    }
  }
  if (!open.length) out.push('No open tasks. Add one with: ravenseat team add "<title>"');
  const ended = s.tasks.length - open.length;
  if (ended) out.push('', `${ended} delivered or dropped.`);
  return out;
}

const WHAT_IS_SEEN = [
  'Everyone who can read this repo will see, for each shared task: its title, description, link and status, its file, database and branch names, and who is responsible and since when. A task that you start in your own queue is on the list too, with its title and description.',
  'They also see your name in the team and when you were last seen. The repo keeps its history, also after you leave.',
  'Secrets with a known form are masked in titles and descriptions, and a link that holds one is refused. Others are not found, so do not write any there.',
];

const FOLDERS_USE = 'Use: ravenseat team folders [--json] | add <path> | remove <path>';
const WHO_READS = 'Everyone who can read the team\'s repo can read the files, and they stay in its history, also after you remove the folder.';
const filesText = (n) => `${n} file${n === 1 ? '' : 's'}`;

/** `team folders` as text, from what the last exchange saw. */
function folderLines(s, now) {
  const out = [`Shared folders. Last exchange: ${s.lastExchange ? when(s.lastExchange, now) : 'none yet'}.`];
  if (s.lastFault) out.push(`Fault: ${s.lastFault}`);
  for (const [from, title] of [['mine', 'You share:'], ['offered', 'You receive, and share your changes:']]) {
    const rows = s.folders.filter((f) => f.from === from);
    if (rows.length) out.push(title);
    for (const f of rows) out.push(`  ${f.path}${f.dir ? '/' : ''} (${filesText(f.files)}${f.with.length ? `, with ${f.with.join(', ')}` : ', nobody else has it yet'})${f.problem ? `: ${f.problem}` : ''}`);
  }
  if (s.offered.length) out.push('Offered to you. To receive one: ravenseat team folders add <path>');
  for (const f of s.offered) out.push(`  ${f.path}${f.dir ? '/' : ''} (${filesText(f.files)}, ${core('backup.js').sizeText(f.bytes)}, from ${f.by.join(', ')})`);
  if (!s.folders.length && !s.offered.length) out.push('None is shared or offered. ravenseat backup folders lists the ones you can share.');
  for (const x of s.twoVersions) out.push(`Two versions: ${x.path} is yours, ${x.copy} is ${x.by}'s. Take what you want into yours and delete ${x.copy}: then yours is sent.`);
  if (s.notSharedAnyMore.length) out.push(`Taken out by someone else, your copy stays: ${s.notSharedAnyMore.join(', ')}`);
  const left = s.leftOut.filter((x) => !s.folders.some((f) => f.path === x.path && f.problem));
  if (left.length) out.push(`Left out: ${left.map((x) => `${x.path} (${x.why})`).join(', ')}${s.leftOutMore ? ` and ${s.leftOutMore} more` : ''}`);
  return out;
}

/** Each command: its options for parseArgs, how many words it takes, its usage, and what it does. It gives the exit code. */
const COMMANDS = {
  join: {
    options: { name: { type: 'string' }, mine: { type: 'boolean' } },
    words: [1, 1],
    usage: 'join <repo url> --name <your name>',
    async run({ share, words: [address], options, out }) {
      if (!isName(options.name)) throw new Fault('give your name in the team with --name: a-z, 0-9 and -, at most 32 characters, such as --name kari');
      const { url, note } = await share.checkRepo(address);
      for (const l of [...WHAT_IS_SEEN, ...(note ? [note] : [])]) out(l);
      await share.join({ url, name: options.name, mine: options.mine });
      out(`You are ${options.name} in the team. See the list with: ravenseat team status`);
    },
  },
  status: {
    options: { json: { type: 'boolean' } },
    words: [0, 0],
    usage: 'status [--json]',
    async run({ share, options, out, now, c }) {
      let fault = null;
      // --json is for the page, which asks often and has no time for a slow repo: it gets the saved list.
      if (!options.json && share.me())
        try {
          await share.list();
        } catch (e) {
          if (!(e instanceof Fault)) throw e;
          fault = e.message; // error-ignored: said with the saved list
        }
      const picture = await share.picture();
      const memory = share.me() ? share.memory() : NOTHING;
      const s = statusOf(picture, now(), memory, c.hotspots());
      if (options.json) return void out(JSON.stringify(s));
      const unsent = Object.values(picture.here).filter((id) => { const f = c.ask(id); return f?.local.done && f.status === null; });
      const own = ownLines(s, memory, s.joined ? forMe(c, picture, memory) : [], unsent);
      for (const l of statusLines(s, { here: picture.here, now: now(), own, seen: memory.seen, fault })) out(l);
      if (!s.joined) return;
      const f = c.folders().status();
      if (f.lastFault) out(`Shared folders: ${f.lastFault}`);
      if (f.twoVersions.length) out(`Shared folders: ${filesText(f.twoVersions.length)} with two versions. See: ravenseat team folders`);
    },
  },
  folders: {
    options: { json: { type: 'boolean' } },
    words: [0, 2],
    usage: 'folders [--json] | add <path> | remove <path>',
    async run({ share, words: [sub, word], options, out, now, c }) {
      if (sub !== undefined && (!['add', 'remove'].includes(sub) || word === undefined || options.json)) throw new Fault(FOLDERS_USE);
      if (!share.me()) throw new Fault('you have not joined a team in this project. Start with: ravenseat team join <repo url> --name <your name>');
      if (sub === undefined) {
        const s = { me: share.me(), ...c.folders().status() };
        for (const l of options.json ? [JSON.stringify(s)] : folderLines(s, now())) out(l);
        return;
      }
      const blocked = c.blocked();
      if (blocked) throw new Fault(`which folders are shared is the owner's own choice, so it is not made from a ${blocked}. Nothing was changed`);
      const folders = c.folders();
      if (sub === 'add') {
        await share.checkRepo(share.url());
        const f = await folders.add(word);
        out(f.from === 'mine' ? `${f.path} is shared with the team${f.row?.text ? `: ${f.row.text.words}` : ''}.` : `${f.path} is received here, and your changes in it are sent to the team.`);
        out(WHO_READS);
        out('Only text files are shared. Known keys in them are masked, and key files, private paths and instruction files for agents stay out.');
        out('Scripts and test files are text too, and a colleague\'s come in without a question. A test runner or a build that looks in the folder runs them, so keep it out of theirs.');
      } else {
        const f = await folders.remove(word);
        out(`${f.path} is not shared any more. Nothing on this computer was deleted, and what was sent stays in the repo's history.`);
      }
      try {
        for (const l of (await folders.exchange()).news) out(l);
        for (const l of folderLines(folders.status(), now()).slice(1)) out(l);
      } catch (e) {
        out(`Your choice is kept, but the exchange did not go through: ${e.message}. It is tried again by itself.`);
      }
    },
  },
  add: {
    options: { description: { type: 'string' }, responsible: { type: 'string' }, link: { type: 'string' } },
    words: [1, 1],
    usage: 'add "<title>" [--description "..."] [--responsible <name>] [--link <url>]',
    async run({ share, words: [title], options, out }) {
      if (!title.trim()) throw new Fault('the task needs a title');
      if (options.link !== undefined && !linkOr(options.link)) throw new Fault('--link must be an https:// or http:// address');
      const r = await share.add({ title, description: options.description, responsible: nameOf(options.responsible), link: options.link ?? null });
      return told(r, out, (t) => `Added ${t.id} "${t.title}". Responsible: ${t.responsible ?? 'nobody'}.`);
    },
  },
  assign: {
    options: {},
    words: [2, 2],
    usage: 'assign <id> <name|none>',
    async run({ share, words: [id, name], out, now, c }) {
      const away = awayFor(share, now, c);
      return told(away.answer(await share.change(id, assignTo(nameOf(name), away.since))), out, (t) => `${t.id} "${t.title}": ${t.responsible ?? 'nobody'} is responsible.${away.said()}`);
    },
  },
  drop: {
    options: {},
    words: [1, 1],
    usage: 'drop <id>',
    async run({ share, words: [id], out, now, c }) {
      const away = awayFor(share, now, c);
      return told(away.answer(await share.change(id, drop(share.me(), away.since))), out, (t) => `Dropped ${t.id} "${t.title}".${away.said() || (t.localId ? ` ${t.localId} in your own queue is not touched.` : '')}`);
    },
  },
  allow: {
    options: {},
    words: [1, 1],
    usage: 'allow <id>',
    async run({ share, words: [id], out, c }) {
      if (!share.me()) throw new Fault('you have not joined a team in this project');
      out(await allow(c, id));
    },
  },
  leave: {
    options: {},
    words: [0, 0],
    usage: 'leave',
    async run({ share, out, c }) {
      let r;
      let still = null; // the others still see my name at a folder
      const last = async () => {
        const folders = c.folders();
        try {
          await folders.exchange({ leaving: true });
        } catch (e) {
          if (folders.status().folders.length) still = e.message;
        }
      };
      try {
        r = await share.leave({ last });
      } catch (e) {
        if (!(e instanceof Fault) || !share.me()) throw e;
        throw new Fault(`${e.message}. You have not left. If the repo is gone for good, delete the folder ${share.dir}`);
      }
      if (r.why) throw new Fault(`you have started ${r.tasks.map((t) => `${t.id} "${t.title}"`).join(', ')}. Finish it, or drop it with: ravenseat team drop <id>`);
      if (r.gone) out(`You have left the team: ${r.gone}, so only the copy on this computer was removed. Nothing in your folders was deleted.`);
      else out(`You have left the team.${r.back ? ` ${r.back} open tasks have nobody responsible now.` : ''} What you sent is still in the repo's history, and nothing in your folders was deleted.`);
      if (still) out(`The others still see your name at the folders you shared: ${still}.`);
    },
  },
};

/**
 * Who is away, by what this computer has seen, for the rules that ask it. said: the last answer in words, or ''. To end a
 * colleague's claim is a person's own choice, so nobody is away for a task or a hook, and answer() then says why.
 */
function awayFor(share, now, c) {
  const { seen } = share.memory();
  let words = '';
  let refused = null;
  return {
    since(name, { people }) {
      const at = name === share.me() ? null : awaySince(people.find((p) => p.name === name), seen[name], now());
      words = at ? ` ${name}, who had started it, has shown no sign of life since ${when(at, now())}.` : '';
      const blocked = at && c.blocked();
      refused = blocked ? `${name} has shown no sign of life since ${when(at, now())}, but to take over what they started is your own choice, so it is not made from a ${blocked}. Nothing was changed` : null;
      return blocked ? null : at;
    },
    said: () => words,
    answer: (r) => (refused && !r.ok ? { ...r, why: refused } : r),
  };
}

/** A name as typed, or null for nobody. */
function nameOf(v) {
  if (v === undefined || v === 'none') return null;
  if (!isName(v)) throw new Fault('a name in the team has a-z, 0-9 and -, at most 32 characters. Nobody is: none');
  return v;
}

/** Prints what a change gave, and gives the exit code. */
function told({ ok, why, record, earlier }, out, line) {
  if (earlier && earlier.value?.record?.id !== record?.id) out(`Your last change, which was cut off, ${earlier.arrived ? 'did arrive' : 'did not arrive: make it again'}${earlier.value?.record ? ` ("${earlier.value.record.title}")` : ''}.`);
  if (!ok) throw new Fault(why);
  out(line(record));
  return 0;
}

/** What the core sends on stdin. */
function payloadOf(input) {
  try {
    return core('stateFile.js').parseJson(input()) ?? {};
  } catch {
    return {}; // error-ignored: a run by hand has no payload, and each event then does what it can without
  }
}

/** Each event: what it does, and its answer on stdout (none: null). */
const EVENTS = {
  /** The timer, or a task here with a new status. The cursor says that it went well; it is not used. */
  async events(c, { events = [] }) {
    const until = c.now() + LOOK_MS;
    try {
      await look(c);
    } catch (e) {
      // A failed batch of events would in the end pause the plugin, and it is only a hint to look now: the next look sends it.
      if (!(e instanceof Fault) || !events.length) throw e;
      return { cursor: 0 };
    }
    // The folders last, and a fault in them is only a line: the list has gone well, and the next look tries them again.
    try {
      for (const l of (await c.folders().exchange({ until })).news) c.err(`team: ${l}`);
    } catch (e) {
      c.err(`team: shared folders: ${e.message}`);
    }
    return { cursor: 0 };
  },
  async 'after.push'(c) {
    try {
      await look(c);
    } catch (e) {
      if (!(e instanceof Fault)) throw e; // error-ignored: in `team status`, and the timer looks again
    }
    return null;
  },
  async 'worktree.created'(c, { task }) {
    const answer = task?.id ? await start(c, task.id) : {};
    return Object.keys(answer).length ? answer : null;
  },
  async 'before.merge'(c, { task }) {
    const note = task?.id ? await beforeMerge(c, task) : null;
    return note ? { note } : null;
  },
  async decide(c, { point, tasks }) {
    return point === 'order' && Array.isArray(tasks) ? { order: await order(c, tasks.map((t) => t.id)) } : null;
  },
};

/**
 * @param {string[]} words the command and its arguments; none for an event, the timer too
 * @returns {Promise<number>} the exit code: 1 a no or a fault, 2 wrong use
 */
export async function main([command, ...args], o = {}) {
  const { env = process.env, open = () => openShare({ root: core('projectRoot.js').roots().main }), input = () => fs.readFileSync(0, 'utf8'), now = Date.now, out = (l) => console.log(l), err = (l) => console.error(l) } = o;
  const { ask, tasks, may, run, hotspots, inWorktree, folders, blocked } = o; // a test's own, in place of what context() does
  const given = { now, err, ask, tasks, may, run, hotspots, inWorktree, folders, blocked };
  try {
    if (command === undefined) {
      const event = env.RAVENSEAT_HOOK_EVENT;
      if (!Object.hasOwn(EVENTS, event ?? '')) return 0;
      const share = await open();
      const answer = share.me() ? await EVENTS[event](context(share, given), payloadOf(input)) : event === 'events' ? { cursor: 0 } : null;
      if (answer) out(JSON.stringify(answer));
      return 0;
    }
    const c = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : null;
    if (!c) {
      err(`team has no command "${command}". It has: ${Object.keys(COMMANDS).join(', ')}.`);
      return 2;
    }
    let typed;
    try {
      typed = parseArgs({ args, options: c.options, allowPositionals: true });
    } catch (e) {
      err(`team: ${e.message.split('\n')[0]}`);
    }
    if (!typed || typed.positionals.length < c.words[0] || typed.positionals.length > c.words[1]) {
      err(`Use: ravenseat team ${c.usage}`);
      return 2;
    }
    const share = await open();
    return (await c.run({ share, words: typed.positionals, options: typed.values, out, now, c: context(share, given) })) ?? 0;
  } catch (e) {
    err(`team: ${e.message}`); // the plugin's name first, so that hooks.log keeps the timer's line
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
