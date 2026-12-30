// =============================================================
// typeTriggers.js: a task type makes its own task after a merge or on a schedule (`triggers` of a type, lib/taskTypes.js).
//
// The pulse is the only clock: a schedule runs at the next pulse after it is due. The memory is type-triggers.json in the data
// folder: when each trigger ran last, the merges read, and the types whose own start the owner saved on the board. Damaged, it
// makes nothing. The task is a proposal, unless the owner's own save of the type says it starts.
//
// Used by: cli/pulseCheck.mjs (tick), queue-board/api/settings.mjs (view, keepStart). lib/queueProposals.js knows BY.
// Tested in lib/__tests__/typeTriggers.test.ts and boardTaskTypes.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILE = 'type-triggers.json';
const LOCK_NAME = 'type-triggers.lock';
const PER_DAY = 3;
/** How many merges, and how many ids of tasks from a trigger, are remembered. Done tasks leave the queue long before that. */
const KEEP = 2000;
/** How many merges one trigger holds while its task is open, and how many of them the mission names. */
const KEEP_WAITING = 200;
const NAMED = 20;
const HOUR = 3_600_000;
/** `added_by` of a task from a trigger. The word agent makes it a proposal everywhere (lib/logic/questions.js isAgentSource). */
const BY = 'trigger agent';
const byOf = (key) => `${BY} (${key})`;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isTime = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const texts = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const listOf = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const isOpen = (o) => !['done', 'cancelled', 'external'].includes(o?.status);

// ---- The state file ----

const fresh = () => ({ version: 1, yes: {}, seen: null, rows: {}, made: [], family: [], capSaid: null });

const goodRow = (r) => isObject(r) && (r.at === null || isTime(r.at)) && (r.last === null || (isObject(r.last) && isTime(r.last.at) && typeof r.last.id === 'string'))
  && Array.isArray(r.waiting) && r.waiting.every((w) => isObject(w) && typeof w.id === 'string' && typeof w.commit === 'string');
const goodState = (s) => isObject(s) && s.version === 1 && isObject(s.yes) && (s.seen === null || texts(s.seen)) && isObject(s.rows) && Object.values(s.rows).every(goodRow)
  && Array.isArray(s.made) && s.made.every((m) => isObject(m) && isTime(m.at) && typeof m.id === 'string') && texts(s.family) && (s.capSaid === null || typeof s.capSaid === 'string');

/** The memory. No file: empty. One that cannot be read, or has a value that is not ours, throws: a guess could make a flood. */
function readState(folder) {
  const file = path.join(folder, FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return fresh();
    throw new Error(`${file} could not be read (${e?.code ?? e?.message})`);
  }
  let state = null;
  try {
    state = require('./stateFile.js').parseJson(text);
  } catch {
    // error-ignored: said as damaged just below
  }
  if (!goodState(state)) throw new Error(`${file} is damaged`);
  return state;
}

const writeState = (folder, state) => require('./store/fileBackend.js').writeJson(path.join(folder, FILE), state);

/** fn under the lock of the state file; throws when it is not free in time. */
function locked(folder, fn, waitMs = 3000) {
  const QL = require('./queueLock.js');
  fs.mkdirSync(folder, { recursive: true });
  const lock = path.join(folder, LOCK_NAME);
  const got = QL.acquire(lock, { waitMs, meta: { command: 'type triggers' } });
  if (!got.ok) throw new Error(`${lock} is held by another run`);
  try {
    return fn();
  } finally {
    QL.release(lock, got.me);
  }
}

// ---- The owner's yes to a start ----

/** The type as the config has it. The yes is for the whole of it: another mission or client is another task to start. */
const entryOf = (cfg, name) => (Object.hasOwn(cfg?.taskTypes ?? {}, name) ? cfg.taskTypes[name] : undefined);
const hashOf = (entry) => require('./guardLog.js').valueHash(entry);
const wantsStart = (entry) => Array.isArray(entry?.triggers) && entry.triggers.some((x) => x?.start === true);

/**
 * Keeps or takes away the owner's yes after a save of the type on the board, the only place that gives one: `start` in a file an
 * agent can edit is no yes. Gives what went wrong, or null.
 */
