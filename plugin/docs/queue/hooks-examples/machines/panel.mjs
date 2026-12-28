// =============================================================
// panel.mjs: the other machines on the board (plugin `machines`, MACH-BOARD-1). The board runs it and draws what it prints: one
// JSON object, in the shape and within the limits of Ravenseat's own lib/pluginPanels.js.
//
//   node panel.mjs machines    each machine: online or not, what it works on, how loaded it is. Asks all of them at the same
//                              time over SSH (the verb `stats` of worker.mjs), about 5 s each
//   node panel.mjs going-on    each task that runs there: client, last sign of life, last step. From files here: no machine is asked
//   node panel.mjs details     each machine: its clients, the last steps and the last runs. From files here too
//
// The page machines.html shows the three together, one machine at a time. It finds each value by the name of its column.
//
// It starts, stops and syncs nothing. Its one own file is seen.json in the machine's folder: when the worker there last answered,
// and the commits it counted then.
//
// NO TEXT OF THE WORK: a step is a fixed phrase of ours or the name of a tool, one word. It comes from the run's events file, which
// has no text of a command, a prompt or an answer (readEvent in lib/clients); an event we do not know is not shown.
// Tested in tests/orchestrator/lib/__tests__/machinesPanel.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ago, runsAt } from './control.mjs';
import { core, isOver, plain, readObject, readQueue } from './launch.mjs';
import { checkedOf, readyOf } from './setup.mjs';
import { readLink, run } from './ssh.mjs';

const ROWS_MAX = 20;
const TEXT_MAX = 200;
const ASK_MS = 5000;
/** An ssh that does not even end when it is told to is not waited for longer than this. */
const HANG_MS = 1000;
const QUIET_MS = 5 * 60_000;
const TAIL_BYTES = 32 * 1024;
const GB = 1024 ** 3;

const NONE = { kind: 'list', items: ['No machine is added. Add one: ravenseat machines add <name> <user@host>'] };

/** A text as one line that fits in a cell. */
const cell = (text) => {
  const line = plain(text).replace(/\s+/g, ' ').trim();
  return line.length > TEXT_MAX ? `${line.slice(0, TEXT_MAX - 3)}...` : line;
};
const table = (columns, rows, notes) => {
  const note = cell(notes.filter(Boolean).join(' '));
  return { kind: 'table', columns, rows: rows.map((r) => r.map(cell)), ...(note && { note }) };
};
/** The run to show for a machine: one of ours that has begun, then any that has, then one that waits. */
const runAt = (name, o) => {
  const all = runsAt(name, o);
  return all.find((r) => r.ours && !r.waits) ?? all.find((r) => !r.waits) ?? all[0] ?? null;
};
const isTime = (text) => Number.isFinite(Date.parse(text ?? ''));

/** The machines here: { name, dir, link }. link is null when its settings are damaged. One that is half made counts as none. */
function machinesHere(home) {
  const base = path.join(home, '.ravenseat', 'machines');
  const names = fs.existsSync(base) ? fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
  return names.flatMap((name) => {
    const dir = path.join(base, name);
    try {
      const link = readLink(name, { home });
      return link ? [{ name, dir, link }] : [];
    } catch {
      return [{ name, dir, link: null }]; // error-ignored: its row says so
    }
  });
}

// ---- Machines -----------------------------------------------------------------------------------------------------------------

const seenFile = (dir) => path.join(dir, 'seen.json');

/** Asks one machine. Never throws, and never takes much longer than askMs. */
async function askOne(link, { ask, askMs }) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, code: 'unreachable', why: 'no answer' }), askMs + HANG_MS);
  });
  try {
    return await Promise.race([ask(link, askMs), late]);
  } catch (e) {
    return { ok: false, code: 'failed-here', why: e.message };
  } finally {
    clearTimeout(timer);
  }
}

/** The runs a worker told of, each with a name and a status we can print. */
const runsOf = (r) => (Array.isArray(r.runs) ? r.runs : []).filter((x) => /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/.test(x?.run ?? '') && typeof x.status === 'string');

