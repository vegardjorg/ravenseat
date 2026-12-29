// team 1.0.0: a Ravenseat plugin (plugin/docs/queue/plugins.md). One small list of tasks for a team, with who is responsible.
//
// The commands and the timer. The list itself, and all that is sent or fetched, is in share.mjs. Each person keeps their own
// queue and their own yes: nothing here starts, approves or stops a task.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { Fault, assignTo, core, drop, isEnded, isName, isStarted, linkOr, openShare, when } from './share.mjs';

const DAY_MS = 24 * 60 * 60_000;
const INFO_MS = 20_000;

/** The queue's word for a status as the team's, or null: then the shared task stays as it is (a task that waits again, say). */
export function sharedStatus({ status, pr }) {
  if (status === 'running' || status === 'picked') return 'working';
  if (status === 'review') return pr?.state === 'open' ? 'pr' : 'review';
  return { done: 'delivered', cancelled: 'dropped' }[status] ?? null;
}

/** What the team may know of a task in the queue, field by field from `ravenseat info <id> --json --full`. */
export const factsOf = (t) => ({
  status: sharedStatus(t),
  branch: t.branch ?? null,
  files: t.owned_files ?? null,
  db: t.owner_db ?? null,
  shared: t.shared_patch ?? null,
  link: linkOr(t.pr?.url),
});

/** Asks the queue about one task. null when it does not know, so nothing is sent on a guess. */
function askQueue(id) {
  const r = spawnSync(process.execPath, [process.env.RAVENSEAT_CLI, 'info', id, '--json', '--full'], { encoding: 'utf8', windowsHide: true, timeout: INFO_MS, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return null;
  try {
    return factsOf(core('stateFile.js').parseJson(r.stdout));
  } catch {
    return null; // error-ignored: asked again at the next look
  }
}

/** `team status --json`: the last fetched list as the page and the later checks read it. overlaps are found by the check at start. */
export function statusOf({ me, joined, lastExchange, lastFault, people, tasks }, now = Date.now()) {
  const longAgo = (iso) => {
    const at = Date.parse(iso ?? '');
    return Number.isFinite(at) && now - at > DAY_MS;
  };
  const rows = people.map((p) => ({ name: p.name, updatedAt: p.updatedAt, old: longAgo(p.updatedAt), state: p.state }));
  const seen = new Map(rows.map((p) => [p.name, p]));
  return {
    format: 1,
    me,
    joined,
    lastExchange,
    lastFault,
    people: rows,
    // Old goes by the person's sign of life, not the task's own time: a long task that goes well has nothing new to say.
    tasks: tasks.map((t) => ({ ...t, mine: me !== null && (t.startedBy ?? t.responsible) === me, old: t.state === 'ok' && isStarted(t) && (seen.get(t.startedBy)?.old ?? true) })),
    overlaps: [],
    waitingOnMe: tasks.filter((t) => t.state === 'ok' && !isEnded(t) && me !== null && t.waitsFor?.name === me).map((t) => ({ id: t.id, title: t.title, name: t.startedBy ?? t.responsible, since: t.waitsFor.since })),
  };
}

/** `team status` as text: the open tasks by who is responsible, nobody first. here: the tasks started on this computer. */
function statusLines(s, here, now) {
  if (!s.joined) return ['You have not joined a team in this project. Start with: ravenseat team join <repo url> --name <your name>'];
  const out = [`You are ${s.me}. Last exchange: ${s.lastExchange ? when(s.lastExchange, now) : 'none yet'}.`];
  if (s.lastFault) out.push(`Fault: ${s.lastFault}`);
  const strange = { newer: 'needs a newer Ravenseat', unreadable: 'unreadable' };
  out.push(`The team: ${s.people.map((p) => p.name + (strange[p.state] ? ` (${strange[p.state]})` : p.old ? ` (last seen ${when(p.updatedAt, now)})` : '')).join(', ')}`);
  for (const w of s.waitingOnMe) out.push(`${w.name} waits for you with "${w.title}"${w.since ? ` since ${when(w.since, now)}` : ''}.`);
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
  'Everyone who can read this repo will see, for each shared task: its title, description, link and status, its file, database and branch names, and who is responsible and since when.',
  'They also see your name in the team and when you were last seen. The repo keeps its history, also after you leave.',
  'Secrets with a known form are masked in the title and description of a task you add, and a link that holds one is refused. Others are not found, so do not write any there.',
];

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
    async run({ share, options, out, now }) {
      const picture = await share.picture();
      const s = statusOf(picture, now());
      for (const l of options.json ? [JSON.stringify(s)] : statusLines(s, picture.here, now())) out(l);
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
    run: async ({ share, words: [id, name], out }) => told(await share.change(id, assignTo(nameOf(name))), out, (t) => `${t.id} "${t.title}": ${t.responsible ?? 'nobody'} is responsible.`),
  },
  drop: {
    options: {},
    words: [1, 1],
    usage: 'drop <id>',
    run: async ({ share, words: [id], out }) =>
      told(await share.change(id, drop(share.me())), out, (t) => `Dropped ${t.id} "${t.title}".${t.localId ? ` ${t.localId} in your own queue is not touched.` : ''}`),
  },
  leave: {
    options: {},
    words: [0, 0],
    usage: 'leave',
    async run({ share, out }) {
      let r;
      try {
        r = await share.leave();
      } catch (e) {
        if (!(e instanceof Fault) || !share.me()) throw e;
        throw new Fault(`${e.message}. You have not left. If the repo is gone for good, delete the folder ${share.dir}`);
      }
      if (r.why) throw new Fault(`you have started ${r.tasks.map((t) => `${t.id} "${t.title}"`).join(', ')}. Finish it, or drop it with: ravenseat team drop <id>`);
      out(`You have left the team.${r.back ? ` ${r.back} open tasks have nobody responsible now.` : ''} What you sent is still in the repo's history.`);
    },
  },
};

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

/** The timer, or a task here with a new status. Prints the cursor when it went well; it is not used. */
async function timer({ open, input, ask, out }) {
  const share = await open();
  if (!share.me()) return out('{"cursor":0}');
  let events = [];
  try {
    events = core('stateFile.js').parseJson(input()).events ?? [];
  } catch {
    // error-ignored: a run by hand has no batch
  }
  try {
    await share.tick(async (id) => ask(id));
  } catch (e) {
    // A failed batch of events would in the end pause the plugin, and it is only a hint to look now: the next look sends it.
    if (!(e instanceof Fault) || !events.length) throw e;
  }
  return out('{"cursor":0}');
}

/**
 * @param {string[]} words the command and its arguments; none for the timer and an event
 * @returns {Promise<number>} the exit code: 1 a no or a fault, 2 wrong use
 */
export async function main([command, ...args], o = {}) {
  const { env = process.env, open = () => openShare({ root: core('projectRoot.js').roots().main }), input = () => fs.readFileSync(0, 'utf8'), ask = askQueue, now = Date.now, out = (l) => console.log(l), err = (l) => console.error(l) } = o;
  try {
    if (command === undefined) {
      if (env.RAVENSEAT_HOOK_EVENT === 'events') await timer({ open, input, ask, out });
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
    return (await c.run({ share: await open(), words: typed.positionals, options: typed.values, out, now })) ?? 0;
  } catch (e) {
    err(`team: ${e.message}`); // the plugin's name first, so that hooks.log keeps the timer's line
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