function keepStart(folder, name, entry) {
  try {
    const now = wantsStart(entry) ? hashOf(entry) : null;
    if (!now && !fs.existsSync(path.join(folder, FILE))) return null;
    locked(folder, () => {
      const state = readState(folder);
      if ((state.yes[name] ?? null) === now) return;
      if (now) state.yes[name] = now;
      else delete state.yes[name];
      writeState(folder, state);
    });
    return null;
  } catch (e) {
    return e.message;
  }
}

// ---- The triggers and what is due ----

/** Every trigger in the config: { key, type, base, label, trigger, on, start, unsaved }. `on` false: its type is turned off. */
function triggersOf({ cfg, queue, state }) {
  const out = [];
  for (const [name, row] of require('./taskTypes.js').typesOf({ cfg, queue }).types) {
    const n = {};
    for (const trigger of row.type?.triggers ?? []) {
      n[trigger.on] = (n[trigger.on] ?? 0) + 1;
      const yes = !row.plugin && state.yes[name] !== undefined && state.yes[name] === hashOf(entryOf(cfg, name));
      out.push({
        key: `${name}/${trigger.on}/${n[trigger.on]}`, type: name, base: row.base, label: row.type.label ?? name, trigger, on: !row.off,
        start: trigger.start === true && yes, unsaved: trigger.start === true && !yes, plugin: row.plugin ?? null,
      });
    }
  }
  return out;
}

const everyMs = (every) => Number(every.slice(0, -1)) * (every.endsWith('h') ? HOUR : 24 * HOUR);

/** The merges the queue has a finished record of. A merge that still runs has its commit on the task, but not the record. */
const mergesOf = (tasks) => tasks.filter((o) => typeof o?.merge_commit === 'string' && o.t_merge && (o.verification?.sha == null || o.verification.sha === o.merge_commit));

/** The words of a line that can be an id. */
const wordsOf = (text) => String(text ?? '').split(/[\s,;:()]+/).map((x) => x.replace(/\.$/, '')).filter(Boolean);

/**
 * The ids of the tasks a task was made from, as each place that makes one says it: a proposal of a track (added_by), a rest, a fix,
 * a pack, a review rest (source), a red check on a merge (the commit in source), a gate or a Low review fix (only in its mission),
 * and a plan a track reported. Only there: a task that just names another one is not made from it. The table in the test has them all.
 * @param {object} o
 * @param {{ tasks: object[], plans: () => object[], missionOf: (o: object) => string }} ctx
 */
function originsOf(o, { tasks, plans, missionOf }) {
  const by = String(o.added_by ?? '');
  const out = [by, by.replace(/-(?:r|round)\d+$/i, ''), o.split_from, o.qa_original, ...listOf(o.fixes), ...listOf(o.merged_from), ...wordsOf(o.source)];
  const sha = /^(?:base gate|ci watch|auto push) ([0-9a-f]{7,40})$/.exec(o.source ?? '')?.[1];
  if (sha) out.push(...tasks.filter((x) => String(x.merge_commit ?? '').startsWith(sha)).map((x) => x.id));
  if (/^(?:gate|inspection) agent\b/.test(by)) {
    const mission = missionOf(o);
    for (const [, seenIn] of mission.matchAll(/^(?:Seen|Also seen) in: (.+)$/gm)) out.push(...wordsOf(seenIn)); // lib/knownBugGate.js
    for (const [, id] of mission.matchAll(/^- \S+ (\S+) \S+ .+?:\d+: /gm)) out.push(id); // lib/lowsReview.js
  }
  if (o.plan) out.push(...plans().filter((p) => p?.id === o.plan || listOf(p?.merged_from).includes(o.plan)).flatMap((p) => listOf(p.finding?.tasks)));
  return out;
}

/** Is the task from a trigger, or made from a task that is? */
function fromTrigger(task, byId, family, ctx) {
  const seen = new Set();
  const left = [task];
  while (left.length) {
    const o = left.pop();
    if (!o || seen.has(o.id)) continue;
    seen.add(o.id);
    if (String(o.added_by ?? '').startsWith(BY) || family.has(o.id)) return true;
    for (const id of originsOf(o, ctx)) {
      if (family.has(id)) return true;
      if (byId.has(id)) left.push(byId.get(id));
    }
  }
  return false;
}