/** A worker from before `stats`: it answered, so the machine is online. */
const isOld = (r) => r.code === 'input' && /^unknown verb/.test(r.why ?? '');

/** { online, figures }: is it there, and why there are no figures (null: there are). */
function contactOf({ name, dir, link }, r, o) {
  const add = `ravenseat machines add ${name} ${link.user}@${link.host}`;
  if (r.ok) return { online: 'yes', figures: null };
  if (isOld(r)) return { online: 'yes', figures: `not known: the script there is older. This updates it: ${add}` };
  switch (r.code) {
    case 'identity-changed':
      return { online: `not known: its identity (host key) has CHANGED, so nothing was sent. Only if you know why: ravenseat machines remove ${name}, then add it again`, figures: '' };
    case 'sign-in':
      return { online: `yes, but it does not let us in. Next: ${add}`, figures: '' };
    case 'no-worker':
    case 'no-node':
      return { online: 'yes', figures: `not known: ${r.code === 'no-node' ? 'node' : 'our script'} was not found there. Next: ${add}` };
    case 'unreachable': {
      const times = [readObject(seenFile(dir))?.at, readObject(runAt(name, o)?.files?.remote ?? '')?.contact_at, readyOf(link)?.at];
      const last = times.filter(isTime).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
      return { online: last ? `no, last answered ${ago(last)} ago` : 'no, and it has not answered before', figures: '' };
    }
    case 'no-answer':
    case 'bad-answer':
    case 'failed':
    case 'place':
      return { online: 'yes', figures: `not known: ${r.why}` };
    default:
      return { online: `not known: ${r.why}`, figures: '' };
  }
}

/** [what it works on, for how long], with how many more run and how many wait there. */
function workOf(m, r, o) {
  const [text, time] = firstOf(m, r, o);
  const all = runsAt(m.name, o).filter((x) => x.ours);
  const others = all.filter((x) => !x.waits && x.on.run !== runAt(m.name, o)?.on.run).map((x) => plain(x.on.task));
  const waiting = all.filter((x) => x.waits).length;
  const more = [others.length > 0 && `also ${others.join(', ')}`, waiting > 0 && `${waiting} wait${waiting === 1 ? 's' : ''}`].filter(Boolean);
  return [[text, ...more].filter(Boolean).join('; '), time];
}

function firstOf({ name, dir, link }, r, o) {
  const theirs = runsOf(r);
  const busy = theirs.find((x) => x.status === 'running');
  const since = (text) => ago(text) ?? 'not known';
  const mine = runAt(name, o);
  if (mine?.waits) return [r.ok || isOld(r) ? 'nothing yet' : 'not known', ''];
  if (mine && !mine.ours) return ['busy with another project', since(mine.on.at)];
  if (mine) {
    const task = plain(mine.on.task);
    const there = theirs.find((x) => x.run === mine.on.run);
    const ended = there && ['ended', 'gone'].includes(there.status);
    return [ended ? `${task}: ended there, not home yet. Next: ravenseat machines sync ${task}` : task, since(readObject(mine.files?.remote ?? '')?.started_at ?? mine.on.at)];
  }
  const file = path.join(dir, 'run.json');
  const unread = fs.existsSync(file);
  if (busy) return [`${busy.run}, which is ${unread ? 'not readable' : 'not known'} here. To stop it: ravenseat machines stop ${busy.run} --machine ${name}`, since(busy.started_at)];
  if (unread) return [`not known: its run.json here cannot be read. If nothing runs there, delete it: ${file}`, ''];
  if (!readyOf(link)) return [`not ready. To go on: ravenseat machines add ${name} ${link.user}@${link.host}`, ''];
  return [r.ok || isOld(r) ? 'free' : 'nothing from here', ''];
}

const size = (bytes) => (bytes / GB < 10 ? (bytes / GB).toFixed(1) : String(Math.round(bytes / GB)));
const isPair = (x) => Number.isFinite(x?.free) && Number.isFinite(x?.total);