/** The open task of a trigger, also when it is packed into another one, or null. */
function openTask(key, tasks, byId) {
  const holds = (o, seen = new Set()) => {
    if (!o || seen.has(o.id)) return false;
    seen.add(o.id);
    return o.added_by === byOf(key) || listOf(o.merged_from).some((id) => holds(byId.get(id), seen));
  };
  return tasks.find((o) => isOpen(o) && holds(o)) ?? null;
}

function taskFor(x, { row, byId, used, now }) {
  const stem = x.type.toUpperCase().slice(0, 30);
  let n = 1;
  while (used.has(`${stem}-AUTO-${n}`)) n += 1;
  const merge = x.trigger.on === 'merge';
  const named = row.waiting.slice(-NAMED);
  const merges = named.map((w) => `${w.id} (${w.commit.slice(0, 9)})`).join(', ');
  const why = merge ? `after the merge of ${merges}${row.waiting.length > named.length ? ` and ${row.waiting.length - named.length} before them` : ''}` : `on its schedule, every ${x.trigger.every}`;
  const projects = new Set(row.waiting.map((w) => byId.get(w.id)?.project ?? null));
  const [project] = projects.size === 1 ? projects : [null];
  return {
    why,
    task: {
      id: `${stem}-AUTO-${n}`,
      title: x.trigger.title ?? (merge ? `${x.label}: after a merge` : `${x.label}: every ${x.trigger.every}`),
      domain: 'general',
      class: x.base,
      type: x.type,
      ...(project ? { project } : {}),
      mission: `${x.trigger.mission ?? `Do the work of the task type ${x.label}.`}\n\nThe task type ${x.type} made this task by itself, ${why}.`,
      value: 5,
      content_min: null, // nobody has set a size (lib/githubIssues.js taskFor)
      depends_on: [], waiting_on: [], owned_files: [], owner_db: [], shared_patch: [],
      source: `task type ${x.type}, ${merge ? 'after a merge' : 'on a schedule'}`,
      added_by: byOf(x.key),
      added_at: new Date(now).toISOString(),
    },
  };
}

/** The list with more in it. Only what has left the queue is capped: what is still there must never look new. */
function remember(list, more, inQueue) {
  const all = [...new Set([...list, ...more])];
  const old = new Set(all.filter((x) => !inQueue.has(x)).slice(0, -KEEP));
  return all.filter((x) => !old.has(x));
}

/** The types with a yes that is not for the type as the config has it now. */
const oldYes = (state, cfg) => Object.keys(state.yes).filter((name) => state.yes[name] !== hashOf(entryOf(cfg, name)));

/**
 * What one look gives: { state, changed, tasks: [{ task, start }], lines }. Pure; `state` is a changed copy. A trigger or a merge seen for the
 * first time is only noted, so a new trigger never runs for what is past. `drop`: the types whose yes is over (oldYes); the same
 * text put back in the file later does not bring it back.
 * @param {{ state: object, triggers: object[], queue: object, now: number, dayOf: (iso: string) => string, drop?: string[], plans?: () => object[], missionOf?: (o: object) => string }} o
 */
function plan({ state: before, triggers, queue, now, dayOf, drop = [], plans = () => [], missionOf = (o) => String(o.mission ?? '') }) {
  const state = structuredClone(before);
  for (const name of drop) delete state.yes[name];
  const at = new Date(now).toISOString();
  const today = dayOf(at);
  const tasks = (Array.isArray(queue?.tasks) ? queue.tasks : []).filter(isObject);
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const lines = [];

  // The merges that are new since the last look, and which of them come from a trigger.
  let news = [];
  if (triggers.some((x) => x.trigger.on === 'merge')) {
    // Every task in the queue and not only the merged ones: what is made from one can be merged after it has left.
    const family = new Set(state.family);
    for (const o of tasks) if (!family.has(o.id) && fromTrigger(o, byId, family, { tasks, plans, missionOf })) family.add(o.id);
    state.family = remember(state.family, family, byId);
    const known = new Set(state.seen ?? []);
    const commits = new Set(mergesOf(tasks).map((o) => o.merge_commit));
    news = state.seen === null ? [] : mergesOf(tasks).filter((o) => !known.has(o.merge_commit) && !family.has(o.id));
    state.seen = remember(state.seen ?? [], commits, commits);
  } else state.seen = null; // the first merge trigger after this starts from what is merged then

  const { matchesAny } = require('./queueHelpers.js');
  const due = [];
  for (const x of triggers) {
    const had = Object.hasOwn(state.rows, x.key) ? state.rows[x.key] : null;
    const row = (state.rows[x.key] = had ?? { at: null, last: null, waiting: [] });
    if (!x.on) {
      Object.assign(row, { at: null, waiting: [] }); // turned on again it counts from then
      continue;
    }
    const isNew = row.at === null;
    // A time that is still to come: the clock was set back. The count starts again, so it neither runs at once nor stands still.
    const stored = Date.parse(row.at ?? '');
    const since = Number.isFinite(stored) && stored <= now ? stored : now;
    if (since !== stored) row.at = at;
    const open = openTask(x.key, tasks, byId);
    if (x.trigger.on === 'merge') {
      const { paths } = x.trigger;
      const fits = isNew ? [] : news.filter((o) => !paths || listOf(o.changed_files ?? o.owned_files).some((f) => matchesAny(f, paths)));
      row.waiting = [...row.waiting, ...fits.map((o) => ({ id: o.id, commit: o.merge_commit }))].slice(-KEEP_WAITING);
      if (row.waiting.length && !open) due.push({ x, row, since });
    } else if (now - since >= everyMs(x.trigger.every)) {
      if (open) row.at = at; // the run that is due is the task that is still open
      else due.push({ x, row, since });
    }
  }
  const keys = new Set(triggers.map((x) => x.key));
  for (const key of Object.keys(state.rows)) if (!keys.has(key)) delete state.rows[key];

  // The queue is counted too, so a state file that is deleted does not start the day again.
  const ids = new Set([...state.made, ...tasks.filter((o) => String(o.added_by ?? '').startsWith(BY)).map((o) => ({ at: o.added_at, id: o.id }))].filter((m) => dayOf(m.at) === today).map((m) => m.id));
  const used = new Set([...byId.keys(), ...Object.keys(queue?.archived ?? {}), ...state.family]);
  const made = [];
  const left = [];
  // The one that ran longest ago first, so a busy trigger does not take the whole day from the others.
  for (const { x, row } of due.sort((a, b) => a.since - b.since)) {
    if (ids.size >= PER_DAY) {
      left.push(x.key);
      continue;
    }
    const { task, why } = taskFor(x, { row, byId, used, now });
    used.add(task.id);
    ids.add(task.id);
    made.push({ task, start: x.start });
    state.made = [...state.made, { at, id: task.id }].slice(-50);
    state.family = remember(state.family, [task.id], byId);
    Object.assign(row, { at, last: { at, id: task.id }, waiting: [] });
    const unsaved = !x.unsaved ? '' : x.plugin ? ' A type from a plugin never starts a task by itself.' : ` It does not start by itself: save the type ${x.type} in Settings > Task types on the board to say yes to that.`;
    lines.push(`TRIGGER ${x.type}: made ${task.id} ${why}, ${x.start ? 'approved, as you set for this type' : 'a proposal'}.${unsaved}`);
  }
  if (left.length && state.capSaid !== today) {
    state.capSaid = today;
    lines.push(`TRIGGER: ${PER_DAY} tasks were made by task types today, which is the most for a day. Tried again tomorrow: ${left.join(', ')}.`);
  }
  return { state, changed: JSON.stringify(state) !== JSON.stringify(before), tasks: made, lines };
}