function figuresOf(r) {
  const load = Number.isFinite(r.load) && Number.isFinite(r.cores) ? `${r.load.toFixed(1)} on ${r.cores} cores` : 'not known';
  const memory = isPair(r.memory) ? `memory ${r.platform === 'darwin' ? 'at least ' : ''}${size(r.memory.free)} of ${size(r.memory.total)} GB` : 'memory not known';
  return [load, `${memory}, disk ${isPair(r.disk) ? `${size(r.disk.free)} of ${size(r.disk.total)} GB` : 'not known'}`];
}

/** Keeps when the worker answered. A folder that was removed meanwhile is not made again. */
function keepSeen(dir, r) {
  const runs = runsOf(r).filter((x) => x.status === 'running').map((x) => ({ run: x.run, commits: Number.isSafeInteger(x.commits) ? x.commits : null }));
  try {
    core('store/fileBackend.js').writeJson(seenFile(dir), { v: 1, at: new Date().toISOString(), runs }, { mkdir: false });
  } catch {
    // error-ignored: the time it last answered is then an older one
  }
}

async function machineRow(m, o) {
  if (!m.link) return { row: [m.name, 'not known: its settings here are damaged. Add it again: ravenseat machines add <name> <user@host>', '', '', '', ''] };
  const r = await askOne(m.link, o);
  try {
    if (r.ok || isOld(r)) keepSeen(m.dir, r);
    const { online, figures } = contactOf(m, r, o);
    return { row: [m.name, online, ...workOf(m, r, o), ...(figures === null ? figuresOf(r) : [figures, ''])], mac: r.ok && r.platform === 'darwin' };
  } catch (e) {
    return { row: [m.name, r.ok ? 'yes' : 'not known', `could not be read here: ${e.message}`, '', '', ''] };
  }
}

async function machines(o) {
  const all = machinesHere(o.home);
  if (!all.length) return NONE;
  const rows = await Promise.all(all.slice(0, ROWS_MAX).map((m) => machineRow(m, o)));
  return table(
    ['Machine', 'Online', 'Works on', 'For', 'Load', 'Free'],
    rows.map((x) => x.row),
    [
      all.length > ROWS_MAX && `${all.length - ROWS_MAX} more machines are not shown or asked.`,
      rows.some((x) => x.mac) && 'On a Mac, free memory is only what is unused right now: macOS can free more when it needs it.',
    ],
  );
}

// ---- Going on there -------------------------------------------------------------------------------------------------------------

const LABELS = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const WORD = /^[A-Za-z][\w.:-]{0,79}$/;
const isWord = (v) => typeof v === 'string' && WORD.test(v);
/** Codex's own names for what an item is. */
const ITEMS = { command_execution: 'runs a command', file_change: 'changes files', agent_message: 'writes', reasoning: 'thinks', mcp_tool_call: 'uses a tool', web_search: 'searches the web', todo_list: 'updates its plan' };
const KINDS = { assistant: 'writes', result: 'has finished', init: 'starts', 'thread.started': 'starts', 'turn.started': 'starts', 'turn.completed': 'has finished', 'turn.failed': 'reports an error', error: 'reports an error' };
const TYPES = { run_started: 'starts', prompt_sent: 'starts', stop_sent: 'is being stopped', work_done: 'has finished', work_committed: 'has finished', run_finished: 'has finished' };
const own = (map, key) => (Object.hasOwn(map, key ?? '') ? map[key] : null);

/** One row of the events file as a step, or null when it tells nothing. */
export function stepOf(e) {
  if (e?.type !== 'client_event') return own(TYPES, e?.type);
  if (Array.isArray(e.tools)) return e.tools.some(isWord) ? `uses ${e.tools.filter(isWord).slice(-3).join(', ')}` : 'uses a tool';
  if (e.kind === 'system') return e.subtype === 'init' ? 'starts' : null;
  if (typeof e.kind === 'string' && e.kind.startsWith('item.')) return own(ITEMS, e.item);
  if (e.item !== undefined) return isWord(e.item) ? `uses ${e.item}` : 'uses a tool';
  return own(KINDS, e.kind);
}