/**
 * One look, for the pulse: { lines, made, fault? } where `made` says that the queue was changed. Never throws. The state is written
 * before the queue, so a stop in between loses one run and never makes the same task again and again.
 * `cfgNow` reads the config again: a yes is only dropped for what the file has now, since the board may save while the pulse runs.
 * @param {{ folder: string, cfg: object, queue: object, edit: (fn: (queue: object) => any) => any, now?: number, dayOf?: Function,
 *   cfgNow?: () => object, plans?: () => object[], missionOf?: (o: object) => string }} o
 */
function tick({ folder, cfg, queue, edit, now = Date.now(), dayOf = require('./timeCost.js').dayFor, cfgNow = () => cfg, plans, missionOf }) {
  try {
    const TT = require('./taskTypes.js');
    if (!TT.hasTypes(cfg) && !fs.existsSync(path.join(folder, FILE))) return { lines: [], made: false };
    if (!triggersOf({ cfg, queue, state: fresh() }).length && !fs.existsSync(path.join(folder, FILE))) return { lines: [], made: false };
    const look = (q) => {
      const state = readState(folder);
      const saved = oldYes(state, cfg).length ? cfgNow() : cfg;
      const drop = saved.configError ? [] : oldYes(state, saved);
      return { before: state, ...plan({ state, triggers: triggersOf({ cfg, queue: q, state }), queue: q, now, dayOf, drop, plans, missionOf }) };
    };
    const first = look(queue);
    if (!first.changed) return { lines: [], made: false };
    return locked(folder, () => {
      if (!first.tasks.length) {
        const r = look(queue);
        if (r.tasks.length) return { lines: [], made: false }; // changed since: the next pulse makes it
        writeState(folder, r.state);
        return { lines: r.lines, made: false };
      }
      let back = null;
      try {
        return edit((q) => {
          const L = require('./queueLogic.js');
          const r = look(q);
          const all = (q.tasks ??= []);
          const wrong = r.tasks.flatMap(({ task }) => L.validate(task, all));
          if (wrong.length) throw new Error(wrong.join('; '));
          writeState(folder, r.state);
          back = r.before;
          for (const { task, start } of r.tasks) {
            all.push({ ...task, status: 'proposed' });
            if (!start || L.approve(q, [task.id], task.added_at).error.length) continue;
            const reason = `the type ${task.type} starts its own tasks, as the owner saved it`;
            all.at(-1).remarks = [`${task.added_at} approved by itself: ${reason}`];
            require('./queueProposals.js').logAccepted(q, [{ id: task.id, reason }], task.added_at);
          }
          return { lines: r.lines, made: r.tasks.length > 0 };
        });
      } catch (e) {
        if (back) writeState(folder, back); // the queue was not written, so nothing was made
        throw e;
      }
    });
  } catch (e) {
    const file = path.join(folder, FILE);
    const damaged = e?.message === `${file} is damaged`;
    return { lines: [`TRIGGER: no task type made a task: ${e?.message ?? e}.${damaged ? ' Delete the file to start again: each trigger then counts from that time, and a type that starts its tasks must be saved again on the board.' : ''}`], made: false, fault: true };
  }
}

/** For the board: { rows: { <type>: [{ on, every, paths, start, last, open, waiting }] }, fault }, where `start` is the owner's yes. */
function view({ folder, cfg, queue }) {
  let state = fresh();
  let fault = null;
  try {
    state = readState(folder);
  } catch (e) {
    fault = `${e.message}, so no trigger makes a task`;
  }
  const tasks = (Array.isArray(queue?.tasks) ? queue.tasks : []).filter(isObject);
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const rows = Object.create(null); // a type can have the name constructor
  const all = triggersOf({ cfg, queue, state });
  for (const x of all) {
    const row = Object.hasOwn(state.rows, x.key) ? state.rows[x.key] : null;
    (rows[x.type] ??= []).push({
      on: x.trigger.on, every: x.trigger.every ?? null, paths: x.trigger.paths ?? null, start: x.start, unsaved: x.unsaved,
      last: row?.last ?? null, open: openTask(x.key, tasks, byId)?.id ?? null, waiting: row?.waiting.length ?? 0,
    });
  }
  return { rows, fault: all.length ? fault : null };
}

module.exports = { FILE, BY, PER_DAY, readState, keepStart, triggersOf, plan, tick, view };