/** The last rows of an events file, the newest first. None when there is no such file. */
function lastEvents(file) {
  const bytes = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (!bytes) return [];
  const piece = Buffer.alloc(Math.min(bytes, TAIL_BYTES));
  const fd = fs.openSync(file, 'r');
  let n;
  try {
    n = fs.readSync(fd, piece, 0, piece.length, bytes - piece.length);
  } finally {
    fs.closeSync(fd);
  }
  const rows = piece.toString('utf8', 0, n).split('\n').reverse();
  return rows.flatMap((text) => {
    try {
      return [JSON.parse(text)];
    } catch {
      return []; // error-ignored: the first one is cut, and the last one can be half written
    }
  });
}

/** [last sign of life, last step] of a run that goes on. */
function lifeOf(files) {
  const state = readObject(files.remote);
  const raw = fs.statSync(files.raw, { throwIfNoEntry: false }); // grows with each thing the client says
  const said = raw?.size ? raw.mtimeMs : null;
  const quiet = isTime(state?.contact_at) && Date.now() - Date.parse(state.contact_at) > QUIET_MS;
  const life = `${said === null ? 'none yet' : `${ago(new Date(said).toISOString())} ago`}${quiet ? `, and no contact with the machine for ${ago(state.contact_at)}` : ''}`;
  const events = lastEvents(files.events);
  const at = Date.parse(events[0]?.at ?? '');
  // The runner stops writing events of the client at a limit, and then the last one is not the last step.
  if (said !== null && Number.isFinite(at) && said - at > QUIET_MS) return [life, 'not known: its list of steps is full'];
  for (const e of events) {
    const step = stepOf(e);
    if (step) return [life, step];
  }
  return [life, 'not known'];
}

function taskRow({ machine, dir, on, p, files }) {
  const [task, name] = [plain(on.task), plain(machine)];
  const next = `Next: ravenseat machines sync ${task}`;
  if (!files) return [task, name, 'not known', 'not known', '', `not known: its start file cannot be read here. ${next}`];
  const client = own(LABELS, p.client) ?? 'not known';
  const [state, finish] = [readObject(files.remote), readObject(files.finish)];
  const commits = readObject(seenFile(dir))?.runs?.find?.((x) => x?.run === on.run)?.commits;
  const [life, step] = lifeOf(files);
  const end = isOver(state, finish) ? `has ended, but is not removed there yet. ${next}` : finish || state?.full ? `has ended, but is not home yet. ${next}` : step;
  return [task, name, client, life, Number.isSafeInteger(commits) ? String(commits) : 'not known', end];
}

function goingOn(o) {
  const all = machinesHere(o.home);
  if (!all.length) return NONE;
  let others = 0;
  const unread = [];
  const waiting = [];
  const rows = all.flatMap(({ name, dir }) => {
    try {
      const all = runsAt(name, o);
      if (!all.length && fs.existsSync(path.join(dir, 'run.json'))) unread.push(name);
      if (all.some((r) => !r.ours)) others += 1;
      const ours = all.filter((r) => r.ours);
      const count = ours.filter((r) => r.waits).length;
      if (count) waiting.push(`${count} on ${name}`);
      return ours.filter((r) => !r.waits).map(taskRow);
    } catch {
      unread.push(name); // error-ignored: said in the note, and the others are still shown
      return [];
    }
  });
  const notes = [
    rows.length > ROWS_MAX && `${rows.length - ROWS_MAX} more tasks are not shown.`,
    unread.length > 0 && `Its files here cannot be read: ${unread.join(', ')}. See the panel Machines.`,
    waiting.length > 0 && `Waiting for their turn: ${waiting.join(', ')}.`,
    others > 0 && `${others} busy with another project.`,
  ];
  if (!rows.length) return { kind: 'list', items: ['No task of this project runs on another machine.', ...notes.filter(Boolean).map(cell)] };
  return table(['Task', 'Machine', 'Client', 'Last sign of life', 'Commits', 'Last step'], rows.slice(0, ROWS_MAX), notes);
}

// ---- Machine details --------------------------------------------------------------------------------------------------------------

const LAST = 5;
/** Between the parts of one cell. machines.html splits on it, so no part may hold it. */
const PART = '; ';

/** As many of the parts as fit in one cell, whole ones only: a cut one could read as something else. */
function parts(all) {
  let text = '';
  for (const part of all) {
    const next = text ? `${text}${PART}${part}` : part;
    if (next.length > TEXT_MAX) break;
    text = next;
  }
  return text;
}

/** Each client in words, and how old that is. From files that `add` wrote: nothing is asked. */
function clientsOf(link) {
  const [ready, checked] = [readyOf(link), checkedOf(link)];
  if (!ready && !checked) return [`not checked yet. Next: ravenseat machines add ${link.name} ${link.user}@${link.host}`, ''];
  const words = (id) => {
    if (ready?.clients.includes(id)) return 'signed in, test task passed';
    const c = checked?.clients[id];
    if (c?.found === 'no') return 'not found';
    if (c?.found !== 'yes') return 'not known';
    if (c.signed_in === 'yes') return 'signed in, test task not passed';
    return c.signed_in === 'no' ? 'found, not signed in' : 'found, sign-in not known';
  };
  const age = ago(checked?.at ?? ready?.at);
  return [parts(Object.entries(LABELS).map(([id, label]) => `${label}: ${words(id)}`)), age ? `${age} ago` : 'not known'];
}

/** The last steps of the run that goes on, the newest first; the same step in a row counts once. */
function stepsOf(name, o) {
  const r = runAt(name, o);
  if (!r?.ours || !r.files) return '';
  const steps = lastEvents(r.files.events).map(stepOf).filter(Boolean);
  return parts(steps.filter((x, i) => x !== steps[i - 1]).slice(0, LAST));
}

/** The last ended runs of this project on a machine, the newest first. attempts: [{ task, x }] of the whole queue. */
function runsEnded(name, attempts) {
  if (!attempts) return 'not known: the queue could not be read';
  const mine = attempts.filter(({ x }) => x?.launched?.machine === name && x.state === 'ended' && isTime(x.ended));
  return parts(
    mine
      .sort((a, b) => Date.parse(b.x.ended) - Date.parse(a.x.ended))
      .slice(0, LAST)
      .map(({ task, x }) => `${plain(task)}: ${isWord(x.outcome) ? x.outcome : 'ended'}, ${ago(x.ended)} ago`),
  );
}

function details(o) {
  const all = machinesHere(o.home);
  if (!all.length) return NONE;
  const tasks = o.readQueue()?.tasks;
  const attempts = tasks?.flatMap((t) => (Array.isArray(t?.attempts) ? t.attempts : []).map((x) => ({ task: t.id, x }))) ?? null;
  const rows = all.slice(0, ROWS_MAX).map(({ name, link }) => {
    try {
      return [name, ...(link ? clientsOf(link) : ['not known: its settings here are damaged', '']), stepsOf(name, o), runsEnded(name, attempts)];
    } catch (e) {
      return [name, `could not be read here: ${e.message}`, '', '', '']; // error-ignored: its row says so, and the others are still shown
    }
  });
  return table(['Machine', 'Clients', 'Checked', 'Last steps', 'Last runs'], rows, [all.length > ROWS_MAX && `${all.length - ROWS_MAX} more machines are not shown.`]);
}

/**
 * The answer of one panel.
 * @param {string} name machines, going-on or details
 * @param {{ home?: string, root?: string, askMs?: number, start?: Function, ask?: (link: object, limitMs: number) => Promise<object>, readQueue?: () => object|null }} [o]
 *   another home, project, time, way to start ssh (as in ssh.mjs), way to ask or queue, for the tests
 */
export async function panel(name, o = {}) {
  const ask = (link, limitMs) => run(link, 'stats', undefined, {}, { limitMs, start: o.start });
  const all = { home: os.homedir(), root: o.root ?? core('projectRoot.js').roots().main, askMs: ASK_MS, ask, readQueue, ...o };
  if (name === 'machines') return machines(all);
  if (name === 'going-on') return goingOn(all);
  if (name === 'details') return details(all);
  throw new Error(`there is no panel ${name}: machines, going-on or details`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const answer = JSON.stringify(await panel(process.argv[2]));
  process.stdout.write(`${answer}\n`, () => process.exit(0)); // an ssh that hangs must not keep us here
}
